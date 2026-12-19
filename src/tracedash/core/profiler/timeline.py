"""Compact multi-lane Perfetto-style timeline builder for PyTorch Chrome traces."""

from __future__ import annotations

import collections
import gzip
import json
from pathlib import Path
from typing import Any

from tracedash.core.profiler.classifier import classify_kernel

GPU_CATS = frozenset({"kernel", "gpu_memcpy", "gpu_memset"})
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


def _format_dims(raw_dims: Any) -> str:
    if not raw_dims:
        return ""
    if isinstance(raw_dims, list):
        non_empty = [d for d in raw_dims if d]
        return str(non_empty[:4])[:90]
    return str(raw_dims)[:90]


def _assign_stack_depths(
    spans: list[tuple[float, float, str, str, str]],
    max_depth: int = 10,
) -> tuple[list[tuple[float, float, str, str, str, int]], int]:
    """Pack nested/overlapping intervals into flame-stack depth rows (like Perfetto slices)."""
    if not spans:
        return [], 0
    # Sort by start ascending, then duration descending so parent ops sit above child ops.
    ordered = sorted(spans, key=lambda s: (s[0], -(s[1] - s[0])))
    lane_ends: list[float] = []
    out: list[tuple[float, float, str, str, str, int]] = []
    for start, end, name, cat, detail in ordered:
        depth = -1
        for d, lane_end in enumerate(lane_ends):
            if start >= lane_end - 1e-3:
                depth = d
                lane_ends[d] = end
                break
        if depth == -1:
            if len(lane_ends) >= max_depth:
                continue
            depth = len(lane_ends)
            lane_ends.append(end)
        out.append((start, end, name, cat, detail, depth))
    return out, len(lane_ends)


def _downsample_spans(
    spans: list[tuple[float, float, str, str, str]],
    max_events: int,
) -> list[tuple[float, float, str, str, str]]:
    """Keep top-duration spans when trace exceeds browser rendering budget."""
    if len(spans) <= max_events:
        return spans
    by_dur = sorted(spans, key=lambda s: s[1] - s[0], reverse=True)
    return by_dur[:max_events]


def build_trace_timeline(
    path: Path,
    *,
    max_gpu_events: int = 16000,
    max_cpu_events: int = 10000,
    min_gap_us: float = 500.0,
) -> dict[str, Any]:
    """Extract multi-lane timeline tracks for native 60fps Canvas rendering in the browser."""
    trace_path = Path(path)
    with _open_trace(trace_path) as fh:
        payload = json.load(fh)
    events: list[dict[str, Any]] = (
        payload if isinstance(payload, list) else payload.get("traceEvents", [])
    )

    gpu_by_stream: dict[str, list[tuple[float, float, str, str, str]]] = collections.defaultdict(
        list
    )
    cpu_ops: list[tuple[float, float, str, str, str]] = []
    annotations: list[tuple[float, float, str, str, str]] = []
    sync_events: list[tuple[float, float, str, str, str]] = []
    all_gpu_intervals: list[tuple[float, float]] = []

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
        name = " ".join(str(ev.get("name", "")).split())
        args = ev.get("args") or {}

        if cat_low in GPU_CATS:
            stream = str(args.get("stream", ev.get("tid", "0")))
            sem_cat = classify_kernel(name, cat_low)
            detail = f"stream={stream}"
            if args.get("grid"):
                detail += f" grid={args['grid']}"
            if args.get("block"):
                detail += f" block={args['block']}"
            gpu_by_stream[stream].append((ts, end, name, sem_cat, detail))
            all_gpu_intervals.append((ts, end))
        elif cat_low == "cpu_op":
            dims = _format_dims(args.get("Input Dims"))
            sem_cat = classify_kernel(name, "cpu_op")
            if sem_cat == "Other":
                sem_cat = "CPU Op"
            cpu_ops.append((ts, end, name, sem_cat, dims))
        elif cat_low == "user_annotation":
            annotations.append((ts, end, name, "Annotation", ""))
        elif any(sub in name.lower() for sub in SYNC_SUBSTRINGS):
            sync_events.append((ts, end, name, "Host Sync", cat))

    # Determine timeline anchor [origin_us, end_us].
    all_starts: list[float] = []
    all_ends: list[float] = []
    if all_gpu_intervals:
        all_starts.extend(s for s, _ in all_gpu_intervals)
        all_ends.extend(e for _, e in all_gpu_intervals)
    if cpu_ops:
        all_starts.extend(s for s, *_ in cpu_ops)
        all_ends.extend(e for _, e, *_ in cpu_ops)
    if not all_starts:
        return {
            "trace_file": trace_path.name,
            "duration_us": 0.0,
            "has_gpu_events": False,
            "strings": [],
            "tracks": [],
            "idle_gaps": [],
            "minimap": [],
        }

    origin_us = min(all_starts)
    end_us = max(all_ends)
    duration_us = max(1.0, end_us - origin_us)

    # String interning table for compact JSON transfer.
    strings: list[str] = []
    str_idx: dict[str, int] = {}

    def intern(val: str) -> int:
        idx = str_idx.get(val)
        if idx is None:
            idx = len(strings)
            strings.append(val)
            str_idx[val] = idx
        return idx

    tracks: list[dict[str, Any]] = []

    def _pack_track(
        track_id: str,
        label: str,
        kind: str,
        raw_spans: list[tuple[float, float, str, str, str]],
        budget: int,
        max_depth: int,
    ) -> None:
        if not raw_spans:
            return
        trimmed = _downsample_spans(raw_spans, budget)
        packed, depth_count = _assign_stack_depths(trimmed, max_depth=max_depth)
        if not packed:
            return
        # Compact tuple: [start_rel_us, dur_us, name_idx, cat_idx, detail_idx, depth]
        encoded = [
            [
                round(s - origin_us, 2),
                round(e - s, 2),
                intern(name),
                intern(cat),
                intern(detail),
                depth,
            ]
            for s, e, name, cat, detail, depth in packed
        ]
        tracks.append(
            {
                "id": track_id,
                "label": label,
                "kind": kind,
                "rows": max(1, depth_count),
                "total_raw": len(raw_spans),
                "shown": len(encoded),
                "events": encoded,
            }
        )

    # 1. User annotations / vLLM step ranges at the very top as the macro ruler
    if annotations:
        _pack_track(
            "annotations",
            "Step Annotations",
            "annotation",
            annotations,
            budget=1000,
            max_depth=3,
        )

    # 2. GPU Stream tracks ordered by kernel count descending so the primary compute
    #    stream always sits above auxiliary async-copy streams, with dynamic budget sharing.
    if gpu_by_stream:
        sorted_streams = sorted(
            gpu_by_stream.items(),
            key=lambda kv: (len(kv[1]), sum(e - s for s, e, *_ in kv[1])),
            reverse=True,
        )[:6]
        remaining_budget = max_gpu_events
        for idx, (stream_id, spans) in enumerate(sorted_streams):
            streams_left = len(sorted_streams) - idx
            share = max(1000, remaining_budget // max(1, streams_left))
            budget = min(len(spans), max(share, remaining_budget - (streams_left - 1) * 500))
            remaining_budget = max(0, remaining_budget - budget)
            role = "Main" if idx == 0 else "Aux"
            _pack_track(
                f"gpu_stream_{stream_id}",
                f"GPU Stream {stream_id} ({role})",
                "gpu",
                spans,
                budget=budget,
                max_depth=3,
            )

    # 3. Host Sync track immediately below GPU streams to align idle bubbles
    if sync_events:
        _pack_track(
            "host_sync",
            "Host Sync Calls",
            "sync",
            sync_events,
            budget=1000,
            max_depth=2,
        )

    # 4. PyTorch CPU Operators flame stack
    if cpu_ops:
        _pack_track(
            "cpu_ops",
            "PyTorch Operators",
            "cpu",
            cpu_ops,
            budget=max_cpu_events,
            max_depth=10,
        )

    # Compute GPU idle gaps + 200-bin minimap activity density.
    num_bins = 200
    bin_us = duration_us / num_bins
    minimap = [0.0] * num_bins
    idle_gaps: list[list[float]] = []

    source_intervals = all_gpu_intervals if all_gpu_intervals else [(s, e) for s, e, *_ in cpu_ops]
    source_intervals.sort()
    merged: list[list[float]] = []
    for s, e in source_intervals:
        if not merged or s > merged[-1][1]:
            merged.append([s, e])
        elif e > merged[-1][1]:
            merged[-1][1] = e

    for s, e in merged:
        b0 = max(0, int((s - origin_us) / bin_us))
        b1 = min(num_bins - 1, int((e - origin_us) / bin_us))
        for b in range(b0, b1 + 1):
            lo = max(s, origin_us + b * bin_us)
            hi = min(e, origin_us + (b + 1) * bin_us)
            if hi > lo:
                minimap[b] += hi - lo
    minimap_pct = [round(min(100.0, 100.0 * val / bin_us), 1) for val in minimap]

    if all_gpu_intervals:
        raw_gaps: list[tuple[float, float]] = []
        for idx in range(1, len(merged)):
            g_start = merged[idx - 1][1]
            g_end = merged[idx][0]
            g_dur = g_end - g_start
            if g_dur >= min_gap_us:
                raw_gaps.append((g_start - origin_us, g_dur))
        raw_gaps.sort(key=lambda g: g[1], reverse=True)
        idle_gaps = [[round(s, 2), round(d, 2)] for s, d in raw_gaps[:200]]

    return {
        "trace_file": trace_path.name,
        "origin_us": round(origin_us, 2),
        "duration_us": round(duration_us, 2),
        "has_gpu_events": bool(all_gpu_intervals),
        "strings": strings,
        "tracks": tracks,
        "idle_gaps": idle_gaps,
        "minimap": minimap_pct,
    }
