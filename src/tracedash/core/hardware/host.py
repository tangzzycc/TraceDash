"""Host CPU, RAM, and Swap telemetry probe via psutil."""

from __future__ import annotations

import psutil

from tracedash.core.models import AcceleratorSample


class HostProbe:
    """Samples host CPU utilization, system RAM, and swap pressure."""

    name = "host"

    def __init__(self) -> None:
        psutil.cpu_percent(interval=None)

    def is_available(self) -> bool:
        return True

    def sample(self, ts_ms: int) -> list[AcceleratorSample]:
        cpu_pct = float(psutil.cpu_percent(interval=None))
        vm = psutil.virtual_memory()
        sm = psutil.swap_memory()
        return [
            AcceleratorSample(
                timestamp_ms=ts_ms,
                device_id="host:0",
                vendor="host",
                kind="host",
                name=f"Host CPU ({psutil.cpu_count(logical=True)} threads)",
                util_compute_pct=round(cpu_pct, 1),
                util_memory_pct=round(float(vm.percent), 1),
                mem_used_bytes=int(vm.used),
                mem_total_bytes=int(vm.total),
                swap_used_bytes=int(sm.used),
                extra={
                    "ram_available_bytes": int(vm.available),
                    "swap_total_bytes": int(sm.total),
                    "swap_percent": round(float(sm.percent), 1),
                },
            )
        ]
