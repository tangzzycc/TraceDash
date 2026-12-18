"""Lightweight Prometheus text exposition parser with rate and histogram quantile math."""

from __future__ import annotations

import math
import re
from collections import defaultdict
from dataclasses import dataclass, field

_SAMPLE_RE = re.compile(
    r"^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|NaN|\+Inf|-Inf)"
)
_LABEL_RE = re.compile(r'([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"')


@dataclass
class PromHistogram:
    buckets: dict[float, float] = field(default_factory=dict)
    total_sum: float = 0.0
    total_count: float = 0.0


@dataclass
class PromSnapshot:
    timestamp_s: float
    scalars: dict[str, float] = field(default_factory=dict)
    histograms: dict[str, PromHistogram] = field(default_factory=dict)
    models: set[str] = field(default_factory=set)
    metric_names: set[str] = field(default_factory=set)


def _parse_labels(raw: str | None) -> dict[str, str]:
    if not raw:
        return {}
    labels: dict[str, str] = {}
    for key, val in _LABEL_RE.findall(raw):
        labels[key] = val.replace('\\"', '"').replace("\\n", "\n").replace("\\\\", "\\")
    return labels


def parse_prometheus_text(text: str, timestamp_s: float) -> PromSnapshot:
    """Parse Prometheus text exposition format, aggregating series by metric name."""
    snap = PromSnapshot(timestamp_s=timestamp_s)
    scalars: dict[str, float] = defaultdict(float)
    hists: dict[str, PromHistogram] = defaultdict(PromHistogram)

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        m = _SAMPLE_RE.match(line)
        if not m:
            continue
        name, label_str, val_str = m.group(1), m.group(2), m.group(3)
        try:
            val = float(val_str)
        except ValueError:
            continue
        if math.isnan(val):
            continue

        labels = _parse_labels(label_str)
        model_name = labels.get("model_name")
        if model_name:
            snap.models.add(model_name)
        snap.metric_names.add(name)

        if name.endswith("_bucket") and "le" in labels:
            base = name[: -len("_bucket")]
            le_str = labels["le"]
            le = math.inf if le_str == "+Inf" else float(le_str)
            hists[base].buckets[le] = hists[base].buckets.get(le, 0.0) + val
        elif name.endswith("_sum"):
            base = name[: -len("_sum")]
            hists[base].total_sum += val
            scalars[name] += val
        elif name.endswith("_count"):
            base = name[: -len("_count")]
            hists[base].total_count += val
            scalars[name] += val
        else:
            scalars[name] += val

    snap.scalars = dict(scalars)
    snap.histograms = {k: v for k, v in hists.items() if v.buckets}
    return snap


def histogram_quantile(q: float, buckets: dict[float, float]) -> float | None:
    """Compute Prometheus-style linear-interpolated quantile over cumulative buckets."""
    if not buckets:
        return None
    ordered = sorted(buckets.items(), key=lambda kv: kv[0])
    total = ordered[-1][1]
    if total <= 0.0:
        return None
    rank = q * total
    prev_bound = 0.0
    prev_count = 0.0
    for bound, count in ordered:
        if count >= rank:
            if math.isinf(bound):
                return prev_bound
            span = count - prev_count
            if span <= 0.0:
                return bound
            frac = max(0.0, min(1.0, (rank - prev_count) / span))
            return prev_bound + (bound - prev_bound) * frac
        if not math.isinf(bound):
            prev_bound = bound
        prev_count = count
    return prev_bound


class RateAndQuantileCalculator:
    """Maintains previous scrape state per instance to compute windowed rates and quantiles."""

    def __init__(self) -> None:
        self._prev: dict[str, PromSnapshot] = {}

    def counter_delta(self, instance_id: str, curr: PromSnapshot, names: tuple[str, ...]) -> float:
        curr_val = _first_scalar(curr, names)
        if curr_val is None:
            return 0.0
        prev = self._prev.get(instance_id)
        if prev is None:
            return 0.0
        prev_val = _first_scalar(prev, names)
        if prev_val is None or curr_val < prev_val:
            return max(0.0, curr_val)
        return curr_val - prev_val

    def counter_rate(self, instance_id: str, curr: PromSnapshot, names: tuple[str, ...]) -> float:
        prev = self._prev.get(instance_id)
        if prev is None:
            return 0.0
        dt = curr.timestamp_s - prev.timestamp_s
        if dt <= 1e-6:
            return 0.0
        return self.counter_delta(instance_id, curr, names) / dt

    def histogram_window_stats(
        self,
        instance_id: str,
        curr: PromSnapshot,
        base_name: str,
        scale: float = 1.0,
    ) -> dict[str, float]:
        """Compute windowed mean/p50/p90/p99 from histogram deltas."""
        h_curr = curr.histograms.get(base_name)
        if h_curr is None:
            return {}
        prev = self._prev.get(instance_id)
        h_prev = prev.histograms.get(base_name) if prev else None

        delta_buckets: dict[float, float] = {}
        delta_count = h_curr.total_count
        delta_sum = h_curr.total_sum
        if h_prev is not None and h_curr.total_count >= h_prev.total_count:
            delta_count = h_curr.total_count - h_prev.total_count
            delta_sum = max(0.0, h_curr.total_sum - h_prev.total_sum)
            for bound, c_val in h_curr.buckets.items():
                p_val = h_prev.buckets.get(bound, 0.0)
                delta_buckets[bound] = max(0.0, c_val - p_val)
        else:
            delta_buckets = dict(h_curr.buckets)

        use_buckets = delta_buckets if delta_count > 0 else h_curr.buckets
        use_count = delta_count if delta_count > 0 else h_curr.total_count
        use_sum = delta_sum if delta_count > 0 else h_curr.total_sum
        if use_count <= 0:
            return {}

        out: dict[str, float] = {"mean": round((use_sum / use_count) * scale, 3)}
        for label, q in (("p50", 0.50), ("p90", 0.90), ("p99", 0.99)):
            val = histogram_quantile(q, use_buckets)
            if val is not None:
                out[label] = round(val * scale, 3)
        return out

    def commit(self, instance_id: str, curr: PromSnapshot) -> None:
        self._prev[instance_id] = curr

    def reset(self, instance_id: str) -> None:
        self._prev.pop(instance_id, None)


def _first_scalar(snap: PromSnapshot, names: tuple[str, ...]) -> float | None:
    for name in names:
        if name in snap.scalars:
            return snap.scalars[name]
    return None
