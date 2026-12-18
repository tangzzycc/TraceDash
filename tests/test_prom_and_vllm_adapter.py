"""Tests for Prometheus parsing, rate/quantile math, and the standalone vLLM plugin."""

from __future__ import annotations

import json

import httpx
import pytest

from tracedash.core.models import InstanceConfig
from tracedash.core.prom_parser import (
    RateAndQuantileCalculator,
    histogram_quantile,
    parse_prometheus_text,
)
from tracedash.engines.base import ProfileTriggerParams
from tracedash.engines.registry import default_registry
from tracedash.engines.vllm.adapter import VLLMEngineAdapter
from tracedash.engines.vllm.metrics_map import normalize_vllm_metrics

SAMPLE_VLLM_T1 = """
# HELP vllm:num_requests_running Number of requests in model execution batches.
# TYPE vllm:num_requests_running gauge
vllm:num_requests_running{engine="0",model_name="Qwen/Qwen3.5-4B"} 2.0
vllm:num_requests_waiting{engine="0",model_name="Qwen/Qwen3.5-4B"} 1.0
vllm:kv_cache_usage_perc{engine="0",model_name="Qwen/Qwen3.5-4B"} 0.345
vllm:prompt_tokens_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 1000.0
vllm:generation_tokens_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 500.0
vllm:prompt_tokens_cached_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 200.0
vllm:request_success_total{engine="0",finished_reason="stop",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:prefix_cache_hits_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 400.0
vllm:prefix_cache_queries_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 1000.0
vllm:time_to_first_token_seconds_bucket{engine="0",le="0.05",model_name="Qwen/Qwen3.5-4B"} 2.0
vllm:time_to_first_token_seconds_bucket{engine="0",le="0.1",model_name="Qwen/Qwen3.5-4B"} 8.0
vllm:time_to_first_token_seconds_bucket{engine="0",le="0.5",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:time_to_first_token_seconds_bucket{engine="0",le="+Inf",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:time_to_first_token_seconds_sum{engine="0",model_name="Qwen/Qwen3.5-4B"} 0.85
vllm:time_to_first_token_seconds_count{engine="0",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:request_prefill_time_seconds_bucket{engine="0",le="0.1",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:request_prefill_time_seconds_bucket{engine="0",le="+Inf",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:request_prefill_time_seconds_sum{engine="0",model_name="Qwen/Qwen3.5-4B"} 0.5
vllm:request_prefill_time_seconds_count{engine="0",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:request_decode_time_seconds_bucket{engine="0",le="1.0",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:request_decode_time_seconds_bucket{engine="0",le="+Inf",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:request_decode_time_seconds_sum{engine="0",model_name="Qwen/Qwen3.5-4B"} 6.0
vllm:request_decode_time_seconds_count{engine="0",model_name="Qwen/Qwen3.5-4B"} 10.0
"""

SAMPLE_VLLM_T2 = """
vllm:num_requests_running{engine="0",model_name="Qwen/Qwen3.5-4B"} 4.0
vllm:num_requests_waiting{engine="0",model_name="Qwen/Qwen3.5-4B"} 0.0
vllm:kv_cache_usage_perc{engine="0",model_name="Qwen/Qwen3.5-4B"} 0.512
vllm:prompt_tokens_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 1400.0
vllm:generation_tokens_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 700.0
vllm:prompt_tokens_cached_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 400.0
vllm:request_success_total{engine="0",finished_reason="stop",model_name="Qwen/Qwen3.5-4B"} 14.0
vllm:prefix_cache_hits_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 700.0
vllm:prefix_cache_queries_total{engine="0",model_name="Qwen/Qwen3.5-4B"} 1400.0
vllm:time_to_first_token_seconds_bucket{engine="0",le="0.05",model_name="Qwen/Qwen3.5-4B"} 2.0
vllm:time_to_first_token_seconds_bucket{engine="0",le="0.1",model_name="Qwen/Qwen3.5-4B"} 10.0
vllm:time_to_first_token_seconds_bucket{engine="0",le="0.5",model_name="Qwen/Qwen3.5-4B"} 14.0
vllm:time_to_first_token_seconds_bucket{engine="0",le="+Inf",model_name="Qwen/Qwen3.5-4B"} 14.0
vllm:time_to_first_token_seconds_sum{engine="0",model_name="Qwen/Qwen3.5-4B"} 1.65
vllm:time_to_first_token_seconds_count{engine="0",model_name="Qwen/Qwen3.5-4B"} 14.0
"""


def test_prom_parser_and_vllm_metric_normalization() -> None:
    calc = RateAndQuantileCalculator()
    s1 = parse_prometheus_text(SAMPLE_VLLM_T1, timestamp_s=100.0)
    assert "Qwen/Qwen3.5-4B" in s1.models
    v1, raw1 = normalize_vllm_metrics("inst1", s1, calc)
    assert v1["running_reqs"] == 2.0
    assert v1["kv_cache_usage_pct"] == 34.5
    assert v1["prefix_cache_hit_rate_pct"] == 40.0
    assert v1["ttft_ms_mean"] == 85.0
    assert v1["prefill_ms_mean"] == 50.0
    assert v1["decode_ms_mean"] == 600.0
    assert raw1["generation_tokens_total"] == 500.0

    s2 = parse_prometheus_text(SAMPLE_VLLM_T2, timestamp_s=102.0)
    v2, _ = normalize_vllm_metrics("inst1", s2, calc)
    assert v2["gen_tok_s"] == 100.0
    assert v2["prompt_tok_s"] == 200.0
    assert v2["req_success_rate"] == 2.0
    assert v2["prefix_cache_hit_rate_pct"] == 75.0
    # Windowed TTFT: delta_sum=0.80 over 4 reqs -> 200ms mean; buckets [0, 2, 4] -> p50=100ms
    assert v2["ttft_ms_mean"] == 200.0
    assert v2["ttft_ms_p50"] == 100.0


def test_histogram_quantile_interpolation() -> None:
    q = histogram_quantile(0.5, {0.1: 0.0, 0.2: 10.0, float("inf"): 10.0})
    assert q is not None
    assert abs(q - 0.15) < 1e-6


@pytest.mark.asyncio
async def test_vllm_adapter_detect_health_and_profile() -> None:
    recorded_profile_bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/metrics":
            if request.url.host == "omni.local":
                return httpx.Response(
                    200, text="vllm_omni:audio_rtf_count 1\nvllm:num_requests_running 0\n"
                )
            return httpx.Response(200, text=SAMPLE_VLLM_T1)
        if request.url.path == "/health":
            return httpx.Response(200)
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "Qwen/Qwen3.5-4B"}]})
        if request.url.path == "/start_profile":
            recorded_profile_bodies.append(json.loads(request.content.decode()))
            return httpx.Response(200)
        if request.url.path == "/stop_profile":
            return httpx.Response(200)
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        registry = default_registry()
        detected = await registry.detect("http://vllm.local:8000", client)
        assert detected is not None
        assert detected.engine_type == "vllm"

        adapter = VLLMEngineAdapter()
        assert await adapter.detect("http://omni.local:8091", client) < 0.5

        inst = InstanceConfig(
            id="v1",
            name="vLLM",
            engine_type="vllm",
            base_url="http://vllm.local:8000",
            capabilities=adapter.capabilities(),
        )
        health = await adapter.health(inst, client)
        assert health.healthy is True
        assert health.models == ["Qwen/Qwen3.5-4B"]

        metrics = await adapter.scrape_metrics(inst, client)
        assert metrics.healthy is True
        assert metrics.values["running_reqs"] == 2.0

        await adapter.start_profile(
            inst,
            client,
            ProfileTriggerParams(profile_prefix="td_abc123", max_iterations=32),
        )
        await adapter.stop_profile(inst, client)
        assert recorded_profile_bodies == [{"profile_prefix": "td_abc123", "max_iterations": 32}]
