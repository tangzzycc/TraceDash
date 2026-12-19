import { apiJson } from "../api.js";
import {
  disposeChartsIn,
  escapeHtml,
  initChart,
  rangeToMs,
  setDualAxisOption,
  setTimeSeriesOption,
} from "../charts.js";
import { t } from "../i18n.js";

export async function mountVllmOverview(root, ctx) {
  const inst = ctx.instance;
  if (!inst) {
    root.innerHTML = `<div class="empty-state">${escapeHtml(t("ov_empty"))}</div>`;
    return { destroy() {} };
  }

  let activeRange = ctx.getRange ? ctx.getRange() : ctx.range;
  let fetchCtrl = null;
  let reqSeq = 0;
  let frozen = false;
  let frozenAtMs = 0;
  let lastSampleTsMs = inst.latest_metrics?.timestamp_ms || 0;
  let lastHealthy = inst.latest_metrics?.healthy ?? true;

  const modelName = inst.latest_metrics?.models?.[0] || inst.name;
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(inst.name)}</h1>
        <div class="page-sub">${escapeHtml(inst.base_url)} · ${escapeHtml(t("ov_model"))}: <span class="mono">${escapeHtml(modelName)}</span></div>
      </div>
      <div class="btn-row">
        <span id="vllm-freshness" class="badge badge-green">—</span>
        <button id="btn-freeze-ov" class="btn btn-secondary btn-xs">⏸ ${escapeHtml(t("btn_freeze"))}</button>
        <button id="btn-goto-profiler" class="btn btn-primary btn-xs">${escapeHtml(t("ov_btn_open_timeline"))}</button>
        <div class="menu-wrap">
          <button id="btn-inst-more" class="btn btn-secondary btn-xs">${escapeHtml(t("more_btn"))} ▾</button>
          <div id="inst-more-menu" class="popover-menu" style="display:none;">
            <button id="btn-edit-prof-dir" class="popover-item">${escapeHtml(t("ov_btn_prof_dir"))}</button>
            <button id="btn-del-inst" class="popover-item popover-item-danger">${escapeHtml(t("ov_btn_remove"))}</button>
          </div>
        </div>
      </div>
    </div>

    <div id="vllm-kpis" class="kpi-grid"></div>

    <div class="charts-grid-overview">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("ov_chart_tp"))}</h3>
          <span class="card-hint">${escapeHtml(t("ov_chart_tp_hint"))}</span>
        </div>
        <div id="chart-vllm-tp" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("ov_chart_gpu"))}</h3>
          <span class="card-hint">${escapeHtml(t("ov_chart_gpu_hint"))}</span>
        </div>
        <div id="chart-vllm-gpu" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("ov_chart_itl"))}</h3>
          <span class="card-hint">${escapeHtml(t("ov_chart_itl_hint"))}</span>
        </div>
        <div id="chart-vllm-itl" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("ov_chart_ttft"))}</h3>
          <span class="card-hint">${escapeHtml(t("ov_chart_ttft_hint"))}</span>
        </div>
        <div id="chart-vllm-ttft" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("ov_chart_sched"))}</h3>
          <span class="card-hint">${escapeHtml(t("ov_chart_sched_hint"))}</span>
        </div>
        <div id="chart-vllm-sched" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("ov_chart_phase"))}</h3>
          <span class="card-hint">${escapeHtml(t("ov_chart_phase_hint"))}</span>
        </div>
        <div id="chart-vllm-phase" class="chart-box"></div>
      </div>
    </div>
  `;

  const tpChart = initChart(root.querySelector("#chart-vllm-tp"), "vllm-ops");
  const gpuChart = initChart(root.querySelector("#chart-vllm-gpu"), "vllm-ops");
  const itlChart = initChart(root.querySelector("#chart-vllm-itl"), "vllm-ops");
  const ttftChart = initChart(root.querySelector("#chart-vllm-ttft"), "vllm-ops");
  const schedChart = initChart(root.querySelector("#chart-vllm-sched"), "vllm-ops");
  const phaseChart = initChart(root.querySelector("#chart-vllm-phase"), "vllm-ops");

  const freshnessEl = root.querySelector("#vllm-freshness");
  const freezeBtn = root.querySelector("#btn-freeze-ov");

  function updateFreshnessBadge() {
    if (!lastHealthy) {
      freshnessEl.className = "badge badge-red";
      freshnessEl.textContent = t("status_engine_down");
      return;
    }
    if (frozen) {
      const elapsed = Math.max(0, Math.round((Date.now() - frozenAtMs) / 1000));
      freshnessEl.className = "badge badge-amber";
      freshnessEl.textContent = `+${elapsed}s`;
      return;
    }
    if (!lastSampleTsMs) {
      freshnessEl.className = "badge";
      freshnessEl.textContent = "—";
      return;
    }
    const ageS = Math.max(0, (Date.now() - lastSampleTsMs) / 1000);
    if (ageS > 10) {
      freshnessEl.className = "badge badge-amber";
      freshnessEl.textContent = `${t("status_stale")} (${ageS.toFixed(0)}s)`;
    } else {
      freshnessEl.className = "badge badge-green";
      freshnessEl.textContent = `${t("status_fresh")} ${ageS.toFixed(1)}s`;
    }
  }

  freezeBtn.addEventListener("click", () => {
    frozen = !frozen;
    frozenAtMs = Date.now();
    freezeBtn.textContent = frozen ? `▶ ${t("btn_resume")}` : `⏸ ${t("btn_freeze")}`;
    updateFreshnessBadge();
    if (!frozen) refresh().catch(() => {});
  });

  const moreBtn = root.querySelector("#btn-inst-more");
  const moreMenu = root.querySelector("#inst-more-menu");
  const onDocClick = (e) => {
    if (!moreMenu.contains(e.target) && e.target !== moreBtn) moreMenu.style.display = "none";
  };
  moreBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    moreMenu.style.display = moreMenu.style.display === "none" ? "flex" : "none";
  });
  document.addEventListener("click", onDocClick);

  root.querySelector("#btn-goto-profiler").addEventListener("click", () => ctx.navigate("vllm_profiler"));
  root.querySelector("#btn-edit-prof-dir").addEventListener("click", async () => {
    moreMenu.style.display = "none";
    const dir = prompt(t("ov_prompt_prof_dir"), inst.profiler_dir || "/tmp/tracedash_traces");
    if (dir === null) return;
    await apiJson(`/api/instances/${encodeURIComponent(inst.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ profiler_dir: dir.trim() }),
    });
    await ctx.reloadInstances();
  });
  root.querySelector("#btn-del-inst").addEventListener("click", async () => {
    moreMenu.style.display = "none";
    if (!confirm(`${t("ov_confirm_remove")} "${inst.name}"?`)) return;
    await apiJson(`/api/instances/${encodeURIComponent(inst.id)}`, { method: "DELETE" });
    await ctx.reloadInstances();
  });

  function msToTokS(ms) {
    if (ms == null || ms <= 0) return null;
    return 1000 / ms;
  }

  function seriesMsToTokS(points) {
    return (points || [])
      .filter((p) => p && p[1] != null && p[1] > 0)
      .map((p) => [p[0], +(1000 / p[1]).toFixed(1)]);
  }

  function renderKpis(snap) {
    const v = snap?.values || {};
    const fmt = (x, unit = "") => (x != null ? `${Number(x).toFixed(1)}${unit}` : "—");
    const kv = v.kv_cache_usage_pct ?? 0;
    const kvColor = kv > 85 ? "var(--red)" : kv > 60 ? "var(--amber)" : "var(--green)";
    const pc = v.prefix_cache_hit_rate_pct ?? 0;
    const waiting = v.waiting_reqs ?? 0;
    const itlP50 = v.itl_ms_p50 ?? v.tpot_ms_mean;
    const decP50 = msToTokS(itlP50);
    const decP99 = msToTokS(v.itl_ms_p99);

    root.querySelector("#vllm-kpis").innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(t("ov_kpi_gen"))}</div>
        <div class="kpi-value" style="color:var(--accent);">${fmt(v.gen_tok_s, " tok/s")}</div>
        <div class="kpi-sub">${escapeHtml(t("ov_kpi_prompt"))}: ${fmt(v.prompt_tok_s, " tok/s")}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(t("ov_kpi_ttft"))}</div>
        <div class="kpi-value">${fmt(v.ttft_ms_p50 ?? v.ttft_ms_mean, " ms")}</div>
        <div class="kpi-sub">P99: ${fmt(v.ttft_ms_p99, " ms")}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(t("ov_kpi_itl"))}</div>
        <div class="kpi-value" style="color:var(--green);">${fmt(decP50, " tok/s")}</div>
        <div class="kpi-sub">${escapeHtml(t("ov_kpi_decode_p99_sub"))}: ${fmt(decP99, " tok/s")}${itlP50 != null ? ` · ${Number(itlP50).toFixed(1)} ms` : ""}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(t("ov_kpi_queue"))}</div>
        <div class="kpi-value" style="color:${waiting > 0 ? "var(--amber)" : "var(--text)"};">${v.running_reqs ?? 0} / ${waiting}</div>
        <div class="kpi-sub">Req/s: ${(v.req_success_rate ?? 0).toFixed(2)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(t("ov_kpi_kv"))}</div>
        <div class="kpi-value">${kv.toFixed(1)}%</div>
        <div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, kv)}%; background:${kvColor};"></div></div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(t("ov_kpi_prefix"))}</div>
        <div class="kpi-value">${pc.toFixed(1)}%</div>
        <div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, pc)}%; background:var(--purple);"></div></div>
      </div>
    `;
  }

  async function refresh() {
    if (fetchCtrl) fetchCtrl.abort();
    fetchCtrl = new AbortController();
    const mySeq = ++reqSeq;
    const reqRange = activeRange;

    let mData;
    let hwRows;
    try {
      [mData, hwRows] = await Promise.all([
        apiJson(`/api/instances/${encodeURIComponent(inst.id)}/metrics?range=${encodeURIComponent(reqRange)}`, {
          signal: fetchCtrl.signal,
        }),
        apiJson(`/api/hardware/history?range=${encodeURIComponent(reqRange)}`, {
          signal: fetchCtrl.signal,
        }),
      ]);
    } catch (err) {
      if (err.name === "AbortError") return;
      throw err;
    }
    if (mySeq !== reqSeq || reqRange !== activeRange) return;

    if (mData.latest) {
      lastSampleTsMs = mData.latest.timestamp_ms || Date.now();
      lastHealthy = mData.latest.healthy ?? true;
    }
    updateFreshnessBadge();
    renderKpis(mData.latest);
    const s = mData.series || {};
    const xMax = Date.now();
    const xMin = xMax - rangeToMs(reqRange);
    const bounds = { xMin, xMax };

    setTimeSeriesOption(
      tpChart,
      [
        { name: t("series_gen_tps"), color: "#38bdf8", area: true, data: s.gen_tok_s || [] },
        { name: t("series_prompt_tps"), color: "#a78bfa", data: s.prompt_tok_s || [] },
      ],
      "",
      bounds
    );

    setTimeSeriesOption(
      ttftChart,
      [
        { name: "TTFT P50", color: "#34d399", data: s.ttft_ms_p50 || [] },
        { name: "TTFT Mean", color: "#38bdf8", data: s.ttft_ms_mean || [] },
        { name: "TTFT P99", color: "#fb7185", dashed: true, data: s.ttft_ms_p99 || [] },
      ],
      "ms",
      bounds
    );

    setTimeSeriesOption(
      itlChart,
      [
        { name: t("series_decode_p50"), color: "#34d399", area: true, data: seriesMsToTokS(s.itl_ms_p50) },
        { name: t("series_decode_mean"), color: "#38bdf8", data: seriesMsToTokS(s.tpot_ms_mean) },
        { name: t("series_decode_p99"), color: "#fbbf24", dashed: true, data: seriesMsToTokS(s.itl_ms_p99) },
      ],
      " tok/s",
      bounds
    );

    setTimeSeriesOption(
      phaseChart,
      [
        { name: "Queue", color: "#fb7185", stack: "phase", area: true, data: s.queue_ms_mean || [] },
        { name: "Prefill", color: "#fbbf24", stack: "phase", area: true, data: s.prefill_ms_mean || [] },
        { name: "Decode", color: "#34d399", stack: "phase", area: true, data: s.decode_ms_mean || [] },
      ],
      "ms",
      bounds
    );

    setDualAxisOption(
      schedChart,
      [
        { name: t("series_running"), color: "#34d399", step: "end", data: s.running_reqs || [] },
        { name: t("series_waiting"), color: "#fb7185", step: "end", data: s.waiting_reqs || [] },
      ],
      [{ name: "KV Cache %", color: "#fbbf24", dashed: true, data: s.kv_cache_usage_pct || [] }],
      "",
      "%",
      { rightMax: 100, ...bounds }
    );

    const gpus = hwRows.filter((r) => r.kind === "gpu");
    const rightMemSeries = [
      {
        name: "VRAM (GiB)",
        color: "#38bdf8",
        dashed: true,
        data: gpus.map((r) => [r.timestamp_ms, +((r.mem_used_bytes || 0) / 1024 ** 3).toFixed(2)]),
      },
    ];
    if (gpus.some((r) => r.gtt_total_bytes)) {
      rightMemSeries.push({
        name: "GTT (GiB)",
        color: "#a78bfa",
        dashed: true,
        data: gpus.map((r) => [r.timestamp_ms, +((r.gtt_used_bytes || 0) / 1024 ** 3).toFixed(2)]),
      });
    }
    setDualAxisOption(
      gpuChart,
      [{ name: "GPU Busy %", color: "#34d399", area: true, data: gpus.map((r) => [r.timestamp_ms, r.util_compute_pct]) }],
      rightMemSeries,
      "%",
      " GiB",
      { leftMax: 100, ...bounds }
    );
  }

  await refresh();
  const timer = setInterval(() => {
    updateFreshnessBadge();
    if (!frozen) refresh().catch(() => {});
  }, 3000);
  const ageTimer = setInterval(updateFreshnessBadge, 1000);
  return {
    onTick(frame) {
      const snap = frame.instances?.[inst.id];
      if (snap) {
        lastSampleTsMs = snap.timestamp_ms || Date.now();
        lastHealthy = snap.healthy ?? true;
        updateFreshnessBadge();
        if (!frozen) renderKpis(snap);
      }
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
      clearInterval(ageTimer);
      if (fetchCtrl) fetchCtrl.abort();
      document.removeEventListener("click", onDocClick);
      disposeChartsIn(root);
    },
  };
}
