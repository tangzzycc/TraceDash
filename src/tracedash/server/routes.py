"""REST API, OTLP receiver, streaming diagnostic proxy, and WebSocket routes."""

from __future__ import annotations

import asyncio
import hashlib
import time
import uuid
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, Literal

from fastapi import (
    APIRouter,
    File,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from tracedash import __version__
from tracedash.core.models import InstanceConfig, ProfileArtifact, ProfileRunRecord
from tracedash.core.profiler import (
    ProfileBusyError,
    analyze_chrome_trace,
    build_trace_timeline,
    diff_trace_reports,
)
from tracedash.core.profiler.orchestrator import make_artifact
from tracedash.server.otlp import parse_otlp_json_payload
from tracedash.server.proxy import (
    run_image_request,
    run_speech_request,
    run_streaming_chat,
    sse_chat_generator,
)

if TYPE_CHECKING:
    from tracedash.server.app import TraceDashState


class CreateInstanceBody(BaseModel):
    base_url: str
    name: str | None = None
    engine_type: str = "auto"
    profiler_dir: str = ""


class UpdateInstanceBody(BaseModel):
    name: str | None = None
    profiler_dir: str | None = None


class ChatStreamBody(BaseModel):
    model: str
    messages: list[dict[str, Any]]
    max_tokens: int = 128
    temperature: float = 0.0
    seed: int | None = 42
    modalities: list[str] | None = None


class OmniDiagnoseBody(BaseModel):
    request_kind: Literal["speech", "image"] = "speech"
    model: str
    prompt: str
    voice: str = "Vivian"
    response_format: str = "wav"
    image_size: str = "512x512"
    num_inference_steps: int | None = None


class ProfileRunBody(BaseModel):
    instance_id: str
    mode: Literal["isolated", "live_window"] = "isolated"
    request_kind: Literal["chat", "speech", "image"] = "chat"
    model: str
    messages: list[dict[str, Any]] = Field(default_factory=list)
    prompt: str = ""
    max_tokens: int = 128
    temperature: float = 0.0
    seed: int | None = 42
    modalities: list[str] | None = None
    voice: str = "Vivian"
    response_format: str = "wav"
    image_size: str = "512x512"
    num_inference_steps: int | None = None
    delay_iterations: int = 0
    max_iterations: int = 64
    stages: list[int] | None = None
    wait_flush_timeout_s: float = 30.0


class TraceDiffBody(BaseModel):
    baseline_profile_id: str
    candidate_profile_id: str
    top_n: int = Field(default=15, ge=1, le=50)


def _state(request: Request) -> TraceDashState:
    return request.app.state.td


def _check_auth(state: TraceDashState, authorization: str | None) -> None:
    token = state.settings.auth_token
    if not token:
        return
    expected = f"Bearer {token}"
    if authorization != expected:
        raise HTTPException(status_code=401, detail="Invalid or missing Bearer token")


def _ensure_artifacts(rec: ProfileRunRecord) -> list[ProfileArtifact]:
    if rec.artifacts:
        return rec.artifacts
    return [make_artifact(Path(f)) for f in rec.trace_files]


def _resolve_artifact(
    rec: ProfileRunRecord,
    file_ref: str | None = None,
) -> tuple[ProfileArtifact | None, Path | None]:
    """Resolve a profile artifact deterministically by artifact_id, rel_path, or basename."""
    artifacts = _ensure_artifacts(rec)
    if file_ref:
        ref = file_ref.strip().lstrip("/")
        for art in artifacts:
            p = Path(art.abs_path)
            if not p.is_file():
                continue
            if (
                art.artifact_id == ref
                or art.rel_path == ref
                or f"{p.parent.name}/{p.name}" == ref
                or p.name == ref
            ):
                return art, p
        return None, None

    if rec.primary_artifact_id:
        for art in artifacts:
            if art.artifact_id == rec.primary_artifact_id:
                p = Path(art.abs_path)
                if p.is_file():
                    return art, p

    if rec.analysis is not None:
        for art in artifacts:
            p = Path(art.abs_path)
            if p.name == rec.analysis.trace_file and p.is_file():
                return art, p

    for art in artifacts:
        p = Path(art.abs_path)
        if p.is_file():
            return art, p
    return None, None


def _parse_range_ms(range_str: str) -> int:
    mapping = {
        "5m": 5 * 60,
        "15m": 15 * 60,
        "1h": 3600,
        "6h": 6 * 3600,
        "24h": 24 * 3600,
    }
    seconds = mapping.get(range_str, 15 * 60)
    return int(time.time() * 1000) - seconds * 1000


def build_router() -> APIRouter:
    router = APIRouter()

    @router.get("/api/health")
    async def api_health(request: Request) -> dict[str, Any]:
        st = _state(request)
        return {
            "status": "ok",
            "version": __version__,
            "engines": st.registry.list_types(),
            "instances": len(st.store.list_instances()),
        }

    # -- Instances --

    @router.get("/api/instances")
    async def list_instances(request: Request) -> list[dict[str, Any]]:
        st = _state(request)
        out = []
        for inst in st.store.list_instances():
            latest = st.store.latest_metrics(inst.id)
            out.append(
                {
                    **inst.model_dump(),
                    "latest_metrics": latest.model_dump() if latest else None,
                }
            )
        return out

    @router.post("/api/instances")
    async def create_instance(
        request: Request,
        body: CreateInstanceBody,
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        st = _state(request)
        _check_auth(st, authorization)
        url = body.base_url.strip().rstrip("/")
        if not url.startswith(("http://", "https://")):
            raise HTTPException(
                status_code=400, detail="base_url must start with http:// or https://"
            )

        adapter = None
        if body.engine_type == "auto":
            adapter = await st.registry.detect(url, st.client)
            if adapter is None:
                adapter = st.registry.get("vllm")
        else:
            adapter = st.registry.get(body.engine_type)
            if adapter is None:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Unsupported engine_type '{body.engine_type}'. "
                        f"Available: {st.registry.list_types()}"
                    ),
                )

        assert adapter is not None
        inst_id = f"{adapter.engine_type}_{hashlib.sha1(url.encode()).hexdigest()[:8]}"
        inst = InstanceConfig(
            id=inst_id,
            name=body.name or f"{adapter.engine_type} ({url.split('://')[-1]})",
            engine_type=adapter.engine_type,
            base_url=url,
            profiler_dir=body.profiler_dir.strip(),
            capabilities=adapter.capabilities(),
            created_at_ms=int(time.time() * 1000),
        )
        st.store.upsert_instance(inst)
        snap = await adapter.scrape_metrics(inst, st.client)
        st.store.record_metrics(snap)
        return {**inst.model_dump(), "latest_metrics": snap.model_dump()}

    @router.patch("/api/instances/{instance_id}")
    async def update_instance(
        instance_id: str,
        body: UpdateInstanceBody,
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        st = _state(request)
        _check_auth(st, authorization)
        inst = st.store.get_instance(instance_id)
        if inst is None:
            raise HTTPException(status_code=404, detail="Instance not found")
        if body.name is not None:
            inst.name = body.name
        if body.profiler_dir is not None:
            inst.profiler_dir = body.profiler_dir.strip()
        st.store.upsert_instance(inst)
        return inst.model_dump()

    @router.delete("/api/instances/{instance_id}")
    async def delete_instance(
        instance_id: str,
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        st = _state(request)
        _check_auth(st, authorization)
        deleted = st.store.delete_instance(instance_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Instance not found")
        return {"deleted": True, "id": instance_id}

    @router.get("/api/instances/{instance_id}/health")
    async def instance_health(instance_id: str, request: Request) -> dict[str, Any]:
        st = _state(request)
        inst = st.store.get_instance(instance_id)
        if inst is None:
            raise HTTPException(status_code=404, detail="Instance not found")
        adapter = st.registry.get(inst.engine_type)
        if adapter is None:
            raise HTTPException(status_code=400, detail="Unknown engine type")
        status = await adapter.health(inst, st.client)
        return status.model_dump()

    @router.get("/api/instances/{instance_id}/metrics")
    async def instance_metrics(
        instance_id: str,
        request: Request,
        range: str = Query(default="15m"),
        keys: str | None = Query(default=None),
    ) -> dict[str, Any]:
        st = _state(request)
        inst = st.store.get_instance(instance_id)
        if inst is None:
            raise HTTPException(status_code=404, detail="Instance not found")
        from_ms = _parse_range_ms(range)
        key_list = [k.strip() for k in keys.split(",") if k.strip()] if keys else None
        series = st.store.query_metrics(instance_id, from_ms=from_ms, keys=key_list)
        latest = st.store.latest_metrics(instance_id)
        return {
            "instance_id": instance_id,
            "from_ms": from_ms,
            "latest": latest.model_dump() if latest else None,
            "series": series,
        }

    # -- Hardware --

    @router.get("/api/hardware/devices")
    async def hardware_devices(request: Request) -> list[dict[str, Any]]:
        st = _state(request)
        latest = st.store.latest_hardware()
        if not latest:
            latest = await asyncio.to_thread(st.hardware.sample_all)
            if latest:
                st.store.record_hardware(latest)
        return [s.model_dump() for s in latest]

    @router.get("/api/hardware/history")
    async def hardware_history(
        request: Request,
        range: str = Query(default="15m"),
        from_ms: int | None = Query(default=None),
        to_ms: int | None = Query(default=None),
        device_id: str | None = Query(default=None),
    ) -> list[dict[str, Any]]:
        st = _state(request)
        start = from_ms if from_ms is not None else _parse_range_ms(range)
        rows = st.store.query_hardware(from_ms=start, to_ms=to_ms, device_id=device_id)
        return [r.model_dump() for r in rows]

    # -- Streaming Diagnostic Chat Proxy --

    @router.post("/api/instances/{instance_id}/chat/stream")
    async def chat_stream(
        instance_id: str,
        body: ChatStreamBody,
        request: Request,
    ) -> StreamingResponse:
        st = _state(request)
        inst = st.store.get_instance(instance_id)
        if inst is None:
            raise HTTPException(status_code=404, detail="Instance not found")
        req_id = f"req_{uuid.uuid4().hex[:10]}"
        extra_body = {"modalities": body.modalities} if body.modalities else None
        gen = sse_chat_generator(
            base_url=inst.base_url,
            client=st.client,
            request_id=req_id,
            model=body.model,
            messages=body.messages,
            max_tokens=body.max_tokens,
            temperature=body.temperature,
            seed=body.seed,
            extra_body=extra_body,
        )
        return StreamingResponse(gen, media_type="text/event-stream")

    @router.post("/api/instances/{instance_id}/omni/diagnose")
    async def omni_diagnose(
        instance_id: str,
        body: OmniDiagnoseBody,
        request: Request,
    ) -> dict[str, Any]:
        st = _state(request)
        inst = st.store.get_instance(instance_id)
        if inst is None:
            raise HTTPException(status_code=404, detail="Instance not found")
        req_id = f"req_{uuid.uuid4().hex[:10]}"
        try:
            if body.request_kind == "speech":
                res = await run_speech_request(
                    base_url=inst.base_url,
                    client=st.client,
                    request_id=req_id,
                    model=body.model,
                    text=body.prompt,
                    voice=body.voice,
                    response_format=body.response_format,
                )
            else:
                res = await run_image_request(
                    base_url=inst.base_url,
                    client=st.client,
                    request_id=req_id,
                    model=body.model,
                    prompt=body.prompt,
                    size=body.image_size,
                    num_inference_steps=body.num_inference_steps,
                )
            return res.model_dump()
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    # -- On-demand Profiling & Offline Trace Lab --

    @router.post("/api/profiles/run")
    async def run_profile(
        body: ProfileRunBody,
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        st = _state(request)
        _check_auth(st, authorization)
        inst = st.store.get_instance(body.instance_id)
        if inst is None:
            raise HTTPException(status_code=404, detail="Instance not found")
        adapter = st.registry.get(inst.engine_type)
        if adapter is None:
            raise HTTPException(status_code=400, detail="Unsupported engine type")

        prompt_preview = body.prompt[:200]
        if not prompt_preview:
            for msg in reversed(body.messages):
                if msg.get("role") == "user":
                    prompt_preview = str(msg.get("content", ""))[:200]
                    break

        async def _exec(req_id: str):
            if body.request_kind == "speech":
                return await run_speech_request(
                    base_url=inst.base_url,
                    client=st.client,
                    request_id=req_id,
                    model=body.model,
                    text=prompt_preview or "Hello from TraceDash.",
                    voice=body.voice,
                    response_format=body.response_format,
                )
            if body.request_kind == "image":
                return await run_image_request(
                    base_url=inst.base_url,
                    client=st.client,
                    request_id=req_id,
                    model=body.model,
                    prompt=prompt_preview or "A cinematic mountain sunrise.",
                    size=body.image_size,
                    num_inference_steps=body.num_inference_steps,
                )
            msgs = body.messages or [{"role": "user", "content": prompt_preview or "Hello"}]
            extra_body = {"modalities": body.modalities} if body.modalities else None
            return await run_streaming_chat(
                base_url=inst.base_url,
                client=st.client,
                request_id=req_id,
                model=body.model,
                messages=msgs,
                max_tokens=body.max_tokens,
                temperature=body.temperature,
                seed=body.seed,
                extra_body=extra_body,
            )

        try:
            rec = await st.orchestrator.run_profile(
                instance=inst,
                adapter=adapter,
                client=st.client,
                execute_request=_exec,
                mode=body.mode,
                prompt_preview=prompt_preview,
                delay_iterations=body.delay_iterations,
                max_iterations=body.max_iterations,
                stages=body.stages,
                wait_flush_timeout_s=body.wait_flush_timeout_s,
            )
            return rec.model_dump()
        except ProfileBusyError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @router.get("/api/profiles")
    async def list_profiles(
        request: Request,
        limit: int = Query(default=40, ge=1, le=200),
        instance_id: str | None = Query(default=None),
    ) -> list[dict[str, Any]]:
        st = _state(request)
        runs = st.store.list_profile_runs(limit=limit, instance_id=instance_id)
        out = []
        for r in runs:
            d = r.model_dump()
            if not d.get("artifacts") and r.trace_files:
                d["artifacts"] = [a.model_dump() for a in _ensure_artifacts(r)]
            out.append(d)
        return out

    @router.get("/api/profiles/{profile_id}")
    async def get_profile(
        profile_id: str,
        request: Request,
        file: str | None = Query(default=None),
        artifact_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        st = _state(request)
        rec = st.store.get_profile_run(profile_id)
        if rec is None:
            raise HTTPException(status_code=404, detail="Profile run not found")
        payload = rec.model_dump()
        artifacts = _ensure_artifacts(rec)
        payload["artifacts"] = [a.model_dump() for a in artifacts]
        selected_ref = artifact_id or file
        resolved_art, resolved_path = _resolve_artifact(rec, selected_ref)
        if selected_ref and resolved_path is None:
            raise HTTPException(status_code=404, detail="Requested trace artifact not found")
        if resolved_art is not None:
            payload["selected_artifact_id"] = resolved_art.artifact_id
        if selected_ref and resolved_path is not None:
            rep = await asyncio.to_thread(analyze_chrome_trace, resolved_path)
            payload["analysis"] = rep.model_dump()

        hw_window: list[dict[str, Any]] = []
        if rec.mode != "imported":
            win_start = rec.capture_started_ms or rec.started_ms
            win_end = rec.capture_finished_ms or rec.finished_ms
            if win_start and win_end:
                hw_rows = st.store.query_hardware(from_ms=win_start - 500, to_ms=win_end + 500)
                hw_window = [r.model_dump() for r in hw_rows]
        spans = (
            [s.model_dump() for s in st.store.get_trace_spans(rec.request_id)]
            if rec.request_id
            else []
        )
        return {
            **payload,
            "hardware_window": hw_window,
            "otlp_spans": spans,
        }

    @router.delete("/api/profiles/{profile_id}")
    async def delete_profile(
        profile_id: str,
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        st = _state(request)
        _check_auth(st, authorization)
        deleted = st.store.delete_profile_run(profile_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Profile run not found")
        return {"deleted": True, "profile_id": profile_id}

    @router.get("/api/profiles/{profile_id}/raw/{file_ref:path}")
    async def get_profile_raw_file(
        profile_id: str,
        file_ref: str,
        request: Request,
    ) -> FileResponse:
        st = _state(request)
        rec = st.store.get_profile_run(profile_id)
        if rec is None:
            raise HTTPException(status_code=404, detail="Profile run not found")
        if ".." in Path(file_ref).parts:
            raise HTTPException(status_code=404, detail="Invalid trace artifact reference")
        _, target = _resolve_artifact(rec, file_ref)
        if target is None:
            raise HTTPException(status_code=404, detail="Trace file not found for this profile")
        return FileResponse(target, filename=target.name, media_type="application/octet-stream")

    @router.get("/api/profiles/{profile_id}/timeline")
    async def get_profile_timeline(
        profile_id: str,
        request: Request,
        file: str | None = Query(default=None),
        artifact_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        st = _state(request)
        rec = st.store.get_profile_run(profile_id)
        if rec is None:
            raise HTTPException(status_code=404, detail="Profile run not found")
        selected_ref = artifact_id or file
        resolved_art, target = _resolve_artifact(rec, selected_ref)
        if target is None:
            raise HTTPException(status_code=404, detail="Trace file no longer exists on disk")
        timeline = await asyncio.to_thread(build_trace_timeline, target)
        timeline["artifact_id"] = resolved_art.artifact_id if resolved_art else None
        timeline["artifact_label"] = resolved_art.label if resolved_art else target.name

        hw_window: list[dict[str, Any]] = []
        capture_window: list[int] | None = None
        if rec.mode != "imported":
            win_start = rec.capture_started_ms or rec.started_ms
            win_end = rec.capture_finished_ms or rec.finished_ms
            if win_start and win_end and win_end > win_start:
                capture_window = [win_start, win_end]
                hw_rows = st.store.query_hardware(from_ms=win_start, to_ms=win_end)
                hw_window = [
                    {
                        "ts_ms": r.timestamp_ms,
                        "util": r.util_compute_pct,
                        "power_w": r.power_w,
                        "vram_gib": round((r.mem_used_bytes or 0) / 1024**3, 2),
                        "gtt_gib": round((r.gtt_used_bytes or 0) / 1024**3, 2),
                    }
                    for r in hw_rows
                    if r.kind == "gpu"
                ]
        timeline["hardware_track"] = hw_window
        timeline["capture_window_ms"] = capture_window
        timeline["hardware_aligned"] = bool(hw_window and capture_window)
        return timeline

    @router.post("/api/profiles/import")
    async def import_trace(
        request: Request,
        file: Annotated[UploadFile, File()],
        label: str = Query(default=""),
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        st = _state(request)
        _check_auth(st, authorization)
        orig_name = Path(file.filename or "trace.json").name
        if not (orig_name.endswith(".json") or orig_name.endswith(".json.gz")):
            raise HTTPException(
                status_code=400, detail="Only .json or .json.gz Chrome traces are supported"
            )

        profile_id = f"imp_{uuid.uuid4().hex[:10]}"
        dest = st.settings.imported_traces_dir / f"{profile_id}_{orig_name}"
        content = await file.read()
        dest.write_bytes(content)

        now_ms = int(time.time() * 1000)
        try:
            report = await asyncio.to_thread(analyze_chrome_trace, dest)
        except Exception as exc:
            dest.unlink(missing_ok=True)
            raise HTTPException(
                status_code=400, detail=f"Failed to parse Chrome trace: {exc}"
            ) from exc

        art = make_artifact(dest, st.settings.imported_traces_dir)
        rec = ProfileRunRecord(
            profile_id=profile_id,
            instance_id="offline",
            mode="imported",
            status="completed",
            started_ms=now_ms,
            finished_ms=int(time.time() * 1000),
            prompt_preview=label or orig_name,
            trace_files=[str(dest)],
            artifacts=[art],
            primary_artifact_id=art.artifact_id,
            analysis=report,
        )
        st.store.save_profile_run(rec)
        return rec.model_dump()

    @router.post("/api/profiles/diff")
    async def diff_profiles(body: TraceDiffBody, request: Request) -> dict[str, Any]:
        st = _state(request)
        if body.baseline_profile_id == body.candidate_profile_id:
            raise HTTPException(
                status_code=400,
                detail="Baseline and candidate must be two different profile runs.",
            )
        base = st.store.get_profile_run(body.baseline_profile_id)
        cand = st.store.get_profile_run(body.candidate_profile_id)
        if base is None or base.analysis is None:
            raise HTTPException(status_code=404, detail="Baseline profile analysis not found")
        if cand is None or cand.analysis is None:
            raise HTTPException(status_code=404, detail="Candidate profile analysis not found")
        base_e2e = (
            base.request_metrics.e2e_ms
            if base.request_metrics and base.request_metrics.e2e_ms > 0
            else None
        )
        cand_e2e = (
            cand.request_metrics.e2e_ms
            if cand.request_metrics and cand.request_metrics.e2e_ms > 0
            else None
        )
        return diff_trace_reports(
            base.analysis,
            cand.analysis,
            top_n=body.top_n,
            baseline_e2e_ms=base_e2e,
            candidate_e2e_ms=cand_e2e,
        )

    # -- OTLP Trace Receiver & Query --

    @router.post("/v1/traces")
    async def receive_otlp_traces(request: Request) -> dict[str, Any]:
        st = _state(request)
        try:
            payload = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Expected OTLP JSON payload") from exc
        spans = parse_otlp_json_payload(payload)
        if spans:
            st.store.save_otlp_spans(spans)
        return {"accepted_spans": len(spans)}

    @router.get("/api/traces/recent")
    async def recent_traces(
        request: Request,
        limit: int = Query(default=40, ge=1, le=200),
    ) -> list[dict[str, Any]]:
        st = _state(request)
        return st.store.list_recent_traces(limit=limit)

    @router.get("/api/traces/{trace_or_request_id}")
    async def get_trace(trace_or_request_id: str, request: Request) -> dict[str, Any]:
        st = _state(request)
        spans = st.store.get_trace_spans(trace_or_request_id)
        if not spans:
            raise HTTPException(status_code=404, detail="Trace not found")
        start_ms = min(s.start_ns for s in spans) // 1_000_000
        end_ms = max(s.end_ns for s in spans) // 1_000_000
        hw = st.store.query_hardware(from_ms=start_ms - 1000, to_ms=end_ms + 1000)
        return {
            "spans": [s.model_dump() for s in spans],
            "hardware_window": [h.model_dump() for h in hw],
        }

    # -- WebSocket Live Stream --

    @router.websocket("/ws/stream")
    async def ws_stream(websocket: WebSocket) -> None:
        await websocket.accept()
        st: TraceDashState = websocket.app.state.td
        try:
            while True:
                inst_payload = {}
                for inst in st.store.list_instances():
                    latest = st.store.latest_metrics(inst.id)
                    if latest is not None:
                        inst_payload[inst.id] = latest.model_dump()
                frame = {
                    "type": "tick",
                    "ts_ms": int(time.time() * 1000),
                    "hardware": [h.model_dump() for h in st.store.latest_hardware()],
                    "instances": inst_payload,
                    "alerts": [a.model_dump() for a in st.current_alerts()],
                }
                await websocket.send_json(frame)
                await asyncio.sleep(1.0)
        except WebSocketDisconnect:
            return
        except Exception:
            return

    return router
