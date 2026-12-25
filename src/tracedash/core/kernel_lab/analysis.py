"""ROCm ATT / SQTT microarchitectural analyzers ported from ROCprof Compute Viewer.

Implements:
- RCV instruction mnemonic classification (instruction_style.cpp parity)
- Custom token upgrading for matrix ops (v_wmma_*/v_mfma_* -> MATRIX pipe)
- gfx10+ / RDNA Hidden Latency analysis (hidden_latency.cpp exact interval union)
- Waitcnt memory-dependency extraction (precomputed JSON + waitcnt_gfx10 fallback)
- Latency Hotspot histogram & Source/Pipe Flamegraph rollup
- Automated RDNA / CDNA microarchitecture bottleneck diagnosis
"""

from __future__ import annotations

import bisect
import re
from collections import defaultdict
from dataclasses import dataclass
from typing import Any

# Enum order follows ROCm/rocprof-compute-viewer src/config/config.cpp TokenColors();
# colors are ours: greens compute, blues memory, pink LDS, greys control flow.
TOKEN_TYPES: list[dict[str, Any]] = [
    {"id": 0, "name": "NONE", "color": "#64748b", "pipe": "other"},
    {"id": 1, "name": "SMEM", "color": "#06b6d4", "pipe": "scalar"},
    {"id": 2, "name": "SALU", "color": "#a3e635", "pipe": "scalar"},
    {"id": 3, "name": "VMEM", "color": "#3b82f6", "pipe": "vmem"},
    {"id": 4, "name": "FLAT", "color": "#7dd3fc", "pipe": "vmem"},
    {"id": 5, "name": "LDS", "color": "#ec4899", "pipe": "vmem"},
    {"id": 6, "name": "VALU", "color": "#22c55e", "pipe": "valu"},
    {"id": 7, "name": "JUMP", "color": "#94a3b8", "pipe": "other"},
    {"id": 8, "name": "NEXT", "color": "#64748b", "pipe": "other"},
    {"id": 9, "name": "IMMED", "color": "#64748b", "pipe": "other"},
    {"id": 10, "name": "TRAP", "color": "#b91c1c", "pipe": "other"},
    {"id": 11, "name": "MSG", "color": "#94a3b8", "pipe": "other"},
    {"id": 12, "name": "BVH", "color": "#f43f5e", "pipe": "vmem"},
    {"id": 13, "name": "MATRIX", "color": "#0f766e", "pipe": "matrix"},
]

TOKEN_NAME_BY_ID: dict[int, str] = {t["id"]: t["name"] for t in TOKEN_TYPES}
TOKEN_ID_NONE = 0
TOKEN_ID_SMEM = 1
TOKEN_ID_SALU = 2
TOKEN_ID_VMEM = 3
TOKEN_ID_FLAT = 4
TOKEN_ID_LDS = 5
TOKEN_ID_VALU = 6
TOKEN_ID_JUMP = 7
TOKEN_ID_NEXT = 8
TOKEN_ID_IMMED = 9
TOKEN_ID_TRAP = 10
TOKEN_ID_MSG = 11
TOKEN_ID_BVH = 12
TOKEN_ID_MATRIX = 13

WAVE_STATE_TYPES: list[dict[str, Any]] = [
    {"id": 0, "name": "NONE", "color": "#94a3b8"},
    {"id": 1, "name": "IDLE", "color": "#64748b"},
    {"id": 2, "name": "EXEC", "color": "#22c55e"},
    {"id": 3, "name": "WAIT", "color": "#f59e0b"},
    {"id": 4, "name": "STALL", "color": "#ef4444"},
]

_MATRIX_PREFIXES = ("v_wmma", "v_swmma", "v_mfma", "v_smfma")
_SKIP_PREFIXES = ("s_wait_dep", "s_wait_alu", "s_set_vgpr", "s_delay", "buffer_nop")
_BRANCH_PREFIXES = (
    "s_branch",
    "s_cbranch",
    "s_call",
    "s_setpc",
    "s_swappc",
    "s_set_pc",
    "s_swap_pc",
    "s_rfe",
)
_CONTROL_PREFIXES = ("s_ttrace", "s_endpgm", "s_sendmsg", "s_trap", "s_sethalt", "s_setkill")
_WAIT_PREFIXES = (
    "s_wait",
    "s_barrie",
    "s_nop",
    "s_sleep",
    "s_wakeup",
    "s_clause",
    "s_setprio",
    "s_set_inst",
    "s_inst_prefetch",
    "s_version",
    "s_icache_inv",
    "s_dcache_inv",
    "s_incperflvl",
    "s_decperflvl",
    "s_setvskip",
    "s_monitor",
)
_SMEM_PREFIXES = (
    "s_load",
    "s_buffer",
    "s_atomic",
    "s_atc",
    "s_store",
    "s_dcache",
    "s_memrealtime",
    "s_prefetch",
)
_VMEM_PREFIXES = (
    "flat_",
    "global_",
    "tbuffer_",
    "cluster_",
    "tensor_",
    "dds_",
    "buffer_l",
    "buffer_s",
    "buffer_a",
    "buffer_g",
    "buffer_i",
    "buffer_w",
    "buffer_p",
    "buffer_d",
    "image_bvh",
    "image_l",
    "image_s",
    "image_a",
    "image_m",
    "image_g",
)


def is_isa_label(instruction: str) -> bool:
    s = instruction.strip()
    if not s or s.startswith(";") or s.startswith("//"):
        return False
    # Label lines end with ':' and have no whitespace before ':'
    first = s.split()[0]
    return first.endswith(":")


def instruction_mnemonic(instruction: str) -> str:
    s = instruction.strip()
    if not s or s.startswith(";") or s.startswith("//") or is_isa_label(s):
        return ""
    return s.split(None, 1)[0]


def classify_isa_mnemonic(instruction: str) -> str:
    """Port of RCV Isa::classifyInstruction()."""
    s = instruction.strip()
    if not s or s.startswith(";") or s.startswith("//"):
        return "comment"
    if is_isa_label(s):
        return "label"
    opcode = instruction_mnemonic(s)
    if not opcode:
        return "other"
    if opcode.startswith(_SKIP_PREFIXES):
        return "other"
    if opcode.startswith(_MATRIX_PREFIXES):
        return "matrix"
    if opcode.startswith("v_"):
        return "vector"
    if opcode.startswith("s_"):
        if opcode.startswith(_BRANCH_PREFIXES):
            return "branch"
        if opcode.startswith(_CONTROL_PREFIXES):
            return "control"
        if opcode.startswith("s_setprio_inc"):
            return "scalar_alu"
        if opcode.startswith(_WAIT_PREFIXES):
            return "wait"
        if opcode.startswith("s_scratch"):
            return "scratch"
        if opcode.startswith(_SMEM_PREFIXES):
            return "scalar_memory"
        return "scalar_alu"
    if opcode.startswith("scratch_"):
        return "scratch"
    if opcode.startswith(_VMEM_PREFIXES):
        return "memory"
    if opcode.startswith(("ds_", "lds_")):
        return "lds"
    return "other"


def apply_custom_token_type(token_type: int, instruction: str) -> int:
    """Upgrade matrix instructions (v_wmma*/v_mfma*) to MATRIX token type (13)."""
    opcode = instruction_mnemonic(instruction)
    if opcode.startswith(_MATRIX_PREFIXES):
        return TOKEN_ID_MATRIX
    return token_type


# ---------------------------------------------------------------------------
# Hidden Latency Analysis (exact port of src/analysis/hidden_latency.cpp)
# ---------------------------------------------------------------------------


@dataclass
class HiddenLatencyTotals:
    idle: int = 0
    stall: int = 0
    issue: int = 0

    @property
    def total(self) -> int:
        return self.idle + self.stall + self.issue

    def add(self, other: HiddenLatencyTotals) -> None:
        self.idle += other.idle
        self.stall += other.stall
        self.issue += other.issue


def _compute_util(intervals: list[tuple[int, int]]) -> tuple[list[int], list[int]]:
    """Merge sorted (start, duration) intervals into parallel (starts, ends) arrays.

    Matches RCV compute_util(): adjacent/overlapping busy durations coalesce cleanly
    and are stored as disjoint sorted intervals for O(log N) intersection lookup.
    """
    if not intervals:
        return [], []
    intervals.sort(key=lambda x: x[0])
    merged_starts: list[int] = [intervals[0][0]]
    merged_ends: list[int] = [intervals[0][0] + max(0, intervals[0][1])]
    for start, dur in intervals[1:]:
        if dur <= 0:
            continue
        if start > merged_ends[-1]:
            merged_starts.append(start)
            merged_ends.append(start + dur)
        else:
            # RCV accumulates overlapped durations into out.back().cycles
            merged_ends[-1] += dur
    return merged_starts, merged_ends


def _compute_union(
    a: tuple[list[int], list[int]],
    b: tuple[list[int], list[int]],
) -> tuple[list[int], list[int]]:
    sa, ea = a
    sb, eb = b
    if not sa:
        return list(sb), list(eb)
    if not sb:
        return list(sa), list(ea)
    out_s: list[int] = []
    out_e: list[int] = []
    ia = ib = 0
    na, nb = len(sa), len(sb)
    while ia < na or ib < nb:
        if ib >= nb or (ia < na and sa[ia] <= sb[ib]):
            s, e = sa[ia], ea[ia]
            ia += 1
        else:
            s, e = sb[ib], eb[ib]
            ib += 1
        if e <= s:
            continue
        if not out_s or s > out_e[-1]:
            out_s.append(s)
            out_e.append(e)
        elif e > out_e[-1]:
            out_e[-1] = e
    return out_s, out_e


def _compute_intersection(
    starts: list[int],
    ends: list[int],
    q_start: int,
    q_dur: int,
) -> int:
    if q_dur <= 0 or not starts:
        return 0
    q_end = q_start + q_dur
    # First interval whose end > q_start
    idx = bisect.bisect_right(ends, q_start)
    total = 0
    n = len(starts)
    while idx < n and starts[idx] < q_end:
        ov_start = q_start if q_start > starts[idx] else starts[idx]
        ov_end = q_end if q_end < ends[idx] else ends[idx]
        if ov_end > ov_start:
            total += ov_end - ov_start
        idx += 1
    return total


def _compute_token_hidden(
    union_pair: tuple[list[int], list[int]],
    last_time: int,
    clock: int,
    stall: int,
    cycles: int,
) -> HiddenLatencyTotals:
    starts, ends = union_pair
    h_idle = _compute_intersection(starts, ends, last_time, max(0, clock - last_time))
    h_stall = _compute_intersection(starts, ends, clock, max(0, stall))
    h_issue = _compute_intersection(starts, ends, clock + stall, max(0, cycles - stall))
    return HiddenLatencyTotals(idle=h_idle, stall=h_stall, issue=h_issue)


def compute_hidden_latency_for_simd(
    waves: list[dict[str, Any]],
    other_simd_intervals: list[tuple[int, int]] | None = None,
) -> dict[int, HiddenLatencyTotals]:
    """Compute per-code-line HiddenLatencyTotals across all waves on one (SE, SIMD).

    Each wave dict has:
      - begin: int
      - tokens: list of (clock, token_type, stall, cycles, code_line)
    Priority order (exact RCV gfx10+):
      WMMA > VALU > VMEM/LDS/FLAT > SALU/SMEM > Others
    """
    wmma_raw: list[tuple[int, int]] = []
    valu_raw: list[tuple[int, int]] = []
    vmem_raw: list[tuple[int, int]] = []
    scal_raw: list[tuple[int, int]] = []

    for wv in waves:
        for clock, ttype, stall, cycles, _line in wv["tokens"]:
            exec_start = clock + stall
            exec_dur = cycles - stall
            if exec_dur <= 0:
                continue
            if ttype == TOKEN_ID_MATRIX:
                wmma_raw.append((exec_start, exec_dur))
                valu_raw.append((exec_start, (3 * exec_dur) // 4))
            elif ttype == TOKEN_ID_VALU:
                valu_raw.append((exec_start, exec_dur))
            elif ttype in (TOKEN_ID_LDS, TOKEN_ID_VMEM, TOKEN_ID_FLAT, TOKEN_ID_BVH):
                vmem_raw.append((exec_start, exec_dur))
            elif ttype in (TOKEN_ID_SALU, TOKEN_ID_SMEM):
                scal_raw.append((exec_start, exec_dur))

    if other_simd_intervals:
        for t, dur in other_simd_intervals:
            if dur > 0:
                vmem_raw.append((t, dur))

    wmma = _compute_util(wmma_raw)
    valu = _compute_util(valu_raw)
    vmem = _compute_util(vmem_raw)
    scal = _compute_util(scal_raw)

    math_union = _compute_union(valu, wmma)
    vector_union = _compute_union(math_union, vmem)
    all_union = _compute_union(vector_union, scal)

    line_hidden: dict[int, HiddenLatencyTotals] = defaultdict(HiddenLatencyTotals)

    for wv in waves:
        last_time = int(wv["begin"])
        for clock, ttype, stall, cycles, code_line in wv["tokens"]:
            if ttype == TOKEN_ID_MATRIX:
                vh = _compute_token_hidden(valu, last_time, clock, stall, cycles)
                wh = _compute_token_hidden(wmma, last_time, clock, stall, cycles)
                vh.issue = 0
                wh.issue = 0
                hidden = vh if vh.total > wh.total else wh
            elif ttype == TOKEN_ID_VALU:
                vh = _compute_token_hidden(valu, last_time, clock, stall, cycles)
                wh = _compute_token_hidden(wmma, last_time, clock, stall, cycles)
                vh.issue = 0
                hidden = vh if vh.total > wh.total else wh
            elif ttype in (TOKEN_ID_LDS, TOKEN_ID_VMEM, TOKEN_ID_FLAT, TOKEN_ID_BVH):
                mh = _compute_token_hidden(math_union, last_time, clock, stall, cycles)
                vmh = _compute_token_hidden(vmem, last_time, clock, stall, cycles)
                vmh.issue = 0
                hidden = mh if mh.total > vmh.total else vmh
            elif ttype in (TOKEN_ID_SALU, TOKEN_ID_SMEM):
                vech = _compute_token_hidden(vector_union, last_time, clock, stall, cycles)
                sch = _compute_token_hidden(scal, last_time, clock, stall, cycles)
                sch.issue = 0
                hidden = vech if vech.total > sch.total else sch
            else:
                hidden = _compute_token_hidden(all_union, last_time, clock, stall, cycles)

            if code_line >= 0:
                line_hidden[code_line].add(hidden)
            last_time = clock + cycles

    return dict(line_hidden)


# ---------------------------------------------------------------------------
# Waitcnt Dependency Analysis (precomputed JSON + waitcnt_gfx10 fallback)
# ---------------------------------------------------------------------------

_WAITCNT_ARG_RE = re.compile(r"(lgkmcnt|vmcnt|vscnt)\s*\(\s*(0x[0-9a-fA-F]+|\d+)\s*\)")


class _MemCounter:
    def __init__(self, name: str) -> None:
        self.name = name
        self.parallel = False
        self.queue: list[int] = []

    def handle_wait(self, inst: str, flat_list: list[int]) -> list[int]:
        wait_n = 0
        for m in _WAITCNT_ARG_RE.finditer(inst):
            if m.group(1) == self.name:
                raw = m.group(2)
                wait_n = int(raw, 16) if raw.startswith("0x") else int(raw)
                break
        if wait_n == 0:
            self.parallel = False
        if not self.parallel:
            ret = list(flat_list)
            flat_list.clear()
            offset = max(0, min(len(self.queue) - wait_n, len(self.queue)))
            ret.extend(self.queue[:offset])
            del self.queue[:offset]
            return ret
        return []


def build_waitcnt_dependencies(
    tokens: list[tuple[int, int, int, int, int]],
    code_by_line: dict[int, str],
    precomputed: list[Any] | None = None,
) -> list[dict[str, Any]]:
    """Return deduplicated waitcnt edges: [{'wait_line': int, 'sources': [int, ...]}]."""
    merged: dict[int, set[int]] = defaultdict(set)

    if precomputed:
        for entry in precomputed:
            if not isinstance(entry, list) or len(entry) < 2:
                continue
            wait_line = int(entry[0])
            srcs = entry[1] if isinstance(entry[1], list) else []
            for item in srcs:
                src_line = int(item[0]) if isinstance(item, list) and item else int(item)
                if src_line != wait_line:
                    merged[wait_line].add(src_line)
    else:
        lgkm = _MemCounter("lgkmcnt")
        vmcnt = _MemCounter("vmcnt")
        vscnt = _MemCounter("vscnt")
        flat_load: list[int] = []
        flat_stor: list[int] = []

        for _clock, _ttype, _stall, _cycles, line_num in tokens:
            inst = code_by_line.get(line_num, "").strip()
            if not inst:
                continue
            if inst.startswith("s_wait"):
                if "s_wait_alu" in inst:
                    continue
                if "vscnt" in inst:
                    for s in vscnt.handle_wait(inst, flat_stor):
                        if s != line_num:
                            merged[line_num].add(s)
                if "vmcnt" in inst:
                    for s in vmcnt.handle_wait(inst, flat_load):
                        if s != line_num:
                            merged[line_num].add(s)
                if "lgkm" in inst:
                    for s in lgkm.handle_wait(inst, flat_load):
                        if s != line_num:
                            merged[line_num].add(s)
                    if flat_stor:
                        for s in lgkm.handle_wait(inst, flat_stor):
                            if s != line_num:
                                merged[line_num].add(s)
            elif inst.startswith("v_"):
                continue
            elif inst.startswith("s_"):
                if inst.startswith(("s_load", "s_store", "s_buffer_load")):
                    lgkm.parallel = True
                    lgkm.queue.append(line_num)
                elif inst.startswith("s_sendmsg_rtn"):
                    lgkm.queue.extend([line_num, line_num])
                elif inst.startswith("s_sendmsg"):
                    lgkm.queue.append(line_num)
            elif inst.startswith("ds_"):
                lgkm.queue.append(line_num)
            elif inst.startswith(("global_", "buffer_", "scratch_")):
                if "store" in inst:
                    vscnt.queue.append(line_num)
                else:
                    vmcnt.queue.append(line_num)
            elif inst.startswith("flat_"):
                lgkm.parallel = True
                if "store" in inst:
                    vscnt.parallel = True
                    flat_stor.append(line_num)
                else:
                    vmcnt.parallel = True
                    flat_load.append(line_num)

    result = [
        {"wait_line": wl, "sources": sorted(srcs)} for wl, srcs in sorted(merged.items()) if srcs
    ]
    return result


# ---------------------------------------------------------------------------
# Hotspot Histogram & Flamegraph Rollup
# ---------------------------------------------------------------------------


def build_hotspot_histogram(
    isa_lines: list[dict[str, Any]],
    *,
    num_bins: int = 24,
) -> dict[str, Any]:
    """Compute instruction latency histogram bins for both Total and Nonhidden modes."""
    active = [r for r in isa_lines if r["hitcount"] > 0 and r["latency"] > 0]
    if not active:
        return {"bins_total": [], "bins_nonhidden": []}

    def _make_bins(key: str) -> list[dict[str, Any]]:
        vals = [int(r[key]) for r in active if int(r[key]) > 0]
        if not vals:
            return []
        max_v = max(vals)
        min_v = min(vals)
        if max_v == min_v:
            return [
                {
                    "min_cycles": min_v,
                    "max_cycles": max_v,
                    "label": f"{min_v}",
                    "total_cycles": sum(vals),
                    "inst_count": len(vals),
                    "first_line": active[0]["line"],
                    "last_line": active[-1]["line"],
                }
            ]
        span = max_v - min_v
        nb = max(4, min(num_bins, len(vals)))
        step = max(1.0, span / nb)
        buckets: list[dict[str, Any]] = [
            {
                "min_cycles": int(min_v + i * step),
                "max_cycles": int(min_v + (i + 1) * step),
                "total_cycles": 0,
                "inst_count": 0,
                "first_line": None,
                "last_line": None,
            }
            for i in range(nb)
        ]
        for r in active:
            v = int(r[key])
            if v <= 0:
                continue
            idx = min(nb - 1, int((v - min_v) / step))
            b = buckets[idx]
            b["total_cycles"] += v
            b["inst_count"] += 1
            if b["first_line"] is None:
                b["first_line"] = r["line"]
            b["last_line"] = r["line"]
        out: list[dict[str, Any]] = []
        for b in buckets:
            if b["inst_count"] > 0:
                b["label"] = (
                    f"{b['min_cycles']}–{b['max_cycles']}"
                    if b["max_cycles"] > b["min_cycles"]
                    else str(b["min_cycles"])
                )
                out.append(b)
        return out

    return {
        "bins_total": _make_bins("latency"),
        "bins_nonhidden": _make_bins("nonhidden_latency"),
    }


def build_flamegraph(
    isa_lines: list[dict[str, Any]],
    sources_map: dict[str, dict[str, Any]],
    kernel_name: str,
) -> dict[str, Any]:
    """Build Source->Line->ISA (or Pipe->Mnemonic->ISA) flamegraph tree with both weights."""
    active = [r for r in isa_lines if r["hitcount"] > 0 and r["latency"] > 0]
    has_source = any(bool(r.get("source_file")) for r in active)

    root: dict[str, Any] = {
        "name": kernel_name or "Kernel",
        "kind": "root",
        "total": 0,
        "nonhidden": 0,
        "hidden": 0,
        "stall": 0,
        "hits": 0,
        "children": [],
    }

    if has_source:
        by_file: dict[str, dict[int, list[dict[str, Any]]]] = defaultdict(lambda: defaultdict(list))
        for r in active:
            sf = r.get("source_file") or "<unattributed>"
            sl = int(r.get("source_line") or 0)
            by_file[sf][sl].append(r)

        for sf, line_groups in by_file.items():
            file_node: dict[str, Any] = {
                "name": sf.rsplit("/", 1)[-1],
                "full_path": sf,
                "kind": "file",
                "total": 0,
                "nonhidden": 0,
                "hidden": 0,
                "stall": 0,
                "hits": 0,
                "children": [],
            }
            src_lines = (sources_map.get(sf) or {}).get("lines") or []
            for sl, rows in line_groups.items():
                code_snippet = ""
                if 1 <= sl <= len(src_lines):
                    code_snippet = src_lines[sl - 1].get("text", "").strip()[:72]
                line_label = f"L{sl}: {code_snippet}" if sl > 0 else "Unmapped ISA"
                line_node: dict[str, Any] = {
                    "name": line_label,
                    "source_file": sf,
                    "source_line": sl,
                    "kind": "source_line",
                    "total": 0,
                    "nonhidden": 0,
                    "hidden": 0,
                    "stall": 0,
                    "hits": 0,
                    "children": [],
                }
                sorted_rows = sorted(rows, key=lambda x: x["latency"], reverse=True)
                for r in sorted_rows[:40]:
                    isa_node = {
                        "name": f"#{r['line']} {r['inst'][:56]}",
                        "line": r["line"],
                        "kind": r["kind"],
                        "total": int(r["latency"]),
                        "nonhidden": int(r["nonhidden_latency"]),
                        "hidden": int(r["hidden_latency"]),
                        "stall": int(r["stall"]),
                        "hits": int(r["hitcount"]),
                        "children": [],
                    }
                    line_node["children"].append(isa_node)
                if len(sorted_rows) > 40:
                    rest = sorted_rows[40:]
                    line_node["children"].append(
                        {
                            "name": f"+{len(rest)} more ISA lines",
                            "kind": "other",
                            "total": sum(int(r["latency"]) for r in rest),
                            "nonhidden": sum(int(r["nonhidden_latency"]) for r in rest),
                            "hidden": sum(int(r["hidden_latency"]) for r in rest),
                            "stall": sum(int(r["stall"]) for r in rest),
                            "hits": sum(int(r["hitcount"]) for r in rest),
                            "children": [],
                        }
                    )
                line_node["total"] = sum(int(r["latency"]) for r in sorted_rows)
                line_node["nonhidden"] = sum(int(r["nonhidden_latency"]) for r in sorted_rows)
                line_node["hidden"] = sum(int(r["hidden_latency"]) for r in sorted_rows)
                line_node["stall"] = sum(int(r["stall"]) for r in sorted_rows)
                line_node["hits"] = sum(int(r["hitcount"]) for r in sorted_rows)
                file_node["children"].append(line_node)
                file_node["total"] += line_node["total"]
                file_node["nonhidden"] += line_node["nonhidden"]
                file_node["hidden"] += line_node["hidden"]
                file_node["stall"] += line_node["stall"]
                file_node["hits"] += line_node["hits"]
            file_node["children"].sort(key=lambda x: x["total"], reverse=True)
            root["children"].append(file_node)
            root["total"] += file_node["total"]
            root["nonhidden"] += file_node["nonhidden"]
            root["hidden"] += file_node["hidden"]
            root["stall"] += file_node["stall"]
            root["hits"] += file_node["hits"]
    else:
        by_kind: dict[str, dict[str, list[dict[str, Any]]]] = defaultdict(lambda: defaultdict(list))
        for r in active:
            k = r.get("kind") or "other"
            op = r.get("mnemonic") or "other"
            by_kind[k][op].append(r)

        for k, op_groups in by_kind.items():
            kind_node: dict[str, Any] = {
                "name": k.upper(),
                "kind": k,
                "total": 0,
                "nonhidden": 0,
                "hidden": 0,
                "stall": 0,
                "hits": 0,
                "children": [],
            }
            for op, rows in op_groups.items():
                op_node: dict[str, Any] = {
                    "name": op,
                    "kind": k,
                    "total": 0,
                    "nonhidden": 0,
                    "hidden": 0,
                    "stall": 0,
                    "hits": 0,
                    "children": [],
                }
                sorted_rows = sorted(rows, key=lambda x: x["latency"], reverse=True)
                for r in sorted_rows[:32]:
                    isa_node = {
                        "name": f"#{r['line']} {r['inst'][:56]}",
                        "line": r["line"],
                        "kind": k,
                        "total": int(r["latency"]),
                        "nonhidden": int(r["nonhidden_latency"]),
                        "hidden": int(r["hidden_latency"]),
                        "stall": int(r["stall"]),
                        "hits": int(r["hitcount"]),
                        "children": [],
                    }
                    op_node["children"].append(isa_node)
                if len(sorted_rows) > 32:
                    rest = sorted_rows[32:]
                    op_node["children"].append(
                        {
                            "name": f"+{len(rest)} more {op} lines",
                            "kind": k,
                            "total": sum(int(r["latency"]) for r in rest),
                            "nonhidden": sum(int(r["nonhidden_latency"]) for r in rest),
                            "hidden": sum(int(r["hidden_latency"]) for r in rest),
                            "stall": sum(int(r["stall"]) for r in rest),
                            "hits": sum(int(r["hitcount"]) for r in rest),
                            "children": [],
                        }
                    )
                op_node["total"] = sum(int(r["latency"]) for r in sorted_rows)
                op_node["nonhidden"] = sum(int(r["nonhidden_latency"]) for r in sorted_rows)
                op_node["hidden"] = sum(int(r["hidden_latency"]) for r in sorted_rows)
                op_node["stall"] = sum(int(r["stall"]) for r in sorted_rows)
                op_node["hits"] = sum(int(r["hitcount"]) for r in sorted_rows)
                kind_node["children"].append(op_node)
                kind_node["total"] += op_node["total"]
                kind_node["nonhidden"] += op_node["nonhidden"]
                kind_node["hidden"] += op_node["hidden"]
                kind_node["stall"] += op_node["stall"]
                kind_node["hits"] += op_node["hits"]
            kind_node["children"].sort(key=lambda x: x["total"], reverse=True)
            root["children"].append(kind_node)
            root["total"] += kind_node["total"]
            root["nonhidden"] += kind_node["nonhidden"]
            root["hidden"] += kind_node["hidden"]
            root["stall"] += kind_node["stall"]
            root["hits"] += kind_node["hits"]

    root["children"].sort(key=lambda x: x["total"], reverse=True)
    return {"mode": "source" if has_source else "pipe", "root": root}


# ---------------------------------------------------------------------------
# Automated Microarchitecture Diagnostics
# ---------------------------------------------------------------------------


def build_microarch_diagnoses(
    *,
    gfxip: int,
    isa_lines: list[dict[str, Any]],
    pipe_breakdown: dict[str, dict[str, int]],
    total_cycles: int,
    total_nonhidden: int,
    total_stall: int,
    kernel_meta: dict[str, Any],
    peak_waves: int,
) -> list[dict[str, Any]]:
    """Produce concise, evidence-backed RDNA / CDNA tuning observations."""
    notes: list[dict[str, Any]] = []
    if total_cycles <= 0:
        return notes

    hidden_pct = max(0.0, (1.0 - total_nonhidden / max(total_cycles, 1)) * 100.0)
    stall_pct = (total_stall / max(total_cycles, 1)) * 100.0

    # 0. Memory instructions that cannot even issue: the request queue is already full,
    # so more concurrency only makes the queue longer.
    mem_stall = pipe_breakdown.get("memory", {}).get("stall", 0)
    mem_stall_pct = (mem_stall / max(total_cycles, 1)) * 100.0
    if mem_stall_pct >= 15.0:
        notes.append(
            {
                "severity": "critical" if mem_stall_pct >= 30.0 else "warning",
                "code": "MEMORY_QUEUE_FULL",
                "title": f"内存指令发射受阻 {mem_stall_pct:.1f}%",
                "title_en": f"Memory Instructions Blocked at Issue {mem_stall_pct:.1f}%",
                "detail": (
                    "Load/Store 发不出去，说明请求队列已满。先减少在途请求："
                    "缩小每个 Wave 的 Tile，或用 `waves_per_eu` 限制并发；"
                    "同时检查每行访问是否填满一条 cache line。"
                ),
                "detail_en": (
                    "Loads and stores cannot issue because the request queue is full. Reduce "
                    "requests in flight (smaller tile per wave, or cap waves with "
                    "`waves_per_eu`) and check that each row fills a whole cache line."
                ),
            }
        )

    # 1. Exposed waitcnt bottleneck
    wait_lines = sorted(
        [r for r in isa_lines if r["kind"] == "wait" and r["nonhidden_latency"] > 0],
        key=lambda r: r["nonhidden_latency"],
        reverse=True,
    )
    wait_nonhidden = sum(r["nonhidden_latency"] for r in wait_lines)
    wait_share = (wait_nonhidden / max(total_nonhidden, 1)) * 100.0
    if wait_lines and wait_share >= 15.0:
        top = wait_lines[0]
        src_hint = f" ({top['source_ref']})" if top.get("source_ref") else ""
        notes.append(
            {
                "severity": "warning" if wait_share < 40.0 else "critical",
                "code": "WAITCNT_STALL",
                "line": top["line"],
                "title": f"Waitcnt 暴露停顿占比 {wait_share:.1f}%",
                "title_en": f"Exposed Waitcnt Stall {wait_share:.1f}% of nonhidden cycles",
                "detail": (
                    f"最热等待指令在 ISA #{top['line']}{src_hint}: `{top['inst']}` "
                    f"(Nonhidden {top['nonhidden_latency']:,} cyc, Stall {top['stall']:,} cyc)。"
                    "先算实际带宽：已接近硬件上限时这段等待消不掉；"
                    "离上限还远，再考虑后移 `s_waitcnt` 或提前预取。"
                ),
                "detail_en": (
                    f"Hottest wait at ISA #{top['line']}{src_hint}: `{top['inst']}` "
                    f"(Nonhidden {top['nonhidden_latency']:,} cyc, Stall {top['stall']:,} cyc). "
                    "Compare achieved bandwidth with the hardware limit first: near the limit "
                    "this wait cannot be removed; far below it, defer the wait or prefetch."
                ),
            }
        )

    # 2. Hidden latency effectiveness
    if hidden_pct >= 30.0:
        notes.append(
            {
                "severity": "info",
                "code": "GOOD_LATENCY_HIDING",
                "title": f"管线延迟隐藏率 {hidden_pct:.1f}%",
                "title_en": f"Pipeline Latency Hiding {hidden_pct:.1f}%",
                "detail": (
                    f"总延迟 {total_cycles:,} cyc 中有 {total_cycles - total_nonhidden:,} cyc "
                    "被更高优先级忙碌管线（WMMA/VALU/VMEM）有效掩盖，"
                    "优化应优先聚焦 Nonhidden 热点。"
                ),
                "detail_en": (
                    f"{total_cycles - total_nonhidden:,} of {total_cycles:,} cycles are hidden "
                    "behind busy higher-priority pipes; optimize Nonhidden hotspots first."
                ),
            }
        )
    elif stall_pct >= 35.0 and mem_stall_pct < 15.0:
        notes.append(
            {
                "severity": "warning",
                "code": "LOW_LATENCY_HIDING",
                "title": f"高停顿且低隐藏率 (Stall {stall_pct:.1f}% / Hidden {hidden_pct:.1f}%)",
                "title_en": (
                    f"High Exposed Stall ({stall_pct:.1f}% stall, {hidden_pct:.1f}% hidden)"
                ),
                "detail": (
                    "同 SIMD 的其他 Wave 没能填上这些停顿。可能是并发 Wave 不足，"
                    "也可能是内存带宽已经打满；后一种情况增加并发没有用。"
                ),
                "detail_en": (
                    "Sibling waves do not cover these stalls. Either too few waves are active, or "
                    "memory bandwidth is already saturated, where more waves would not help."
                ),
            }
        )

    # 3. Matrix vs LDS/VMEM balance for GEMM / Attention kernels
    mat_cyc = pipe_breakdown.get("matrix", {}).get("latency", 0)
    lds_cyc = pipe_breakdown.get("lds", {}).get("latency", 0)
    if mat_cyc > 0:
        mat_pct = (mat_cyc / max(total_cycles, 1)) * 100.0
        lds_pct = (lds_cyc / max(total_cycles, 1)) * 100.0
        notes.append(
            {
                "severity": "info" if mat_pct >= 20.0 else "warning",
                "code": "MATRIX_PIPE_BALANCE",
                "title": f"矩阵指令 (WMMA/MFMA) 占比 {mat_pct:.1f}% · LDS {lds_pct:.1f}%",
                "title_en": f"Matrix Pipe (WMMA/MFMA) {mat_pct:.1f}% · LDS {lds_pct:.1f}%",
                "detail": (
                    "检测到硬件矩阵指令；若 WMMA 占比偏低且 LDS/Wait 偏高，"
                    "重点检查共享内存双缓冲、Swizzle Bank Conflict 与 Tile K 步长。"
                ),
                "detail_en": (
                    "Hardware matrix instructions detected; if WMMA share is low relative to "
                    "LDS/Wait, inspect LDS double buffering, bank swizzling, and K-tile size."
                ),
            }
        )

    # 4. VGPR / LDS occupancy ceiling estimate on RDNA3 / gfx11
    vgprs = kernel_meta.get("vgpr_count")
    lds_bytes = kernel_meta.get("lds_size") or 0
    if vgprs and gfxip in (10, 11, 12):
        # RDNA3 (gfx11) has 1536 VGPRs per SIMD (wave32) -> max 16 waves/SIMD
        vgpr_aligned = max(24, ((int(vgprs) + 23) // 24) * 24)
        vgpr_cap = min(16, 1536 // vgpr_aligned)
        if vgpr_cap <= 6:
            notes.append(
                {
                    "severity": "info",
                    "code": "VGPR_OCCUPANCY_LIMIT",
                    "title": f"VGPR 分配量限定并发 (VGPR={vgprs} → ≤{vgpr_cap}/16 Waves/SIMD)",
                    "title_en": (
                        f"VGPR Occupancy Ceiling (VGPR={vgprs} -> <={vgpr_cap}/16 waves/SIMD)"
                    ),
                    "detail": (
                        f"当前 Kernel 分配 {vgprs} VGPR、{lds_bytes:,} B LDS，"
                        f"实测峰值活跃 Wave {peak_waves}。计算受限时可降低寄存器占用来提高并发；"
                        "带宽受限时较低的并发往往更好。`waves_per_eu` 会主动垫高分配量，"
                        "真实用量看汇编里的 `.vgpr_count`。"
                    ),
                    "detail_en": (
                        f"Kernel allocates {vgprs} VGPRs and {lds_bytes:,} B LDS "
                        f"(observed peak {peak_waves} waves). Lower register use raises "
                        "concurrency, which helps compute-bound kernels but not bandwidth-bound "
                        "ones. `waves_per_eu` pads this number on purpose; see `.vgpr_count` in "
                        "the assembly for real use."
                    ),
                }
            )

    return notes


# ---------------------------------------------------------------------------
# Hardware Occupancy Limiter & Single-Kernel A/B Microarch Diff
# ---------------------------------------------------------------------------


def compute_occupancy_limits(
    gfxip: int,
    kernel_meta: dict[str, Any],
) -> dict[str, Any]:
    """Estimate theoretical waves/SIMD occupancy ceiling and primary hardware limiter."""
    if gfxip in (10, 11, 12):
        arch_family = f"RDNA (gfx{gfxip})"
        wave_size = 32
        max_waves_simd = 16
        vgpr_file_per_simd = 1536
        vgpr_granularity = 24
        lds_per_wgp = 65536
        simds_per_wgp = 4
    elif gfxip == 9:
        arch_family = "CDNA (gfx9)"
        wave_size = 64
        max_waves_simd = 8
        vgpr_file_per_simd = 512
        vgpr_granularity = 8
        lds_per_wgp = 65536
        simds_per_wgp = 4
    else:
        arch_family = f"gfx{gfxip}" if gfxip else "Unknown"
        wave_size = 32
        max_waves_simd = 16
        vgpr_file_per_simd = 1536
        vgpr_granularity = 24
        lds_per_wgp = 65536
        simds_per_wgp = 4

    vgprs = int(kernel_meta.get("vgpr_count") or 0)
    sgprs = int(kernel_meta.get("sgpr_count") or 0)
    lds_bytes = int(kernel_meta.get("lds_size") or 0)
    wg = kernel_meta.get("workgroup") or []
    wg_threads = (
        max(1, int(wg[0]) * max(1, int(wg[1])) * max(1, int(wg[2])))
        if len(wg) == 3 and wg[0]
        else 0
    )

    if vgprs > 0:
        vgpr_aligned = max(
            vgpr_granularity,
            ((vgprs + vgpr_granularity - 1) // vgpr_granularity) * vgpr_granularity,
        )
        vgpr_limit = max(1, min(max_waves_simd, vgpr_file_per_simd // vgpr_aligned))
    else:
        vgpr_limit = max_waves_simd

    if lds_bytes > 0:
        wg_waves = max(1, (wg_threads + wave_size - 1) // wave_size) if wg_threads else 4
        max_wgs_wgp = max(1, lds_per_wgp // lds_bytes)
        lds_limit = max(1, min(max_waves_simd, (max_wgs_wgp * wg_waves) // simds_per_wgp or 1))
    else:
        lds_limit = max_waves_simd

    if wg_threads > 0:
        wg_waves = max(1, (wg_threads + wave_size - 1) // wave_size)
        wg_limit = max(1, min(max_waves_simd, (32 * wg_waves) // simds_per_wgp))
    else:
        wg_limit = max_waves_simd

    effective = min(max_waves_simd, vgpr_limit, lds_limit, wg_limit)
    limiting = "Max HW"
    if effective < max_waves_simd:
        if vgpr_limit <= lds_limit and vgpr_limit <= wg_limit:
            limiting = "VGPR"
        elif lds_limit <= wg_limit:
            limiting = "LDS"
        else:
            limiting = "Workgroup"

    return {
        "arch_family": arch_family,
        "wave_size": wave_size,
        "max_waves_per_simd": max_waves_simd,
        "vgpr_count": vgprs or None,
        "sgpr_count": sgprs or None,
        "lds_bytes": lds_bytes,
        "workgroup_threads": wg_threads or None,
        "vgpr_limit": vgpr_limit,
        "lds_limit": lds_limit,
        "wg_limit": wg_limit,
        "effective_waves_per_simd": effective,
        "theoretical_occupancy_pct": round((effective / max_waves_simd) * 100.0, 1),
        "limiting_factor": limiting,
    }


def diff_kernel_overviews(
    base: dict[str, Any],
    cand: dict[str, Any],
    *,
    base_label: str = "Baseline (A)",
    cand_label: str = "Candidate (B)",
) -> dict[str, Any]:
    """Compute microarchitectural A vs B diff between two single-kernel ATT overviews."""
    bs = base["summary"]
    cs = cand["summary"]
    bmeta = base.get("kernel_meta") or {}
    cmeta = cand.get("kernel_meta") or {}

    def _speedup(a: float | int | None, b: float | int | None) -> float | None:
        if a and b and a > 0 and b > 0:
            return round(float(a) / float(b), 3)
        return None

    nonhidden_speedup = _speedup(bs["total_nonhidden"], cs["total_nonhidden"])
    total_speedup = _speedup(bs["total_cycles"], cs["total_cycles"])
    span_speedup = _speedup(bs["cycle_span"], cs["cycle_span"])
    duration_speedup = _speedup(bmeta.get("duration_ns"), cmeta.get("duration_ns"))

    all_pipes = sorted(
        set((bs.get("pipe_breakdown") or {}).keys()) | set((cs.get("pipe_breakdown") or {}).keys())
    )
    pipe_diffs: list[dict[str, Any]] = []
    for p in all_pipes:
        bp = (bs.get("pipe_breakdown") or {}).get(p) or {}
        cp = (cs.get("pipe_breakdown") or {}).get(p) or {}
        b_nh = int(bp.get("nonhidden", 0))
        c_nh = int(cp.get("nonhidden", 0))
        b_tot = int(bp.get("latency", 0))
        c_tot = int(cp.get("latency", 0))
        b_st = int(bp.get("stall", 0))
        c_st = int(cp.get("stall", 0))
        pipe_diffs.append(
            {
                "pipe": p,
                "base_nonhidden": b_nh,
                "cand_nonhidden": c_nh,
                "delta_nonhidden": c_nh - b_nh,
                "base_total": b_tot,
                "cand_total": c_tot,
                "delta_total": c_tot - b_tot,
                "base_stall": b_st,
                "cand_stall": c_st,
                "delta_stall": c_st - b_st,
            }
        )
    pipe_diffs.sort(key=lambda x: abs(x["delta_nonhidden"]), reverse=True)

    def _agg_mnemonics(ov: dict[str, Any]) -> dict[str, dict[str, int]]:
        agg: dict[str, dict[str, int]] = defaultdict(
            lambda: {"hits": 0, "total": 0, "nonhidden": 0, "stall": 0}
        )
        for r in ov.get("isa_lines") or []:
            if r.get("hitcount", 0) <= 0:
                continue
            m = r.get("mnemonic") or "other"
            agg[m]["hits"] += int(r["hitcount"])
            agg[m]["total"] += int(r["latency"])
            agg[m]["nonhidden"] += int(r["nonhidden_latency"])
            agg[m]["stall"] += int(r["stall"])
        return agg

    bm = _agg_mnemonics(base)
    cm = _agg_mnemonics(cand)
    mnemonic_diffs: list[dict[str, Any]] = []
    for op in set(bm) | set(cm):
        b = bm.get(op, {"hits": 0, "total": 0, "nonhidden": 0, "stall": 0})
        c = cm.get(op, {"hits": 0, "total": 0, "nonhidden": 0, "stall": 0})
        mnemonic_diffs.append(
            {
                "mnemonic": op,
                "base_hits": b["hits"],
                "cand_hits": c["hits"],
                "base_nonhidden": b["nonhidden"],
                "cand_nonhidden": c["nonhidden"],
                "delta_nonhidden": c["nonhidden"] - b["nonhidden"],
                "delta_stall": c["stall"] - b["stall"],
            }
        )
    mnemonic_diffs.sort(key=lambda x: abs(x["delta_nonhidden"]), reverse=True)

    b_pmc = (base.get("pmc") or {}).get("raw") or {}
    c_pmc = (cand.get("pmc") or {}).get("raw") or {}
    pmc_diffs: list[dict[str, Any]] = []
    for k in sorted(set(b_pmc) | set(c_pmc)):
        bv = float(b_pmc.get(k, 0.0))
        cv = float(c_pmc.get(k, 0.0))
        pmc_diffs.append({"counter": k, "base": bv, "cand": cv, "delta": cv - bv})

    md_lines = [
        f"### Single-Kernel Microarch Diff: `{base_label}` vs `{cand_label}`",
        "",
        "| Metric | Baseline (A) | Candidate (B) | Delta / Speedup |",
        "|---|---:|---:|---:|",
        f"| Nonhidden Cycles | {bs['total_nonhidden']:,} | {cs['total_nonhidden']:,} "
        f"| {nonhidden_speedup or '—'}x |",
        f"| Total Cycles | {bs['total_cycles']:,} | {cs['total_cycles']:,} "
        f"| {total_speedup or '—'}x |",
        f"| Hidden Latency % | {bs['hidden_pct']}% | {cs['hidden_pct']}% "
        f"| {cs['hidden_pct'] - bs['hidden_pct']:+.1f} pp |",
        f"| Stall % | {bs['stall_pct']}% | {cs['stall_pct']}% "
        f"| {cs['stall_pct'] - bs['stall_pct']:+.1f} pp |",
        f"| VGPR / LDS (B) | {bmeta.get('vgpr_count') or '—'} / {bmeta.get('lds_size') or 0} "
        f"| {cmeta.get('vgpr_count') or '—'} / {cmeta.get('lds_size') or 0} | — |",
        f"| Peak Waves | {bs['peak_waves']} | {cs['peak_waves']} "
        f"| {cs['peak_waves'] - bs['peak_waves']:+d} |",
        "",
        "| Pipe | Base Nonhidden | Cand Nonhidden | Delta |",
        "|---|---:|---:|---:|",
    ]
    for pd in pipe_diffs[:8]:
        md_lines.append(
            f"| {pd['pipe'].upper()} | {pd['base_nonhidden']:,} | "
            f"{pd['cand_nonhidden']:,} | {pd['delta_nonhidden']:+,} |"
        )

    return {
        "base_label": base_label,
        "cand_label": cand_label,
        "base_kernel": base["short_name"],
        "cand_kernel": cand["short_name"],
        "nonhidden_speedup": nonhidden_speedup,
        "total_speedup": total_speedup,
        "span_speedup": span_speedup,
        "duration_speedup": duration_speedup,
        "metrics": {
            "base_nonhidden": bs["total_nonhidden"],
            "cand_nonhidden": cs["total_nonhidden"],
            "base_total": bs["total_cycles"],
            "cand_total": cs["total_cycles"],
            "base_hidden_pct": bs["hidden_pct"],
            "cand_hidden_pct": cs["hidden_pct"],
            "base_stall_pct": bs["stall_pct"],
            "cand_stall_pct": cs["stall_pct"],
            "base_peak_waves": bs["peak_waves"],
            "cand_peak_waves": cs["peak_waves"],
            "traced_ses": bs.get("traced_ses") or [],
            "base_vgpr": bmeta.get("vgpr_count"),
            "cand_vgpr": cmeta.get("vgpr_count"),
            "base_lds": bmeta.get("lds_size"),
            "cand_lds": cmeta.get("lds_size"),
            "base_duration_ns": bmeta.get("duration_ns"),
            "cand_duration_ns": cmeta.get("duration_ns"),
        },
        "pipe_diffs": pipe_diffs,
        "mnemonic_diffs": mnemonic_diffs[:20],
        "pmc_diffs": pmc_diffs,
        "markdown": "\n".join(md_lines),
    }
