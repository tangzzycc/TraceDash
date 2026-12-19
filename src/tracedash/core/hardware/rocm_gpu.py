"""AMD ROCm GPU probe via zero-fork Linux DRM sysfs and optional amdsmi metadata."""

from __future__ import annotations

import contextlib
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


def _read_text(path: Path) -> str:
    try:
        return path.read_text().strip()
    except OSError:
        return ""


def _format_gfx_version(raw: int) -> str:
    if raw <= 0:
        return ""
    major = raw // 10000
    minor = (raw // 100) % 100
    stepping = raw % 100
    if major <= 0:
        return ""
    return (
        f"gfx{major}{minor}{stepping}"
        if minor < 10 and stepping < 10
        else f"gfx{major:x}{minor:x}{stepping:x}"
    )


def _read_pci_bdf(device_dir: Path) -> tuple[str, int | None]:
    """Read PCI slot name (e.g. 0000:c5:00.0) and KFD location_id ((bus<<8)|(dev<<3)|fn)."""
    uevent = _read_text(device_dir / "uevent")
    for line in uevent.splitlines():
        if line.startswith("PCI_SLOT_NAME="):
            bdf = line.split("=", 1)[1].strip()
            parts = bdf.split(":")
            if len(parts) >= 3:
                try:
                    bus = int(parts[-2], 16)
                    dev_s, fn_s = parts[-1].split(".")
                    loc_id = (bus << 8) | (int(dev_s, 16) << 3) | int(fn_s, 16)
                    return bdf, loc_id
                except ValueError:
                    return bdf, None
            return bdf, None
    return "", None


def _probe_kfd_topology(
    kfd_root: Path = Path("/sys/class/kfd/kfd/topology/nodes"),
) -> dict[int, dict[str, Any]]:
    """Read KFD topology properties keyed by PCI location_id (zero-fork, no amdsmi required)."""
    by_loc: dict[int, dict[str, Any]] = {}
    if not kfd_root.is_dir():
        return by_loc
    for node_dir in sorted(kfd_root.iterdir()):
        props_file = node_dir / "properties"
        if not props_file.is_file():
            continue
        props: dict[str, int] = {}
        for line in _read_text(props_file).splitlines():
            parts = line.split()
            if len(parts) == 2:
                with contextlib.suppress(ValueError):
                    props[parts[0]] = int(parts[1])
        gfx_raw = props.get("gfx_target_version", 0)
        loc_id = props.get("location_id", 0)
        if gfx_raw > 0 and loc_id > 0:
            by_loc[loc_id] = {
                "gfx_arch": _format_gfx_version(gfx_raw),
                "gfx_target_version": gfx_raw,
                "simd_count": props.get("simd_count"),
                "compute_units": (props["simd_count"] // 2) if props.get("simd_count") else None,
            }
    return by_loc


def _read_hwmon(device_dir: Path) -> tuple[float | None, float | None, int | None, dict[str, str]]:
    hwmon_root = device_dir / "hwmon"
    if not hwmon_root.is_dir():
        return None, None, None, {}
    for hw in sorted(hwmon_root.iterdir()):
        temp_raw = _read_int(hw / "temp1_input")
        pwr_avg = _read_int(hw / "power1_average")
        pwr_in = _read_int(hw / "power1_input") if pwr_avg is None else None
        pwr_raw = pwr_avg if pwr_avg is not None else pwr_in
        freq_raw = _read_int(hw / "freq1_input")
        if temp_raw is not None or pwr_raw is not None or freq_raw is not None:
            temp_c = round(temp_raw / 1000.0, 1) if temp_raw is not None else None
            power_w = round(pwr_raw / 1_000_000.0, 2) if pwr_raw is not None else None
            freq_mhz = round(freq_raw / 1_000_000) if freq_raw is not None else None
            labels = {
                "temp_label": _read_text(hw / "temp1_label") or "edge",
                "power_label": _read_text(hw / "power1_label") or "PPT",
                "power_source": "power1_average" if pwr_avg is not None else "power1_input",
                "freq_label": _read_text(hw / "freq1_label") or "sclk",
            }
            return temp_c, power_w, freq_mhz, labels
    return None, None, None, {}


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
        self._kfd_by_loc = _probe_kfd_topology() if self._cards else {}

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
            temp_c, power_w, hwmon_freq_mhz, sensor_labels = _read_hwmon(dev)
            sclk_dpm = _read_active_clock_mhz(dev / "pp_dpm_sclk")
            sclk_mhz = hwmon_freq_mhz or sclk_dpm
            mclk_mhz = _read_active_clock_mhz(dev / "pp_dpm_mclk")
            fclk_mhz = _read_active_clock_mhz(dev / "pp_dpm_fclk")

            pci_bdf, loc_id = _read_pci_bdf(dev)
            kfd_meta = self._kfd_by_loc.get(loc_id, {}) if loc_id is not None else {}
            meta = self._amdsmi_info.get(idx, {})
            gfx = meta.get("target_graphics_version") or kfd_meta.get("gfx_arch") or ""
            market = meta.get("market_name", "")
            if market and gfx:
                display_name = f"{market} · {gfx}"
            elif market:
                display_name = market
            elif gfx:
                display_name = f"AMD Radeon · {gfx}"
            else:
                display_name = f"AMD ROCm GPU ({card_name})"

            unified_used = (vram_used or 0) + (gtt_used or 0)
            unified_total = (vram_total or 0) + (gtt_total or 0)
            extra: dict[str, Any] = {
                "drm_card": card_name,
                "pci_bdf": pci_bdf,
                "gfx_arch": gfx,
                "compute_units": meta.get("num_compute_units") or kfd_meta.get("compute_units"),
                "sclk_dpm_mhz": sclk_dpm,
                "fclk_mhz": fclk_mhz,
                "unified_used_bytes": unified_used,
                "unified_total_bytes": unified_total,
                **sensor_labels,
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
