"""Standalone rocprofv3 ATT + PMC capture runner (independent of vLLM/vLLM-Omni)."""

from __future__ import annotations

import asyncio
import os
import shlex
import shutil
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from tracedash.core.kernel_lab.att_parser import discover_att_dispatches

DEFAULT_PMC_COUNTERS = [
    "SQ_WAVES",
    "SQ_INSTS_VALU",
    "SQ_INSTS_VMEM_RD",
    "SQ_INSTS_VMEM_WR",
    "SQ_INSTS_LDS",
    "SQ_INSTS_SALU",
    "SQ_INSTS_SMEM",
]

PLAYGROUND_PRESETS: list[dict[str, Any]] = [
    {
        "id": "triton_vector_add",
        "title": "Triton Vector Add (源码 ↔ ISA 联动)",
        "title_en": "Triton Vector Add (Source <-> ISA Correlation)",
        "kernel_regex": "add_kernel",
        "description": (
            "65,536 FP32 向量加法，完整演示 Triton Python 源码行到 "
            "gfx1151 ISA、s_waitcnt 与隐藏延迟联动。"
        ),
        "description_en": (
            "65,536 FP32 vector add demonstrating Python Triton source-to-ISA "
            "correlation, s_waitcnt arrows, and hidden latency."
        ),
        "code": """import torch
import triton
import triton.language as tl

@triton.jit
def add_kernel(x_ptr, y_ptr, out_ptr, n_elements, BLOCK_SIZE: tl.constexpr):
    pid = tl.program_id(axis=0)
    offsets = pid * BLOCK_SIZE + tl.arange(0, BLOCK_SIZE)
    mask = offsets < n_elements
    x = tl.load(x_ptr + offsets, mask=mask)
    y = tl.load(y_ptr + offsets, mask=mask)
    tl.store(out_ptr + offsets, x + y, mask=mask)

n = 65536
x = torch.randn(n, device="cuda", dtype=torch.float32)
y = torch.randn(n, device="cuda", dtype=torch.float32)
out = torch.empty_like(x)
grid = lambda meta: (triton.cdiv(n, meta["BLOCK_SIZE"]),)
# Warmup JIT compilation
add_kernel[grid](x, y, out, n, BLOCK_SIZE=1024)
torch.cuda.synchronize()
# Profiled launch
add_kernel[grid](x, y, out, n, BLOCK_SIZE=1024)
torch.cuda.synchronize()
print("done", out.shape)
""",
    },
    {
        "id": "triton_rmsnorm",
        "title": "Triton RMSNorm BF16 (规约 + 访存停顿)",
        "title_en": "Triton RMSNorm BF16 (Reduction + Memory Stall)",
        "kernel_regex": "rmsnorm_kernel",
        "description": (
            "LLM 核心算子 RMSNorm (256x4096 BF16)，观察 LDS/Warp 规约、"
            "VMEM 访存等待与源码热点。"
        ),
        "description_en": (
            "LLM RMSNorm (256x4096 BF16) showing LDS/warp reductions, "
            "VMEM waitcnt stalls, and Python source hotspots."
        ),
        "code": """import torch
import triton
import triton.language as tl

@triton.jit
def rmsnorm_kernel(x_ptr, w_ptr, y_ptr, stride, N, eps, BLOCK_N: tl.constexpr):
    row = tl.program_id(0)
    cols = tl.arange(0, BLOCK_N)
    mask = cols < N
    x = tl.load(x_ptr + row * stride + cols, mask=mask, other=0.0).to(tl.float32)
    w = tl.load(w_ptr + cols, mask=mask, other=1.0).to(tl.float32)
    var = tl.sum(x * x, axis=0) / N
    rstd = tl.rsqrt(var + eps)
    y = (x * rstd * w).to(tl.bfloat16)
    tl.store(y_ptr + row * stride + cols, y, mask=mask)

M, N = 256, 4096
x = torch.randn(M, N, device="cuda", dtype=torch.bfloat16)
w = torch.ones(N, device="cuda", dtype=torch.bfloat16)
y = torch.empty_like(x)
rmsnorm_kernel[(M,)](x, w, y, x.stride(0), N, 1e-6, BLOCK_N=4096)
torch.cuda.synchronize()
rmsnorm_kernel[(M,)](x, w, y, x.stride(0), N, 1e-6, BLOCK_N=4096)
torch.cuda.synchronize()
print("done", y.shape)
""",
    },
    {
        "id": "bf16_gemm_wmma",
        "title": "BF16 GEMM (rocBLAS · WMMA 矩阵管线)",
        "title_en": "BF16 GEMM (rocBLAS · WMMA Matrix Pipe)",
        "kernel_regex": "Cijk",
        "description": (
            "512×512×512 BF16 矩阵乘，触发 RDNA3.5 v_wmma_f32_16x16x16_bf16、"
            "ds_store_b128 与 buffer_load_b128 流水线。"
        ),
        "description_en": (
            "512x512x512 BF16 GEMM exercising RDNA3.5 v_wmma_f32_16x16x16_bf16, "
            "LDS double-buffering, and buffer_load_b128."
        ),
        "code": """import torch

a = torch.randn(512, 512, device="cuda", dtype=torch.bfloat16)
b = torch.randn(512, 512, device="cuda", dtype=torch.bfloat16)
# Warmup
_ = a @ b
torch.cuda.synchronize()
# Profiled GEMM
c = a @ b
torch.cuda.synchronize()
print("done", c.shape)
""",
    },
]


@dataclass
class RocprofEnv:
    rocprofv3_path: str | None
    python_path: str
    version: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "available": self.rocprofv3_path is not None,
            "rocprofv3_path": self.rocprofv3_path,
            "python_path": self.python_path,
            "version": self.version,
        }


def detect_rocprof_env() -> RocprofEnv:
    """Locate rocprofv3 and a matching GPU-enabled Python interpreter."""
    candidates: list[Path] = []
    env_override = os.environ.get("TRACEDASH_ROCPROFV3")
    if env_override:
        candidates.append(Path(env_override))
    in_path = shutil.which("rocprofv3")
    if in_path:
        candidates.append(Path(in_path))
    candidates.append(Path(sys.executable).parent / "rocprofv3")
    # Common ROCm system & sibling project venv locations
    for rocm_dir in sorted(Path("/opt").glob("rocm*"), reverse=True):
        candidates.append(rocm_dir / "bin" / "rocprofv3")
    home = Path.home()
    for venv_rel in (
        "vllm-omni/.venv/bin/rocprofv3",
        "vllm/.venv/bin/rocprofv3",
        ".venv/bin/rocprofv3",
    ):
        candidates.append(home / venv_rel)

    rocprof_bin: str | None = None
    for c in candidates:
        if c.is_file() and os.access(c, os.X_OK):
            rocprof_bin = str(c.resolve())
            break

    # Pick Python interpreter: prefer the venv next to rocprofv3 (usually has torch/triton)
    py_bin = sys.executable
    if rocprof_bin:
        sib_py = Path(rocprof_bin).parent / "python"
        if sib_py.is_file() and os.access(sib_py, os.X_OK):
            py_bin = str(sib_py)
    env_py = os.environ.get("TRACEDASH_KERNEL_PYTHON")
    if env_py and Path(env_py).is_file():
        py_bin = env_py

    version = None
    if rocprof_bin:
        try:
            res = subprocess.run(
                [rocprof_bin, "--version"],
                capture_output=True,
                text=True,
                timeout=4,
                check=False,
            )
            lines = [
                ln.strip()
                for ln in (res.stdout + "\n" + res.stderr).splitlines()
                if ln.strip()
            ]
            v_num = next(
                (ln.split(":", 1)[1].strip() for ln in lines if ln.startswith("version:")),
                None,
            )
            rocm_v = next(
                (ln.split(":", 1)[1].strip() for ln in lines if ln.startswith("rocm_version:")),
                None,
            )
            if v_num and rocm_v:
                version = f"v{v_num} · ROCm {rocm_v}"
            elif v_num:
                version = f"v{v_num}"
            else:
                version = lines[0] if lines else None
        except (OSError, subprocess.SubprocessError):
            version = None

    return RocprofEnv(rocprofv3_path=rocprof_bin, python_path=py_bin, version=version)


class KernelCaptureRunner:
    """Manages async rocprofv3 ATT/PMC captures independent of serving instances."""

    def __init__(self, captures_dir: Path, store: Any) -> None:
        self.captures_dir = Path(captures_dir)
        self.captures_dir.mkdir(parents=True, exist_ok=True)
        self.store = store
        self._lock = asyncio.Lock()
        self._tasks: dict[str, asyncio.Task[None]] = {}

    def is_busy(self) -> bool:
        return any(not t.done() for t in self._tasks.values())

    async def start_capture(
        self,
        *,
        name: str,
        mode: str,
        command: str = "",
        python_code: str = "",
        kernel_regex: str = "",
        target_cu: int = 1,
        simd_select: int = 0,
        consecutive_kernels: int = 0,
        collect_pmc: bool = True,
        timeout_s: float = 120.0,
    ) -> dict[str, Any]:
        env = detect_rocprof_env()
        if not env.rocprofv3_path:
            raise RuntimeError(
                "rocprofv3 binary not found. Set TRACEDASH_ROCPROFV3 or install ROCm profiler."
            )

        async with self._lock:
            if self.is_busy():
                raise RuntimeError("Another Kernel Lab rocprofv3 capture is currently running.")

            cap_id = f"kl_{uuid.uuid4().hex[:10]}"
            out_dir = self.captures_dir / cap_id
            out_dir.mkdir(parents=True, exist_ok=True)

            if mode == "playground":
                if not python_code.strip():
                    raise ValueError("python_code is required for playground mode")
                script_path = out_dir / "kernel_bench.py"
                script_path.write_text(python_code, encoding="utf-8")
                target_argv = [env.python_path, str(script_path)]
                display_cmd = f"{Path(env.python_path).name} kernel_bench.py"
            elif mode == "command":
                if not command.strip():
                    raise ValueError("command is required for command mode")
                target_argv = shlex.split(command)
                display_cmd = command.strip()
            else:
                raise ValueError(f"Unsupported capture mode: {mode}")

            now_ms = int(time.time() * 1000)
            rec = {
                "capture_id": cap_id,
                "name": name.strip() or f"ATT Capture {cap_id[-4:]}",
                "mode": mode,
                "status": "running",
                "dir_path": str(out_dir),
                "command": display_cmd,
                "kernel_regex": kernel_regex.strip(),
                "created_ms": now_ms,
                "finished_ms": None,
                "dispatches": [],
                "log_tail": "Starting rocprofv3 --att ...\n",
                "error_message": None,
            }
            self.store.save_kernel_capture(rec)

            task = asyncio.create_task(
                self._execute_capture(
                    rec=rec,
                    env=env,
                    out_dir=out_dir,
                    target_argv=target_argv,
                    kernel_regex=kernel_regex.strip(),
                    target_cu=target_cu,
                    simd_select=simd_select,
                    consecutive_kernels=consecutive_kernels,
                    collect_pmc=collect_pmc,
                    timeout_s=timeout_s,
                )
            )
            self._tasks[cap_id] = task
            return rec

    async def _run_subproc(
        self,
        argv: list[str],
        *,
        cwd: Path,
        env_vars: dict[str, str],
        timeout_s: float,
    ) -> tuple[int, str]:
        proc = await asyncio.create_subprocess_exec(
            *argv,
            cwd=str(cwd),
            env=env_vars,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            out_bytes, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout_s)
        except TimeoutError:
            proc.kill()
            await proc.communicate()
            return -1, f"Command timed out after {timeout_s:.0f}s."
        return proc.returncode or 0, out_bytes.decode("utf-8", errors="replace")

    async def _execute_capture(
        self,
        *,
        rec: dict[str, Any],
        env: RocprofEnv,
        out_dir: Path,
        target_argv: list[str],
        kernel_regex: str,
        target_cu: int,
        simd_select: int,
        consecutive_kernels: int,
        collect_pmc: bool,
        timeout_s: float,
    ) -> None:
        logs: list[str] = []
        sub_env = os.environ.copy()
        # Ensure sibling binaries & ROCm libs from rocprofv3's venv are on PATH
        roc_dir = str(Path(env.rocprofv3_path or "").parent)
        sub_env["PATH"] = f"{roc_dir}:{sub_env.get('PATH', '')}"
        # Clear ROCPROFILER_REGISTER_LIBRARY if present in parent environment
        sub_env.pop("ROCPROFILER_REGISTER_LIBRARY", None)

        att_cmd = [
            str(env.rocprofv3_path),
            "--att",
            "--kernel-trace",
            "--att-target-cu",
            str(max(0, target_cu)),
            "--att-simd-select",
            str(max(0, simd_select)),
            "-d",
            str(out_dir),
            "-o",
            "att",
        ]
        if consecutive_kernels > 0:
            att_cmd.extend(["--att-consecutive-kernels", str(consecutive_kernels)])
        if kernel_regex:
            att_cmd.extend(["--kernel-include-regex", kernel_regex])
        att_cmd.append("--")
        att_cmd.extend(target_argv)

        logs.append(f"$ {' '.join(shlex.quote(x) for x in att_cmd)}\n")
        try:
            rc, att_out = await self._run_subproc(
                att_cmd, cwd=out_dir, env_vars=sub_env, timeout_s=timeout_s
            )
            logs.append(att_out[-6000:])
            if rc != 0:
                rec["status"] = "error"
                rec["error_message"] = f"rocprofv3 --att exited with code {rc}"
                rec["finished_ms"] = int(time.time() * 1000)
                rec["log_tail"] = "\n".join(logs)[-8000:]
                self.store.save_kernel_capture(rec)
                return

            # Optional second pass for hardware PMC counters
            if collect_pmc:
                pmc_cmd = [
                    str(env.rocprofv3_path),
                    "--pmc",
                    *DEFAULT_PMC_COUNTERS,
                    "-f",
                    "csv",
                    "-d",
                    str(out_dir),
                    "-o",
                    "pmc",
                ]
                if kernel_regex:
                    pmc_cmd.extend(["--kernel-include-regex", kernel_regex])
                pmc_cmd.append("--")
                pmc_cmd.extend(target_argv)
                logs.append(f"\n$ {' '.join(shlex.quote(x) for x in pmc_cmd)}\n")
                rec["log_tail"] = "\n".join(logs)[-8000:]
                self.store.save_kernel_capture(rec)
                pmc_rc, pmc_out = await self._run_subproc(
                    pmc_cmd, cwd=out_dir, env_vars=sub_env, timeout_s=timeout_s
                )
                logs.append(pmc_out[-3000:])
                if pmc_rc != 0:
                    logs.append(f"[warn] PMC pass exited with code {pmc_rc}; ATT trace retained.\n")

            dispatches = discover_att_dispatches(out_dir)
            rec["dispatches"] = dispatches
            rec["finished_ms"] = int(time.time() * 1000)
            rec["log_tail"] = "\n".join(logs)[-8000:]
            if not dispatches:
                rec["status"] = "error"
                rec["error_message"] = (
                    "No ui_output_* ATT dispatches were generated. "
                    "Check kernel regex or ensure the command launches GPU kernels on target CU."
                )
            else:
                rec["status"] = "done"
            self.store.save_kernel_capture(rec)
        except Exception as exc:  # noqa: BLE001
            rec["status"] = "error"
            rec["error_message"] = str(exc)
            rec["finished_ms"] = int(time.time() * 1000)
            rec["log_tail"] = "\n".join(logs)[-8000:]
            self.store.save_kernel_capture(rec)
