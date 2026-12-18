"""Base hardware probe protocol and unified collector."""

from __future__ import annotations

import time
from typing import Protocol

from tracedash.core.models import AcceleratorSample


class AcceleratorProbe(Protocol):
    """Protocol implemented by each hardware telemetry provider."""

    name: str

    def is_available(self) -> bool: ...

    def sample(self, ts_ms: int) -> list[AcceleratorSample]: ...


class HardwareCollector:
    """Aggregates samples across all detected local accelerators and host memory."""

    def __init__(
        self,
        probes: list[AcceleratorProbe] | None = None,
        *,
        include_npu: bool = False,
    ) -> None:
        if probes is None:
            from tracedash.core.hardware.amd_xdna import AMDXDNAProbe
            from tracedash.core.hardware.host import HostProbe
            from tracedash.core.hardware.nvidia_gpu import NvidiaGPUProbe
            from tracedash.core.hardware.rocm_gpu import ROCmGPUProbe

            candidates: list[AcceleratorProbe] = [
                ROCmGPUProbe(),
                NvidiaGPUProbe(),
            ]
            if include_npu:
                candidates.append(AMDXDNAProbe())
            candidates.append(HostProbe())
            self.probes = [p for p in candidates if p.is_available()]
        else:
            self.probes = probes

    def sample_all(self, ts_ms: int | None = None) -> list[AcceleratorSample]:
        now_ms = ts_ms if ts_ms is not None else int(time.time() * 1000)
        results: list[AcceleratorSample] = []
        for probe in self.probes:
            try:
                results.extend(probe.sample(now_ms))
            except Exception:
                continue
        return results
