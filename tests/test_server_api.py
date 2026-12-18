"""FastAPI integration tests covering REST, WebSocket, OTLP, SSE proxy, and trace import/diff."""

from __future__ import annotations

import gzip
import json
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from tracedash.config import Settings
from tracedash.core.hardware.base import HardwareCollector
from tracedash.core.hardware.host import HostProbe
from tracedash.server.app import create_app

MOCK_METRICS = """
vllm:num_requests_running{engine="0",model_name="Qwen3.5-4B"} 0.0
vllm:num_requests_waiting{engine="0",model_name="Qwen3.5-4B"} 0.0
vllm:kv_cache_usage_perc{engine="0",model_name="Qwen3.5-4B"} 0.12
vllm:generation_tokens_total{engine="0",model_name="Qwen3.5-4B"} 120.0
vllm:prompt_tokens_total{engine="0",model_name="Qwen3.5-4B"} 240.0
"""


def _build_mock_transport(profiler_dir: Path) -> httpx.MockTransport:
    last_prefix: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/metrics":
            return httpx.Response(200, text=MOCK_METRICS)
        if request.url.path == "/health":
            return httpx.Response(200)
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "Qwen3.5-4B"}]})
        if request.url.path == "/start_profile":
            body = json.loads(request.content.decode())
            last_prefix.append(body.get("profile_prefix", "td"))
            return httpx.Response(200)
        if request.url.path == "/stop_profile":
            prefix = last_prefix[-1] if last_prefix else "td"
            trace_path = profiler_dir / f"{prefix}_rank-0.pt.trace.json.gz"
            trace_path.write_bytes(
                gzip.compress(
                    json.dumps(
                        {
                            "traceEvents": [
                                {
                                    "name": "Cijk_GEMM_fp16",
                                    "cat": "kernel",
                                    "ts": 100.0,
                                    "dur": 1200.0,
                                }
                            ]
                        }
                    ).encode()
                )
            )
            return httpx.Response(200)
        if request.url.path == "/v1/chat/completions":
            sse = (
                'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n'
                'data: {"choices":[{"delta":{"content":" world"}}],'
                '"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n'
                "data: [DONE]\n\n"
            )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
        return httpx.Response(404)

    return httpx.MockTransport(handler)


def test_server_full_lifecycle(tmp_path: Path) -> None:
    prof_dir = tmp_path / "traces"
    prof_dir.mkdir()
    settings = Settings(data_dir=tmp_path / "data")
    client_mock = httpx.AsyncClient(transport=_build_mock_transport(prof_dir))
    app = create_app(
        settings,
        hardware=HardwareCollector(probes=[HostProbe()]),
        http_client=client_mock,
        start_collectors=False,
    )

    with TestClient(app) as tc:
        assert tc.get("/api/health").json()["status"] == "ok"
        assert tc.get("/").status_code == 200
        assert tc.get("/js/app.js").status_code == 200
        assert tc.get("/js/i18n.js").status_code == 200
        assert tc.get("/fonts/maple-mono-latin-400.woff2").status_code == 200
        assert tc.get("/vendor/echarts.min.js").status_code == 200

        # Register vLLM instance with auto-detection.
        r = tc.post(
            "/api/instances",
            json={
                "base_url": "http://vllm.mock:8000",
                "name": "Mock vLLM",
                "engine_type": "auto",
                "profiler_dir": str(prof_dir),
            },
        )
        assert r.status_code == 200
        inst = r.json()
        inst_id = inst["id"]
        assert inst["engine_type"] == "vllm"
        assert inst["latest_metrics"]["values"]["kv_cache_usage_pct"] == 12.0

        # Hardware endpoint returns host telemetry.
        hw = tc.get("/api/hardware/devices").json()
        assert any(d["device_id"] == "host:0" for d in hw)

        # Streaming SSE proxy returns token + summary events.
        with tc.stream(
            "POST",
            f"/api/instances/{inst_id}/chat/stream",
            json={
                "model": "Qwen3.5-4B",
                "messages": [{"role": "user", "content": "Say hi"}],
                "max_tokens": 16,
            },
        ) as resp:
            assert resp.status_code == 200
            body_text = "".join(resp.iter_text())
            assert "event: token" in body_text
            assert "event: summary" in body_text
            assert "Hello world" in body_text

        # On-demand request profile runs end-to-end and returns analyzed trace.
        pr = tc.post(
            "/api/profiles/run",
            json={
                "instance_id": inst_id,
                "mode": "isolated",
                "model": "Qwen3.5-4B",
                "messages": [{"role": "user", "content": "Profile me"}],
                "max_tokens": 16,
                "wait_flush_timeout_s": 5.0,
            },
        )
        assert pr.status_code == 200
        prof = pr.json()
        assert prof["status"] == "completed"
        assert prof["analysis"]["gpu_busy_union_ms"] == 1.2
        raw_name = Path(prof["trace_files"][0]).name
        assert tc.get(f"/api/profiles/{prof['profile_id']}/raw/{raw_name}").status_code == 200
        assert tc.get(f"/api/profiles/{prof['profile_id']}/raw/../etc/passwd").status_code == 404
        tl_resp = tc.get(f"/api/profiles/{prof['profile_id']}/timeline")
        assert tl_resp.status_code == 200
        assert tl_resp.json()["has_gpu_events"] is True
        assert len(tl_resp.json()["tracks"]) >= 1

        # Offline trace import + A/B diff.
        trace_bytes = gzip.compress(
            json.dumps(
                {
                    "traceEvents": [
                        {"name": "Cijk_GEMM_fp16", "cat": "kernel", "ts": 0.0, "dur": 600.0}
                    ]
                }
            ).encode()
        )
        imp = tc.post(
            "/api/profiles/import?label=opt",
            files={"file": ("opt.pt.trace.json.gz", trace_bytes, "application/gzip")},
        )
        assert imp.status_code == 200
        imp_id = imp.json()["profile_id"]

        diff = tc.post(
            "/api/profiles/diff",
            json={"baseline_profile_id": prof["profile_id"], "candidate_profile_id": imp_id},
        )
        assert diff.status_code == 200
        assert diff.json()["gpu_busy_speedup"] == 2.0

        # OTLP /v1/traces ingestion and lookup.
        otlp_resp = tc.post(
            "/v1/traces",
            json={
                "resourceSpans": [
                    {
                        "resource": {
                            "attributes": [
                                {"key": "service.name", "value": {"stringValue": "vllm"}}
                            ]
                        },
                        "scopeSpans": [
                            {
                                "spans": [
                                    {
                                        "traceId": "abc123",
                                        "spanId": "sp1",
                                        "name": "llm_request",
                                        "startTimeUnixNano": 1_000_000_000,
                                        "endTimeUnixNano": 1_080_000_000,
                                        "attributes": [
                                            {
                                                "key": "gen_ai.request.id",
                                                "value": {"stringValue": "req_xyz"},
                                            }
                                        ],
                                    }
                                ]
                            }
                        ],
                    }
                ]
            },
        )
        assert otlp_resp.status_code == 200
        assert otlp_resp.json()["accepted_spans"] == 1
        assert len(tc.get("/api/traces/req_xyz").json()["spans"]) == 1

        # WebSocket /ws/stream pushes live ticks.
        with tc.websocket_connect("/ws/stream") as ws:
            msg = ws.receive_json()
            assert msg["type"] == "tick"
            assert inst_id in msg["instances"]
