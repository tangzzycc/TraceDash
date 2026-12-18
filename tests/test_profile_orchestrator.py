"""Unit tests for ProfileOrchestrator state transitions, locking, and failure cleanup."""

from __future__ import annotations

import gzip
import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from tracedash.core.models import (
    EngineCapabilities,
    HealthStatus,
    InstanceConfig,
    NormalizedMetrics,
    RequestTimingSummary,
)
from tracedash.core.profiler.orchestrator import ProfileBusyError, ProfileOrchestrator
from tracedash.core.store import TelemetryStore
from tracedash.engines.base import ProfileTriggerParams


class _FakeAdapter:
    engine_type = "vllm"

    def __init__(self, profiler_dir: Path) -> None:
        self.profiler_dir = profiler_dir
        self.started: list[ProfileTriggerParams] = []
        self.stopped: int = 0

    async def detect(self, base_url: str, client: httpx.AsyncClient) -> float:
        return 1.0

    def capabilities(self) -> EngineCapabilities:
        return EngineCapabilities(supports_online_profiling=True)

    async def health(self, instance: InstanceConfig, client: httpx.AsyncClient) -> HealthStatus:
        return HealthStatus(healthy=True)

    async def scrape_metrics(
        self, instance: InstanceConfig, client: httpx.AsyncClient
    ) -> NormalizedMetrics:
        return NormalizedMetrics(
            timestamp_ms=1000, instance_id=instance.id, engine_type="vllm", values={}
        )

    async def start_profile(
        self, instance: InstanceConfig, client: httpx.AsyncClient, params: ProfileTriggerParams
    ) -> dict[str, Any]:
        self.started.append(params)
        return {"status": 200}

    async def stop_profile(
        self,
        instance: InstanceConfig,
        client: httpx.AsyncClient,
        params: ProfileTriggerParams | None = None,
    ) -> dict[str, Any]:
        self.stopped += 1
        prefix = params.profile_prefix if params else "unknown"
        # Write both a frontend trace (CPU-only) and a rank-0 GPU worker trace.
        fe = self.profiler_dir / f"{prefix}_frontend_1.pt.trace.json.gz"
        fe.write_bytes(gzip.compress(json.dumps({"traceEvents": []}).encode()))
        worker = self.profiler_dir / f"{prefix}_rank-0_1.pt.trace.json.gz"
        worker.write_bytes(
            gzip.compress(
                json.dumps(
                    {
                        "traceEvents": [
                            {"name": "Cijk_GEMM", "cat": "kernel", "ts": 100.0, "dur": 500.0}
                        ]
                    }
                ).encode()
            )
        )
        return {"status": 200}


@pytest.mark.asyncio
async def test_orchestrator_end_to_end_and_isolated_guard(tmp_path: Path) -> None:
    store = TelemetryStore(tmp_path / "td.db")
    prof_dir = tmp_path / "traces"
    prof_dir.mkdir()
    inst = InstanceConfig(
        id="v1",
        name="vLLM",
        engine_type="vllm",
        base_url="http://127.0.0.1:8000",
        profiler_dir=str(prof_dir),
    )
    store.upsert_instance(inst)
    adapter = _FakeAdapter(prof_dir)
    state_changes: list[bool] = []
    orch = ProfileOrchestrator(store, on_profile_state_change=state_changes.append)

    # Busy instance rejected in isolated mode.
    store.record_metrics(
        NormalizedMetrics(
            timestamp_ms=1000,
            instance_id="v1",
            engine_type="vllm",
            values={"running_reqs": 2.0, "waiting_reqs": 0.0},
        )
    )
    async with httpx.AsyncClient() as client:
        with pytest.raises(ProfileBusyError):
            await orch.run_profile(
                instance=inst,
                adapter=adapter,
                client=client,
                execute_request=lambda rid: _dummy_req(rid),
                mode="isolated",
            )

        # Idle instance succeeds and selects worker rank-0 trace over frontend trace.
        store.record_metrics(
            NormalizedMetrics(
                timestamp_ms=2000,
                instance_id="v1",
                engine_type="vllm",
                values={"running_reqs": 0.0, "waiting_reqs": 0.0},
            )
        )
        rec = await orch.run_profile(
            instance=inst,
            adapter=adapter,
            client=client,
            execute_request=_dummy_req,
            mode="isolated",
            prompt_preview="Explain attention",
            wait_flush_timeout_s=5.0,
        )
        assert rec.status == "completed"
        assert adapter.stopped == 1
        assert state_changes == [True, False]
        assert rec.analysis is not None
        assert "rank-0" in rec.analysis.trace_file
        assert rec.analysis.gpu_busy_union_ms == 0.5

        # Request error still triggers stop_profile in finally.
        async def _boom(rid: str) -> RequestTimingSummary:
            raise RuntimeError("upstream 500")

        with pytest.raises(RuntimeError, match="upstream 500"):
            await orch.run_profile(
                instance=inst,
                adapter=adapter,
                client=client,
                execute_request=_boom,
                mode="live_window",
            )
        assert adapter.stopped == 2
        assert state_changes == [True, False, True, False]
    store.close()


async def _dummy_req(rid: str) -> RequestTimingSummary:
    return RequestTimingSummary(
        request_id=rid,
        model="Qwen3.5-4B",
        prompt_preview="Explain attention",
        output_text="Attention computes weighted sums.",
        ttft_ms=42.0,
        e2e_ms=120.0,
        output_tokens=8,
        tok_per_s=66.7,
    )
