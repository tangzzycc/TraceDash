import { apiJson } from "../api.js";
import { escapeHtml, initChart, setDualAxisOption, setTimeSeriesOption } from "../charts.js";

export async function mountVllmOverview(root, ctx) {
  const inst = ctx.instance;
  if (!inst) {
    root.innerHTML = `<div class="empty-state">Add or select a vLLM server in the sidebar.</div>`;
    return { destroy() {} };
  }

  const modelName = inst.latest_metrics?.models?.[0] || inst.name;
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(inst.name)}</h1>
        <div class="page-sub">${escapeHtml(inst.base_url)} · Model: <span class="mono">${escapeHtml(modelName)}</span></div>
      </div>
      <div class="btn-row">
        <button id="btn-edit-prof-dir" class="btn btn-secondary btn-xs">Profiler Dir</button>
        <button id="btn-goto-profiler" class="btn btn-primary btn-xs">Open Timeline Profiler</button>
        <button id="btn-del-inst" class="btn btn-danger btn-xs">Remove</button>
      </div>
    </div>

    <div id="vllm-kpis" class="kpi-grid"></div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Token Throughput</h3>
          <span class="card-hint">tokens / sec</span>
        </div>
        <div id="chart-vllm-tp" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Time To First Token (TTFT)</h3>
          <span class="card-hint">milliseconds</span>
        </div>
        <div id="chart-vllm-ttft" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Inter-Token Latency (ITL / TPOT)</h3>
          <span class="card-hint">milliseconds</span>
        </div>
        <div id="chart-vllm-itl" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Request Phase Split (Queue / Prefill / Decode)</h3>
          <span class="card-hint">mean milliseconds</span>
        </div>
        <div id="chart-vllm-phase" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Scheduler Queue &amp; KV Cache Pressure</h3>
          <span class="card-hint">Left: Reqs · Right: KV %</span>
        </div>
        <div id="chart-vllm-sched" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">GPU Compute &amp; Memory Correlation</h3>
          <span class="card-hint">Left: GPU % · Right: GiB</span>
        </div>
        <div id="chart-vllm-gpu" class="chart-box"></div>
      </div>
    </div>
  `;

  const tpChart = initChart(root.querySelector("#chart-vllm-tp"), "vllm-ops");
  const ttftChart = initChart(root.querySelector("#chart-vllm-ttft"), "vllm-ops");
  const itlChart = initChart(root.querySelector("#chart-vllm-itl"), "vllm-ops");
  const phaseChart = initChart(root.querySelector("#chart-vllm-phase"), "vllm-ops");
  const schedChart = initChart(root.querySelector("#chart-vllm-sched"), "vllm-ops");
  const gpuChart = initChart(root.querySelector("#chart-vllm-gpu"), "vllm-ops");

  root.querySelector("#btn-goto-profiler").addEventListener("click", () => ctx.navigate("vllm_profiler"));
  root.querySelector("#btn-edit-prof-dir").addEventListener("click", async () => {
    const dir = prompt("Absolute torch_profiler_dir on this host:", inst.profiler_dir || "/tmp/tracedash_traces");
    if (dir === null) return;
    await apiJson(`/api/instances/${encodeURIComponent(inst.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ profiler_dir: dir.trim() }),
    });
    await ctx.reloadInstances();
  });
  root.querySelector("#btn-del-inst").addEventListener("click", async () => {
    if (!confirm(`Remove "${inst.name}"?`)) return;
    await apiJson(`/api/instances/${encodeURIComponent(inst.id)}`, { method: "DELETE" });
    await ctx.reloadInstances();
  });

  function renderKpis(snap) {
    const v = snap?.values || {};
    const fmt = (x, unit = "") => (x != null ? `${Number(x).toFixed(1)}${unit}` : "—");
    const kv = v.kv_cache_usage_pct ?? 0;
    const kvColor = kv > 85 ? "var(--red)" : kv > 60 ? "var(--amber)" : "var(--green)";
    const pc = v.prefix_cache_hit_rate_pct ?? 0;
    const waiting = v.waiting_reqs ?? 0;

    root.querySelector("#vllm-kpis").innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Gen Throughput</div>
        <div class="kpi-value" style="color:var(--accent);">${fmt(v.gen_tok_s, " tok/s")}</div>
        <div class="kpi-sub">Prompt: ${fmt(v.prompt_tok_s, " tok/s")}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">TTFT P50</div>
        <div class="kpi-value">${fmt(v.ttft_ms_p50 ?? v.ttft_ms_mean, " ms")}</div>
        <div class="kpi-sub">P99: ${fmt(v.ttft_ms_p99, " ms")}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">ITL / TPOT</div>
        <div class="kpi-value">${fmt(v.itl_ms_p50 ?? v.tpot_ms_mean, " ms")}</div>
        <div class="kpi-sub">ITL P99: ${fmt(v.itl_ms_p99, " ms")}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Running / Waiting</div>
        <div class="kpi-value" style="color:${waiting > 0 ? "var(--amber)" : "var(--text)"};">${v.running_reqs ?? 0} / ${waiting}</div>
        <div class="kpi-sub">Req/s: ${(v.req_success_rate ?? 0).toFixed(2)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">KV Cache Usage</div>
        <div class="kpi-value">${kv.toFixed(1)}%</div>
        <div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, kv)}%; background:${kvColor};"></div></div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Prefix Cache Hit</div>
        <div class="kpi-value">${pc.toFixed(1)}%</div>
        <div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, pc)}%; background:var(--purple);"></div></div>
      </div>
    `;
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
        { name: "Gen tok/s", color: "#58a6ff", area: true, data: s.gen_tok_s || [] },
        { name: "Prompt tok/s", color: "#a371f7", data: s.prompt_tok_s || [] },
      ],
      ""
    );

    setTimeSeriesOption(
      ttftChart,
      [
        { name: "TTFT P50", color: "#3fb950", data: s.ttft_ms_p50 || [] },
        { name: "TTFT Mean", color: "#58a6ff", data: s.ttft_ms_mean || [] },
        { name: "TTFT P99", color: "#f85149", data: s.ttft_ms_p99 || [] },
      ],
      "ms"
    );

    setTimeSeriesOption(
      itlChart,
      [
        { name: "ITL P50", color: "#3fb950", data: s.itl_ms_p50 || [] },
        { name: "TPOT Mean", color: "#58a6ff", data: s.tpot_ms_mean || [] },
        { name: "ITL P99", color: "#d29922", data: s.itl_ms_p99 || [] },
      ],
      "ms"
    );

    setTimeSeriesOption(
      phaseChart,
      [
        { name: "Queue", color: "#f85149", stack: "phase", area: true, data: s.queue_ms_mean || [] },
        { name: "Prefill", color: "#d29922", stack: "phase", area: true, data: s.prefill_ms_mean || [] },
        { name: "Decode", color: "#3fb950", stack: "phase", area: true, data: s.decode_ms_mean || [] },
      ],
      "ms"
    );

    setDualAxisOption(
      schedChart,
      [
        { name: "Running", color: "#3fb950", step: "end", data: s.running_reqs || [] },
        { name: "Waiting", color: "#f85149", step: "end", data: s.waiting_reqs || [] },
      ],
      [{ name: "KV Cache %", color: "#d29922", dashed: true, data: s.kv_cache_usage_pct || [] }],
      "",
      "%",
      { rightMax: 100 }
    );

    const gpus = hwRows.filter((r) => r.kind === "gpu");
    setDualAxisOption(
      gpuChart,
      [{ name: "GPU Compute %", color: "#3fb950", area: true, data: gpus.map((r) => [r.timestamp_ms, r.util_compute_pct]) }],
      [
        {
          name: "GPU Mem (GiB)",
          color: "#58a6ff",
          dashed: true,
          data: gpus.map((r) => [
            r.timestamp_ms,
            +(((r.mem_used_bytes || 0) + (r.gtt_used_bytes || 0)) / 1024 ** 3).toFixed(2),
          ]),
        },
      ],
      "%",
      " GiB",
      { leftMax: 100 }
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
