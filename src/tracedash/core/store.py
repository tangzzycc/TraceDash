"""In-memory ring buffer and SQLite WAL persistence for TraceDash."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Any

from tracedash.core.models import (
    AcceleratorSample,
    EngineCapabilities,
    InstanceConfig,
    NormalizedMetrics,
    OtlpSpanRecord,
    ProfileArtifact,
    ProfileRunRecord,
    RequestTimingSummary,
    TraceAnalysisReport,
)

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS instances (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    engine_type TEXT NOT NULL,
    base_url TEXT NOT NULL,
    profiler_dir TEXT NOT NULL DEFAULT '',
    capabilities_json TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS metric_samples (
    ts_ms INTEGER NOT NULL,
    instance_id TEXT NOT NULL,
    metric_key TEXT NOT NULL,
    value REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_metric_inst_key_ts
    ON metric_samples(instance_id, metric_key, ts_ms);
CREATE INDEX IF NOT EXISTS idx_metric_inst_ts
    ON metric_samples(instance_id, ts_ms);

CREATE TABLE IF NOT EXISTS hardware_samples (
    ts_ms INTEGER NOT NULL,
    device_id TEXT NOT NULL,
    vendor TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    util_compute REAL,
    util_memory REAL,
    mem_used INTEGER,
    mem_total INTEGER,
    gtt_used INTEGER,
    gtt_total INTEGER,
    swap_used INTEGER,
    power_w REAL,
    temp_c REAL,
    clock_mhz INTEGER,
    mem_clock_mhz INTEGER,
    extra_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_hw_dev_ts
    ON hardware_samples(device_id, ts_ms);
CREATE INDEX IF NOT EXISTS idx_hw_ts
    ON hardware_samples(ts_ms);

CREATE TABLE IF NOT EXISTS profile_runs (
    profile_id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL,
    request_id TEXT,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    started_ms INTEGER NOT NULL,
    capture_started_ms INTEGER,
    capture_finished_ms INTEGER,
    finished_ms INTEGER,
    prompt_preview TEXT NOT NULL DEFAULT '',
    request_metrics_json TEXT,
    trace_files_json TEXT NOT NULL DEFAULT '[]',
    artifacts_json TEXT NOT NULL DEFAULT '[]',
    primary_artifact_id TEXT,
    analysis_json TEXT,
    error_message TEXT
);
CREATE INDEX IF NOT EXISTS idx_profiles_started
    ON profile_runs(started_ms DESC);
CREATE INDEX IF NOT EXISTS idx_profiles_inst_started
    ON profile_runs(instance_id, started_ms DESC);

CREATE TABLE IF NOT EXISTS otlp_spans (
    trace_id TEXT NOT NULL,
    span_id TEXT NOT NULL PRIMARY KEY,
    parent_span_id TEXT NOT NULL DEFAULT '',
    request_id TEXT NOT NULL DEFAULT '',
    service_name TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    start_ns INTEGER NOT NULL,
    end_ns INTEGER NOT NULL,
    attrs_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_otlp_req ON otlp_spans(request_id, start_ns);
CREATE INDEX IF NOT EXISTS idx_otlp_trace ON otlp_spans(trace_id, start_ns);

CREATE TABLE IF NOT EXISTS kernel_captures (
    capture_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    dir_path TEXT NOT NULL,
    command TEXT NOT NULL DEFAULT '',
    kernel_regex TEXT NOT NULL DEFAULT '',
    created_ms INTEGER NOT NULL,
    finished_ms INTEGER,
    dispatches_json TEXT NOT NULL DEFAULT '[]',
    log_tail TEXT NOT NULL DEFAULT '',
    error_message TEXT
);
CREATE INDEX IF NOT EXISTS idx_kernel_captures_created
    ON kernel_captures(created_ms DESC);
"""


class TelemetryStore:
    """Thread-safe SQLite WAL store backed by hot in-memory ring buffers."""

    def __init__(self, db_path: Path, ring_capacity: int = 600, retention_hours: int = 24) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.ring_capacity = ring_capacity
        self.retention_hours = retention_hours
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL;")
        self._conn.execute("PRAGMA synchronous=NORMAL;")
        self._conn.executescript(SCHEMA_SQL)
        self._migrate_schema()
        self._conn.commit()

        self._hw_ring: dict[str, deque[AcceleratorSample]] = defaultdict(
            lambda: deque(maxlen=self.ring_capacity)
        )
        self._metric_ring: dict[str, deque[NormalizedMetrics]] = defaultdict(
            lambda: deque(maxlen=self.ring_capacity)
        )
        self._pending_hw: list[tuple[Any, ...]] = []
        self._pending_metrics: list[tuple[Any, ...]] = []

    def _migrate_schema(self) -> None:
        existing = {
            row["name"] for row in self._conn.execute("PRAGMA table_info(profile_runs)").fetchall()
        }
        additions = {
            "capture_started_ms": "INTEGER",
            "capture_finished_ms": "INTEGER",
            "artifacts_json": "TEXT NOT NULL DEFAULT '[]'",
            "primary_artifact_id": "TEXT",
        }
        for col, col_type in additions.items():
            if col not in existing:
                self._conn.execute(f"ALTER TABLE profile_runs ADD COLUMN {col} {col_type}")

    def close(self) -> None:
        with self._lock:
            self.flush()
            self._conn.close()

    # -- Instances --

    def upsert_instance(self, inst: InstanceConfig) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO instances (
                    id, name, engine_type, base_url, profiler_dir, capabilities_json, created_at_ms
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    engine_type = excluded.engine_type,
                    base_url = excluded.base_url,
                    profiler_dir = excluded.profiler_dir,
                    capabilities_json = excluded.capabilities_json
                """,
                (
                    inst.id,
                    inst.name,
                    inst.engine_type,
                    inst.base_url,
                    inst.profiler_dir,
                    inst.capabilities.model_dump_json(),
                    inst.created_at_ms or int(time.time() * 1000),
                ),
            )
            self._conn.commit()

    def delete_instance(self, instance_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM instances WHERE id = ?", (instance_id,))
            self._conn.commit()
            self._metric_ring.pop(instance_id, None)
            return cur.rowcount > 0

    def list_instances(self) -> list[InstanceConfig]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM instances ORDER BY created_at_ms ASC"
            ).fetchall()
        return [self._row_to_instance(r) for r in rows]

    def get_instance(self, instance_id: str) -> InstanceConfig | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM instances WHERE id = ?", (instance_id,)
            ).fetchone()
        return self._row_to_instance(row) if row is not None else None

    @staticmethod
    def _row_to_instance(row: sqlite3.Row) -> InstanceConfig:
        return InstanceConfig(
            id=row["id"],
            name=row["name"],
            engine_type=row["engine_type"],
            base_url=row["base_url"],
            profiler_dir=row["profiler_dir"],
            capabilities=EngineCapabilities.model_validate_json(row["capabilities_json"]),
            created_at_ms=row["created_at_ms"],
        )

    # -- Hardware samples --

    def record_hardware(self, samples: list[AcceleratorSample]) -> None:
        with self._lock:
            for s in samples:
                self._hw_ring[s.device_id].append(s)
                self._pending_hw.append(
                    (
                        s.timestamp_ms,
                        s.device_id,
                        s.vendor,
                        s.kind,
                        s.name,
                        s.util_compute_pct,
                        s.util_memory_pct,
                        s.mem_used_bytes,
                        s.mem_total_bytes,
                        s.gtt_used_bytes,
                        s.gtt_total_bytes,
                        s.swap_used_bytes,
                        s.power_w,
                        s.temp_c,
                        s.clock_mhz,
                        s.mem_clock_mhz,
                        json.dumps(s.extra),
                    )
                )

    def latest_hardware(self) -> list[AcceleratorSample]:
        with self._lock:
            return [ring[-1] for ring in self._hw_ring.values() if ring]

    def query_hardware(
        self,
        from_ms: int,
        to_ms: int | None = None,
        device_id: str | None = None,
    ) -> list[AcceleratorSample]:
        to_val = to_ms if to_ms is not None else int(time.time() * 1000) + 1000
        with self._lock:
            if device_id:
                rows = self._conn.execute(
                    """
                    SELECT * FROM hardware_samples
                    WHERE device_id = ? AND ts_ms >= ? AND ts_ms <= ?
                    ORDER BY ts_ms ASC
                    """,
                    (device_id, from_ms, to_val),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT * FROM hardware_samples
                    WHERE ts_ms >= ? AND ts_ms <= ?
                    ORDER BY ts_ms ASC
                    """,
                    (from_ms, to_val),
                ).fetchall()
            pending = [
                r
                for r in self._pending_hw
                if from_ms <= r[0] <= to_val and (device_id is None or r[1] == device_id)
            ]

        out = [
            AcceleratorSample(
                timestamp_ms=r["ts_ms"],
                device_id=r["device_id"],
                vendor=r["vendor"],
                kind=r["kind"],
                name=r["name"],
                util_compute_pct=r["util_compute"],
                util_memory_pct=r["util_memory"],
                mem_used_bytes=r["mem_used"],
                mem_total_bytes=r["mem_total"],
                gtt_used_bytes=r["gtt_used"],
                gtt_total_bytes=r["gtt_total"],
                swap_used_bytes=r["swap_used"],
                power_w=r["power_w"],
                temp_c=r["temp_c"],
                clock_mhz=r["clock_mhz"],
                mem_clock_mhz=r["mem_clock_mhz"],
                extra=json.loads(r["extra_json"] or "{}"),
            )
            for r in rows
        ]
        if pending:
            seen = {(s.timestamp_ms, s.device_id) for s in out}
            for r in pending:
                if (r[0], r[1]) in seen:
                    continue
                seen.add((r[0], r[1]))
                out.append(
                    AcceleratorSample(
                        timestamp_ms=r[0],
                        device_id=r[1],
                        vendor=r[2],
                        kind=r[3],
                        name=r[4],
                        util_compute_pct=r[5],
                        util_memory_pct=r[6],
                        mem_used_bytes=r[7],
                        mem_total_bytes=r[8],
                        gtt_used_bytes=r[9],
                        gtt_total_bytes=r[10],
                        swap_used_bytes=r[11],
                        power_w=r[12],
                        temp_c=r[13],
                        clock_mhz=r[14],
                        mem_clock_mhz=r[15],
                        extra=json.loads(r[16] or "{}"),
                    )
                )
            out.sort(key=lambda s: s.timestamp_ms)
        return out

    # -- Engine metrics --

    def record_metrics(self, snapshot: NormalizedMetrics) -> None:
        with self._lock:
            self._metric_ring[snapshot.instance_id].append(snapshot)
            for key, val in snapshot.values.items():
                self._pending_metrics.append(
                    (snapshot.timestamp_ms, snapshot.instance_id, key, val)
                )

    def latest_metrics(self, instance_id: str) -> NormalizedMetrics | None:
        with self._lock:
            ring = self._metric_ring.get(instance_id)
            return ring[-1] if ring else None

    def query_metrics(
        self,
        instance_id: str,
        from_ms: int,
        to_ms: int | None = None,
        keys: list[str] | None = None,
    ) -> dict[str, list[tuple[int, float]]]:
        to_val = to_ms if to_ms is not None else int(time.time() * 1000) + 1000
        key_set = set(keys) if keys else None
        with self._lock:
            if keys:
                placeholders = ",".join("?" for _ in keys)
                rows = self._conn.execute(
                    f"""
                    SELECT ts_ms, metric_key, value FROM metric_samples
                    WHERE instance_id = ? AND ts_ms >= ? AND ts_ms <= ?
                      AND metric_key IN ({placeholders})
                    ORDER BY ts_ms ASC
                    """,
                    (instance_id, from_ms, to_val, *keys),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT ts_ms, metric_key, value FROM metric_samples
                    WHERE instance_id = ? AND ts_ms >= ? AND ts_ms <= ?
                    ORDER BY ts_ms ASC
                    """,
                    (instance_id, from_ms, to_val),
                ).fetchall()
            pending = [
                r
                for r in self._pending_metrics
                if r[1] == instance_id
                and from_ms <= r[0] <= to_val
                and (key_set is None or r[2] in key_set)
            ]
        series: dict[str, list[tuple[int, float]]] = defaultdict(list)
        seen: set[tuple[str, int]] = set()
        for r in rows:
            k = r["metric_key"]
            ts = r["ts_ms"]
            series[k].append((ts, float(r["value"])))
            seen.add((k, ts))
        for ts, _, k, val in pending:
            if (k, ts) not in seen:
                series[k].append((ts, float(val)))
                seen.add((k, ts))
        if pending:
            for pts in series.values():
                pts.sort(key=lambda p: p[0])
        return dict(series)

    # -- Profile runs --

    def save_profile_run(self, rec: ProfileRunRecord) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO profile_runs (
                    profile_id, instance_id, request_id, mode, status, started_ms,
                    capture_started_ms, capture_finished_ms, finished_ms, prompt_preview,
                    request_metrics_json, trace_files_json, artifacts_json,
                    primary_artifact_id, analysis_json, error_message
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(profile_id) DO UPDATE SET
                    status = excluded.status,
                    capture_started_ms = excluded.capture_started_ms,
                    capture_finished_ms = excluded.capture_finished_ms,
                    finished_ms = excluded.finished_ms,
                    request_metrics_json = excluded.request_metrics_json,
                    trace_files_json = excluded.trace_files_json,
                    artifacts_json = excluded.artifacts_json,
                    primary_artifact_id = excluded.primary_artifact_id,
                    analysis_json = excluded.analysis_json,
                    error_message = excluded.error_message
                """,
                (
                    rec.profile_id,
                    rec.instance_id,
                    rec.request_id,
                    rec.mode,
                    rec.status,
                    rec.started_ms,
                    rec.capture_started_ms,
                    rec.capture_finished_ms,
                    rec.finished_ms,
                    rec.prompt_preview,
                    rec.request_metrics.model_dump_json() if rec.request_metrics else None,
                    json.dumps(rec.trace_files),
                    json.dumps([a.model_dump() for a in rec.artifacts]),
                    rec.primary_artifact_id,
                    rec.analysis.model_dump_json() if rec.analysis else None,
                    rec.error_message,
                ),
            )
            self._conn.commit()

    def delete_profile_run(self, profile_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM profile_runs WHERE profile_id = ?", (profile_id,))
            self._conn.commit()
            return cur.rowcount > 0

    def get_profile_run(self, profile_id: str) -> ProfileRunRecord | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM profile_runs WHERE profile_id = ?", (profile_id,)
            ).fetchone()
        return self._row_to_profile(row) if row is not None else None

    def list_profile_runs(
        self,
        limit: int = 50,
        *,
        instance_id: str | None = None,
    ) -> list[ProfileRunRecord]:
        with self._lock:
            if instance_id is not None:
                rows = self._conn.execute(
                    "SELECT * FROM profile_runs WHERE instance_id = ? "
                    "ORDER BY started_ms DESC LIMIT ?",
                    (instance_id, limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM profile_runs ORDER BY started_ms DESC LIMIT ?", (limit,)
                ).fetchall()
        return [self._row_to_profile(r) for r in rows]

    @staticmethod
    def _row_to_profile(row: sqlite3.Row) -> ProfileRunRecord:
        keys = set(row.keys())
        raw_artifacts = (
            json.loads(row["artifacts_json"] or "[]") if "artifacts_json" in keys else []
        )
        artifacts = [ProfileArtifact.model_validate(a) for a in raw_artifacts]
        return ProfileRunRecord(
            profile_id=row["profile_id"],
            instance_id=row["instance_id"],
            request_id=row["request_id"],
            mode=row["mode"],
            status=row["status"],
            started_ms=row["started_ms"],
            capture_started_ms=row["capture_started_ms"] if "capture_started_ms" in keys else None,
            capture_finished_ms=(
                row["capture_finished_ms"] if "capture_finished_ms" in keys else None
            ),
            finished_ms=row["finished_ms"],
            prompt_preview=row["prompt_preview"],
            request_metrics=(
                RequestTimingSummary.model_validate_json(row["request_metrics_json"])
                if row["request_metrics_json"]
                else None
            ),
            trace_files=json.loads(row["trace_files_json"] or "[]"),
            artifacts=artifacts,
            primary_artifact_id=(
                row["primary_artifact_id"] if "primary_artifact_id" in keys else None
            ),
            analysis=(
                TraceAnalysisReport.model_validate_json(row["analysis_json"])
                if row["analysis_json"]
                else None
            ),
            error_message=row["error_message"],
        )

    # -- OTLP spans --

    def save_otlp_spans(self, spans: list[OtlpSpanRecord]) -> None:
        if not spans:
            return
        with self._lock:
            self._conn.executemany(
                """
                INSERT OR REPLACE INTO otlp_spans (
                    trace_id, span_id, parent_span_id, request_id, service_name,
                    name, start_ns, end_ns, attrs_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        s.trace_id,
                        s.span_id,
                        s.parent_span_id,
                        s.request_id,
                        s.service_name,
                        s.name,
                        s.start_ns,
                        s.end_ns,
                        json.dumps(s.attrs),
                    )
                    for s in spans
                ],
            )
            self._conn.commit()

    def list_recent_traces(self, limit: int = 40) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT trace_id,
                       MAX(request_id) AS request_id,
                       MAX(service_name) AS service_name,
                       MIN(start_ns) AS start_ns,
                       MAX(end_ns) AS end_ns,
                       COUNT(*) AS span_count
                FROM otlp_spans
                GROUP BY trace_id
                ORDER BY start_ns DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [
            {
                "trace_id": r["trace_id"],
                "request_id": r["request_id"],
                "service_name": r["service_name"],
                "start_ms": r["start_ns"] // 1_000_000,
                "duration_ms": round((r["end_ns"] - r["start_ns"]) / 1e6, 2),
                "span_count": r["span_count"],
            }
            for r in rows
        ]

    def get_trace_spans(self, trace_or_request_id: str) -> list[OtlpSpanRecord]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM otlp_spans
                WHERE trace_id = ? OR request_id = ?
                ORDER BY start_ns ASC
                """,
                (trace_or_request_id, trace_or_request_id),
            ).fetchall()
        return [
            OtlpSpanRecord(
                trace_id=r["trace_id"],
                span_id=r["span_id"],
                parent_span_id=r["parent_span_id"],
                request_id=r["request_id"],
                service_name=r["service_name"],
                name=r["name"],
                start_ns=r["start_ns"],
                end_ns=r["end_ns"],
                duration_ms=round((r["end_ns"] - r["start_ns"]) / 1e6, 3),
                attrs=json.loads(r["attrs_json"] or "{}"),
            )
            for r in rows
        ]

    # -- Standalone Kernel Lab captures --

    def save_kernel_capture(self, rec: dict[str, Any]) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT OR REPLACE INTO kernel_captures (
                    capture_id, name, mode, status, dir_path, command, kernel_regex,
                    created_ms, finished_ms, dispatches_json, log_tail, error_message
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    rec["capture_id"],
                    rec["name"],
                    rec["mode"],
                    rec["status"],
                    rec["dir_path"],
                    rec.get("command") or "",
                    rec.get("kernel_regex") or "",
                    int(rec["created_ms"]),
                    rec.get("finished_ms"),
                    json.dumps(rec.get("dispatches") or []),
                    rec.get("log_tail") or "",
                    rec.get("error_message"),
                ),
            )
            self._conn.commit()

    def get_kernel_capture(self, capture_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM kernel_captures WHERE capture_id = ?", (capture_id,)
            ).fetchone()
        return self._row_to_kernel_capture(row) if row is not None else None

    def list_kernel_captures(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM kernel_captures ORDER BY created_ms DESC LIMIT ?", (limit,)
            ).fetchall()
        return [self._row_to_kernel_capture(r) for r in rows]

    def delete_kernel_capture(self, capture_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM kernel_captures WHERE capture_id = ?", (capture_id,)
            )
            self._conn.commit()
            return cur.rowcount > 0

    @staticmethod
    def _row_to_kernel_capture(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "capture_id": row["capture_id"],
            "name": row["name"],
            "mode": row["mode"],
            "status": row["status"],
            "dir_path": row["dir_path"],
            "command": row["command"],
            "kernel_regex": row["kernel_regex"],
            "created_ms": row["created_ms"],
            "finished_ms": row["finished_ms"],
            "dispatches": json.loads(row["dispatches_json"] or "[]"),
            "log_tail": row["log_tail"],
            "error_message": row["error_message"],
        }

    # -- Flush & retention --

    def flush(self) -> None:
        with self._lock:
            if self._pending_hw:
                self._conn.executemany(
                    """
                    INSERT INTO hardware_samples (
                        ts_ms, device_id, vendor, kind, name, util_compute, util_memory,
                        mem_used, mem_total, gtt_used, gtt_total, swap_used,
                        power_w, temp_c, clock_mhz, mem_clock_mhz, extra_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    self._pending_hw,
                )
                self._pending_hw.clear()
            if self._pending_metrics:
                self._conn.executemany(
                    """
                    INSERT INTO metric_samples (ts_ms, instance_id, metric_key, value)
                    VALUES (?, ?, ?, ?)
                    """,
                    self._pending_metrics,
                )
                self._pending_metrics.clear()
            self._conn.commit()

    def prune_expired(self, now_ms: int | None = None) -> None:
        cutoff_ms = (now_ms or int(time.time() * 1000)) - self.retention_hours * 3600 * 1000
        cutoff_ns = cutoff_ms * 1_000_000
        with self._lock:
            self.flush()
            self._conn.execute("DELETE FROM metric_samples WHERE ts_ms < ?", (cutoff_ms,))
            self._conn.execute("DELETE FROM hardware_samples WHERE ts_ms < ?", (cutoff_ms,))
            self._conn.execute("DELETE FROM otlp_spans WHERE end_ns < ?", (cutoff_ns,))
            self._conn.commit()
