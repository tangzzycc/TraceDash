/**
 * Native 60fps HiDPI Canvas Perfetto-style Timeline Viewer.
 * Supports wheel/WASD zoom & pan, minimap scrubbing, Shift+drag range measure,
 * live search highlight, category filtering, hover crosshair tooltip, and click inspector.
 */

export const CATEGORY_COLORS = {
  "GEMM / MatMul": "#3b82f6",
  Attention: "#8b5cf6",
  Convolution: "#f97316",
  "Triton Custom": "#06b6d4",
  "Norm & Elementwise": "#10b981",
  "Memory Copy / Memset": "#64748b",
  "Collective Comm": "#ef4444",
  "Host Sync": "#eab308",
  Annotation: "#ec4899",
  "CPU Op": "#2563eb",
  Other: "#475569",
};

const CPU_DEPTH_PALETTE = [
  "#2563eb",
  "#0284c7",
  "#0d9488",
  "#059669",
  "#4f46e5",
  "#7c3aed",
  "#0891b2",
  "#3b82f6",
  "#14b8a6",
  "#6366f1",
];

function fmtTimeUs(us) {
  if (Math.abs(us) >= 1_000_000) return `${(us / 1_000_000).toFixed(3)} s`;
  if (Math.abs(us) >= 1_000) return `${(us / 1_000).toFixed(2)} ms`;
  return `${us.toFixed(1)} us`;
}

function niceStep(rawStep) {
  if (rawStep <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(rawStep));
  const frac = rawStep / pow;
  if (frac <= 1) return pow;
  if (frac <= 2) return 2 * pow;
  if (frac <= 5) return 5 * pow;
  return 10 * pow;
}

function colorFor(cat, kind, depth) {
  if (cat === "CPU Op" || (kind === "cpu" && !CATEGORY_COLORS[cat])) {
    return CPU_DEPTH_PALETTE[depth % CPU_DEPTH_PALETTE.length];
  }
  return CATEGORY_COLORS[cat] || "#475569";
}

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class TraceTimelineViewer {
  constructor(container, data) {
    this.container = container;
    this.data = data;
    this.strings = data.strings || [];
    this.tracks = (data.tracks || []).map((t) => ({ ...t, collapsed: false }));
    this.idleGaps = data.idle_gaps || [];
    this.minimap = data.minimap || [];
    this.hwTrack = data.hardware_track || [];
    this.durationUs = Math.max(1, data.duration_us || 1);

    this.viewStart = 0;
    this.viewEnd = this.durationUs;
    this.labelWidth = 172;
    this.rulerHeight = 26;
    this.rowHeight = 20;
    this.rowGap = 2;
    this.trackPad = 8;

    this.hoverEvent = null;
    this.hoverX = -1;
    this.selectedEvent = null;
    this.searchQuery = "";
    this.searchMatches = [];
    this.searchIdx = -1;
    this.hiddenCategories = new Set();
    this.measureRange = null; // [usA, usB]

    this.dragging = false;
    this.measuring = false;
    this.dragStartX = 0;
    this.dragStartViewStart = 0;
    this.dragStartViewEnd = 0;
    this.dragMoved = false;

    this._buildAggregateStats();
    this._mountDom();
    this._bindEvents();
    this.render();
  }

  _buildAggregateStats() {
    this.nameAgg = new Map();
    const catsPresent = new Set();
    for (const track of this.tracks) {
      for (const ev of track.events) {
        const name = this.strings[ev[2]];
        const cat = this.strings[ev[3]];
        catsPresent.add(cat);
        let st = this.nameAgg.get(name);
        if (!st) {
          st = { count: 0, totalUs: 0, maxUs: 0, maxStartUs: ev[0], trackId: track.id };
          this.nameAgg.set(name, st);
        }
        st.count += 1;
        st.totalUs += ev[1];
        if (ev[1] > st.maxUs) {
          st.maxUs = ev[1];
          st.maxStartUs = ev[0];
          st.trackId = track.id;
        }
      }
    }
    this.categoriesPresent = Array.from(catsPresent);
  }

  _mountDom() {
    const legendChips = this.categoriesPresent
      .map((cat) => {
        const col = CATEGORY_COLORS[cat] || "#3b82f6";
        return `<button class="tl-chip active" data-cat="${esc(cat)}"><span class="tl-swatch" style="background:${col};"></span>${esc(cat)}</button>`;
      })
      .join("");

    const modeBadge = this.data.has_gpu_events
      ? `<span class="badge badge-green">GPU + CPU Timeline</span>`
      : `<span class="badge badge-amber">CPU Operator Flame Timeline</span>`;

    this.container.innerHTML = `
      <div class="tl-shell">
        <div class="tl-toolbar">
          <div class="tl-toolbar-left">
            ${modeBadge}
            <span class="tl-meta-text">${esc(this.data.trace_file)} · Total ${fmtTimeUs(this.durationUs)}</span>
          </div>
          <div class="tl-toolbar-right">
            <div class="tl-search-wrap">
              <input type="text" class="tl-search" placeholder="Search kernel or op (e.g. gemm, attn)..." />
              <span class="tl-search-count muted"></span>
              <button class="btn-icon tl-prev" title="Previous match">&lsaquo;</button>
              <button class="btn-icon tl-next" title="Next match">&rsaquo;</button>
            </div>
            <button class="btn btn-secondary btn-xs tl-zoom-in" title="Zoom In (W)">+</button>
            <button class="btn btn-secondary btn-xs tl-zoom-out" title="Zoom Out (S)">&minus;</button>
            <button class="btn btn-secondary btn-xs tl-fit" title="Reset View (F)">Fit</button>
          </div>
        </div>

        <div class="tl-legend-row">
          <div class="tl-chips">${legendChips}</div>
          <div class="tl-hints">Wheel: Zoom · Drag: Pan · Shift+Drag: Measure · W/A/S/D · F: Fit</div>
        </div>

        <div class="tl-minimap-wrap">
          <canvas class="tl-minimap"></canvas>
        </div>

        <div class="tl-canvas-wrap">
          <canvas class="tl-canvas"></canvas>
          <div class="tl-tooltip" style="display:none;"></div>
        </div>

        <div class="tl-inspector">
          <span class="muted">Click any slice to inspect exact timing, tensor shapes, and aggregate impact. Shift+drag on the timeline to measure an interval.</span>
        </div>
      </div>
    `;

    this.minimapCanvas = this.container.querySelector(".tl-minimap");
    this.canvas = this.container.querySelector(".tl-canvas");
    this.canvasWrap = this.container.querySelector(".tl-canvas-wrap");
    this.tooltipEl = this.container.querySelector(".tl-tooltip");
    this.inspectorEl = this.container.querySelector(".tl-inspector");
    this.searchInput = this.container.querySelector(".tl-search");
    this.searchCountEl = this.container.querySelector(".tl-search-count");
  }

  _computeLayout() {
    let y = this.rulerHeight;
    const layouts = [];
    for (const track of this.tracks) {
      const rows = track.collapsed ? 1 : track.rows;
      const h = rows * (this.rowHeight + this.rowGap) + this.trackPad * 2;
      layouts.push({ track, y, height: h, rows });
      y += h + 1;
    }
    if (this.hwTrack.length >= 2) {
      layouts.push({ track: { id: "__hw__", label: "GPU Util / Power", kind: "hw" }, y, height: 54, rows: 1 });
      y += 55;
    }
    this.trackLayouts = layouts;
    this.totalHeight = Math.max(220, y + 8);
  }

  _bindEvents() {
    this._onResize = () => this.render();
    window.addEventListener("resize", this._onResize);

    this.container.querySelector(".tl-zoom-in").addEventListener("click", () => this.zoom(0.55));
    this.container.querySelector(".tl-zoom-out").addEventListener("click", () => this.zoom(1.8));
    this.container.querySelector(".tl-fit").addEventListener("click", () => this.fit());

    this.container.querySelectorAll(".tl-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const cat = chip.dataset.cat;
        if (this.hiddenCategories.has(cat)) {
          this.hiddenCategories.delete(cat);
          chip.classList.add("active");
        } else {
          this.hiddenCategories.add(cat);
          chip.classList.remove("active");
        }
        this.render();
      });
    });

    this.searchInput.addEventListener("input", () => this._runSearch(this.searchInput.value.trim()));
    this.container.querySelector(".tl-prev").addEventListener("click", () => this._stepSearch(-1));
    this.container.querySelector(".tl-next").addEventListener("click", () => this._stepSearch(1));

    // Wheel zoom anchored at pointer X
    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const plotW = Math.max(1, rect.width - this.labelWidth);
        const ratio = Math.max(0, Math.min(1, (x - this.labelWidth) / plotW));
        const factor = e.deltaY < 0 ? 0.72 : 1.38;
        this.zoom(factor, ratio);
      },
      { passive: false }
    );

    this.canvas.addEventListener("mousedown", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      // Toggle collapse if clicking track label column
      if (x < this.labelWidth && y >= this.rulerHeight) {
        const hit = this.trackLayouts.find((l) => y >= l.y && y <= l.y + l.height);
        if (hit && hit.track.kind !== "hw") {
          hit.track.collapsed = !hit.track.collapsed;
          this.render();
        }
        return;
      }

      this.dragStartX = x;
      this.dragStartViewStart = this.viewStart;
      this.dragStartViewEnd = this.viewEnd;
      this.dragMoved = false;

      if (e.shiftKey) {
        this.measuring = true;
        const tUs = this._xToUs(x, rect.width);
        this.measureRange = [tUs, tUs];
      } else {
        this.dragging = true;
        this.canvas.style.cursor = "grabbing";
      }
    });

    this._onMouseMove = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const plotW = Math.max(1, rect.width - this.labelWidth);

      if (this.measuring) {
        this.dragMoved = true;
        const tUs = this._xToUs(x, rect.width);
        this.measureRange = [this.measureRange[0], tUs];
        this._renderMeasureInspector();
        this.render();
        return;
      }

      if (this.dragging) {
        const dx = x - this.dragStartX;
        if (Math.abs(dx) > 3) this.dragMoved = true;
        const span = this.dragStartViewEnd - this.dragStartViewStart;
        const shiftUs = -(dx / plotW) * span;
        let nextStart = this.dragStartViewStart + shiftUs;
        let nextEnd = this.dragStartViewEnd + shiftUs;
        if (nextStart < 0) {
          nextEnd -= nextStart;
          nextStart = 0;
        }
        if (nextEnd > this.durationUs) {
          nextStart -= nextEnd - this.durationUs;
          nextEnd = this.durationUs;
        }
        this.viewStart = Math.max(0, nextStart);
        this.viewEnd = Math.min(this.durationUs, nextEnd);
        this.render();
        return;
      }

      // Hover hit-test inside canvas
      if (x >= this.labelWidth && x <= rect.width && y >= this.rulerHeight && y <= rect.height) {
        this.hoverX = x;
        const hit = this._hitTest(x, y, rect.width);
        this.hoverEvent = hit;
        this._updateTooltip(hit, x, y, rect.width);
        this.render();
      } else if (this.hoverX !== -1) {
        this.hoverX = -1;
        this.hoverEvent = null;
        this.tooltipEl.style.display = "none";
        this.render();
      }
    };

    this._onMouseUp = (e) => {
      if (this.measuring) {
        this.measuring = false;
        this.render();
        return;
      }
      if (!this.dragging) return;
      this.dragging = false;
      this.canvas.style.cursor = "grab";

      if (!this.dragMoved) {
        const rect = this.canvas.getBoundingClientRect();
        const hit = this._hitTest(e.clientX - rect.left, e.clientY - rect.top, rect.width);
        this.selectedEvent = hit;
        this.measureRange = null;
        this._renderInspector();
        this.render();
      }
    };

    window.addEventListener("mousemove", this._onMouseMove);
    window.addEventListener("mouseup", this._onMouseUp);

    // Minimap click/drag scrubbing
    let mmDrag = false;
    const scrubMinimap = (e) => {
      const rect = this.minimapCanvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const span = this.viewEnd - this.viewStart;
      const center = ratio * this.durationUs;
      let s = center - span / 2;
      let en = center + span / 2;
      if (s < 0) {
        en -= s;
        s = 0;
      }
      if (en > this.durationUs) {
        s -= en - this.durationUs;
        en = this.durationUs;
      }
      this.viewStart = Math.max(0, s);
      this.viewEnd = Math.min(this.durationUs, en);
      this.render();
    };
    this.minimapCanvas.addEventListener("mousedown", (e) => {
      mmDrag = true;
      scrubMinimap(e);
    });
    this._onMmMove = (e) => {
      if (mmDrag) scrubMinimap(e);
    };
    this._onMmUp = () => {
      mmDrag = false;
    };
    window.addEventListener("mousemove", this._onMmMove);
    window.addEventListener("mouseup", this._onMmUp);

    // Perfetto-style WASD + F keyboard shortcuts
    this._onKeyDown = (e) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
      const span = this.viewEnd - this.viewStart;
      if (e.key === "w" || e.key === "W") {
        this.zoom(0.65);
      } else if (e.key === "s" || e.key === "S") {
        this.zoom(1.5);
      } else if (e.key === "a" || e.key === "A") {
        this._pan(-span * 0.25);
      } else if (e.key === "d" || e.key === "D") {
        this._pan(span * 0.25);
      } else if (e.key === "f" || e.key === "F") {
        this.fit();
      } else if (e.key === "Escape") {
        this.selectedEvent = null;
        this.measureRange = null;
        this._renderInspector();
        this.render();
      }
    };
    window.addEventListener("keydown", this._onKeyDown);
  }

  destroy() {
    window.removeEventListener("resize", this._onResize);
    window.removeEventListener("mousemove", this._onMouseMove);
    window.removeEventListener("mouseup", this._onMouseUp);
    window.removeEventListener("mousemove", this._onMmMove);
    window.removeEventListener("mouseup", this._onMmUp);
    window.removeEventListener("keydown", this._onKeyDown);
  }

  _xToUs(x, canvasWidth) {
    const plotW = Math.max(1, canvasWidth - this.labelWidth);
    const ratio = Math.max(0, Math.min(1, (x - this.labelWidth) / plotW));
    return this.viewStart + ratio * (this.viewEnd - this.viewStart);
  }

  _usToX(us, plotW) {
    return this.labelWidth + ((us - this.viewStart) / Math.max(1e-6, this.viewEnd - this.viewStart)) * plotW;
  }

  zoom(factor, anchorRatio = 0.5) {
    const span = this.viewEnd - this.viewStart;
    const anchorUs = this.viewStart + anchorRatio * span;
    const newSpan = Math.max(5.0, Math.min(this.durationUs, span * factor));
    let s = anchorUs - anchorRatio * newSpan;
    let en = s + newSpan;
    if (s < 0) {
      en -= s;
      s = 0;
    }
    if (en > this.durationUs) {
      s -= en - this.durationUs;
      en = this.durationUs;
    }
    this.viewStart = Math.max(0, s);
    this.viewEnd = Math.min(this.durationUs, en);
    this.render();
  }

  _pan(deltaUs) {
    const span = this.viewEnd - this.viewStart;
    let s = this.viewStart + deltaUs;
    let en = s + span;
    if (s < 0) {
      s = 0;
      en = span;
    }
    if (en > this.durationUs) {
      en = this.durationUs;
      s = Math.max(0, en - span);
    }
    this.viewStart = s;
    this.viewEnd = en;
    this.render();
  }

  fit() {
    this.viewStart = 0;
    this.viewEnd = this.durationUs;
    this.measureRange = null;
    this.render();
  }

  focusRange(startUs, durUs) {
    const pad = Math.max(durUs * 2.5, this.durationUs * 0.005);
    this.viewStart = Math.max(0, startUs - pad);
    this.viewEnd = Math.min(this.durationUs, startUs + durUs + pad);
    if (this.viewEnd - this.viewStart < 10) {
      this.viewEnd = Math.min(this.durationUs, this.viewStart + 10);
    }
    this.render();
  }

  focusByName(targetName) {
    const q = targetName.toLowerCase();
    let best = null;
    for (const track of this.tracks) {
      for (const ev of track.events) {
        const name = this.strings[ev[2]];
        if (name === targetName || name.toLowerCase().includes(q)) {
          if (!best || ev[1] > best.ev[1]) {
            best = { track, ev };
          }
        }
      }
    }
    if (!best) return;
    this.selectedEvent = best;
    this.focusRange(best.ev[0], best.ev[1]);
    this._renderInspector();
    this.container.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  _runSearch(query) {
    this.searchQuery = query.toLowerCase();
    this.searchMatches = [];
    this.searchIdx = -1;
    if (this.searchQuery) {
      for (const track of this.tracks) {
        for (const ev of track.events) {
          if (this.strings[ev[2]].toLowerCase().includes(this.searchQuery)) {
            this.searchMatches.push({ track, ev });
          }
        }
      }
      this.searchMatches.sort((a, b) => a.ev[0] - b.ev[0]);
      this.searchCountEl.textContent = `${this.searchMatches.length}`;
      if (this.searchMatches.length) {
        this._stepSearch(1);
        return;
      }
    } else {
      this.searchCountEl.textContent = "";
    }
    this.render();
  }

  _stepSearch(delta) {
    if (!this.searchMatches.length) return;
    this.searchIdx = (this.searchIdx + delta + this.searchMatches.length) % this.searchMatches.length;
    const hit = this.searchMatches[this.searchIdx];
    this.searchCountEl.textContent = `${this.searchIdx + 1}/${this.searchMatches.length}`;
    this.selectedEvent = hit;
    this.focusRange(hit.ev[0], hit.ev[1]);
    this._renderInspector();
  }

  _hitTest(x, y, canvasWidth) {
    const plotW = Math.max(1, canvasWidth - this.labelWidth);
    const tUs = this._xToUs(x, canvasWidth);
    const layout = this.trackLayouts.find((l) => y >= l.y && y <= l.y + l.height);
    if (!layout || layout.track.kind === "hw") return null;
    const row = Math.floor((y - layout.y - this.trackPad) / (this.rowHeight + this.rowGap));
    if (row < 0) return null;

    // Allow 2px hit tolerance for very narrow microsecond slices
    const tolUs = (2 / plotW) * (this.viewEnd - this.viewStart);
    for (const ev of layout.track.events) {
      const depth = layout.track.collapsed ? 0 : ev[5];
      if (depth !== row) continue;
      if (this.hiddenCategories.has(this.strings[ev[3]])) continue;
      if (tUs >= ev[0] - tolUs && tUs <= ev[0] + ev[1] + tolUs) {
        return { track: layout.track, ev };
      }
    }
    return null;
  }

  _updateTooltip(hit, x, y, canvasWidth) {
    if (!hit) {
      this.tooltipEl.style.display = "none";
      return;
    }
    const [startUs, durUs, nameIdx, catIdx, detailIdx] = hit.ev;
    const name = this.strings[nameIdx];
    const cat = this.strings[catIdx];
    const detail = this.strings[detailIdx];
    this.tooltipEl.style.display = "block";
    this.tooltipEl.innerHTML = `
      <div class="tl-tt-name">${esc(name)}</div>
      <div class="tl-tt-row"><span>${esc(cat)}</span><strong>${fmtTimeUs(durUs)}</strong></div>
      <div class="tl-tt-row muted"><span>Start +${fmtTimeUs(startUs)}</span><span>${esc(hit.track.label)}</span></div>
      ${detail ? `<div class="tl-tt-detail">${esc(detail)}</div>` : ""}
    `;
    const left = x + 14 + 280 > canvasWidth ? Math.max(8, x - 294) : x + 14;
    const top = Math.max(8, y - 10);
    this.tooltipEl.style.left = `${left}px`;
    this.tooltipEl.style.top = `${top}px`;
  }

  _renderMeasureInspector() {
    if (!this.measureRange) return;
    const lo = Math.min(this.measureRange[0], this.measureRange[1]);
    const hi = Math.max(this.measureRange[0], this.measureRange[1]);
    const dt = hi - lo;
    let count = 0;
    for (const track of this.tracks) {
      for (const ev of track.events) {
        if (ev[0] + ev[1] >= lo && ev[0] <= hi) count += 1;
      }
    }
    this.inspectorEl.innerHTML = `
      <div class="tl-insp-grid">
        <div><span class="muted">Selection</span><strong>+${fmtTimeUs(lo)} → +${fmtTimeUs(hi)}</strong></div>
        <div><span class="muted">Interval Δt</span><strong style="color:var(--accent);">${fmtTimeUs(dt)}</strong></div>
        <div><span class="muted">Overlapping Slices</span><strong>${count}</strong></div>
      </div>
    `;
  }

  _renderInspector() {
    if (!this.selectedEvent) {
      this.inspectorEl.innerHTML = `<span class="muted">Click any slice to inspect exact timing, tensor shapes, and aggregate impact. Shift+drag on the timeline to measure an interval.</span>`;
      return;
    }
    const { track, ev } = this.selectedEvent;
    const [startUs, durUs, nameIdx, catIdx, detailIdx] = ev;
    const name = this.strings[nameIdx];
    const cat = this.strings[catIdx];
    const detail = this.strings[detailIdx];
    const agg = this.nameAgg.get(name);
    const col = colorFor(cat, track.kind, ev[5]);

    this.inspectorEl.innerHTML = `
      <div class="tl-insp-header">
        <span class="tl-swatch" style="background:${col};"></span>
        <strong class="mono">${esc(name)}</strong>
        <span class="badge">${esc(cat)}</span>
        <span class="muted">${esc(track.label)}</span>
      </div>
      <div class="tl-insp-grid">
        <div><span class="muted">Duration</span><strong>${fmtTimeUs(durUs)}</strong></div>
        <div><span class="muted">Start / End</span><strong class="mono">+${fmtTimeUs(startUs)} / +${fmtTimeUs(startUs + durUs)}</strong></div>
        ${agg ? `<div><span class="muted">All Calls in Trace</span><strong>${agg.count} calls · ${fmtTimeUs(agg.totalUs)} total</strong></div>` : ""}
        ${detail ? `<div><span class="muted">Details / Shapes</span><strong class="mono">${esc(detail)}</strong></div>` : ""}
      </div>
    `;
  }

  render() {
    this._computeLayout();
    this._renderMinimap();
    this._renderMainCanvas();
  }

  _renderMinimap() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.minimapCanvas.parentElement.clientWidth || 600;
    const h = 34;
    this.minimapCanvas.width = Math.floor(w * dpr);
    this.minimapCanvas.height = Math.floor(h * dpr);
    this.minimapCanvas.style.width = `${w}px`;
    this.minimapCanvas.style.height = `${h}px`;

    const ctx = this.minimapCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0d1117";
    ctx.fillRect(0, 0, w, h);

    if (this.minimap.length) {
      const bw = w / this.minimap.length;
      ctx.fillStyle = "rgba(56, 189, 248, 0.45)";
      for (let i = 0; i < this.minimap.length; i++) {
        const bh = Math.max(1, (this.minimap[i] / 100) * (h - 6));
        ctx.fillRect(i * bw, h - bh, Math.max(1, bw - 0.5), bh);
      }
    }

    const x0 = (this.viewStart / this.durationUs) * w;
    const x1 = (this.viewEnd / this.durationUs) * w;
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    ctx.fillRect(0, 0, x0, h);
    ctx.fillRect(x1, 0, w - x1, h);

    ctx.strokeStyle = "#58a6ff";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0 + 0.5, 1, Math.max(4, x1 - x0 - 1), h - 2);
  }

  _renderMainCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvasWrap.clientWidth || 800;
    const h = this.totalHeight;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;

    const ctx = this.canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0d1117";
    ctx.fillRect(0, 0, w, h);

    const plotW = Math.max(1, w - this.labelWidth);
    const spanUs = Math.max(1e-6, this.viewEnd - this.viewStart);

    // 1. Time Ruler + Vertical Grid Lines
    ctx.fillStyle = "#161b22";
    ctx.fillRect(0, 0, w, this.rulerHeight);
    ctx.strokeStyle = "#21262d";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, this.rulerHeight - 0.5);
    ctx.lineTo(w, this.rulerHeight - 0.5);
    ctx.stroke();

    const targetTicks = Math.max(3, Math.floor(plotW / 105));
    const stepUs = niceStep(spanUs / targetTicks);
    const firstTick = Math.ceil(this.viewStart / stepUs) * stepUs;
    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    for (let t = firstTick; t <= this.viewEnd; t += stepUs) {
      const x = Math.round(this._usToX(t, plotW)) + 0.5;
      if (x < this.labelWidth + 4 || x > w - 12) continue;
      ctx.strokeStyle = "rgba(48, 54, 61, 0.55)";
      ctx.beginPath();
      ctx.moveTo(x, this.rulerHeight);
      ctx.lineTo(x, h);
      ctx.stroke();

      ctx.strokeStyle = "#484f58";
      ctx.beginPath();
      ctx.moveTo(x, this.rulerHeight - 6);
      ctx.lineTo(x, this.rulerHeight);
      ctx.stroke();

      ctx.fillStyle = "#8b949e";
      ctx.fillText(`+${fmtTimeUs(t)}`, x + 4, this.rulerHeight / 2);
    }

    // 2. Render Tracks
    for (const layout of this.trackLayouts) {
      const { track, y, height } = layout;

      // Track bottom divider
      ctx.strokeStyle = "#21262d";
      ctx.beginPath();
      ctx.moveTo(0, y + height + 0.5);
      ctx.lineTo(w, y + height + 0.5);
      ctx.stroke();

      // GPU Idle Gaps overlay on GPU tracks
      if (track.kind === "gpu" && this.idleGaps.length) {
        ctx.fillStyle = "rgba(248, 81, 73, 0.14)";
        for (const [gStart, gDur] of this.idleGaps) {
          if (gStart + gDur < this.viewStart || gStart > this.viewEnd) continue;
          const gx0 = Math.max(this.labelWidth, this._usToX(gStart, plotW));
          const gx1 = Math.min(w, this._usToX(gStart + gDur, plotW));
          if (gx1 > gx0) {
            ctx.fillRect(gx0, y, gx1 - gx0, height);
            ctx.fillStyle = "rgba(248, 81, 73, 0.65)";
            ctx.fillRect(gx0, y, gx1 - gx0, 2);
            ctx.fillStyle = "rgba(248, 81, 73, 0.14)";
          }
        }
      }

      // Hardware waveform track
      if (track.kind === "hw") {
        this._renderHardwareTrack(ctx, y, height, plotW);
      } else {
        // Clip plot region so slices never bleed into left label column
        ctx.save();
        ctx.beginPath();
        ctx.rect(this.labelWidth, y, plotW, height);
        ctx.clip();

        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textBaseline = "middle";

        for (const ev of track.events) {
          const [startUs, durUs, nameIdx, catIdx, , depth] = ev;
          if (startUs + durUs < this.viewStart || startUs > this.viewEnd) continue;
          const cat = this.strings[catIdx];
          if (this.hiddenCategories.has(cat)) continue;

          const x0 = Math.max(this.labelWidth, this._usToX(startUs, plotW));
          const x1 = Math.min(w, this._usToX(startUs + durUs, plotW));
          const bw = Math.max(1.2, x1 - x0);
          const row = track.collapsed ? 0 : depth;
          const ry = y + this.trackPad + row * (this.rowHeight + this.rowGap);

          const name = this.strings[nameIdx];
          const isMatch = !this.searchQuery || name.toLowerCase().includes(this.searchQuery);
          const isSel = this.selectedEvent && this.selectedEvent.ev === ev;

          ctx.globalAlpha = isMatch ? 0.94 : 0.18;
          ctx.fillStyle = colorFor(cat, track.kind, depth);
          ctx.fillRect(x0, ry, bw, this.rowHeight);

          if (isSel) {
            ctx.globalAlpha = 1;
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 1.8;
            ctx.strokeRect(x0 + 0.5, ry + 0.5, Math.max(2, bw - 1), this.rowHeight - 1);
          } else if (this.searchQuery && isMatch) {
            ctx.globalAlpha = 1;
            ctx.strokeStyle = "#fbbf24";
            ctx.lineWidth = 1.2;
            ctx.strokeRect(x0 + 0.5, ry + 0.5, Math.max(2, bw - 1), this.rowHeight - 1);
          }

          if (bw >= 34) {
            ctx.globalAlpha = isMatch ? 0.96 : 0.25;
            ctx.fillStyle = "#f8fafc";
            const maxChars = Math.floor((bw - 8) / 6.6);
            if (maxChars >= 3) {
              const label = name.length > maxChars ? `${name.slice(0, maxChars - 1)}…` : name;
              ctx.fillText(label, x0 + 4, ry + this.rowHeight / 2);
            }
          }
        }
        ctx.restore();
      }

      // Left fixed Track Label Column
      ctx.fillStyle = "#161b22";
      ctx.fillRect(0, y, this.labelWidth, height);
      ctx.strokeStyle = "#30363d";
      ctx.beginPath();
      ctx.moveTo(this.labelWidth - 0.5, y);
      ctx.lineTo(this.labelWidth - 0.5, y + height);
      ctx.stroke();

      ctx.fillStyle = "#e6edf3";
      ctx.font = "600 12px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
      ctx.textBaseline = "top";
      const prefix = track.kind === "hw" ? "" : track.collapsed ? "▸ " : "▾ ";
      ctx.fillText(`${prefix}${track.label}`, 10, y + 8);
      if (track.shown != null) {
        ctx.fillStyle = "#7d8590";
        ctx.font = "10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(`${track.shown} / ${track.total_raw}`, 10, y + 25);
      }
    }

    // Ruler corner cell
    ctx.fillStyle = "#161b22";
    ctx.fillRect(0, 0, this.labelWidth, this.rulerHeight - 1);
    ctx.fillStyle = "#7d8590";
    ctx.font = "600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    ctx.fillText("TRACKS", 12, this.rulerHeight / 2);

    // 3. Measure Range Overlay
    if (this.measureRange) {
      const lo = Math.min(this.measureRange[0], this.measureRange[1]);
      const hi = Math.max(this.measureRange[0], this.measureRange[1]);
      const x0 = Math.max(this.labelWidth, this._usToX(lo, plotW));
      const x1 = Math.min(w, this._usToX(hi, plotW));
      ctx.fillStyle = "rgba(88, 166, 255, 0.16)";
      ctx.fillRect(x0, this.rulerHeight, Math.max(1, x1 - x0), h - this.rulerHeight);
      ctx.strokeStyle = "#58a6ff";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 + 0.5, this.rulerHeight);
      ctx.lineTo(x0 + 0.5, h);
      ctx.moveTo(x1 + 0.5, this.rulerHeight);
      ctx.lineTo(x1 + 0.5, h);
      ctx.stroke();
    }

    // 4. Hover Crosshair
    if (this.hoverX >= this.labelWidth) {
      ctx.strokeStyle = "rgba(230, 237, 243, 0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(this.hoverX + 0.5, this.rulerHeight);
      ctx.lineTo(this.hoverX + 0.5, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  _renderHardwareTrack(ctx, y, height, plotW) {
    const pts = this.hwTrack;
    if (pts.length < 2) return;
    const t0 = pts[0].ts_ms;
    const spanMs = Math.max(1, pts[pts.length - 1].ts_ms - t0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(this.labelWidth, y, plotW, height);
    ctx.clip();

    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const relUs = ((pts[i].ts_ms - t0) / spanMs) * this.durationUs;
      const px = this._usToX(relUs, plotW);
      const util = Math.max(0, Math.min(100, pts[i].util || 0));
      const py = y + height - 6 - (util / 100) * (height - 14);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
  }
}
