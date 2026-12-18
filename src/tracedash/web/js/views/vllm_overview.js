import { apiJson } from "../api.js";
import { escapeHtml, initChart, setTimeSeriesOption } from "../charts.js";

export async function mountVllmOverview(root, ctx) {
  const inst = ctx.instance;
  if (!inst) {
    root.innerHTML = `<div class="empty-state">Select or add a vLLM instance in the sidebar to view live serving metrics.</div>`;
    return { destroy() {} };
  }

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(inst.name)}</h1>
        <div class="page-sub">${escapeHtml(inst.base_url)} · Engine: <span class="badge">${escapeHtml(inst.engine_type)}</span> · Profiler dir: <span class="mono">${escapeHtml(inst.profiler_dir || "(unset)")}</span></div>
      </div>
      <div class="btn-row">
        <button id="btn-edit-prof-dir" class="btn btn-secondary">Set Profiler Dir</button>
        <button id="btn-goto-profiler" class="btn btn-primary">Open Kernel Profiler</button>
        <button id="btn-del-inst" class="btn btn-danger">Remove</button>
      </div>
    </div>

    <div id="vllm-kpis" class="kpi-grid"></div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3 class="card-title">Throughput (tok/s) &amp; Active Queue</h3></div>
        <div id="chart-vllm-tp" class="chart-box"></div>
      </div>
      <div class="card">
        <div class="card-header"><h3 class="card-title">TTFT / TPOT / ITL (ms)</h3></div>
        <div id="chart-vllm-lat" class="chart-box"></div>
      </div>
      <div class="card">
        <div class="card-header"><h3 class="card-title">Request Stage Split: Queue / Prefill / Decode (ms)</h3></div>
        <div id="chart-vllm-stages" class="chart-box"></div>
      </div>
      <div class="card">
        <div class="card-header"><h3 class="card-title">KV Cache / Prefix Cache (%) &amp; GPU Utilization</h3></div>
        <div id="chart-vllm-kv-gpu" class="chart-box"></div>
      </div>
    </div>
  `;

  const tpChart = initChart(root.querySelector("#chart-vllm-tp"), "vllm-ops");
  const latChart = initChart(root.querySelector("#chart-vllm-lat"), "vllm-ops");
  const stageChart = initChart(root.querySelector("#chart-vllm-stages"), "vllm-ops");
  const kvGpuChart = initChart(root.querySelector("#chart-vllm-kv-gpu"), "vllm-ops");

  root.querySelector("#btn-goto-profiler").addEventListener("click", () => {
    ctx.navigate("vllm_profiler");
  });
  root.querySelector("#btn-edit-prof-dir").addEventListener("click", async () => {
    const dir = prompt("Enter absolute torch_profiler_dir on this host:", inst.profiler_dir || "/tmp/tracedash_traces");
    if (dir === null) return;
    await apiJson(`/api/instances/${encodeURIComponent(inst.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ profiler_dir: dir.trim() }),
    });
    await ctx.reloadInstances();
  });
  root.querySelector("#btn-del-inst").addEventListener("click", async () => {
    if (!confirm(`Remove instance "${inst.name}"?`)) return;
    await apiJson(`/api/instances/${encodeURIComponent(inst.id)}`, { method: "DELETE" });
    await ctx.reloadInstances();
  });

  function renderKpis(snap) {
    const v = snap?.values || {};
    const fmt = (val, suffix = "") => (val != null ? `${val}${suffix}` : "—");
    const cards = [
      { label: "Running / Waiting", val: `${v.running_reqs ?? 0} / ${v.waiting_reqs ?? 0}`, sub: `Req/s: ${v.req_success_rate ?? 0}` },
      { label: "Generation Throughput", val: fmt(v.gen_tok_s, " tok/s"), sub: `Prompt: ${v.prompt_tok_s ?? 0} tok/s` },
      { label: "TTFT (Mean / P99)", val: fmt(v.ttft_ms_mean, " ms"), sub: `P50: ${fmt(v.ttft_ms_p50, " ms")} · P99: ${fmt(v.ttft_ms_p99, " ms")}` },
      { label: "TPOT / ITL Mean", val: fmt(v.tpot_ms_mean, " ms"), sub: `ITL P99: ${fmt(v.itl_ms_p99, " ms")}` },
      { label: "KV Cache Usage", val: fmt(v.kv_cache_usage_pct, "%"), sub: `Preemptions/s: ${v.preemptions_rate ?? 0}` },
      { label: "Prefix Cache Hit Rate", val: fmt(v.prefix_cache_hit_rate_pct, "%"), sub: `Models: ${(snap?.models || []).join(", ") || "—"}` },
    ];
    root.querySelector("#vllm-kpis").innerHTML = cards
      .map(
        (c) => `
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(c.label)}</div>
          <div class="kpi-value">${escapeHtml(c.val)}</div>
          <div class="kpi-sub">${escapeHtml(c.sub)}</div>
        </div>`
      )
      .join("");
  }

  async function refresh() {
    const [mData, hwRows] = await Promise.all([
      apiJson(`/api/instances/${encodeURIComponent(inst.id)}/metrics?range=${encodeURIComponent(ctx.range)}`),
      apiJson(`/api/hardware/history?range=${encodeURIComponent(ctx.range)}`),
    ]);
    renderKpis(mData.latest);
    const s = mData.series || {};

    setTimeSeriesOption(
      tpChart,
      [
        { name: "Gen tok/s", color: "#38bdf8", area: true, data: s.gen_tok_s || [] },
        { name: "Prompt tok/s", color: "#a78bfa", data: s.prompt_tok_s || [] },
        { name: "Running reqs", color: "#34d399", data: s.running_reqs || [] },
        { name: "Waiting reqs", color: "#f87171", data: s.waiting_reqs || [] },
      ],
      "rate"
    );

    setTimeSeriesOption(
      latChart,
      [
        { name: "TTFT mean", color: "#38bdf8", data: s.ttft_ms_mean || [] },
        { name: "TTFT P99", color: "#f87171", data: s.ttft_ms_p99 || [] },
        { name: "TPOT mean", color: "#34d399", data: s.tpot_ms_mean || [] },
        { name: "ITL mean", color: "#fbbf24", data: s.itl_ms_mean || [] },
      ],
      "ms"
    );

    setTimeSeriesOption(
      stageChart,
      [
        { name: "Queue mean", color: "#f87171", data: s.queue_ms_mean || [] },
        { name: "Prefill mean", color: "#fbbf24", data: s.prefill_ms_mean || [] },
        { name: "Decode mean", color: "#34d399", data: s.decode_ms_mean || [] },
        { name: "E2E mean", color: "#a78bfa", data: s.e2e_ms_mean || [] },
      ],
      "ms"
    );

    const gpuRows = hwRows.filter((r) => r.kind === "gpu");
    const gpuUtilSeries = gpuRows.map((r) => [r.timestamp_ms, r.util_compute_pct]);
    setTimeSeriesOption(
      kvGpuChart,
      [
        { name: "KV Cache %", color: "#fbbf24", area: true, data: s.kv_cache_usage_pct || [] },
        { name: "Prefix Hit %", color: "#34d399", data: s.prefix_cache_hit_rate_pct || [] },
        { name: "GPU Compute %", color: "#38bdf8", data: gpuUtilSeries },
      ],
      "%"
    );
  }

  await refresh();
  const timer = setInterval(() => refresh().catch(() => {}), 3000);
  return {
    onTick(frame) {
      const snap = frame.instances?.[inst.id];
      if (snap) renderKpis(snap);
    },
    onRangeChange() {
      refresh().catch(() => {});
    },
    destroy() {
      clearInterval(timer);
    },
  };
}
