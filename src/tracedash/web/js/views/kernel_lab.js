/**
 * Standalone Single-Kernel Microarchitecture Profiler (Kernel Lab / 单算子剖析).
 * Decoupled from vLLM and vLLM-Omni instances:
 * - Launches standalone rocprofv3 --att (+ optional --pmc) on Python/Triton snippets or CLI commands
 * - Scans & zero-copy imports any local ui_output_agent_*_dispatch_* ATT directories
 * - Renders 60fps Canvas CU/Pipe-Utilization timeline, ISA <-> Source correlation with SVG waitcnt arcs,
 *   Total/Nonhidden Hidden Latency mode, Flamegraph, Hotspot histogram, Occupancy & Wave States, and PMC counters.
 */

import { apiJson } from "../api.js";
import { disposeChartsIn, escapeHtml, initChart } from "../charts.js";
import { getLang, t } from "../i18n.js";
import { KernelWaveCanvas, STALL_STYLES, TOKEN_PALETTE, stallLegendHtml } from "../kernel_wave_canvas.js";

function getChartTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (k, fb) => cs.getPropertyValue(k).trim() || fb;
  return {
    text: v("--text", "#f4f4f6"),
    label: v("--chart-label", "#9494a4"),
    axis: v("--chart-axis", "rgba(255,255,255,0.14)"),
    grid: v("--chart-grid", "rgba(255,255,255,0.07)"),
    tooltipBg: v("--chart-tooltip-bg", "rgba(18,18,24,0.96)"),
  };
}

const KIND_LABELS = {
  matrix: "MATRIX",
  vector: "VALU",
  memory: "VMEM",
  lds: "LDS",
  scalar_memory: "SMEM",
  scalar_alu: "SALU",
  branch: "BRANCH",
  wait: "WAIT",
  control: "CTRL",
  scratch: "SCRATCH",
  other: "OTHER",
  label: "LABEL",
  comment: "INFO",
};

const KIND_BAR_COLORS = {
  matrix: TOKEN_PALETTE[13].color,
  vector: TOKEN_PALETTE[6].color,
  memory: TOKEN_PALETTE[3].color,
  lds: TOKEN_PALETTE[5].color,
  scalar_memory: TOKEN_PALETTE[1].color,
  scalar_alu: TOKEN_PALETTE[2].color,
  branch: TOKEN_PALETTE[7].color,
  wait: "#f59e0b",
  control: TOKEN_PALETTE[9].color,
  scratch: "#be123c",
  other: "#64748b",
  file: "#0ea5e9",
  source_line: "#6366f1",
  root: "#334155",
};

const LAST_SCAN_KEY = "tracedash_kl_last_dir";
const DERIVED_FORMULAS_KEY = "tracedash_kl_derived_formulas";
const DEFAULT_DERIVED_FORMULAS = `VALU_per_wave := SQ_INSTS_VALU / max(SQ_WAVES, 1)
LDS_per_wave := SQ_INSTS_LDS / max(SQ_WAVES, 1)
SALU_per_wave := SQ_INSTS_SALU / max(SQ_WAVES, 1)
LDS_to_VALU_pct := 100 * SQ_INSTS_LDS / max(SQ_INSTS_VALU, 1)`;

/** Safe arithmetic evaluator for RCV-style derived counter expressions (no eval/Function). */
function evalDerivedExpr(expr, vars) {
  const tokens = [];
  const re = /\s*([0-9]+(?:\.[0-9]+)?|[A-Za-z_][A-Za-z0-9_]*|[+\-*/(),])\s*/g;
  let pos = 0;
  while (pos < expr.length) {
    re.lastIndex = pos;
    const m = re.exec(expr);
    if (!m || m.index !== pos) return NaN;
    tokens.push(m[1]);
    pos = re.lastIndex;
  }
  let idx = 0;
  const peek = () => tokens[idx];
  const take = () => tokens[idx++];

  function parseExpr() {
    let val = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = take();
      const rhs = parseTerm();
      val = op === "+" ? val + rhs : val - rhs;
    }
    return val;
  }
  function parseTerm() {
    let val = parseUnary();
    while (peek() === "*" || peek() === "/") {
      const op = take();
      const rhs = parseUnary();
      val = op === "*" ? val * rhs : rhs === 0 ? NaN : val / rhs;
    }
    return val;
  }
  function parseUnary() {
    if (peek() === "-") {
      take();
      return -parseUnary();
    }
    if (peek() === "+") {
      take();
      return parseUnary();
    }
    return parsePrimary();
  }
  function parsePrimary() {
    const tok = peek();
    if (tok == null) return NaN;
    if (tok === "(") {
      take();
      const v = parseExpr();
      if (peek() === ")") take();
      return v;
    }
    if (/^[0-9]/.test(tok)) {
      take();
      return Number(tok);
    }
    if (/^[A-Za-z_]/.test(tok)) {
      take();
      if (peek() === "(") {
        take();
        const args = [];
        if (peek() !== ")") {
          args.push(parseExpr());
          while (peek() === ",") {
            take();
            args.push(parseExpr());
          }
        }
        if (peek() === ")") take();
        if (tok === "min") return Math.min(...args);
        if (tok === "max") return Math.max(...args);
        if (tok === "abs") return Math.abs(args[0] ?? NaN);
        return NaN;
      }
      return Object.prototype.hasOwnProperty.call(vars, tok) ? Number(vars[tok]) : NaN;
    }
    return NaN;
  }

  const res = parseExpr();
  return idx === tokens.length && Number.isFinite(res) ? res : NaN;
}

function evaluateDerivedFormulas(formulaText, rawCounters) {
  const vars = { ...rawCounters };
  const results = [];
  for (const rawLine of (formulaText || "").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const sep = line.includes(":=") ? ":=" : "=";
    const eq = line.indexOf(sep);
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim();
    const expr = line.slice(eq + sep.length).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    const val = evalDerivedExpr(expr, vars);
    if (Number.isFinite(val)) {
      vars[name] = val;
      if (!name.startsWith("_")) {
        results.push({ name, expr, value: val, ok: true });
      }
    } else if (!name.startsWith("_")) {
      results.push({ name, expr, value: null, ok: false });
    }
  }
  return results;
}

function highlightSourceLine(rawText) {
  const esc = escapeHtml(rawText || " ");
  // Comments (# or //)
  const hashIdx = esc.search(/(^|\s)(#|\/\/)/);
  let codePart = esc;
  let commentPart = "";
  if (hashIdx >= 0) {
    codePart = esc.slice(0, hashIdx);
    commentPart = `<span class="kl-src-cm">${esc.slice(hashIdx)}</span>`;
  }
  const tinted = codePart
    .replace(
      /\b(def|return|import|from|as|for|in|if|else|elif|with|const|constexpr|__global__|__device__|float|int|void)\b/g,
      '<span class="kl-src-kw">$1</span>'
    )
    .replace(/\b(tl\.[a-zA-Z0-9_]+|torch\.[a-zA-Z0-9_]+|@[a-zA-Z0-9_.]+)\b/g, '<span class="kl-src-fn">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/g, '<span class="kl-src-num">$1</span>');
  return tinted + commentPart;
}

function fmtInt(v) {
  return v == null ? "—" : Number(v).toLocaleString();
}

function fmtDurationNs(ns) {
  if (!ns || ns <= 0) return "—";
  if (ns >= 1e6) return `${(ns / 1e6).toFixed(2)} ms`;
  if (ns >= 1e3) return `${(ns / 1e3).toFixed(1)} µs`;
  return `${ns} ns`;
}

function contrastText(hex) {
  const c = (hex || "#475569").replace("#", "");
  if (c.length !== 6) return "#f8fafc";
  const r = parseInt(c.slice(0, 2), 16) / 255;
  const g = parseInt(c.slice(2, 4), 16) / 255;
  const b = parseInt(c.slice(4, 6), 16) / 255;
  const lin = (x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return (L + 0.05) / 0.058 >= 1.01 / (L + 0.05) ? "#0f172a" : "#f8fafc";
}

function fmtBytes(b) {
  if (b == null) return "—";
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KiB`;
  return `${b} B`;
}

export async function mountKernelLab(container, ctx) {
  const isZh = () => getLang() === "zh";
  const draft = (ctx.drafts.kernelLab ||= {
    captureOpen: false,
    glossaryOpen: false,
    captureTab: "playground", // "playground" | "command" | "scan"
    presetId: "triton_vector_add",
    code: "",
    command: "",
    name: "",
    kernelRegex: "add_kernel",
    targetCu: 1,
    simdSelect: 0,
    collectPmc: true,
    scanDir: localStorage.getItem(LAST_SCAN_KEY) || "/tmp",
    latencyMode: "nonhidden", // "nonhidden" | "total" | "mean"
    activeSubTab: "isa", // "isa" | "flame" | "occ" | "pmc"
    selectedCaptureId: null,
    selectedDispatchKey: null,
    waveMode: "cu",
    diffBaseKey: "",
    diffCandKey: "",
    lastDiff: null,
    derivedFormulas: localStorage.getItem(DERIVED_FORMULAS_KEY) || DEFAULT_DERIVED_FORMULAS,
  });
  const klPage = ctx.klPage || "inspect"; // "inspect" | "diff"

  let envData = null;
  let captures = [];
  let activeCapture = null;
  let activeOverview = null;
  let activeWave = null;
  let waveCanvas = null;
  let abCanvases = [];
  let abSeq = 0;
  const seScope = (ses) => (ses?.length ? `${t("kl_peak_scope")} SE${ses.join("/SE")}` : "");
  const destroyAb = () => {
    abSeq += 1;
    abCanvases.forEach((c) => c.destroy());
    abCanvases = [];
  };
  let pollTimer = null;
  let destroyed = false;

  // Interactive ISA/Source/Flamegraph state
  let selectedIsaLine = null;
  let selectedIterIdx = 0;
  let highlightedSourceLine = null; // { file, line }
  let activeSourceFile = null;
  let isaSearch = "";
  let isaPipeFilter = "all";
  let isaOnlyHot = false;
  let isaFoldLabels = true;
  let collapsedLabels = new Set();
  let flameZoomPath = []; // array of nodes from root

  container.innerHTML = `
    <div class="view-header">
      <div>
        <div class="row-gap">
          <h1>${escapeHtml(klPage === "diff" ? t("kl_diff_page_title") : t("kl_title"))}</h1>
          <span class="badge badge-green">${escapeHtml(t("kl_standalone_badge"))}</span>
        </div>
        <p class="subtitle">${escapeHtml(klPage === "diff" ? t("kl_diff_page_sub") : t("kl_sub"))}</p>
      </div>
      <div class="header-actions">
        <span id="kl-env-badge" class="badge">rocprofv3 …</span>
        ${
          klPage === "inspect"
            ? `<div class="kl-lat-toggle" title="切换指令延迟权重">
                <button class="btn btn-xs ${draft.latencyMode === "nonhidden" ? "btn-primary" : "btn-secondary"}" data-lat-mode="nonhidden">${escapeHtml(t("kl_mode_nonhidden"))}</button>
                <button class="btn btn-xs ${draft.latencyMode === "total" ? "btn-primary" : "btn-secondary"}" data-lat-mode="total">${escapeHtml(t("kl_mode_total"))}</button>
                <button class="btn btn-xs ${draft.latencyMode === "mean" ? "btn-primary" : "btn-secondary"}" data-lat-mode="mean">${escapeHtml(t("kl_mode_mean"))}</button>
              </div>`
            : ""
        }
        <button id="kl-toggle-glossary" class="btn btn-secondary btn-sm">? ${escapeHtml(t("kl_btn_glossary"))}</button>
        <button id="kl-toggle-cap" class="btn btn-primary btn-sm">+ ${escapeHtml(t("kl_btn_new_cap"))}</button>
      </div>
    </div>

    <div id="kl-glossary-drawer" class="card" style="display:none;"></div>
    <div id="kl-capture-drawer" class="card" style="display:none;"></div>
    <div id="kl-history-strip" class="history-pills"></div>
    <div id="kl-running-banner" class="card" style="display:none;"></div>
    <div id="kl-workspace"></div>
  `;

  const envBadgeEl = container.querySelector("#kl-env-badge");
  const glossaryEl = container.querySelector("#kl-glossary-drawer");
  const drawerEl = container.querySelector("#kl-capture-drawer");
  const historyEl = container.querySelector("#kl-history-strip");
  const runningEl = container.querySelector("#kl-running-banner");
  const workspaceEl = container.querySelector("#kl-workspace");
  const toggleCapBtn = container.querySelector("#kl-toggle-cap");
  const toggleGlossaryBtn = container.querySelector("#kl-toggle-glossary");

  function renderGlossaryDrawer() {
    glossaryEl.style.display = draft.glossaryOpen ? "flex" : "none";
    if (!draft.glossaryOpen) return;
    const items = isZh()
      ? [
          ["ATT / SQTT", "GPU 硬件级线程跟踪（Shader Quad Thread Trace），记录目标 CU/SIMD 上每条 Wave 的逐周期指令发射与停顿。"],
          ["Nonhidden vs Hidden Latency", "按管线优先级 (WMMA > VALU > VMEM/LDS > SALU) 扣除已被同 SIMD 其他忙碌管线掩盖的等待周期；优化应优先聚焦 Nonhidden 热点。"],
          ["s_waitcnt (vmcnt / lgkmcnt)", "硬件访存同步指令：`vmcnt` 等全局内存 Load，`lgkmcnt` 等 LDS/SMEM；左侧 SVG 弧线展示其等待的具体访存指令。"],
          ["CU / Pipe Util / Global View", "CU 看单 SIMD 各 Wave 逐周期执行与红纹 Stall；Pipe Util 隐藏停顿找硬件管线气泡；Global View 看全卡所有 CU 并发与尾波效应 (Tail Effect)。"],
          ["VGPR / LDS 占用率上限", "RDNA3/3.5 (gfx11) 每 SIMD 共 1536 VGPR（24 对齐）、每 WGP 64 KiB LDS、上限 16 Waves/SIMD；高 VGPR（如 256）会将并发波压到 ≤5/16。"],
          ["独立 CLI 启动命令", "`uv run tracedash kernel-lab --host 0.0.0.0 --port 9000 --att-dir /path/to/att`（零推理框架独立启动单算子工作台）"],
        ]
      : [
          ["ATT / SQTT", "Hardware Shader Quad Thread Trace capturing cycle-accurate wave instruction issue & stall tokens on a target CU/SIMD."],
          ["Nonhidden vs Hidden Latency", "Subtracts cycles hidden behind higher-priority busy pipes (WMMA > VALU > VMEM/LDS > SALU); optimize Nonhidden hotspots first."],
          ["s_waitcnt (vmcnt / lgkmcnt)", "Memory sync barriers: vmcnt waits on global VMEM loads, lgkmcnt waits on LDS/SMEM. SVG arcs link each wait to its source memory ops."],
          ["CU / Pipe Util / Global View", "CU shows per-slot wave execution + red stall stripes; Pipe Util hides stalls to expose pipeline bubbles; Global View shows all-CU launch balance & tail effect."],
          ["VGPR / LDS Occupancy Ceiling", "RDNA3/3.5 (gfx11) has 1536 VGPRs/SIMD (24-aligned), 64 KiB LDS/WGP, max 16 waves/SIMD. High VGPRs (e.g. 256) cap active waves to <=5/16."],
          ["Standalone CLI", "`uv run tracedash kernel-lab --host 0.0.0.0 --port 9000 --att-dir /path/to/att` launches Kernel Studio standalone with zero serving engines."],
        ];
    glossaryEl.innerHTML = `
      <div class="card-header">
        <strong>${escapeHtml(t("kl_glossary_title"))}</strong>
        <div class="row-gap">
          <button class="btn btn-primary btn-xs" id="kl-open-full-guide">${isZh() ? "打开完整使用指南与排障表 →" : "Open Full Guide & Triage Matrix →"}</button>
          <button class="btn btn-secondary btn-xs" id="kl-close-glossary">&times;</button>
        </div>
      </div>
      <div class="kl-glossary-grid">
        ${items
          .map(
            ([k, desc]) =>
              `<div class="kl-gloss-item"><strong class="mono" style="color:var(--accent);">${escapeHtml(k)}</strong><div class="muted" style="font-size:11.5px;line-height:1.5;">${escapeHtml(desc)}</div></div>`
          )
          .join("")}
      </div>
    `;
    glossaryEl.querySelector("#kl-open-full-guide")?.addEventListener("click", () => {
      draft.glossaryOpen = false;
      ctx.navigate("kernel_guide");
    });
    glossaryEl.querySelector("#kl-close-glossary")?.addEventListener("click", () => {
      draft.glossaryOpen = false;
      renderGlossaryDrawer();
    });
  }

  toggleGlossaryBtn.addEventListener("click", () => {
    draft.glossaryOpen = !draft.glossaryOpen;
    renderGlossaryDrawer();
  });
  renderGlossaryDrawer();

  function setDrawerOpen(open) {
    draft.captureOpen = open;
    drawerEl.style.display = open ? "flex" : "none";
    toggleCapBtn.textContent = open ? t("prof_close_form") : `+ ${t("kl_btn_new_cap")}`;
    if (open) renderCaptureDrawer();
  }

  toggleCapBtn.addEventListener("click", () => setDrawerOpen(!draft.captureOpen));

  container.querySelectorAll("[data-lat-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      draft.latencyMode = btn.dataset.latMode;
      container.querySelectorAll("[data-lat-mode]").forEach((b) => {
        const on = b.dataset.latMode === draft.latencyMode;
        b.classList.toggle("btn-primary", on);
        b.classList.toggle("btn-secondary", !on);
      });
      if (activeOverview) renderSubTabContent();
    });
  });

  // -------------------------------------------------------------------------
  // Capture / Scan Directory Drawer
  // -------------------------------------------------------------------------
  async function renderCaptureDrawer() {
    const presets = envData?.presets || [];
    if (!draft.code && presets.length) {
      const p0 = presets.find((x) => x.id === draft.presetId) || presets[0];
      draft.presetId = p0.id;
      draft.code = p0.code;
      draft.kernelRegex = p0.kernel_regex || "";
    }

    const rocOk = envData?.rocprof?.available;

    drawerEl.innerHTML = `
      <div class="card-header">
        <div class="tabs">
          <button class="tab-btn ${draft.captureTab === "playground" ? "active" : ""}" data-cap-tab="playground">${escapeHtml(t("kl_tab_playground"))}</button>
          <button class="tab-btn ${draft.captureTab === "command" ? "active" : ""}" data-cap-tab="command">${escapeHtml(t("kl_tab_command"))}</button>
          <button class="tab-btn ${draft.captureTab === "scan" ? "active" : ""}" data-cap-tab="scan">${escapeHtml(t("kl_tab_scan"))}</button>
        </div>
        <span class="hint mono">${rocOk ? escapeHtml(envData.rocprof.rocprofv3_path) : escapeHtml(t("kl_no_rocprof"))}</span>
      </div>
      <div id="kl-drawer-body"></div>
    `;

    drawerEl.querySelectorAll("[data-cap-tab]").forEach((b) => {
      b.addEventListener("click", () => {
        draft.captureTab = b.dataset.capTab;
        renderCaptureDrawer();
      });
    });

    const bodyEl = drawerEl.querySelector("#kl-drawer-body");

    if (draft.captureTab === "playground") {
      const chips = presets
        .map(
          (p) =>
            `<button type="button" class="stage-chip ${p.id === draft.presetId ? "active" : ""}" data-preset="${escapeHtml(p.id)}">${escapeHtml(isZh() ? p.title : p.title_en)}</button>`
        )
        .join("");
      const curPreset = presets.find((p) => p.id === draft.presetId);
      bodyEl.innerHTML = `
        <div class="form-stack">
          <div class="stage-check-row">
            <span class="muted" style="font-size:11.5px;font-weight:600;">${escapeHtml(t("kl_presets"))}:</span>
            ${chips}
          </div>
          ${curPreset ? `<div class="muted" style="font-size:12px;">${escapeHtml(isZh() ? curPreset.description : curPreset.description_en)}</div>` : ""}
          <label>
            <span>Python / Triton / PyTorch 算子脚本</span>
            <textarea id="kl-code-input" class="mono kl-code-area" rows="11" spellcheck="false">${escapeHtml(draft.code)}</textarea>
          </label>
          <div class="form-row">
            <label style="flex:1.2;">
              <span>${escapeHtml(t("kl_cap_name"))}</span>
              <input id="kl-name-input" type="text" value="${escapeHtml(draft.name)}" placeholder="例如 triton_rmsnorm_v1" />
            </label>
            <label style="flex:1;">
              <span>Kernel Regex (--kernel-include-regex)</span>
              <input id="kl-regex-input" class="mono" type="text" value="${escapeHtml(draft.kernelRegex)}" placeholder="留空则采集全部 Kernel" />
            </label>
            <label style="width:92px;">
              <span>Target CU</span>
              <input id="kl-cu-input" type="number" min="0" max="255" value="${draft.targetCu}" />
            </label>
            <label style="width:82px;">
              <span>SIMD</span>
              <input id="kl-simd-input" type="number" min="0" max="15" value="${draft.simdSelect}" />
            </label>
            <label style="flex-direction:row;align-items:center;gap:6px;padding-bottom:8px;">
              <input id="kl-pmc-check" type="checkbox" ${draft.collectPmc ? "checked" : ""} />
              <span>${escapeHtml(t("kl_collect_pmc"))}</span>
            </label>
            <button id="kl-run-playground" class="btn btn-primary" ${!rocOk ? "disabled" : ""}>${escapeHtml(t("kl_btn_run_att"))}</button>
          </div>
          <div id="kl-cap-err" class="muted mono" style="color:var(--red);font-size:12px;"></div>
        </div>
      `;

      bodyEl.querySelectorAll("[data-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const p = presets.find((x) => x.id === btn.dataset.preset);
          if (!p) return;
          draft.presetId = p.id;
          draft.code = p.code;
          draft.kernelRegex = p.kernel_regex || "";
          draft.name = isZh() ? p.title.split(" ")[0] + " " + (p.title.split(" ")[1] || "") : p.id;
          renderCaptureDrawer();
        });
      });

      const syncInputs = () => {
        draft.code = bodyEl.querySelector("#kl-code-input").value;
        draft.name = bodyEl.querySelector("#kl-name-input").value;
        draft.kernelRegex = bodyEl.querySelector("#kl-regex-input").value;
        draft.targetCu = Number(bodyEl.querySelector("#kl-cu-input").value || 1);
        draft.simdSelect = Number(bodyEl.querySelector("#kl-simd-input").value || 0);
        draft.collectPmc = bodyEl.querySelector("#kl-pmc-check").checked;
      };
      bodyEl.querySelector("#kl-code-input").addEventListener("input", syncInputs);
      bodyEl.querySelector("#kl-run-playground").addEventListener("click", async () => {
        syncInputs();
        await submitCapture("playground", bodyEl.querySelector("#kl-cap-err"));
      });
    } else if (draft.captureTab === "command") {
      bodyEl.innerHTML = `
        <div class="form-stack">
          <label>
            <span>${escapeHtml(t("kl_cli_cmd"))}</span>
            <input id="kl-cmd-input" class="mono" type="text" value="${escapeHtml(draft.command)}" placeholder="/home/tang/vllm-omni/.venv/bin/python /path/to/my_kernel_bench.py --iters 1" />
          </label>
          <div class="form-row">
            <label style="flex:1.2;">
              <span>${escapeHtml(t("kl_cap_name"))}</span>
              <input id="kl-name-input" type="text" value="${escapeHtml(draft.name)}" placeholder="HIP / Triton CLI Bench" />
            </label>
            <label style="flex:1;">
              <span>Kernel Regex</span>
              <input id="kl-regex-input" class="mono" type="text" value="${escapeHtml(draft.kernelRegex)}" placeholder="例如 flash_attn|rmsnorm" />
            </label>
            <label style="width:92px;">
              <span>Target CU</span>
              <input id="kl-cu-input" type="number" min="0" max="255" value="${draft.targetCu}" />
            </label>
            <label style="width:82px;">
              <span>SIMD</span>
              <input id="kl-simd-input" type="number" min="0" max="15" value="${draft.simdSelect}" />
            </label>
            <label style="flex-direction:row;align-items:center;gap:6px;padding-bottom:8px;">
              <input id="kl-pmc-check" type="checkbox" ${draft.collectPmc ? "checked" : ""} />
              <span>${escapeHtml(t("kl_collect_pmc"))}</span>
            </label>
            <button id="kl-run-cmd" class="btn btn-primary" ${!rocOk ? "disabled" : ""}>${escapeHtml(t("kl_btn_run_att"))}</button>
          </div>
          <div id="kl-cap-err" class="muted mono" style="color:var(--red);font-size:12px;"></div>
        </div>
      `;
      bodyEl.querySelector("#kl-run-cmd").addEventListener("click", async () => {
        draft.command = bodyEl.querySelector("#kl-cmd-input").value;
        draft.name = bodyEl.querySelector("#kl-name-input").value;
        draft.kernelRegex = bodyEl.querySelector("#kl-regex-input").value;
        draft.targetCu = Number(bodyEl.querySelector("#kl-cu-input").value || 1);
        draft.simdSelect = Number(bodyEl.querySelector("#kl-simd-input").value || 0);
        draft.collectPmc = bodyEl.querySelector("#kl-pmc-check").checked;
        await submitCapture("command", bodyEl.querySelector("#kl-cap-err"));
      });
    } else {
      bodyEl.innerHTML = `
        <div class="form-stack">
          <div class="form-row">
            <label style="flex:1;">
              <span>${escapeHtml(t("kl_scan_dir_lbl"))}</span>
              <input id="kl-scan-input" class="mono" type="text" value="${escapeHtml(draft.scanDir)}" placeholder="/tmp/tracedash_att_triton" />
            </label>
            <button id="kl-btn-scan" class="btn btn-primary">${escapeHtml(t("kl_btn_scan"))}</button>
            <button id="kl-btn-import-all" class="btn btn-secondary" disabled>${escapeHtml(t("kl_btn_import_dir"))}</button>
          </div>
          <div id="kl-quick-dirs" class="history-pills"></div>
          <div id="kl-scan-status" class="muted mono" style="font-size:12px;"></div>
          <div id="kl-scan-results" class="table-wrap"></div>
        </div>
      `;
      const scanInput = bodyEl.querySelector("#kl-scan-input");
      const quickEl = bodyEl.querySelector("#kl-quick-dirs");
      const statusEl = bodyEl.querySelector("#kl-scan-status");
      const resEl = bodyEl.querySelector("#kl-scan-results");
      const importAllBtn = bodyEl.querySelector("#kl-btn-import-all");

      const runScan = async (dirPath) => {
        const clean = (dirPath || "").trim();
        if (!clean) return;
        draft.scanDir = clean;
        scanInput.value = clean;
        localStorage.setItem(LAST_SCAN_KEY, clean);
        statusEl.textContent = `${t("kl_scanning")} ${clean} …`;
        resEl.innerHTML = "";
        importAllBtn.disabled = true;
        try {
          const data = await apiJson(`/api/kernel-lab/scan-dir?path=${encodeURIComponent(clean)}`);
          statusEl.textContent = `${data.directory} · ${data.total} ${t("kl_dispatches_found")}`;
          if (!data.dispatches.length) {
            resEl.innerHTML = `<div class="muted" style="padding:8px 0;">${escapeHtml(t("kl_no_att_found"))}</div>`;
            return;
          }
          importAllBtn.disabled = false;
          resEl.innerHTML = `
            <table>
              <thead>
                <tr>
                  <th>Dispatch</th>
                  <th>Kernel</th>
                  <th>Arch</th>
                  <th class="num">Waves</th>
                  <th class="num">VGPR / LDS</th>
                  <th>${escapeHtml(t("kl_source_col"))}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${data.dispatches
                  .map(
                    (d) => `
                  <tr>
                    <td class="mono">${escapeHtml(d.key)}</td>
                    <td class="mono" title="${escapeHtml(d.kernel_name)}">${escapeHtml(d.short_name)}</td>
                    <td class="mono">gfx${d.gfxip || "?"}</td>
                    <td class="num">${fmtInt(d.wave_count)}</td>
                    <td class="num">${d.vgpr_count ?? "—"} / ${fmtBytes(d.lds_size)}</td>
                    <td>${d.has_source_snapshots ? '<span class="badge badge-green">Source</span>' : '<span class="muted">ISA only</span>'}</td>
                    <td class="num"><button class="btn btn-secondary btn-xs" data-import-one="${escapeHtml(d.dir_path)}" data-import-name="${escapeHtml(d.short_name)}">${escapeHtml(t("kl_btn_open_one"))}</button></td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
          `;
          resEl.querySelectorAll("[data-import-one]").forEach((btn) => {
            btn.addEventListener("click", async () => {
              const cap = await apiJson("/api/kernel-lab/import-dir", {
                method: "POST",
                body: JSON.stringify({ path: btn.dataset.importOne, name: btn.dataset.importName }),
              });
              setDrawerOpen(false);
              await refreshCaptures(cap.capture_id);
            });
          });
        } catch (err) {
          statusEl.textContent = `${t("lab_import_fail")}: ${err.message}`;
        }
      };

      bodyEl.querySelector("#kl-btn-scan").addEventListener("click", () => runScan(scanInput.value));
      scanInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          runScan(scanInput.value);
        }
      });
      importAllBtn.addEventListener("click", async () => {
        try {
          const cap = await apiJson("/api/kernel-lab/import-dir", {
            method: "POST",
            body: JSON.stringify({ path: scanInput.value.trim() }),
          });
          setDrawerOpen(false);
          await refreshCaptures(cap.capture_id);
        } catch (err) {
          statusEl.textContent = `${t("lab_import_fail")}: ${err.message}`;
        }
      });

      // Load quick suggested directories
      try {
        const dirs = await apiJson("/api/kernel-lab/scan-dirs");
        if (dirs.length) {
          quickEl.innerHTML =
            `<span class="history-prefix">${escapeHtml(t("kl_quick_dirs"))}:</span>` +
            dirs
              .map(
                (d) =>
                  `<button type="button" class="history-pill" data-qdir="${escapeHtml(d.path)}">${escapeHtml(d.label)}</button>`
              )
              .join("");
          quickEl.querySelectorAll("[data-qdir]").forEach((btn) => {
            btn.addEventListener("click", () => runScan(btn.dataset.qdir));
          });
        }
      } catch {
        /* ignore */
      }
    }
  }

  async function submitCapture(mode, errEl) {
    if (errEl) errEl.textContent = "";
    try {
      const created = await apiJson("/api/kernel-lab/capture", {
        method: "POST",
        body: JSON.stringify({
          name: draft.name,
          mode,
          command: draft.command,
          python_code: draft.code,
          kernel_regex: draft.kernelRegex,
          target_cu: draft.targetCu,
          simd_select: draft.simdSelect,
          collect_pmc: draft.collectPmc,
        }),
      });
      setDrawerOpen(false);
      await refreshCaptures(created.capture_id);
    } catch (err) {
      if (errEl) errEl.textContent = err.message;
    }
  }

  // -------------------------------------------------------------------------
  // Captures History Strip & Polling
  // -------------------------------------------------------------------------
  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function renderHistoryStrip() {
    if (!captures.length) {
      historyEl.innerHTML = "";
      return;
    }
    historyEl.innerHTML =
      `<span class="history-prefix">${escapeHtml(t("kl_saved_caps"))}:</span>` +
      captures
        .map((c) => {
          const isAct = c.capture_id === draft.selectedCaptureId;
          const tagClass =
            c.status === "running"
              ? "badge-amber"
              : c.status === "error"
                ? "badge-red"
                : c.mode === "imported"
                  ? "pill-tag-import"
                  : "pill-tag-live";
          const tagTxt =
            c.status === "running"
              ? "RUNNING"
              : c.status === "error"
                ? "ERR"
                : c.mode === "imported"
                  ? t("kl_tag_dir")
                  : c.mode === "playground"
                    ? "PY"
                    : "CLI";
          const cnt = (c.dispatches || []).length;
          return `
            <span class="history-pill ${isAct ? "active" : ""}" data-cap-id="${escapeHtml(c.capture_id)}">
              <span class="pill-tag ${tagClass}">${escapeHtml(tagTxt)}</span>
              <span>${escapeHtml(c.name)}</span>
              <span class="muted">(${cnt})</span>
              <button type="button" class="kl-pill-del" data-del-cap="${escapeHtml(c.capture_id)}" title="移除记录">&times;</button>
            </span>
          `;
        })
        .join("");

    historyEl.querySelectorAll("[data-cap-id]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-del-cap]")) return;
        selectCapture(el.dataset.capId);
      });
    });
    historyEl.querySelectorAll("[data-del-cap]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const cid = btn.dataset.delCap;
        await apiJson(`/api/kernel-lab/captures/${encodeURIComponent(cid)}`, { method: "DELETE" });
        if (draft.selectedCaptureId === cid) {
          draft.selectedCaptureId = null;
          draft.selectedDispatchKey = null;
          activeCapture = null;
          activeOverview = null;
          activeWave = null;
        }
        await refreshCaptures();
      });
    });
  }

  async function refreshCaptures(preferId = null) {
    captures = await apiJson("/api/kernel-lab/captures");
    if (klPage === "diff") {
      historyEl.innerHTML = "";
      runningEl.style.display = "none";
      renderKernelDiffPage();
      return;
    }
    if (preferId && captures.some((c) => c.capture_id === preferId)) {
      draft.selectedCaptureId = preferId;
      draft.selectedDispatchKey = null;
    } else if (!draft.selectedCaptureId || !captures.some((c) => c.capture_id === draft.selectedCaptureId)) {
      draft.selectedCaptureId = captures[0]?.capture_id || null;
      draft.selectedDispatchKey = null;
    }
    renderHistoryStrip();
    if (!draft.selectedCaptureId) {
      renderEmptyWorkspace();
      if (!draft.captureOpen) setDrawerOpen(true);
      return;
    }
    await selectCapture(draft.selectedCaptureId);
  }

  // -------------------------------------------------------------------------
  // Dedicated Single-Kernel A/B Microarchitecture Diff Page
  // -------------------------------------------------------------------------
  function renderKernelDiffPage() {
    destroyAb();
    if (waveCanvas) {
      waveCanvas.destroy();
      waveCanvas = null;
    }
    disposeChartsIn(workspaceEl);

    const choices = [];
    for (const c of captures) {
      if (c.status !== "done") continue;
      for (const d of c.dispatches || []) {
        choices.push({
          val: `${c.capture_id}::${d.key}`,
          captureId: c.capture_id,
          dispatchKey: d.key,
          label: `${c.name} · ${d.short_name} (gfx${d.gfxip || "?"}, ${d.wave_count}w)`,
        });
      }
    }

    if (choices.length < 2) {
      workspaceEl.innerHTML = `
        <div class="empty-state">
          <p style="font-size:14px;color:var(--text);margin:0 0 6px;">${escapeHtml(t("kl_diff_need_two"))}</p>
          <p style="margin:0;">${escapeHtml(t("kl_empty_sub"))}</p>
        </div>
      `;
      return;
    }

    if (!draft.diffBaseKey || !choices.some((x) => x.val === draft.diffBaseKey)) {
      draft.diffBaseKey = choices[choices.length - 1].val;
    }
    if (
      !draft.diffCandKey ||
      !choices.some((x) => x.val === draft.diffCandKey) ||
      draft.diffCandKey === draft.diffBaseKey
    ) {
      draft.diffCandKey = choices.find((x) => x.val !== draft.diffBaseKey)?.val || choices[0].val;
    }

    const optHtml = (sel) =>
      choices
        .map(
          (ch) =>
            `<option value="${escapeHtml(ch.val)}" ${ch.val === sel ? "selected" : ""}>${escapeHtml(ch.label)}</option>`
        )
        .join("");

    workspaceEl.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>${escapeHtml(t("kl_diff_select_title"))}</h3>
          <span class="hint">${escapeHtml(t("kl_diff_select_hint"))}</span>
        </div>
        <div class="kl-diff-form">
          <label>
            <span>${escapeHtml(t("lab_base"))}</span>
            <select id="kl-diff-base" class="mono">${optHtml(draft.diffBaseKey)}</select>
          </label>
          <label>
            <span>${escapeHtml(t("lab_cand"))}</span>
            <select id="kl-diff-cand" class="mono">${optHtml(draft.diffCandKey)}</select>
          </label>
          <button id="kl-btn-run-diff" class="btn btn-primary">${escapeHtml(t("lab_btn_diff"))}</button>
        </div>
        <div id="kl-diff-err" class="muted mono" style="color:var(--red);font-size:12px;"></div>
      </div>
      <div id="kl-diff-result"></div>
    `;

    const baseSel = workspaceEl.querySelector("#kl-diff-base");
    const candSel = workspaceEl.querySelector("#kl-diff-cand");
    const errEl = workspaceEl.querySelector("#kl-diff-err");
    const resEl = workspaceEl.querySelector("#kl-diff-result");

    const runDiff = async () => {
      errEl.textContent = "";
      draft.diffBaseKey = baseSel.value;
      draft.diffCandKey = candSel.value;
      if (draft.diffBaseKey === draft.diffCandKey) {
        errEl.textContent = t("lab_need_two_distinct");
        return;
      }
      const [bcid, bdk] = draft.diffBaseKey.split("::");
      const [ccid, cdk] = draft.diffCandKey.split("::");
      resEl.innerHTML = `<div class="empty-state">${escapeHtml(t("kl_loading_dispatch"))} A/B …</div>`;
      try {
        draft.lastDiff = await apiJson("/api/kernel-lab/diff", {
          method: "POST",
          body: JSON.stringify({
            baseline_capture_id: bcid,
            baseline_dispatch_key: bdk,
            candidate_capture_id: ccid,
            candidate_dispatch_key: cdk,
          }),
        });
        draft.lastDiffKeys = [draft.diffBaseKey, draft.diffCandKey];
        paintKernelDiffResult(resEl, draft.lastDiff);
      } catch (err) {
        resEl.innerHTML = "";
        errEl.textContent = err.message;
      }
    };

    workspaceEl.querySelector("#kl-btn-run-diff").addEventListener("click", runDiff);
    if (draft.lastDiff) {
      paintKernelDiffResult(resEl, draft.lastDiff);
    } else {
      runDiff();
    }
  }

  async function paintAbTimeline(resEl, keys) {
    destroyAb();
    const seq = abSeq;
    const host = resEl.querySelector("#kl-ab-host");
    if (!host || !keys) return;
    try {
      const sides = await Promise.all(
        keys.map(async (key) => {
          const [cid, dk] = key.split("::");
          const base = `/api/kernel-lab/captures/${encodeURIComponent(cid)}/dispatches/${encodeURIComponent(dk)}`;
          const ov = await apiJson(`${base}/overview`);
          const w = ov.default_wave;
          if (!w) return null;
          const wave = await apiJson(`${base}/wave?se=${w.se}&simd=${w.simd}&slot=${w.slot}&wid=${w.wid}&time_mix=1`);
          const isaMap = new Map((ov.isa_lines || []).map((r) => [r.line, r]));
          const name = captures.find((c) => c.capture_id === cid)?.name || ov.short_name;
          const covered = (wave.clock_covered ?? wave.clock_max) - wave.clock_min;
          return { wave, isaMap, name, covered, mix: wave.time_mix };
        })
      );
      if (seq !== abSeq || destroyed) return;
      if (sides.some((x) => !x)) {
        host.innerHTML = `<div class="empty-state">${escapeHtml(t("kl_no_waves"))}</div>`;
        return;
      }
      // A truncated side is complete only up to clock_covered. Cut both sides there, so
      // that equal width means equal time and neither side looks shorter than it was.
      const truncated = sides.filter((x) => x.wave.waves_omitted);
      const sharedSpan = truncated.length
        ? Math.min(...truncated.map((x) => x.covered))
        : Math.max(...sides.map((x) => x.covered));
      const maxLife = Math.max(...sides.map((x) => x.mix.life), 1);
      const seg = (k, v, life) => {
        const pct = (v / maxLife) * 100;
        const bg = k === "other" ? "rgba(34,197,94,0.45)" : `rgba(${STALL_STYLES[k].rgb},0.5)`;
        const label = k === "other" ? t("kl_mix_other") : t(`kw_stall_${k}`);
        const share = `${Math.round((v / life) * 100)}%`;
        return `<div class="kl-mix-seg" style="width:${pct}%;background:${bg};" title="${escapeHtml(label)}: ${fmtInt(Math.round(v))} cyc (${share})">${pct > 16 ? `${escapeHtml(label)} ${share}` : pct > 5 ? share : ""}</div>`;
      };
      host.innerHTML = `
        <div class="card" style="margin-top:12px;">
          <div class="card-header"><h3>${escapeHtml(t("kl_ab_title"))}</h3><span class="hint">${escapeHtml(t("kl_ab_hint"))}</span></div>
          <div class="kw-legend" style="margin-bottom:8px;">${stallLegendHtml()}</div>
          ${sides
            .map(
              (x, i) => `<div class="kl-ab-row">
                <div class="kl-ab-head"><span class="kl-ab-tag">${i ? "B" : "A"}</span><span>${escapeHtml(x.name)}</span><span class="muted mono">${truncated.length ? `${escapeHtml(t("kl_ab_window"))} ${fmtInt(sharedSpan)} cyc` : `${fmtInt(x.covered)} cyc`} · ${fmtInt(x.wave.waves_total)} waves</span></div>
                <div class="kl-ab-canvas"></div>
              </div>`
            )
            .join("")}
        </div>
        <div class="card" style="margin-top:12px;">
          <div class="card-header"><h3>${escapeHtml(t("kl_mix_title"))}</h3><span class="hint">${escapeHtml(t("kl_mix_hint"))}</span></div>
          <div class="kl-mix">
            ${sides
              .map(
                (x, i) => `<span class="kl-ab-tag">${i ? "B" : "A"}</span>
                <div class="kl-mix-bar">${["issue", "wait", "barrier", "other"].map((k) => seg(k, x.mix[k], x.mix.life)).join("")}</div>
                <span class="mono">${fmtInt(Math.round(x.mix.life))} cyc</span>`
              )
              .join("")}
          </div>
        </div>`;
      host.querySelectorAll(".kl-ab-canvas").forEach((el, i) => {
        abCanvases.push(new KernelWaveCanvas(el, sides[i].wave, sides[i].isaMap, { mode: "cu", sharedSpan }));
      });
    } catch (err) {
      if (seq === abSeq) host.innerHTML = `<div class="muted mono" style="color:var(--red);">${escapeHtml(err.message)}</div>`;
    }
  }

  function paintKernelDiffResult(resEl, d) {
    disposeChartsIn(resEl);
    const m = d.metrics;
    const spColor = (v) => (v == null ? "var(--text)" : v >= 1.0 ? "var(--green)" : "var(--red)");
    const deltaColor = (v) => (v < 0 ? "var(--green)" : v > 0 ? "var(--red)" : "var(--muted)");
    const hidDelta = m.cand_hidden_pct - m.base_hidden_pct;
    const stDelta = m.cand_stall_pct - m.base_stall_pct;

    resEl.innerHTML = `
      <div class="kpi-grid kpi-grid-5" style="margin-top:12px;">
        <div class="kpi-card kpi-card-main">
          <div class="kpi-label">${escapeHtml(t("kl_diff_kpi_duration"))}</div>
          <div class="kpi-value" style="color:${spColor(d.duration_speedup)};">${d.duration_speedup != null ? `${d.duration_speedup}x` : "—"}</div>
          <div class="kpi-sub">${fmtDurationNs(m.base_duration_ns)} → ${fmtDurationNs(m.cand_duration_ns)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label" title="${escapeHtml(t("kl_diff_kpi_sum_tip"))}">Nonhidden (Σ waves)</div>
          <div class="kpi-value" style="color:${spColor(d.nonhidden_speedup)};">${d.nonhidden_speedup != null ? `${d.nonhidden_speedup}x` : "—"}</div>
          <div class="kpi-sub">${fmtInt(m.base_nonhidden)} → ${fmtInt(m.cand_nonhidden)} cyc</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label" title="${escapeHtml(t("kl_diff_kpi_sum_tip"))}">Total (Σ waves)</div>
          <div class="kpi-value" style="color:${spColor(d.total_speedup)};">${d.total_speedup != null ? `${d.total_speedup}x` : "—"}</div>
          <div class="kpi-sub">${fmtInt(m.base_total)} → ${fmtInt(m.cand_total)} cyc</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Hidden % / Stall %</div>
          <div class="kpi-value">${m.cand_hidden_pct}% <span style="font-size:12px;color:${hidDelta >= 0 ? "var(--green)" : "var(--amber)"};">(${hidDelta >= 0 ? "+" : ""}${hidDelta.toFixed(1)}pp)</span></div>
          <div class="kpi-sub">Stall ${m.base_stall_pct}% → ${m.cand_stall_pct}% (${stDelta >= 0 ? "+" : ""}${stDelta.toFixed(1)}pp)</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">VGPR / LDS / Peak Waves</div>
          <div class="kpi-value">${m.base_vgpr ?? "—"} → ${m.cand_vgpr ?? "—"}V</div>
          <div class="kpi-sub">LDS ${fmtBytes(m.base_lds)} → ${fmtBytes(m.cand_lds)} </div>
          <div class="kpi-sub" title="${escapeHtml(seScope(m.traced_ses))}">${m.base_peak_waves} → ${m.cand_peak_waves} waves${m.traced_ses?.length ? ` (SE${m.traced_ses.join(",")})` : ""}</div>
        </div>
      </div>

      <div id="kl-ab-host"></div>

      <div class="grid-2" style="margin-top:12px;">
        <div class="card">
          <div class="card-header">
            <h3>${escapeHtml(t("kl_diff_pipe_title"))}</h3>
            <span class="hint">${escapeHtml(t("kl_diff_pipe_hint"))}</span>
          </div>
          <div id="kl-diff-pipe-chart" class="chart-box" style="height:250px;"></div>
        </div>
        <div class="card">
          <div class="card-header">
            <h3>${escapeHtml(t("kl_diff_pipe_table"))}</h3>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Pipe</th>
                  <th class="num">Base (A)</th>
                  <th class="num">Cand (B)</th>
                  <th class="num">Δ Nonhidden</th>
                  <th class="num">Δ Stall</th>
                </tr>
              </thead>
              <tbody>
                ${(d.pipe_diffs || [])
                  .map(
                    (p) => `
                  <tr>
                    <td><span class="kw-swatch" style="background:${KIND_BAR_COLORS[p.pipe] || "#64748b"};margin-right:6px;"></span><strong>${escapeHtml(KIND_LABELS[p.pipe] || p.pipe.toUpperCase())}</strong></td>
                    <td class="num">${fmtInt(p.base_nonhidden)}</td>
                    <td class="num">${fmtInt(p.cand_nonhidden)}</td>
                    <td class="num" style="color:${deltaColor(p.delta_nonhidden)};font-weight:600;">${p.delta_nonhidden > 0 ? "+" : ""}${fmtInt(p.delta_nonhidden)}</td>
                    <td class="num" style="color:${deltaColor(p.delta_stall)};">${p.delta_stall > 0 ? "+" : ""}${fmtInt(p.delta_stall)}</td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card" style="margin-top:12px;">
        <div class="card-header">
          <h3>${escapeHtml(t("kl_diff_op_title"))}</h3>
          <button id="kl-diff-copy-md" class="btn btn-secondary btn-xs">${escapeHtml(t("lab_btn_copy_md"))}</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>ISA Mnemonic</th>
                <th class="num">Hits A→B</th>
                <th class="num">Base Nonhidden</th>
                <th class="num">Cand Nonhidden</th>
                <th class="num">Δ Nonhidden</th>
                <th class="num">Δ Stall</th>
              </tr>
            </thead>
            <tbody>
              ${(d.mnemonic_diffs || [])
                .map(
                  (r) => `
                <tr>
                  <td class="mono"><strong>${escapeHtml(r.mnemonic)}</strong></td>
                  <td class="num">${fmtInt(r.base_hits)} → ${fmtInt(r.cand_hits)}</td>
                  <td class="num">${fmtInt(r.base_nonhidden)}</td>
                  <td class="num">${fmtInt(r.cand_nonhidden)}</td>
                  <td class="num" style="color:${deltaColor(r.delta_nonhidden)};font-weight:600;">${r.delta_nonhidden > 0 ? "+" : ""}${fmtInt(r.delta_nonhidden)}</td>
                  <td class="num" style="color:${deltaColor(r.delta_stall)};">${r.delta_stall > 0 ? "+" : ""}${fmtInt(r.delta_stall)}</td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>

      ${
        (d.pmc_diffs || []).length
          ? `<div class="card" style="margin-top:12px;">
              <div class="card-header"><h3>PMC Hardware Counter Diff</h3></div>
              <div class="table-wrap">
                <table>
                  <thead><tr><th>Counter</th><th class="num">Base (A)</th><th class="num">Cand (B)</th><th class="num">Delta</th></tr></thead>
                  <tbody>
                    ${d.pmc_diffs
                      .map(
                        (p) =>
                          `<tr><td class="mono">${escapeHtml(p.counter)}</td><td class="num">${fmtInt(Math.round(p.base))}</td><td class="num">${fmtInt(Math.round(p.cand))}</td><td class="num">${p.delta > 0 ? "+" : ""}${fmtInt(Math.round(p.delta))}</td></tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }
    `;

    resEl.querySelector("#kl-diff-copy-md")?.addEventListener("click", async () => {
      await navigator.clipboard?.writeText(d.markdown || "").catch(() => {});
      const btn = resEl.querySelector("#kl-diff-copy-md");
      if (btn) btn.textContent = "✓ Copied";
      setTimeout(() => {
        if (btn) btn.textContent = t("lab_btn_copy_md");
      }, 1500);
    });

    paintAbTimeline(resEl, draft.lastDiffKeys);

    // Diverging pipe delta bar chart
    const chEl = resEl.querySelector("#kl-diff-pipe-chart");
    const chart = initChart(chEl);
    if (chart && (d.pipe_diffs || []).length) {
      const c = getChartTheme();
      const items = d.pipe_diffs.slice(0, 8).reverse();
      chart.setOption({
        backgroundColor: "transparent",
        tooltip: {
          trigger: "axis",
          axisPointer: { type: "shadow" },
          backgroundColor: c.tooltipBg,
          borderColor: c.axis,
          textStyle: { color: c.text, fontFamily: "Maple Mono, monospace", fontSize: 11.5 },
        },
        grid: { left: 78, right: 34, top: 14, bottom: 28 },
        xAxis: {
          type: "value",
          splitNumber: 4,
          axisLabel: {
            color: c.label,
            formatter: (v) => (Math.abs(v) >= 1e6 ? `${v / 1e6}M` : Math.abs(v) >= 1e3 ? `${v / 1e3}k` : v),
          },
          splitLine: { lineStyle: { color: c.grid } },
        },
        yAxis: {
          type: "category",
          data: items.map((x) => KIND_LABELS[x.pipe] || x.pipe.toUpperCase()),
          axisLabel: { color: c.label, fontFamily: "Maple Mono, monospace" },
          axisLine: { lineStyle: { color: c.axis } },
        },
        series: [
          {
            name: "Δ Nonhidden (cyc)",
            type: "bar",
            data: items.map((x) => ({
              value: x.delta_nonhidden,
              itemStyle: { color: x.delta_nonhidden <= 0 ? "#22c55e" : "#ef4444", borderRadius: 4 },
            })),
          },
        ],
      });
    }
  }

  async function selectCapture(captureId) {
    stopPolling();
    draft.selectedCaptureId = captureId;
    renderHistoryStrip();

    activeCapture = await apiJson(`/api/kernel-lab/captures/${encodeURIComponent(captureId)}`);
    if (activeCapture.status === "running") {
      runningEl.style.display = "flex";
      runningEl.innerHTML = `
        <div class="card-header">
          <strong>⏳ ${escapeHtml(t("kl_running_title"))}: ${escapeHtml(activeCapture.name)}</strong>
          <span class="badge badge-amber">rocprofv3 --att</span>
        </div>
        <pre class="md-box" style="max-height:180px;overflow:auto;">${escapeHtml(activeCapture.log_tail || "Running...")}</pre>
      `;
      workspaceEl.innerHTML = "";
      pollTimer = setInterval(async () => {
        if (destroyed) return stopPolling();
        try {
          const fresh = await apiJson(`/api/kernel-lab/captures/${encodeURIComponent(captureId)}`);
          activeCapture = fresh;
          if (fresh.status !== "running") {
            stopPolling();
            captures = await apiJson("/api/kernel-lab/captures");
            renderHistoryStrip();
            await selectCapture(captureId);
          } else {
            const pre = runningEl.querySelector("pre");
            if (pre) pre.textContent = fresh.log_tail || "Running...";
          }
        } catch {
          stopPolling();
        }
      }, 1000);
      return;
    }

    if (activeCapture.status === "error") {
      runningEl.style.display = "flex";
      runningEl.innerHTML = `
        <div class="card-header">
          <strong style="color:var(--red);">⚠ ${escapeHtml(activeCapture.error_message || "Capture failed")}</strong>
          <span class="badge badge-red">ERROR</span>
        </div>
        <pre class="md-box" style="max-height:220px;overflow:auto;">${escapeHtml(activeCapture.log_tail || "")}</pre>
      `;
      workspaceEl.innerHTML = "";
      return;
    }

    runningEl.style.display = "none";
    const dispatches = activeCapture.dispatches || [];
    if (!dispatches.length) {
      renderEmptyWorkspace();
      return;
    }
    if (!draft.selectedDispatchKey || !dispatches.some((d) => d.key === draft.selectedDispatchKey)) {
      // Default to last dispatch (often the target measured kernel after warmup/init)
      draft.selectedDispatchKey = dispatches[dispatches.length - 1].key;
    }
    await loadDispatch(draft.selectedDispatchKey);
  }

  function renderEmptyWorkspace() {
    if (waveCanvas) {
      waveCanvas.destroy();
      waveCanvas = null;
    }
    disposeChartsIn(workspaceEl);
    workspaceEl.innerHTML = `
      <div class="empty-state">
        <p style="font-size:14px;color:var(--text);margin:0 0 6px;">${escapeHtml(t("kl_empty_title"))}</p>
        <p style="margin:0;">${escapeHtml(t("kl_empty_sub"))}</p>
      </div>
    `;
  }

  // -------------------------------------------------------------------------
  // Load & Render Full Single-Kernel Microarchitecture Workspace
  // -------------------------------------------------------------------------
  async function loadDispatch(dispatchKey) {
    draft.selectedDispatchKey = dispatchKey;
    selectedIsaLine = null;
    selectedIterIdx = 0;
    highlightedSourceLine = null;
    collapsedLabels = new Set();
    flameZoomPath = [];

    workspaceEl.innerHTML = `<div class="empty-state">${escapeHtml(t("kl_loading_dispatch"))} ${escapeHtml(dispatchKey)} …</div>`;
    try {
      activeOverview = await apiJson(
        `/api/kernel-lab/captures/${encodeURIComponent(activeCapture.capture_id)}/dispatches/${encodeURIComponent(dispatchKey)}/overview`
      );
      activeSourceFile = activeOverview.sources?.[0]?.path || null;
      const dw = activeOverview.default_wave;
      if (dw) {
        activeWave = await apiJson(
          `/api/kernel-lab/captures/${encodeURIComponent(activeCapture.capture_id)}/dispatches/${encodeURIComponent(dispatchKey)}/wave?se=${dw.se}&simd=${dw.simd}&slot=${dw.slot}&wid=${dw.wid}`
        );
      } else {
        activeWave = null;
      }
      renderWorkspace();
    } catch (err) {
      workspaceEl.innerHTML = `<div class="empty-state" style="color:var(--red);">${escapeHtml(err.message)}</div>`;
    }
  }

  function getIsaMap() {
    const m = new Map();
    for (const r of activeOverview?.isa_lines || []) m.set(r.line, r);
    return m;
  }

  function renderWorkspace() {
    if (waveCanvas) {
      waveCanvas.destroy();
      waveCanvas = null;
    }
    disposeChartsIn(workspaceEl);

    const ov = activeOverview;
    const sum = ov.summary;
    const km = ov.kernel_meta || {};
    const dispatches = activeCapture.dispatches || [];

    // Dominant pipe
    const pipeEntries = Object.entries(sum.pipe_breakdown || {}).sort(
      (a, b) => (b[1].latency || 0) - (a[1].latency || 0)
    );
    const topPipe = pipeEntries[0];
    const topPipeLabel = topPipe
      ? `${KIND_LABELS[topPipe[0]] || topPipe[0].toUpperCase()} ${((topPipe[1].latency / Math.max(1, sum.total_cycles)) * 100).toFixed(1)}%`
      : "—";
    const matCyc = sum.pipe_breakdown?.matrix?.latency || 0;
    const matSub =
      matCyc > 0
        ? `WMMA/MFMA ${((matCyc / Math.max(1, sum.total_cycles)) * 100).toFixed(1)}%`
        : `${fmtInt(sum.total_hits)} inst hits`;

    const dispatchSelectHtml =
      dispatches.length > 1
        ? `
          <div class="kl-dispatch-bar">
            <span class="history-prefix">Dispatch (${dispatches.length}):</span>
            <select id="kl-dispatch-select" class="pill-select mono" style="max-width:520px;">
              ${dispatches
                .map(
                  (d) =>
                    `<option value="${escapeHtml(d.key)}" ${d.key === ov.dispatch_key ? "selected" : ""}>#${d.dispatch_id ?? "?"} · ${escapeHtml(d.short_name)} (${d.wave_count} waves${d.has_source_snapshots ? " · Source" : ""})</option>`
                )
                .join("")}
            </select>
            <span class="muted mono" style="font-size:11px;" title="${escapeHtml(ov.kernel_name)}">${escapeHtml(ov.short_name)}</span>
          </div>
        `
        : `<div class="kl-dispatch-bar"><span class="badge">gfx${ov.gfxip || "?"}</span><strong class="mono kl-kernel-name" title="${escapeHtml(ov.kernel_name)}">${escapeHtml(ov.kernel_name)}</strong></div>`;

    const diagHtml = (ov.diagnoses || []).length
      ? `<div class="kl-diag-row">${ov.diagnoses
          .map((d) => {
            const cls = d.severity === "critical" ? "kl-diag-crit" : d.severity === "warning" ? "kl-diag-warn" : "kl-diag-info";
            return `
              <div class="kl-diag-card ${cls} ${d.line ? "clickable" : ""}" ${d.line ? `data-jump-line="${d.line}"` : ""}>
                <div class="kl-diag-title">${escapeHtml(isZh() ? d.title : d.title_en)}</div>
                <div class="kl-diag-body">${escapeHtml(isZh() ? d.detail : d.detail_en)}</div>
              </div>
            `;
          })
          .join("")}</div>`
      : "";

    // Build Wave Selector options from wave_hierarchy
    const waveOpts = [];
    for (const g of ov.wave_hierarchy || []) {
      for (const s of g.slots || []) {
        for (const w of s.waves || []) {
          waveOpts.push({
            se: g.se,
            simd: g.simd,
            slot: s.slot,
            wid: w.wid,
            label: `SE${g.se} · SIMD${g.simd} · Slot ${s.slot} · W${w.wid} (${fmtInt(w.duration)} cyc)`,
          });
        }
      }
    }
    const curTarget = activeWave?.target || ov.default_wave || {};

    workspaceEl.innerHTML = `
      ${dispatchSelectHtml}

      <div class="kpi-grid kpi-grid-5">
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("kl_kpi_arch"))}</div>
          <div class="kpi-value">gfx${ov.gfxip || "?"} ${km.vgpr_count ? `· ${km.vgpr_count}V` : ""}</div>
          <div class="kpi-sub">SGPR ${km.sgpr_count ?? "—"} · LDS ${fmtBytes(km.lds_size)} · ${fmtDurationNs(km.duration_ns)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("kl_kpi_cycles"))}</div>
          <div class="kpi-value">${fmtInt(sum.total_nonhidden)} <span class="muted" style="font-size:12px;">/ ${fmtInt(sum.total_cycles)}</span></div>
          <div class="kpi-sub">Nonhidden / Total · <strong style="color:var(--green);">Hidden ${sum.hidden_pct}%</strong></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("kl_kpi_pipe"))}</div>
          <div class="kpi-value">${escapeHtml(topPipeLabel)}</div>
          <div class="kpi-sub">${escapeHtml(matSub)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("kl_kpi_stall"))}</div>
          <div class="kpi-value" style="color:${sum.stall_pct >= 45 ? "var(--amber)" : "var(--text)"};">${sum.stall_pct}%</div>
          <div class="kpi-sub">${fmtInt(sum.total_stall)} stall cyc · ${sum.waitcnt_edge_count} waitcnt links</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("kl_kpi_occ"))}</div>
          <div class="kpi-value">${fmtInt(sum.peak_waves)} waves</div>
          <div class="kpi-sub">${escapeHtml(seScope(sum.traced_ses))}</div>
          <div class="kpi-sub">Traced ${sum.wave_count} waves · ${sum.isa_line_count} ISA lines</div>
        </div>
      </div>

      ${diagHtml}

      <div class="card kl-wave-card">
        <div class="card-header">
          <div class="row-gap">
            <h3>${escapeHtml(t("kl_wave_title"))}</h3>
            <select id="kl-wave-select" class="pill-select mono">
              ${waveOpts
                .map((o) => {
                  const sel =
                    o.se === curTarget.se &&
                    o.simd === curTarget.simd &&
                    o.slot === curTarget.slot &&
                    o.wid === curTarget.wid;
                  return `<option value="${o.se}:${o.simd}:${o.slot}:${o.wid}" ${sel ? "selected" : ""}>${escapeHtml(o.label)}</option>`;
                })
                .join("")}
            </select>
          </div>
          <div id="kl-iter-bar" class="row-gap" style="font-size:11.5px;"></div>
        </div>
        <div id="kl-wave-host"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="tabs">
            <button class="tab-btn ${draft.activeSubTab === "isa" ? "active" : ""}" data-subtab="isa">${escapeHtml(t("kl_sub_isa"))}</button>
            <button class="tab-btn ${draft.activeSubTab === "flame" ? "active" : ""}" data-subtab="flame">${escapeHtml(t("kl_sub_flame"))}</button>
            <button class="tab-btn ${draft.activeSubTab === "occ" ? "active" : ""}" data-subtab="occ">${escapeHtml(t("kl_sub_occ"))}</button>
            <button class="tab-btn ${draft.activeSubTab === "pmc" ? "active" : ""}" data-subtab="pmc">${escapeHtml(t("kl_sub_pmc"))}</button>
          </div>
          <span class="hint">${escapeHtml(draft.latencyMode === "nonhidden" ? t("kl_hint_nonhidden") : t("kl_hint_total"))}</span>
        </div>
        <div id="kl-subtab-body"></div>
      </div>
    `;

    // Dispatch switch
    workspaceEl.querySelector("#kl-dispatch-select")?.addEventListener("change", (e) => {
      loadDispatch(e.target.value);
    });

    // Diagnosis jump
    workspaceEl.querySelectorAll("[data-jump-line]").forEach((el) => {
      el.addEventListener("click", () => {
        const ln = Number(el.dataset.jumpLine);
        draft.activeSubTab = "isa";
        selectIsaInstruction(ln, 0, { scrollIsa: true, focusWave: true });
      });
    });

    // Wave switch
    workspaceEl.querySelector("#kl-wave-select")?.addEventListener("change", async (e) => {
      const [se, simd, slot, wid] = e.target.value.split(":").map(Number);
      activeWave = await apiJson(
        `/api/kernel-lab/captures/${encodeURIComponent(activeCapture.capture_id)}/dispatches/${encodeURIComponent(ov.dispatch_key)}/wave?se=${se}&simd=${simd}&slot=${slot}&wid=${wid}`
      );
      mountWaveCanvas();
      if (draft.activeSubTab === "isa") renderSubTabContent();
    });

    // Sub-tabs
    workspaceEl.querySelectorAll("[data-subtab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.activeSubTab = btn.dataset.subtab;
        workspaceEl.querySelectorAll("[data-subtab]").forEach((b) =>
          b.classList.toggle("active", b.dataset.subtab === draft.activeSubTab)
        );
        renderSubTabContent();
      });
    });

    mountWaveCanvas();
    renderSubTabContent();
  }

  function mountWaveCanvas() {
    const host = workspaceEl.querySelector("#kl-wave-host");
    if (!host) return;
    if (waveCanvas) {
      waveCanvas.destroy();
      waveCanvas = null;
    }
    if (!activeWave || !(activeWave.lanes || []).length) {
      host.innerHTML = `<div class="empty-state">${escapeHtml(t("kl_no_waves"))}</div>`;
      return;
    }
    waveCanvas = new KernelWaveCanvas(host, activeWave, getIsaMap(), {
      mode: draft.waveMode,
      globalView: activeOverview?.occupancy?.global_view || null,
      onModeChange: (m) => {
        draft.waveMode = m;
      },
      onSelectToken: (tok) => {
        selectIsaInstruction(tok.line, tok.iteration || 0, { scrollIsa: true, focusWave: false });
      },
    });
    if (selectedIsaLine != null) waveCanvas.setHighlightedLine(selectedIsaLine);
    updateIterBar();
  }

  function updateIterBar() {
    const bar = workspaceEl.querySelector("#kl-iter-bar");
    if (!bar) return;
    if (selectedIsaLine == null) {
      bar.innerHTML = `<span class="muted">${escapeHtml(t("kl_click_hint"))}</span>`;
      return;
    }
    const isa = getIsaMap().get(selectedIsaLine);
    const iters = activeWave?.line_iterations?.[String(selectedIsaLine)] || [];
    const iterCtrl =
      iters.length > 0
        ? `
          <span class="muted">Iter</span>
          <button class="btn btn-secondary btn-xs" id="kl-iter-prev" ${selectedIterIdx <= 0 ? "disabled" : ""}>◀</button>
          <span class="mono">${selectedIterIdx + 1}/${iters.length}</span>
          <button class="btn btn-secondary btn-xs" id="kl-iter-next" ${selectedIterIdx >= iters.length - 1 ? "disabled" : ""}>▶</button>
        `
        : "";
    bar.innerHTML = `
      <span class="badge">#${selectedIsaLine}</span>
      <code class="mono" style="max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(isa?.inst || "")}">${escapeHtml(isa?.inst || "")}</code>
      ${iterCtrl}
      <button class="btn btn-secondary btn-xs" id="kl-copy-isa">${escapeHtml(t("btn_copy_name"))}</button>
    `;
    bar.querySelector("#kl-iter-prev")?.addEventListener("click", () => {
      selectIsaInstruction(selectedIsaLine, Math.max(0, selectedIterIdx - 1), { scrollIsa: false, focusWave: true });
    });
    bar.querySelector("#kl-iter-next")?.addEventListener("click", () => {
      selectIsaInstruction(selectedIsaLine, Math.min(iters.length - 1, selectedIterIdx + 1), { scrollIsa: false, focusWave: true });
    });
    bar.querySelector("#kl-copy-isa")?.addEventListener("click", async () => {
      if (isa?.inst) {
        await navigator.clipboard?.writeText(isa.inst).catch(() => {});
        const btn = bar.querySelector("#kl-copy-isa");
        if (btn) btn.textContent = "✓";
        setTimeout(() => {
          if (btn) btn.textContent = t("btn_copy_name");
        }, 1200);
      }
    });
  }

  function selectIsaInstruction(lineNum, iterIdx = 0, opts = { scrollIsa: true, focusWave: true }) {
    selectedIsaLine = Number(lineNum);
    selectedIterIdx = Number(iterIdx || 0);
    const isa = getIsaMap().get(selectedIsaLine);
    if (isa?.source_file && isa.source_line > 0) {
      activeSourceFile = isa.source_file;
      highlightedSourceLine = { file: isa.source_file, line: isa.source_line };
    }
    if (opts.focusWave && waveCanvas) {
      waveCanvas.focusLine(selectedIsaLine, selectedIterIdx);
    } else if (waveCanvas) {
      waveCanvas.setHighlightedLine(selectedIsaLine);
    }
    updateIterBar();

    if (draft.activeSubTab !== "isa") {
      draft.activeSubTab = "isa";
      workspaceEl.querySelectorAll("[data-subtab]").forEach((b) =>
        b.classList.toggle("active", b.dataset.subtab === "isa")
      );
      renderSubTabContent();
    } else {
      // Unfold any label section hiding this line, then re-render ISA highlights & SVG arrows
      expandSectionContaining(selectedIsaLine);
      renderIsaAndSource(workspaceEl.querySelector("#kl-subtab-body"), { scrollToSelected: opts.scrollIsa });
    }
  }

  function expandSectionContaining(targetLine) {
    if (!activeOverview) return;
    let curLabel = null;
    for (const r of activeOverview.isa_lines || []) {
      if (r.kind === "label") curLabel = r.line;
      if (r.line === targetLine && curLabel != null) {
        collapsedLabels.delete(curLabel);
        return;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Sub-Tab Router
  // -------------------------------------------------------------------------
  function renderSubTabContent() {
    const body = workspaceEl.querySelector("#kl-subtab-body");
    if (!body || !activeOverview) return;
    disposeChartsIn(body);

    if (draft.activeSubTab === "isa") {
      renderIsaAndSource(body, { scrollToSelected: false });
    } else if (draft.activeSubTab === "flame") {
      renderFlameAndHotspot(body);
    } else if (draft.activeSubTab === "occ") {
      renderOccupancyAndStates(body);
    } else {
      renderPmcAndLogs(body);
    }
  }

  // -------------------------------------------------------------------------
  // Sub-Tab 1: ISA <-> Source Split View + SVG Waitcnt Dependency Arcs
  // -------------------------------------------------------------------------
  function renderIsaAndSource(body, { scrollToSelected = false } = {}) {
    const ov = activeOverview;
    const latMode = draft.latencyMode; // "nonhidden" | "total" | "mean"
    const rowMetric = (r) =>
      latMode === "nonhidden"
        ? r.nonhidden_latency
        : latMode === "mean"
          ? r.mean_latency
          : r.latency;
    const latColTitle =
      latMode === "nonhidden" ? "Nonhidden" : latMode === "mean" ? "Mean cyc" : "Total cyc";
    const useNonhidden = latMode === "nonhidden";

    // Build wave-specific waitcnt lookup (target wave preferred over overview default)
    const waitSources = new Map();
    const waitedBy = new Map();
    const waitEdges = activeWave?.waitcnt || [];
    for (const e of waitEdges) {
      waitSources.set(e.wait_line, e.sources);
      for (const s of e.sources) {
        if (!waitedBy.has(s)) waitedBy.set(s, []);
        waitedBy.get(s).push(e.wait_line);
      }
    }

    // Active dependency chain around selectedIsaLine
    const depMemSet = new Set();
    const depWaitSet = new Set();
    const activeArcs = []; // [{ fromLine, toLine }]
    if (selectedIsaLine != null) {
      const srcs = waitSources.get(selectedIsaLine);
      if (srcs?.length) {
        depWaitSet.add(selectedIsaLine);
        for (const s of srcs) {
          depMemSet.add(s);
          activeArcs.push({ fromLine: s, toLine: selectedIsaLine });
        }
      }
      const waits = waitedBy.get(selectedIsaLine);
      if (waits?.length) {
        depMemSet.add(selectedIsaLine);
        for (const w of waits) {
          depWaitSet.add(w);
          activeArcs.push({ fromLine: selectedIsaLine, toLine: w });
        }
      }
    }

    // Filter ISA lines
    const q = isaSearch.trim().toLowerCase();
    const rows = ov.isa_lines || [];
    let currentLabelId = null;
    const visibleRows = [];
    for (const r of rows) {
      if (r.kind === "label") {
        currentLabelId = r.line;
        if (!q && !isaOnlyHot && isaPipeFilter === "all") {
          visibleRows.push({ ...r, _isLabel: true, _collapsed: collapsedLabels.has(r.line) });
        }
        continue;
      }
      if (isaFoldLabels && !q && !isaOnlyHot && isaPipeFilter === "all" && currentLabelId != null && collapsedLabels.has(currentLabelId)) {
        continue;
      }
      if (isaOnlyHot && r.hitcount <= 0) continue;
      if (isaPipeFilter !== "all" && r.kind !== isaPipeFilter) continue;
      if (q && !r.inst.toLowerCase().includes(q) && !r.source_ref.toLowerCase().includes(q)) continue;
      visibleRows.push(r);
    }

    const maxRowLat = Math.max(1, ...visibleRows.map((r) => rowMetric(r) || 0));

    // Top-8 Hotspot ISA Quick-Jump Strip
    const topHotIsa = [...rows]
      .filter((r) => r.hitcount > 0 && rowMetric(r) > 0)
      .sort((a, b) => rowMetric(b) - rowMetric(a))
      .slice(0, 8);
    const topHotHtml = topHotIsa.length
      ? `
        <div class="kl-hot-strip">
          <span class="history-prefix">${escapeHtml(t("kl_top_hot_isa"))}:</span>
          ${topHotIsa
            .map(
              (r) =>
                `<button type="button" class="history-pill ${r.line === selectedIsaLine ? "active" : ""}" data-hot-jump="${r.line}" title="${escapeHtml(r.inst)}"><span class="kw-swatch" style="background:${KIND_BAR_COLORS[r.kind] || "#64748b"}"></span><span>#${r.line} ${escapeHtml(r.mnemonic)}</span><strong style="color:var(--accent);">${fmtInt(Math.round(rowMetric(r)))}</strong></button>`
            )
            .join("")}
        </div>
      `
      : "";

    const sources = ov.sources || [];
    const curSource = sources.find((s) => s.path === activeSourceFile) || sources[0] || null;
    const sourceIsaHighlightSet = new Set();
    if (highlightedSourceLine && curSource && curSource.path === highlightedSourceLine.file) {
      const slObj = curSource.lines.find((l) => l.line === highlightedSourceLine.line);
      if (slObj) for (const ln of slObj.isa_lines || []) sourceIsaHighlightSet.add(ln);
    }

    // Render Right Pane (Source Code OR Microarch Pipe Summary when no debug symbols)
    let rightPaneHtml = "";
    if (curSource && curSource.has_text) {
      const maxSrcLat = Math.max(
        1,
        ...curSource.lines.map((l) => (useNonhidden ? l.nonhidden : l.latency) || 0)
      );
      const fileSel =
        sources.length > 1
          ? `<select id="kl-src-select" class="pill-select mono">${sources
              .map(
                (s) =>
                  `<option value="${escapeHtml(s.path)}" ${s.path === curSource.path ? "selected" : ""}>${escapeHtml(s.name)}</option>`
              )
              .join("")}</select>`
          : `<span class="mono" style="font-size:12px;font-weight:600;">${escapeHtml(curSource.name)}</span>`;

      rightPaneHtml = `
        <div class="kl-pane-head">
          ${fileSel}
          <span class="muted" style="font-size:11px;">${escapeHtml(t("kl_src_click_hint"))}</span>
        </div>
        <div class="kl-src-scroll" id="kl-src-scroll">
          ${curSource.lines
            .map((l) => {
              const val = useNonhidden ? l.nonhidden : l.latency;
              const pct = val > 0 ? Math.min(100, (val / maxSrcLat) * 100) : 0;
              const isSel =
                highlightedSourceLine &&
                highlightedSourceLine.file === curSource.path &&
                highlightedSourceLine.line === l.line;
              return `
                <div class="kl-src-row ${l.isa_lines.length ? "clickable" : ""} ${isSel ? "kl-src-active" : ""}" data-src-line="${l.line}">
                  <span class="kl-src-ln mono">${l.line}</span>
                  <span class="kl-src-heat">
                    ${val > 0 ? `<span class="kl-heat-fill" style="width:${pct.toFixed(1)}%"></span><span class="kl-heat-num mono">${fmtInt(val)}</span>` : ""}
                  </span>
                  <code class="kl-src-code mono">${highlightSourceLine(l.text || " ")}</code>
                </div>
              `;
            })
            .join("")}
        </div>
      `;
    } else {
      // Source-less precompiled kernel (e.g. rocBLAS Tensile): show rich Pipe Breakdown & Waitcnt Chain Inspector
      const pipeRows = Object.entries(ov.summary.pipe_breakdown || {})
        .sort((a, b) => b[1].latency - a[1].latency)
        .map(([k, v]) => {
          const share = ((v.latency / Math.max(1, ov.summary.total_cycles)) * 100).toFixed(1);
          const nhShare = ((v.nonhidden / Math.max(1, ov.summary.total_nonhidden)) * 100).toFixed(1);
          return `
            <tr class="clickable" data-filter-pipe="${escapeHtml(k)}">
              <td><span class="kw-swatch" style="background:${KIND_BAR_COLORS[k] || "#64748b"};margin-right:6px;"></span><strong>${escapeHtml(KIND_LABELS[k] || k.toUpperCase())}</strong></td>
              <td class="num">${fmtInt(v.hits)}</td>
              <td class="num">${fmtInt(v.latency)} (${share}%)</td>
              <td class="num">${fmtInt(v.nonhidden)} (${nhShare}%)</td>
              <td class="num">${fmtInt(v.stall)}</td>
            </tr>
          `;
        })
        .join("");
      const depDetail = activeArcs.length
        ? `
          <div class="kl-dep-box">
            <strong>Waitcnt 依赖链 (#${selectedIsaLine})</strong>
            <div class="muted" style="font-size:11.5px;margin-top:4px;">
              ${activeArcs
                .slice(0, 12)
                .map((a) => {
                  const srcIsa = getIsaMap().get(a.fromLine);
                  const dstIsa = getIsaMap().get(a.toLine);
                  return `<div class="mono" style="margin-top:3px;"><span style="color:var(--accent);">#${a.fromLine}</span> ${escapeHtml((srcIsa?.mnemonic || ""))} → <span style="color:var(--amber);">#${a.toLine}</span> ${escapeHtml((dstIsa?.inst || "").slice(0, 36))}</div>`;
                })
                .join("")}
            </div>
          </div>
        `
        : "";
      rightPaneHtml = `
        <div class="kl-pane-head">
          <strong style="font-size:12px;">${escapeHtml(t("kl_no_source_title"))}</strong>
          <span class="badge">ISA + Pipes</span>
        </div>
        <div style="padding:12px;display:flex;flex-direction:column;gap:12px;overflow:auto;">
          <p class="muted" style="margin:0;font-size:12px;">${escapeHtml(t("kl_no_source_desc"))}</p>
          <table>
            <thead>
              <tr>
                <th>Pipe</th>
                <th class="num">Hits</th>
                <th class="num">Total cyc</th>
                <th class="num">Nonhidden</th>
                <th class="num">Stall</th>
              </tr>
            </thead>
            <tbody>${pipeRows}</tbody>
          </table>
          ${depDetail}
        </div>
      `;
    }

    body.innerHTML = `
      ${topHotHtml}
      <div class="kl-isa-toolbar">
        <input id="kl-isa-search" class="mono" type="text" value="${escapeHtml(isaSearch)}" placeholder="${escapeHtml(t("kl_isa_search_ph"))}" style="width:240px;" />
        <select id="kl-isa-pipe" class="pill-select">
          <option value="all">${escapeHtml(t("kl_pipe_all"))}</option>
          ${["matrix", "vector", "lds", "memory", "wait", "scalar_alu", "scalar_memory", "branch", "control"]
            .map(
              (k) =>
                `<option value="${k}" ${isaPipeFilter === k ? "selected" : ""}>${KIND_LABELS[k]}</option>`
            )
            .join("")}
        </select>
        <label class="stage-chip ${isaOnlyHot ? "active" : ""}">
          <input id="kl-only-hot" type="checkbox" ${isaOnlyHot ? "checked" : ""} style="display:none;" />
          <span>${escapeHtml(t("kl_only_hot"))}</span>
        </label>
        <label class="stage-chip ${isaFoldLabels ? "active" : ""}">
          <input id="kl-fold-labels" type="checkbox" ${isaFoldLabels ? "checked" : ""} style="display:none;" />
          <span>${escapeHtml(t("kl_fold_labels"))}</span>
        </label>
        <span class="muted mono" style="margin-left:auto;font-size:11px;">${visibleRows.length} / ${rows.length} ISA · ${waitEdges.length} waitcnt deps</span>
      </div>

      <div class="kl-split">
        <div class="kl-pane kl-isa-pane">
          <div class="kl-isa-scroll" id="kl-isa-scroll">
            <svg class="kl-wait-svg" id="kl-wait-svg"></svg>
            <table class="kl-isa-table">
              <thead>
                <tr>
                  <th style="width:42px;">#</th>
                  <th>ISA Instruction</th>
                  <th class="num" style="width:58px;">Hit</th>
                  <th class="num" style="width:94px;">${latColTitle}</th>
                  <th class="num" style="width:74px;">Hidden</th>
                  <th class="num" style="width:68px;">Stall</th>
                  <th style="width:112px;">Wait / Src</th>
                </tr>
              </thead>
              <tbody>
                ${visibleRows
                  .slice(0, 1200)
                  .map((r) => {
                    if (r._isLabel) {
                      return `
                        <tr class="kl-isa-label clickable" data-toggle-label="${r.line}">
                          <td class="mono muted">${r.line}</td>
                          <td colspan="6" class="mono"><strong>${r._collapsed ? "▸" : "▾"} ${escapeHtml(r.inst)}</strong></td>
                        </tr>
                      `;
                    }
                    const shownLat = rowMetric(r);
                    const barPct = shownLat > 0 ? Math.min(100, (shownLat / maxRowLat) * 100) : 0;
                    const isSel = r.line === selectedIsaLine;
                    const isSrcHl = sourceIsaHighlightSet.has(r.line);
                    const isDepMem = depMemSet.has(r.line);
                    const isDepWait = depWaitSet.has(r.line);
                    const rowCls = [
                      "clickable",
                      isSel ? "kl-row-selected" : "",
                      isSrcHl ? "kl-row-src-hl" : "",
                      isDepMem ? "kl-row-dep-mem" : "",
                      isDepWait ? "kl-row-dep-wait" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");

                    const wSrcs = waitSources.get(r.line) || r.waitcnt_sources || [];
                    const wBy = waitedBy.get(r.line) || r.waited_by || [];
                    let depTag = "";
                    if (wSrcs.length) {
                      depTag = `<button type="button" class="kl-dep-pill kl-dep-wait" data-dep-jump="${wSrcs[0]}" title="点击跳转至访存指令 #${wSrcs[0]} (共等待: ${wSrcs.join(", ")})">← ${wSrcs.length} mem</button>`;
                    } else if (wBy.length) {
                      depTag = `<button type="button" class="kl-dep-pill kl-dep-mem" data-dep-jump="${wBy[0]}" title="点击跳转至等待指令 s_waitcnt #${wBy[0]}">→ #${wBy[0]}</button>`;
                    } else if (r.source_line > 0) {
                      depTag = `<span class="muted mono" style="font-size:10.5px;">L${r.source_line}</span>`;
                    }

                    // Tint only the mnemonic token, matching RCV instruction_style.cpp
                    const trimmed = r.inst.trimStart();
                    const spIdx = trimmed.search(/\s/);
                    const mnem = spIdx > 0 ? trimmed.slice(0, spIdx) : trimmed;
                    const rest = spIdx > 0 ? trimmed.slice(spIdx) : "";
                    const shownStr =
                      latMode === "mean" ? Number(shownLat).toFixed(1) : fmtInt(shownLat);

                    return `
                      <tr class="${rowCls}" data-isa-line="${r.line}">
                        <td class="mono muted">${r.line}</td>
                        <td class="mono kl-isa-code"><span class="kl-op-${escapeHtml(r.kind)}">${escapeHtml(mnem)}</span><span class="kl-operands">${escapeHtml(rest)}</span></td>
                        <td class="num">${r.hitcount > 0 ? fmtInt(r.hitcount) : "—"}</td>
                        <td class="num kl-lat-cell">
                          ${shownLat > 0 ? `<span class="kl-cell-bar" style="width:${barPct.toFixed(1)}%"></span><span>${shownStr}</span>` : "—"}
                        </td>
                        <td class="num muted">${r.hidden_latency > 0 ? fmtInt(r.hidden_latency) : "—"}</td>
                        <td class="num" style="color:${r.stall > 0 ? "var(--amber)" : "var(--muted)"};">${r.stall > 0 ? fmtInt(r.stall) : "—"}</td>
                        <td>${depTag}</td>
                      </tr>
                    `;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>
        <div class="kl-pane kl-src-pane">${rightPaneHtml}</div>
      </div>
    `;

    // Bind Top-8 Hotspot Quick Jump
    body.querySelectorAll("[data-hot-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectIsaInstruction(Number(btn.dataset.hotJump), 0, { scrollIsa: true, focusWave: true });
      });
    });

    // Bind direct waitcnt dependency jump pills
    body.querySelectorAll("[data-dep-jump]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        selectIsaInstruction(Number(btn.dataset.depJump), 0, { scrollIsa: true, focusWave: true });
      });
    });

    // Bind toolbar
    const searchEl = body.querySelector("#kl-isa-search");
    searchEl.addEventListener("input", (e) => {
      isaSearch = e.target.value;
      renderIsaAndSource(body);
    });
    body.querySelector("#kl-isa-pipe").addEventListener("change", (e) => {
      isaPipeFilter = e.target.value;
      renderIsaAndSource(body);
    });
    body.querySelector("#kl-only-hot").addEventListener("change", (e) => {
      isaOnlyHot = e.target.checked;
      renderIsaAndSource(body);
    });
    body.querySelector("#kl-fold-labels").addEventListener("change", (e) => {
      isaFoldLabels = e.target.checked;
      renderIsaAndSource(body);
    });

    // Label folding
    body.querySelectorAll("[data-toggle-label]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const lid = Number(tr.dataset.toggleLabel);
        if (collapsedLabels.has(lid)) collapsedLabels.delete(lid);
        else collapsedLabels.add(lid);
        renderIsaAndSource(body);
      });
    });

    // ISA row clicks
    body.querySelectorAll("[data-isa-line]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const ln = Number(tr.dataset.isaLine);
        selectIsaInstruction(ln, 0, { scrollIsa: false, focusWave: true });
      });
    });

    // Right pane bindings: Source file select & source line click
    body.querySelector("#kl-src-select")?.addEventListener("change", (e) => {
      activeSourceFile = e.target.value;
      renderIsaAndSource(body);
    });
    body.querySelectorAll("[data-src-line]").forEach((el) => {
      el.addEventListener("click", () => {
        if (!curSource) return;
        const sl = Number(el.dataset.srcLine);
        const obj = curSource.lines.find((l) => l.line === sl);
        if (!obj || !obj.isa_lines.length) return;
        if (highlightedSourceLine?.file === curSource.path && highlightedSourceLine?.line === sl) {
          highlightedSourceLine = null;
          renderIsaAndSource(body);
        } else {
          highlightedSourceLine = { file: curSource.path, line: sl };
          selectedIsaLine = obj.isa_lines[0];
          selectedIterIdx = 0;
          expandSectionContaining(selectedIsaLine);
          if (waveCanvas) waveCanvas.focusLine(selectedIsaLine, 0);
          updateIterBar();
          renderIsaAndSource(body, { scrollToSelected: true });
        }
      });
    });

    // Source-less pipe filter click
    body.querySelectorAll("[data-filter-pipe]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const p = tr.dataset.filterPipe;
        isaPipeFilter = isaPipeFilter === p ? "all" : p;
        renderIsaAndSource(body);
      });
    });

    // Scroll selected ISA / Source row into view & draw SVG waitcnt dependency arcs
    const scrollEl = body.querySelector("#kl-isa-scroll");
    if (scrollToSelected && selectedIsaLine != null) {
      const targetRow = scrollEl?.querySelector(`[data-isa-line="${selectedIsaLine}"]`);
      if (targetRow) targetRow.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    if (highlightedSourceLine) {
      const srcRow = body.querySelector(`#kl-src-scroll [data-src-line="${highlightedSourceLine.line}"]`);
      if (srcRow) srcRow.scrollIntoView({ block: "nearest" });
    }

    drawWaitcntArcs(scrollEl, body.querySelector("#kl-wait-svg"), activeArcs);
  }

  function drawWaitcntArcs(scrollEl, svgEl, arcs) {
    if (!scrollEl || !svgEl) return;
    svgEl.innerHTML = "";
    if (!arcs.length) return;

    const totalH = scrollEl.scrollHeight;
    svgEl.setAttribute("width", "36");
    svgEl.setAttribute("height", String(totalH));

    const parentRect = scrollEl.getBoundingClientRect();
    const scrollTop = scrollEl.scrollTop;
    const paths = [];

    arcs.slice(0, 18).forEach((arc, idx) => {
      const fromRow = scrollEl.querySelector(`[data-isa-line="${arc.fromLine}"]`);
      const toRow = scrollEl.querySelector(`[data-isa-line="${arc.toLine}"]`);
      if (!fromRow || !toRow) return;
      const y1 = fromRow.getBoundingClientRect().top - parentRect.top + scrollTop + fromRow.offsetHeight / 2;
      const y2 = toRow.getBoundingClientRect().top - parentRect.top + scrollTop + toRow.offsetHeight / 2;
      const bulge = Math.max(4, 28 - (idx % 6) * 4);
      paths.push(
        `<path d="M 33 ${y1.toFixed(1)} C ${bulge} ${y1.toFixed(1)}, ${bulge} ${y2.toFixed(1)}, 33 ${y2.toFixed(1)}" fill="none" stroke="var(--amber)" stroke-width="1.5" stroke-opacity="0.85" />` +
          `<circle cx="33" cy="${y1.toFixed(1)}" r="2.4" fill="var(--accent)" />` +
          `<circle cx="33" cy="${y2.toFixed(1)}" r="2.6" fill="var(--amber)" />`
      );
    });
    svgEl.innerHTML = paths.join("");
  }

  // -------------------------------------------------------------------------
  // Sub-Tab 2: Zoomable Flamegraph & Hotspot Latency Histogram
  // -------------------------------------------------------------------------
  function renderFlameAndHotspot(body) {
    const ov = activeOverview;
    const useNonhidden = draft.latencyMode === "nonhidden";
    const weightKey = useNonhidden ? "nonhidden" : "total";
    const fgRoot = ov.flamegraph?.root;
    if (!flameZoomPath.length && fgRoot) flameZoomPath = [fgRoot];
    const focusNode = flameZoomPath[flameZoomPath.length - 1] || fgRoot;

    // Flatten levels from focusNode (up to 4 levels deep)
    const levels = [];
    const collectLevel = (node, depth, leftPct, widthPct) => {
      if (!levels[depth]) levels[depth] = [];
      levels[depth].push({ node, leftPct, widthPct });
      const children = (node.children || []).filter((c) => (c[weightKey] || 0) > 0);
      const sumW = children.reduce((acc, c) => acc + (c[weightKey] || 0), 0);
      if (!sumW || depth >= 3) return;
      let cursor = leftPct;
      for (const ch of children) {
        const w = ((ch[weightKey] || 0) / sumW) * widthPct;
        if (w >= 0.45) {
          collectLevel(ch, depth + 1, cursor, w);
        }
        cursor += w;
      }
    };
    if (focusNode && (focusNode[weightKey] || 0) > 0) {
      collectLevel(focusNode, 0, 0, 100);
    }

    const breadcrumbHtml = flameZoomPath
      .map(
        (n, idx) =>
          `<button class="btn btn-secondary btn-xs" data-fg-crumb="${idx}">${escapeHtml(n.name.slice(0, 36))}</button>`
      )
      .join('<span class="muted">›</span>');

    const rowsHtml = levels
      .map(
        (lvl, dIdx) => `
          <div class="kl-fg-row">
            ${lvl
              .map((item, iIdx) => {
                const n = item.node;
                const bg = KIND_BAR_COLORS[n.kind] || "#38bdf8";
                const fg = contrastText(bg);
                const val = n[weightKey] || 0;
                const tot = focusNode[weightKey] || 1;
                const share = ((val / tot) * 100).toFixed(1);
                const tip = `${n.name} | Total: ${fmtInt(n.total)} | Nonhidden: ${fmtInt(n.nonhidden)} | Hidden: ${fmtInt(n.hidden)} | Stall: ${fmtInt(n.stall)}`;
                return `
                  <div class="kl-fg-bar" data-fg-depth="${dIdx}" data-fg-idx="${iIdx}" title="${escapeHtml(tip)}" style="left:${item.leftPct.toFixed(3)}%;width:${Math.max(0.4, item.widthPct - 0.15).toFixed(3)}%;background:${bg};color:${fg};">
                    <span>${escapeHtml(n.name)} (${share}%)</span>
                  </div>
                `;
              })
              .join("")}
          </div>
        `
      )
      .join("");

    body.innerHTML = `
      <div class="form-stack">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
          <div class="row-gap">${breadcrumbHtml}</div>
          <span class="muted" style="font-size:11.5px;">${escapeHtml(t("kl_fg_hint"))}</span>
        </div>
        <div class="kl-fg-stage">${rowsHtml || `<div class="muted" style="padding:16px;">${escapeHtml(t("kl_no_data"))}</div>`}</div>
        <div id="kl-fg-hover" class="mono muted" style="font-size:11.5px;min-height:18px;"></div>

        <div class="card-header" style="margin-top:8px;">
          <h3>${escapeHtml(t("kl_hotspot_title"))}</h3>
          <span class="hint">${escapeHtml(t("kl_hotspot_hint"))}</span>
        </div>
        <div id="kl-hotspot-chart" class="chart-box" style="height:260px;"></div>
      </div>
    `;

    // Breadcrumb zoom out
    body.querySelectorAll("[data-fg-crumb]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.fgCrumb);
        flameZoomPath = flameZoomPath.slice(0, idx + 1);
        renderFlameAndHotspot(body);
      });
    });

    // Flamegraph frame hover & click
    const hoverEl = body.querySelector("#kl-fg-hover");
    body.querySelectorAll(".kl-fg-bar").forEach((el) => {
      const d = Number(el.dataset.fgDepth);
      const i = Number(el.dataset.fgIdx);
      const node = levels[d]?.[i]?.node;
      if (!node) return;
      el.addEventListener("mouseenter", () => {
        hoverEl.textContent = `${node.name}  ·  Total ${fmtInt(node.total)} cyc  |  Nonhidden ${fmtInt(node.nonhidden)} cyc  |  Hidden ${fmtInt(node.hidden)} cyc  |  Stall ${fmtInt(node.stall)} cyc`;
      });
      el.addEventListener("click", () => {
        if (node.line != null) {
          selectIsaInstruction(node.line, 0, { scrollIsa: true, focusWave: true });
        } else if (node.children?.length) {
          if (node !== focusNode) {
            flameZoomPath = [...flameZoomPath, node];
            renderFlameAndHotspot(body);
          }
        }
      });
    });

    // Hotspot Latency Histogram (ECharts)
    const bins = useNonhidden ? ov.hotspot?.bins_nonhidden || [] : ov.hotspot?.bins_total || [];
    const chEl = body.querySelector("#kl-hotspot-chart");
    if (!bins.length) {
      chEl.innerHTML = `<div class="empty-state">${escapeHtml(t("kl_no_data"))}</div>`;
      return;
    }
    const c = getChartTheme();
    const chart = initChart(chEl);
    if (!chart) return;
    chart.setOption({
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        backgroundColor: c.tooltipBg,
        borderColor: c.axis,
        textStyle: { color: c.text, fontFamily: "Maple Mono, monospace", fontSize: 11.5 },
        formatter: (params) => {
          const idx = params[0]?.dataIndex ?? 0;
          const b = bins[idx];
          return `<div><strong>${b.label} cyc/inst</strong><br/>Total Cycles: ${fmtInt(b.total_cycles)}<br/>Instructions: ${b.inst_count}<br/>ISA Lines: #${b.first_line} – #${b.last_line}</div>`;
        },
      },
      grid: { left: 68, right: 20, top: 20, bottom: 52 },
      xAxis: {
        type: "category",
        data: bins.map((b) => b.label),
        axisLabel: { color: c.label, rotate: 32, fontSize: 10.5 },
        axisLine: { lineStyle: { color: c.axis } },
      },
      yAxis: {
        type: "value",
        name: "Cycles",
        nameTextStyle: { color: c.label },
        axisLabel: { color: c.label },
        splitLine: { lineStyle: { color: c.grid } },
      },
      series: [
        {
          name: "Cycles",
          type: "bar",
          data: bins.map((b) => b.total_cycles),
          itemStyle: { color: useNonhidden ? "#38bdf8" : "#a78bfa", borderRadius: [4, 4, 0, 0] },
        },
      ],
    });
    chart.off("click");
    chart.on("click", (params) => {
      const b = bins[params.dataIndex];
      if (b?.first_line != null) {
        selectIsaInstruction(b.first_line, 0, { scrollIsa: true, focusWave: true });
      }
    });
  }

  // -------------------------------------------------------------------------
  // Sub-Tab 3: Occupancy & Wave States Curves
  // -------------------------------------------------------------------------
  function renderOccupancyAndStates(body) {
    const ov = activeOverview;
    const lim = ov.occupancy_limits;
    const limBarHtml = lim
      ? `
        <div class="kl-occ-limit-card">
          <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;margin-bottom:8px;">
            <strong>${escapeHtml(t("kl_occ_limiter_title"))} · ${escapeHtml(lim.arch_family)} (Wave${lim.wave_size})</strong>
            <span class="badge ${lim.theoretical_occupancy_pct <= 35 ? "badge-amber" : "badge-green"}">${lim.effective_waves_per_simd} / ${lim.max_waves_per_simd} Waves/SIMD (${lim.theoretical_occupancy_pct}%) · Limiter: ${escapeHtml(lim.limiting_factor)}</span>
          </div>
          <div class="kl-limit-bars">
            ${[
              ["VGPR", lim.vgpr_limit, lim.vgpr_count ? `${lim.vgpr_count} VGPR` : "n/a"],
              ["LDS", lim.lds_limit, fmtBytes(lim.lds_bytes)],
              ["Workgroup", lim.wg_limit, lim.workgroup_threads ? `${lim.workgroup_threads} threads` : "n/a"],
            ]
              .map(([label, val, sub]) => {
                const pct = Math.min(100, (val / Math.max(1, lim.max_waves_per_simd)) * 100);
                const isBottleneck = lim.limiting_factor === label;
                return `
                  <div class="kl-lim-row">
                    <span class="mono" style="width:92px;font-weight:600;color:${isBottleneck ? "var(--amber)" : "var(--text)"};">${label}</span>
                    <div class="kl-lim-track"><div class="kl-lim-fill" style="width:${pct.toFixed(1)}%;background:${isBottleneck ? "var(--amber)" : "var(--accent)"};"></div></div>
                    <span class="mono" style="width:140px;text-align:right;font-size:11px;">${val}/${lim.max_waves_per_simd}w · <span class="muted">${sub}</span></span>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `
      : "";

    body.innerHTML = `
      ${limBarHtml}
      <div class="grid-2">
        <div class="card" style="box-shadow:none;">
          <div class="card-header">
            <h3>${escapeHtml(t("kl_occ_se_title"))}</h3>
            <span class="hint">Peak ${fmtInt(ov.occupancy?.peak_waves || 0)} waves · Tail ${ov.occupancy?.global_view?.tail_pct ?? 0}%</span>
          </div>
          <div id="kl-occ-chart" class="chart-box" style="height:260px;"></div>
        </div>
        <div class="card" style="box-shadow:none;">
          <div class="card-header">
            <h3>${escapeHtml(t("kl_wstates_title"))}</h3>
            <span class="hint">EXEC / WAIT / STALL / IDLE</span>
          </div>
          <div id="kl-wstate-chart" class="chart-box" style="height:260px;"></div>
        </div>
      </div>
    `;

    const c = getChartTheme();
    // Occupancy chart
    const occEl = body.querySelector("#kl-occ-chart");
    const seSeries = Object.entries(ov.occupancy?.by_se || {});
    if (seSeries.length) {
      const palette = ["#38bdf8", "#34d399", "#fbbf24", "#a78bfa", "#fb7185", "#22d3ee"];
      initChart(occEl)?.setOption({
        backgroundColor: "transparent",
        tooltip: {
          trigger: "axis",
          backgroundColor: c.tooltipBg,
          borderColor: c.axis,
          textStyle: { color: c.text, fontFamily: "Maple Mono, monospace", fontSize: 11.5 },
        },
        legend: { top: 0, textStyle: { color: c.label } },
        grid: { left: 52, right: 20, top: 32, bottom: 32 },
        xAxis: {
          type: "value",
          scale: true,
          axisLabel: { color: c.label },
          axisLine: { lineStyle: { color: c.axis } },
          splitLine: { lineStyle: { color: c.grid } },
        },
        yAxis: {
          type: "value",
          name: "Waves",
          nameTextStyle: { color: c.label },
          axisLabel: { color: c.label },
          splitLine: { lineStyle: { color: c.grid } },
        },
        series: seSeries.map(([name, pts], idx) => ({
          name,
          type: "line",
          step: "end",
          showSymbol: false,
          areaStyle: { opacity: 0.14 },
          lineStyle: { width: 1.8, color: palette[idx % palette.length] },
          itemStyle: { color: palette[idx % palette.length] },
          data: pts,
        })),
      });
    } else {
      occEl.innerHTML = `<div class="empty-state">${escapeHtml(t("kl_no_data"))}</div>`;
    }

    // Wave States chart
    const wsEl = body.querySelector("#kl-wstate-chart");
    const wsMap = ov.wave_states || {};
    const wsColors = { EXEC: "#22c55e", WAIT: "#eab308", STALL: "#ef4444", IDLE: "#64748b" };
    const wsSeries = ["EXEC", "WAIT", "STALL", "IDLE"].filter((k) => (wsMap[k] || []).length >= 2);
    if (wsSeries.length) {
      initChart(wsEl)?.setOption({
        backgroundColor: "transparent",
        tooltip: {
          trigger: "axis",
          backgroundColor: c.tooltipBg,
          borderColor: c.axis,
          textStyle: { color: c.text, fontFamily: "Maple Mono, monospace", fontSize: 11.5 },
        },
        legend: { top: 0, textStyle: { color: c.label } },
        grid: { left: 52, right: 20, top: 32, bottom: 32 },
        xAxis: {
          type: "value",
          scale: true,
          axisLabel: { color: c.label },
          axisLine: { lineStyle: { color: c.axis } },
          splitLine: { lineStyle: { color: c.grid } },
        },
        yAxis: {
          type: "value",
          name: "Waves",
          nameTextStyle: { color: c.label },
          axisLabel: { color: c.label },
          splitLine: { lineStyle: { color: c.grid } },
        },
        series: wsSeries.map((name) => ({
          name,
          type: "line",
          step: "end",
          showSymbol: false,
          lineStyle: { width: 1.6, color: wsColors[name] },
          itemStyle: { color: wsColors[name] },
          data: wsMap[name],
        })),
      });
    } else {
      wsEl.innerHTML = `<div class="empty-state">${escapeHtml(t("kl_no_wstates"))}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // Sub-Tab 4: PMC Hardware Counters, Kernel Resources & Capture Log
  // -------------------------------------------------------------------------
  function renderPmcAndLogs(body) {
    const ov = activeOverview;
    const km = ov.kernel_meta || {};
    const pmc = ov.pmc;

    const pmcHtml = pmc
      ? `
        <div class="grid-2">
          <div class="table-wrap">
            <h4 style="margin:0 0 8px;font-size:12.5px;">Raw Hardware Counters (rocprofv3 --pmc)</h4>
            <table>
              <thead><tr><th>Counter</th><th class="num">Value</th></tr></thead>
              <tbody>
                ${Object.entries(pmc.raw)
                  .map(
                    ([k, v]) =>
                      `<tr><td class="mono">${escapeHtml(k)}</td><td class="num">${Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })}</td></tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
          <div class="form-stack">
            <h4 style="margin:0;font-size:12.5px;">${escapeHtml(t("kl_derived_title"))}</h4>
            <textarea id="kl-derived-input" class="mono kl-code-area" rows="4" spellcheck="false">${escapeHtml(draft.derivedFormulas)}</textarea>
            <div id="kl-derived-table" class="table-wrap"></div>
          </div>
        </div>
      `
      : `<div class="muted" style="font-size:12px;">${escapeHtml(t("kl_no_pmc"))}</div>`;

    body.innerHTML = `
      <div class="form-stack">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Dispatch Dir</th>
                <th>Grid</th>
                <th>Workgroup</th>
                <th class="num">VGPR</th>
                <th class="num">SGPR</th>
                <th class="num">LDS</th>
                <th class="num">Scratch</th>
                <th class="num">Duration</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td class="mono">${escapeHtml(ov.dir_path)}</td>
                <td class="mono">${km.grid ? km.grid.join("×") : "—"}</td>
                <td class="mono">${km.workgroup ? km.workgroup.join("×") : "—"}</td>
                <td class="num">${km.vgpr_count ?? "—"}</td>
                <td class="num">${km.sgpr_count ?? "—"}</td>
                <td class="num">${fmtBytes(km.lds_size)}</td>
                <td class="num">${fmtBytes(km.scratch_size)}</td>
                <td class="num">${fmtDurationNs(km.duration_ns)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        ${pmcHtml}
        <div>
          <h4 style="margin:4px 0 6px;font-size:12.5px;">rocprofv3 Log</h4>
          <pre class="md-box" style="max-height:220px;overflow:auto;">${escapeHtml(activeCapture?.log_tail || "(empty)")}</pre>
        </div>
      </div>
    `;

    if (pmc) {
      const derivedInput = body.querySelector("#kl-derived-input");
      const derivedTable = body.querySelector("#kl-derived-table");
      const updateDerived = () => {
        draft.derivedFormulas = derivedInput.value;
        localStorage.setItem(DERIVED_FORMULAS_KEY, draft.derivedFormulas);
        const rows = evaluateDerivedFormulas(draft.derivedFormulas, pmc.raw);
        derivedTable.innerHTML = rows.length
          ? `
            <table>
              <thead><tr><th>Derived Metric</th><th>Formula</th><th class="num">Value</th></tr></thead>
              <tbody>
                ${rows
                  .map(
                    (r) =>
                      `<tr><td class="mono"><strong>${escapeHtml(r.name)}</strong></td><td class="mono muted" style="font-size:10.5px;">${escapeHtml(r.expr)}</td><td class="num" style="color:${r.ok ? "var(--accent)" : "var(--red)"};">${r.ok ? r.value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "ERR"}</td></tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          `
          : `<div class="muted" style="font-size:11.5px;">输入形如 <code>Name := SQ_INSTS_VALU / SQ_WAVES</code> 的公式实时计算。</div>`;
      };
      derivedInput.addEventListener("input", updateDerived);
      updateDerived();
    }
  }

  // -------------------------------------------------------------------------
  // Initial Boot
  // -------------------------------------------------------------------------
  try {
    envData = await apiJson("/api/kernel-lab/env");
    if (envData.rocprof?.available) {
      envBadgeEl.className = "badge badge-green";
      envBadgeEl.textContent = `rocprofv3 ${envData.rocprof.version || "ready"}`;
    } else {
      envBadgeEl.className = "badge badge-amber";
      envBadgeEl.textContent = "rocprofv3 offline (import only)";
    }
  } catch {
    envBadgeEl.className = "badge badge-amber";
    envBadgeEl.textContent = "rocprofv3 check failed";
  }

  await refreshCaptures();

  return {
    onThemeChange() {
      if (waveCanvas) waveCanvas.refreshTheme();
      abCanvases.forEach((c) => c.refreshTheme());
      if (klPage === "diff" && draft.lastDiff) {
        const resEl = workspaceEl.querySelector("#kl-diff-result");
        if (resEl) paintKernelDiffResult(resEl, draft.lastDiff);
      } else if (activeOverview) {
        renderSubTabContent();
      }
    },
    destroy() {
      destroyed = true;
      destroyAb();
      stopPolling();
      if (waveCanvas) {
        waveCanvas.destroy();
        waveCanvas = null;
      }
      disposeChartsIn(container);
    },
  };
}
