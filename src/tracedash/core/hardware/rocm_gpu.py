"""AMD ROCm GPU probe via zero-fork Linux DRM sysfs and optional amdsmi metadata."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from tracedash.core.models import AcceleratorSample

_DPM_ACTIVE_RE = re.compile(r":\s*(\d+)\s*Mhz\s*\*", re.IGNORECASE)


def _read_int(path: Path) -> int | None:
    try:
        return int(path.read_text().strip())
    except (OSError, ValueError):
        return None


def _read_active_clock_mhz(path: Path) -> int | None:
    try:
        text = path.read_text()
    except OSError:
        return None
    match = _DPM_ACTIVE_RE.search(text)
    return int(match.group(1)) if match else None


def _read_hwmon(device_dir: Path) -> tuple[float | None, float | None, int | None]:
    hwmon_root = device_dir / "hwmon"
    if not hwmon_root.is_dir():
        return None, None, None
    for hw in sorted(hwmon_root.iterdir()):
        temp_raw = _read_int(hw / "temp1_input")
        pwr_raw = _read_int(hw / "power1_average") or _read_int(hw / "power1_input")
        freq_raw = _read_int(hw / "freq1_input")
        if temp_raw is not None or pwr_raw is not None or freq_raw is not None:
            temp_c = round(temp_raw / 1000.0, 1) if temp_raw is not None else None
            power_w = round(pwr_raw / 1_000_000.0, 2) if pwr_raw is not None else None
            freq_mhz = round(freq_raw / 1_000_000) if freq_raw is not None else None
            return temp_c, power_w, freq_mhz
    return None, None, None


def _probe_amdsmi_static() -> dict[int, dict[str, Any]]:
    """Best-effort static board/architecture lookup via amdsmi."""
    info: dict[int, dict[str, Any]] = {}
    try:
        import amdsmi

        amdsmi.amdsmi_init()
        try:
            handles = amdsmi.amdsmi_get_processor_handles()
            for idx, handle in enumerate(handles):
                asic = amdsmi.amdsmi_get_gpu_asic_info(handle)
                info[idx] = {
                    "market_name": asic.get("market_name") or asic.get("vendor_name") or "",
                    "target_graphics_version": asic.get("target_graphics_version") or "",
                    "num_compute_units": asic.get("num_of_compute_units"),
                }
        finally:
            amdsmi.amdsmi_shut_down()
    except Exception:
        pass
    return info


class ROCmGPUProbe:
    """Samples AMD ROCm GPUs and APUs (including unified VRAM + GTT memory)."""

    name = "rocm_gpu"

    def __init__(self, drm_root: Path = Path("/sys/class/drm")) -> None:
        self.drm_root = drm_root
        self._cards = self._discover_cards()
        self._amdsmi_info = _probe_amdsmi_static() if self._cards else {}

    def _discover_cards(self) -> list[tuple[int, str, Path]]:
        cards: list[tuple[int, str, Path]] = []
        if not self.drm_root.is_dir():
            return cards
        for entry in sorted(self.drm_root.iterdir()):
            if not re.fullmatch(r"card\d+", entry.name):
                continue
            dev = entry / "device"
            vendor_file = dev / "vendor"
            busy_file = dev / "gpu_busy_percent"
            if not vendor_file.is_file() or not busy_file.is_file():
                continue
            try:
                vendor_hex = vendor_file.read_text().strip().lower()
            except OSError:
                continue
            if vendor_hex == "0x1002":
                cards.append((len(cards), entry.name, dev))
        return cards

    def is_available(self) -> bool:
        return bool(self._cards)

    def sample(self, ts_ms: int) -> list[AcceleratorSample]:
        samples: list[AcceleratorSample] = []
        for idx, card_name, dev in self._cards:
            busy = _read_int(dev / "gpu_busy_percent")
            mem_busy = _read_int(dev / "mem_busy_percent")
            vram_used = _read_int(dev / "mem_info_vram_used")
            vram_total = _read_int(dev / "mem_info_vram_total")
            gtt_used = _read_int(dev / "mem_info_gtt_used")
            gtt_total = _read_int(dev / "mem_info_gtt_total")
            temp_c, power_w, hwmon_freq_mhz = _read_hwmon(dev)
            sclk_mhz = _read_active_clock_mhz(dev / "pp_dpm_sclk") or hwmon_freq_mhz
            mclk_mhz = _read_active_clock_mhz(dev / "pp_dpm_mclk")
            fclk_mhz = _read_active_clock_mhz(dev / "pp_dpm_fclk")

            meta = self._amdsmi_info.get(idx, {})
            gfx = meta.get("target_graphics_version", "")
            market = meta.get("market_name", "")
            display_name = (
                f"{market} ({gfx})" if market and gfx else market or f"AMD ROCm GPU ({card_name})"
            )

            unified_used = (vram_used or 0) + (gtt_used or 0)
            unified_total = (vram_total or 0) + (gtt_total or 0)
            extra: dict[str, Any] = {
                "drm_card": card_name,
                "gfx_arch": gfx,
                "compute_units": meta.get("num_compute_units"),
                "fclk_mhz": fclk_mhz,
                "unified_used_bytes": unified_used,
                "unified_total_bytes": unified_total,
            }

            samples.append(
                AcceleratorSample(
                    timestamp_ms=ts_ms,
                    device_id=f"rocm:{idx}",
                    vendor="amd",
                    kind="gpu",
                    name=display_name,
                    util_compute_pct=float(busy) if busy is not None else None,
                    util_memory_pct=float(mem_busy) if mem_busy is not None else None,
                    mem_used_bytes=vram_used,
                    mem_total_bytes=vram_total,
                    gtt_used_bytes=gtt_used,
                    gtt_total_bytes=gtt_total,
                    temp_c=temp_c,
                    power_w=power_w,
                    clock_mhz=sclk_mhz,
                    mem_clock_mhz=mclk_mhz,
                    extra=extra,
                )
            )
        return samples
