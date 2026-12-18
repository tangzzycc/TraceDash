"""EngineAdapter implementation for standalone vLLM servers."""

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
from tracedash.engines.vllm.metrics_map import normalize_vllm_metrics


class VLLMEngineAdapter:
    """Monitors and profiles a standalone vLLM OpenAI-compatible server."""

    engine_type = "vllm"

    def __init__(self) -> None:
        self._calc = RateAndQuantileCalculator()

    def capabilities(self) -> EngineCapabilities:
        return EngineCapabilities(
            has_prometheus_metrics=True,
            has_stage_topology=False,
            has_audio_modality=False,
            has_diffusion_modality=False,
            supports_online_profiling=True,
            supports_stage_profiling=False,
            supports_otlp_traces=True,
            supports_execution_summary=False,
            profiler_formats=["torch_chrome_trace"],
            preferred_accelerators=["rocm_gpu", "cuda_gpu"],
        )

    async def detect(self, base_url: str, client: httpx.AsyncClient) -> float:
        try:
            resp = await client.get(f"{base_url}/metrics", timeout=3.0)
        except httpx.HTTPError:
            return 0.0
        if resp.status_code != 200:
            return 0.0
        text = resp.text
        if "vllm_omni:" in text:
            # Leave multi-stage vLLM-Omni instances for the dedicated v0.2 vllm_omni plugin.
            return 0.1
        if "vllm:" in text:
            return 0.95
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
            values, raw_counters = normalize_vllm_metrics(instance.id, snap, self._calc)
            return NormalizedMetrics(
                timestamp_ms=ts_ms,
                instance_id=instance.id,
                engine_type=self.engine_type,
                values=values,
                raw_counters=raw_counters,
                models=sorted(snap.models),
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
        payload: dict[str, Any] = {"profile_prefix": params.profile_prefix}
        if params.delay_iterations > 0:
            payload["delay_iterations"] = params.delay_iterations
        if params.max_iterations > 0:
            payload["max_iterations"] = params.max_iterations
        if params.profiler_kwargs:
            payload["profiler_kwargs"] = params.profiler_kwargs

        resp = await client.post(
            f"{instance.base_url}/start_profile",
            json=payload,
            timeout=15.0,
        )
        if resp.status_code == 404:
            raise RuntimeError(
                "vLLM server returned 404 on /start_profile. Start vLLM with "
                '--profiler-config \'{"profiler":"torch","torch_profiler_dir":"/abs/path"}\'.'
            )
        resp.raise_for_status()
        return {"status": resp.status_code, "payload": payload}

    async def stop_profile(
        self,
        instance: InstanceConfig,
        client: httpx.AsyncClient,
        params: ProfileTriggerParams | None = None,
    ) -> dict[str, Any]:
        resp = await client.post(f"{instance.base_url}/stop_profile", timeout=60.0)
        resp.raise_for_status()
        return {"status": resp.status_code}
