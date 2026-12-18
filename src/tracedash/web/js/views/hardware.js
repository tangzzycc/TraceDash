import { apiJson } from "../api.js";
import { escapeHtml, fmtGiB, initChart, setDualAxisOption } from "../charts.js";

export async function mountHardwareView(root, ctx) {
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">GPU Telemetry</h1>
        <div class="page-sub">Real-time compute, unified VRAM+GTT memory, power, thermals, and host memory pressure</div>
      </div>
    </div>
    <div id="gpu-kpis" class="kpi-grid-4"></div>
    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">GPU Compute Utilization &amp; Power</h3>
          <span class="card-hint">Left: % · Right: W</span>
        </div>
        <div id="hw-chart-util-pwr" class="chart-box"></div>
      </div>
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">GPU Memory (VRAM + GTT) &amp; Temperature</h3>
          <span class="card-hint">Left: GiB · Right: °C</span>
        </div>
        <div id="hw-chart-mem-temp" class="chart-box"></div>
      </div>
    </div>
    <div id="host-strip-card" class="card"></div>
  `;

  const utilPwrChart = initChart(root.querySelector("#hw-chart-util-pwr"), "gpu-hw");
  const memTempChart = initChart(root.querySelector("#hw-chart-mem-temp"), "gpu-hw");

  function renderCards(devices) {
    const gpus = (devices || []).filter((d) => d.kind === "gpu");
    const host = (devices || []).find((d) => d.kind === "host");
    const kpiEl = root.querySelector("#gpu-kpis");

    if (!gpus.length) {
      kpiEl.innerHTML = `<div class="empty-state">No GPU detected on this host.</div>`;
    } else {
      const g = gpus[0];
      const util = g.util_compute_pct ?? 0;
      const memUsed = g.gtt_total_bytes ? (g.mem_used_bytes || 0) + (g.gtt_used_bytes || 0) : g.mem_used_bytes || 0;
      const memTot = g.gtt_total_bytes ? (g.mem_total_bytes || 0) + (g.gtt_total_bytes || 0) : g.mem_total_bytes || 1;
      const memPct = Math.min(100, (100 * memUsed) / Math.max(1, memTot));
      const memColor = memPct > 90 ? "var(--red)" : memPct > 75 ? "var(--amber)" : "var(--accent)";

      kpiEl.innerHTML = `
        <div class="kpi-card">
          <div class="kpi-label">GPU Compute (${escapeHtml(g.device_id)})</div>
          <div class="kpi-value">${util.toFixed(0)}%</div>
          <div class="kpi-sub">${escapeHtml(g.name)}</div>
          <div class="meter-track"><div class="meter-fill" style="width:${util}%; background:var(--green);"></div></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${g.gtt_total_bytes ? "Unified Memory (VRAM+GTT)" : "GPU VRAM"}</div>
          <div class="kpi-value">${fmtGiB(memUsed)}</div>
          <div class="kpi-sub">Total ${fmtGiB(memTot)} (${memPct.toFixed(1)}%)${g.gtt_total_bytes ? ` · GTT ${fmtGiB(g.gtt_used_bytes)}` : ""}</div>
          <div class="meter-track"><div class="meter-fill" style="width:${memPct}%; background:${memColor};"></div></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Power &amp; Thermal</div>
          <div class="kpi-value">${g.power_w != null ? `${g.power_w.toFixed(1)} W` : "—"}</div>
          <div class="kpi-sub">Temp: ${g.temp_c != null ? `${g.temp_c.toFixed(1)} °C` : "—"}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Clocks</div>
          <div class="kpi-value">${g.clock_mhz != null ? `${g.clock_mhz} MHz` : "—"}</div>
          <div class="kpi-sub">MCLK: ${g.mem_clock_mhz != null ? `${g.mem_clock_mhz} MHz` : "—"}${g.extra?.fclk_mhz ? ` · FCLK: ${g.extra.fclk_mhz} MHz` : ""}</div>
        </div>
      `;
    }

    if (host) {
      const swapWarn = (host.swap_used_bytes || 0) > 256 * 1024 ** 2;
      root.querySelector("#host-strip-card").innerHTML = `
        <div class="card-header">
          <h3 class="card-title">Host System Memory &amp; CPU</h3>
          <span class="badge ${swapWarn ? "badge-red" : "badge-green"}">${swapWarn ? "Swap Active" : "Healthy"}</span>
        </div>
        <div class="tl-insp-grid">
          <div><span class="muted">CPU</span><strong class="mono">${host.util_compute_pct ?? 0}% (${escapeHtml(host.name)})</strong></div>
          <div><span class="muted">System RAM</span><strong class="mono">${fmtGiB(host.mem_used_bytes)} / ${fmtGiB(host.mem_total_bytes)}</strong></div>
          <div><span class="muted">Swap Used</span><strong class="mono" style="color:${swapWarn ? "var(--red)" : "var(--text)"};">${fmtGiB(host.swap_used_bytes)}</strong></div>
        </div>
      `;
    }
  }

  async function refresh() {
    const [devices, history] = await Promise.all([
      apiJson("/api/hardware/devices"),
      apiJson(`/api/hardware/history?range=${encodeURIComponent(ctx.range)}`),
    ]);
    renderCards(devices);

    const gpus = history.filter((r) => r.kind === "gpu");
    setDualAxisOption(
      utilPwrChart,
      [{ name: "GPU Compute %", color: "#3fb950", area: true, data: gpus.map((r) => [r.timestamp_ms, r.util_compute_pct]) }],
      [{ name: "Power (W)", color: "#d29922", data: gpus.map((r) => [r.timestamp_ms, r.power_w]) }],
      "%",
      "W",
      { leftMax: 100 }
    );

    const memTotalGiB = gpus.length
      ? Math.ceil(((gpus[0].mem_total_bytes || 0) + (gpus[0].gtt_total_bytes || 0)) / 1024 ** 3)
      : null;
    setDualAxisOption(
      memTempChart,
      [
        {
          name: "GPU Mem (GiB)",
          color: "#58a6ff",
          area: true,
          data: gpus.map((r) => [
            r.timestamp_ms,
            +(((r.mem_used_bytes || 0) + (r.gtt_used_bytes || 0)) / 1024 ** 3).toFixed(2),
          ]),
        },
      ],
      [{ name: "Temp (°C)", color: "#f85149", dashed: true, data: gpus.map((r) => [r.timestamp_ms, r.temp_c]) }],
      " GiB",
      "°C",
      { leftMax: memTotalGiB }
    );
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
