import { apiJson, connectLiveStream } from "./api.js";
import { escapeHtml, fmtGiB } from "./charts.js";
import { applyTheme, cycleTheme, getLang, getTheme, localizeAlert, t, toggleLang } from "./i18n.js";
import { mountGuideView } from "./views/guide.js";
import { mountHardwareView } from "./views/hardware.js";
import { mountKernelGuideView } from "./views/kernel_guide.js";
import { mountKernelLab } from "./views/kernel_lab.js";
import { mountOmniOverview } from "./views/omni_overview.js";
import { mountOmniProfiler } from "./views/omni_profiler.js";
import { mountTraceLab } from "./views/trace_lab.js";
import { mountVllmOverview } from "./views/vllm_overview.js";
import { mountVllmProfiler } from "./views/vllm_profiler.js";

const state = {
  workspace: "serving", // "serving" | "kernel_lab"
  klPage: "inspect", // "inspect" | "diff"
  view: "hardware",
  range: "15m",
  instances: [],
  selectedInstanceId: null,
  activeViewHandle: null,
  latestHardware: [],
  latestAlerts: [],
  dismissedAlertsKey: "",
  showOtherAlerts: false,
  wsStatus: "connecting",
  drafts: {},
};

const viewContainer = document.querySelector("#view-container");
const instancePickerWrapEl = document.querySelector("#instance-picker-wrap");
const navServingEl = document.querySelector("#nav-serving");
const navKernelEl = document.querySelector("#nav-kernel");
const instanceSelectEl = document.querySelector("#instance-select");
const instDotEl = document.querySelector("#inst-dot");
const hwStripEl = document.querySelector("#hw-strip");
const alertBarEl = document.querySelector("#alert-bar");
const wsDotEl = document.querySelector("#ws-dot");
const wsLabelEl = document.querySelector("#ws-label");
const rangeSelect = document.querySelector("#range-select");
const btnSettings = document.querySelector("#btn-settings");
const settingsMenu = document.querySelector("#settings-menu");
const btnTheme = document.querySelector("#btn-theme");
const themeLabelEl = document.querySelector("#theme-label");
const btnLang = document.querySelector("#btn-lang");
const modalEl = document.querySelector("#modal-add");

function selectedInstance() {
  return state.instances.find((i) => i.id === state.selectedInstanceId) || null;
}

function instanceLabelById(id) {
  const found = state.instances.find((i) => i.id === id);
  return found ? found.name : id;
}

function applyStaticTranslations() {
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  });
  const themeKey = `theme_${getTheme()}`;
  themeLabelEl.textContent = t(themeKey);
  btnTheme.title = t("theme_title");
  btnLang.title = t("lang_title");
  btnLang.textContent = getLang() === "zh" ? "Switch to EN" : "切换为中文";
  document.querySelector("#btn-add-instance").title = t("btn_add_server");
  renderWsStatus();
  renderInstancePicker();
  renderHardwareStrip(state.latestHardware);
  renderAlerts(state.latestAlerts);
}

function renderWsStatus() {
  const s = state.wsStatus;
  wsDotEl.className = `dot ${s === "open" ? "dot-green" : s === "connecting" ? "dot-amber" : "dot-red"}`;
  wsLabelEl.textContent = s === "open" ? t("ws_live") : s === "connecting" ? t("ws_connecting") : t("ws_offline");
}

function renderInstancePicker() {
  const isKernelWs = state.workspace === "kernel_lab";

  // Top-level Workspace Switcher state
  document.querySelectorAll(".ws-switch-btn[data-workspace]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.workspace === state.workspace);
  });

  // Completely hide serving instance picker & serving nav when in Kernel Studio workspace
  instancePickerWrapEl.style.display = isKernelWs ? "none" : "inline-flex";
  navServingEl.style.display = isKernelWs ? "none" : "inline-flex";
  navKernelEl.style.display = isKernelWs ? "inline-flex" : "none";

  if (!state.instances.length) {
    instanceSelectEl.innerHTML = `<option value="">${escapeHtml(t("no_instance_short"))}</option>`;
    instanceSelectEl.disabled = true;
    instDotEl.className = "dot dot-muted";
  } else {
    instanceSelectEl.disabled = false;
    instanceSelectEl.innerHTML = state.instances
      .map((inst) => {
        const prefix = inst.engine_type === "vllm_omni" ? "[Omni]" : "[vLLM]";
        return `<option value="${escapeHtml(inst.id)}" ${inst.id === state.selectedInstanceId ? "selected" : ""}>${prefix} ${escapeHtml(inst.name)}</option>`;
      })
      .join("");
    const cur = selectedInstance();
    const healthy = cur?.latest_metrics?.healthy ?? true;
    instDotEl.className = `dot ${healthy ? "dot-green" : "dot-red"}`;
  }

  navServingEl.querySelectorAll(".seg-item[data-view]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === state.view);
  });
  navKernelEl.querySelectorAll(".seg-item[data-view]").forEach((btn) => {
    const match =
      btn.dataset.view === "kernel_lab"
        ? state.view === "kernel_lab" && (btn.dataset.klPage || "inspect") === state.klPage
        : btn.dataset.view === state.view;
    btn.classList.toggle("active", match);
  });

  // Show time-range dropdown ONLY on live time-series views (Overview & Hardware)
  const showRange = state.view === "vllm_overview" || state.view === "hardware";
  rangeSelect.style.display = showRange ? "inline-flex" : "none";
}

function renderHardwareStrip(devices) {
  state.latestHardware = devices || [];
  const gpus = state.latestHardware.filter((d) => d.kind === "gpu");
  if (!gpus.length) {
    hwStripEl.innerHTML = `<span class="muted">${escapeHtml(t("hw_no_gpu"))}</span>`;
    return;
  }
  const gpu = gpus[0];
  const shortName = gpu.extra?.gfx_arch || gpu.name.replace(/\s*\(card\d+\)/i, "");
  const vramUsed = gpu.mem_used_bytes != null ? `${(gpu.mem_used_bytes / 1024 ** 3).toFixed(1)}` : "—";
  const vramTot = gpu.mem_total_bytes != null ? `${(gpu.mem_total_bytes / 1024 ** 3).toFixed(0)}G` : "—";
  const gttUsed = gpu.gtt_used_bytes != null ? `${(gpu.gtt_used_bytes / 1024 ** 3).toFixed(1)}G` : null;

  const parts = [
    `<span class="hw-metric"><span class="dot dot-cyan"></span><strong>${escapeHtml(shortName)}</strong></span>`,
    `<span class="hw-sep"></span>`,
    `<span class="hw-metric"><span class="lbl">Busy</span><strong>${gpu.util_compute_pct != null ? `${gpu.util_compute_pct.toFixed(0)}%` : "—"}</strong></span>`,
    `<span class="hw-metric"><span class="lbl">VRAM</span><strong>${vramUsed}/${vramTot}</strong></span>`,
  ];
  if (gttUsed) {
    parts.push(`<span class="hw-metric"><span class="lbl">GTT</span><strong>${gttUsed}</strong></span>`);
  }
  if (gpu.power_w != null) {
    parts.push(`<span class="hw-metric hw-optional"><span class="lbl">${escapeHtml(gpu.extra?.power_label || "PPT")}</span><strong>${gpu.power_w.toFixed(0)}W</strong></span>`);
  }
  if (gpu.temp_c != null) {
    parts.push(`<span class="hw-metric hw-optional"><span class="lbl">${escapeHtml(gpu.extra?.temp_label || "Temp")}</span><strong>${gpu.temp_c.toFixed(0)}°C</strong></span>`);
  }
  hwStripEl.innerHTML = parts.join("");
}

function renderAlerts(alerts) {
  state.latestAlerts = alerts || [];
  const key = state.latestAlerts.map((a) => `${a.code}:${a.source}`).join("|");
  if (!state.latestAlerts.length || key === state.dismissedAlertsKey) {
    alertBarEl.style.display = "none";
    return;
  }

  const curId = state.selectedInstanceId;
  const isKernelWs = state.workspace === "kernel_lab";
  const localAndHost = [];
  const otherInst = [];
  for (const a of state.latestAlerts) {
    const srcInst = (a.source || "").split(":")[0];
    if (a.source === "host:0" || a.source.startsWith("rocm:") || a.source.startsWith("cuda:")) {
      localAndHost.push({ ...a, scopeLabel: t("host_alert_tag") });
    } else if (isKernelWs) {
      // Kernel Studio is strictly decoupled from vLLM / vLLM-Omni serving alerts
      continue;
    } else if (!curId || srcInst === curId) {
      localAndHost.push({ ...a, scopeLabel: instanceLabelById(srcInst) });
    } else {
      otherInst.push({ ...a, scopeLabel: instanceLabelById(srcInst) });
    }
  }
  if (!localAndHost.length && !otherInst.length) {
    alertBarEl.style.display = "none";
    return;
  }

  alertBarEl.style.display = "flex";
  const shown = state.showOtherAlerts ? [...localAndHost, ...otherInst] : localAndHost;
  const itemsHtml = shown
    .map(
      (a) =>
        `<span><strong class="mono">[${escapeHtml(a.scopeLabel)} · ${escapeHtml(a.code)}]</strong> ${escapeHtml(localizeAlert(a))}</span>`
    )
    .join("");
  const otherPill = otherInst.length
    ? `<button id="btn-toggle-other-alerts" class="btn btn-secondary btn-xs">${escapeHtml(t("other_alerts_prefix"))} ${otherInst.length} ${escapeHtml(t("other_alerts_suffix"))} ${state.showOtherAlerts ? "▴" : "▾"}</button>`
    : "";

  alertBarEl.innerHTML = `
    <div class="alert-strip-items">${itemsHtml || ""}${otherPill}</div>
    <button class="alert-dismiss" id="btn-dismiss-alert" title="关闭">&times;</button>
  `;
  alertBarEl.querySelector("#btn-toggle-other-alerts")?.addEventListener("click", () => {
    state.showOtherAlerts = !state.showOtherAlerts;
    renderAlerts(state.latestAlerts);
  });
  alertBarEl.querySelector("#btn-dismiss-alert")?.addEventListener("click", () => {
    state.dismissedAlertsKey = key;
    alertBarEl.style.display = "none";
  });
}

async function navigate(viewName, viewOpts = {}) {
  if (state.activeViewHandle?.destroy) {
    state.activeViewHandle.destroy();
  }
  if (viewName === "kernel_lab") {
    state.workspace = "kernel_lab";
    if (viewOpts.klPage) state.klPage = viewOpts.klPage;
    const targetHash = state.klPage === "diff" ? "#kernel-lab/diff" : "#kernel-lab";
    if (window.location.hash !== targetHash) {
      history.replaceState(null, "", targetHash);
    }
  } else if (viewName === "kernel_guide") {
    state.workspace = "kernel_lab";
    if (window.location.hash !== "#kernel-lab/guide") {
      history.replaceState(null, "", "#kernel-lab/guide");
    }
  } else if (viewName !== "hardware") {
    state.workspace = "serving";
    if (window.location.hash.startsWith("#kernel-lab")) {
      history.replaceState(null, "", "#serving");
    }
  }
  state.view = viewName;
  renderInstancePicker();
  renderAlerts(state.latestAlerts);

  const curInst = selectedInstance();
  const isOmni = curInst?.engine_type === "vllm_omni";
  const ctx = {
    get range() {
      return state.range;
    },
    getRange: () => state.range,
    drafts: state.drafts,
    instance: curInst,
    klPage: state.klPage,
    navigate,
    reloadInstances,
    ...viewOpts,
  };

  if (viewName === "hardware") {
    state.activeViewHandle = await mountHardwareView(viewContainer, ctx);
  } else if (viewName === "kernel_lab") {
    state.activeViewHandle = await mountKernelLab(viewContainer, ctx);
  } else if (viewName === "kernel_guide") {
    state.activeViewHandle = await mountKernelGuideView(viewContainer, ctx);
  } else if (viewName === "trace_lab") {
    state.activeViewHandle = await mountTraceLab(viewContainer, ctx);
  } else if (viewName === "vllm_overview") {
    state.activeViewHandle = isOmni
      ? await mountOmniOverview(viewContainer, ctx)
      : await mountVllmOverview(viewContainer, ctx);
  } else if (viewName === "vllm_profiler") {
    state.activeViewHandle = isOmni
      ? await mountOmniProfiler(viewContainer, ctx)
      : await mountVllmProfiler(viewContainer, ctx);
  } else if (viewName === "guide") {
    state.activeViewHandle = await mountGuideView(viewContainer, ctx);
  }
}

async function reloadInstances() {
  state.instances = await apiJson("/api/instances");
  if (!state.selectedInstanceId || !state.instances.some((i) => i.id === state.selectedInstanceId)) {
    state.selectedInstanceId = state.instances[0]?.id || null;
  }
  if (!state.selectedInstanceId && state.view.startsWith("vllm_")) {
    await navigate("hardware");
    return;
  }
  await navigate(state.view);
}

// Event bindings
document.querySelectorAll(".ws-switch-btn[data-workspace]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const ws = btn.dataset.workspace;
    state.workspace = ws;
    if (ws === "kernel_lab") {
      navigate("kernel_lab", { klPage: state.klPage || "inspect" });
    } else {
      navigate(state.selectedInstanceId ? "vllm_overview" : "hardware");
    }
  });
});

document.querySelectorAll(".seg-item[data-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const klPage = btn.dataset.klPage;
    navigate(btn.dataset.view, klPage ? { klPage } : {});
  });
});

document.querySelector("#brand-home").addEventListener("click", (e) => {
  e.preventDefault();
  if (state.workspace === "kernel_lab") {
    navigate("kernel_lab", { klPage: "inspect" });
  } else {
    navigate(state.selectedInstanceId ? "vllm_overview" : "hardware");
  }
});

instanceSelectEl.addEventListener("change", () => {
  state.selectedInstanceId = instanceSelectEl.value || null;
  const nextView = state.view.startsWith("vllm_") ? state.view : "vllm_overview";
  navigate(nextView);
});

rangeSelect.addEventListener("change", () => {
  state.range = rangeSelect.value;
  if (state.activeViewHandle?.onRangeChange) {
    state.activeViewHandle.onRangeChange(state.range);
  }
});

btnSettings.addEventListener("click", (e) => {
  e.stopPropagation();
  const open = settingsMenu.style.display === "none";
  settingsMenu.style.display = open ? "flex" : "none";
  btnSettings.setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", (e) => {
  if (!settingsMenu.contains(e.target) && e.target !== btnSettings) {
    settingsMenu.style.display = "none";
    btnSettings.setAttribute("aria-expanded", "false");
  }
});

btnTheme.addEventListener("click", () => {
  cycleTheme();
  applyStaticTranslations();
  if (state.activeViewHandle?.onThemeChange) {
    state.activeViewHandle.onThemeChange();
  } else {
    navigate(state.view);
  }
});

btnLang.addEventListener("click", () => {
  toggleLang();
  applyStaticTranslations();
  settingsMenu.style.display = "none";
  navigate(state.view);
});

let lastModalTrigger = null;
function toggleModal(open, trigger = null) {
  if (open && trigger) lastModalTrigger = trigger;
  modalEl.style.display = open ? "flex" : "none";
  if (!open && lastModalTrigger) {
    lastModalTrigger.focus();
    lastModalTrigger = null;
  }
}
document.querySelector("#btn-add-instance").addEventListener("click", (e) => toggleModal(true, e.currentTarget));
document.querySelector("#btn-close-modal").addEventListener("click", () => toggleModal(false));
document.querySelector("#btn-cancel-modal").addEventListener("click", () => toggleModal(false));

document.querySelector("#form-add-instance").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const created = await apiJson("/api/instances", {
      method: "POST",
      body: JSON.stringify({
        base_url: String(fd.get("base_url") || "").trim(),
        name: String(fd.get("name") || "").trim() || null,
        profiler_dir: String(fd.get("profiler_dir") || "").trim(),
        engine_type: String(fd.get("engine_type") || "auto"),
      }),
    });
    e.target.reset();
    toggleModal(false);
    state.selectedInstanceId = created.id;
    state.instances = await apiJson("/api/instances");
    await navigate("vllm_overview");
  } catch (err) {
    alert(`${t("modal_register_fail")}: ${err.message}`);
  }
});

async function boot() {
  applyTheme(getTheme());
  applyStaticTranslations();
  try {
    const hw = await apiJson("/api/hardware/devices");
    renderHardwareStrip(hw);
  } catch {
    /* ignore */
  }
  state.instances = await apiJson("/api/instances");
  if (state.instances.length) {
    state.selectedInstanceId = state.instances[0].id;
  }

  let defaultWs = "auto";
  try {
    const klEnv = await apiJson("/api/kernel-lab/env");
    defaultWs = klEnv.default_workspace || "auto";
  } catch {
    /* ignore */
  }

  const hash = window.location.hash || "";
  if (hash === "#kernel-lab/guide") {
    state.workspace = "kernel_lab";
    await navigate("kernel_guide");
  } else if (hash.startsWith("#kernel-lab") || defaultWs === "kernel_lab") {
    state.workspace = "kernel_lab";
    state.klPage = hash.includes("/diff") ? "diff" : "inspect";
    await navigate("kernel_lab", { klPage: state.klPage });
  } else if (state.instances.length) {
    state.workspace = "serving";
    await navigate("vllm_overview");
  } else {
    state.workspace = "serving";
    await navigate("hardware");
  }

  connectLiveStream(
    (frame) => {
      renderHardwareStrip(frame.hardware);
      renderAlerts(frame.alerts);
      if (state.activeViewHandle?.onTick) {
        state.activeViewHandle.onTick(frame);
      }
    },
    (status) => {
      state.wsStatus = status;
      renderWsStatus();
    }
  );
}

boot();
