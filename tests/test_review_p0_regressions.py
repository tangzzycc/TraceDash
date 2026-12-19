"""Regression tests matching Section 5 & Section 7 of TraceDash-RDNA-Review.md."""

from __future__ import annotations

import gzip
import json
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from tracedash.config import Settings
from tracedash.core.hardware import HardwareCollector
from tracedash.core.hardware.host import HostProbe
from tracedash.core.models import AcceleratorSample
from tracedash.core.profiler.chrome_trace import analyze_chrome_trace, diff_trace_reports
from tracedash.core.profiler.timeline import build_trace_timeline
from tracedash.server.app import create_app


def _write_trace(path: Path, events: list[dict]) -> Path:
    data = json.dumps({"traceEvents": events}).encode("utf-8")
    if path.suffix == ".gz":
        path.write_bytes(gzip.compress(data))
    else:
        path.write_bytes(data)
    return path


def test_unified_origin_zero_drift_idle_gap_section_5_1(tmp_path: Path) -> None:
    """Section 5.1 exact case: CPU starts 500us, GPU1 1100-5200us, GPU2 8100-9100us."""
    p = _write_trace(
        tmp_path / "origin.trace.json",
        [
            {
                "ph": "X",
                "cat": "cpu_op",
                "name": "aten::mm",
                "ts": 500,
                "dur": 700,
                "pid": 1,
                "tid": 1,
            },
            {
                "ph": "X",
                "cat": "kernel",
                "name": "Cijk_A",
                "ts": 1100,
                "dur": 4100,
                "pid": 0,
                "tid": 1,
            },
            {
                "ph": "X",
                "cat": "kernel",
                "name": "Cijk_B",
                "ts": 8100,
                "dur": 1000,
                "pid": 0,
                "tid": 1,
            },
        ],
    )
    rep = analyze_chrome_trace(p, min_gap_us=500.0)
    tl = build_trace_timeline(p, min_gap_us=500.0)

    assert rep.origin_us == 500.0
    assert tl["origin_us"] == 500.0
    assert len(rep.top_idle_gaps) == 1
    assert rep.top_idle_gaps[0].start_ms_rel == 4.7  # 5200 - 500 = 4700 us
    assert rep.top_idle_gaps[0].duration_ms == 2.9  # 8100 - 5200 = 2900 us
    assert tl["idle_gaps"][0] == [4700.0, 2900.0]


def test_true_cpu_self_time_same_thread_nested_and_cross_thread_isolated(tmp_path: Path) -> None:
    """Section 7: parent 100us with 10us+80us children -> self=10us; other thread ignored."""
    p = _write_trace(
        tmp_path / "nested.trace.json",
        [
            {
                "ph": "X",
                "cat": "cpu_op",
                "name": "op_parent",
                "ts": 1000,
                "dur": 100,
                "pid": 1,
                "tid": 10,
            },
            {
                "ph": "X",
                "cat": "cpu_op",
                "name": "op_child_a",
                "ts": 1005,
                "dur": 10,
                "pid": 1,
                "tid": 10,
            },
            {
                "ph": "X",
                "cat": "cpu_op",
                "name": "op_child_b",
                "ts": 1015,
                "dur": 80,
                "pid": 1,
                "tid": 10,
            },
            # Concurrent op on another thread must NOT subtract from op_parent.
            {
                "ph": "X",
                "cat": "cpu_op",
                "name": "op_other_tid",
                "ts": 1000,
                "dur": 50,
                "pid": 1,
                "tid": 20,
            },
        ],
    )
    rep = analyze_chrome_trace(p)
    by_name = {op.name: op for op in rep.top_operators}
    assert by_name["op_parent"].self_cpu_ms == 0.01  # 10 us
    assert by_name["op_parent"].inclusive_cpu_ms == 0.1  # 100 us
    assert by_name["op_child_a"].self_cpu_ms == 0.01
    assert by_name["op_child_b"].self_cpu_ms == 0.08
    assert by_name["op_other_tid"].self_cpu_ms == 0.05


def test_overlapping_streams_union_vs_sum_and_full_ab_diff_decomposition(tmp_path: Path) -> None:
    """Section 7: overlapping 10ms streams -> union 10ms, sum 20ms; rank 25/26 swap stable."""
    p_overlap = _write_trace(
        tmp_path / "overlap.trace.json",
        [
            {
                "ph": "X",
                "cat": "kernel",
                "name": "Cijk_s1",
                "ts": 1000,
                "dur": 10000,
                "pid": 0,
                "tid": 1,
            },
            {
                "ph": "X",
                "cat": "kernel",
                "name": "Cijk_s2",
                "ts": 1000,
                "dur": 10000,
                "pid": 0,
                "tid": 2,
            },
        ],
    )
    rep_ov = analyze_chrome_trace(p_overlap)
    assert rep_ov.gpu_busy_union_ms == 10.0
    assert sum(c.total_ms for c in rep_ov.categories) == 20.0

    # 30 kernels where #25 and #26 swap slightly, plus Section 5.4 exact decomposition case:
    # target_k: 100 calls * 20 us = 2.000 ms -> 130 calls * 22 us = 2.860 ms
    # count_delta = +0.600 ms, per_call_delta = +0.260 ms, total = +0.860 ms.
    ev_a = [
        {
            "ph": "X",
            "cat": "kernel",
            "name": "target_k",
            "ts": i * 30,
            "dur": 20,
            "pid": 0,
            "tid": 1,
        }
        for i in range(100)
    ]
    ev_b = [
        {
            "ph": "X",
            "cat": "kernel",
            "name": "target_k",
            "ts": i * 30,
            "dur": 22,
            "pid": 0,
            "tid": 1,
        }
        for i in range(130)
    ]
    for rank in range(1, 30):
        dur_a = 1000 - rank * 10
        dur_b = 1000 - rank * 10 + (15 if rank == 26 else (-15 if rank == 25 else 0))
        ev_a.append(
            {
                "ph": "X",
                "cat": "kernel",
                "name": f"k_{rank:02d}",
                "ts": 50000 + rank * 2000,
                "dur": dur_a,
                "pid": 0,
                "tid": 1,
            }
        )
        ev_b.append(
            {
                "ph": "X",
                "cat": "kernel",
                "name": f"k_{rank:02d}",
                "ts": 50000 + rank * 2000,
                "dur": dur_b,
                "pid": 0,
                "tid": 1,
            }
        )

    ra = analyze_chrome_trace(_write_trace(tmp_path / "a.trace.json", ev_a), top_n=25)
    rb = analyze_chrome_trace(_write_trace(tmp_path / "b.trace.json", ev_b), top_n=25)
    diff = diff_trace_reports(ra, rb, top_n=35)
    by_k = {d["name"]: d for d in diff["top_kernel_diffs"]}

    assert by_k["target_k"]["delta_ms"] == 0.86
    assert by_k["target_k"]["count_delta_ms"] == 0.6
    assert by_k["target_k"]["per_call_delta_ms"] == 0.26
    assert by_k["k_25"]["status"] == "changed"
    assert by_k["k_26"]["status"] == "changed"


def test_imported_no_host_hw_same_diff_rejected_and_duplicate_stage_artifacts(
    tmp_path: Path,
) -> None:
    """Section 7: offline import skips local hw, A==B returns 400, duplicate stage files work."""
    prof_dir = tmp_path / "traces"
    prof_dir.mkdir()

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/metrics":
            return httpx.Response(200, text="vllm:num_requests_running 0\n")
        if request.url.path == "/start_profile":
            return httpx.Response(200)
        if request.url.path == "/stop_profile":
            body = json.loads(request.content.decode()) if request.content else {}
            _ = body
            for idx, kname in ((0, "Cijk_stage0"), (1, "aotriton_flash_attn_stage1")):
                sub = prof_dir / f"20261219-01000{idx}_run_stage{idx}"
                sub.mkdir(parents=True, exist_ok=True)
                _write_trace(
                    sub / "trace_rank0.json.gz",
                    [
                        {
                            "ph": "X",
                            "cat": "kernel",
                            "name": kname,
                            "ts": 1000,
                            "dur": 2000 + idx * 500,
                            "pid": 0,
                            "tid": 1,
                        }
                    ],
                )
            return httpx.Response(200)
        if request.url.path == "/v1/chat/completions":
            sse = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
        return httpx.Response(404)

    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(
        settings,
        hardware=HardwareCollector(probes=[HostProbe()]),
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        start_collectors=False,
    )

    with TestClient(app) as tc:
        # Record a local GPU hardware sample right now.
        app.state.td.store.record_hardware(
            [
                AcceleratorSample(
                    timestamp_ms=10**12,
                    device_id="rocm:0",
                    vendor="amd",
                    kind="gpu",
                    name="AMD Radeon · gfx1151",
                    util_compute_pct=99.0,
                )
            ]
        )

        # 1. Offline import must NOT attach local host GPU hardware track.
        raw_bytes = gzip.compress(
            json.dumps(
                {
                    "traceEvents": [
                        {
                            "ph": "X",
                            "cat": "kernel",
                            "name": "Cijk_imp",
                            "ts": 100,
                            "dur": 500,
                            "pid": 0,
                            "tid": 1,
                        }
                    ]
                }
            ).encode()
        )
        imp = tc.post(
            "/api/profiles/import?label=offline1",
            files={"file": ("imp.trace.json.gz", raw_bytes, "application/gzip")},
        )
        assert imp.status_code == 200
        imp_id = imp.json()["profile_id"]
        tl_imp = tc.get(f"/api/profiles/{imp_id}/timeline").json()
        assert tl_imp["hardware_track"] == []
        assert tl_imp["hardware_aligned"] is False

        # 2. A == B diff must be rejected with HTTP 400.
        same_diff = tc.post(
            "/api/profiles/diff",
            json={"baseline_profile_id": imp_id, "candidate_profile_id": imp_id},
        )
        assert same_diff.status_code == 400

        # 3. Duplicate trace_rank0.json.gz across two subdirectories resolves identically
        #    for detail, timeline, AND raw download via artifact_id!
        inst = tc.post(
            "/api/instances",
            json={
                "base_url": "http://mock:8000",
                "engine_type": "vllm",
                "profiler_dir": str(prof_dir),
            },
        ).json()
        pr = tc.post(
            "/api/profiles/run",
            json={
                "instance_id": inst["id"],
                "mode": "live_window",
                "model": "m",
                "messages": [{"role": "user", "content": "hi"}],
                "stages": [0, 1],
            },
        )
        assert pr.status_code == 200, pr.text
        prof = pr.json()
        assert len(prof["artifacts"]) == 2
        for art in prof["artifacts"]:
            aid = art["artifact_id"]
            det = tc.get(f"/api/profiles/{prof['profile_id']}?artifact_id={aid}")
            tl = tc.get(f"/api/profiles/{prof['profile_id']}/timeline?artifact_id={aid}")
            raw = tc.get(f"/api/profiles/{prof['profile_id']}/raw/{aid}")
            raw_rel = tc.get(f"/api/profiles/{prof['profile_id']}/raw/{art['rel_path']}")
            assert det.status_code == 200
            assert tl.status_code == 200
            assert raw.status_code == 200
            assert raw_rel.status_code == 200
            assert det.json()["selected_artifact_id"] == aid
            assert tl.json()["artifact_id"] == aid

        # 4. Profile listing filters strictly by instance_id BEFORE limit.
        only_inst = tc.get(f"/api/profiles?instance_id={inst['id']}").json()
        assert len(only_inst) == 1 and only_inst[0]["profile_id"] == prof["profile_id"]
        # Slim list payload omits bulky all_kernels while detail keeps them.
        assert only_inst[0]["analysis"]["all_kernels"] == []
        full_det = tc.get(f"/api/profiles/{prof['profile_id']}").json()
        assert len(full_det["analysis"]["all_kernels"]) >= 1
        empty_other = tc.get("/api/profiles?instance_id=omni_nonexistent").json()
        assert empty_other == []


def test_directory_scan_zero_copy_import_safe_delete_and_kernel_backend(tmp_path: Path) -> None:
    """Test Trace Lab directory scan, zero-copy import, external file preservation, and backends."""
    ext_dir = tmp_path / "external_profiles"
    sub = ext_dir / "20261219-010000_run1"
    sub.mkdir(parents=True)
    f1 = _write_trace(
        ext_dir / "run_a.pt.trace.json.gz",
        [
            {
                "ph": "X",
                "cat": "kernel",
                "name": "Cijk_Alik_Bljk_MT64",
                "ts": 100,
                "dur": 400,
                "pid": 0,
                "tid": 1,
            },
            {
                "ph": "X",
                "cat": "kernel",
                "name": "triton_fused_rms_norm",
                "ts": 600,
                "dur": 200,
                "pid": 0,
                "tid": 1,
            },
        ],
    )
    f2 = _write_trace(
        sub / "trace_rank0.json.gz",
        [
            {
                "ph": "X",
                "cat": "kernel",
                "name": "aotriton_flash_attn_fwd",
                "ts": 100,
                "dur": 500,
                "pid": 0,
                "tid": 1,
            },
        ],
    )
    # Frontend-only trace should be skipped by default scan.
    _write_trace(
        ext_dir / "run_a.async_llm.pt.trace.json.gz",
        [{"ph": "X", "cat": "cpu_op", "name": "frontend", "ts": 1, "dur": 10, "pid": 1, "tid": 1}],
    )

    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(
        settings,
        hardware=HardwareCollector(probes=[HostProbe()]),
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(404))),
        start_collectors=False,
    )

    with TestClient(app) as tc:
        scan = tc.get(f"/api/profiles/scan-dir?path={ext_dir}")
        assert scan.status_code == 200
        scan_data = scan.json()
        assert scan_data["total_found"] == 2
        assert all("async_llm" not in item["name"] for item in scan_data["files"])

        imp = tc.post("/api/profiles/import-path", json={"directory": str(ext_dir)})
        assert imp.status_code == 200
        imp_data = imp.json()
        assert imp_data["imported_count"] == 2
        assert imp_data["reused_count"] == 0

        # Re-importing the same directory reuses existing records without duplicates.
        imp2 = tc.post("/api/profiles/import-path", json={"directory": str(ext_dir)})
        assert imp2.status_code == 200
        assert imp2.json()["imported_count"] == 0
        assert imp2.json()["reused_count"] == 2

        # Check separated semantic category vs implementation backend.
        pid_a = next(
            p["profile_id"] for p in imp_data["profiles"] if p["analysis"]["trace_file"] == f1.name
        )
        det_a = tc.get(f"/api/profiles/{pid_a}").json()
        by_name = {k["name"]: k for k in det_a["analysis"]["top_kernels"]}
        assert by_name["Cijk_Alik_Bljk_MT64"]["backend"] == "rocBLAS / Tensile"
        assert by_name["triton_fused_rms_norm"]["backend"] == "Triton"

        # Deleting a directory-imported profile MUST preserve the external original file on disk!
        assert tc.delete(f"/api/profiles/{pid_a}").status_code == 200
        assert f1.is_file() and f2.is_file()

        # Deleting an uploaded copy inside imported_traces_dir DOES clean TraceDash's own copy.
        up = tc.post(
            "/api/profiles/import?label=owned",
            files={"file": ("owned.trace.json.gz", f1.read_bytes(), "application/gzip")},
        )
        assert up.status_code == 200
        owned_path = Path(up.json()["trace_files"][0])
        assert owned_path.is_file()
        assert tc.delete(f"/api/profiles/{up.json()['profile_id']}").status_code == 200
        assert not owned_path.is_file()
