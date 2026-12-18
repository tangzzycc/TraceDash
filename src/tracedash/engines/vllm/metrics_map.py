"""Metric normalization map for upstream vLLM 0.35.0 Prometheus metrics."""

from __future__ import annotations

from tracedash.core.prom_parser import PromSnapshot, RateAndQuantileCalculator

# Histogram metric base names mapped to normalized TraceDash prefixes (values converted s -> ms).
VLLM_LATENCY_HISTOGRAMS: dict[str, str] = {
    "vllm:time_to_first_token_seconds": "ttft_ms",
    "vllm:request_time_per_output_token_seconds": "tpot_ms",
    "vllm:inter_token_latency_seconds": "itl_ms",
    "vllm:e2e_request_latency_seconds": "e2e_ms",
    "vllm:request_queue_time_seconds": "queue_ms",
    "vllm:request_prefill_time_seconds": "prefill_ms",
    "vllm:request_decode_time_seconds": "decode_ms",
    "vllm:request_inference_time_seconds": "inference_ms",
}

VLLM_TOKEN_HISTOGRAMS: dict[str, str] = {
    "vllm:request_prompt_tokens": "req_prompt_tokens",
    "vllm:request_generation_tokens": "req_gen_tokens",
    "vllm:iteration_tokens_total": "iter_tokens",
}


def normalize_vllm_metrics(
    instance_id: str,
    snap: PromSnapshot,
    calc: RateAndQuantileCalculator,
) -> tuple[dict[str, float], dict[str, float]]:
    """Transform a parsed vLLM PromSnapshot into normalized gauges, rates, and latency quantiles."""
    values: dict[str, float] = {}
    s = snap.scalars

    # Concurrency & scheduler gauges
    if "vllm:num_requests_running" in s:
        values["running_reqs"] = round(s["vllm:num_requests_running"], 2)
    if "vllm:num_requests_waiting" in s:
        values["waiting_reqs"] = round(s["vllm:num_requests_waiting"], 2)
    if "vllm:kv_cache_usage_perc" in s:
        raw_kv = s["vllm:kv_cache_usage_perc"]
        values["kv_cache_usage_pct"] = round(raw_kv * 100.0 if raw_kv <= 1.0 else raw_kv, 2)
    if "vllm:watermark_requests" in s:
        values["watermark_reqs"] = round(s["vllm:watermark_requests"], 2)

    # Throughput rates from counters (handle both _total and bare names)
    gen_rate = calc.counter_rate(
        instance_id, snap, ("vllm:generation_tokens_total", "vllm:generation_tokens")
    )
    prompt_rate = calc.counter_rate(
        instance_id, snap, ("vllm:prompt_tokens_total", "vllm:prompt_tokens")
    )
    cached_prompt_rate = calc.counter_rate(
        instance_id, snap, ("vllm:prompt_tokens_cached_total", "vllm:prompt_tokens_cached")
    )
    req_rate = calc.counter_rate(
        instance_id, snap, ("vllm:request_success_total", "vllm:request_success")
    )
    preempt_rate = calc.counter_rate(
        instance_id, snap, ("vllm:num_preemptions_total", "vllm:num_preemptions")
    )
    values["gen_tok_s"] = round(gen_rate, 2)
    values["prompt_tok_s"] = round(prompt_rate, 2)
    values["cached_prompt_tok_s"] = round(cached_prompt_rate, 2)
    values["req_success_rate"] = round(req_rate, 3)
    values["preemptions_rate"] = round(preempt_rate, 3)

    # Windowed prefix cache & multimodal cache hit ratios
    pc_hits = calc.counter_delta(
        instance_id, snap, ("vllm:prefix_cache_hits_total", "vllm:prefix_cache_hits")
    )
    pc_queries = calc.counter_delta(
        instance_id, snap, ("vllm:prefix_cache_queries_total", "vllm:prefix_cache_queries")
    )
    if pc_queries > 0:
        values["prefix_cache_hit_rate_pct"] = round(100.0 * pc_hits / pc_queries, 2)
    else:
        cum_hits = s.get("vllm:prefix_cache_hits_total", s.get("vllm:prefix_cache_hits", 0.0))
        cum_q = s.get("vllm:prefix_cache_queries_total", s.get("vllm:prefix_cache_queries", 0.0))
        if cum_q > 0:
            values["prefix_cache_hit_rate_pct"] = round(100.0 * cum_hits / cum_q, 2)

    mm_hits = calc.counter_delta(
        instance_id, snap, ("vllm:mm_cache_hits_total", "vllm:mm_cache_hits")
    )
    mm_q = calc.counter_delta(
        instance_id, snap, ("vllm:mm_cache_queries_total", "vllm:mm_cache_queries")
    )
    if mm_q > 0:
        values["mm_cache_hit_rate_pct"] = round(100.0 * mm_hits / mm_q, 2)

    # Latency histograms (seconds -> milliseconds)
    for prom_base, target_prefix in VLLM_LATENCY_HISTOGRAMS.items():
        stats = calc.histogram_window_stats(instance_id, snap, prom_base, scale=1000.0)
        for stat_key, stat_val in stats.items():
            values[f"{target_prefix}_{stat_key}"] = stat_val

    for prom_base, target_prefix in VLLM_TOKEN_HISTOGRAMS.items():
        stats = calc.histogram_window_stats(instance_id, snap, prom_base, scale=1.0)
        for stat_key, stat_val in stats.items():
            values[f"{target_prefix}_{stat_key}"] = stat_val

    # KV block lifetime metrics (seconds)
    reuse_stats = calc.histogram_window_stats(
        instance_id, snap, "vllm:kv_block_reuse_gap_seconds", scale=1.0
    )
    if "p50" in reuse_stats:
        values["kv_block_reuse_gap_s_p50"] = reuse_stats["p50"]

    raw_counters = {
        "prompt_tokens_total": s.get("vllm:prompt_tokens_total", s.get("vllm:prompt_tokens", 0.0)),
        "generation_tokens_total": s.get(
            "vllm:generation_tokens_total", s.get("vllm:generation_tokens", 0.0)
        ),
        "request_success_total": s.get(
            "vllm:request_success_total", s.get("vllm:request_success", 0.0)
        ),
        "num_preemptions_total": s.get(
            "vllm:num_preemptions_total", s.get("vllm:num_preemptions", 0.0)
        ),
    }
    calc.commit(instance_id, snap)
    return values, raw_counters
