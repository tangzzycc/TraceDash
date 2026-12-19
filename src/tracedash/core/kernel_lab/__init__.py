"""Standalone single-kernel microarchitecture profiling (Kernel Lab)."""

from tracedash.core.kernel_lab.analysis import (
    TOKEN_TYPES,
    WAVE_STATE_TYPES,
    build_flamegraph,
    build_hotspot_histogram,
    build_waitcnt_dependencies,
    classify_isa_mnemonic,
    compute_hidden_latency_for_simd,
    compute_occupancy_limits,
    diff_kernel_overviews,
)
from tracedash.core.kernel_lab.att_parser import (
    discover_att_dispatches,
    is_att_dispatch_dir,
    load_dispatch_overview,
    load_dispatch_wave,
)
from tracedash.core.kernel_lab.runner import (
    PLAYGROUND_PRESETS,
    KernelCaptureRunner,
    detect_rocprof_env,
)

__all__ = [
    "PLAYGROUND_PRESETS",
    "TOKEN_TYPES",
    "WAVE_STATE_TYPES",
    "KernelCaptureRunner",
    "build_flamegraph",
    "build_hotspot_histogram",
    "build_waitcnt_dependencies",
    "classify_isa_mnemonic",
    "compute_hidden_latency_for_simd",
    "compute_occupancy_limits",
    "detect_rocprof_env",
    "diff_kernel_overviews",
    "discover_att_dispatches",
    "is_att_dispatch_dir",
    "load_dispatch_overview",
    "load_dispatch_wave",
]
