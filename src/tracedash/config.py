"""Runtime configuration for TraceDash."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class InitialInstanceSpec:
    url: str
    name: str | None = None
    engine_type: str = "auto"
    profiler_dir: str = ""


@dataclass
class Settings:
    host: str = "127.0.0.1"
    port: int = 9000
    data_dir: Path = field(default_factory=lambda: Path.home() / ".tracedash")
    hardware_interval_s: float = 0.5
    hardware_profile_interval_s: float = 0.2
    metrics_interval_s: float = 1.0
    retention_hours: int = 24
    ring_capacity: int = 600
    max_trace_storage_bytes: int = 5 * 1024**3
    auth_token: str | None = None
    default_workspace: str = "auto"  # "auto" | "serving" | "kernel_lab"
    initial_att_dirs: list[str] = field(default_factory=list)
    initial_instances: list[InitialInstanceSpec] = field(default_factory=list)

    @property
    def db_path(self) -> Path:
        return self.data_dir / "tracedash.db"

    @property
    def imported_traces_dir(self) -> Path:
        return self.data_dir / "imported_traces"

    @property
    def kernel_captures_dir(self) -> Path:
        return self.data_dir / "kernel_captures"
