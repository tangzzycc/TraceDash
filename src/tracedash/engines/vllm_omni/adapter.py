"""EngineAdapter implementation for multi-stage multimodal vLLM-Omni servers."""

from __future__ import annotations

import time
from typing import Any

import httpx

from tracedash.core.models import (
    EngineCapabilities,
    HealthStatus,
    InstanceConfig,
    NormalizedMetrics,
)
from tracedash.core.prom_parser import RateAndQuantileCalculator, parse_prometheus_text
from tracedash.engines.base import ProfileTriggerParams
from tracedash.engines.vllm_omni.metrics_map import normalize_vllm_omni_metrics


class VLLMOmniEngineAdapter:
    """Monitors and profiles a vLLM-Omni multi-stage multimodal server."""

    engine_type = "vllm_omni"

    def __init__(self) -> None:
        self._calc = RateAndQuantileCalculator()

    def capabilities(self) -> EngineCapabilities:
        return EngineCapabilities(
            has_prometheus_metrics=True,
            has_stage_topology=True,
            has_audio_modality=True,
            has_diffusion_modality=True,
            supports_online_profiling=True,
            supports_stage_profiling=True,
            supports_otlp_traces=True,
            supports_execution_summary=False,
            profiler_formats=["torch_chrome_trace"],
            preferred_accelerators=["rocm_gpu", "cuda_gpu"],
        )

    async def detect(self, base_url: str, client: httpx.AsyncClient) -> float:
        # 1. Primary signal: vllm_omni:* families on /metrics
        try:
            resp = await client.get(f"{base_url}/metrics", timeout=3.0)
            if resp.status_code == 200 and "vllm_omni:" in resp.text:
                return 0.98
        except httpx.HTTPError:
            return 0.0

        # 2. Cold-start fallback before first request emits samples: inspect OpenAPI schema
        try:
            oa = await client.get(f"{base_url}/openapi.json", timeout=3.0)
            if oa.status_code == 200:
                paths = oa.json().get("paths", {})
                if any(
                    p in paths
                    for p in ("/v1/omni/sleep", "/v1/omni/wakeup", "/v1/audio/speech", "/v1/videos")
                ):
                    return 0.92
        except Exception:
            pass
        return 0.0

    async def health(self, instance: InstanceConfig, client: httpx.AsyncClient) -> HealthStatus:
        t0 = time.perf_counter()
        models: list[str] = []
        try:
            h_resp = await client.get(f"{instance.base_url}/health", timeout=3.0)
            latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            if h_resp.status_code != 200:
                return HealthStatus(
                    healthy=False,
                    latency_ms=latency_ms,
                    error=f"/health returned HTTP {h_resp.status_code}",
                )
            m_resp = await client.get(f"{instance.base_url}/v1/models", timeout=3.0)
            if m_resp.status_code == 200:
                data = m_resp.json().get("data", [])
                models = [
                    str(item["id"]) for item in data if isinstance(item, dict) and "id" in item
                ]
            return HealthStatus(healthy=True, latency_ms=latency_ms, models=models)
        except Exception as exc:
            return HealthStatus(healthy=False, error=str(exc))

    async def scrape_metrics(
        self, instance: InstanceConfig, client: httpx.AsyncClient
    ) -> NormalizedMetrics:
        now_s = time.time()
        ts_ms = int(now_s * 1000)
        try:
            resp = await client.get(f"{instance.base_url}/metrics", timeout=3.0)
            if resp.status_code != 200:
                return NormalizedMetrics(
                    timestamp_ms=ts_ms,
                    instance_id=instance.id,
                    engine_type=self.engine_type,
                    healthy=False,
                    error=f"/metrics returned HTTP {resp.status_code}",
                )
            snap = parse_prometheus_text(resp.text, timestamp_s=now_s)
            values, raw_counters, extras = normalize_vllm_omni_metrics(
                instance.id, snap, self._calc
            )
            return NormalizedMetrics(
                timestamp_ms=ts_ms,
                instance_id=instance.id,
                engine_type=self.engine_type,
                values=values,
                raw_counters=raw_counters,
                models=sorted(snap.models),
                extras=extras,
                healthy=True,
            )
        except Exception as exc:
            return NormalizedMetrics(
                timestamp_ms=ts_ms,
                instance_id=instance.id,
                engine_type=self.engine_type,
                healthy=False,
                error=str(exc),
            )

    async def start_profile(
        self,
        instance: InstanceConfig,
        client: httpx.AsyncClient,
        params: ProfileTriggerParams,
    ) -> dict[str, Any]:
        # Matches vllm_omni/entrypoints/openai/api_server.py ProfileRequest
        payload: dict[str, Any] = {"profile_prefix": params.profile_prefix}
        if params.stages is not None:
            payload["stages"] = params.stages
        if params.delay_iterations > 0:
            payload["delay_iterations"] = params.delay_iterations
        if params.max_iterations > 0:
            payload["max_iterations"] = params.max_iterations
        if params.profiler_kwargs:
            payload["profiler_kwargs"] = params.profiler_kwargs

        resp = await client.post(
            f"{instance.base_url}/start_profile",
            json=payload,
            timeout=20.0,
        )
        if resp.status_code == 404:
            raise RuntimeError(
                "vLLM-Omni server returned 404 on /start_profile. Start with "
                '--profiler-config \'{"profiler":"torch","torch_profiler_dir":"/abs/path"}\' '
                "or enable profiler_config in the deploy YAML."
            )
        resp.raise_for_status()
        return {"status": resp.status_code, "payload": payload}

    async def stop_profile(
        self,
        instance: InstanceConfig,
        client: httpx.AsyncClient,
        params: ProfileTriggerParams | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if params is not None and params.stages is not None:
            payload["stages"] = params.stages
        resp = await client.post(
            f"{instance.base_url}/stop_profile",
            json=payload if payload else None,
            timeout=90.0,
        )
        resp.raise_for_status()
        return {"status": resp.status_code}
