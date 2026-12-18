"""NVIDIA CUDA GPU probe via pynvml (optional dependency)."""

from __future__ import annotations

from typing import Any

from tracedash.core.models import AcceleratorSample


class NvidiaGPUProbe:
    """Samples NVIDIA GPUs using NVML when available."""

    name = "nvidia_gpu"

    def __init__(self) -> None:
        self._nvml: Any = None
        self._handles: list[Any] = []
        try:
            import pynvml

            pynvml.nvmlInit()
            count = pynvml.nvmlDeviceGetCount()
            self._handles = [pynvml.nvmlDeviceGetHandleByIndex(i) for i in range(count)]
            self._nvml = pynvml
        except Exception:
            self._nvml = None
            self._handles = []

    def is_available(self) -> bool:
        return self._nvml is not None and bool(self._handles)

    def sample(self, ts_ms: int) -> list[AcceleratorSample]:
        if not self.is_available():
            return []
        nvml = self._nvml
        samples: list[AcceleratorSample] = []
        for idx, handle in enumerate(self._handles):
            name_raw = nvml.nvmlDeviceGetName(handle)
            name = name_raw.decode("utf-8") if isinstance(name_raw, bytes) else str(name_raw)
            util = nvml.nvmlDeviceGetUtilizationRates(handle)
            mem = nvml.nvmlDeviceGetMemoryInfo(handle)
            try:
                temp_c = float(nvml.nvmlDeviceGetTemperature(handle, nvml.NVML_TEMPERATURE_GPU))
            except Exception:
                temp_c = None
            try:
                power_w = round(nvml.nvmlDeviceGetPowerUsage(handle) / 1000.0, 2)
            except Exception:
                power_w = None
            try:
                sclk = int(nvml.nvmlDeviceGetClockInfo(handle, nvml.NVML_CLOCK_SM))
                mclk = int(nvml.nvmlDeviceGetClockInfo(handle, nvml.NVML_CLOCK_MEM))
            except Exception:
                sclk, mclk = None, None
            samples.append(
                AcceleratorSample(
                    timestamp_ms=ts_ms,
                    device_id=f"cuda:{idx}",
                    vendor="nvidia",
                    kind="gpu",
                    name=name,
                    util_compute_pct=float(util.gpu),
                    util_memory_pct=float(util.memory),
                    mem_used_bytes=int(mem.used),
                    mem_total_bytes=int(mem.total),
                    temp_c=temp_c,
                    power_w=power_w,
                    clock_mhz=sclk,
                    mem_clock_mhz=mclk,
                )
            )
        return samples
