"""Parser and LRU-cached analyzer for rocprofv3 ATT (ui_output_*) + rocpd + PMC outputs."""

from __future__ import annotations

import contextlib
import csv
import json
import re
import sqlite3
import threading
from collections import OrderedDict, defaultdict
from pathlib import Path
from typing import Any

from tracedash.core.kernel_lab.analysis import (
    TOKEN_NAME_BY_ID,
    TOKEN_TYPES,
    WAVE_STATE_TYPES,
    HiddenLatencyTotals,
    apply_custom_token_type,
    build_flamegraph,
    build_hotspot_histogram,
    build_microarch_diagnoses,
    build_waitcnt_dependencies,
    classify_isa_mnemonic,
    compute_hidden_latency_for_simd,
    compute_occupancy_limits,
    instruction_mnemonic,
)

_DISPATCH_DIR_RE = re.compile(r"ui_output_agent_(\d+)_dispatch_(\d+)$")
_CACHE_LOCK = threading.RLock()
_OVERVIEW_CACHE: OrderedDict[tuple[str, float], dict[str, Any]] = OrderedDict()
_OVERVIEW_CACHE_MAX = 16


def _safe_load_json(path: Path) -> Any:
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def _short_kernel_name(name: str) -> str:
    s = (name or "").strip()
    if not s:
        return "unknown_kernel"
    if s.startswith(";"):
        s = s.lstrip(";").strip()
    # Trim C++ return type / template noise for display while preserving full_name
    if "Cijk_" in s:
        # Tensile / rocBLAS kernel: keep first ~48 meaningful chars
        parts = s.split("_")
        return "_".join(parts[:8]) if len(parts) > 8 else s[:64]
    # Remove trailing parameter list for C++ demangled names
    paren = s.find("(")
    if paren > 0:
        head = s[:paren].strip()
        if " " in head:
            head = head.rsplit(" ", 1)[-1]
        if "::" in head:
            head = head.rsplit("::", 1)[-1]
        if head:
            return head[:72]
    return s[:72]


def _flatten_snapshots(node: Any, prefix: str = "") -> dict[str, str]:
    """Flatten nested rocprofv3 snapshots.json tree -> {full_src_path: snapshot_filename}."""
    out: dict[str, str] = {}
    if not isinstance(node, dict):
        return out
    for k, v in node.items():
        if prefix == "":
            next_path = k
        elif prefix == "/":
            next_path = f"/{k}"
        else:
            next_path = f"{prefix.rstrip('/')}/{k}"
        if isinstance(v, str):
            out[next_path] = v
        elif isinstance(v, dict):
            out.update(_flatten_snapshots(v, next_path))
    return out


def _read_rocpd_metadata(
    parent_dir: Path,
) -> tuple[dict[int, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Read optional sibling *_results.db rocpd metadata by dispatch_id and kernel symbol."""
    by_dispatch: dict[int, dict[str, Any]] = {}
    by_symbol: dict[str, dict[str, Any]] = {}
    dbs = sorted(parent_dir.glob("*_results.db"))
    if not dbs:
        return by_dispatch, by_symbol
    db_path = dbs[0]
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        con.row_factory = sqlite3.Row
        views = {
            r[0]
            for r in con.execute(
                "SELECT name FROM sqlite_master WHERE type IN ('view', 'table')"
            ).fetchall()
        }
        if "kernels" in views:
            rows = con.execute(
                """
                SELECT dispatch_id, name, duration,
                       grid_x, grid_y, grid_z,
                       workgroup_x, workgroup_y, workgroup_z,
                       lds_size, scratch_size, vgpr_count, accum_vgpr_count, sgpr_count
                FROM kernels
                """
            ).fetchall()
            for r in rows:
                did = int(r["dispatch_id"])
                by_dispatch[did] = {
                    "dispatch_id": did,
                    "kernel_name": str(r["name"] or ""),
                    "duration_ns": int(r["duration"] or 0),
                    "grid": [int(r["grid_x"] or 0), int(r["grid_y"] or 0), int(r["grid_z"] or 0)],
                    "workgroup": [
                        int(r["workgroup_x"] or 0),
                        int(r["workgroup_y"] or 0),
                        int(r["workgroup_z"] or 0),
                    ],
                    "lds_size": int(r["lds_size"] or 0),
                    "scratch_size": int(r["scratch_size"] or 0),
                    "vgpr_count": int(r["vgpr_count"] or 0),
                    "accum_vgpr_count": int(r["accum_vgpr_count"] or 0),
                    "sgpr_count": int(r["sgpr_count"] or 0),
                }
        if "kernel_symbols" in views:
            rows = con.execute(
                """
                SELECT kernel_name, demangled_kernel_name,
                       group_segment_size, private_segment_size,
                       arch_vgpr_count, accum_vgpr_count, sgpr_count
                FROM kernel_symbols
                """
            ).fetchall()
            for r in rows:
                kname = str(r["kernel_name"] or "").removesuffix(".kd")
                dem = str(r["demangled_kernel_name"] or "").removesuffix(".kd")
                info = {
                    "kernel_name": dem or kname,
                    "lds_size": int(r["group_segment_size"] or 0),
                    "scratch_size": int(r["private_segment_size"] or 0),
                    "vgpr_count": int(r["arch_vgpr_count"] or 0),
                    "accum_vgpr_count": int(r["accum_vgpr_count"] or 0),
                    "sgpr_count": int(r["sgpr_count"] or 0),
                }
                if kname:
                    by_symbol[kname] = info
                if dem:
                    by_symbol[dem] = info
        con.close()
    except sqlite3.Error:
        return {}, {}
    return by_dispatch, by_symbol


def _match_symbol_meta(full_name: str, by_symbol: dict[str, dict[str, Any]]) -> dict[str, Any]:
    if not full_name or not by_symbol:
        return {}
    clean = full_name.removesuffix(".kd").strip()
    if clean in by_symbol:
        return dict(by_symbol[clean])
    for k, v in by_symbol.items():
        if clean == k or (len(clean) >= 16 and (clean in k or k in clean)):
            return dict(v)
    return {}


def _read_pmc_csv(parent_dir: Path) -> list[dict[str, Any]]:
    """Read optional sibling *_counter_collection.csv PMC counters grouped by dispatch."""
    csvs = sorted(parent_dir.glob("*counter_collection*.csv"))
    if not csvs:
        return []
    grouped: dict[int, dict[str, Any]] = {}
    try:
        with csvs[0].open("r", encoding="utf-8", errors="replace", newline="") as f:
            reader = csv.DictReader(f)
            for row in reader:
                did_str = row.get("Dispatch_Id") or row.get("dispatch_id") or "0"
                try:
                    did = int(did_str)
                except ValueError:
                    continue
                entry = grouped.setdefault(
                    did,
                    {
                        "dispatch_id": did,
                        "kernel_name": row.get("Kernel_Name") or "",
                        "grid_size": _parse_int(row.get("Grid_Size")),
                        "workgroup_size": _parse_int(row.get("Workgroup_Size")),
                        "lds_size": _parse_int(row.get("LDS_Block_Size")),
                        "scratch_size": _parse_int(row.get("Scratch_Size")),
                        "vgpr_count": _parse_int(row.get("VGPR_Count")),
                        "sgpr_count": _parse_int(row.get("SGPR_Count")),
                        "duration_ns": max(
                            0,
                            _parse_int(row.get("End_Timestamp"))
                            - _parse_int(row.get("Start_Timestamp")),
                        ),
                        "counters": {},
                    },
                )
                cname = (row.get("Counter_Name") or "").strip()
                if cname:
                    with contextlib.suppress(ValueError):
                        entry["counters"][cname] = float(row.get("Counter_Value") or 0.0)
    except OSError:
        return []
    return [grouped[k] for k in sorted(grouped)]


def _parse_int(val: Any) -> int:
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return 0


def _infer_kernel_name(dispatch_dir: Path, dispatch_id: int | None, rocpd: dict[int, Any]) -> str:
    if dispatch_id is not None and dispatch_id in rocpd:
        kn = rocpd[dispatch_id].get("kernel_name")
        if kn:
            return kn
    code_json = _safe_load_json(dispatch_dir / "code.json")
    if isinstance(code_json, dict) and isinstance(code_json.get("code"), list):
        for row in code_json["code"][:5]:
            if isinstance(row, list) and row and isinstance(row[0], str):
                text = row[0].strip()
                if text.startswith(";") and len(text) > 3:
                    return text.lstrip(";").strip()
    occ_json = _safe_load_json(dispatch_dir / "occupancy.json")
    if isinstance(occ_json, dict) and isinstance(occ_json.get("dispatches"), dict):
        # Prefer the highest non-zero dispatch id string
        for k in sorted(occ_json["dispatches"].keys(), reverse=True):
            v = str(occ_json["dispatches"][k] or "").strip()
            if v and v != "0 / 0x0":
                return v
    return dispatch_dir.name


def is_att_dispatch_dir(path: Path) -> bool:
    return path.is_dir() and (path / "filenames.json").is_file()


def discover_att_dispatches(root: Path, *, max_depth: int = 3) -> list[dict[str, Any]]:
    """Discover all rocprofv3 ui_output_* dispatch directories under root."""
    root = Path(root).expanduser().resolve()
    if not root.exists() or not root.is_dir():
        return []

    found_dirs: list[Path] = []
    if is_att_dispatch_dir(root):
        found_dirs.append(root)
    else:
        for p in sorted(root.rglob("filenames.json")):
            rel_depth = len(p.parent.relative_to(root).parts)
            if rel_depth <= max_depth:
                found_dirs.append(p.parent)

    rocpd_cache: dict[Path, tuple[dict[int, dict[str, Any]], dict[str, dict[str, Any]]]] = {}
    pmc_cache: dict[Path, list[dict[str, Any]]] = {}
    items: list[dict[str, Any]] = []

    for d in found_dirs:
        parent = d.parent
        if parent not in rocpd_cache:
            rocpd_cache[parent] = _read_rocpd_metadata(parent)
            pmc_cache[parent] = _read_pmc_csv(parent)
        rocpd, rocpd_syms = rocpd_cache[parent]
        pmc_list = pmc_cache[parent]

        fn = _safe_load_json(d / "filenames.json") or {}
        m = _DISPATCH_DIR_RE.search(d.name)
        agent_id = int(m.group(1)) if m else None
        dispatch_id = int(m.group(2)) if m else None

        # Count waves from wave_filenames
        wave_count = 0
        min_begin: int | None = None
        max_end: int | None = None
        wf = fn.get("wave_filenames") or {}
        for se_d in wf.values():
            if not isinstance(se_d, dict):
                continue
            for sm_d in se_d.values():
                if not isinstance(sm_d, dict):
                    continue
                for sl_d in sm_d.values():
                    if not isinstance(sl_d, dict):
                        continue
                    for wv_entry in sl_d.values():
                        if isinstance(wv_entry, list) and len(wv_entry) >= 3:
                            wave_count += 1
                            b, e = int(wv_entry[1]), int(wv_entry[2])
                            min_begin = b if min_begin is None else min(min_begin, b)
                            max_end = e if max_end is None else max(max_end, e)

        meta = dict(rocpd.get(dispatch_id or -1, {}))
        full_name = _infer_kernel_name(d, dispatch_id, rocpd)
        if not meta.get("vgpr_count"):
            sym_meta = _match_symbol_meta(full_name, rocpd_syms)
            for k, v in sym_meta.items():
                meta.setdefault(k, v)

        # Match PMC counters by kernel name or dispatch_id
        matched_pmc = None
        for p in pmc_list:
            if (dispatch_id is not None and p["dispatch_id"] == dispatch_id) or (
                full_name and p["kernel_name"] and full_name[:40] in p["kernel_name"]
            ):
                matched_pmc = p
                break
        if matched_pmc and not meta.get("vgpr_count"):
            meta.setdefault("vgpr_count", matched_pmc.get("vgpr_count", 0))
            meta.setdefault("sgpr_count", matched_pmc.get("sgpr_count", 0))
            meta.setdefault("lds_size", matched_pmc.get("lds_size", 0))
            meta.setdefault("scratch_size", matched_pmc.get("scratch_size", 0))
            meta.setdefault("duration_ns", matched_pmc.get("duration_ns", 0))

        code_file = d / "code.json"
        has_snapshots = (d / "snapshots.json").is_file()
        items.append(
            {
                "key": d.name,
                "dir_path": str(d),
                "agent_id": agent_id,
                "dispatch_id": dispatch_id,
                "kernel_name": full_name,
                "short_name": _short_kernel_name(full_name),
                "gfxip": int(fn.get("gfxip") or 0),
                "gfxv": str(fn.get("gfxv") or ""),
                "wave_count": wave_count,
                "cycle_span": max(0, (max_end - min_begin))
                if min_begin is not None and max_end is not None
                else 0,
                "has_code": code_file.is_file(),
                "has_source_snapshots": has_snapshots,
                "has_pmc": matched_pmc is not None,
                "vgpr_count": meta.get("vgpr_count"),
                "sgpr_count": meta.get("sgpr_count"),
                "lds_size": meta.get("lds_size"),
                "scratch_size": meta.get("scratch_size"),
                "grid": meta.get("grid"),
                "workgroup": meta.get("workgroup"),
                "duration_ns": meta.get("duration_ns"),
                "mtime_ms": int(d.stat().st_mtime * 1000),
            }
        )

    items.sort(key=lambda x: (x["dispatch_id"] is None, x["dispatch_id"] or 0, x["key"]))
    return items


def _load_wave_tokens(
    wave_path: Path,
    code_by_line: dict[int, str],
) -> tuple[dict[str, Any], list[tuple[int, int, int, int, int]]]:
    raw = _safe_load_json(wave_path)
    if not isinstance(raw, dict) or not isinstance(raw.get("wave"), dict):
        return {}, []
    wv = raw["wave"]
    tokens: list[tuple[int, int, int, int, int]] = []
    for ins in wv.get("instructions") or []:
        if not isinstance(ins, list) or len(ins) < 5:
            continue
        clock = int(ins[0])
        raw_type = int(ins[1])
        stall = int(ins[2])
        cycles = max(stall, int(ins[3]))
        code_line = int(ins[4])
        inst_text = code_by_line.get(code_line, "")
        ttype = apply_custom_token_type(raw_type, inst_text)
        tokens.append((clock, ttype, stall, cycles, code_line))
    return wv, tokens


def _load_other_simd(
    dispatch_dir: Path,
    filenames_json: dict[str, Any],
) -> dict[int, list[tuple[int, int]]]:
    out: dict[int, list[tuple[int, int]]] = defaultdict(list)
    other_map = filenames_json.get("other_simd_filenames") or {}
    if not isinstance(other_map, dict):
        return out
    for se_str, entries in other_map.items():
        try:
            se = int(se_str)
        except ValueError:
            continue
        if not isinstance(entries, list):
            continue
        for entry in entries:
            fname = entry[0] if isinstance(entry, list) and entry else str(entry)
            data = _safe_load_json(dispatch_dir / fname)
            if not isinstance(data, dict):
                continue
            for item in data.get("instructions") or []:
                if isinstance(item, list) and len(item) >= 2:
                    t, dur = int(item[0]), int(item[1])
                    if dur > 0:
                        out[se].append((t, dur))
    return out


def _downsample_xy(
    times: list[int | float],
    vals: list[int | float],
    max_pts: int = 600,
) -> list[list[float]]:
    n = min(len(times), len(vals))
    if n == 0:
        return []
    if n <= max_pts:
        return [[float(times[i]), float(vals[i])] for i in range(n)]
    step = n / max_pts
    pts: list[list[float]] = []
    i = 0.0
    while int(i) < n:
        idx = int(i)
        pts.append([float(times[idx]), float(vals[idx])])
        i += step
    if pts[-1][0] != float(times[n - 1]):
        pts.append([float(times[n - 1]), float(vals[n - 1])])
    return pts


def _parse_occupancy(dispatch_dir: Path) -> dict[str, Any]:
    raw = _safe_load_json(dispatch_dir / "occupancy.json")
    if not isinstance(raw, dict):
        return {
            "by_se": {},
            "by_kernel": {},
            "peak_waves": 0,
            "traced_ses": [],
            "dispatches": {},
            "global_view": {"clock_min": 0, "clock_max": 0, "lanes": [], "tail_pct": 0.0},
        }

    dispatches: dict[str, str] = {}
    if isinstance(raw.get("dispatches"), dict):
        for k, v in raw["dispatches"].items():
            dispatches[str(k)] = _short_kernel_name(str(v or ""))

    by_se: dict[str, list[list[float]]] = {}
    by_kernel_events: dict[int, list[tuple[int, int]]] = defaultdict(list)
    peak_waves = 0

    # Pair start/end occupancy records to reconstruct RCV Global View across all SEs & CUs
    cu_waves: dict[tuple[int, int], list[list[int]]] = defaultdict(list)
    g_min: int | None = None
    g_max: int | None = None

    for se_key, arr in raw.items():
        if not se_key.isdigit() or not isinstance(arr, list) or not arr:
            continue
        se_num = int(se_key)
        events: list[tuple[int, int]] = []
        active_starts: dict[tuple[int, int, int], tuple[int, int]] = {}
        sorted_rows = sorted(
            (r for r in arr if isinstance(r, list) and len(r) >= 6),
            key=lambda r: int(r[0]),
        )
        for row in sorted_rows:
            t = int(row[0])
            cu = int(row[1])
            simd = int(row[2])
            wid = int(row[3])
            is_start = bool(int(row[4]))
            kid = int(row[5])
            delta = 1 if is_start else -1
            events.append((t, delta))
            by_kernel_events[kid].append((t, delta))

            g_min = t if g_min is None else min(g_min, t)
            g_max = t if g_max is None else max(g_max, t)
            slot_key = (cu, simd, wid)
            if is_start:
                active_starts[slot_key] = (t, kid)
            else:
                st = active_starts.pop(slot_key, None)
                if st is not None and t >= st[0]:
                    cu_waves[(se_num, cu)].append([st[0], t, simd, wid, st[1]])

        # Close any still-open waves at g_max
        for (cu, simd, wid), (st_t, kid) in active_starts.items():
            end_t = max(st_t + 1, g_max or st_t + 1)
            cu_waves[(se_num, cu)].append([st_t, end_t, simd, wid, kid])

        times: list[int] = []
        counts: list[int] = []
        cur = 0
        for t, d in events:
            cur = max(0, cur + d)
            if cur > peak_waves:
                peak_waves = cur
            if times and times[-1] == t:
                counts[-1] = cur
            else:
                times.append(t)
                counts.append(cur)
        by_se[f"SE{se_key}"] = _downsample_xy(times, counts, max_pts=500)

    by_kernel: dict[str, list[list[float]]] = {}
    for kid, evs in by_kernel_events.items():
        evs.sort(key=lambda x: x[0])
        times = []
        counts = []
        cur = 0
        for t, d in evs:
            cur = max(0, cur + d)
            if times and times[-1] == t:
                counts[-1] = cur
            else:
                times.append(t)
                counts.append(cur)
        label = dispatches.get(str(kid)) or f"Kernel {kid}"
        if label in by_kernel:
            label = f"{label} (#{kid})"
        by_kernel[label] = _downsample_xy(times, counts, max_pts=400)

    # Assemble Global View lanes (up to 48 CUs, capped cleanly for 60fps rendering)
    global_lanes: list[dict[str, Any]] = []
    cu_end_times: list[int] = []
    for (se_num, cu), wlist in sorted(cu_waves.items())[:48]:
        wlist.sort(key=lambda x: x[0])
        if wlist:
            cu_end_times.append(max(w[1] for w in wlist))
        global_lanes.append(
            {
                "se": se_num,
                "cu": cu,
                "label": f"SE{se_num} · CU{cu}",
                "wave_count": len(wlist),
                "waves": wlist[:1200],
            }
        )

    tail_pct = 0.0
    if g_min is not None and g_max is not None and g_max > g_min and len(cu_end_times) >= 2:
        cu_end_times.sort()
        median_end = cu_end_times[len(cu_end_times) // 2]
        tail_pct = round(max(0.0, (g_max - median_end) / (g_max - g_min)) * 100.0, 1)

    return {
        "by_se": by_se,
        "by_kernel": by_kernel,
        "peak_waves": peak_waves,
        "traced_ses": sorted(int(k[2:]) for k in by_se),
        "dispatches": dispatches,
        "global_view": {
            "clock_min": g_min or 0,
            "clock_max": g_max or 0,
            "cu_count": len(cu_waves),
            "tail_pct": tail_pct,
            "lanes": global_lanes,
        },
    }


def _parse_wave_states(dispatch_dir: Path) -> dict[str, list[list[float]]]:
    state_names = {1: "IDLE", 2: "EXEC", 3: "WAIT", 4: "STALL"}
    out: dict[str, list[list[float]]] = {}
    for st_id, name in state_names.items():
        raw = _safe_load_json(dispatch_dir / f"wstates{st_id}.json")
        if not isinstance(raw, dict):
            continue
        ts = raw.get("time") or []
        vs = raw.get("state") or []
        if isinstance(ts, list) and isinstance(vs, list) and len(ts) >= 2:
            out[name] = _downsample_xy(ts, vs, max_pts=500)
    return out


def _parse_source_ref(ref: str) -> tuple[str, int]:
    s = (ref or "").strip()
    if not s or ":" not in s:
        return "", 0
    file_part, line_part = s.rsplit(":", 1)
    try:
        return file_part.strip(), int(line_part.strip())
    except ValueError:
        return "", 0


def load_dispatch_overview(dispatch_dir: Path) -> dict[str, Any]:
    """Load and analyze a complete rocprofv3 ui_output_* dispatch directory (cached)."""
    dispatch_dir = Path(dispatch_dir).resolve()
    fn_path = dispatch_dir / "filenames.json"
    if not fn_path.is_file():
        raise FileNotFoundError(f"Not a rocprofv3 ATT ui_output directory: {dispatch_dir}")

    mtime = fn_path.stat().st_mtime
    cache_key = (str(dispatch_dir), mtime)
    with _CACHE_LOCK:
        cached = _OVERVIEW_CACHE.get(cache_key)
        if cached is not None:
            _OVERVIEW_CACHE.move_to_end(cache_key)
            return cached

    fn = _safe_load_json(fn_path) or {}
    gfxip = int(fn.get("gfxip") or 0)
    gfxv = str(fn.get("gfxv") or "")

    m = _DISPATCH_DIR_RE.search(dispatch_dir.name)
    agent_id = int(m.group(1)) if m else None
    dispatch_id = int(m.group(2)) if m else None
    rocpd, rocpd_syms = _read_rocpd_metadata(dispatch_dir.parent)
    pmc_all = _read_pmc_csv(dispatch_dir.parent)
    kernel_meta = dict(rocpd.get(dispatch_id or -1, {}))
    full_name = _infer_kernel_name(dispatch_dir, dispatch_id, rocpd)
    if not kernel_meta.get("vgpr_count"):
        sym_meta = _match_symbol_meta(full_name, rocpd_syms)
        for k, v in sym_meta.items():
            kernel_meta.setdefault(k, v)

    # Match PMC counters for this dispatch if available
    pmc_entry = None
    for p in pmc_all:
        if (dispatch_id is not None and p["dispatch_id"] == dispatch_id) or (
            full_name and p["kernel_name"] and full_name[:40] in p["kernel_name"]
        ):
            pmc_entry = p
            break
    if pmc_entry:
        for k in ("vgpr_count", "sgpr_count", "lds_size", "scratch_size", "duration_ns"):
            if not kernel_meta.get(k) and pmc_entry.get(k):
                kernel_meta[k] = pmc_entry[k]

    # Parse code.json
    code_raw = _safe_load_json(dispatch_dir / "code.json") or {}
    code_rows = code_raw.get("code") if isinstance(code_raw, dict) else []
    code_by_line: dict[int, str] = {}
    isa_lines: list[dict[str, Any]] = []
    for row in code_rows or []:
        if not isinstance(row, list) or len(row) < 10:
            continue
        inst = str(row[0] or "")
        line_num = int(row[2])
        source_ref = str(row[3] or "")
        codeobj = int(row[4] or 0)
        vaddr = int(row[5] or 0)
        hitcount = int(row[6] or 0)
        latency = int(row[7] or 0)
        stall = int(row[8] or 0)
        idle = int(row[9] or 0)
        code_by_line[line_num] = inst
        src_file, src_line = _parse_source_ref(source_ref)
        kind = classify_isa_mnemonic(inst)
        isa_lines.append(
            {
                "line": line_num,
                "inst": inst,
                "mnemonic": instruction_mnemonic(inst),
                "kind": kind,
                "codeobj": codeobj,
                "vaddr": f"0x{vaddr:x}" if vaddr else "",
                "source_ref": source_ref,
                "source_file": src_file,
                "source_line": src_line,
                "hitcount": hitcount,
                "latency": latency,
                "mean_latency": round(latency / hitcount, 2) if hitcount > 0 else 0.0,
                "stall": stall,
                "idle": idle,
                "hidden_idle": 0,
                "hidden_stall": 0,
                "hidden_issue": 0,
                "hidden_latency": 0,
                "nonhidden_latency": latency,
                "waitcnt_sources": [],
                "waited_by": [],
            }
        )

    # Wave hierarchy & Hidden Latency analysis per (SE, SIMD)
    wave_hierarchy: list[dict[str, Any]] = []
    other_simd_by_se = _load_other_simd(dispatch_dir, fn)
    hidden_by_line: dict[int, HiddenLatencyTotals] = defaultdict(HiddenLatencyTotals)
    first_wave_waitcnt: list[dict[str, Any]] = []
    global_begin: int | None = None
    global_end: int | None = None

    wf = fn.get("wave_filenames") or {}
    # Limit full-wave hidden-latency scan to 64 waves per (SE, SIMD) to stay sub-second
    for se_str in sorted(wf.keys(), key=lambda x: int(x) if x.isdigit() else 0):
        se = int(se_str)
        se_d = wf[se_str]
        if not isinstance(se_d, dict):
            continue
        for sm_str in sorted(se_d.keys(), key=lambda x: int(x) if x.isdigit() else 0):
            simd = int(sm_str)
            sm_d = se_d[sm_str]
            if not isinstance(sm_d, dict):
                continue
            simd_waves_for_hl: list[dict[str, Any]] = []
            slots_meta: list[dict[str, Any]] = []
            for sl_str in sorted(sm_d.keys(), key=lambda x: int(x) if x.isdigit() else 0):
                slot = int(sl_str)
                sl_d = sm_d[sl_str]
                if not isinstance(sl_d, dict):
                    continue
                wids_meta: list[dict[str, Any]] = []
                for wid_str in sorted(sl_d.keys(), key=lambda x: int(x) if x.isdigit() else 0):
                    wid = int(wid_str)
                    entry = sl_d[wid_str]
                    if not isinstance(entry, list) or len(entry) < 3:
                        continue
                    fname, w_begin, w_end = str(entry[0]), int(entry[1]), int(entry[2])
                    global_begin = w_begin if global_begin is None else min(global_begin, w_begin)
                    global_end = w_end if global_end is None else max(global_end, w_end)
                    wids_meta.append(
                        {
                            "wid": wid,
                            "file": fname,
                            "begin": w_begin,
                            "end": w_end,
                            "duration": max(0, w_end - w_begin),
                        }
                    )
                    if len(simd_waves_for_hl) < 64:
                        wv_raw, tokens = _load_wave_tokens(dispatch_dir / fname, code_by_line)
                        if tokens:
                            simd_waves_for_hl.append({"begin": w_begin, "tokens": tokens})
                            if not first_wave_waitcnt:
                                first_wave_waitcnt = build_waitcnt_dependencies(
                                    tokens, code_by_line, wv_raw.get("waitcnt")
                                )
                if wids_meta:
                    slots_meta.append({"slot": slot, "waves": wids_meta})
            if slots_meta:
                wave_hierarchy.append({"se": se, "simd": simd, "slots": slots_meta})

            # Run RCV Hidden Latency analysis on gfx10+ (or any architecture with waves)
            if simd_waves_for_hl:
                hl = compute_hidden_latency_for_simd(
                    simd_waves_for_hl,
                    other_simd_by_se.get(se),
                )
                for ln, tot in hl.items():
                    hidden_by_line[ln].add(tot)

    # Apply Hidden Latency & primary-wave waitcnt summary onto ISA rows
    wait_src_map: dict[int, list[int]] = {}
    waited_by_map: dict[int, list[int]] = defaultdict(list)
    for edge in first_wave_waitcnt:
        wl = edge["wait_line"]
        srcs = edge["sources"]
        wait_src_map[wl] = srcs
        for s in srcs:
            waited_by_map[s].append(wl)

    pipe_breakdown: dict[str, dict[str, int]] = defaultdict(
        lambda: {"hits": 0, "latency": 0, "nonhidden": 0, "stall": 0, "idle": 0}
    )
    total_cycles = 0
    total_nonhidden = 0
    total_hidden = 0
    total_stall = 0
    total_idle = 0
    total_hits = 0

    for row in isa_lines:
        ln = row["line"]
        hl = hidden_by_line.get(ln)
        if hl is not None and row["latency"] > 0:
            # Cap hidden latency to (latency + idle) so nonhidden never goes negative
            h_exec_stall = min(row["latency"], hl.stall + hl.issue)
            row["hidden_idle"] = min(row["idle"], hl.idle)
            row["hidden_stall"] = min(row["stall"], hl.stall)
            row["hidden_issue"] = max(0, h_exec_stall - row["hidden_stall"])
            row["hidden_latency"] = h_exec_stall
            row["nonhidden_latency"] = max(0, row["latency"] - h_exec_stall)
        row["waitcnt_sources"] = wait_src_map.get(ln, [])
        row["waited_by"] = sorted(set(waited_by_map.get(ln, [])))

        if row["hitcount"] > 0:
            k = row["kind"]
            pb = pipe_breakdown[k]
            pb["hits"] += row["hitcount"]
            pb["latency"] += row["latency"]
            pb["nonhidden"] += row["nonhidden_latency"]
            pb["stall"] += row["stall"]
            pb["idle"] += row["idle"]
            total_cycles += row["latency"]
            total_nonhidden += row["nonhidden_latency"]
            total_hidden += row["hidden_latency"]
            total_stall += row["stall"]
            total_idle += row["idle"]
            total_hits += row["hitcount"]

    # Source Snapshots correlation
    snap_raw = _safe_load_json(dispatch_dir / "snapshots.json")
    snap_map = _flatten_snapshots(snap_raw) if snap_raw else {}
    sources_out: dict[str, dict[str, Any]] = {}

    # Aggregate ISA stats per (source_file, source_line)
    src_agg: dict[str, dict[int, dict[str, Any]]] = defaultdict(
        lambda: defaultdict(
            lambda: {
                "hits": 0,
                "latency": 0,
                "nonhidden": 0,
                "hidden": 0,
                "stall": 0,
                "isa_lines": [],
            }
        )
    )
    for row in isa_lines:
        sf = row["source_file"]
        sl = row["source_line"]
        if sf and sl > 0:
            ag = src_agg[sf][sl]
            ag["hits"] += row["hitcount"]
            ag["latency"] += row["latency"]
            ag["nonhidden"] += row["nonhidden_latency"]
            ag["hidden"] += row["hidden_latency"]
            ag["stall"] += row["stall"]
            ag["isa_lines"].append(row["line"])

    all_src_files = list(dict.fromkeys([*snap_map.keys(), *src_agg.keys()]))
    for sf in all_src_files:
        text_lines: list[str] = []
        snap_name = snap_map.get(sf)
        if snap_name and (dispatch_dir / snap_name).is_file():
            try:
                text_lines = (
                    (dispatch_dir / snap_name)
                    .read_text(encoding="utf-8", errors="replace")
                    .splitlines()
                )
            except OSError:
                text_lines = []
        elif Path(sf).is_file():
            try:
                text_lines = Path(sf).read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                text_lines = []

        line_stats = src_agg.get(sf, {})
        max_ln = max(len(text_lines), max(line_stats.keys(), default=0))
        rendered_lines: list[dict[str, Any]] = []
        for idx in range(1, max_ln + 1):
            st = line_stats.get(idx)
            rendered_lines.append(
                {
                    "line": idx,
                    "text": text_lines[idx - 1] if idx <= len(text_lines) else "",
                    "hits": st["hits"] if st else 0,
                    "latency": st["latency"] if st else 0,
                    "nonhidden": st["nonhidden"] if st else 0,
                    "hidden": st["hidden"] if st else 0,
                    "stall": st["stall"] if st else 0,
                    "isa_lines": st["isa_lines"] if st else [],
                }
            )
        sources_out[sf] = {
            "path": sf,
            "name": sf.rsplit("/", 1)[-1],
            "has_text": bool(text_lines),
            "lines": rendered_lines,
        }

    # The UI opens the first source: put the kernel's own hottest file before library code.
    source_list = sorted(
        sources_out.values(),
        key=lambda s: (
            not s["has_text"],
            "site-packages" in s["path"] or s["path"].startswith("<"),
            -sum(st["nonhidden"] for st in src_agg.get(s["path"], {}).values()),
        ),
    )

    occupancy = _parse_occupancy(dispatch_dir)
    occupancy_limits = compute_occupancy_limits(gfxip, kernel_meta)
    wave_states = _parse_wave_states(dispatch_dir)
    hotspot = build_hotspot_histogram(isa_lines)
    flamegraph = build_flamegraph(isa_lines, sources_out, _short_kernel_name(full_name))
    diagnoses = build_microarch_diagnoses(
        gfxip=gfxip,
        isa_lines=isa_lines,
        pipe_breakdown=dict(pipe_breakdown),
        total_cycles=total_cycles,
        total_nonhidden=total_nonhidden,
        total_stall=total_stall,
        kernel_meta=kernel_meta,
        peak_waves=occupancy["peak_waves"],
    )

    wave_count = sum(len(sl["waves"]) for g in wave_hierarchy for sl in g["slots"])
    default_wave = None
    if wave_hierarchy and wave_hierarchy[0]["slots"] and wave_hierarchy[0]["slots"][0]["waves"]:
        g0 = wave_hierarchy[0]
        s0 = g0["slots"][0]
        w0 = s0["waves"][0]
        default_wave = {"se": g0["se"], "simd": g0["simd"], "slot": s0["slot"], "wid": w0["wid"]}

    # Derived PMC metrics when available
    pmc_out = None
    if pmc_entry and pmc_entry.get("counters"):
        c = pmc_entry["counters"]
        sq_waves = c.get("SQ_WAVES", 0.0)
        derived: dict[str, float] = {}
        if sq_waves > 0:
            if "SQ_INSTS_VALU" in c:
                derived["VALU_per_wave"] = round(c["SQ_INSTS_VALU"] / sq_waves, 2)
            if "SQ_INSTS_LDS" in c:
                derived["LDS_per_wave"] = round(c["SQ_INSTS_LDS"] / sq_waves, 2)
            if "SQ_INSTS_VMEM_RD" in c:
                derived["VMEM_RD_per_wave"] = round(c["SQ_INSTS_VMEM_RD"] / sq_waves, 2)
            if "SQ_INSTS_VMEM_WR" in c:
                derived["VMEM_WR_per_wave"] = round(c["SQ_INSTS_VMEM_WR"] / sq_waves, 2)
            if "SQ_INSTS_SALU" in c:
                derived["SALU_per_wave"] = round(c["SQ_INSTS_SALU"] / sq_waves, 2)
        pmc_out = {
            "raw": c,
            "derived": derived,
        }

    result = {
        "dispatch_key": dispatch_dir.name,
        "dir_path": str(dispatch_dir),
        "agent_id": agent_id,
        "dispatch_id": dispatch_id,
        "kernel_name": full_name,
        "short_name": _short_kernel_name(full_name),
        "gfxip": gfxip,
        "gfxv": gfxv,
        "kernel_meta": kernel_meta,
        "token_types": TOKEN_TYPES,
        "wave_state_types": WAVE_STATE_TYPES,
        "wave_hierarchy": wave_hierarchy,
        "default_wave": default_wave,
        "summary": {
            "wave_count": wave_count,
            "isa_line_count": len(isa_lines),
            "global_begin": global_begin or 0,
            "global_end": global_end or 0,
            "cycle_span": max(0, (global_end or 0) - (global_begin or 0)),
            "total_hits": total_hits,
            "total_cycles": total_cycles,
            "total_nonhidden": total_nonhidden,
            "total_hidden": total_hidden,
            "hidden_pct": round((total_hidden / max(total_cycles, 1)) * 100.0, 1),
            "total_stall": total_stall,
            "stall_pct": round((total_stall / max(total_cycles, 1)) * 100.0, 1),
            "total_idle": total_idle,
            "peak_waves": occupancy["peak_waves"],
            "traced_ses": occupancy["traced_ses"],
            "pipe_breakdown": dict(pipe_breakdown),
            "has_source_correlation": any(s["has_text"] for s in sources_out.values()),
            "waitcnt_edge_count": len(first_wave_waitcnt),
        },
        "diagnoses": diagnoses,
        "isa_lines": isa_lines,
        "sources": source_list,
        "hotspot": hotspot,
        "flamegraph": flamegraph,
        "occupancy": occupancy,
        "occupancy_limits": occupancy_limits,
        "wave_states": wave_states,
        "pmc": pmc_out,
    }

    with _CACHE_LOCK:
        _OVERVIEW_CACHE[cache_key] = result
        while len(_OVERVIEW_CACHE) > _OVERVIEW_CACHE_MAX:
            _OVERVIEW_CACHE.popitem(last=False)

    return result


def _blocked_on(instruction: str) -> str:
    mnemonic = instruction_mnemonic(instruction)
    if mnemonic.startswith("s_barrier"):
        return "barrier"
    return "wait" if mnemonic.startswith("s_wait") else "issue"


def _wave_time_mix(
    dispatch_dir: Path,
    entries: list[tuple[int, int, int, str, int]],
    code_by_line: dict[int, str],
) -> dict[str, float]:
    kind_by_line = {ln: _blocked_on(inst) for ln, inst in code_by_line.items()}
    totals = {"issue": 0, "wait": 0, "barrier": 0}
    life = 0
    for begin, _slot, _wid, fname, end in entries:
        life += end - begin
        _raw, tokens = _load_wave_tokens(dispatch_dir / fname, code_by_line)
        for _clk, _ttype, stall, cyc, ln in tokens:
            kind = kind_by_line.get(ln, "issue")
            # Waiting instructions do no work, so all of their cycles count as waiting.
            totals[kind] += stall if kind == "issue" else max(stall, cyc)
    n = max(1, len(entries))
    mix = {k: v / n for k, v in totals.items()}
    mix["life"] = life / n
    mix["other"] = max(0.0, mix["life"] - sum(totals.values()) / n)
    return {k: round(v, 1) for k, v in mix.items()}


def load_dispatch_wave(
    dispatch_dir: Path,
    *,
    se: int,
    simd: int,
    slot: int,
    wid: int,
    max_tokens_per_wave: int = 24000,
    max_waves: int = 96,
    with_time_mix: bool = False,
) -> dict[str, Any]:
    """Load target wave + earliest sibling waves on (SE, SIMD) for the wave canvas.

    ``with_time_mix`` also reads every wave of the SIMD, not only the drawn ones, and
    returns the average wave lifetime split by what the wave was blocked on.
    """
    dispatch_dir = Path(dispatch_dir).resolve()
    fn = _safe_load_json(dispatch_dir / "filenames.json")
    if not isinstance(fn, dict):
        raise FileNotFoundError(f"Missing filenames.json in {dispatch_dir}")

    code_raw = _safe_load_json(dispatch_dir / "code.json") or {}
    code_by_line: dict[int, str] = {}
    for row in code_raw.get("code") or []:
        if isinstance(row, list) and len(row) >= 3:
            code_by_line[int(row[2])] = str(row[0] or "")

    wf = fn.get("wave_filenames") or {}
    sm_d = (wf.get(str(se)) or {}).get(str(simd))
    if not isinstance(sm_d, dict):
        raise FileNotFoundError(f"No waves found for SE={se}, SIMD={simd}")

    lanes: list[dict[str, Any]] = []
    target_waitcnt: list[dict[str, Any]] = []
    target_line_iters: dict[int, list[list[int]]] = defaultdict(list)
    cu_id = -1
    min_clock: int | None = None
    max_clock: int | None = None
    target_begin = 0
    target_end = 0

    # Pick siblings by start time, not slot order: filling the cap slot by slot let
    # Slot 0 use all of it and hid every other slot that ran at the same time.
    entries: list[tuple[int, int, int, str, int]] = []
    for sl_str, sl_d in sm_d.items():
        if not sl_str.isdigit() or not isinstance(sl_d, dict):
            continue
        for wid_str, entry in sl_d.items():
            if wid_str.isdigit() and isinstance(entry, list) and len(entry) >= 3:
                entries.append(
                    (int(entry[1]), int(sl_str), int(wid_str), str(entry[0]), int(entry[2]))
                )
    entries.sort()
    target_entry = [e for e in entries if e[1] == slot and e[2] == wid]
    siblings = [e for e in entries if e[1] != slot or e[2] != wid]
    chosen = target_entry + siblings[: max(0, max_waves - len(target_entry))]
    waves_omitted = len(entries) - len(chosen)
    # Up to this clock the view is complete; later it misses the omitted waves.
    clock_covered = siblings[len(chosen) - len(target_entry)][0] if waves_omitted else None

    for w_begin, cur_slot, cur_wid, fname, w_end in sorted(chosen):
        is_target = cur_slot == slot and cur_wid == wid
        wv_raw, tokens = _load_wave_tokens(dispatch_dir / fname, code_by_line)
        if cu_id < 0 and "cu" in wv_raw:
            cu_id = int(wv_raw["cu"])
        if is_target:
            target_begin = w_begin
            target_end = w_end
            target_waitcnt = build_waitcnt_dependencies(tokens, code_by_line, wv_raw.get("waitcnt"))

        # Attach per-line loop iteration index to every token
        iter_counter: dict[int, int] = defaultdict(int)
        packed_tokens: list[list[int]] = []
        stride = (
            max(1, len(tokens) // max_tokens_per_wave) if len(tokens) > max_tokens_per_wave else 1
        )
        for idx, (clk, ttype, stall, cyc, ln) in enumerate(tokens):
            it = iter_counter[ln]
            iter_counter[ln] = it + 1
            if is_target and len(target_line_iters[ln]) < 256:
                target_line_iters[ln].append([clk, cyc, stall])
            if stride == 1 or idx % stride == 0:
                packed_tokens.append([clk, ttype, stall, cyc, ln, it])

        # Pack wave state timeline [[state, duration], ...]
        raw_tl = wv_raw.get("timeline") or []
        packed_tl: list[list[int]] = []
        tl_clk = w_begin
        for pair in raw_tl[:8000]:
            if isinstance(pair, list) and len(pair) >= 2:
                st, dur = int(pair[0]), int(pair[1])
                packed_tl.append([tl_clk, dur, st])
                tl_clk += dur

        min_clock = w_begin if min_clock is None else min(min_clock, w_begin)
        max_clock = w_end if max_clock is None else max(max_clock, w_end)

        lanes.append(
            {
                "se": se,
                "simd": simd,
                "slot": cur_slot,
                "wid": cur_wid,
                "cu": int(wv_raw.get("cu", cu_id)),
                "is_target": is_target,
                "label": f"SIMD{simd} · Slot {cur_slot} (W{cur_wid})",
                "begin": w_begin,
                "end": w_end,
                "total_tokens": len(tokens),
                "sampled_stride": stride,
                "tokens": packed_tokens,
                "states": packed_tl,
            }
        )

    # Sort target wave to top or preserve slot order (preserve slot order so CU view is clean)
    lanes.sort(key=lambda x: (x["slot"], x["wid"]))

    # Pipe-aggregated Utilization view across the (SE, SIMD) waves (excluding IMMED/NONE)
    pipe_buckets: dict[str, list[list[int]]] = {
        "MATRIX": [],
        "VALU": [],
        "VMEM": [],
        "LDS": [],
        "FLAT": [],
        "SALU": [],
        "SMEM": [],
        "CTRL": [],
    }
    for lane in lanes:
        for clk, ttype, stall, cyc, ln, _it in lane["tokens"]:
            tname = TOKEN_NAME_BY_ID.get(ttype, "NONE")
            if tname in ("NONE", "IMMED"):
                continue
            exec_start = clk + stall
            exec_dur = max(1, cyc - stall)
            if tname in pipe_buckets:
                pipe_buckets[tname].append([exec_start, ttype, 0, exec_dur, ln, lane["slot"]])
            else:
                pipe_buckets["CTRL"].append([exec_start, ttype, 0, exec_dur, ln, lane["slot"]])

    util_lanes = [
        {"name": pname, "tokens": toks[:18000]} for pname, toks in pipe_buckets.items() if toks
    ]

    return {
        "se": se,
        "simd": simd,
        "cu": cu_id,
        "target": {
            "se": se,
            "simd": simd,
            "slot": slot,
            "wid": wid,
            "begin": target_begin,
            "end": target_end,
        },
        "clock_min": min_clock or 0,
        "clock_max": max_clock or 0,
        "lanes": lanes,
        "waves_total": len(entries),
        "waves_omitted": waves_omitted,
        "clock_covered": clock_covered,
        "time_mix": (
            _wave_time_mix(dispatch_dir, entries, code_by_line) if with_time_mix else None
        ),
        "util_lanes": util_lanes,
        "waitcnt": target_waitcnt,
        "line_iterations": {str(k): v for k, v in target_line_iters.items()},
    }
