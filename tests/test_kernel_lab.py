"""Unit & API integration tests for standalone Kernel Lab (rocprofv3 ATT profiler)."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from tracedash.config import Settings
from tracedash.core.hardware import HardwareCollector
from tracedash.core.kernel_lab.analysis import (
    TOKEN_ID_IMMED,
    TOKEN_ID_MATRIX,
    TOKEN_ID_VALU,
    TOKEN_ID_VMEM,
    apply_custom_token_type,
    build_microarch_diagnoses,
    build_waitcnt_dependencies,
    classify_isa_mnemonic,
    compute_hidden_latency_for_simd,
    compute_occupancy_limits,
)
from tracedash.core.kernel_lab.att_parser import (
    discover_att_dispatches,
    load_dispatch_overview,
    load_dispatch_wave,
)
from tracedash.server.app import create_app


def _make_synthetic_att_dir(root: Path) -> Path:
    disp = root / "ui_output_agent_4896_dispatch_7"
    disp.mkdir(parents=True, exist_ok=True)

    # Source snapshot
    src_file = disp / "source_0_demo_kernel.py"
    src_file.write_text(
        "@triton.jit\n"
        "def demo_kernel(x, y):\n"
        "    a = tl.load(x)\n"
        "    b = a * 2\n"
        "    tl.store(y, b)\n",
        encoding="utf-8",
    )
    (disp / "snapshots.json").write_text(
        json.dumps({"/": {"tmp": {"demo_kernel.py": "source_0_demo_kernel.py"}}}),
        encoding="utf-8",
    )

    # filenames.json
    (disp / "filenames.json").write_text(
        json.dumps(
            {
                "gfxip": 11,
                "gfxv": "navi",
                "counter_names": [],
                "wave_filenames": {
                    "0": {
                        "0": {
                            "0": {"0": ["se0_sm0_sl0_wv0.json", 100, 320]},
                            "1": {"0": ["se0_sm0_sl1_wv0.json", 100, 310]},
                        }
                    }
                },
                "other_simd_filenames": {},
            }
        ),
        encoding="utf-8",
    )

    # code.json: [ISA, _, LineNumber, Source, Codeobj, Vaddr, Hit, Latency, Stall, Idle]
    code_rows = [
        ["; demo_kernel", 0, 0, "", 1, 4096, 0, 0, 0, 0],
        [".LBB0_1:", 0, 1, "", 1, 4100, 0, 0, 0, 0],
        [
            "buffer_load_b128 v[0:3], v4, s[0:3], 0 offen",
            0,
            2,
            "/tmp/demo_kernel.py:3",
            1,
            4104,
            2,
            20,
            0,
            0,
        ],
        ["s_waitcnt vmcnt(0)", 0, 3, "/tmp/demo_kernel.py:3", 1, 4112, 2, 160, 150, 0],
        [
            "v_wmma_f32_16x16x16_bf16 v[8:15], v[0:7], v[0:7], v[8:15]",
            0,
            4,
            "/tmp/demo_kernel.py:4",
            1,
            4116,
            2,
            80,
            0,
            0,
        ],
        [
            "global_store_b128 v[4:5], v[8:11], off",
            0,
            5,
            "/tmp/demo_kernel.py:5",
            1,
            4124,
            2,
            20,
            0,
            0,
        ],
    ]
    (disp / "code.json").write_text(
        json.dumps({"code": code_rows, "version": "3.1.0"}), encoding="utf-8"
    )

    # Wave 0 runs buffer_load, then long WMMA [120..200], then store
    wv0 = {
        "wave": {
            "id": 0,
            "cu": 1,
            "simd": 0,
            "slot": 0,
            "begin": 100,
            "end": 320,
            "instructions": [
                [100, TOKEN_ID_VMEM, 0, 10, 2],
                [110, TOKEN_ID_IMMED, 5, 10, 3],
                [120, TOKEN_ID_VALU, 0, 80, 4],  # upgraded to MATRIX by custom token type!
                [210, TOKEN_ID_VMEM, 0, 10, 5],
            ],
            "timeline": [[2, 10], [4, 5], [2, 85], [1, 120]],
            "waitcnt": [],  # leave empty to exercise waitcnt_gfx10 fallback
        }
    }
    (disp / "se0_sm0_sl0_wv0.json").write_text(json.dumps(wv0), encoding="utf-8")

    # Wave 1 stalls on s_waitcnt [120..200] directly overlapping Wave 0's WMMA -> hidden!
    wv1 = {
        "wave": {
            "id": 0,
            "cu": 1,
            "simd": 0,
            "slot": 1,
            "begin": 100,
            "end": 310,
            "instructions": [
                [100, TOKEN_ID_VMEM, 0, 10, 2],
                [120, TOKEN_ID_IMMED, 75, 80, 3],
                [200, TOKEN_ID_VALU, 0, 40, 4],
                [250, TOKEN_ID_VMEM, 0, 10, 5],
            ],
            "timeline": [[2, 10], [4, 75], [2, 55], [1, 70]],
            "waitcnt": [[3, [[2, 0]]]],
        }
    }
    (disp / "se0_sm0_sl1_wv0.json").write_text(json.dumps(wv1), encoding="utf-8")

    # occupancy.json & wstates2.json
    (disp / "occupancy.json").write_text(
        json.dumps(
            {
                "dispatches": {"7": "demo_kernel"},
                "0": [
                    [100, 1, 0, 0, 1, 7],
                    [100, 1, 0, 1, 1, 7],
                    [310, 1, 0, 1, 0, 7],
                    [320, 1, 0, 0, 0, 7],
                ],
            }
        ),
        encoding="utf-8",
    )
    (disp / "wstates2.json").write_text(
        json.dumps({"time": [100, 150, 200, 300], "state": [2, 1, 2, 0]}),
        encoding="utf-8",
    )
    (disp / "wstates4.json").write_text(
        json.dumps({"time": [100, 150, 200, 300], "state": [0, 1, 0, 0]}),
        encoding="utf-8",
    )

    # Optional sibling PMC CSV
    (root / "pmc_counter_collection.csv").write_text(
        "Dispatch_Id,Kernel_Name,Grid_Size,Workgroup_Size,LDS_Block_Size,Scratch_Size,VGPR_Count,SGPR_Count,Counter_Name,Counter_Value,Start_Timestamp,End_Timestamp\n"
        "7,demo_kernel,64,64,4096,0,32,64,SQ_WAVES,64,1000,15000\n"
        "7,demo_kernel,64,64,4096,0,32,64,SQ_INSTS_VALU,12800,1000,15000\n",
        encoding="utf-8",
    )
    return disp


def test_isa_classification_and_matrix_upgrade() -> None:
    wmma = "v_wmma_f32_16x16x16_bf16 v[0:7], v[8:15], v[16:23], v[0:7]"
    assert classify_isa_mnemonic(wmma) == "matrix"
    assert classify_isa_mnemonic("ds_store_b128 v76, v[178:181]") == "lds"
    assert classify_isa_mnemonic("buffer_load_b128 v[0:3], v4, s[0:3], 0") == "memory"
    assert classify_isa_mnemonic("s_waitcnt vmcnt(0) lgkmcnt(0)") == "wait"
    assert classify_isa_mnemonic("s_cbranch_scc0 .LBB0_2") == "branch"
    assert classify_isa_mnemonic(".LBB0_1:") == "label"
    assert classify_isa_mnemonic("; comment") == "comment"
    assert apply_custom_token_type(TOKEN_ID_VALU, wmma) == TOKEN_ID_MATRIX
    assert apply_custom_token_type(TOKEN_ID_VALU, "v_add_f32 v0, v1, v2") == TOKEN_ID_VALU


def test_hidden_latency_and_waitcnt_algorithms() -> None:
    # Wave 0 runs WMMA [100..200]; Wave 1 stalls on IMMED [100..180]
    waves = [
        {"begin": 100, "tokens": [(100, TOKEN_ID_MATRIX, 0, 100, 10)]},
        {"begin": 100, "tokens": [(100, TOKEN_ID_IMMED, 70, 80, 20)]},
    ]
    hl = compute_hidden_latency_for_simd(waves)
    assert hl[20].stall == 70
    assert hl[20].issue == 10
    assert hl[20].total == 80
    # WMMA never hides its own issue cycles
    assert hl[10].issue == 0

    # Waitcnt fallback simulation on gfx10/11
    code_by_line = {
        2: "buffer_load_b128 v[0:3], v4, s[0:3], 0",
        3: "ds_load_b128 v[4:7], v8",
        4: "s_waitcnt vmcnt(0) lgkmcnt(0)",
    }
    toks = [
        (10, TOKEN_ID_VMEM, 0, 4, 2),
        (14, 5, 0, 4, 3),
        (18, TOKEN_ID_IMMED, 40, 42, 4),
    ]
    edges = build_waitcnt_dependencies(toks, code_by_line)
    assert edges == [{"wait_line": 4, "sources": [2, 3]}]


def test_att_parser_overview_and_wave(tmp_path: Path) -> None:
    disp = _make_synthetic_att_dir(tmp_path)
    found = discover_att_dispatches(tmp_path)
    assert len(found) == 1
    assert found[0]["short_name"] == "demo_kernel"
    assert found[0]["vgpr_count"] == 32
    assert found[0]["has_source_snapshots"] is True
    assert found[0]["has_pmc"] is True

    ov = load_dispatch_overview(disp)
    assert ov["summary"]["has_source_correlation"] is True
    assert ov["summary"]["total_hidden"] > 0
    assert ov["summary"]["total_nonhidden"] < ov["summary"]["total_cycles"]
    assert ov["flamegraph"]["mode"] == "source"
    assert ov["flamegraph"]["root"]["total"] == ov["summary"]["total_cycles"]
    assert ov["occupancy"]["peak_waves"] == 2
    assert ov["occupancy"]["global_view"]["cu_count"] == 1
    assert len(ov["occupancy"]["global_view"]["lanes"][0]["waves"]) == 2
    assert ov["occupancy_limits"]["arch_family"] == "RDNA (gfx11)"
    assert ov["occupancy_limits"]["effective_waves_per_simd"] >= 1
    assert ov["pmc"]["derived"]["VALU_per_wave"] == 200.0

    # Wave endpoint upgrades v_wmma to MATRIX lane and computes waitcnt fallback
    wv = load_dispatch_wave(disp, se=0, simd=0, slot=0, wid=0)
    util_names = [u["name"] for u in wv["util_lanes"]]
    assert "MATRIX" in util_names
    assert wv["waitcnt"] == [{"wait_line": 3, "sources": [2]}]


def test_kernel_lab_api_import_inspect_and_safe_delete(tmp_path: Path) -> None:
    ext_dir = tmp_path / "external_att"
    disp = _make_synthetic_att_dir(ext_dir)

    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(
        settings,
        hardware=HardwareCollector(probes=[]),
        start_collectors=False,
    )
    with TestClient(app) as client:
        # Works with zero vLLM / vLLM-Omni instances registered
        assert client.get("/api/instances").json() == []

        env = client.get("/api/kernel-lab/env")
        assert env.status_code == 200
        assert len(env.json()["presets"]) >= 3

        scan = client.get("/api/kernel-lab/scan-dir", params={"path": str(ext_dir)})
        assert scan.status_code == 200
        assert scan.json()["total"] == 1

        imp = client.post("/api/kernel-lab/import-dir", json={"path": str(ext_dir)})
        assert imp.status_code == 200
        cap_id = imp.json()["capture_id"]

        # Idempotent re-import reuses same capture_id
        imp2 = client.post("/api/kernel-lab/import-dir", json={"path": str(ext_dir)})
        assert imp2.status_code == 200
        assert imp2.json()["capture_id"] == cap_id

        ov = client.get(f"/api/kernel-lab/captures/{cap_id}/dispatches/{disp.name}/overview")
        assert ov.status_code == 200
        assert ov.json()["summary"]["total_cycles"] == 280

        wv = client.get(
            f"/api/kernel-lab/captures/{cap_id}/dispatches/{disp.name}/wave",
            params={"se": 0, "simd": 0, "slot": 0, "wid": 0},
        )
        assert wv.status_code == 200
        assert len(wv.json()["lanes"]) == 2

        # Safe delete removes DB record WITHOUT touching external ATT directory!
        del_r = client.delete(f"/api/kernel-lab/captures/{cap_id}")
        assert del_r.status_code == 200
        assert (disp / "filenames.json").is_file()
        assert client.get(f"/api/kernel-lab/captures/{cap_id}").status_code == 404


def test_web_js_es_module_imports_resolve() -> None:
    import re

    web = Path(__file__).resolve().parent.parent / "src" / "tracedash" / "web" / "js"
    for f in sorted(web.rglob("*.js")):
        txt = f.read_text(encoding="utf-8")
        for m in re.finditer(r'import\s+\{([^}]+)\}\s+from\s+"([^"]+)"', txt):
            names = [n.strip().split(" as ")[0].strip() for n in m.group(1).split(",") if n.strip()]
            target = (f.parent / m.group(2)).resolve()
            assert target.is_file(), f"{f.name}: missing imported file {m.group(2)}"
            t_txt = target.read_text(encoding="utf-8")
            for n in names:
                assert re.search(
                    rf"\bexport\s+(async\s+)?(function|const|let|class)\s+{re.escape(n)}\b",
                    t_txt,
                ), f"{f.name}: missing export {n} in {m.group(2)}"


def test_occupancy_limiter_and_kernel_ab_diff_and_standalone_boot(tmp_path: Path) -> None:
    lim_vgpr = compute_occupancy_limits(11, {"vgpr_count": 256, "lds_size": 0})
    assert lim_vgpr["limiting_factor"] == "VGPR"
    assert lim_vgpr["effective_waves_per_simd"] <= 6

    dir_a = tmp_path / "att_a"
    dir_b = tmp_path / "att_b"
    disp_a = _make_synthetic_att_dir(dir_a)
    disp_b = _make_synthetic_att_dir(dir_b)
    # Speed up candidate B by halving s_waitcnt latency in code.json
    code_b = json.loads((disp_b / "code.json").read_text(encoding="utf-8"))
    for row in code_b["code"]:
        if row[2] == 3:
            row[7] = 60  # latency 160 -> 60
            row[8] = 50  # stall 150 -> 50
    (disp_b / "code.json").write_text(json.dumps(code_b), encoding="utf-8")

    # Standalone `tracedash kernel-lab` mode auto-imports --att-dir with zero vLLM instances
    settings = Settings(
        data_dir=tmp_path / "data",
        default_workspace="kernel_lab",
        initial_att_dirs=[str(dir_a), str(dir_b)],
    )
    app = create_app(settings, hardware=HardwareCollector(probes=[]), start_collectors=False)
    with TestClient(app) as client:
        env = client.get("/api/kernel-lab/env").json()
        assert env["default_workspace"] == "kernel_lab"

        # Cache-Control: no-store protects browser reloads from stale ES modules
        js_resp = client.get("/js/views/kernel_lab.js")
        assert js_resp.status_code == 200
        assert "no-store" in js_resp.headers.get("cache-control", "")

        caps = client.get("/api/kernel-lab/captures").json()
        assert len(caps) == 2
        cap_a = next(c for c in caps if str(dir_a.resolve()) == c["dir_path"])
        cap_b = next(c for c in caps if str(dir_b.resolve()) == c["dir_path"])

        # Same A == B rejected with 400
        same = client.post(
            "/api/kernel-lab/diff",
            json={
                "baseline_capture_id": cap_a["capture_id"],
                "baseline_dispatch_key": disp_a.name,
                "candidate_capture_id": cap_a["capture_id"],
                "candidate_dispatch_key": disp_a.name,
            },
        )
        assert same.status_code == 400

        diff = client.post(
            "/api/kernel-lab/diff",
            json={
                "baseline_capture_id": cap_a["capture_id"],
                "baseline_dispatch_key": disp_a.name,
                "candidate_capture_id": cap_b["capture_id"],
                "candidate_dispatch_key": disp_b.name,
            },
        )
        assert diff.status_code == 200
        body = diff.json()
        assert body["total_speedup"] > 1.3
        assert body["nonhidden_speedup"] > 1.3
        assert "Single-Kernel Microarch Diff" in body["markdown"]


def test_wave_view_keeps_concurrent_slots_when_capped(tmp_path: Path) -> None:
    disp = _make_synthetic_att_dir(tmp_path)
    fn = json.loads((disp / "filenames.json").read_text(encoding="utf-8"))
    slots = fn["wave_filenames"]["0"]["0"]
    # Slot 0 runs three more waves after the first pair has finished.
    for i in range(1, 4):
        slots["0"][str(i)] = ["se0_sm0_sl0_wv0.json", 100 + 300 * i, 320 + 300 * i]
    (disp / "filenames.json").write_text(json.dumps(fn), encoding="utf-8")

    view = load_dispatch_wave(disp, se=0, simd=0, slot=0, wid=0, max_waves=2, with_time_mix=True)

    assert [(w["slot"], w["wid"]) for w in view["lanes"]] == [(0, 0), (1, 0)]
    assert view["waves_total"] == 5
    assert view["waves_omitted"] == 3
    assert view["clock_covered"] == 400
    # Slot 0 waves (x4) wait 10 cycles on s_waitcnt, the slot 1 wave waits 80.
    assert view["time_mix"]["wait"] == (4 * 10 + 80) / 5


def test_overview_reports_traced_shader_engines(tmp_path: Path) -> None:
    ov = load_dispatch_overview(_make_synthetic_att_dir(tmp_path))
    assert ov["summary"]["traced_ses"] == [0]


def test_blocked_memory_issue_is_not_diagnosed_as_too_few_waves() -> None:
    notes = build_microarch_diagnoses(
        gfxip=11,
        isa_lines=[],
        pipe_breakdown={"memory": {"latency": 500, "stall": 400}},
        total_cycles=1000,
        total_nonhidden=1000,
        total_stall=450,
        kernel_meta={"vgpr_count": 96},
        peak_waves=640,
    )
    codes = [n["code"] for n in notes]
    assert "MEMORY_QUEUE_FULL" in codes
    assert "LOW_LATENCY_HIDING" not in codes
