"""Host CPU, RAM, Swap paging, and Linux memory PSI telemetry probe."""

from __future__ import annotations

from pathlib import Path

import psutil

from tracedash.core.models import AcceleratorSample


def _read_memory_psi() -> dict[str, float]:
    psi_file = Path("/proc/pressure/memory")
    out: dict[str, float] = {}
    if not psi_file.is_file():
        return out
    try:
        for line in psi_file.read_text().splitlines():
            parts = line.split()
            if not parts:
                continue
            kind = parts[0]
            for kv in parts[1:]:
                if kv.startswith("avg10="):
                    out[f"psi_{kind}_avg10"] = float(kv.split("=", 1)[1])
    except (OSError, ValueError):
        pass
    return out


class HostProbe:
    """Samples host CPU utilization, system RAM, swap paging rate, and memory PSI."""

    name = "host"

    def __init__(self) -> None:
        psutil.cpu_percent(interval=None)
        sm = psutil.swap_memory()
        self._prev_sin = int(getattr(sm, "sin", 0))
        self._prev_sout = int(getattr(sm, "sout", 0))

    def is_available(self) -> bool:
        return True

    def sample(self, ts_ms: int) -> list[AcceleratorSample]:
        cpu_pct = float(psutil.cpu_percent(interval=None))
        vm = psutil.virtual_memory()
        sm = psutil.swap_memory()
        sin_now = int(getattr(sm, "sin", 0))
        sout_now = int(getattr(sm, "sout", 0))
        sin_delta = max(0, sin_now - self._prev_sin)
        sout_delta = max(0, sout_now - self._prev_sout)
        self._prev_sin = sin_now
        self._prev_sout = sout_now
        psi = _read_memory_psi()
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
                    "swap_in_delta_bytes": sin_delta,
                    "swap_out_delta_bytes": sout_delta,
                    **psi,
                },
            )
        ]
