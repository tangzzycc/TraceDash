import { apiJson, connectLiveStream } from "./api.js";
import { escapeHtml, fmtGiB } from "./charts.js";
import { applyTheme, cycleTheme, getLang, getTheme, localizeAlert, t, toggleLang } from "./i18n.js";
import { mountGuideView } from "./views/guide.js";
import { mountHardwareView } from "./views/hardware.js";
import { mountOmniOverview } from "./views/omni_overview.js";
import { mountOmniProfiler } from "./views/omni_profiler.js";
import { mountTraceLab } from "./views/trace_lab.js";
import { mountVllmOverview } from "./views/vllm_overview.js";
import { mountVllmProfiler } from "./views/vllm_profiler.js";

const state = {
  view: "hardware",
  range: "15m",
  instances: [],
  selectedInstanceId: null,
  activeViewHandle: null,
  latestHardware: [],
  latestAlerts: [],
  dismissedAlertsKey: "",
  wsStatus: "connecting",
};

const viewContainer = document.querySelector("#view-container");
const instanceSelectEl = document.querySelector("#instance-select");
const instDotEl = document.querySelector("#inst-dot");
const hwStripEl = document.querySelector("#hw-strip");
const alertBarEl = document.querySelector("#alert-bar");
const wsDotEl = document.querySelector("#ws-dot");
const wsLabelEl = document.querySelector("#ws-label");
const rangeSelect = document.querySelector("#range-select");
const btnTheme = document.querySelector("#btn-theme");
const themeLabelEl = document.querySelector("#theme-label");
const btnLang = document.querySelector("#btn-lang");
const modalEl = document.querySelector("#modal-add");

function selectedInstance() {
  return state.instances.find((i) => i.id === state.selectedInstanceId) || null;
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
  btnLang.textContent = getLang() === "zh" ? "EN" : "中文";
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

  document.querySelectorAll(".seg-item[data-view]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === state.view);
  });
}

function renderHardwareStrip(devices) {
  state.latestHardware = devices || [];
  const gpus = state.latestHardware.filter((d) => d.kind === "gpu");
  if (!gpus.length) {
    hwStripEl.innerHTML = `<span class="muted">${escapeHtml(t("hw_no_gpu"))}</span>`;
    return;
  }
  const gpu = gpus[0];
  const memUsed = gpu.gtt_total_bytes
    ? (gpu.mem_used_bytes || 0) + (gpu.gtt_used_bytes || 0)
    : gpu.mem_used_bytes || 0;
  const memTot = gpu.gtt_total_bytes
    ? (gpu.mem_total_bytes || 0) + (gpu.gtt_total_bytes || 0)
    : gpu.mem_total_bytes || 0;

  const parts = [
    `<span class="hw-metric"><span class="dot dot-cyan"></span><strong>${escapeHtml(gpu.name.replace(/\s*\(card\d+\)/i, ""))}</strong></span>`,
    `<span class="hw-sep"></span>`,
    `<span class="hw-metric"><span class="lbl">${escapeHtml(t("hw_util"))}</span><strong>${gpu.util_compute_pct != null ? `${gpu.util_compute_pct.toFixed(0)}%` : "—"}</strong></span>`,
    `<span class="hw-metric"><span class="lbl">${escapeHtml(t("hw_mem"))}</span><strong>${fmtGiB(memUsed)} / ${fmtGiB(memTot)}</strong></span>`,
  ];
  if (gpu.power_w != null) {
    parts.push(`<span class="hw-metric hw-optional"><span class="lbl">${escapeHtml(t("hw_power"))}</span><strong>${gpu.power_w.toFixed(0)} W</strong></span>`);
  }
  if (gpu.temp_c != null) {
    parts.push(`<span class="hw-metric hw-optional"><span class="lbl">${escapeHtml(t("hw_temp"))}</span><strong>${gpu.temp_c.toFixed(0)} °C</strong></span>`);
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
  alertBarEl.style.display = "flex";
  alertBarEl.innerHTML = `
    <div class="alert-strip-items">
      ${state.latestAlerts
        .map((a) => `<span><strong class="mono">[${escapeHtml(a.code)}]</strong> ${escapeHtml(localizeAlert(a))}</span>`)
        .join("")}
    </div>
    <button class="alert-dismiss" id="btn-dismiss-alert" title="关闭">&times;</button>
  `;
  alertBarEl.querySelector("#btn-dismiss-alert")?.addEventListener("click", () => {
    state.dismissedAlertsKey = key;
    alertBarEl.style.display = "none";
  });
}

async function navigate(viewName, viewOpts = {}) {
  if (state.activeViewHandle?.destroy) {
    state.activeViewHandle.destroy();
  }
  state.view = viewName;
  renderInstancePicker();

  const curInst = selectedInstance();
  const isOmni = curInst?.engine_type === "vllm_omni";
  const ctx = {
    range: state.range,
    instance: curInst,
    navigate,
    reloadInstances,
    ...viewOpts,
  };

  if (viewName === "hardware") {
    state.activeViewHandle = await mountHardwareView(viewContainer, ctx);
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
document.querySelectorAll(".seg-item[data-view]").forEach((btn) => {
  btn.addEventListener("click", () => navigate(btn.dataset.view));
});

document.querySelector("#brand-home").addEventListener("click", (e) => {
  e.preventDefault();
  navigate(state.selectedInstanceId ? "vllm_overview" : "hardware");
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
  navigate(state.view);
});

function toggleModal(open) {
  modalEl.style.display = open ? "flex" : "none";
}
document.querySelector("#btn-add-instance").addEventListener("click", () => toggleModal(true));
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
    await navigate("vllm_overview");
  } else {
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
