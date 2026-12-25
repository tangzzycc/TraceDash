"""On-demand profiling orchestration and Chrome trace analysis."""

from tracedash.core.profiler.chrome_trace import analyze_chrome_trace, diff_trace_reports
from tracedash.core.profiler.classifier import KERNEL_CATEGORIES, classify_kernel
from tracedash.core.profiler.orchestrator import ProfileBusyError, ProfileOrchestrator
from tracedash.core.profiler.steps import extract_steps, representative_step
from tracedash.core.profiler.timeline import build_trace_timeline

__all__ = [
    "KERNEL_CATEGORIES",
    "ProfileBusyError",
    "ProfileOrchestrator",
    "analyze_chrome_trace",
    "build_trace_timeline",
    "classify_kernel",
    "diff_trace_reports",
    "extract_steps",
    "representative_step",
]
