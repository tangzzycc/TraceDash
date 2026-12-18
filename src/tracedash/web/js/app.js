import { apiJson, connectLiveStream } from "./api.js";
import { escapeHtml, fmtGiB } from "./charts.js";
import { mountHardwareView } from "./views/hardware.js";
import { mountTraceLab } from "./views/trace_lab.js";
import { mountVllmOverview } from "./views/vllm_overview.js";
import { mountVllmProfiler } from "./views/vllm_profiler.js";

const state = {
  view: "hardware",
  range: "15m",
  instances: [],
  selectedInstanceId: null,
  activeViewHandle: null,
};

const viewContainer = document.querySelector("#view-container");
const instanceListEl = document.querySelector("#instance-list");
const subtabsEl = document.querySelector("#vllm-subtabs");
const hwStripEl = document.querySelector("#hw-strip");
const alertBarEl = document.querySelector("#alert-bar");
const wsDotEl = document.querySelector("#ws-dot");
const wsLabelEl = document.querySelector("#ws-label");
const rangeSelect = document.querySelector("#range-select");
const modalEl = document.querySelector("#modal-add");

function selectedInstance() {
  return state.instances.find((i) => i.id === state.selectedInstanceId) || null;
}

function renderSidebar() {
  if (!state.instances.length) {
    instanceListEl.innerHTML = `<div class="muted" style="font-size:12px; padding:4px 6px;">No vLLM servers added. Click + above.</div>`;
    subtabsEl.style.display = "none";
  } else {
    instanceListEl.innerHTML = state.instances
      .map((inst) => {
        const healthy = inst.latest_metrics?.healthy ?? true;
        const selected = inst.id === state.selectedInstanceId ? "selected" : "";
        return `
          <div class="instance-item ${selected}" data-inst="${escapeHtml(inst.id)}">
            <div class="instance-meta">
              <span class="instance-name">${escapeHtml(inst.name)}</span>
              <span class="instance-url">${escapeHtml(inst.base_url.replace(/^https?:\/\//, ""))}</span>
            </div>
            <span class="dot ${healthy ? "dot-green" : "dot-red"}"></span>
          </div>`;
      })
      .join("");
    instanceListEl.querySelectorAll("[data-inst]").forEach((el) => {
      el.addEventListener("click", () => {
        state.selectedInstanceId = el.dataset.inst;
        const nextView = state.view.startsWith("vllm_") ? state.view : "vllm_overview";
        navigate(nextView);
      });
    });
    subtabsEl.style.display = state.selectedInstanceId ? "flex" : "none";
  }

  document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === state.view);
  });
}

function renderHardwareStrip(devices) {
  if (!devices?.length) return;
  hwStripEl.innerHTML = devices
    .map((d) => {
      if (d.kind === "gpu") {
        const memTxt = d.gtt_total_bytes
          ? `Unified ${fmtGiB((d.mem_used_bytes || 0) + (d.gtt_used_bytes || 0))}/${fmtGiB((d.mem_total_bytes || 0) + (d.gtt_total_bytes || 0))}`
          : `${fmtGiB(d.mem_used_bytes)}/${fmtGiB(d.mem_total_bytes)}`;
        const pwr = d.power_w != null ? ` ${d.power_w.toFixed(0)}W` : "";
        const temp = d.temp_c != null ? ` ${d.temp_c.toFixed(0)}C` : "";
        return `<span class="hw-chip"><strong>${escapeHtml(d.device_id)}</strong> ${d.util_compute_pct ?? 0}% · ${memTxt}${pwr}${temp}</span>`;
      }
      if (d.kind === "npu") {
        return `<span class="hw-chip"><strong>${escapeHtml(d.device_id)}</strong> XDNA (${escapeHtml(d.extra?.power_state || "ready")})</span>`;
      }
      const swap = (d.swap_used_bytes || 0) > 256 * 1024 ** 2 ? ` · Swap ${fmtGiB(d.swap_used_bytes)}` : "";
      return `<span class="hw-chip"><strong>CPU</strong> ${d.util_compute_pct ?? 0}% · RAM ${fmtGiB(d.mem_used_bytes)}/${fmtGiB(d.mem_total_bytes)}${swap}</span>`;
    })
    .join("");
}

function renderAlerts(alerts) {
  if (!alerts?.length) {
    alertBarEl.style.display = "none";
    return;
  }
  alertBarEl.style.display = "flex";
  alertBarEl.innerHTML = alerts
    .map((a) => `<span><strong>[${escapeHtml(a.code)}]</strong> ${escapeHtml(a.message)}</span>`)
    .join("");
}

async function navigate(viewName) {
  if (state.activeViewHandle?.destroy) {
    state.activeViewHandle.destroy();
  }
  state.view = viewName;
  renderSidebar();

  const ctx = {
    range: state.range,
    instance: selectedInstance(),
    navigate,
    reloadInstances,
  };

  if (viewName === "hardware") {
    state.activeViewHandle = await mountHardwareView(viewContainer, ctx);
  } else if (viewName === "trace_lab") {
    state.activeViewHandle = await mountTraceLab(viewContainer, ctx);
  } else if (viewName === "vllm_overview") {
    state.activeViewHandle = await mountVllmOverview(viewContainer, ctx);
  } else if (viewName === "vllm_profiler") {
    state.activeViewHandle = await mountVllmProfiler(viewContainer, ctx);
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
  if (state.selectedInstanceId && state.view === "hardware" && !state.activeViewHandle) {
    await navigate("vllm_overview");
    return;
  }
  await navigate(state.view);
}

// Navigation bindings
document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
  btn.addEventListener("click", () => navigate(btn.dataset.view));
});

rangeSelect.addEventListener("change", () => {
  state.range = rangeSelect.value;
  if (state.activeViewHandle?.onRangeChange) {
    state.activeViewHandle.onRangeChange(state.range);
  }
});

// Modal bindings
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
        engine_type: "auto",
      }),
    });
    e.target.reset();
    toggleModal(false);
    state.selectedInstanceId = created.id;
    state.instances = await apiJson("/api/instances");
    await navigate("vllm_overview");
  } catch (err) {
    alert(`Failed to register instance: ${err.message}`);
  }
});

// Boot
async function boot() {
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
      wsDotEl.className = `dot ${status === "open" ? "dot-green" : status === "connecting" ? "dot-amber" : "dot-red"}`;
      wsLabelEl.textContent = status === "open" ? "Live Stream" : status === "connecting" ? "Connecting..." : "Reconnecting...";
    }
  );
}

boot();
