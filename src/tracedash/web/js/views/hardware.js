import { apiJson } from "../api.js";
import {
  disposeChartsIn,
  escapeHtml,
  fmtGiB,
  initChart,
  rangeToMs,
  setDualAxisOption,
} from "../charts.js";
import { t } from "../i18n.js";

export async function mountHardwareView(root, ctx) {
  let activeRange = ctx.getRange ? ctx.getRange() : ctx.range;
  let fetchCtrl = null;
  let reqSeq = 0;

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("hw_title"))}</h1>
        <div class="page-sub">${escapeHtml(t("hw_sub"))}</div>
      </div>
    </div>
    <div id="gpu-kpis" class="kpi-grid-4"></div>
    <div class="charts-grid-overview">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("hw_chart_compute_clk"))}</h3>
          <span class="card-hint">${escapeHtml(t("hw_chart_compute_clk_hint"))}</span>
        </div>
        <div id="hw-chart-compute-clk" class="chart-box-tall"></div>
      </div>
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("hw_chart_mem_pool"))}</h3>
          <span class="card-hint">${escapeHtml(t("hw_chart_mem_pool_hint"))}</span>
        </div>
        <div id="hw-chart-mem-pool" class="chart-box-tall"></div>
      </div>
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("hw_chart_pwr_thermal"))}</h3>
          <span class="card-hint">${escapeHtml(t("hw_chart_pwr_thermal_hint"))}</span>
        </div>
        <div id="hw-chart-pwr-thermal" class="chart-box-tall"></div>
      </div>
    </div>
    <div id="host-strip-card" class="card"></div>
  `;

  const computeClkChart = initChart(root.querySelector("#hw-chart-compute-clk"), "gpu-hw");
  const memPoolChart = initChart(root.querySelector("#hw-chart-mem-pool"), "gpu-hw");
  const pwrThermalChart = initChart(root.querySelector("#hw-chart-pwr-thermal"), "gpu-hw");

  function renderCards(devices) {
    const gpus = (devices || []).filter((d) => d.kind === "gpu");
    const host = (devices || []).find((d) => d.kind === "host");
    const kpiEl = root.querySelector("#gpu-kpis");

    if (!gpus.length) {
      kpiEl.innerHTML = `<div class="empty-state">${escapeHtml(t("hw_no_gpu"))}</div>`;
    } else {
      const g = gpus[0];
      const ex = g.extra || {};
      const util = g.util_compute_pct ?? 0;
      const vramUsed = g.mem_used_bytes || 0;
      const vramTot = g.mem_total_bytes || 1;
      const vramPct = Math.min(100, (100 * vramUsed) / Math.max(1, vramTot));
      const gttUsed = g.gtt_used_bytes;
      const gttTot = g.gtt_total_bytes;
      const memBusyText = g.util_memory_pct != null ? `Mem Busy ${g.util_memory_pct.toFixed(0)}%` : t("hw_mem_busy_na");

      kpiEl.innerHTML = `
        <div class="kpi-card">
          <div class="kpi-label">GPU Busy (Driver · ${escapeHtml(ex.drm_card || g.device_id)})</div>
          <div class="kpi-value" style="color:var(--green);">${util.toFixed(0)}%</div>
          <div class="kpi-sub">${escapeHtml(g.name)}${ex.compute_units ? ` · ${ex.compute_units} CU` : ""}</div>
          <div class="meter-track"><div class="meter-fill" style="width:${util}%; background:var(--green);"></div></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">VRAM / GTT</div>
          <div class="kpi-value" style="color:var(--accent);">${fmtGiB(vramUsed)}${gttUsed != null ? ` · GTT ${fmtGiB(gttUsed)}` : ""}</div>
          <div class="kpi-sub">VRAM ${fmtGiB(vramTot)}${gttTot ? ` · GTT cap ${fmtGiB(gttTot)}` : ""} · ${escapeHtml(memBusyText)}</div>
          <div class="meter-track"><div class="meter-fill" style="width:${vramPct}%; background:var(--accent);"></div></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("hw_kpi_pwr_temp"))} (${escapeHtml(ex.power_label || "PPT")} / ${escapeHtml(ex.temp_label || "edge")})</div>
          <div class="kpi-value">${g.power_w != null ? `${g.power_w.toFixed(1)} W` : "—"}</div>
          <div class="kpi-sub">${escapeHtml(ex.temp_label || "edge")}: ${g.temp_c != null ? `${g.temp_c.toFixed(1)} °C` : "—"} · ${escapeHtml(ex.power_source || "hwmon")}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("hw_kpi_clocks"))} (${escapeHtml(ex.freq_label || "sclk")})</div>
          <div class="kpi-value">${g.clock_mhz != null ? `${g.clock_mhz} MHz` : "—"}</div>
          <div class="kpi-sub">MCLK: ${g.mem_clock_mhz != null ? `${g.mem_clock_mhz} MHz` : "—"}${ex.fclk_mhz ? ` · FCLK: ${ex.fclk_mhz} MHz` : ""}${ex.sclk_dpm_mhz ? ` · DPM ${ex.sclk_dpm_mhz} MHz` : ""}</div>
        </div>
      `;
    }

    if (host) {
      const hx = host.extra || {};
      const ramAvail = hx.ram_available_bytes;
      const psiSome = hx.psi_some_avg10;
      const swapOut = hx.swap_out_delta_bytes || 0;
      const lowAvail = ramAvail != null && host.mem_total_bytes > 0 && ramAvail / host.mem_total_bytes < 0.12;
      const pressure = lowAvail || swapOut > 0 || (psiSome != null && psiSome >= 5.0);
      root.querySelector("#host-strip-card").innerHTML = `
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("hw_host_title"))}</h3>
          <span class="badge ${pressure ? "badge-amber" : "badge-green"}">${escapeHtml(pressure ? t("hw_swap_active") : t("hw_healthy"))}</span>
        </div>
        <div class="tl-insp-grid">
          <div><span class="muted">CPU</span><strong class="mono">${host.util_compute_pct ?? 0}% (${escapeHtml(host.name)})</strong></div>
          <div><span class="muted">${escapeHtml(t("hw_mem_avail"))}</span><strong class="mono">${ramAvail != null ? fmtGiB(ramAvail) : "—"} / ${fmtGiB(host.mem_total_bytes)}</strong></div>
          <div><span class="muted">${escapeHtml(t("hw_swap_used"))}</span><strong class="mono">${fmtGiB(host.swap_used_bytes)} (out +${(swapOut / 1024).toFixed(0)} KB)</strong></div>
          <div><span class="muted">${escapeHtml(t("hw_psi_label"))}</span><strong class="mono">${psiSome != null ? `${psiSome.toFixed(2)}%` : "—"}</strong></div>
        </div>
      `;
    }
  }

  async function refresh() {
    if (fetchCtrl) fetchCtrl.abort();
    fetchCtrl = new AbortController();
    const mySeq = ++reqSeq;
    const reqRange = activeRange;

    let devices;
    let history;
    try {
      [devices, history] = await Promise.all([
        apiJson("/api/hardware/devices", { signal: fetchCtrl.signal }),
        apiJson(`/api/hardware/history?range=${encodeURIComponent(reqRange)}`, {
          signal: fetchCtrl.signal,
        }),
      ]);
    } catch (err) {
      if (err.name === "AbortError") return;
      throw err;
    }
    if (mySeq !== reqSeq || reqRange !== activeRange) return;

    renderCards(devices);

    const xMax = Date.now();
    const xMin = xMax - rangeToMs(reqRange);
    const bounds = { xMin, xMax };

    const gpus = history.filter((r) => r.kind === "gpu");
    const hosts = history.filter((r) => r.kind === "host");
    const pwrLbl = gpus[0]?.extra?.power_label || "PPT";
    const tempLbl = gpus[0]?.extra?.temp_label || "edge";

    // Group 1: Compute Activity & Clocks (GPU Busy %, SCLK MHz, DPM step line)
    const clkRight = [
      {
        name: "SCLK (MHz)",
        color: "#38bdf8",
        data: gpus.map((r) => [r.timestamp_ms, r.clock_mhz]),
      },
    ];
    if (gpus.some((r) => r.extra?.sclk_dpm_mhz != null)) {
      clkRight.push({
        name: "DPM (MHz)",
        color: "#fbbf24",
        step: "end",
        dashed: true,
        data: gpus.map((r) => [r.timestamp_ms, r.extra?.sclk_dpm_mhz ?? null]),
      });
    }
    setDualAxisOption(
      computeClkChart,
      [{ name: "GPU Busy % (Driver)", color: "#34d399", area: true, data: gpus.map((r) => [r.timestamp_ms, r.util_compute_pct]) }],
      clkRight,
      "%",
      " MHz",
      { leftMax: 100, ...bounds }
    );

    // Group 2: Memory Pool (VRAM, GTT, Host MemAvailable)
    const memSeries = [
      {
        name: "VRAM (GiB)",
        color: "#38bdf8",
        area: true,
        data: gpus.map((r) => [r.timestamp_ms, +((r.mem_used_bytes || 0) / 1024 ** 3).toFixed(2)]),
      },
    ];
    if (gpus.some((r) => r.gtt_total_bytes)) {
      memSeries.push({
        name: "GTT (GiB)",
        color: "#a78bfa",
        data: gpus.map((r) => [r.timestamp_ms, +((r.gtt_used_bytes || 0) / 1024 ** 3).toFixed(2)]),
      });
    }
    if (hosts.some((r) => r.extra?.ram_available_bytes != null)) {
      memSeries.push({
        name: "Host MemAvailable (GiB)",
        color: "#34d399",
        dashed: true,
        data: hosts.map((r) => [
          r.timestamp_ms,
          r.extra?.ram_available_bytes != null ? +(r.extra.ram_available_bytes / 1024 ** 3).toFixed(2) : null,
        ]),
      });
    }
    setDualAxisOption(memPoolChart, memSeries, [], " GiB", "", bounds);

    // Group 3: Power & Thermals (PPT W, edge °C)
    setDualAxisOption(
      pwrThermalChart,
      [{ name: `${pwrLbl} (W)`, color: "#fbbf24", area: true, data: gpus.map((r) => [r.timestamp_ms, r.power_w]) }],
      [{ name: `${tempLbl} (°C)`, color: "#fb7185", dashed: true, data: gpus.map((r) => [r.timestamp_ms, r.temp_c]) }],
      " W",
      "°C",
      bounds
    );
  }

  await refresh();
  const timer = setInterval(() => refresh().catch(() => {}), 3000);
  return {
    onTick(frame) {
      if (frame.hardware) renderCards(frame.hardware);
    },
    onRangeChange(nextRange) {
      activeRange = nextRange || (ctx.getRange ? ctx.getRange() : activeRange);
      refresh().catch(() => {});
    },
    onThemeChange() {
      refresh().catch(() => {});
    },
    destroy() {
      clearInterval(timer);
      if (fetchCtrl) fetchCtrl.abort();
      disposeChartsIn(root);
    },
  };
}
