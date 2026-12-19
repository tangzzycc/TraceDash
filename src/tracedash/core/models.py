"""Core Pydantic data models shared across engines, hardware probes, and profiler."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class EngineCapabilities(BaseModel):
    has_prometheus_metrics: bool = False
    has_stage_topology: bool = False
    has_audio_modality: bool = False
    has_diffusion_modality: bool = False
    supports_online_profiling: bool = False
    supports_stage_profiling: bool = False
    supports_otlp_traces: bool = False
    supports_execution_summary: bool = False
    profiler_formats: list[str] = Field(default_factory=list)
    preferred_accelerators: list[str] = Field(default_factory=list)


class InstanceConfig(BaseModel):
    id: str
    name: str
    engine_type: str
    base_url: str
    profiler_dir: str = ""
    capabilities: EngineCapabilities = Field(default_factory=EngineCapabilities)
    created_at_ms: int = 0


class HealthStatus(BaseModel):
    healthy: bool
    latency_ms: float | None = None
    models: list[str] = Field(default_factory=list)
    error: str | None = None


class AcceleratorSample(BaseModel):
    timestamp_ms: int
    device_id: str
    vendor: Literal["amd", "nvidia", "huawei", "host"]
    kind: Literal["gpu", "npu", "host"]
    name: str
    util_compute_pct: float | None = None
    util_memory_pct: float | None = None
    mem_used_bytes: int | None = None
    mem_total_bytes: int | None = None
    gtt_used_bytes: int | None = None
    gtt_total_bytes: int | None = None
    swap_used_bytes: int | None = None
    temp_c: float | None = None
    power_w: float | None = None
    clock_mhz: int | None = None
    mem_clock_mhz: int | None = None
    extra: dict[str, Any] = Field(default_factory=dict)


class NormalizedMetrics(BaseModel):
    timestamp_ms: int
    instance_id: str
    engine_type: str
    values: dict[str, float] = Field(default_factory=dict)
    raw_counters: dict[str, float] = Field(default_factory=dict)
    models: list[str] = Field(default_factory=list)
    extras: dict[str, Any] = Field(default_factory=dict)
    healthy: bool = True
    error: str | None = None


class AlertItem(BaseModel):
    level: Literal["info", "warning", "critical"]
    code: str
    source: str
    message: str
    timestamp_ms: int


class KernelCategoryStat(BaseModel):
    category: str
    count: int
    total_ms: float
    pct_of_gpu_busy: float


class KernelStat(BaseModel):
    name: str
    category: str
    backend: str = ""
    count: int
    total_ms: float
    pct_of_gpu_busy: float
    avg_us: float
    max_us: float


class OperatorStat(BaseModel):
    name: str
    count: int
    self_cpu_ms: float
    inclusive_cpu_ms: float = 0.0
    gpu_ms: float
    pct_of_gpu_busy: float
    avg_gpu_us: float
    input_dims_sample: str = ""


class IdleGapStat(BaseModel):
    gap_id: str = ""
    start_ms_rel: float
    duration_ms: float
    prev_kernel: str
    next_kernel: str
    cpu_context: list[str] = Field(default_factory=list)


class TraceAnalysisReport(BaseModel):
    trace_file: str
    origin_us: float = 0.0
    total_events: int
    gpu_event_count: int
    cpu_op_count: int
    sync_call_count: int
    trace_span_ms: float
    gpu_span_ms: float = 0.0
    gpu_busy_union_ms: float
    gpu_idle_union_ms: float
    gpu_active_pct: float
    gpu_idle_pct: float
    density_bucket_ms: float = 10.0
    density_buckets: list[float] = Field(default_factory=list)
    categories: list[KernelCategoryStat] = Field(default_factory=list)
    top_kernels: list[KernelStat] = Field(default_factory=list)
    all_kernels: list[KernelStat] = Field(default_factory=list)
    top_operators: list[OperatorStat] = Field(default_factory=list)
    top_idle_gaps: list[IdleGapStat] = Field(default_factory=list)


class ProfileArtifact(BaseModel):
    artifact_id: str
    label: str
    rel_path: str
    abs_path: str
    size_bytes: int = 0
    stage_hint: str = ""


class RequestTimingSummary(BaseModel):
    request_id: str
    model: str
    prompt_preview: str
    output_text: str = ""
    ttft_ms: float | None = None
    e2e_ms: float = 0.0
    output_tokens: int = 0
    prompt_tokens: int | None = None
    tok_per_s: float | None = None
    itl_ms: list[float] = Field(default_factory=list)
    chunk_timestamps_ms: list[int] = Field(default_factory=list)
    modality: str = "text"
    audio_bytes: int | None = None
    audio_duration_s: float | None = None
    audio_rtf: float | None = None
    media_mime: str | None = None
    media_base64: str | None = None
    error: str | None = None


class ProfileRunRecord(BaseModel):
    profile_id: str
    instance_id: str
    request_id: str | None = None
    mode: Literal["isolated", "live_window", "imported"] = "isolated"
    status: Literal["running", "analyzing", "completed", "failed"] = "running"
    started_ms: int
    capture_started_ms: int | None = None
    capture_finished_ms: int | None = None
    finished_ms: int | None = None
    prompt_preview: str = ""
    request_metrics: RequestTimingSummary | None = None
    trace_files: list[str] = Field(default_factory=list)
    artifacts: list[ProfileArtifact] = Field(default_factory=list)
    primary_artifact_id: str | None = None
    analysis: TraceAnalysisReport | None = None
    error_message: str | None = None


class OtlpSpanRecord(BaseModel):
    trace_id: str
    span_id: str
    parent_span_id: str = ""
    request_id: str = ""
    service_name: str = ""
    name: str
    start_ns: int
    end_ns: int
    duration_ms: float
    attrs: dict[str, Any] = Field(default_factory=dict)
