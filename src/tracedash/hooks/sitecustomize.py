"""Stdlib-only sitecustomize hook for ROCm rocprofiler-sdk across mp.spawn.

On ROCm 10+ / PyTorch 2.13+, querying ``torch.cuda.device_count()`` in the parent
process causes ``librocprofiler-sdk`` to C-level ``setenv("ROCPROFILER_REGISTER_LIBRARY")``.
When vLLM subsequently uses ``multiprocessing.get_context("spawn")`` to start
``EngineCore`` workers, the child inherits that C env var and silently drops all GPU
``kernel`` / ``cuda_runtime`` profiler events. Clearing the C env var right before
``spawnv_passfds`` restores full GPU kernel tracing without patching vLLM or PyTorch.
"""

from __future__ import annotations

import ctypes
import multiprocessing.util as _mp_util
import os


def _install_rocm_spawn_fix() -> None:
    if os.environ.get("TRACEDASH_ROCM_SPAWN_FIX") != "1":
        return
    if getattr(_mp_util, "_tracedash_rocm_patched", False):
        return

    try:
        libc = ctypes.CDLL(None)
        libc.unsetenv.argtypes = [ctypes.c_char_p]
    except Exception:
        return

    orig_spawnv = _mp_util.spawnv_passfds

    def _clean_spawnv_passfds(path, args, passfds):  # type: ignore[no-untyped-def]
        libc.unsetenv(b"ROCPROFILER_REGISTER_LIBRARY")
        return orig_spawnv(path, args, passfds)

    _mp_util.spawnv_passfds = _clean_spawnv_passfds
    _mp_util._tracedash_rocm_patched = True  # type: ignore[attr-defined]


_install_rocm_spawn_fix()
