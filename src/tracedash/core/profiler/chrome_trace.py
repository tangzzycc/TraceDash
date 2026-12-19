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
from tracedash.core.profiler.classifier import KERNEL_CATEGORIES, classify_backend, classify_kernel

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


def _short_name(name: str, _limit: int | None = None) -> str:
    return " ".join(name.split())


def _format_input_dims(raw_dims: Any) -> str:
    if not raw_dims:
        return ""
    if isinstance(raw_dims, list):
        non_empty = [d for d in raw_dims if d]
        return str(non_empty[:4])[:80]
    return str(raw_dims)[:80]


def _compute_cpu_self_and_inclusive(
    cpu_spans_by_thread: dict[tuple[str, str], list[tuple[float, float, str, str]]],
) -> dict[str, list[Any]]:
    """Compute true per-(pid, tid) nested self CPU time (parent - direct children union).

    Returns map: op_name -> [count, self_us, inclusive_us, gpu_us_placeholder, dims_sample].
    Events on separate threads never subtract from each other.
    """
    stats: dict[str, list[Any]] = collections.defaultdict(lambda: [0, 0.0, 0.0, 0.0, ""])

    for spans in cpu_spans_by_thread.values():
        ordered = sorted(spans, key=lambda s: (s[0], -(s[1] - s[0])))
        stack: list[list[Any]] = []

        def _flush_top(cur_stack: list[list[Any]]) -> None:
            p_start, p_end, p_name, p_dims, children = cur_stack.pop()
            inc_us = max(0.0, p_end - p_start)
            child_union = 0.0
            if children:
                children.sort()
                m_s, m_e = children[0]
                for c_s, c_e in children[1:]:
                    if c_s <= m_e:
                        if c_e > m_e:
                            m_e = c_e
                    else:
                        child_union += m_e - m_s
                        m_s, m_e = c_s, c_e
                child_union += m_e - m_s
            self_us = max(0.0, inc_us - child_union)
            row = stats[p_name]
            row[0] += 1
            row[1] += self_us
            row[2] += inc_us
            if p_dims and not row[4]:
                row[4] = p_dims

        for start, end, op_name, dims in ordered:
            while stack and stack[-1][1] <= start:
                _flush_top(stack)
            if stack:
                clamped_end = min(end, stack[-1][1])
                if clamped_end > start:
                    stack[-1][4].append((start, clamped_end))
            stack.append([start, end, op_name, dims, []])

        while stack:
            _flush_top(stack)

    return stats


def analyze_chrome_trace(
    path: Path,
    *,
    min_gap_us: float = 500.0,
    top_n: int = 25,
    bucket_ms: float = 10.0,
    max_density_buckets: int = 400,
    max_all_kernels: int = 2000,
) -> TraceAnalysisReport:
    """Analyze a Chrome trace with unified origin_us, true CPU self-time, and full aggregates."""
    trace_path = Path(path)
    with _open_trace(trace_path) as fh:
        payload = json.load(fh)

    events: list[dict[str, Any]] = (
        payload if isinstance(payload, list) else payload.get("traceEvents", [])
    )

    gpu_events: list[tuple[float, float, float, str, str]] = []
    cpu_context: list[tuple[float, float, float, str, str]] = []
    cpu_spans_by_thread: dict[tuple[str, str], list[tuple[float, float, str, str]]] = (
        collections.defaultdict(list)
    )

    by_kernel: dict[tuple[str, str], list[float]] = collections.defaultdict(lambda: [0, 0.0, 0.0])
    by_category: dict[str, list[float]] = collections.defaultdict(lambda: [0, 0.0])

    ext_id_to_op: dict[tuple[str, int], tuple[str, str]] = {}
    corr_to_ext_id: dict[tuple[str, int], int] = {}
    gpu_by_ext_id: dict[tuple[str, int], float] = collections.defaultdict(float)
    gpu_by_corr: dict[tuple[str, int], float] = collections.defaultdict(float)

    cpu_op_count = 0
    sync_call_count = 0
    all_min_ts: float | None = None
    all_max_end: float | None = None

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
        pid = str(ev.get("pid", ""))
        tid = str(ev.get("tid", ""))

        if cat_low in GPU_CATS:
            if all_min_ts is None or ts < all_min_ts:
                all_min_ts = ts
            if all_max_end is None or end > all_max_end:
                all_max_end = end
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
                gpu_by_ext_id[(pid, ext_id)] += dur
            elif isinstance(corr, int):
                gpu_by_corr[(pid, corr)] += dur

        elif cat_low == "cpu_op":
            cpu_op_count += 1
            if all_min_ts is None or ts < all_min_ts:
                all_min_ts = ts
            if all_max_end is None or end > all_max_end:
                all_max_end = end
            dims = _format_input_dims(args.get("Input Dims"))
            cpu_spans_by_thread[(pid, tid)].append((ts, end, name, dims))
            ext_id = args.get("External id")
            if isinstance(ext_id, int) and (pid, ext_id) not in ext_id_to_op:
                ext_id_to_op[(pid, ext_id)] = (name, dims)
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
                    corr_to_ext_id[(pid, corr)] = ext_id
            if (cat_low in CPU_CONTEXT_CATS and dur >= 500.0) or is_sync:
                cpu_context.append((ts, end, dur, name, cat_low))

    op_cpu_stats = _compute_cpu_self_and_inclusive(cpu_spans_by_thread)
    origin_us = all_min_ts if all_min_ts is not None else 0.0
    total_span_us = (
        max(0.0, all_max_end - all_min_ts)
        if all_min_ts is not None and all_max_end is not None
        else 0.0
    )

    if not gpu_events:
        cpu_span_ms = round(total_span_us / 1000.0, 3)
        cpu_top_ops = [
            OperatorStat(
                name=_short_name(op_name),
                count=int(stat[0]),
                self_cpu_ms=round(stat[1] / 1000.0, 3),
                inclusive_cpu_ms=round(stat[2] / 1000.0, 3),
                gpu_ms=0.0,
                pct_of_gpu_busy=0.0,
                avg_gpu_us=0.0,
                input_dims_sample=stat[4],
            )
            for op_name, stat in sorted(
                op_cpu_stats.items(),
                key=lambda kv: (kv[1][1], kv[1][2]),
                reverse=True,
            )[:top_n]
        ]
        return TraceAnalysisReport(
            trace_file=trace_path.name,
            origin_us=origin_us,
            total_events=len(events),
            gpu_event_count=0,
            cpu_op_count=cpu_op_count,
            sync_call_count=sync_call_count,
            trace_span_ms=cpu_span_ms,
            gpu_span_ms=0.0,
            gpu_busy_union_ms=0.0,
            gpu_idle_union_ms=0.0,
            gpu_active_pct=0.0,
            gpu_idle_pct=0.0,
            top_operators=cpu_top_ops,
        )

    gpu_events.sort(key=lambda r: r[0])
    gpu_min_ts = gpu_events[0][0]
    gpu_max_end = max(r[1] for r in gpu_events)
    gpu_span_us = max(1.0, gpu_max_end - gpu_min_ts)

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
    idle_union_us = max(0.0, gpu_span_us - busy_union_us)
    active_pct = round(100.0 * busy_union_us / gpu_span_us, 2)
    idle_pct = round(100.0 - active_pct, 2)

    eff_span_us = max(1.0, total_span_us or gpu_span_us)
    eff_bucket_us = max(bucket_ms * 1000.0, eff_span_us / max_density_buckets)
    num_buckets = max(1, int(eff_span_us / eff_bucket_us) + 1)
    bucket_busy = [0.0] * num_buckets
    for start, end, _ in merged:
        b0 = max(0, int((start - origin_us) / eff_bucket_us))
        b1 = min(num_buckets - 1, int((end - origin_us) / eff_bucket_us))
        for b in range(b0, b1 + 1):
            lo = max(start, origin_us + b * eff_bucket_us)
            hi = min(end, origin_us + (b + 1) * eff_bucket_us)
            if hi > lo:
                bucket_busy[b] += hi - lo
    density_buckets = [round(min(100.0, 100.0 * val / eff_bucket_us), 1) for val in bucket_busy]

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

    sorted_kernels = sorted(by_kernel.items(), key=lambda kv: kv[1][1], reverse=True)
    all_kernels = [
        KernelStat(
            name=_short_name(k_name),
            category=k_cat,
            backend=classify_backend(k_name),
            count=int(stat[0]),
            total_ms=round(stat[1] / 1000.0, 3),
            pct_of_gpu_busy=round(100.0 * stat[1] / total_kernel_us, 2),
            avg_us=round(stat[1] / max(1, stat[0]), 2),
            max_us=round(stat[2], 2),
        )
        for (k_name, k_cat), stat in sorted_kernels[:max_all_kernels]
    ]
    top_kernels = all_kernels[:top_n]

    ext_id_fallback: dict[int, tuple[str, str]] = {}
    for (_, eid), info in ext_id_to_op.items():
        ext_id_fallback.setdefault(eid, info)
    corr_fallback: dict[int, int] = {}
    for (_, cid), eid in corr_to_ext_id.items():
        corr_fallback.setdefault(cid, eid)

    for (pid, corr), dur in gpu_by_corr.items():
        ext_id = corr_to_ext_id.get((pid, corr))
        if ext_id is None:
            ext_id = corr_fallback.get(corr)
        if ext_id is not None:
            gpu_by_ext_id[(pid, ext_id)] += dur

    for (pid, ext_id), gpu_dur in gpu_by_ext_id.items():
        op_info = ext_id_to_op.get((pid, ext_id)) or ext_id_fallback.get(ext_id)
        if op_info is not None:
            op_name, _ = op_info
            op_cpu_stats[op_name][3] += gpu_dur

    top_operators = [
        OperatorStat(
            name=_short_name(op_name),
            count=int(stat[0]),
            self_cpu_ms=round(stat[1] / 1000.0, 3),
            inclusive_cpu_ms=round(stat[2] / 1000.0, 3),
            gpu_ms=round(stat[3] / 1000.0, 3),
            pct_of_gpu_busy=round(100.0 * stat[3] / total_kernel_us, 2),
            avg_gpu_us=round(stat[3] / max(1, stat[0]), 2),
            input_dims_sample=stat[4],
        )
        for op_name, stat in sorted(
            op_cpu_stats.items(),
            key=lambda kv: (kv[1][3], kv[1][1]),
            reverse=True,
        )[:top_n]
    ]

    # Select top idle gaps BEFORE scanning CPU context, anchored to unified origin_us.
    raw_gaps: list[tuple[float, float, str, str]] = []
    for idx in range(1, len(merged)):
        gap_start = merged[idx - 1][1]
        gap_end = merged[idx][0]
        gap_dur = gap_end - gap_start
        if gap_dur < min_gap_us:
            continue
        prev_ev = max(merged[idx - 1][2], key=lambda x: x[1])
        next_ev = min(merged[idx][2], key=lambda x: x[0])
        raw_gaps.append((gap_dur, gap_start, prev_ev[3], next_ev[3]))

    raw_gaps.sort(key=lambda g: g[0], reverse=True)
    top_idle_gaps: list[IdleGapStat] = []
    for g_idx, (dur, gap_start, prev_k, next_k) in enumerate(raw_gaps[:15]):
        mid = gap_start + 0.5 * dur
        containers = [c for c in cpu_context if c[0] <= mid <= c[1]]
        containers.sort(key=lambda c: c[2])
        ctx_labels = [
            f"{c[4]}: {_short_name(c[3])} ({c[2] / 1000.0:.2f}ms)" for c in containers[:5]
        ]
        top_idle_gaps.append(
            IdleGapStat(
                gap_id=f"gap_{g_idx}",
                start_ms_rel=round((gap_start - origin_us) / 1000.0, 3),
                duration_ms=round(dur / 1000.0, 3),
                prev_kernel=_short_name(prev_k),
                next_kernel=_short_name(next_k),
                cpu_context=ctx_labels,
            )
        )

    return TraceAnalysisReport(
        trace_file=trace_path.name,
        origin_us=origin_us,
        total_events=len(events),
        gpu_event_count=len(gpu_events),
        cpu_op_count=cpu_op_count,
        sync_call_count=sync_call_count,
        trace_span_ms=round(eff_span_us / 1000.0, 3),
        gpu_span_ms=round(gpu_span_us / 1000.0, 3),
        gpu_busy_union_ms=round(busy_union_us / 1000.0, 3),
        gpu_idle_union_ms=round(idle_union_us / 1000.0, 3),
        gpu_active_pct=active_pct,
        gpu_idle_pct=idle_pct,
        density_bucket_ms=round(eff_bucket_us / 1000.0, 2),
        density_buckets=density_buckets,
        categories=categories,
        top_kernels=top_kernels,
        all_kernels=all_kernels,
        top_operators=top_operators,
        top_idle_gaps=top_idle_gaps,
    )


def diff_trace_reports(
    baseline: TraceAnalysisReport,
    candidate: TraceAnalysisReport,
    top_n: int = 15,
    *,
    baseline_e2e_ms: float | None = None,
    candidate_e2e_ms: float | None = None,
    baseline_meta: dict[str, Any] | None = None,
    candidate_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compare baseline vs. candidate reports using full aggregates with count/per-call split."""
    busy_speedup = (
        round(baseline.gpu_busy_union_ms / candidate.gpu_busy_union_ms, 3)
        if candidate.gpu_busy_union_ms > 0
        else None
    )
    base_gpu_span = baseline.gpu_span_ms or baseline.trace_span_ms
    cand_gpu_span = candidate.gpu_span_ms or candidate.trace_span_ms
    gpu_span_speedup = (
        round(base_gpu_span / cand_gpu_span, 3) if cand_gpu_span > 0 and base_gpu_span > 0 else None
    )
    client_e2e_speedup = (
        round(baseline_e2e_ms / candidate_e2e_ms, 3)
        if baseline_e2e_ms and candidate_e2e_ms and candidate_e2e_ms > 0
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

    src_a = baseline.all_kernels or baseline.top_kernels
    src_b = candidate.all_kernels or candidate.top_kernels
    kern_a: dict[str, tuple[int, float]] = {}
    for k in src_a:
        prev_c, prev_ms = kern_a.get(k.name, (0, 0.0))
        kern_a[k.name] = (prev_c + k.count, prev_ms + k.total_ms)
    kern_b: dict[str, tuple[int, float]] = {}
    for k in src_b:
        prev_c, prev_ms = kern_b.get(k.name, (0, 0.0))
        kern_b[k.name] = (prev_c + k.count, prev_ms + k.total_ms)

    kernel_diffs = []
    for name in set(kern_a) | set(kern_b):
        a_cnt, a_ms = kern_a.get(name, (0, 0.0))
        b_cnt, b_ms = kern_b.get(name, (0, 0.0))
        a_avg_us = round((a_ms * 1000.0) / a_cnt, 2) if a_cnt > 0 else 0.0
        b_avg_us = round((b_ms * 1000.0) / b_cnt, 2) if b_cnt > 0 else 0.0
        delta_ms = round(b_ms - a_ms, 3)
        if a_cnt > 0 and b_cnt > 0:
            count_delta_ms = round(((b_cnt - a_cnt) * a_avg_us) / 1000.0, 3)
            per_call_delta_ms = round((b_cnt * (b_avg_us - a_avg_us)) / 1000.0, 3)
            status = "changed"
        elif a_cnt == 0:
            count_delta_ms = round(b_ms, 3)
            per_call_delta_ms = 0.0
            status = "added"
        else:
            count_delta_ms = round(-a_ms, 3)
            per_call_delta_ms = 0.0
            status = "removed"

        kernel_diffs.append(
            {
                "name": name,
                "status": status,
                "baseline_count": a_cnt,
                "candidate_count": b_cnt,
                "baseline_avg_us": a_avg_us,
                "candidate_avg_us": b_avg_us,
                "baseline_ms": round(a_ms, 3),
                "candidate_ms": round(b_ms, 3),
                "delta_ms": delta_ms,
                "count_delta_ms": count_delta_ms,
                "per_call_delta_ms": per_call_delta_ms,
            }
        )
    kernel_diffs.sort(key=lambda d: abs(d["delta_ms"]), reverse=True)

    md_lines = [
        "| Category / Metric | Baseline | Candidate | Delta | Speedup |",
        "| :--- | ---: | ---: | ---: | ---: |",
        f"| **GPU Busy Union** | {baseline.gpu_busy_union_ms:.2f} ms | "
        f"{candidate.gpu_busy_union_ms:.2f} ms | "
        f"{candidate.gpu_busy_union_ms - baseline.gpu_busy_union_ms:+.2f} ms | "
        f"{f'{busy_speedup:.2f}x' if busy_speedup else 'n/a'} |",
        f"| **GPU Activity Span** | {base_gpu_span:.2f} ms | "
        f"{cand_gpu_span:.2f} ms | "
        f"{cand_gpu_span - base_gpu_span:+.2f} ms | "
        f"{f'{gpu_span_speedup:.2f}x' if gpu_span_speedup else 'n/a'} |",
    ]
    if client_e2e_speedup is not None and baseline_e2e_ms and candidate_e2e_ms:
        md_lines.append(
            f"| **Client E2E** | {baseline_e2e_ms:.2f} ms | "
            f"{candidate_e2e_ms:.2f} ms | "
            f"{candidate_e2e_ms - baseline_e2e_ms:+.2f} ms | "
            f"{client_e2e_speedup:.2f}x |"
        )
    md_lines.append(
        f"| **GPU Active Coverage** | {baseline.gpu_active_pct:.1f}% | "
        f"{candidate.gpu_active_pct:.1f}% | "
        f"{candidate.gpu_active_pct - baseline.gpu_active_pct:+.1f} pp | — |"
    )
    for c in category_diffs:
        ratio_s = f"{c['ratio']:.2f}x" if c["ratio"] else "new/gone"
        md_lines.append(
            f"| {c['category']} | {c['baseline_ms']:.2f} ms | "
            f"{c['candidate_ms']:.2f} ms | {c['delta_ms']:+.2f} ms | {ratio_s} |"
        )

    b_meta = baseline_meta or {}
    c_meta = candidate_meta or {}
    warnings: list[str] = []
    if b_meta.get("mode") and c_meta.get("mode") and b_meta["mode"] != c_meta["mode"]:
        warnings.append(f"Capture mode differs ({b_meta['mode']} vs {c_meta['mode']}).")
    if b_meta.get("model") and c_meta.get("model") and b_meta["model"] != c_meta["model"]:
        warnings.append(f"Model differs ({b_meta['model']} vs {c_meta['model']}).")
    if not b_meta.get("model") or not c_meta.get("model"):
        warnings.append("Offline/partial metadata: verify identical model, shape, and warmup.")
    if baseline.gpu_event_count == 0 or candidate.gpu_event_count == 0:
        warnings.append("One or both traces contain 0 GPU kernel events.")

    if warnings:
        md_lines.append("")
        for w in warnings:
            md_lines.append(f"> Note: {w}")
    md_lines.append(
        "> Kernel delta decomposition: `count_delta = (cand_calls - base_calls) * base_avg`; "
        "`per_call_delta = cand_calls * (cand_avg - base_avg)`."
    )

    return {
        "baseline_file": baseline.trace_file,
        "candidate_file": candidate.trace_file,
        "baseline_meta": {
            "gpu_event_count": baseline.gpu_event_count,
            "cpu_op_count": baseline.cpu_op_count,
            **b_meta,
        },
        "candidate_meta": {
            "gpu_event_count": candidate.gpu_event_count,
            "cpu_op_count": candidate.cpu_op_count,
            **c_meta,
        },
        "comparability_warnings": warnings,
        "gpu_busy_baseline_ms": baseline.gpu_busy_union_ms,
        "gpu_busy_candidate_ms": candidate.gpu_busy_union_ms,
        "gpu_busy_delta_ms": round(candidate.gpu_busy_union_ms - baseline.gpu_busy_union_ms, 3),
        "gpu_busy_speedup": busy_speedup,
        "gpu_span_baseline_ms": base_gpu_span,
        "gpu_span_candidate_ms": cand_gpu_span,
        "gpu_span_speedup": gpu_span_speedup,
        "trace_span_speedup": gpu_span_speedup,
        "client_e2e_baseline_ms": baseline_e2e_ms,
        "client_e2e_candidate_ms": candidate_e2e_ms,
        "client_e2e_speedup": client_e2e_speedup,
        "gpu_active_pct_delta": round(candidate.gpu_active_pct - baseline.gpu_active_pct, 2),
        "decomposition_note": (
            "count_delta = (cand_calls - base_calls) * base_avg; "
            "per_call_delta = cand_calls * (cand_avg - base_avg)"
        ),
        "category_diffs": category_diffs,
        "top_kernel_diffs": kernel_diffs[:top_n],
        "markdown_table": "\n".join(md_lines),
    }
