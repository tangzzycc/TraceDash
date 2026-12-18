"""Unit and integration tests for the standalone vLLM-Omni multi-stage multimodal plugin."""

from __future__ import annotations

import base64
import gzip
import io
import json
import wave
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from tracedash.config import Settings
from tracedash.core.hardware import HardwareCollector
from tracedash.core.hardware.host import HostProbe
from tracedash.core.models import InstanceConfig
from tracedash.core.prom_parser import RateAndQuantileCalculator, parse_prometheus_text
from tracedash.engines import default_registry
from tracedash.engines.vllm_omni.adapter import VLLMOmniEngineAdapter
from tracedash.engines.vllm_omni.metrics_map import normalize_vllm_omni_metrics
from tracedash.server.app import create_app


def _h(name: str, labels: str, buckets: list[tuple[str, int]], total_sum: float, count: int) -> str:
    lines = [f'{name}_bucket{{{labels},le="{b}"}} {c}' for b, c in buckets]
    lines.append(f"{name}_sum{{{labels}}} {total_sum}")
    lines.append(f"{name}_count{{{labels}}} {count}")
    return "\n".join(lines)


_M = 'model_name="MiniCPM-o-4.5"'
_E01 = f'{_M},from_stage="0",from_replica="0",to_stage="1",to_replica="0"'
_S2 = f'{_M},stage="2",replica="0"'

SAMPLE_OMNI_PROM_T1 = "\n".join(
    [
        f"vllm_omni:num_requests_running{{{_M}}} 3",
        f"vllm_omni:num_requests_waiting{{{_M}}} 1",
        f"vllm_omni:prompt_tokens_total{{{_M}}} 1000",
        f"vllm_omni:generation_tokens_total{{{_M}}} 400",
        f'vllm_omni:requests_success_total{{{_M},finished_reason="stop"}} 10',
        f'vllm_omni:requests_failed_total{{{_M},reason="stage_error"}} 0',
        _h("vllm_omni:e2e_request_latency_s", _M, [("0.5", 4), ("1.0", 9), ("+Inf", 10)], 6.0, 10),
        _h(
            "vllm_omni:stage_gen_time_s",
            f'{_M},stage="0",stage_type="llm"',
            [("0.25", 10), ("+Inf", 10)],
            1.5,
            10,
        ),
        _h(
            "vllm_omni:stage_gen_time_s",
            f'{_M},stage="1",stage_type="llm"',
            [("0.5", 10), ("+Inf", 10)],
            3.0,
            10,
        ),
        _h(
            "vllm_omni:stage_gen_time_s",
            f'{_M},stage="2",stage_type="diffusion"',
            [("0.25", 10), ("+Inf", 10)],
            1.2,
            10,
        ),
        f'vllm_omni:stage_waiting_requests{{{_M},stage="1"}} 5',
        f'vllm_omni:peak_memory_mb{{{_M},stage="2"}} 2048',
        f'vllm:kv_cache_usage_perc{{{_M},stage="0",replica="0"}} 0.42',
        _h("vllm_omni:transfer_tx_s", _E01, [("0.01", 10), ("+Inf", 10)], 0.05, 10),
        _h("vllm_omni:transfer_rx_s", _E01, [("0.01", 10), ("+Inf", 10)], 0.04, 10),
        _h("vllm_omni:transfer_in_flight_s", _E01, [("0.005", 10), ("+Inf", 10)], 0.02, 10),
        _h("vllm_omni:transfer_size_bytes", _E01, [("65536", 10), ("+Inf", 10)], 262144, 10),
        _h("vllm_omni:audio_ttfp_s", _S2, [("0.5", 8), ("1.0", 10), ("+Inf", 10)], 4.5, 10),
        _h("vllm_omni:audio_rtf", _S2, [("1.0", 2), ("1.25", 9), ("+Inf", 10)], 11.2, 10),
        _h("vllm_omni:audio_underrun_s", _S2, [("0.1", 8), ("0.25", 10), ("+Inf", 10)], 0.9, 10),
        f'vllm_omni:audio_continuity_ok_total{{{_S2},threshold_ms="100"}} 8',
        _h("vllm_omni:diffusion_exec_per_step_s", _S2, [("0.025", 10), ("+Inf", 10)], 0.18, 10),
        _h("vllm_omni:vae_decode_s", _S2, [("0.1", 10), ("+Inf", 10)], 0.42, 10),
        f'vllm_omni:duplex_reserved_sessions{{{_M},stage="0",replica="0"}} 2',
    ]
)


def _make_wav_bytes(duration_s: float = 0.5, sample_rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(b"\x00\x00" * int(duration_s * sample_rate))
    return buf.getvalue()


def test_vllm_omni_metrics_normalization_stages_edges_and_modalities() -> None:
    calc = RateAndQuantileCalculator()
    snap = parse_prometheus_text(SAMPLE_OMNI_PROM_T1, timestamp_s=100.0)
    values, counters, extras = normalize_vllm_omni_metrics("omni_1", snap, calc)

    assert values["running_reqs"] == 3.0
    assert values["e2e_ms_mean"] == 600.0
    assert values["audio_ttfp_ms_mean"] == 450.0
    assert values["audio_rtf_mean"] == 1.12
    assert values["audio_continuity_ok_rate_pct"] == 80.0
    assert values["diff_step_ms_mean"] == 18.0
    assert values["vae_decode_ms_mean"] == 42.0
    assert values["duplex_reserved_sessions"] == 2.0
    assert values["stage_0_gen_ms"] == 150.0
    assert values["stage_1_gen_ms"] == 300.0
    assert values["stage_2_gen_ms"] == 120.0
    assert values["edge_0_1_ms"] == 11.0
    assert counters["vllm_omni:prompt_tokens_total"] == 1000.0

    stages = extras["stages"]
    assert [s["stage"] for s in stages] == ["0", "1", "2"]
    assert stages[0]["kv_cache_pct"] == 42.0
    assert stages[1]["waiting_reqs"] == 5.0
    assert stages[2]["peak_memory_mb"] == 2048.0

    edges = extras["edges"]
    assert len(edges) == 1
    assert edges[0]["from_stage"] == "0" and edges[0]["to_stage"] == "1"
    assert edges[0]["total_ms"] == 11.0
    assert edges[0]["size_kb"] == 25.6

    mods = set(extras["active_modalities"])
    assert {"audio", "diffusion", "realtime", "transfer", "ar_text"}.issubset(mods)


async def test_registry_distinguishes_vllm_vs_vllm_omni() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "omni.mock" and request.url.path == "/metrics":
            return httpx.Response(200, text=SAMPLE_OMNI_PROM_T1)
        if request.url.host == "omni-cold.mock" and request.url.path == "/metrics":
            return httpx.Response(200, text="# empty cold start\n")
        if request.url.host == "omni-cold.mock" and request.url.path == "/openapi.json":
            return httpx.Response(
                200, json={"paths": {"/v1/omni/sleep": {}, "/v1/audio/speech": {}}}
            )
        if request.url.host == "vllm.mock" and request.url.path == "/metrics":
            return httpx.Response(200, text="vllm:num_requests_running 1\n")
        return httpx.Response(404)

    reg = default_registry()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        assert (await reg.detect("http://omni.mock:8091", client)).engine_type == "vllm_omni"
        assert (await reg.detect("http://omni-cold.mock:8091", client)).engine_type == "vllm_omni"
        assert (await reg.detect("http://vllm.mock:8000", client)).engine_type == "vllm"


def test_vllm_omni_server_stage_profiling_multimodal_and_alerts(tmp_path: Path) -> None:
    prof_dir = tmp_path / "omni_traces"
    prof_dir.mkdir()
    captured_start_payloads: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/health":
            return httpx.Response(200, json={"status": "healthy"})
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "MiniCPM-o-4.5"}]})
        if request.url.path == "/metrics":
            return httpx.Response(200, text=SAMPLE_OMNI_PROM_T1)
        if request.url.path == "/start_profile":
            captured_start_payloads.append(json.loads(request.content.decode()))
            return httpx.Response(200, json={"status": "SUCCESS"})
        if request.url.path == "/stop_profile":
            prefix = captured_start_payloads[-1]["profile_prefix"]
            for st_id, kname in ((0, "Cijk_Alik_Bljk_MT64"), (2, "aotriton_flash_attn_fwd")):
                sub = prof_dir / f"20261219-012630_{prefix}_stage{st_id}"
                sub.mkdir(parents=True, exist_ok=True)
                tf = sub / "trace_rank0.json.gz"
                tf.write_bytes(
                    gzip.compress(
                        json.dumps(
                            {
                                "traceEvents": [
                                    {
                                        "ph": "X",
                                        "cat": "kernel",
                                        "name": kname,
                                        "ts": 1000,
                                        "dur": 2500 + st_id * 500,
                                        "pid": 0,
                                        "tid": 1,
                                    }
                                ]
                            }
                        ).encode()
                    )
                )
            return httpx.Response(200, json={"status": "SUCCESS"})
        if request.url.path == "/v1/audio/speech":
            return httpx.Response(
                200,
                content=_make_wav_bytes(0.5),
                headers={"content-type": "audio/wav"},
            )
        if request.url.path == "/v1/images/generations":
            png_stub = base64.b64encode(b"\x89PNG\r\n\x1a\nstub").decode("ascii")
            return httpx.Response(200, json={"data": [{"b64_json": png_stub}]})
        return httpx.Response(404)

    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(
        settings,
        hardware=HardwareCollector(probes=[HostProbe()]),
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        start_collectors=False,
    )

    with TestClient(app) as tc:
        # Static views served
        assert tc.get("/js/views/omni_overview.js").status_code == 200
        assert tc.get("/js/views/omni_profiler.js").status_code == 200
        assert tc.get("/js/views/guide.js").status_code == 200

        # Auto-detect & register vllm-omni instance
        reg_resp = tc.post(
            "/api/instances",
            json={
                "base_url": "http://omni.mock:8091",
                "name": "MiniCPM-o Mock",
                "engine_type": "auto",
                "profiler_dir": str(prof_dir),
            },
        )
        assert reg_resp.status_code == 200
        inst = reg_resp.json()
        assert inst["engine_type"] == "vllm_omni"
        assert inst["capabilities"]["has_stage_topology"] is True
        assert len(inst["latest_metrics"]["extras"]["stages"]) == 3

        # Alerts fire for AUDIO_RTF_HIGH, AUDIO_UNDERRUN, STAGE_QUEUE_BACKLOG
        alert_codes = {a.code for a in app.state.td.current_alerts()}
        assert {"AUDIO_RTF_HIGH", "AUDIO_UNDERRUN", "STAGE_QUEUE_BACKLOG"}.issubset(alert_codes)

        # Direct Speech & Image multimodal diagnosis
        sp = tc.post(
            f"/api/instances/{inst['id']}/omni/diagnose",
            json={"request_kind": "speech", "model": "MiniCPM-o-4.5", "prompt": "Hello world"},
        )
        assert sp.status_code == 200
        assert sp.json()["modality"] == "audio"
        assert sp.json()["audio_duration_s"] == 0.5
        assert sp.json()["media_base64"] is not None

        im = tc.post(
            f"/api/instances/{inst['id']}/omni/diagnose",
            json={"request_kind": "image", "model": "MiniCPM-o-4.5", "prompt": "Mountain"},
        )
        assert im.status_code == 200
        assert im.json()["modality"] == "image"
        assert im.json()["media_base64"] is not None

        # Multi-stage profiling with explicit stages=[0, 2] and speech trigger
        pr = tc.post(
            "/api/profiles/run",
            json={
                "instance_id": inst["id"],
                "mode": "live_window",
                "request_kind": "speech",
                "model": "MiniCPM-o-4.5",
                "prompt": "Stage profile test",
                "stages": [0, 2],
            },
        )
        assert pr.status_code == 200, pr.text
        prof = pr.json()
        assert captured_start_payloads[-1]["stages"] == [0, 2]
        assert len(prof["trace_files"]) == 2
        assert prof["request_metrics"]["modality"] == "audio"

        # Switching per-stage nested trace files via ?file=parent/name
        stage2_path = [Path(f) for f in prof["trace_files"] if "stage2" in f][0]
        stage2_key = f"{stage2_path.parent.name}/{stage2_path.name}"
        tl2 = tc.get(f"/api/profiles/{prof['profile_id']}/timeline?file={stage2_key}")
        assert tl2.status_code == 200
        assert "aotriton_flash_attn_fwd" in tl2.json()["strings"]

        det2 = tc.get(f"/api/profiles/{prof['profile_id']}?file={stage2_key}")
        assert det2.status_code == 200
        assert det2.json()["analysis"]["top_kernels"][0]["category"] == "Attention"

        # Delete profile works cleanly
        assert tc.delete(f"/api/profiles/{prof['profile_id']}").status_code == 200
        assert tc.get(f"/api/profiles/{prof['profile_id']}").status_code == 404


def test_vllm_omni_adapter_capabilities() -> None:
    adapter = VLLMOmniEngineAdapter()
    caps = adapter.capabilities()
    assert caps.has_stage_topology is True
    assert caps.has_audio_modality is True
    assert caps.has_diffusion_modality is True
    assert caps.supports_stage_profiling is True
    inst = InstanceConfig(
        id="omni_x",
        name="Omni",
        engine_type="vllm_omni",
        base_url="http://127.0.0.1:8091",
        capabilities=caps,
    )
    assert inst.engine_type == "vllm_omni"
