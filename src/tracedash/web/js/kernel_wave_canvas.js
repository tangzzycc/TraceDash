/**
 * 60fps HiDPI Canvas Cycle-Accurate Wave / CU / Pipe-Utilization Viewer
 * inspired by ROCm/rocprof-compute-viewer.
 *
 * Supports:
 * - Compute Unit mode (one row per SIMD slot, successive waves packed on the same row)
 * - Three stall styles: issue stall (red), s_waitcnt (amber), s_barrier (violet)
 * - Shared-scale mode (opts.sharedSpan) so two captures can be compared on one time axis
 * - Pipe Utilization mode (per hardware pipe MATRIX/VALU/VMEM/LDS/FLAT/SALU/SMEM)
 * - Wheel/WASD zoom & pan, Shift+drag or Right-drag cycle measurement ruler
 * - Bidirectional ISA line highlighting & loop-iteration jump
 */

import { t } from "./i18n.js";

// Greens compute, blues memory, pink LDS, greys control flow. Red, amber and violet
// are reserved for the three stall styles below.
export const TOKEN_PALETTE = {
  0: { name: "NONE", color: "#64748b" },
  1: { name: "SMEM", color: "#06b6d4" },
  2: { name: "SALU", color: "#a3e635" },
  3: { name: "VMEM", color: "#3b82f6" },
  4: { name: "FLAT", color: "#7dd3fc" },
  5: { name: "LDS", color: "#ec4899" },
  6: { name: "VALU", color: "#22c55e" },
  7: { name: "JUMP", color: "#94a3b8" },
  8: { name: "NEXT", color: "#64748b" },
  9: { name: "IMMED", color: "#64748b" },
  10: { name: "TRAP", color: "#b91c1c" },
  11: { name: "MSG", color: "#94a3b8" },
  12: { name: "BVH", color: "#f43f5e" },
  13: { name: "MATRIX", color: "#0f766e" },
};

// A stall means different things depending on the instruction that reports it.
export const STALL_STYLES = {
  issue: { rgb: "239, 68, 68", slant: 1 },
  wait: { rgb: "245, 158, 11", slant: 0 },
  barrier: { rgb: "139, 92, 246", slant: -1 },
};

export function stallClass(isa) {
  const m = isa?.mnemonic || "";
  if (m.startsWith("s_barrier")) return "barrier";
  if (m.startsWith("s_wait")) return "wait";
  return "issue";
}

// s_barrier / s_waitcnt do no work, so their whole duration is waiting even when
// rocprofv3 reports it as issue cycles instead of stall cycles.
export function blockedCycles(kind, stall, cycles) {
  return kind === "issue" ? stall : Math.max(stall, cycles);
}

const STATE_COLORS = {
  0: "#475569",
  1: "#64748b", // IDLE
  2: "#22c55e", // EXEC
  3: "#f59e0b", // WAIT
  4: "#ef4444", // STALL
};

const _contrastCache = new Map();
function contrastInk(hex) {
  if (_contrastCache.has(hex)) return _contrastCache.get(hex);
  const c = (hex || "#475569").replace("#", "");
  if (c.length !== 6) return "#f8fafc";
  const r = parseInt(c.slice(0, 2), 16) / 255;
  const g = parseInt(c.slice(2, 4), 16) / 255;
  const b = parseInt(c.slice(4, 6), 16) / 255;
  const lin = (x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const chosen = (L + 0.05) / 0.058 >= 1.01 / (L + 0.05) ? "#0f172a" : "#f8fafc";
  _contrastCache.set(hex, chosen);
  return chosen;
}

function getTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (k, fb) => cs.getPropertyValue(k).trim() || fb;
  return {
    bg: v("--tl-bg", "#0b0b0f"),
    rulerBg: v("--tl-ruler-bg", "#131319"),
    labelBg: v("--tl-label-bg", "#121218"),
    divider: v("--tl-divider", "rgba(255,255,255,0.08)"),
    grid: v("--tl-grid", "rgba(255,255,255,0.05)"),
    text: v("--text", "#f4f4f6"),
    muted: v("--muted", "#8b8b99"),
    accent: v("--accent", "#38bdf8"),
    fontMono: v("--font-mono", '"Maple Mono", monospace'),
  };
}

function niceStep(raw) {
  if (raw <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  if (f <= 1) return p;
  if (f <= 2) return 2 * p;
  if (f <= 5) return 5 * p;
  return 10 * p;
}

function fmtCycles(c) {
  if (Math.abs(c) >= 1_000_000) return `${(c / 1_000_000).toFixed(2)}M`;
  if (Math.abs(c) >= 10_000) return `${(c / 1_000).toFixed(1)}k`;
  return `${Math.round(c)}`;
}

export function stallLegendHtml() {
  return ["issue", "wait", "barrier"]
    .map(
      (k) =>
        `<span class="kw-leg-item" title="${t(`kw_stall_${k}_tip`)}"><span class="kw-swatch kw-swatch-${k}"></span>${t(`kw_stall_${k}`)}</span>`
    )
    .join("");
}

export class KernelWaveCanvas {
  constructor(container, waveData, isaMap, opts = {}) {
    this.container = container;
    this.waveData = waveData;
    this.globalView = opts.globalView || null;
    this.isaMap = isaMap || new Map(); // line -> { inst, mnemonic, kind, source_ref, latency, nonhidden_latency, stall }
    this.onSelectToken = opts.onSelectToken || null;
    this.onModeChange = opts.onModeChange || null;
    this.mode = opts.mode || "cu"; // "cu" | "util" | "global"
    this.sharedSpan = opts.sharedSpan || 0; // cycles; >0 = compact A/B row with a relative axis
    const windowEnd = this.sharedSpan ? Number(waveData.clock_min || 0) + this.sharedSpan : Infinity;
    this.slotRows = this._packSlots((waveData.lanes || []).filter((x) => x.begin < windowEnd));
    this.stallKind = new Map();
    for (const [ln, isa] of this.isaMap) this.stallKind.set(ln, stallClass(isa));

    this.labelW = 168;
    this.rulerH = 28;
    this.cuRowH = 38;
    this.utilRowH = 28;
    this.globalRowH = 22;

    this._syncBounds();
    this.viewHistory = [];

    this.highlightedLine = null;
    this.selectedToken = null;
    this.hoverToken = null;
    this.hoverX = 0;
    this.hoverY = 0;
    this.measureRange = null; // [c0, c1]

    this.dragging = false;
    this.measuring = false;
    this.dragMoved = false;
    this.dragStartX = 0;
    this.dragStartViewStart = 0;
    this.dragStartViewEnd = 0;
    this.measureAnchor = 0;

    this._raf = 0;
    this._destroyed = false;
    this._stallPatterns = {};

    this._buildDom();
    this._bindEvents();
    this._resize();
    this.render();
  }

  _packSlots(lanes) {
    const bySlot = new Map();
    for (const ln of lanes) {
      const key = `${ln.simd}:${ln.slot}`;
      if (!bySlot.has(key)) {
        bySlot.set(key, { simd: ln.simd, slot: ln.slot, waves: [], tokens: [], states: [], is_target: false });
      }
      const row = bySlot.get(key);
      row.waves.push(ln);
      if (ln.is_target) row.is_target = true;
    }
    const rows = [...bySlot.values()].sort((a, b) => a.simd - b.simd || a.slot - b.slot);
    for (const row of rows) {
      row.waves.sort((a, b) => a.begin - b.begin);
      row.tokens = row.waves.flatMap((x) => x.tokens);
      row.states = row.waves.flatMap((x) => x.states);
      row.label = `SIMD${row.simd} · Slot ${row.slot}`;
      row.sub = `${row.waves.length}w`;
    }
    return rows;
  }

  _buildDom() {
    this.container.innerHTML = "";
    this.container.classList.add("kw-root");
    this.container.setAttribute("tabindex", "0");

    // Legend & mini-toolbar
    const legendTypes = [13, 6, 3, 5, 4, 2, 1, 7, 9];
    const legendHtml = legendTypes
      .map((id) => {
        const p = TOKEN_PALETTE[id];
        return `<span class="kw-leg-item"><span class="kw-swatch" style="background:${p.color}"></span>${p.name}</span>`;
      })
      .join("");

    const hasGlobal = Boolean(this.globalView?.lanes?.length);
    const tailBadge =
      hasGlobal && this.mode === "global"
        ? `<span class="badge ${this.globalView.tail_pct >= 20 ? "badge-amber" : "badge-green"}" title="50% CU 完成后的尾波占比">Tail ${this.globalView.tail_pct}% · ${this.globalView.cu_count} CUs</span>`
        : "";

    this.container.innerHTML = `
      <div class="kw-bar">
        <div class="kw-mode-group">
          <button class="btn btn-xs ${this.mode === "cu" ? "btn-primary" : "btn-secondary"}" data-kw-mode="cu">${t("kw_mode_cu")}</button>
          <button class="btn btn-xs ${this.mode === "util" ? "btn-primary" : "btn-secondary"}" data-kw-mode="util">${t("kw_mode_util")}</button>
          ${hasGlobal ? `<button class="btn btn-xs ${this.mode === "global" ? "btn-primary" : "btn-secondary"}" data-kw-mode="global">${t("kw_mode_global")}</button>` : ""}
          <span class="kw-tail-slot">${tailBadge}</span>
        </div>
        <div class="kw-legend">
          ${legendHtml}
          <span class="kw-leg-sep"></span>
          ${stallLegendHtml()}
        </div>
        <div class="kw-tools">
          <button class="btn btn-secondary btn-xs" data-kw-act="back" title="返回上一视角" disabled>↩</button>
          <button class="btn btn-secondary btn-xs" data-kw-act="zin" title="放大 (W)">+</button>
          <button class="btn btn-secondary btn-xs" data-kw-act="zout" title="缩小 (S)">−</button>
          <button class="btn btn-secondary btn-xs" data-kw-act="fit" title="重置全景 (F)">Fit</button>
        </div>
      </div>
      <div class="kw-stage">
        <canvas class="kw-canvas"></canvas>
        <div class="tl-tooltip" style="display:none;"></div>
      </div>
      <div class="kw-footer mono muted">
        <span>${t("kw_help")}</span>
        <span class="kw-legend">${t("kw_strip")} ${[2, 3, 4, 1].map((id) => `<span class="kw-leg-item"><span class="kw-swatch kw-swatch-strip" style="background:${STATE_COLORS[id]}"></span>${["", "IDLE", "EXEC", "WAIT", "STALL"][id]}</span>`).join("")}</span>
        <span class="kw-measure-readout"></span>
      </div>
    `;

    if (this.sharedSpan) {
      this.container.querySelector(".kw-bar").style.display = "none";
      this.container.querySelector(".kw-footer").style.display = "none";
    }
    this.stageEl = this.container.querySelector(".kw-stage");
    this.canvas = this.container.querySelector(".kw-canvas");
    this.ctx = this.canvas.getContext("2d");
    this.tooltipEl = this.container.querySelector(".tl-tooltip");
    this.measureEl = this.container.querySelector(".kw-measure-readout");
    this.btnBack = this.container.querySelector('[data-kw-act="back"]');
  }

  _buildStallPattern() {
    this._stallPatterns = {};
    for (const [kind, st] of Object.entries(STALL_STYLES)) {
      const p = document.createElement("canvas");
      p.width = 8;
      p.height = 8;
      const g = p.getContext("2d");
      g.fillStyle = `rgba(${st.rgb}, 0.3)`;
      g.fillRect(0, 0, 8, 8);
      if (st.slant) {
        g.strokeStyle = `rgba(${st.rgb}, 0.8)`;
        g.lineWidth = 1.4;
        g.beginPath();
        for (const off of [-4, 4, 12]) {
          g.moveTo(off - 4, st.slant > 0 ? 10 : -2);
          g.lineTo(off + 8, st.slant > 0 ? -2 : 10);
        }
        g.stroke();
      }
      this._stallPatterns[kind] = this.ctx.createPattern(p, "repeat");
    }
  }

  _syncBounds() {
    if (this.mode === "global" && this.globalView?.lanes?.length) {
      this.clockMin = Math.max(0, Number(this.globalView.clock_min || 0));
      this.clockMax = Math.max(this.clockMin + 10, Number(this.globalView.clock_max || 100));
    } else {
      this.clockMin = Math.max(0, Number(this.waveData.clock_min || 0));
      this.clockMax = Math.max(this.clockMin + 10, Number(this.waveData.clock_max || 100));
      if (this.sharedSpan) this.clockMax = this.clockMin + Math.max(10, this.sharedSpan);
    }
    this.viewStart = this.clockMin;
    this.viewEnd = this.clockMax;
  }

  _rows() {
    if (this.mode === "global") return this.globalView?.lanes || [];
    return this.mode === "util"
      ? this.waveData.util_lanes || []
      : this.slotRows;
  }

  _rowHeight() {
    if (this.mode === "global") return this.globalRowH;
    return this.mode === "util" ? this.utilRowH : this.cuRowH;
  }

  _pushView() {
    this.viewHistory.push([this.viewStart, this.viewEnd]);
    if (this.viewHistory.length > 24) this.viewHistory.shift();
    if (this.btnBack) this.btnBack.disabled = this.viewHistory.length === 0;
  }

  _popView() {
    const prev = this.viewHistory.pop();
    if (prev) {
      this.viewStart = prev[0];
      this.viewEnd = prev[1];
      this._schedule();
    }
    if (this.btnBack) this.btnBack.disabled = this.viewHistory.length === 0;
  }

  _resize() {
    if (this._destroyed) return;
    const w = Math.max(400, this.stageEl.clientWidth || 800);
    const rows = this._rows();
    const h = Math.max(this.sharedSpan ? 60 : 150, Math.min(this.sharedSpan ? 700 : 440, this.rulerH + rows.length * this._rowHeight() + 10));
    const dpr = window.devicePixelRatio || 1;
    this.width = w;
    this.height = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._buildStallPattern();
    this._schedule();
  }

  _clockToX(clk) {
    const span = Math.max(1, this.viewEnd - this.viewStart);
    return this.labelW + ((clk - this.viewStart) / span) * (this.width - this.labelW);
  }

  _xToClock(x) {
    const span = Math.max(1, this.viewEnd - this.viewStart);
    return this.viewStart + ((x - this.labelW) / Math.max(1, this.width - this.labelW)) * span;
  }

  _clampView() {
    const full = Math.max(10, this.clockMax - this.clockMin);
    let span = Math.max(8, Math.min(full, this.viewEnd - this.viewStart));
    let s = this.viewStart;
    if (s < this.clockMin) s = this.clockMin;
    if (s + span > this.clockMax) s = Math.max(this.clockMin, this.clockMax - span);
    this.viewStart = s;
    this.viewEnd = s + span;
  }

  _zoomAt(factor, anchorClock) {
    const span = this.viewEnd - this.viewStart;
    const nextSpan = Math.max(8, Math.min(this.clockMax - this.clockMin, span * factor));
    const ratio = (anchorClock - this.viewStart) / Math.max(1, span);
    this.viewStart = anchorClock - ratio * nextSpan;
    this.viewEnd = this.viewStart + nextSpan;
    this._clampView();
    this._schedule();
  }

  setMode(mode) {
    if (mode !== "cu" && mode !== "util" && mode !== "global") return;
    const prevWasGlobal = this.mode === "global";
    const nextIsGlobal = mode === "global";
    this.mode = mode;
    if (prevWasGlobal !== nextIsGlobal) {
      this._syncBounds();
      this.viewHistory = [];
      if (this.btnBack) this.btnBack.disabled = true;
    }
    this.container.querySelectorAll("[data-kw-mode]").forEach((b) => {
      const active = b.dataset.kwMode === mode;
      b.classList.toggle("btn-primary", active);
      b.classList.toggle("btn-secondary", !active);
    });
    const tailSlot = this.container.querySelector(".kw-tail-slot");
    if (tailSlot) {
      tailSlot.innerHTML =
        nextIsGlobal && this.globalView
          ? `<span class="badge ${this.globalView.tail_pct >= 20 ? "badge-amber" : "badge-green"}" title="50% CU 完成后的尾波占比">Tail ${this.globalView.tail_pct}% · ${this.globalView.cu_count} CUs</span>`
          : "";
    }
    if (this.onModeChange) this.onModeChange(mode);
    this._resize();
  }

  setHighlightedLine(line) {
    this.highlightedLine = line != null ? Number(line) : null;
    this._schedule();
  }

  focusLine(line, iterationIdx = 0) {
    const key = String(line);
    const iters = this.waveData.line_iterations?.[key];
    this.highlightedLine = Number(line);
    if (iters && iters.length) {
      const clamped = Math.max(0, Math.min(iters.length - 1, iterationIdx));
      const [clk, cyc] = iters[clamped];
      this._pushView();
      const pad = Math.max(120, cyc * 6);
      this.viewStart = Math.max(this.clockMin, clk - pad);
      this.viewEnd = Math.min(this.clockMax, clk + cyc + pad);
      this._clampView();
      this.selectedToken = { clock: clk, cycles: cyc, line: Number(line), iteration: clamped };
    }
    this._schedule();
  }

  refreshTheme() {
    this._schedule();
  }

  _hitTest(x, y) {
    if (x < this.labelW || y < this.rulerH) return null;
    const rowH = this._rowHeight();
    const rowIdx = Math.floor((y - this.rulerH) / rowH);
    const rows = this._rows();
    if (rowIdx < 0 || rowIdx >= rows.length) return null;
    const row = rows[rowIdx];
    const clk = this._xToClock(x);
    const tol = Math.max(1, ((this.viewEnd - this.viewStart) / Math.max(1, this.width - this.labelW)) * 3);

    if (this.mode === "global") {
      const wlist = row.waves || [];
      for (let i = 0; i < wlist.length; i++) {
        const [wb, we, simd, wid, kid] = wlist[i];
        if (clk >= wb - tol && clk <= we + tol) {
          return {
            isGlobal: true,
            rowLabel: row.label,
            se: row.se,
            cu: row.cu,
            simd,
            wid,
            kid,
            clock: wb,
            end: we,
            cycles: Math.max(1, we - wb),
          };
        }
      }
      return null;
    }

    const toks = row.tokens || [];
    // Binary search for token near clk
    let lo = 0;
    let hi = toks.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (toks[mid][0] <= clk) lo = mid + 1;
      else hi = mid - 1;
    }
    const startIdx = Math.max(0, hi - 3);
    const endIdx = Math.min(toks.length - 1, hi + 2);
    let best = null;
    for (let i = startIdx; i <= endIdx; i++) {
      const [tClk, tType, tStall, tCyc, tLine, tExtra] = toks[i];
      if (clk >= tClk - tol && clk <= tClk + Math.max(1, tCyc) + tol) {
        best = {
          rowIdx,
          rowLabel: row.label || row.name,
          clock: tClk,
          type: tType,
          stall: tStall,
          cycles: tCyc,
          line: tLine,
          iteration: this.mode === "cu" ? tExtra : 0,
        };
        if (clk >= tClk && clk <= tClk + tCyc) break;
      }
    }
    return best;
  }

  _bindEvents() {
    this.container.querySelectorAll("[data-kw-mode]").forEach((btn) => {
      btn.addEventListener("click", () => this.setMode(btn.dataset.kwMode));
    });
    this.container.querySelectorAll("[data-kw-act]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.kwAct;
        const mid = (this.viewStart + this.viewEnd) / 2;
        if (act === "back") this._popView();
        else if (act === "zin") {
          this._pushView();
          this._zoomAt(0.55, mid);
        } else if (act === "zout") {
          this._pushView();
          this._zoomAt(1.8, mid);
        } else if (act === "fit") {
          this._pushView();
          this.viewStart = this.clockMin;
          this.viewEnd = this.clockMax;
          this.measureRange = null;
          this._updateMeasureText();
          this._schedule();
        }
      });
    });

    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const anchor = this._xToClock(Math.max(this.labelW, x));
        if (e.shiftKey) {
          const shift = (e.deltaY / 500) * (this.viewEnd - this.viewStart);
          this.viewStart += shift;
          this.viewEnd += shift;
          this._clampView();
          this._schedule();
        } else {
          const factor = e.deltaY < 0 ? 0.76 : 1.32;
          this._zoomAt(factor, anchor);
        }
      },
      { passive: false }
    );

    this.canvas.addEventListener("mousedown", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      this.dragMoved = false;
      this.dragStartX = x;
      if (e.button === 2 || e.shiftKey) {
        this.measuring = true;
        this.measureAnchor = this._xToClock(Math.max(this.labelW, x));
        this.measureRange = [this.measureAnchor, this.measureAnchor];
        this._updateMeasureText();
        this._schedule();
      } else if (e.button === 0) {
        this.dragging = true;
        this.dragStartViewStart = this.viewStart;
        this.dragStartViewEnd = this.viewEnd;
        this.canvas.style.cursor = "grabbing";
      }
    });

    this._onWindowMove = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (this.measuring) {
        this.dragMoved = true;
        const cur = this._xToClock(Math.max(this.labelW, Math.min(this.width, x)));
        this.measureRange = [Math.min(this.measureAnchor, cur), Math.max(this.measureAnchor, cur)];
        this._updateMeasureText();
        this._schedule();
        return;
      }
      if (this.dragging) {
        const dx = x - this.dragStartX;
        if (Math.abs(dx) > 3) this.dragMoved = true;
        const span = this.dragStartViewEnd - this.dragStartViewStart;
        const dClk = (-dx / Math.max(1, this.width - this.labelW)) * span;
        this.viewStart = this.dragStartViewStart + dClk;
        this.viewEnd = this.dragStartViewEnd + dClk;
        this._clampView();
        this._schedule();
        return;
      }
      if (x >= 0 && x <= this.width && y >= 0 && y <= this.height) {
        this.hoverX = x;
        this.hoverY = y;
        const hit = this._hitTest(x, y);
        this.hoverToken = hit;
        this._renderTooltip(hit, x, y);
      } else if (this.hoverToken) {
        this.hoverToken = null;
        this.tooltipEl.style.display = "none";
      }
    };

    this._onWindowUp = (e) => {
      if (this.measuring) {
        this.measuring = false;
        this._updateMeasureText();
        this._schedule();
        return;
      }
      if (this.dragging) {
        this.dragging = false;
        this.canvas.style.cursor = "grab";
        if (!this.dragMoved) {
          const rect = this.canvas.getBoundingClientRect();
          const hit = this._hitTest(e.clientX - rect.left, e.clientY - rect.top);
          if (hit && !hit.isGlobal) {
            this.selectedToken = hit;
            this.highlightedLine = hit.line;
            this._schedule();
            if (this.onSelectToken) this.onSelectToken(hit);
          }
        }
      }
    };

    this._onKeyDown = (e) => {
      if (document.activeElement !== this.container) return;
      const k = e.key.toLowerCase();
      const span = this.viewEnd - this.viewStart;
      const mid = (this.viewStart + this.viewEnd) / 2;
      if (k === "w") {
        e.preventDefault();
        this._zoomAt(0.7, mid);
      } else if (k === "s") {
        e.preventDefault();
        this._zoomAt(1.4, mid);
      } else if (k === "a") {
        e.preventDefault();
        this.viewStart -= span * 0.2;
        this.viewEnd -= span * 0.2;
        this._clampView();
        this._schedule();
      } else if (k === "d") {
        e.preventDefault();
        this.viewStart += span * 0.2;
        this.viewEnd += span * 0.2;
        this._clampView();
        this._schedule();
      } else if (k === "f") {
        e.preventDefault();
        this._pushView();
        this.viewStart = this.clockMin;
        this.viewEnd = this.clockMax;
        this._schedule();
      }
    };

    window.addEventListener("mousemove", this._onWindowMove);
    window.addEventListener("mouseup", this._onWindowUp);
    this.container.addEventListener("keydown", this._onKeyDown);

    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(this.stageEl);
  }

  _updateMeasureText() {
    if (!this.measureEl) return;
    if (!this.measureRange) {
      this.measureEl.textContent = "";
      return;
    }
    const [a, b] = this.measureRange;
    const d = Math.round(b - a);
    this.measureEl.textContent = d > 0 ? `Δ = ${d.toLocaleString()} cycles (${Math.round(a)} → ${Math.round(b)})` : "";
  }

  _renderTooltip(hit, x, y) {
    if (!hit) {
      this.tooltipEl.style.display = "none";
      return;
    }
    if (hit.isGlobal) {
      this.tooltipEl.innerHTML = `
        <div class="tl-tt-name">${hit.rowLabel} · SIMD${hit.simd} · W${hit.wid}</div>
        <div class="tl-tt-row"><span class="muted">Window</span><span>${hit.clock.toLocaleString()} → ${hit.end.toLocaleString()} cyc</span></div>
        <div class="tl-tt-row"><span class="muted">Duration</span><strong>${hit.cycles.toLocaleString()} cyc</strong></div>
        <div class="tl-tt-row"><span class="muted">Kernel ID</span><span>#${hit.kid}</span></div>
      `;
      this.tooltipEl.style.display = "block";
      this.tooltipEl.style.left = `${Math.min(this.width - 310, Math.max(8, x + 14))}px`;
      this.tooltipEl.style.top = `${Math.min(this.height - 110, Math.max(8, y + 12))}px`;
      return;
    }
    const isa = this.isaMap.get(hit.line);
    const p = TOKEN_PALETTE[hit.type] || TOKEN_PALETTE[0];
    const execCyc = Math.max(0, hit.cycles - hit.stall);
    this.tooltipEl.innerHTML = `
      <div class="tl-tt-name">#${hit.line} ${isa ? isa.inst.slice(0, 72) : p.name}</div>
      <div class="tl-tt-row"><span class="muted">Pipe</span><strong style="color:${p.color}">${p.name}</strong></div>
      <div class="tl-tt-row"><span class="muted">Clock</span><span>${hit.clock.toLocaleString()} cyc</span></div>
      <div class="tl-tt-row"><span class="muted">Total / Exec / Stall</span><span>${hit.cycles} / ${execCyc} / <strong style="color:rgb(${STALL_STYLES[stallClass(isa)].rgb})">${hit.stall}</strong> cyc</span></div>
      ${hit.stall > 0 ? `<div class="tl-tt-row"><span class="muted">${t(`kw_stall_${stallClass(isa)}`)}</span><span>${t(`kw_stall_${stallClass(isa)}_tip`)}</span></div>` : ""}
      ${this.mode === "cu" ? `<div class="tl-tt-row"><span class="muted">Iteration</span><span>#${hit.iteration}</span></div>` : ""}
      ${isa?.source_ref ? `<div class="tl-tt-detail">${isa.source_ref}</div>` : ""}
    `;
    this.tooltipEl.style.display = "block";
    const left = Math.min(this.width - 310, Math.max(8, x + 14));
    const top = Math.min(this.height - 130, Math.max(8, y + 12));
    this.tooltipEl.style.left = `${left}px`;
    this.tooltipEl.style.top = `${top}px`;
  }

  _schedule() {
    if (this._raf || this._destroyed) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this.render();
    });
  }

  render() {
    if (this._destroyed) return;
    const ctx = this.ctx;
    const th = getTheme();
    const w = this.width;
    const h = this.height;
    const rows = this._rows();
    const rowH = this._rowHeight();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    // Top ruler background
    ctx.fillStyle = th.rulerBg;
    ctx.fillRect(0, 0, w, this.rulerH);
    ctx.fillStyle = th.labelBg;
    ctx.fillRect(0, this.rulerH, this.labelW, h - this.rulerH);

    // Grid ticks in shader cycles
    const span = Math.max(1, this.viewEnd - this.viewStart);
    const plotW = Math.max(1, w - this.labelW);
    const tickStep = niceStep(span / Math.max(4, plotW / 110));
    const origin = this.sharedSpan ? this.clockMin : 0;
    const firstTick = origin + Math.ceil((this.viewStart - origin) / tickStep) * tickStep;

    ctx.font = `10.5px ${th.fontMono}`;
    ctx.textBaseline = "middle";
    for (let c = firstTick; c <= this.viewEnd; c += tickStep) {
      const x = Math.round(this._clockToX(c)) + 0.5;
      if (x < this.labelW || x > w) continue;
      ctx.strokeStyle = th.grid;
      ctx.beginPath();
      ctx.moveTo(x, this.rulerH);
      ctx.lineTo(x, h);
      ctx.stroke();

      ctx.fillStyle = th.muted;
      const tick = `${fmtCycles(c - origin)} cyc`;
      if (x + 8 + ctx.measureText(tick).width < w) ctx.fillText(tick, x + 4, this.rulerH / 2);
    }

    // Left header label
    ctx.fillStyle = th.muted;
    ctx.fillText(
      this.mode === "global"
        ? `Global (${rows.length} CUs)`
        : this.mode === "cu"
          ? `CU${this.waveData.cu ?? "?"} · Waves`
          : "Hardware Pipes",
      10,
      this.rulerH / 2
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(this.labelW, this.rulerH, plotW, h - this.rulerH);
    ctx.clip();

    rows.forEach((row, rIdx) => {
      const y = this.rulerH + rIdx * rowH;

      // Subtle alternating stripe
      if (rIdx % 2 === 1) {
        ctx.fillStyle = "rgba(148,163,184,0.03)";
        ctx.fillRect(this.labelW, y, plotW, rowH);
      }

      // Global View: render all waves per CU split across 4 SIMD sub-tracks
      if (this.mode === "global") {
        const simdColors = ["#38bdf8", "#34d399", "#fbbf24", "#a78bfa"];
        const wlist = row.waves || [];
        const subH = Math.max(3, Math.floor((rowH - 4) / 4));
        for (let i = 0; i < wlist.length; i++) {
          const [wb, we, simd] = wlist[i];
          if (we < this.viewStart) continue;
          if (wb > this.viewEnd) break;
          const x0 = Math.max(this.labelW, this._clockToX(wb));
          const x1 = Math.min(w, this._clockToX(Math.max(wb + 1, we)));
          const bw = Math.max(1.5, x1 - x0);
          const sy = y + 2 + (simd % 4) * subH;
          ctx.fillStyle = simdColors[simd % simdColors.length];
          ctx.fillRect(x0, sy, bw, Math.max(2, subH - 1));
        }
        ctx.strokeStyle = th.divider;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(this.labelW, y + rowH + 0.5);
        ctx.lineTo(w, y + rowH + 0.5);
        ctx.stroke();
        return;
      }

      // Wave active window backdrop in CU mode
      if (this.mode === "cu") {
        for (const wv of row.waves) {
          const bx = this._clockToX(wv.begin);
          const ex = this._clockToX(wv.end);
          ctx.fillStyle = wv.is_target ? "rgba(56,189,248,0.10)" : "rgba(148,163,184,0.07)";
          ctx.fillRect(Math.max(this.labelW, bx), y + 4, Math.max(1, ex - bx), 21);
        }
      }

      // Draw Wave State slim bar (CU mode)
      if (this.mode === "cu" && row.states?.length) {
        const sy = y + 27;
        for (let i = 0; i < row.states.length; i++) {
          const [sClk, sDur, st] = row.states[i];
          if (sClk + sDur < this.viewStart) continue;
          if (sClk > this.viewEnd) break;
          const x0 = Math.max(this.labelW, this._clockToX(sClk));
          const x1 = Math.min(w, this._clockToX(sClk + sDur));
          const bw = Math.max(1, x1 - x0);
          ctx.fillStyle = STATE_COLORS[st] || "#475569";
          ctx.fillRect(x0, sy, bw, 6);
        }
      }

      // Draw instruction tokens
      const barY = y + 4;
      const barH = this.mode === "cu" ? 21 : 20;
      const toks = row.tokens || [];

      for (let i = 0; i < toks.length; i++) {
        const [clk, ttype, rawStall, cyc, ln] = toks[i];
        const kind = this.stallKind.get(ln) || "issue";
        const stall = blockedCycles(kind, rawStall, cyc);
        if (clk + cyc < this.viewStart) continue;
        if (clk > this.viewEnd) break;

        const x0 = Math.max(this.labelW, this._clockToX(clk));
        const x1 = Math.min(w, this._clockToX(clk + Math.max(1, cyc)));
        const bw = Math.max(1.2, x1 - x0);
        const pal = TOKEN_PALETTE[ttype] || TOKEN_PALETTE[0];

        // Stall prefix (hatched red) + exec body
        if (stall > 0 && this.mode === "cu") {
          const sx1 = Math.min(x1, this._clockToX(clk + stall));
          const sw = Math.max(1, sx1 - x0);
          ctx.fillStyle = this._stallPatterns[kind] || "rgba(239,68,68,0.55)";
          ctx.fillRect(x0, barY, sw, barH);
          const ew = x1 - sx1;
          if (ew > 0.5) {
            ctx.fillStyle = pal.color;
            ctx.fillRect(sx1, barY, Math.max(1, ew), barH);
          }
        } else {
          ctx.fillStyle = pal.color;
          ctx.fillRect(x0, barY, bw, barH);
        }

        // Highlight matching ISA line across all waves/iterations
        if (this.highlightedLine != null && ln === this.highlightedLine) {
          ctx.strokeStyle = "#f8fafc";
          ctx.lineWidth = 1.6;
          ctx.strokeRect(x0 + 0.5, barY + 0.5, Math.max(2, bw - 1), barH - 1);
          ctx.strokeStyle = "#0f172a";
          ctx.lineWidth = 1;
          ctx.strokeRect(x0 + 2, barY + 2, Math.max(1, bw - 4), barH - 4);
        }

        // Draw mnemonic inside wide slices
        if (bw >= 40) {
          const isa = this.isaMap.get(ln);
          const lbl = isa?.mnemonic || pal.name;
          const onStall = this.mode === "cu" && stall > cyc / 2;
          ctx.fillStyle = onStall ? th.text : contrastInk(pal.color);
          ctx.font = `600 10px ${th.fontMono}`;
          const maxChars = Math.floor((bw - 6) / 6.2);
          if (maxChars >= 3) {
            ctx.fillText(lbl.slice(0, maxChars), x0 + 3, barY + barH / 2);
          }
        }
      }

      // Start marker of every wave that shares this slot
      if (this.mode === "cu") {
        ctx.fillStyle = th.text;
        for (const wv of row.waves) {
          const bx = this._clockToX(wv.begin);
          if (bx >= this.labelW && bx <= w) ctx.fillRect(bx, y + 2, 1.5, 31);
        }
      }

      // Row divider
      ctx.strokeStyle = th.divider;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(this.labelW, y + rowH + 0.5);
      ctx.lineTo(w, y + rowH + 0.5);
      ctx.stroke();
    });

    // Measurement ruler overlay
    if (this.measureRange) {
      const mx0 = this._clockToX(this.measureRange[0]);
      const mx1 = this._clockToX(this.measureRange[1]);
      if (mx1 - mx0 > 1) {
        ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
        ctx.fillRect(mx0, this.rulerH, mx1 - mx0, h - this.rulerH);
        ctx.strokeStyle = th.accent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(mx0, this.rulerH);
        ctx.lineTo(mx0, h);
        ctx.moveTo(mx1, this.rulerH);
        ctx.lineTo(mx1, h);
        ctx.stroke();
      }
    }

    ctx.restore();

    // Draw Left Gutter Row Labels
    rows.forEach((row, rIdx) => {
      const y = this.rulerH + rIdx * rowH;
      if (this.mode === "cu" && row.is_target) {
        ctx.fillStyle = th.accent;
        ctx.fillRect(0, y + 3, 3, rowH - 6);
      }
      ctx.fillStyle = row.is_target ? th.text : th.muted;
      ctx.font = `${row.is_target ? "700" : "500"} 11px ${th.fontMono}`;
      ctx.fillText((row.label || row.name || "").slice(0, 22), 10, y + rowH / 2);
      if (row.sub) {
        ctx.fillStyle = th.muted;
        ctx.textAlign = "right";
        ctx.fillText(row.sub, this.labelW - 8, y + rowH / 2);
        ctx.textAlign = "left";
      }

      ctx.strokeStyle = th.divider;
      ctx.beginPath();
      ctx.moveTo(0, y + rowH + 0.5);
      ctx.lineTo(this.labelW, y + rowH + 0.5);
      ctx.stroke();
    });

    // Vertical divider between label gutter and timeline
    ctx.strokeStyle = th.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.labelW + 0.5, 0);
    ctx.lineTo(this.labelW + 0.5, h);
    ctx.moveTo(0, this.rulerH + 0.5);
    ctx.lineTo(w, this.rulerH + 0.5);
    ctx.stroke();
  }

  destroy() {
    this._destroyed = true;
    if (this._raf) cancelAnimationFrame(this._raf);
    window.removeEventListener("mousemove", this._onWindowMove);
    window.removeEventListener("mouseup", this._onWindowUp);
    if (this._ro) this._ro.disconnect();
  }
}
