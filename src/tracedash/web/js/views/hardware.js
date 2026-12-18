import { apiJson } from "../api.js";
import { escapeHtml, fmtGiB, initChart, setTimeSeriesOption } from "../charts.js";

export async function mountHardwareView(root, ctx) {
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Hardware Cluster</h1>
        <div class="page-sub">Real-time AMD ROCm GPU (VRAM + GTT), AMD XDNA NPU, NVIDIA CUDA, and Host Unified Memory</div>
      </div>
    </div>
    <div id="hw-device-cards" class="kpi-grid"></div>
    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3 class="card-title">Compute Utilization (%)</h3></div>
        <div id="hw-chart-util" class="chart-box"></div>
      </div>
      <div class="card">
        <div class="card-header"><h3 class="card-title">Memory / Unified GTT Usage (GiB)</h3></div>
        <div id="hw-chart-mem" class="chart-box"></div>
      </div>
      <div class="card">
        <div class="card-header"><h3 class="card-title">Power Draw (W)</h3></div>
        <div id="hw-chart-power" class="chart-box"></div>
      </div>
      <div class="card">
        <div class="card-header"><h3 class="card-title">Temperature (C) &amp; Clocks</h3></div>
        <div id="hw-chart-temp" class="chart-box"></div>
      </div>
    </div>
  `;

  const utilChart = initChart(root.querySelector("#hw-chart-util"), "hw-cluster");
  const memChart = initChart(root.querySelector("#hw-chart-mem"), "hw-cluster");
  const pwrChart = initChart(root.querySelector("#hw-chart-power"), "hw-cluster");
  const tempChart = initChart(root.querySelector("#hw-chart-temp"), "hw-cluster");

  function renderCards(devices) {
    const cardsEl = root.querySelector("#hw-device-cards");
    if (!devices.length) {
      cardsEl.innerHTML = `<div class="empty-state">No accelerators detected.</div>`;
      return;
    }
    cardsEl.innerHTML = devices
      .map((d) => {
        const utilStr = d.util_compute_pct != null ? `${d.util_compute_pct.toFixed(1)}%` : d.extra?.power_state || "n/a";
        let memLine = "";
        if (d.gtt_total_bytes) {
          const uniUsed = (d.mem_used_bytes || 0) + (d.gtt_used_bytes || 0);
          const uniTot = (d.mem_total_bytes || 0) + (d.gtt_total_bytes || 0);
          memLine = `Unified ${fmtGiB(uniUsed)} / ${fmtGiB(uniTot)} (GTT ${fmtGiB(d.gtt_used_bytes)})`;
        } else if (d.mem_total_bytes) {
          memLine = `${fmtGiB(d.mem_used_bytes)} / ${fmtGiB(d.mem_total_bytes)}`;
        } else if (d.extra?.fw_version) {
          memLine = `FW ${d.extra.fw_version}`;
        }
        const tailParts = [];
        if (d.power_w != null) tailParts.push(`${d.power_w.toFixed(1)}W`);
        if (d.temp_c != null) tailParts.push(`${d.temp_c.toFixed(1)}C`);
        if (d.clock_mhz != null) tailParts.push(`SCLK ${d.clock_mhz}MHz`);
        if (d.swap_used_bytes != null) tailParts.push(`Swap ${fmtGiB(d.swap_used_bytes)}`);
        return `
          <div class="kpi-card">
            <div class="kpi-label">${escapeHtml(d.device_id)} · ${escapeHtml(d.name)}</div>
            <div class="kpi-value">${escapeHtml(utilStr)}</div>
            <div class="kpi-sub">${escapeHtml(memLine)}</div>
            <div class="kpi-sub">${escapeHtml(tailParts.join(" · "))}</div>
          </div>
        `;
      })
      .join("");
  }

  async function refresh() {
    const [devices, history] = await Promise.all([
      apiJson("/api/hardware/devices"),
      apiJson(`/api/hardware/history?range=${encodeURIComponent(ctx.range)}`),
    ]);
    renderCards(devices);

    const byDev = {};
    for (const row of history) {
      (byDev[row.device_id] ||= []).push(row);
    }

    const utilSeries = [];
    const memSeries = [];
    const pwrSeries = [];
    const tempSeries = [];

    for (const [devId, rows] of Object.entries(byDev)) {
      if (rows.some((r) => r.util_compute_pct != null)) {
        utilSeries.push({
          name: devId,
          area: true,
          data: rows.map((r) => [r.timestamp_ms, r.util_compute_pct]),
        });
      }
      if (rows.some((r) => r.gtt_total_bytes)) {
        memSeries.push({
          name: `${devId} VRAM+GTT`,
          area: true,
          data: rows.map((r) => [
            r.timestamp_ms,
            +(((r.mem_used_bytes || 0) + (r.gtt_used_bytes || 0)) / 1024 ** 3).toFixed(2),
          ]),
        });
      } else if (rows.some((r) => r.mem_total_bytes)) {
        memSeries.push({
          name: `${devId} Mem`,
          data: rows.map((r) => [r.timestamp_ms, +((r.mem_used_bytes || 0) / 1024 ** 3).toFixed(2)]),
        });
      }
      if (rows.some((r) => r.power_w != null)) {
        pwrSeries.push({
          name: devId,
          color: "#fbbf24",
          data: rows.map((r) => [r.timestamp_ms, r.power_w]),
        });
      }
      if (rows.some((r) => r.temp_c != null)) {
        tempSeries.push({
          name: devId,
          color: "#f87171",
          data: rows.map((r) => [r.timestamp_ms, r.temp_c]),
        });
      }
    }

    setTimeSeriesOption(utilChart, utilSeries, "%");
    setTimeSeriesOption(memChart, memSeries, "GiB");
    setTimeSeriesOption(pwrChart, pwrSeries, "W");
    setTimeSeriesOption(tempChart, tempSeries, "C");
  }

  await refresh();
  const timer = setInterval(() => refresh().catch(() => {}), 3000);
  return {
    onTick(frame) {
      if (frame.hardware) renderCards(frame.hardware);
    },
    onRangeChange() {
      refresh().catch(() => {});
    },
    destroy() {
      clearInterval(timer);
    },
  };
}
