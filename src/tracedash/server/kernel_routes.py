"""REST API routes for standalone single-kernel microarchitecture profiling (Kernel Lab)."""

from __future__ import annotations

import asyncio
import shutil
import time
import uuid
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, Literal

from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from tracedash.core.kernel_lab import (
    PLAYGROUND_PRESETS,
    detect_rocprof_env,
    diff_kernel_overviews,
    discover_att_dispatches,
    load_dispatch_overview,
    load_dispatch_wave,
)

if TYPE_CHECKING:
    from tracedash.server.app import TraceDashState


class StartKernelCaptureBody(BaseModel):
    name: str = ""
    mode: Literal["playground", "command"] = "playground"
    command: str = ""
    python_code: str = ""
    kernel_regex: str = ""
    target_cu: int = Field(default=1, ge=0, le=255)
    simd_select: int = Field(default=0, ge=0, le=15)
    consecutive_kernels: int = Field(default=0, ge=0, le=64)
    collect_pmc: bool = True
    timeout_s: float = Field(default=120.0, ge=5.0, le=600.0)


class ImportAttDirBody(BaseModel):
    path: str
    name: str = ""


class KernelDiffBody(BaseModel):
    baseline_capture_id: str
    baseline_dispatch_key: str
    candidate_capture_id: str
    candidate_dispatch_key: str


def _state(request: Request) -> TraceDashState:
    return request.app.state.td


def _check_auth(state: TraceDashState, authorization: str | None) -> None:
    token = state.settings.auth_token
    if not token:
        return
    if authorization != f"Bearer {token}":
        raise HTTPException(status_code=401, detail="Invalid or missing Bearer token")


def _resolve_dispatch_dir(cap: dict[str, Any], dispatch_key: str) -> Path:
    for d in cap.get("dispatches") or []:
        if d.get("key") == dispatch_key:
            p = Path(d["dir_path"])
            if p.is_dir() and (p / "filenames.json").is_file():
                return p
    # Fallback: rediscover inside capture dir_path
    root = Path(cap["dir_path"])
    for d in discover_att_dispatches(root):
        if d["key"] == dispatch_key:
            return Path(d["dir_path"])
    raise HTTPException(status_code=404, detail=f"Dispatch not found: {dispatch_key}")


def build_kernel_router() -> APIRouter:
    router = APIRouter(prefix="/api/kernel-lab", tags=["kernel-lab"])

    @router.get("/env")
    async def kernel_lab_env(request: Request) -> dict[str, Any]:
        state = _state(request)
        env = await asyncio.to_thread(detect_rocprof_env)
        gpus = [d for d in state.store.latest_hardware() if d.kind == "gpu"]
        gpu_summary = None
        if gpus:
            g = gpus[0]
            gpu_summary = {
                "name": g.name,
                "vendor": g.vendor,
                "gfx_arch": g.extra.get("gfx_arch"),
                "cu_count": g.extra.get("cu_count"),
                "simd_count": g.extra.get("simd_count"),
            }
        return {
            "rocprof": env.to_dict(),
            "busy": state.kernel_runner.is_busy(),
            "default_workspace": state.settings.default_workspace,
            "gpu": gpu_summary,
            "presets": PLAYGROUND_PRESETS,
        }

    @router.get("/captures")
    async def list_captures(
        request: Request,
        limit: int = Query(default=40, ge=1, le=200),
    ) -> list[dict[str, Any]]:
        state = _state(request)
        caps = state.store.list_kernel_captures(limit=limit)
        # Keep list payload compact (strip verbose log_tail from list view)
        return [{k: v for k, v in c.items() if k != "log_tail"} for c in caps]

    @router.post("/capture")
    async def start_capture(
        body: StartKernelCaptureBody,
        request: Request,
        authorization: Annotated[str | None, Header()] = None,
    ) -> dict[str, Any]:
        state = _state(request)
        _check_auth(state, authorization)
        try:
            rec = await state.kernel_runner.start_capture(
                name=body.name,
                mode=body.mode,
                command=body.command,
                python_code=body.python_code,
                kernel_regex=body.kernel_regex,
                target_cu=body.target_cu,
                simd_select=body.simd_select,
                consecutive_kernels=body.consecutive_kernels,
                collect_pmc=body.collect_pmc,
                timeout_s=body.timeout_s,
            )
            return rec
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            code = 409 if "currently running" in str(exc) else 422
            raise HTTPException(status_code=code, detail=str(exc)) from exc

    @router.get("/scan-dirs")
    async def suggested_att_dirs(request: Request) -> list[dict[str, Any]]:
        state = _state(request)
        candidates: list[tuple[str, Path]] = []
        seen: set[str] = set()

        def _add(label: str, path: Path) -> None:
            try:
                resolved = str(path.expanduser().resolve())
            except OSError:
                return
            if resolved in seen or not path.is_dir():
                return
            seen.add(resolved)
            candidates.append((label, path))

        _add("Kernel Captures", state.settings.kernel_captures_dir)
        # Previously imported external ATT directories
        for cap in state.store.list_kernel_captures(limit=20):
            if cap.get("mode") == "imported":
                p = Path(cap["dir_path"])
                _add(cap.get("name") or p.name, p)
        # Common /tmp directories that contain ui_output_* or filenames.json
        tmp_root = Path("/tmp")
        if tmp_root.is_dir():
            for child in sorted(tmp_root.iterdir()):
                if not child.is_dir():
                    continue
                if (child / "filenames.json").is_file() or any(
                    child.glob("ui_output_*/filenames.json")
                ):
                    _add(child.name, child)

        return [{"label": lbl, "path": str(p.resolve())} for lbl, p in candidates[:12]]

    @router.get("/scan-dir")
    async def scan_att_directory(
        request: Request,
        path: str = Query(..., min_length=1),
    ) -> dict[str, Any]:
        state = _state(request)
        target = Path(path).expanduser()
        if not target.exists() or not target.is_dir():
            raise HTTPException(status_code=400, detail=f"Directory does not exist: {path}")
        resolved = target.resolve()
        dispatches = await asyncio.to_thread(discover_att_dispatches, resolved)

        # Map already-registered directories to existing capture_ids
        existing: dict[str, str] = {}
        for cap in state.store.list_kernel_captures(limit=200):
            existing[str(Path(cap["dir_path"]).resolve())] = cap["capture_id"]
            for d in cap.get("dispatches") or []:
                existing[str(Path(d["dir_path"]).resolve())] = cap["capture_id"]

        for d in dispatches:
            d["existing_capture_id"] = existing.get(str(Path(d["dir_path"]).resolve()))

        return {
            "directory": str(resolved),
            "total": len(dispatches),
            "dispatches": dispatches,
        }

    @router.post("/import-dir")
    async def import_att_directory(
        body: ImportAttDirBody,
        request: Request,
        authorization: Annotated[str | None, Header()] = None,
    ) -> dict[str, Any]:
        state = _state(request)
        _check_auth(state, authorization)
        target = Path(body.path).expanduser()
        if not target.exists() or not target.is_dir():
            raise HTTPException(status_code=400, detail=f"Directory does not exist: {body.path}")
        resolved = target.resolve()

        dispatches = await asyncio.to_thread(discover_att_dispatches, resolved)
        if not dispatches:
            raise HTTPException(
                status_code=400,
                detail=(
                    "No rocprofv3 ATT ui_output_* directories (filenames.json) "
                    f"found under {resolved}"
                ),
            )

        # Reuse existing imported capture pointing to the same directory
        for cap in state.store.list_kernel_captures(limit=200):
            if str(Path(cap["dir_path"]).resolve()) == str(resolved):
                cap["dispatches"] = dispatches
                cap["status"] = "done"
                state.store.save_kernel_capture(cap)
                return cap

        now_ms = int(time.time() * 1000)
        cap_id = f"kl_{uuid.uuid4().hex[:10]}"
        label = body.name.strip() or (
            dispatches[0]["short_name"] if len(dispatches) == 1 else resolved.name
        )
        rec = {
            "capture_id": cap_id,
            "name": label,
            "mode": "imported",
            "status": "done",
            "dir_path": str(resolved),
            "command": f"import {resolved}",
            "kernel_regex": "",
            "created_ms": now_ms,
            "finished_ms": now_ms,
            "dispatches": dispatches,
            "log_tail": (
                f"Imported {len(dispatches)} ATT dispatch(es) from {resolved} (zero-copy).\n"
            ),
            "error_message": None,
        }
        state.store.save_kernel_capture(rec)
        return rec

    @router.get("/captures/{capture_id}")
    async def get_capture(capture_id: str, request: Request) -> dict[str, Any]:
        state = _state(request)
        rec = state.store.get_kernel_capture(capture_id)
        if rec is None:
            raise HTTPException(status_code=404, detail="Kernel capture not found")
        return rec

    @router.delete("/captures/{capture_id}")
    async def delete_capture(
        capture_id: str,
        request: Request,
        authorization: Annotated[str | None, Header()] = None,
    ) -> dict[str, Any]:
        state = _state(request)
        _check_auth(state, authorization)
        rec = state.store.get_kernel_capture(capture_id)
        if rec is None:
            raise HTTPException(status_code=404, detail="Kernel capture not found")
        # Safe deletion boundary: ONLY delete files owned under kernel_captures_dir
        owned_root = state.settings.kernel_captures_dir.resolve()
        cap_path = Path(rec["dir_path"]).resolve()
        if cap_path != owned_root and cap_path.is_relative_to(owned_root) and cap_path.is_dir():
            shutil.rmtree(cap_path, ignore_errors=True)
        state.store.delete_kernel_capture(capture_id)
        return {"deleted": True, "capture_id": capture_id}

    @router.get("/captures/{capture_id}/dispatches/{dispatch_key}/overview")
    async def get_dispatch_overview(
        capture_id: str,
        dispatch_key: str,
        request: Request,
    ) -> dict[str, Any]:
        state = _state(request)
        cap = state.store.get_kernel_capture(capture_id)
        if cap is None:
            raise HTTPException(status_code=404, detail="Kernel capture not found")
        d_dir = _resolve_dispatch_dir(cap, dispatch_key)
        try:
            return await asyncio.to_thread(load_dispatch_overview, d_dir)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @router.get("/captures/{capture_id}/dispatches/{dispatch_key}/wave")
    async def get_dispatch_wave(
        capture_id: str,
        dispatch_key: str,
        request: Request,
        se: int = Query(default=0, ge=0),
        simd: int = Query(default=0, ge=0),
        slot: int = Query(default=0, ge=0),
        wid: int = Query(default=0, ge=0),
        time_mix: bool = Query(default=False),
    ) -> dict[str, Any]:
        state = _state(request)
        cap = state.store.get_kernel_capture(capture_id)
        if cap is None:
            raise HTTPException(status_code=404, detail="Kernel capture not found")
        d_dir = _resolve_dispatch_dir(cap, dispatch_key)
        try:
            return await asyncio.to_thread(
                load_dispatch_wave,
                d_dir,
                se=se,
                simd=simd,
                slot=slot,
                wid=wid,
                with_time_mix=time_mix,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @router.post("/diff")
    async def diff_kernels(body: KernelDiffBody, request: Request) -> dict[str, Any]:
        state = _state(request)
        if (
            body.baseline_capture_id == body.candidate_capture_id
            and body.baseline_dispatch_key == body.candidate_dispatch_key
        ):
            raise HTTPException(
                status_code=400,
                detail="Baseline (A) and Candidate (B) must be two distinct kernel dispatches.",
            )
        base_cap = state.store.get_kernel_capture(body.baseline_capture_id)
        cand_cap = state.store.get_kernel_capture(body.candidate_capture_id)
        if base_cap is None or cand_cap is None:
            raise HTTPException(status_code=404, detail="Kernel capture not found")
        b_dir = _resolve_dispatch_dir(base_cap, body.baseline_dispatch_key)
        c_dir = _resolve_dispatch_dir(cand_cap, body.candidate_dispatch_key)
        base_ov = await asyncio.to_thread(load_dispatch_overview, b_dir)
        cand_ov = await asyncio.to_thread(load_dispatch_overview, c_dir)
        return diff_kernel_overviews(
            base_ov,
            cand_ov,
            base_label=f"{base_cap['name']} ({base_ov['short_name']})",
            cand_label=f"{cand_cap['name']} ({cand_ov['short_name']})",
        )

    return router
