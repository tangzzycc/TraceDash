"""Split a serving trace into engine steps and expose one representative step.

Kernels are assigned to the step whose host-side annotation launched them. The
GPU copies of those annotations overlap when the engine schedules ahead, and a
replayed graph has no per-kernel host op, so the launch correlation is the only
link that holds for both eager and graph execution.
"""

from __future__ import annotations

import bisect
import functools
import json
import re
import statistics
from pathlib import Path
from typing import Any

from tracedash.core.profiler.classifier import classify_kernel
from tracedash.core.profiler.timeline import GPU_CATS, _open_trace

_STEP_RE = re.compile(r"execute_context_(\d+)\((\d+)\)_generation_(\d+)\((\d+)\)")


_LAUNCH_RE = re.compile(r"LaunchKernel|GraphLaunch|Memcpy|Memset", re.I)


def _step_kind(name: str) -> tuple[str, str]:
    match = _STEP_RE.search(name)
    if not match:
        return "step", name
    ctx, ctx_tok, _, gen_tok = (int(v) for v in match.groups())
    if ctx and gen_tok:
        return "mixed", f"Prefill {ctx_tok} + Decode {gen_tok}"
    return ("prefill", f"Prefill {ctx_tok}") if ctx else ("decode", f"Decode × {gen_tok}")


def _summarize(kernels: list[tuple[float, float, str, str]]) -> dict[str, Any]:
    cats: dict[str, list[float]] = {}
    names: dict[str, list[Any]] = {}
    busy, end = 0.0, float("-inf")
    for ts, dur, name, cat in kernels:
        cats.setdefault(cat, []).append(dur)
        names.setdefault(name, [cat, []])[1].append(dur)
        busy += max(0.0, ts + dur - max(ts, end))
        end = max(end, ts + dur)
    return {
        "span_us": round(end - kernels[0][0], 2),
        "busy_us": round(busy, 2),
        "kernels": len(kernels),
        "categories": {k: {"us": round(sum(v), 2), "n": len(v)} for k, v in cats.items()},
        "names": [
            {"name": k, "category": c, "us": round(sum(v), 2), "n": len(v)}
            for k, (c, v) in sorted(names.items(), key=lambda kv: -sum(kv[1][1]))[:40]
        ],
    }


def align_queue_clocks(kernels: list[list[Any]]) -> float:
    """Undo a constant timestamp offset between hardware queues, in place.

    Each item is [ts, dur, ..., launch_ts] and the list is in launch order. Some
    ROCm profiler builds stamp one queue a fixed time later than the other, so
    start times jump forward and then back by the same amount whenever launches
    alternate between queues; real waits never jump back. Those jumps give the
    offset. A kernel cannot start before its launch, so it belongs to the late
    queue when it still starts after the launch with the offset removed.
    Returns the offset, or 0 when the trace shows no such pattern.
    """
    back = sorted(
        a[0] - b[0] for a, b in zip(kernels, kernels[1:], strict=False) if a[0] - b[0] > 20_000.0
    )
    cluster: list[float] = []
    for i, low in enumerate(back):
        near = back[i : bisect.bisect_right(back, 1.02 * low)]
        if len(near) >= len(cluster):
            cluster = near
    if len(cluster) < 3:
        return 0.0
    # Any wait between the two kernels shortens the jump, so take the upper end.
    offset = cluster[-1 - len(cluster) // 20]
    for item in kernels:
        if item[0] - item[-1] >= offset:
            item[0] -= offset
    return offset


def drop_stray_records(raw: list[list[Any]]) -> int:
    """Remove graph kernels the profiler stamped far away from their replay.

    One hipGraphLaunch covers every kernel of a replay, which run back to back.
    Some profiler builds leave the odd record of a replay with a time near the
    end of the trace. A few kernels past a 30 ms hole are such records; a whole
    queue on a late clock leaves many. Returns the number of records removed.
    """
    replays: dict[Any, list[list[Any]]] = {}
    for item in raw:
        replays.setdefault(item[4], []).append(item)
    stray: set[int] = set()
    for corr, items in replays.items():
        if corr is None or len(items) < 50:
            continue
        items.sort(key=lambda item: item[0])
        for cut in range(len(items) - max(2, len(items) // 200), len(items)):
            if items[cut][0] - items[cut - 1][0] > 30_000.0:
                stray.update(id(item) for item in items[cut:])
                break
    if stray:
        raw[:] = [item for item in raw if id(item) not in stray]
    return len(stray)


def extract_steps(path: Path | str) -> list[dict[str, Any]]:
    """Return engine steps in launch order, each with its GPU kernels."""
    with _open_trace(Path(path)) as fh:
        payload = json.load(fh)
    events = payload if isinstance(payload, list) else payload.get("traceEvents", [])
    marks: list[tuple[float, str]] = []
    launch: dict[Any, float] = {}
    calls: list[tuple[float, float, str]] = []
    raw: list[list[Any]] = []
    for ev in events:
        cat = str(ev.get("cat", "")).lower()
        if ev.get("dur") is None:
            continue
        name = str(ev.get("name", ""))
        corr = (ev.get("args") or {}).get("correlation")
        if cat == "user_annotation" and _STEP_RE.search(name):
            marks.append((float(ev["ts"]), name))
        elif cat in ("cuda_runtime", "hip_runtime", "cuda_driver") and corr is not None:
            launch[corr] = float(ev["ts"])
            if _LAUNCH_RE.search(name):
                calls.append((float(ev["ts"]), float(ev["dur"]), name))
        elif cat in GPU_CATS:
            raw.append([float(ev["ts"]), float(ev["dur"]), name, cat, corr])
    if not marks or not raw:
        return []
    marks.sort()
    starts = [m[0] for m in marks]
    for item in raw:
        item.append(launch.get(item[4], item[0]))
    drop_stray_records(raw)
    raw.sort(key=lambda item: (item[5], item[0]))
    offset = align_queue_clocks(raw)
    buckets: list[list[tuple[float, float, str, str]]] = [[] for _ in marks]
    for ts, dur, name, cat, _, launched in raw:
        idx = bisect.bisect_right(starts, launched) - 1
        if idx >= 0:
            buckets[idx].append((ts, dur, name, classify_kernel(name, cat)))
    host: list[list[tuple[float, float, str]]] = [[] for _ in marks]
    for call in sorted(calls):
        idx = bisect.bisect_right(starts, call[0]) - 1
        if idx >= 0:
            host[idx].append(call)
    steps = []
    for (_, name), kernels, launches in zip(marks, buckets, host, strict=True):
        if not kernels:
            continue
        kernels.sort()
        kind, label = _step_kind(name)
        steps.append(
            {
                "kind": kind,
                "label": label,
                "kernel_events": kernels,
                "launch_events": launches,
                "clock_offset_us": round(offset, 1),
                **_summarize(kernels),
            }
        )
    return steps


def _sequence(steps: list[dict[str, Any]]) -> list[list[Any]]:
    """[start, duration, kind, label] of every step for a request-level strip.

    A stray kernel on the wrong clock stretches its step across the neighbours,
    so implausibly long spans fall back to the typical one for that label.
    """
    typical = {
        label: statistics.median(s["span_us"] for s in steps if s["label"] == label)
        for label in {s["label"] for s in steps}
    }
    first = steps[0]["kernel_events"][0][0]
    return [
        [
            round(s["kernel_events"][0][0] - first, 1),
            s["span_us"] if s["span_us"] <= 1.5 * typical[s["label"]] else typical[s["label"]],
            s["kind"],
            s["label"],
        ]
        for s in steps
    ]


@functools.lru_cache(maxsize=4)
def _cached_steps(path: str, _mtime_ns: int) -> list[dict[str, Any]]:
    """Switching the step kind re-reads the same trace, so keep the last few."""
    return extract_steps(path)


def representative_step(path: Path | str, label: str | None = None) -> dict[str, Any] | None:
    """Pick the step with median GPU span among those with the usual kernel count."""
    steps = _cached_steps(str(path), Path(path).stat().st_mtime_ns)
    if not steps:
        return None
    groups: dict[str, list[dict[str, Any]]] = {}
    for step in steps:
        groups.setdefault(step["label"], []).append(step)
    decode = [k for k, v in groups.items() if v[0]["kind"] == "decode"]
    if label not in groups:
        label = max(decode or groups, key=lambda k: len(groups[k]))
    pool = groups[label]
    # Dropped profiler records leave fragments of a few kernels, sometimes more
    # often than any exact size repeats. Judge sizes against the larger steps.
    sizes = sorted(s["kernels"] for s in pool)
    full = [n for n in sizes if n >= 0.8 * sizes[-1 - len(sizes) // 10]]
    usual = statistics.median(full)
    pool = (
        sorted(
            (s for s in pool if abs(s["kernels"] - usual) <= max(2, usual // 200)),
            key=lambda s: s["span_us"],
        )
        or sorted(pool, key=lambda s: abs(s["kernels"] - usual))[:1]
    )
    pick = dict(pool[len(pool) // 2])
    origin = pick["kernel_events"][0][0]
    pick["kernel_events"] = [
        [round(ts - origin, 2), round(dur, 2), name, cat]
        for ts, dur, name, cat in pick["kernel_events"]
    ]
    # The host runs ahead of the GPU, so its lane keeps its own origin.
    launches = pick.get("launch_events") or []
    base = launches[0][0] if launches else 0.0
    pick["launch_events"] = [[round(ts - base, 2), round(d, 2), n] for ts, d, n in launches]
    pick["launch_span_us"] = round(launches[-1][0] + launches[-1][1] - base, 2) if launches else 0.0
    pick["sampled_steps"] = len(pool)
    pick["sequence"] = _sequence(steps)
    pick["available"] = [{"label": k, "count": len(v)} for k, v in groups.items()]
    return pick
