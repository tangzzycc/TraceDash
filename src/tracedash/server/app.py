"""FastAPI application factory and background telemetry collectors."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from tracedash import __version__
from tracedash.config import Settings
from tracedash.core.hardware import HardwareCollector
from tracedash.core.kernel_lab import KernelCaptureRunner, discover_att_dispatches
from tracedash.core.models import AlertItem, InstanceConfig
from tracedash.core.profiler import ProfileOrchestrator
from tracedash.core.store import TelemetryStore
from tracedash.engines import EngineRegistry, default_registry
from tracedash.server.kernel_routes import build_kernel_router
from tracedash.server.routes import build_router

WEB_DIR = Path(__file__).resolve().parent.parent / "web"


class TraceDashState:
    """Shared runtime container bound to FastAPI app.state."""

    def __init__(
        self,
        settings: Settings,
        *,
        hardware: HardwareCollector | None = None,
        registry: EngineRegistry | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.settings = settings
        self.settings.data_dir.mkdir(parents=True, exist_ok=True)
        self.settings.imported_traces_dir.mkdir(parents=True, exist_ok=True)
        self.settings.kernel_captures_dir.mkdir(parents=True, exist_ok=True)
        self.store = TelemetryStore(
            settings.db_path,
            ring_capacity=settings.ring_capacity,
            retention_hours=settings.retention_hours,
        )
        self.hardware = hardware if hardware is not None else HardwareCollector()
        self.registry = registry if registry is not None else default_registry()
        self._owns_client = http_client is None
        self.client = http_client if http_client is not None else httpx.AsyncClient()
        self.high_freq_hardware = False
        self.orchestrator = ProfileOrchestrator(
            self.store,
            on_profile_state_change=self._set_high_freq_hardware,
        )
        self.kernel_runner = KernelCaptureRunner(self.settings.kernel_captures_dir, self.store)
        self._bg_tasks: list[asyncio.Task[None]] = []

    def _set_high_freq_hardware(self, active: bool) -> None:
        self.high_freq_hardware = active

    def current_alerts(self) -> list[AlertItem]:
        now_ms = int(time.time() * 1000)
        alerts: list[AlertItem] = []
        for hw in self.store.latest_hardware():
            if hw.kind == "host":
                ram_avail = hw.extra.get("ram_available_bytes")
                ram_tot = hw.mem_total_bytes or 0
                low_avail = ram_avail is not None and ram_tot > 0 and (ram_avail / ram_tot) < 0.12
                active_swap_out = (hw.extra.get("swap_out_delta_bytes") or 0) > 0
                psi_high = (hw.extra.get("psi_some_avg10") or 0.0) >= 5.0
                if (hw.swap_used_bytes or 0) > 256 * 1024**2 and (
                    low_avail or active_swap_out or psi_high
                ):
                    swap_gib = (hw.swap_used_bytes or 0) / 1024**3
                    avail_gib = (ram_avail or 0) / 1024**3
                    alerts.append(
                        AlertItem(
                            level="warning",
                            code="SWAP_PRESSURE",
                            source=hw.device_id,
                            message=(
                                f"Active memory pressure: swap {swap_gib:.2f} GiB, "
                                f"MemAvailable {avail_gib:.1f} GiB."
                            ),
                            timestamp_ms=now_ms,
                        )
                    )
            if hw.temp_c is not None and hw.temp_c >= 90.0:
                alerts.append(
                    AlertItem(
                        level="critical",
                        code="THERMAL_HIGH",
                        source=hw.device_id,
                        message=f"{hw.name} temperature is {hw.temp_c:.1f} C.",
                        timestamp_ms=now_ms,
                    )
                )
        for inst in self.store.list_instances():
            snap = self.store.latest_metrics(inst.id)
            if snap is None:
                continue
            if not snap.healthy:
                alerts.append(
                    AlertItem(
                        level="critical",
                        code="INSTANCE_UNHEALTHY",
                        source=inst.id,
                        message=(
                            f"Instance '{inst.name}' scrape failed: {snap.error or 'unreachable'}"
                        ),
                        timestamp_ms=now_ms,
                    )
                )
            elif snap.values.get("preemptions_rate", 0.0) > 0:
                alerts.append(
                    AlertItem(
                        level="warning",
                        code="KV_PREEMPTION",
                        source=inst.id,
                        message=f"Instance '{inst.name}' is experiencing KV cache preemptions.",
                        timestamp_ms=now_ms,
                    )
                )
            audio_rtf = snap.values.get("audio_rtf_p50") or snap.values.get("audio_rtf_mean")
            if audio_rtf is not None and audio_rtf >= 1.0:
                alerts.append(
                    AlertItem(
                        level="warning",
                        code="AUDIO_RTF_HIGH",
                        source=inst.id,
                        message=(
                            f"Instance '{inst.name}' audio RTF is "
                            f"{audio_rtf:.2f} (>= 1.0 real-time SLO)."
                        ),
                        timestamp_ms=now_ms,
                    )
                )
            underrun_p99 = snap.values.get("audio_underrun_ms_p99")
            if underrun_p99 is not None and underrun_p99 > 100.0:
                alerts.append(
                    AlertItem(
                        level="warning",
                        code="AUDIO_UNDERRUN",
                        source=inst.id,
                        message=(
                            f"Instance '{inst.name}' streaming audio underrun P99 "
                            f"is {underrun_p99:.0f} ms."
                        ),
                        timestamp_ms=now_ms,
                    )
                )
            for st_info in snap.extras.get("stages", []):
                w_reqs = st_info.get("waiting_reqs") or 0
                if w_reqs >= 4:
                    alerts.append(
                        AlertItem(
                            level="warning",
                            code="STAGE_QUEUE_BACKLOG",
                            source=f"{inst.id}:stage_{st_info.get('stage')}",
                            message=(
                                f"Stage {st_info.get('stage')} ({st_info.get('stage_type')}) "
                                f"has {int(w_reqs)} waiting requests."
                            ),
                            timestamp_ms=now_ms,
                        )
                    )
        return alerts

    async def register_initial_instances(self) -> None:
        for spec in self.settings.initial_instances:
            url = spec.url.rstrip("/")
            inst_id = f"{spec.engine_type}_{hashlib.sha1(url.encode()).hexdigest()[:8]}"
            adapter = self.registry.get(spec.engine_type)
            if adapter is None:
                adapter = await self.registry.detect(url, self.client) or self.registry.get("vllm")
            engine_type = adapter.engine_type if adapter else "vllm"
            caps = (
                adapter.capabilities()
                if adapter
                else InstanceConfig(id="x", name="x", engine_type="vllm", base_url=url).capabilities
            )
            inst = InstanceConfig(
                id=inst_id,
                name=spec.name or f"{engine_type} ({url.split('://')[-1]})",
                engine_type=engine_type,
                base_url=url,
                profiler_dir=spec.profiler_dir,
                capabilities=caps,
                created_at_ms=int(time.time() * 1000),
            )
            self.store.upsert_instance(inst)

        # Auto-import any --att-dir directories passed via `tracedash kernel-lab`
        for raw_dir in self.settings.initial_att_dirs:
            target = Path(raw_dir).expanduser()
            if not target.is_dir():
                continue
            resolved = target.resolve()
            dispatches = await asyncio.to_thread(discover_att_dispatches, resolved)
            if not dispatches:
                continue
            existing = next(
                (
                    c
                    for c in self.store.list_kernel_captures(limit=200)
                    if str(Path(c["dir_path"]).resolve()) == str(resolved)
                ),
                None,
            )
            if existing:
                existing["dispatches"] = dispatches
                self.store.save_kernel_capture(existing)
                continue
            now_ms = int(time.time() * 1000)
            cap_id = f"kl_{hashlib.sha1(str(resolved).encode()).hexdigest()[:10]}"
            self.store.save_kernel_capture(
                {
                    "capture_id": cap_id,
                    "name": (
                        dispatches[0]["short_name"]
                        if len(dispatches) == 1
                        else resolved.name
                    ),
                    "mode": "imported",
                    "status": "done",
                    "dir_path": str(resolved),
                    "command": f"import {resolved}",
                    "kernel_regex": "",
                    "created_ms": now_ms,
                    "finished_ms": now_ms,
                    "dispatches": dispatches,
                    "log_tail": (
                        f"Auto-imported {len(dispatches)} ATT dispatch(es) from {resolved}.\n"
                    ),
                    "error_message": None,
                }
            )

    async def start_background_tasks(self) -> None:
        await self.register_initial_instances()
        self._bg_tasks = [
            asyncio.create_task(self._hardware_loop(), name="tracedash-hw"),
            asyncio.create_task(self._metrics_loop(), name="tracedash-metrics"),
            asyncio.create_task(self._flush_loop(), name="tracedash-flush"),
        ]

    async def stop_background_tasks(self) -> None:
        for task in self._bg_tasks:
            task.cancel()
        for task in self._bg_tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._bg_tasks.clear()
        self.store.close()
        if self._owns_client:
            await self.client.aclose()

    async def _hardware_loop(self) -> None:
        while True:
            samples = await asyncio.to_thread(self.hardware.sample_all)
            if samples:
                self.store.record_hardware(samples)
            interval = (
                self.settings.hardware_profile_interval_s
                if self.high_freq_hardware
                else self.settings.hardware_interval_s
            )
            await asyncio.sleep(max(0.1, interval))

    async def _metrics_loop(self) -> None:
        while True:
            instances = self.store.list_instances()
            for inst in instances:
                adapter = self.registry.get(inst.engine_type)
                if adapter is None:
                    continue
                snap = await adapter.scrape_metrics(inst, self.client)
                self.store.record_metrics(snap)
            await asyncio.sleep(max(0.2, self.settings.metrics_interval_s))

    async def _flush_loop(self) -> None:
        tick = 0
        while True:
            await asyncio.sleep(2.0)
            await asyncio.to_thread(self.store.flush)
            tick += 1
            if tick % 150 == 0:
                await asyncio.to_thread(self.store.prune_expired)


def create_app(
    settings: Settings | None = None,
    *,
    hardware: HardwareCollector | None = None,
    registry: EngineRegistry | None = None,
    http_client: httpx.AsyncClient | None = None,
    start_collectors: bool = True,
) -> FastAPI:
    cfg = settings if settings is not None else Settings()
    state = TraceDashState(cfg, hardware=hardware, registry=registry, http_client=http_client)

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if start_collectors:
            await state.start_background_tasks()
        else:
            await state.register_initial_instances()
        try:
            yield
        finally:
            await state.stop_background_tasks()

    app = FastAPI(title="TraceDash", version=__version__, lifespan=lifespan)
    app.state.td = state
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def no_cache_web_assets(request: Request, call_next: Any) -> Response:
        response = await call_next(request)
        p = request.url.path
        if p == "/" or p.startswith(("/js/", "/css/")):
            response.headers["Cache-Control"] = "no-store, max-age=0"
        return response

    app.include_router(build_router())
    app.include_router(build_kernel_router())

    if WEB_DIR.is_dir():
        for subdir in ("css", "js", "vendor", "fonts"):
            sub_path = WEB_DIR / subdir
            if sub_path.is_dir():
                app.mount(f"/{subdir}", StaticFiles(directory=str(sub_path)), name=f"web-{subdir}")

        index_html = WEB_DIR / "index.html"
        if index_html.is_file():

            @app.get("/", include_in_schema=False)
            async def serve_index() -> FileResponse:
                return FileResponse(index_html)

    return app
