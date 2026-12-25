/**
 * Two traces, one engine step each, on a shared time axis.
 * Upper panel: the whole step. Lower panel: a movable zoom window.
 */
import { apiJson } from "./api.js";
import { escapeHtml } from "./charts.js";
import { t } from "./i18n.js";
import { CATEGORY_COLORS } from "./timeline.js";

/** Categories worth their own lane, by priority; the first one present is used. */
const FOCUS_ORDER = ["LoRA", "MoE", "Attention"];
const LABEL_W = 150;
const ROW_H = 24;
const GROUP_GAP = 16;
const AXIS_H = 24;

const css = (name, fb) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;
const color = (cat) => CATEGORY_COLORS[cat] || CATEGORY_COLORS.Other;
const ms = (us) => (us / 1000).toFixed(2);

const KIND_COLORS = { prefill: "#f59e0b", mixed: "#a855f7", decode: "#38bdf8", step: "#94a3b8" };

function shortName(name) {
  return name
    .replace(/^void /, "")
    .replace(/^\(anonymous namespace\)::/, "")
    .replace(/^at::native::(\(anonymous namespace\)::)?/, "")
    .replace(/^rdna::/, "rdna_")
    .replace(/^_+/, "")
    .replace(/(_kernel)?(\.kd|[<(].*)$/, "")
    .replace(/_+$/, "");
}

/** Cut a step into repeated layers: most kernels of a decoder run once per layer. */
function countNames(events) {
  const counts = new Map();
  for (const e of events) counts.set(e[2], (counts.get(e[2]) || 0) + 1);
  return counts;
}

function splitLayers(events, other) {
  let counts = countNames(events);
  // Kernels that run equally often in both steps cut both at the same place,
  // even when one step also runs a drafter or an extra module.
  const theirs = countNames(other);
  const shared = new Map([...counts].filter(([name, n]) => n >= 8 && theirs.get(name) === n));
  if (shared.size) counts = shared;
  const votes = new Map();
  for (const n of counts.values()) if (n >= 8) votes.set(n, (votes.get(n) || 0) + 1);
  // Hybrid models mix layer kinds: a kernel in every fourth layer repeats less
  // often than the shared ones, so take the largest well-supported count.
  const top = Math.max(...votes.values());
  const layers = Math.max(...[...votes].filter(([, v]) => v >= Math.max(1, 0.6 * top)).map(([n]) => n));
  if (!votes.size) return [];
  const anchor = events.find((e) => counts.get(e[2]) === layers)[2];
  const starts = events.flatMap((e, i) => (e[2] === anchor ? [i] : []));
  const size = starts[1] - starts[0];
  return starts.map((s, i) => events.slice(s, starts[i + 1] ?? s + size));
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((k) => k * p).find((v) => v >= raw);
}

export class StepCompare {
  constructor(root, runs) {
    this.root = root;
    this.runs = runs;
    this.steps = [];
    this.onResize = () => this.render();
    window.addEventListener("resize", this.onResize);
    this.load();
  }

  async load(label) {
    const card = this.root.querySelector("#step-compare");
    if (card) {
      card.style.opacity = "0.45";
      card.dataset.ready = "0";
    } else {
      this.root.innerHTML = `<div class="card"><div class="empty-state">${escapeHtml(t("prof_loading"))}…</div></div>`;
    }
    const q = label ? `?label=${encodeURIComponent(label)}` : "";
    try {
      this.steps = await Promise.all(this.runs.map((r) => apiJson(`/api/profiles/${encodeURIComponent(r.id)}/step${q}`)));
    } catch {
      this.root.innerHTML = `<div class="card"><div class="empty-state">${escapeHtml(t("step_none"))}</div></div>`;
      return;
    }
    if (this.destroyed) return;
    this.label = this.steps[0].label;
    this.focus = FOCUS_ORDER.find((c) => this.steps.some((s) => s.categories[c])) || FOCUS_ORDER[0];
    this.end = Math.max(...this.steps.map((s) => s.span_us));
    // Open on the first layer: it is the one place where both steps still line up.
    const first = Math.min(...this.steps.map((s) => s.kernel_events.find((k) => k[3] === this.focus)?.[0] ?? 0));
    const start = Math.max(0, first - 20);
    this.win = [start, Math.min(this.end, start + 640)];
    this.mount();
    this.render();
  }

  mount() {
    const [a, b] = this.steps;
    const shared = a.available.filter((x) => b.available.some((y) => y.label === x.label));
    const cats = [...new Set(this.steps.flatMap((s) => Object.keys(s.categories)))].sort(
      (x, y) => (a.categories[y]?.us || 0) - (a.categories[x]?.us || 0)
    );
    const card = (s, i) => `
      <div class="kpi-card">
        <div class="kpi-label">${"AB"[i]} · ${escapeHtml(this.runs[i].name)}${s.label === this.label && a.label === b.label ? "" : ` · ${escapeHtml(s.label)}`}</div>
        <div class="kpi-value">${ms(s.span_us)} ms</div>
        <div class="kpi-sub">${escapeHtml(t("step_busy"))} ${ms(s.busy_us)} · ${escapeHtml(t("step_idle"))} ${ms(s.span_us - s.busy_us)} · ${s.kernels} ${escapeHtml(t("step_kernels"))}</div>
      </div>`;
    const cell = (s, c) => {
      const v = s.categories[c];
      return `<td class="num">${v ? ms(v.us) : "—"}</td><td class="num muted">${v ? v.n : "—"}</td>`;
    };
    const delta = (c) => {
      const d = (b.categories[c]?.us || 0) - (a.categories[c]?.us || 0);
      return `<td class="num" style="color:${d <= 0 ? "var(--green)" : "var(--red)"};">${d > 0 ? "+" : ""}${ms(d)}</td>`;
    };
    const offset = this.steps.some((s) => s.clock_offset_us > 0);
    this.root.innerHTML = `
      <div class="card" id="step-compare" data-ready="1">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("step_title"))}</h3>
          <select id="step-label" style="width:auto;">${a.label === b.label ? "" : `<option value="" selected>${escapeHtml(a.label)} / ${escapeHtml(b.label)}</option>`}${shared
            .map((x) => `<option ${a.label === b.label && x.label === this.label ? "selected" : ""}>${escapeHtml(x.label)}</option>`)
            .join("")}</select>
          <span class="card-hint">${escapeHtml(t("step_hint"))}${offset ? ` · ${escapeHtml(t("step_offset"))}` : ""}</span>
        </div>
        <div class="grid-2">${card(a, 0)}${card(b, 1)}</div>
        <div class="card-hint">${escapeHtml(t("step_sequence"))}</div>
        <canvas id="step-seq" style="width:100%;display:block;"></canvas>
        <div class="card-hint">${escapeHtml(a.label === b.label ? this.label : `${a.label} / ${b.label}`)}</div>
        <canvas id="step-full" style="width:100%;display:block;"></canvas>
        <canvas id="step-host" style="width:100%;display:block;"></canvas>
        <canvas id="step-zoom" style="width:100%;display:block;cursor:grab;touch-action:none;"></canvas>
        <div style="display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;">${cats
          .map((c) => `<span><span class="tl-swatch" style="display:inline-block;background:${color(c)};"></span> ${escapeHtml(c)}</span>`)
          .join("")}</div>
        <div id="step-layer-box"></div>
        <div class="table-wrap"><table>
          <thead><tr><th>${escapeHtml(t("step_share"))}</th><th class="num">A ms</th><th class="num">A #</th><th class="num">B ms</th><th class="num">B #</th><th class="num">Δ ms</th></tr></thead>
          <tbody>${cats.map((c) => `<tr><td><span class="tl-swatch" style="display:inline-block;background:${color(c)};"></span> ${escapeHtml(c)}</td>${cell(a, c)}${cell(b, c)}${delta(c)}</tr>`).join("")}</tbody>
        </table></div>
      </div>`;
    this.root.querySelector("#step-label").onchange = (e) => this.load(e.target.value);
    this.layers = this.steps.map((s, i) => splitLayers(s.kernel_events, this.steps[1 - i].kernel_events));
    this.layer = Math.min(...this.layers.map((l) => l.length)) > 2 ? 1 : -1;
    this.renderLayer();
    this.bind(this.root.querySelector("#step-zoom"), this.root.querySelector("#step-full"));
  }

  /** Waterfall of one decoder layer, both runs on the same scale. */
  renderLayer() {
    const box = this.root.querySelector("#step-layer-box");
    if (this.layer < 0) {
      box.innerHTML = "";
      return;
    }
    const picks = this.layers.map((l) => l[this.layer]);
    const spans = picks.map((k) => k[k.length - 1][0] + k[k.length - 1][1] - k[0][0]);
    const scale = Math.max(...spans);
    const column = (k, i) => {
      const busy = k.reduce((s, e) => s + e[1], 0);
      const rows = k
        .map(([ts, dur, name, cat]) => {
          const left = (100 * (ts - k[0][0])) / scale;
          const strong = cat === this.focus ? "font-weight:700;" : "";
          return `<div style="display:grid;grid-template-columns:190px 1fr 46px;align-items:center;height:19px;gap:8px;${strong}">
            <span class="mono" title="${escapeHtml(name)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;">${escapeHtml(shortName(name))}</span>
            <span style="position:relative;height:13px;background:var(--tl-grid);border-radius:2px;"><span style="position:absolute;left:${left}%;width:${Math.max(0.5, (100 * dur) / scale)}%;height:100%;background:${color(cat)};border-radius:2px;"></span></span>
            <span class="mono" style="text-align:right;font-size:11.5px;">${dur.toFixed(1)}</span>
          </div>`;
        })
        .join("");
      return `<div><div style="margin-bottom:6px;"><b>${"AB"[i]} · ${escapeHtml(this.runs[i].name)}</b> <span class="muted">${spans[i].toFixed(0)} µs · ${k.length} ${escapeHtml(t("step_kernels"))} · ${escapeHtml(t("step_idle"))} ${(spans[i] - busy).toFixed(0)} µs</span></div>${rows}</div>`;
    };
    const total = Math.min(...this.layers.map((l) => l.length));
    box.innerHTML = `
      <div style="display:flex;align-items:center;gap:12px;margin:8px 0;">
        <h3 class="card-title">${escapeHtml(t("step_layer"))}</h3>
        <select id="step-layer" style="width:auto;">${Array.from({ length: total }, (_, n) => `<option value="${n}" ${n === this.layer ? "selected" : ""}>${escapeHtml(t("step_layer_n").replace("{n}", n))}</option>`).join("")}</select>
        <span class="card-hint">${escapeHtml(t("step_layer_hint"))}</span>
      </div>
      <div class="grid-2" id="step-waterfall">${picks.map(column).join("")}</div>`;
    box.querySelector("#step-layer").onchange = (e) => {
      this.layer = Number(e.target.value);
      this.renderLayer();
    };
  }

  /** One block per engine step over the whole request. */
  sequence(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = AXIS_H + this.steps.length * (ROW_H + 8) + 2;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
    const g = canvas.getContext("2d");
    g.scale(dpr, dpr);
    const plotW = w - LABEL_W - 8;
    const end = Math.max(...this.steps.map((s) => Math.max(...s.sequence.map((q) => q[0] + q[1]))));
    const x = (us) => LABEL_W + (us / end) * plotW;
    g.font = `12px ${css("--font-sans", "sans-serif")}`;
    g.textBaseline = "middle";
    const tick = niceStep(end / 9);
    g.textAlign = "center";
    for (let v = 0; v <= end; v += tick) {
      g.fillStyle = css("--muted", "#999");
      g.fillText(`${Math.round(v / 1000)} ms`, Math.min(w - 26, Math.max(LABEL_W + 16, x(v))), 9);
    }
    this.steps.forEach((s, i) => {
      const y = AXIS_H + i * (ROW_H + 8);
      g.textAlign = "left";
      g.fillStyle = css("--text", "#ddd");
      g.fillText(`${"AB"[i]}`, 2, y + ROW_H / 2);
      let run = null;
      const flush = () => {
        if (!run) return;
        const text = run.n > 1 ? `${run.label}  ×${run.n}` : run.label;
        const wide = x(run.end) - x(run.start);
        if (wide > g.measureText(text).width + 10) {
          g.fillStyle = "#0f172a";
          g.fillText(text, x(run.start) + 5, y + ROW_H / 2);
        }
      };
      for (const [ts, dur, kind, label] of s.sequence) {
        g.fillStyle = KIND_COLORS[kind] || KIND_COLORS.step;
        g.globalAlpha = kind === "decode" && !label.endsWith("× 1") ? 1 : kind === "decode" ? 0.5 : 1;
        g.fillRect(x(ts), y, Math.max(1, x(ts + dur) - x(ts) - 0.8), ROW_H);
        g.globalAlpha = 1;
      }
      for (const [ts, dur, , label] of s.sequence) {
        if (run && run.label === label) {
          run.end = ts + dur;
          run.n += 1;
        } else {
          flush();
          run = { label, start: ts, end: ts + dur, n: 1 };
        }
      }
      flush();
    });
  }

  /** Host launch calls of the step, on the same time scale as the step above. */
  host(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = this.steps.length * (ROW_H + 6) + 12;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
    const g = canvas.getContext("2d");
    g.scale(dpr, dpr);
    const plotW = w - LABEL_W - 8;
    g.font = `12px ${css("--font-sans", "sans-serif")}`;
    g.textBaseline = "middle";
    this.steps.forEach((s, i) => {
      const y = i * (ROW_H + 6);
      const px = (us) => (us / this.end) * plotW;
      g.fillStyle = css("--text", "#ddd");
      g.fillText(`${"AB"[i]}  ${t("step_host")}`, 2, y + ROW_H / 2);
      g.fillStyle = css("--tl-grid", "rgba(128,128,128,.12)");
      g.fillRect(LABEL_W, y, plotW, ROW_H);
      g.save();
      g.beginPath();
      g.rect(LABEL_W, y, plotW, ROW_H);
      g.clip();
      for (const [ts, dur, name] of s.launch_events) {
        g.fillStyle = /Graph/.test(name) ? "#16a34a" : "#1d4ed8";
        g.fillRect(LABEL_W + px(ts), y, Math.max(0.7, px(dur)), ROW_H);
      }
      g.restore();
      const label = `${s.launch_events.length} ${t("step_calls")} · ${ms(s.launch_span_us)} ms`;
      const at = LABEL_W + Math.min(px(s.launch_span_us) + 10, plotW - g.measureText(label).width - 6);
      g.fillStyle = css("--panel", "#fff");
      if (at < LABEL_W + px(s.launch_span_us)) g.fillRect(at - 5, y + 3, g.measureText(label).width + 10, ROW_H - 6);
      g.fillStyle = css("--text", "#ddd");
      g.fillText(label, at, y + ROW_H / 2);
    });
  }

  bind(zoom, full) {
    const plot = (el) => el.clientWidth - LABEL_W;
    const move = (start, len) => {
      const s = Math.max(0, Math.min(this.end - len, start));
      this.win = [s, s + len];
      this.render();
    };
    zoom.addEventListener("wheel", (e) => {
      e.preventDefault();
      const len = this.win[1] - this.win[0];
      const next = Math.max(40, Math.min(this.end, len * (e.deltaY > 0 ? 1.25 : 0.8)));
      const f = Math.max(0, e.offsetX - LABEL_W) / plot(zoom);
      move(this.win[0] + f * (len - next), next);
    }, { passive: false });
    zoom.addEventListener("pointerdown", (e) => {
      const x0 = e.clientX;
      const s0 = this.win[0];
      const len = this.win[1] - s0;
      zoom.setPointerCapture(e.pointerId);
      zoom.onpointermove = (m) => move(s0 - ((m.clientX - x0) / plot(zoom)) * len, len);
      zoom.onpointerup = () => { zoom.onpointermove = null; };
    });
    full.addEventListener("click", (e) => {
      const len = this.win[1] - this.win[0];
      move(((e.offsetX - LABEL_W) / plot(full)) * this.end - len / 2, len);
    });
  }

  panel(canvas, from, to, showWindow) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = AXIS_H + this.steps.length * (2 * ROW_H + 4) + GROUP_GAP + 4;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
    const g = canvas.getContext("2d");
    g.scale(dpr, dpr);
    const plotW = w - LABEL_W - 8;
    const x = (us) => LABEL_W + ((us - from) / (to - from)) * plotW;
    const text = css("--text", "#ddd");
    const muted = css("--muted", "#999");
    g.font = `12px ${css("--font-sans", "sans-serif")}`;
    g.textBaseline = "middle";
    const tick = niceStep((to - from) / 9);
    for (let v = Math.ceil(from / tick) * tick; v <= to; v += tick) {
      g.fillStyle = css("--tl-grid", "rgba(128,128,128,.2)");
      g.fillRect(x(v), AXIS_H - 4, 1, h - AXIS_H);
      g.fillStyle = muted;
      g.textAlign = "center";
      g.fillText(`${+(v / 1000).toFixed(3)} ms`, Math.min(w - 26, Math.max(LABEL_W + 20, x(v))), 9);
    }
    this.steps.forEach((s, i) => {
      const top = AXIS_H + i * (2 * ROW_H + 4 + GROUP_GAP);
      [null, this.focus].forEach((only, r) => {
        const y = top + r * (ROW_H + 4);
        g.fillStyle = css("--tl-grid", "rgba(128,128,128,.12)");
        g.fillRect(LABEL_W, y, plotW, ROW_H);
        g.textAlign = "left";
        g.fillStyle = r ? muted : text;
        g.fillText(r ? this.focus : `${"AB"[i]}  ${t("step_all")}`, r ? 19 : 2, y + ROW_H / 2);
        g.save();
        g.beginPath();
        g.rect(LABEL_W, y, plotW, ROW_H);
        g.clip();
        for (const [ts, dur, name, cat] of s.kernel_events) {
          if (ts + dur < from || ts > to || (only && cat !== only)) continue;
          const x0 = x(ts);
          const wide = Math.max(0.6, x(ts + dur) - x0 - (showWindow ? 0 : 0.6));
          g.fillStyle = color(cat);
          g.fillRect(x0, y, wide, ROW_H);
          const short = shortName(name).replace("rdna_lora_", "").replace("lora_", "").replace("_decode", "");
          if (wide > g.measureText(short).width + 8) {
            g.fillStyle = "#0f172a";
            g.fillText(short, x0 + 4, y + ROW_H / 2);
          }
        }
        g.restore();
      });
      if (s.span_us < to) {
        g.fillStyle = text;
        g.fillRect(x(s.span_us), top - 2, 1.5, 2 * ROW_H + 8);
      }
    });
    if (showWindow) {
      g.strokeStyle = text;
      g.lineWidth = 1.5;
      g.strokeRect(x(this.win[0]), AXIS_H - 5, Math.max(3, x(this.win[1]) - x(this.win[0])), h - AXIS_H + 2);
    }
  }

  render() {
    const full = this.root.querySelector("#step-full");
    if (!full || !this.steps.length) return;
    this.sequence(this.root.querySelector("#step-seq"));
    this.panel(full, 0, this.end, true);
    this.host(this.root.querySelector("#step-host"));
    this.panel(this.root.querySelector("#step-zoom"), ...this.win, false);
  }

  destroy() {
    this.destroyed = true;
    window.removeEventListener("resize", this.onResize);
    this.root.innerHTML = "";
  }
}
