"""On-demand profiling orchestration and Chrome trace analysis."""

from tracedash.core.profiler.chrome_trace import analyze_chrome_trace, diff_trace_reports
from tracedash.core.profiler.classifier import KERNEL_CATEGORIES, classify_kernel
from tracedash.core.profiler.orchestrator import ProfileBusyError, ProfileOrchestrator

__all__ = [
    "KERNEL_CATEGORIES",
    "ProfileBusyError",
    "ProfileOrchestrator",
    "analyze_chrome_trace",
    "classify_kernel",
    "diff_trace_reports",
]
