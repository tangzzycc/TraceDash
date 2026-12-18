"""PyTorch Chrome trace (.json / .json.gz) analyzer supporting both CUDA and ROCm HIP."""

from __future__ import annotations

import collections
import gzip
import json
from pathlib import Path
from typing import Any

from tracedash.core.models import (
    IdleGapStat,
    KernelCategoryStat,
    KernelStat,
    OperatorStat,
    TraceAnalysisReport,
)
from tracedash.core.profiler.classifier import KERNEL_CATEGORIES, classify_kernel

GPU_CATS = frozenset({"kernel", "gpu_memcpy", "gpu_memset"})
RUNTIME_CATS = frozenset({"cuda_runtime", "cuda_driver", "hip_runtime", "hip_driver"})
CPU_CONTEXT_CATS = frozenset(
    {"python_function", "user_annotation", "cpu_op", "cuda_runtime", "hip_runtime"}
)
SYNC_SUBSTRINGS = (
    "cudastreamsynchronize",
    "cudadevicesynchronize",
    "cudaeventsynchronize",
    "hipstreamsynchronize",
    "hipdevicesynchronize",
    "hipeventsynchronize",
)


def _open_trace(path: Path):
    if path.suffix == ".gz":
        return gzip.open(path, "rt", encoding="utf-8", errors="replace")
    return path.open("rt", encoding="utf-8", errors="replace")


def _short_name(name: str, limit: int = 140) -> str:
    cleaned = " ".join(name.split())
    return cleaned if len(cleaned) <= limit else cleaned[: limit - 3] + "..."


def _format_input_dims(raw_dims: Any) -> str:
    if not raw_dims:
        return ""
    if isinstance(raw_dims, list):
        non_empty = [d for d in raw_dims if d]
        return str(non_empty[:4])[:80]
    return str(raw_dims)[:80]


def analyze_chrome_trace(
    path: Path,
    *,
    min_gap_us: float = 500.0,
    top_n: int = 25,
    bucket_ms: float = 10.0,
    max_density_buckets: int = 400,
) -> TraceAnalysisReport:
    """Analyze a PyTorch Chrome trace and return GPU utilization, ops, kernels, and idle gaps."""
    trace_path = Path(path)
    with _open_trace(trace_path) as fh:
        payload = json.load(fh)

    events: list[dict[str, Any]] = (
        payload if isinstance(payload, list) else payload.get("traceEvents", [])
    )

    gpu_events: list[tuple[float, float, float, str, str]] = []
    cpu_context: list[tuple[float, float, float, str, str]] = []

    by_kernel: dict[tuple[str, str], list[float]] = collections.defaultdict(lambda: [0, 0.0, 0.0])
    by_category: dict[str, list[float]] = collections.defaultdict(lambda: [0, 0.0])

    # Maps for correlating PyTorch cpu_op -> runtime launch -> GPU kernel time.
    # PyTorch traces attach `External id` on both cpu_op and GPU kernel (or runtime `correlation`).
    ext_id_to_op: dict[int, tuple[str, str]] = {}
    corr_to_ext_id: dict[int, int] = {}
    op_cpu_stats: dict[str, list[Any]] = collections.defaultdict(lambda: [0, 0.0, 0.0, ""])
    gpu_by_ext_id: dict[int, float] = collections.defaultdict(float)
    gpu_by_corr: dict[int, float] = collections.defaultdict(float)

    cpu_op_count = 0
    sync_call_count = 0
    cpu_min_ts: float | None = None
    cpu_max_end: float | None = None

    for ev in events:
        dur_raw = ev.get("dur")
        ts_raw = ev.get("ts")
        if dur_raw is None or ts_raw is None:
            continue
        dur = float(dur_raw)
        if dur <= 0.0:
            continue
        ts = float(ts_raw)
        end = ts + dur
        cat = str(ev.get("cat", ""))
        cat_low = cat.lower()
        name = str(ev.get("name", ""))
        args = ev.get("args") or {}

        if cat_low in GPU_CATS:
            gpu_events.append((ts, end, dur, name, cat_low))
            category = classify_kernel(name, cat_low)
            kstat = by_kernel[(name, category)]
            kstat[0] += 1
            kstat[1] += dur
            if dur > kstat[2]:
                kstat[2] = dur
            cstat = by_category[category]
            cstat[0] += 1
            cstat[1] += dur

            ext_id = args.get("External id")
            corr = args.get("correlation")
            if isinstance(ext_id, int):
                gpu_by_ext_id[ext_id] += dur
            elif isinstance(corr, int):
                gpu_by_corr[corr] += dur

        elif cat_low == "cpu_op":
            cpu_op_count += 1
            if cpu_min_ts is None or ts < cpu_min_ts:
                cpu_min_ts = ts
            if cpu_max_end is None or end > cpu_max_end:
                cpu_max_end = end
            dims = _format_input_dims(args.get("Input Dims"))
            ostat = op_cpu_stats[name]
            ostat[0] += 1
            ostat[1] += dur
            if dims and not ostat[3]:
                ostat[3] = dims
            ext_id = args.get("External id")
            if isinstance(ext_id, int) and ext_id not in ext_id_to_op:
                ext_id_to_op[ext_id] = (name, dims)
            if dur >= 200.0:
                cpu_context.append((ts, end, dur, name, cat_low))

        else:
            name_low = name.lower()
            is_sync = any(sub in name_low for sub in SYNC_SUBSTRINGS)
            if is_sync:
                sync_call_count += 1
            if cat_low in RUNTIME_CATS:
                corr = args.get("correlation")
                ext_id = args.get("External id")
                if isinstance(corr, int) and isinstance(ext_id, int):
                    corr_to_ext_id[corr] = ext_id
            if (cat_low in CPU_CONTEXT_CATS and dur >= 500.0) or is_sync:
                cpu_context.append((ts, end, dur, name, cat_low))

    if not gpu_events:
        cpu_span_ms = (
            round(max(0.0, cpu_max_end - cpu_min_ts) / 1000.0, 3)
            if cpu_min_ts is not None and cpu_max_end is not None
            else 0.0
        )
        cpu_top_ops = [
            OperatorStat(
                name=_short_name(op_name, 100),
                count=int(stat[0]),
                self_cpu_ms=round(stat[1] / 1000.0, 3),
                gpu_ms=0.0,
                pct_of_gpu_busy=0.0,
                avg_gpu_us=0.0,
                input_dims_sample=stat[3],
            )
            for op_name, stat in sorted(
                op_cpu_stats.items(),
                key=lambda kv: kv[1][1],
                reverse=True,
            )[:top_n]
        ]
        return TraceAnalysisReport(
            trace_file=trace_path.name,
            total_events=len(events),
            gpu_event_count=0,
            cpu_op_count=cpu_op_count,
            sync_call_count=sync_call_count,
            trace_span_ms=cpu_span_ms,
            gpu_busy_union_ms=0.0,
            gpu_idle_union_ms=cpu_span_ms,
            gpu_active_pct=0.0,
            gpu_idle_pct=100.0 if cpu_span_ms > 0 else 0.0,
            top_operators=cpu_top_ops,
        )

    gpu_events.sort(key=lambda r: r[0])
    min_ts = gpu_events[0][0]
    max_end = max(r[1] for r in gpu_events)
    span_us = max(1.0, max_end - min_ts)

    # Merge overlapping GPU intervals across streams to measure true GPU busy union.
    merged: list[list[Any]] = []
    for row in gpu_events:
        start, end = row[0], row[1]
        if not merged or start > merged[-1][1]:
            merged.append([start, end, [row]])
        else:
            if end > merged[-1][1]:
                merged[-1][1] = end
            merged[-1][2].append(row)

    busy_union_us = sum(end - start for start, end, _ in merged)
    idle_union_us = max(0.0, span_us - busy_union_us)
    active_pct = round(100.0 * busy_union_us / span_us, 2)
    idle_pct = round(100.0 - active_pct, 2)

    # GPU active density buckets for timeline heatmap.
    eff_bucket_us = max(bucket_ms * 1000.0, span_us / max_density_buckets)
    num_buckets = max(1, int(span_us / eff_bucket_us) + 1)
    bucket_busy = [0.0] * num_buckets
    for start, end, _ in merged:
        b0 = max(0, int((start - min_ts) / eff_bucket_us))
        b1 = min(num_buckets - 1, int((end - min_ts) / eff_bucket_us))
        for b in range(b0, b1 + 1):
            lo = max(start, min_ts + b * eff_bucket_us)
            hi = min(end, min_ts + (b + 1) * eff_bucket_us)
            if hi > lo:
                bucket_busy[b] += hi - lo
    density_buckets = [round(min(100.0, 100.0 * val / eff_bucket_us), 1) for val in bucket_busy]

    # Sum GPU time per kernel & category (total kernel time denominator for category breakdown).
    total_kernel_us = max(1.0, sum(stat[1] for stat in by_category.values()))
    categories = [
        KernelCategoryStat(
            category=cat_name,
            count=int(by_category[cat_name][0]),
            total_ms=round(by_category[cat_name][1] / 1000.0, 3),
            pct_of_gpu_busy=round(100.0 * by_category[cat_name][1] / total_kernel_us, 2),
        )
        for cat_name in KERNEL_CATEGORIES
        if cat_name in by_category and by_category[cat_name][1] > 0
    ]
    categories.sort(key=lambda c: c.total_ms, reverse=True)

    top_kernels = [
        KernelStat(
            name=_short_name(k_name),
            category=k_cat,
            count=int(stat[0]),
            total_ms=round(stat[1] / 1000.0, 3),
            pct_of_gpu_busy=round(100.0 * stat[1] / total_kernel_us, 2),
            avg_us=round(stat[1] / max(1, stat[0]), 2),
            max_us=round(stat[2], 2),
        )
        for (k_name, k_cat), stat in sorted(
            by_kernel.items(), key=lambda kv: kv[1][1], reverse=True
        )[:top_n]
    ]

    # Attribute GPU kernel time back to PyTorch operators via External id / correlation.
    for corr, dur in gpu_by_corr.items():
        ext_id = corr_to_ext_id.get(corr)
        if ext_id is not None:
            gpu_by_ext_id[ext_id] += dur

    for ext_id, gpu_dur in gpu_by_ext_id.items():
        op_info = ext_id_to_op.get(ext_id)
        if op_info is not None:
            op_name, _ = op_info
            op_cpu_stats[op_name][2] += gpu_dur

    top_operators = [
        OperatorStat(
            name=_short_name(op_name, 100),
            count=int(stat[0]),
            self_cpu_ms=round(stat[1] / 1000.0, 3),
            gpu_ms=round(stat[2] / 1000.0, 3),
            pct_of_gpu_busy=round(100.0 * stat[2] / total_kernel_us, 2),
            avg_gpu_us=round(stat[2] / max(1, stat[0]), 2),
            input_dims_sample=stat[3],
        )
        for op_name, stat in sorted(
            op_cpu_stats.items(),
            key=lambda kv: (kv[1][2], kv[1][1]),
            reverse=True,
        )[:top_n]
    ]

    # Attribute top GPU idle gaps to active CPU calls at the gap midpoint.
    raw_gaps: list[tuple[float, float, str, str, list[str]]] = []
    for idx in range(1, len(merged)):
        gap_start = merged[idx - 1][1]
        gap_end = merged[idx][0]
        gap_dur = gap_end - gap_start
        if gap_dur < min_gap_us:
            continue
        prev_ev = max(merged[idx - 1][2], key=lambda x: x[1])
        next_ev = min(merged[idx][2], key=lambda x: x[0])
        mid = 0.5 * (gap_start + gap_end)
        containers = [c for c in cpu_context if c[0] <= mid <= c[1]]
        containers.sort(key=lambda c: c[2])
        ctx_labels = [
            f"{c[4]}: {_short_name(c[3], 90)} ({c[2] / 1000.0:.2f}ms)" for c in containers[:5]
        ]
        raw_gaps.append(
            (
                gap_dur,
                gap_start - min_ts,
                _short_name(prev_ev[3], 90),
                _short_name(next_ev[3], 90),
                ctx_labels,
            )
        )

    raw_gaps.sort(key=lambda g: g[0], reverse=True)
    top_idle_gaps = [
        IdleGapStat(
            start_ms_rel=round(start_rel / 1000.0, 3),
            duration_ms=round(dur / 1000.0, 3),
            prev_kernel=prev_k,
            next_kernel=next_k,
            cpu_context=ctx,
        )
        for dur, start_rel, prev_k, next_k, ctx in raw_gaps[:15]
    ]

    return TraceAnalysisReport(
        trace_file=trace_path.name,
        total_events=len(events),
        gpu_event_count=len(gpu_events),
        cpu_op_count=cpu_op_count,
        sync_call_count=sync_call_count,
        trace_span_ms=round(span_us / 1000.0, 3),
        gpu_busy_union_ms=round(busy_union_us / 1000.0, 3),
        gpu_idle_union_ms=round(idle_union_us / 1000.0, 3),
        gpu_active_pct=active_pct,
        gpu_idle_pct=idle_pct,
        density_bucket_ms=round(eff_bucket_us / 1000.0, 2),
        density_buckets=density_buckets,
        categories=categories,
        top_kernels=top_kernels,
        top_operators=top_operators,
        top_idle_gaps=top_idle_gaps,
    )


def diff_trace_reports(
    baseline: TraceAnalysisReport,
    candidate: TraceAnalysisReport,
    top_n: int = 15,
) -> dict[str, Any]:
    """Compare baseline vs. candidate TraceAnalysisReports and produce a PR-ready Markdown table."""
    speedup = (
        round(baseline.gpu_busy_union_ms / candidate.gpu_busy_union_ms, 3)
        if candidate.gpu_busy_union_ms > 0
        else None
    )
    span_speedup = (
        round(baseline.trace_span_ms / candidate.trace_span_ms, 3)
        if candidate.trace_span_ms > 0
        else None
    )

    cat_a = {c.category: c.total_ms for c in baseline.categories}
    cat_b = {c.category: c.total_ms for c in candidate.categories}
    category_diffs = []
    for cat in KERNEL_CATEGORIES:
        a_ms = cat_a.get(cat, 0.0)
        b_ms = cat_b.get(cat, 0.0)
        if a_ms == 0.0 and b_ms == 0.0:
            continue
        delta = round(b_ms - a_ms, 3)
        category_diffs.append(
            {
                "category": cat,
                "baseline_ms": a_ms,
                "candidate_ms": b_ms,
                "delta_ms": delta,
                "ratio": round(a_ms / b_ms, 2) if b_ms > 0 else None,
            }
        )
    category_diffs.sort(key=lambda d: abs(d["delta_ms"]), reverse=True)

    kern_a = {k.name: k.total_ms for k in baseline.top_kernels}
    kern_b = {k.name: k.total_ms for k in candidate.top_kernels}
    kernel_diffs = []
    for name in set(kern_a) | set(kern_b):
        a_ms = kern_a.get(name, 0.0)
        b_ms = kern_b.get(name, 0.0)
        kernel_diffs.append(
            {
                "name": name,
                "baseline_ms": a_ms,
                "candidate_ms": b_ms,
                "delta_ms": round(b_ms - a_ms, 3),
            }
        )
    kernel_diffs.sort(key=lambda d: abs(d["delta_ms"]), reverse=True)

    md_lines = [
        "| Category / Metric | Baseline | Candidate | Delta | Speedup |",
        "| :--- | ---: | ---: | ---: | ---: |",
        f"| **GPU Busy Union** | {baseline.gpu_busy_union_ms:.2f} ms | "
        f"{candidate.gpu_busy_union_ms:.2f} ms | "
        f"{candidate.gpu_busy_union_ms - baseline.gpu_busy_union_ms:+.2f} ms | "
        f"{f'{speedup:.2f}x' if speedup else 'n/a'} |",
        f"| **Trace Span** | {baseline.trace_span_ms:.2f} ms | "
        f"{candidate.trace_span_ms:.2f} ms | "
        f"{candidate.trace_span_ms - baseline.trace_span_ms:+.2f} ms | "
        f"{f'{span_speedup:.2f}x' if span_speedup else 'n/a'} |",
        f"| **GPU Active %** | {baseline.gpu_active_pct:.1f}% | "
        f"{candidate.gpu_active_pct:.1f}% | "
        f"{candidate.gpu_active_pct - baseline.gpu_active_pct:+.1f} pp | — |",
    ]
    for c in category_diffs:
        ratio_s = f"{c['ratio']:.2f}x" if c["ratio"] else "new/gone"
        md_lines.append(
            f"| {c['category']} | {c['baseline_ms']:.2f} ms | "
            f"{c['candidate_ms']:.2f} ms | {c['delta_ms']:+.2f} ms | {ratio_s} |"
        )

    return {
        "baseline_file": baseline.trace_file,
        "candidate_file": candidate.trace_file,
        "gpu_busy_baseline_ms": baseline.gpu_busy_union_ms,
        "gpu_busy_candidate_ms": candidate.gpu_busy_union_ms,
        "gpu_busy_delta_ms": round(candidate.gpu_busy_union_ms - baseline.gpu_busy_union_ms, 3),
        "gpu_busy_speedup": speedup,
        "trace_span_speedup": span_speedup,
        "gpu_active_pct_delta": round(candidate.gpu_active_pct - baseline.gpu_active_pct, 2),
        "category_diffs": category_diffs,
        "top_kernel_diffs": kernel_diffs[:top_n],
        "markdown_table": "\n".join(md_lines),
    }
