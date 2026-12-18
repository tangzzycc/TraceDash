"""Prometheus metric normalization for multi-stage multimodal vLLM-Omni servers.

Covers all ``vllm_omni:*`` metric families (pipeline, per-stage, cross-stage connector
transfers, audio/TTS, diffusion/image/video, realtime VAD/Live/Duplex) as well as
stage/replica-relabeled upstream ``vllm:*`` AR metrics.
"""

from __future__ import annotations

import re
from typing import Any

from tracedash.core.prom_parser import PromSnapshot, RateAndQuantileCalculator

_STAGE_KEY_RE = re.compile(r"[^a-zA-Z0-9_]+")


def _safe_stage_key(stage: str) -> str:
    cleaned = _STAGE_KEY_RE.sub("_", stage.strip()).strip("_").lower()
    return cleaned or "0"


def _stage_sort_key(stage: str) -> tuple[int, int, str]:
    if stage.isdigit():
        return (0, int(stage), stage)
    m = re.search(r"(\d+)", stage)
    if m:
        return (1, int(m.group(1)), stage)
    return (2, 0, stage)


def _sum_labeled_scalar(snap: PromSnapshot, names: tuple[str, ...], label: str) -> dict[str, float]:
    out: dict[str, float] = {}
    for name in names:
        rows = snap.labeled_scalars.get(name)
        if not rows:
            continue
        for labels, val in rows:
            key = labels.get(label)
            if key is None:
                continue
            out[key] = out.get(key, 0.0) + val
        if out:
            return out
    return out


def _max_labeled_scalar(snap: PromSnapshot, names: tuple[str, ...], label: str) -> dict[str, float]:
    out: dict[str, float] = {}
    for name in names:
        rows = snap.labeled_scalars.get(name)
        if not rows:
            continue
        for labels, val in rows:
            key = labels.get(label)
            if key is None:
                continue
            if key not in out or val > out[key]:
                out[key] = val
        if out:
            return out
    return out


def _avg_labeled_scalar(snap: PromSnapshot, names: tuple[str, ...], label: str) -> dict[str, float]:
    sums: dict[str, float] = {}
    counts: dict[str, int] = {}
    for name in names:
        rows = snap.labeled_scalars.get(name)
        if not rows:
            continue
        for labels, val in rows:
            key = labels.get(label)
            if key is None:
                continue
            sums[key] = sums.get(key, 0.0) + val
            counts[key] = counts.get(key, 0) + 1
        if sums:
            return {k: sums[k] / counts[k] for k in sums}
    return {}


def _scalar_or_zero(snap: PromSnapshot, names: tuple[str, ...]) -> float:
    for name in names:
        if name in snap.scalars:
            return snap.scalars[name]
    return 0.0


def _first_present(snap: PromSnapshot, names: tuple[str, ...]) -> float | None:
    for name in names:
        if name in snap.scalars:
            return snap.scalars[name]
    return None


def _has_nonzero_metric(snap: PromSnapshot, prefixes: tuple[str, ...]) -> bool:
    for m, val in snap.scalars.items():
        if m.endswith("_created") or val <= 0.0:
            continue
        for p in prefixes:
            if m.startswith(p):
                return True
    for m, hist in snap.histograms.items():
        if hist.total_count <= 0.0:
            continue
        for p in prefixes:
            if m.startswith(p):
                return True
    return False


def _add_hist_stats(
    values: dict[str, float],
    prefix: str,
    stats: dict[str, float],
) -> None:
    for stat_key, val in stats.items():
        if stat_key in ("mean", "p50", "p90", "p99"):
            values[f"{prefix}_{stat_key}"] = val


def normalize_vllm_omni_metrics(
    instance_id: str,
    snap: PromSnapshot,
    calc: RateAndQuantileCalculator,
) -> tuple[dict[str, float], dict[str, float], dict[str, Any]]:
    """Normalize a vLLM-Omni Prometheus scrape into flat series + rich stage/edge topology."""
    values: dict[str, float] = {}
    raw_counters: dict[str, float] = {}

    # ------------------------------------------------------------------
    # 1. Pipeline-level metrics (vllm_omni:*, fallback to upstream vllm:*)
    # ------------------------------------------------------------------
    values["running_reqs"] = _scalar_or_zero(
        snap, ("vllm_omni:num_requests_running", "vllm:num_requests_running")
    )
    values["waiting_reqs"] = _scalar_or_zero(
        snap, ("vllm_omni:num_requests_waiting", "vllm:num_requests_waiting")
    )

    prompt_names = ("vllm_omni:prompt_tokens_total", "vllm:prompt_tokens_total")
    gen_names = ("vllm_omni:generation_tokens_total", "vllm:generation_tokens_total")
    success_names = ("vllm_omni:requests_success_total", "vllm:request_success_total")
    failed_names = ("vllm_omni:requests_failed_total",)

    values["prompt_tok_s"] = round(calc.counter_rate(instance_id, snap, prompt_names), 2)
    values["gen_tok_s"] = round(calc.counter_rate(instance_id, snap, gen_names), 2)
    values["req_success_rate"] = round(calc.counter_rate(instance_id, snap, success_names), 3)
    values["req_failed_rate"] = round(calc.counter_rate(instance_id, snap, failed_names), 3)

    _add_hist_stats(
        values,
        "e2e_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:e2e_request_latency_s", scale=1000.0
        ),
    )
    _add_hist_stats(
        values,
        "queue_wait_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:request_queue_wait_s", scale=1000.0
        ),
    )
    _add_hist_stats(
        values,
        "idle_wake_ms",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:idle_wake_wait_s", scale=1000.0),
    )
    _add_hist_stats(
        values,
        "kv_wait_ms",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:kv_wait_s", scale=1000.0),
    )

    # AR text metrics exposed via OmniPrometheusStatLogger relabeled vllm:* families
    kv_raw = _first_present(snap, ("vllm:kv_cache_usage_perc", "vllm:gpu_cache_usage_perc"))
    if kv_raw is not None:
        values["kv_cache_usage_pct"] = round(kv_raw * 100.0 if kv_raw <= 1.0 else kv_raw, 2)
    preempt_rate = calc.counter_rate(instance_id, snap, ("vllm:num_preemptions_total",))
    if "vllm:num_preemptions_total" in snap.scalars:
        values["preemptions_rate"] = round(preempt_rate, 3)

    pc_hits = calc.counter_delta(instance_id, snap, ("vllm:prefix_cache_hits_total",))
    pc_queries = calc.counter_delta(instance_id, snap, ("vllm:prefix_cache_queries_total",))
    if pc_queries > 0:
        values["prefix_cache_hit_rate_pct"] = round(100.0 * pc_hits / pc_queries, 2)
    elif "vllm:prefix_cache_queries_total" in snap.scalars:
        tot_q = snap.scalars.get("vllm:prefix_cache_queries_total", 0.0)
        tot_h = snap.scalars.get("vllm:prefix_cache_hits_total", 0.0)
        values["prefix_cache_hit_rate_pct"] = round(100.0 * tot_h / tot_q, 2) if tot_q > 0 else 0.0

    _add_hist_stats(
        values,
        "ttft_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm:time_to_first_token_seconds", scale=1000.0
        ),
    )
    _add_hist_stats(
        values,
        "itl_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm:inter_token_latency_seconds", scale=1000.0
        ),
    )

    # ------------------------------------------------------------------
    # 2. Audio / Speech / TTS / Omni modality metrics
    # ------------------------------------------------------------------
    _add_hist_stats(
        values,
        "audio_ttfp_ms",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:audio_ttfp_s", scale=1000.0),
    )
    _add_hist_stats(
        values,
        "audio_rtf",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:audio_rtf", scale=1.0),
    )
    _add_hist_stats(
        values,
        "audio_duration_s",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:audio_duration_s", scale=1.0),
    )
    _add_hist_stats(
        values,
        "audio_underrun_ms",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:audio_underrun_s", scale=1000.0),
    )
    if _has_nonzero_metric(snap, ("vllm_omni:audio_frames",)):
        values["audio_frames_per_s"] = round(
            calc.counter_rate(
                instance_id, snap, ("vllm_omni:audio_frames_total", "vllm_omni:audio_frames")
            ),
            1,
        )
    if _has_nonzero_metric(snap, ("vllm_omni:audio_skipped_requests",)):
        values["audio_skipped_rate"] = round(
            calc.counter_rate(
                instance_id,
                snap,
                ("vllm_omni:audio_skipped_requests_total", "vllm_omni:audio_skipped_requests"),
            ),
            3,
        )
    if _has_nonzero_metric(snap, ("vllm_omni:speech_stream_",)):
        values["speech_stream_completed_rate"] = round(
            calc.counter_rate(instance_id, snap, ("vllm_omni:speech_stream_completed_total",)), 3
        )
        values["speech_stream_aborted_rate"] = round(
            calc.counter_rate(instance_id, snap, ("vllm_omni:speech_stream_aborted_total",)), 3
        )

    cont_ok_total = _first_present(
        snap, ("vllm_omni:audio_continuity_ok_total", "vllm_omni:audio_continuity_ok")
    )
    if cont_ok_total is not None:
        cont_delta = calc.counter_delta(
            instance_id,
            snap,
            ("vllm_omni:audio_continuity_ok_total", "vllm_omni:audio_continuity_ok"),
        )
        audio_denom_delta = calc.counter_delta(
            instance_id,
            snap,
            (
                "vllm_omni:audio_underrun_s_count",
                "vllm_omni:speech_stream_completed_total",
                "vllm_omni:requests_success_total",
            ),
        )
        if audio_denom_delta > 0:
            values["audio_continuity_ok_rate_pct"] = round(
                min(100.0, 100.0 * cont_delta / audio_denom_delta), 2
            )
        else:
            denom_tot = _scalar_or_zero(
                snap,
                (
                    "vllm_omni:audio_underrun_s_count",
                    "vllm_omni:speech_stream_completed_total",
                    "vllm_omni:requests_success_total",
                ),
            )
            if denom_tot > 0:
                values["audio_continuity_ok_rate_pct"] = round(
                    min(100.0, 100.0 * cont_ok_total / denom_tot), 2
                )

    # ------------------------------------------------------------------
    # 3. Diffusion / Image / Video modality metrics
    # ------------------------------------------------------------------
    if _has_nonzero_metric(snap, ("vllm_omni:image_count",)):
        values["image_throughput"] = round(
            calc.counter_rate(
                instance_id, snap, ("vllm_omni:image_count_total", "vllm_omni:image_count")
            ),
            3,
        )
    _add_hist_stats(
        values,
        "image_ttfp_ms",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:image_ttfp_s", scale=1000.0),
    )
    _add_hist_stats(
        values,
        "image_pixels",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:image_pixels", scale=1.0),
    )
    _add_hist_stats(
        values,
        "num_inference_steps",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:num_inference_steps", scale=1.0),
    )
    _add_hist_stats(
        values,
        "diff_exec_ms",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:diffusion_exec_s", scale=1000.0),
    )
    _add_hist_stats(
        values,
        "diff_forward_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:diffusion_forward_s", scale=1000.0
        ),
    )
    step_stats = calc.histogram_window_stats(
        instance_id, snap, "vllm_omni:diffusion_exec_per_step_s", scale=1000.0
    ) or calc.histogram_window_stats(
        instance_id, snap, "vllm_omni:denoise_step_latency_s", scale=1000.0
    )
    _add_hist_stats(values, "diff_step_ms", step_stats)
    _add_hist_stats(
        values,
        "diff_preprocess_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:diffusion_preprocess_s", scale=1000.0
        ),
    )
    _add_hist_stats(
        values,
        "diff_postprocess_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:diffusion_postprocess_s", scale=1000.0
        ),
    )
    _add_hist_stats(
        values,
        "vae_decode_ms",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:vae_decode_s", scale=1000.0),
    )
    _add_hist_stats(
        values,
        "diff_kv_load_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:diffusion_kv_load_s", scale=1000.0
        ),
    )

    peak_mem_by_stage = _max_labeled_scalar(snap, ("vllm_omni:peak_memory_mb",), "stage")
    if peak_mem_by_stage:
        values["peak_memory_mb_max"] = round(max(peak_mem_by_stage.values()), 1)

    # ------------------------------------------------------------------
    # 4. Realtime / Full-Duplex / VAD / Live session metrics
    # ------------------------------------------------------------------
    duplex_res = _first_present(snap, ("vllm_omni:duplex_reserved_sessions",))
    if duplex_res is not None:
        values["duplex_reserved_sessions"] = duplex_res
    if _has_nonzero_metric(snap, ("vllm_omni:duplex_admission_rejected",)):
        values["duplex_rejected_rate"] = round(
            calc.counter_rate(instance_id, snap, ("vllm_omni:duplex_admission_rejected_total",)), 3
        )
    vad_active = _first_present(snap, ("vllm_omni:realtime_vad_active_sessions",))
    if vad_active is not None:
        values["vad_active_sessions"] = vad_active
    _add_hist_stats(
        values,
        "vad_inference_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:realtime_vad_inference_latency_s", scale=1000.0
        ),
    )
    _add_hist_stats(
        values,
        "vad_endpoint_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:realtime_vad_endpoint_delay_s", scale=1000.0
        ),
    )
    live_active = _first_present(snap, ("vllm_omni:live_active_sessions",))
    if live_active is not None:
        values["live_active_sessions"] = live_active
    if _has_nonzero_metric(snap, ("vllm_omni:live_audio_seconds",)):
        values["live_audio_s_rate"] = round(
            calc.counter_rate(instance_id, snap, ("vllm_omni:live_audio_seconds_total",)), 2
        )

    # ------------------------------------------------------------------
    # 5. Cross-stage Connector Transfer metrics (global + per edge)
    # ------------------------------------------------------------------
    _add_hist_stats(
        values,
        "transfer_tx_ms",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:transfer_tx_s", scale=1000.0),
    )
    _add_hist_stats(
        values,
        "transfer_rx_ms",
        calc.histogram_window_stats(instance_id, snap, "vllm_omni:transfer_rx_s", scale=1000.0),
    )
    _add_hist_stats(
        values,
        "transfer_in_flight_ms",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:transfer_in_flight_s", scale=1000.0
        ),
    )
    _add_hist_stats(
        values,
        "transfer_size_kb",
        calc.histogram_window_stats(
            instance_id, snap, "vllm_omni:transfer_size_bytes", scale=1.0 / 1024.0
        ),
    )

    tx_edges = calc.labeled_histogram_window_stats(
        instance_id, snap, "vllm_omni:transfer_tx_s", ("from_stage", "to_stage"), scale=1000.0
    )
    rx_edges = calc.labeled_histogram_window_stats(
        instance_id, snap, "vllm_omni:transfer_rx_s", ("from_stage", "to_stage"), scale=1000.0
    )
    flt_edges = calc.labeled_histogram_window_stats(
        instance_id,
        snap,
        "vllm_omni:transfer_in_flight_s",
        ("from_stage", "to_stage"),
        scale=1000.0,
    )
    sz_edges = calc.labeled_histogram_window_stats(
        instance_id,
        snap,
        "vllm_omni:transfer_size_bytes",
        ("from_stage", "to_stage"),
        scale=1.0 / 1024.0,
    )

    edge_keys = sorted(
        set(tx_edges) | set(rx_edges) | set(flt_edges) | set(sz_edges),
        key=lambda e: (_stage_sort_key(e[0]), _stage_sort_key(e[1])),
    )
    edges_payload: list[dict[str, Any]] = []
    for from_s, to_s in edge_keys:
        tx_m = tx_edges.get((from_s, to_s), {}).get("mean", 0.0)
        rx_m = rx_edges.get((from_s, to_s), {}).get("mean", 0.0)
        fl_m = flt_edges.get((from_s, to_s), {}).get("mean", 0.0)
        sz_kb = sz_edges.get((from_s, to_s), {}).get("mean", 0.0)
        total_hop = round(tx_m + rx_m + fl_m, 3)
        edges_payload.append(
            {
                "from_stage": from_s,
                "to_stage": to_s,
                "tx_ms": tx_m,
                "rx_ms": rx_m,
                "in_flight_ms": fl_m,
                "total_ms": total_hop,
                "size_kb": round(sz_kb, 1),
            }
        )
        ek = f"edge_{_safe_stage_key(from_s)}_{_safe_stage_key(to_s)}_ms"
        values[ek] = total_hop

    # ------------------------------------------------------------------
    # 6. Per-Stage Topology Aggregation
    # ------------------------------------------------------------------
    stage_gen_stats = calc.labeled_histogram_window_stats(
        instance_id, snap, "vllm_omni:stage_gen_time_s", ("stage", "stage_type"), scale=1000.0
    )
    stage_queue_stats = calc.labeled_histogram_window_stats(
        instance_id, snap, "vllm_omni:stage_in_queue_s", ("stage",), scale=1000.0
    )
    stage_audio_rtf = calc.labeled_histogram_window_stats(
        instance_id, snap, "vllm_omni:audio_rtf", ("stage",), scale=1.0
    )
    stage_audio_ttfp = calc.labeled_histogram_window_stats(
        instance_id, snap, "vllm_omni:audio_ttfp_s", ("stage",), scale=1000.0
    )
    stage_diff_step = calc.labeled_histogram_window_stats(
        instance_id, snap, "vllm_omni:diffusion_exec_per_step_s", ("stage",), scale=1000.0
    )

    stage_waiting_map = _sum_labeled_scalar(
        snap, ("vllm_omni:stage_waiting_requests", "vllm:num_requests_waiting"), "stage"
    )
    stage_running_map = _sum_labeled_scalar(snap, ("vllm:num_requests_running",), "stage")
    stage_kv_map = _avg_labeled_scalar(
        snap, ("vllm:kv_cache_usage_perc", "vllm:gpu_cache_usage_perc"), "stage"
    )
    stage_mem_alloc = _max_labeled_scalar(
        snap, ("vllm_omni:stage_post_warmup_memory_allocated_bytes",), "stage"
    )
    stage_mem_res = _max_labeled_scalar(
        snap, ("vllm_omni:stage_post_warmup_memory_reserved_bytes",), "stage"
    )
    stage_duplex_map = _sum_labeled_scalar(snap, ("vllm_omni:duplex_reserved_sessions",), "stage")

    all_stage_ids: set[str] = set()
    stage_types: dict[str, str] = {}
    stage_gen_by_id: dict[str, dict[str, float]] = {}
    for (st_id, st_type), st_vals in stage_gen_stats.items():
        if not st_id:
            continue
        all_stage_ids.add(st_id)
        if st_type:
            stage_types[st_id] = st_type
        stage_gen_by_id[st_id] = st_vals

    for src_map in (
        stage_waiting_map,
        stage_running_map,
        stage_kv_map,
        peak_mem_by_stage,
        stage_mem_alloc,
        stage_mem_res,
        stage_duplex_map,
    ):
        all_stage_ids.update(k for k in src_map if k)
    for (st_id,) in set(stage_queue_stats) | set(stage_audio_rtf) | set(stage_diff_step):
        if st_id:
            all_stage_ids.add(st_id)
    for from_s, to_s in edge_keys:
        if from_s:
            all_stage_ids.add(from_s)
        if to_s:
            all_stage_ids.add(to_s)

    stages_payload: list[dict[str, Any]] = []
    for st_id in sorted(all_stage_ids, key=_stage_sort_key):
        gstats = stage_gen_by_id.get(st_id, {})
        qstats = stage_queue_stats.get((st_id,), {})
        rtf_s = stage_audio_rtf.get((st_id,), {})
        ttfp_s = stage_audio_ttfp.get((st_id,), {})
        step_s = stage_diff_step.get((st_id,), {})
        kv_v = stage_kv_map.get(st_id)
        kv_pct = round(kv_v * 100.0 if kv_v <= 1.0 else kv_v, 2) if kv_v is not None else None
        st_type = stage_types.get(st_id)
        if not st_type:
            if rtf_s or ttfp_s:
                st_type = "audio"
            elif step_s:
                st_type = "diffusion"
            elif kv_pct is not None:
                st_type = "llm"
            else:
                st_type = "stage"

        item: dict[str, Any] = {
            "stage": st_id,
            "stage_key": _safe_stage_key(st_id),
            "stage_type": st_type,
            "gen_ms_mean": gstats.get("mean"),
            "gen_ms_p50": gstats.get("p50"),
            "gen_ms_p99": gstats.get("p99"),
            "in_queue_ms_mean": qstats.get("mean"),
            "running_reqs": stage_running_map.get(st_id),
            "waiting_reqs": stage_waiting_map.get(st_id),
            "kv_cache_pct": kv_pct,
            "peak_memory_mb": round(peak_mem_by_stage[st_id], 1)
            if st_id in peak_mem_by_stage
            else None,
            "post_warmup_alloc_gib": round(stage_mem_alloc[st_id] / 1024**3, 2)
            if st_id in stage_mem_alloc
            else None,
            "post_warmup_reserved_gib": round(stage_mem_res[st_id] / 1024**3, 2)
            if st_id in stage_mem_res
            else None,
            "audio_rtf_p50": rtf_s.get("p50") or rtf_s.get("mean"),
            "audio_ttfp_ms_p50": ttfp_s.get("p50") or ttfp_s.get("mean"),
            "diff_step_ms_mean": step_s.get("mean"),
            "duplex_reserved": stage_duplex_map.get(st_id),
        }
        stages_payload.append(item)

        sk = _safe_stage_key(st_id)
        if gstats.get("mean") is not None:
            values[f"stage_{sk}_gen_ms"] = gstats["mean"]
        if st_id in stage_waiting_map:
            values[f"stage_{sk}_waiting"] = stage_waiting_map[st_id]
        if kv_pct is not None:
            values[f"stage_{sk}_kv_pct"] = kv_pct

    # Detect active modalities strictly from non-zero observations so empty registered
    # families (e.g. diffusion_exec_s_count == 0 on a TTS model) do not clutter the UI.
    active_modalities: list[str] = []
    if _has_nonzero_metric(snap, ("vllm_omni:audio_", "vllm_omni:speech_stream_")) or any(
        s["stage_type"] == "audio" for s in stages_payload
    ):
        active_modalities.append("audio")
    if _has_nonzero_metric(
        snap,
        (
            "vllm_omni:diffusion_",
            "vllm_omni:image_",
            "vllm_omni:vae_decode_",
            "vllm_omni:denoise_step_",
            "vllm_omni:num_inference_steps",
        ),
    ) or any(s["stage_type"] == "diffusion" for s in stages_payload):
        active_modalities.append("diffusion")
    if _has_nonzero_metric(
        snap, ("vllm_omni:duplex_", "vllm_omni:realtime_vad_", "vllm_omni:live_")
    ):
        active_modalities.append("realtime")
    if edges_payload or _has_nonzero_metric(snap, ("vllm_omni:transfer_",)):
        active_modalities.append("transfer")
    if (
        "ttft_ms_mean" in values
        or "kv_cache_usage_pct" in values
        or any(s["stage_type"] == "llm" for s in stages_payload)
    ):
        active_modalities.append("ar_text")

    for k in (
        "vllm_omni:prompt_tokens_total",
        "vllm_omni:generation_tokens_total",
        "vllm_omni:requests_success_total",
        "vllm_omni:requests_failed_total",
        "vllm_omni:audio_frames_total",
        "vllm_omni:image_count_total",
    ):
        if k in snap.scalars:
            raw_counters[k] = snap.scalars[k]

    calc.commit(instance_id, snap)
    extras: dict[str, Any] = {
        "stages": stages_payload,
        "edges": edges_payload,
        "active_modalities": active_modalities,
    }
    return values, raw_counters, extras
