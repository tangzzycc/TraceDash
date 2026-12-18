"""AMD XDNA NPU probe via Linux accel sysfs (/sys/class/accel/accel*)."""

from __future__ import annotations

from pathlib import Path

from tracedash.core.models import AcceleratorSample


def _read_text(path: Path) -> str:
    try:
        return path.read_text().strip()
    except OSError:
        return ""


class AMDXDNAProbe:
    """Detects AMD Ryzen AI XDNA NPU devices for heterogeneous host visibility."""

    name = "amd_xdna"

    def __init__(self, accel_root: Path = Path("/sys/class/accel")) -> None:
        self.accel_root = accel_root
        self._devices = self._discover()

    def _discover(self) -> list[tuple[int, str, Path]]:
        found: list[tuple[int, str, Path]] = []
        if not self.accel_root.is_dir():
            return found
        for entry in sorted(self.accel_root.iterdir()):
            dev = entry / "device"
            driver_link = dev / "driver"
            if not driver_link.exists():
                continue
            try:
                driver_name = driver_link.resolve().name
            except OSError:
                continue
            if "amdxdna" in driver_name.lower() or "xdna" in driver_name.lower():
                found.append((len(found), entry.name, dev))
        return found

    def is_available(self) -> bool:
        return bool(self._devices)

    def sample(self, ts_ms: int) -> list[AcceleratorSample]:
        samples: list[AcceleratorSample] = []
        for idx, accel_name, dev in self._devices:
            fw = _read_text(dev / "fw_version")
            power_state = _read_text(dev / "power_state")
            dev_type = _read_text(dev / "device_type")
            active = power_state.upper() == "D0"
            samples.append(
                AcceleratorSample(
                    timestamp_ms=ts_ms,
                    device_id=f"xdna:{idx}",
                    vendor="amd",
                    kind="npu",
                    name=f"AMD XDNA NPU ({accel_name})",
                    util_compute_pct=None,
                    extra={
                        "accel_node": accel_name,
                        "fw_version": fw,
                        "power_state": power_state,
                        "active": active,
                        "device_type": dev_type,
                    },
                )
            )
        return samples
