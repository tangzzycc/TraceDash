"""Serialized on-demand request profiling orchestrator with prefix-matched trace collection."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import re
import time
import uuid
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Literal

import httpx

from tracedash.core.models import (
    InstanceConfig,
    ProfileArtifact,
    ProfileRunRecord,
    RequestTimingSummary,
)
from tracedash.core.profiler.chrome_trace import analyze_chrome_trace
from tracedash.core.store import TelemetryStore
from tracedash.engines.base import EngineAdapter, ProfileTriggerParams


class ProfileBusyError(RuntimeError):
    """Raised when an instance already has an active profile session or fails isolated check."""


def _is_trace_file(path: Path) -> bool:
    name = path.name.lower()
    if name.endswith(".trace.json.gz") or name.endswith(".trace.json"):
        return True
    return name.startswith("trace_") and (name.endswith(".json.gz") or name.endswith(".json"))


def _is_frontend_trace(path: Path) -> bool:
    name = path.name.lower()
    return any(tok in name for tok in ("async_llm", "frontend", "api_server"))


_STAGE_HINT_RE = re.compile(r"stage[_-]?(\d+)", re.IGNORECASE)


def make_artifact(path: Path, base_dir: Path | None = None) -> ProfileArtifact:
    abs_str = str(path)
    art_id = f"art_{hashlib.sha1(abs_str.encode('utf-8')).hexdigest()[:10]}"
    if base_dir is not None:
        try:
            rel_path = str(path.relative_to(base_dir))
        except ValueError:
            rel_path = f"{path.parent.name}/{path.name}" if path.parent.name else path.name
    else:
        rel_path = f"{path.parent.name}/{path.name}" if path.parent.name else path.name
    m = _STAGE_HINT_RE.search(rel_path)
    stage_hint = f"stage_{m.group(1)}" if m else ""
    label = (
        f"{path.parent.name[-18:]}/{path.name}"
        if path.name.startswith("trace_rank") and path.parent.name
        else path.name
    )
    size_bytes = path.stat().st_size if path.is_file() else 0
    return ProfileArtifact(
        artifact_id=art_id,
        label=label,
        rel_path=rel_path,
        abs_path=abs_str,
        size_bytes=size_bytes,
        stage_hint=stage_hint,
    )


def _select_primary_trace(files: list[Path]) -> Path | None:
    if not files:
        return None
    worker_traces = [f for f in files if not _is_frontend_trace(f)]
    candidates = worker_traces if worker_traces else files
    candidates.sort(
        key=lambda p: ("rank-0" not in p.name and "tp0" not in p.name, -p.stat().st_size)
    )
    return candidates[0]


async def _wait_for_trace_files(
    profiler_dir: Path,
    prefix: str,
    before_files: set[Path],
    timeout_s: float = 30.0,
    expected_count: int = 1,
) -> list[Path]:
    """Wait until matching GPU worker trace files appear and stop growing on disk."""
    deadline = time.monotonic() + timeout_s
    fallback_deadline = deadline - min(3.0, timeout_s * 0.25)
    last_sizes: dict[Path, int] = {}
    stable_ticks = 0

    while time.monotonic() < deadline:
        if profiler_dir.is_dir():
            prefix_matches = [
                p
                for p in profiler_dir.rglob("*")
                if p.is_file()
                and _is_trace_file(p)
                and (prefix in p.name or prefix in str(p.relative_to(profiler_dir)))
            ]
            if not prefix_matches:
                prefix_matches = [
                    p
                    for p in profiler_dir.rglob("*")
                    if p.is_file() and _is_trace_file(p) and p not in before_files
                ]
            if prefix_matches:
                worker_matches = [p for p in prefix_matches if not _is_frontend_trace(p)]
                enough_workers = len(worker_matches) >= max(1, expected_count)
                curr_sizes = {p: p.stat().st_size for p in prefix_matches}
                if (
                    curr_sizes == last_sizes
                    and all(sz > 0 for sz in curr_sizes.values())
                    and (enough_workers or time.monotonic() >= fallback_deadline)
                ):
                    stable_ticks += 1
                    if stable_ticks >= 2:
                        return sorted(prefix_matches)
                else:
                    last_sizes = curr_sizes
                    stable_ticks = 0
        await asyncio.sleep(0.25)

    return sorted(last_sizes.keys())


class ProfileOrchestrator:
    """Coordinates start_profile -> proxy request -> stop_profile -> analyze trace safely."""

    def __init__(
        self,
        store: TelemetryStore,
        on_profile_state_change: Callable[[bool], None] | None = None,
    ) -> None:
        self.store = store
        self._locks: dict[str, asyncio.Lock] = {}
        self._on_profile_state_change = on_profile_state_change

    def _lock_for(self, instance_id: str) -> asyncio.Lock:
        lock = self._locks.get(instance_id)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[instance_id] = lock
        return lock

    async def run_profile(
        self,
        *,
        instance: InstanceConfig,
        adapter: EngineAdapter,
        client: httpx.AsyncClient,
        execute_request: Callable[[str], Awaitable[RequestTimingSummary]],
        mode: Literal["isolated", "live_window"] = "isolated",
        prompt_preview: str = "",
        delay_iterations: int = 0,
        max_iterations: int = 64,
        stages: list[int] | None = None,
        wait_flush_timeout_s: float = 30.0,
    ) -> ProfileRunRecord:
        lock = self._lock_for(instance.id)
        if lock.locked():
            raise ProfileBusyError(
                f"Instance '{instance.id}' already has a profile session running."
            )

        if mode == "isolated":
            latest = self.store.latest_metrics(instance.id)
            if latest is not None:
                running = latest.values.get("running_reqs", 0.0)
                waiting = latest.values.get("waiting_reqs", 0.0)
                if running > 0 or waiting > 0:
                    raise ProfileBusyError(
                        f"Instance '{instance.id}' is busy (running={int(running)}, "
                        f"waiting={int(waiting)}). Retry when idle or use mode='live_window'."
                    )

        if not instance.profiler_dir:
            raise ValueError(
                f"Instance '{instance.id}' has no profiler_dir configured. "
                "Set profiler_dir to the server's torch_profiler_dir first."
            )

        profiler_dir = Path(instance.profiler_dir)
        run_short = uuid.uuid4().hex[:10]
        profile_id = f"td_{run_short}"
        request_id = f"req_{run_short}"
        started_ms = int(time.time() * 1000)

        rec = ProfileRunRecord(
            profile_id=profile_id,
            instance_id=instance.id,
            request_id=request_id,
            mode=mode,
            status="running",
            started_ms=started_ms,
            prompt_preview=prompt_preview[:200],
        )
        self.store.save_profile_run(rec)

        async with lock:
            before_files: set[Path] = set()
            if profiler_dir.is_dir():
                before_files = {
                    p for p in profiler_dir.rglob("*") if p.is_file() and _is_trace_file(p)
                }

            params = ProfileTriggerParams(
                profile_prefix=profile_id,
                delay_iterations=delay_iterations,
                max_iterations=max_iterations,
                stages=stages,
            )
            profile_started = False
            req_summary: RequestTimingSummary | None = None
            if self._on_profile_state_change:
                self._on_profile_state_change(True)
            try:
                rec.capture_started_ms = int(time.time() * 1000)
                await adapter.start_profile(instance, client, params)
                profile_started = True
                req_summary = await execute_request(request_id)
                rec.request_metrics = req_summary
            except Exception as exc:
                rec.status = "failed"
                rec.error_message = str(exc)
                rec.capture_finished_ms = int(time.time() * 1000)
                rec.finished_ms = rec.capture_finished_ms
                self.store.save_profile_run(rec)
                raise
            finally:
                if profile_started:
                    with contextlib.suppress(Exception):
                        await adapter.stop_profile(instance, client, params)
                rec.capture_finished_ms = int(time.time() * 1000)
                if self._on_profile_state_change:
                    self._on_profile_state_change(False)

            rec.status = "analyzing"
            self.store.save_profile_run(rec)

            try:
                expected_count = len(stages) if stages and len(stages) > 1 else 1
                found = await _wait_for_trace_files(
                    profiler_dir,
                    profile_id,
                    before_files,
                    timeout_s=wait_flush_timeout_s,
                    expected_count=expected_count,
                )
                rec.trace_files = [str(p) for p in found]
                rec.artifacts = [make_artifact(p, profiler_dir) for p in found]
                primary = _select_primary_trace(found)
                if primary is not None:
                    prim_art = next((a for a in rec.artifacts if a.abs_path == str(primary)), None)
                    rec.primary_artifact_id = prim_art.artifact_id if prim_art else None
                    rec.analysis = await asyncio.to_thread(analyze_chrome_trace, primary)
                else:
                    rec.error_message = (
                        f"No trace files matching '{profile_id}*' appeared under {profiler_dir}."
                    )
                rec.status = "completed" if primary is not None else "failed"
                rec.finished_ms = int(time.time() * 1000)
                self.store.save_profile_run(rec)
                return rec
            except Exception as exc:
                rec.status = "failed"
                rec.error_message = f"Trace analysis failed: {exc}"
                rec.finished_ms = int(time.time() * 1000)
                self.store.save_profile_run(rec)
                raise
