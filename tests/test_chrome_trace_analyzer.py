"""Unit tests for ChromeTraceAnalyzer (CUDA + ROCm HIP), classifier, and A/B diff."""

from __future__ import annotations

import gzip
import json
from pathlib import Path

from tracedash.core.profiler.chrome_trace import analyze_chrome_trace, diff_trace_reports
from tracedash.core.profiler.classifier import classify_kernel
from tracedash.core.profiler.timeline import build_trace_timeline


def _write_trace(path: Path, events: list[dict]) -> Path:
    payload = json.dumps({"traceEvents": events}).encode("utf-8")
    if path.suffix == ".gz":
        path.write_bytes(gzip.compress(payload))
    else:
        path.write_bytes(payload)
    return path


def test_kernel_classifier_covers_rocm_and_cuda() -> None:
    assert classify_kernel("Cijk_Alik_Bljk_HHS_BH_MT64x64") == "GEMM / MatMul"
    assert classify_kernel("naive_conv_ab_nonpacked_fwd_nchw_float") == "Convolution"
    assert classify_kernel("aotriton_flash_attn_fwd_fp16") == "Attention"
    assert classify_kernel("triton_fused_snake_beta_fwd") == "Triton Custom"
    assert classify_kernel("at::native::vectorized_elementwise_kernel") == "Norm & Elementwise"
    assert classify_kernel("Memcpy DtoH", cat="gpu_memcpy") == "Memory Copy / Memset"
    assert classify_kernel("__amd_rocclr_copyBuffer.kd") == "Memory Copy / Memset"
    assert classify_kernel("_gemma_fused_add_rmsnorm_kernel.kd") == "Norm & Elementwise"
    assert (
        classify_kernel("fused_recurrent_gated_delta_rule_packed_decode_kernel.kd") == "Attention"
    )
    assert classify_kernel("_scatter_states_kernel.kd") == "Memory Copy / Memset"
    assert classify_kernel("rcclKernel_AllReduce_RING_LL") == "Collective Comm"


def test_analyze_rocm_hip_trace_and_ab_diff(tmp_path: Path) -> None:
    # Synthetic trace with overlapping kernels, a 3ms GPU idle gap caused by hipStreamSynchronize,
    # and External id / correlation operator attribution.
    base_events = [
        {
            "name": "aten::linear",
            "cat": "cpu_op",
            "ts": 1000.0,
            "dur": 400.0,
            "args": {"External id": 11, "Input Dims": [[4, 1024], [2048, 1024]]},
        },
        {
            "name": "aten::conv1d",
            "cat": "cpu_op",
            "ts": 1500.0,
            "dur": 600.0,
            "args": {"External id": 12, "Input Dims": [[4, 512, 50]]},
        },
        {
            "name": "hipModuleLaunchKernel",
            "cat": "hip_runtime",
            "ts": 1550.0,
            "dur": 40.0,
            "args": {"correlation": 102, "External id": 12},
        },
        {
            "name": "Cijk_Alik_Bljk_HHS_BH_GEMM",
            "cat": "kernel",
            "ts": 1100.0,
            "dur": 1000.0,
            "args": {"External id": 11},
        },
        # Overlapping on a second stream (1600 -> 2100 overlaps 1100 -> 2100).
        {
            "name": "aotriton_attn_fwd",
            "cat": "kernel",
            "ts": 1600.0,
            "dur": 500.0,
            "args": {"External id": 11},
        },
        # 3000 us idle gap from 2100 -> 5100 covered by hipStreamSynchronize + python preprocess.
        {
            "name": "hipStreamSynchronize",
            "cat": "hip_runtime",
            "ts": 2200.0,
            "dur": 2800.0,
        },
        {
            "name": "host_preprocess_tokens",
            "cat": "python_function",
            "ts": 2150.0,
            "dur": 2900.0,
        },
        {
            "name": "naive_conv_ab_nonpacked_fwd_nchw_float",
            "cat": "kernel",
            "ts": 5100.0,
            "dur": 4000.0,
            "args": {"correlation": 102},
        },
    ]
    base_path = _write_trace(tmp_path / "base.pt.trace.json.gz", base_events)
    rep_a = analyze_chrome_trace(base_path, min_gap_us=500.0)

    # Unified origin=1000us (CPU start), total span=8.1ms, GPU span=8.0ms, busy union=5.0ms.
    assert rep_a.origin_us == 1000.0
    assert rep_a.gpu_span_ms == 8.0
    assert rep_a.trace_span_ms == 8.1
    assert rep_a.gpu_busy_union_ms == 5.0
    assert rep_a.gpu_idle_union_ms == 3.0
    assert rep_a.gpu_active_pct == 62.5
    assert rep_a.sync_call_count == 1

    # Idle gap attributed to hipStreamSynchronize + python_function.
    assert len(rep_a.top_idle_gaps) == 1
    gap = rep_a.top_idle_gaps[0]
    assert gap.duration_ms == 3.0
    assert gap.start_ms_rel == 1.1  # 2100 - 1000 = 1100 us
    assert any("hipStreamSynchronize" in c for c in gap.cpu_context)

    op_map = {op.name: op for op in rep_a.top_operators}
    assert op_map["aten::conv1d"].gpu_ms == 4.0
    assert op_map["aten::linear"].gpu_ms == 1.5

    # Candidate eliminates naive_conv (4.0ms -> 0.5ms triton) -> 3.33x GPU busy speedup.
    cand_events = [
        {
            "name": "Cijk_Alik_Bljk_HHS_BH_GEMM",
            "cat": "kernel",
            "ts": 1100.0,
            "dur": 1000.0,
        },
        {
            "name": "triton_fused_conv_stack",
            "cat": "kernel",
            "ts": 2100.0,
            "dur": 500.0,
        },
    ]
    cand_path = _write_trace(tmp_path / "cand.pt.trace.json", cand_events)
    rep_b = analyze_chrome_trace(cand_path)
    diff = diff_trace_reports(rep_a, rep_b)
    assert diff["gpu_busy_baseline_ms"] == 5.0
    assert diff["gpu_busy_candidate_ms"] == 1.5
    assert diff["gpu_busy_speedup"] == 3.333
    assert "| **GPU Busy Union**" in diff["markdown_table"]


def test_analyze_cpu_op_only_trace_preserves_operators_and_span(tmp_path: Path) -> None:
    cpu_only = [
        {
            "name": "aten::linear",
            "cat": "cpu_op",
            "ts": 1000.0,
            "dur": 2500.0,
            "args": {"Input Dims": [[1, 2048], [4096, 2048]]},
        },
        {
            "name": "aten::rms_norm",
            "cat": "cpu_op",
            "ts": 4000.0,
            "dur": 1000.0,
            "args": {"Input Dims": [[1, 2048]]},
        },
    ]
    path = _write_trace(tmp_path / "cpu_only.pt.trace.json.gz", cpu_only)
    rep = analyze_chrome_trace(path)
    assert rep.gpu_event_count == 0
    assert rep.cpu_op_count == 2
    assert rep.trace_span_ms == 4.0
    assert [op.name for op in rep.top_operators] == ["aten::linear", "aten::rms_norm"]
    assert rep.top_operators[0].self_cpu_ms == 2.5

    tl = build_trace_timeline(path)
    assert tl["duration_us"] == 4000.0
    assert tl["has_gpu_events"] is False
    assert len(tl["tracks"]) == 1
    assert tl["tracks"][0]["id"] == "cpu_ops"
    assert len(tl["tracks"][0]["events"]) == 2
