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

const STAGE_PALETTE = ["#38bdf8", "#a78bfa", "#34d399", "#fbbf24", "#fb7185", "#22d3ee"];

function stageBadgeClass(stType) {
  const s = (stType || "").toLowerCase();
  if (s.includes("audio") || s.includes("tts") || s.includes("wav")) return "badge badge-green";
  if (s.includes("diff") || s.includes("image") || s.includes("video")) return "badge badge-amber";
  return "badge";
}

export async function mountOmniOverview(root, ctx) {
  const inst = ctx.instance;
  if (!inst) {
    root.innerHTML = `<div class="empty-state">${escapeHtml(t("omni_empty"))}</div>`;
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
        <h1 class="page-title">${escapeHtml(inst.name)} <span class="badge">vLLM-Omni</span></h1>
        <div class="page-sub">${escapeHtml(inst.base_url)} · ${escapeHtml(t("ov_model"))}: <span class="mono">${escapeHtml(modelName)}</span></div>
      </div>
      <div class="btn-row">
        <span id="omni-freshness" class="badge badge-green">—</span>
        <button id="btn-freeze-omni" class="btn btn-secondary btn-xs">⏸ ${escapeHtml(t("btn_freeze"))}</button>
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

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">${escapeHtml(t("omni_dag_title"))}</h3>
        <span class="card-hint">${escapeHtml(t("omni_dag_hint"))}</span>
      </div>
      <div id="omni-dag" class="dag-flow"></div>
    </div>

    <div id="omni-kpis" class="kpi-grid"></div>

    <div class="charts-grid-overview">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("omni_chart_e2e"))}</h3>
          <span class="card-hint">${escapeHtml(t("omni_chart_e2e_hint"))}</span>
        </div>
        <div id="chart-omni-e2e" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("omni_chart_stages"))}</h3>
          <span class="card-hint">${escapeHtml(t("omni_chart_stages_hint"))}</span>
        </div>
        <div id="chart-omni-stages" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("omni_chart_transfer"))}</h3>
          <span class="card-hint">${escapeHtml(t("omni_chart_transfer_hint"))}</span>
        </div>
        <div id="chart-omni-transfer" class="chart-box"></div>
      </div>

      <div id="card-audio-slo" class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("omni_chart_audio_slo"))}</h3>
          <span class="card-hint">${escapeHtml(t("omni_chart_audio_slo_hint"))}</span>
        </div>
        <div id="chart-omni-audio-slo" class="chart-box"></div>
      </div>

      <div id="card-audio-cont" class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("omni_chart_audio_cont"))}</h3>
          <span class="card-hint">${escapeHtml(t("omni_chart_audio_cont_hint"))}</span>
        </div>
        <div id="chart-omni-audio-cont" class="chart-box"></div>
      </div>

      <div id="card-diff-split" class="card" style="display:none;">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("omni_chart_diff_split"))}</h3>
          <span class="card-hint">${escapeHtml(t("omni_chart_diff_split_hint"))}</span>
        </div>
        <div id="chart-omni-diff-split" class="chart-box"></div>
      </div>

      <div id="card-diff-step" class="card" style="display:none;">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("omni_chart_diff_step"))}</h3>
          <span class="card-hint">${escapeHtml(t("omni_chart_diff_step_hint"))}</span>
        </div>
        <div id="chart-omni-diff-step" class="chart-box"></div>
      </div>

      <div id="card-rt" class="card" style="display:none;">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("omni_chart_rt"))}</h3>
          <span class="card-hint">${escapeHtml(t("omni_chart_rt_hint"))}</span>
        </div>
        <div id="chart-omni-rt" class="chart-box"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("ov_chart_gpu"))}</h3>
          <span class="card-hint">${escapeHtml(t("ov_chart_gpu_hint"))}</span>
        </div>
        <div id="chart-omni-gpu" class="chart-box"></div>
      </div>
    </div>
  `;

  const e2eChart = initChart(root.querySelector("#chart-omni-e2e"), "omni-ops");
  const stagesChart = initChart(root.querySelector("#chart-omni-stages"), "omni-ops");
  const transferChart = initChart(root.querySelector("#chart-omni-transfer"), "omni-ops");
  const audioSloChart = initChart(root.querySelector("#chart-omni-audio-slo"), "omni-ops");
  const audioContChart = initChart(root.querySelector("#chart-omni-audio-cont"), "omni-ops");
  let diffSplitChart = null;
  let diffStepChart = null;
  let rtChart = null;
  const gpuChart = initChart(root.querySelector("#chart-omni-gpu"), "omni-ops");

  const freshnessEl = root.querySelector("#omni-freshness");
  const freezeBtn = root.querySelector("#btn-freeze-omni");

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

  function renderDag(extras) {
    const dagEl = root.querySelector("#omni-dag");
    const stages = extras?.stages || [];
    const edges = extras?.edges || [];
    if (!stages.length) {
      dagEl.innerHTML = `<div class="muted" style="padding:10px 4px; font-size:12px;">${escapeHtml(t("omni_dag_empty"))}</div>`;
      return;
    }

    const edgeByPair = new Map();
    for (const e of edges) {
      edgeByPair.set(`${e.from_stage}->${e.to_stage}`, e);
    }

    const html = [];
    for (let i = 0; i < stages.length; i++) {
      const s = stages[i];
      const genText = s.gen_ms_p50 != null ? `${s.gen_ms_p50.toFixed(1)} ms` : s.gen_ms_mean != null ? `${s.gen_ms_mean.toFixed(1)} ms` : "—";
      const kvOrMemLabel = s.kv_cache_pct != null ? "KV Cache" : s.peak_memory_mb != null ? "Peak Mem" : "Alloc Mem";
      const kvOrMemVal =
        s.kv_cache_pct != null
          ? `${s.kv_cache_pct.toFixed(1)}%`
          : s.peak_memory_mb != null
          ? `${(s.peak_memory_mb / 1024).toFixed(2)} GiB`
          : s.post_warmup_alloc_gib != null
          ? `${s.post_warmup_alloc_gib} GiB`
          : "—";
      const extraLabel = s.audio_rtf_p50 != null ? "Audio RTF" : s.diff_step_ms_mean != null ? "Step" : "Waiting";
      const extraVal =
        s.audio_rtf_p50 != null
          ? `${s.audio_rtf_p50.toFixed(2)}`
          : s.diff_step_ms_mean != null
          ? `${s.diff_step_ms_mean.toFixed(1)} ms`
          : `${s.waiting_reqs ?? 0}`;
      const extraColor =
        s.audio_rtf_p50 != null
          ? s.audio_rtf_p50 >= 1.0
            ? "var(--red)"
            : "var(--green)"
          : (s.waiting_reqs || 0) > 0
          ? "var(--amber)"
          : "var(--text)";

      html.push(`
        <div class="dag-node" data-stage-jump="${escapeHtml(s.stage)}">
          <div class="dag-node-head">
            <span class="dag-node-title">Stage ${escapeHtml(s.stage)}</span>
            <span class="${stageBadgeClass(s.stage_type)}">${escapeHtml(s.stage_type)}</span>
          </div>
          <div class="dag-node-metrics">
            <div class="dag-kv"><span>Gen Latency</span><strong>${genText}</strong></div>
            <div class="dag-kv"><span>${extraLabel}</span><strong style="color:${extraColor};">${extraVal}</strong></div>
            <div class="dag-kv"><span>${kvOrMemLabel}</span><strong>${kvOrMemVal}</strong></div>
            <div class="dag-kv"><span>Queue / Run</span><strong>${s.waiting_reqs ?? 0} / ${s.running_reqs ?? "—"}</strong></div>
          </div>
        </div>
      `);

      if (i < stages.length - 1) {
        const nextS = stages[i + 1];
        const edge = edgeByPair.get(`${s.stage}->${nextS.stage}`);
        if (edge) {
          html.push(`
            <div class="dag-edge">
              <span>${edge.total_ms.toFixed(1)} ms</span>
              <div class="dag-arrow"></div>
              <span>${edge.size_kb.toFixed(0)} KB</span>
            </div>
          `);
        } else {
          html.push(`
            <div class="dag-edge" style="opacity:0.55;">
              <span>${escapeHtml(t("dag_unobserved"))}</span>
              <div style="width:100%; border-top:1.5px dashed var(--border-strong);"></div>
              <span>${escapeHtml(s.stage)} ? ${escapeHtml(nextS.stage)}</span>
            </div>
          `);
        }
      }
    }

    // Show any non-adjacent / forked observed edges explicitly
    const adjacentPairs = new Set();
    for (let i = 0; i < stages.length - 1; i++) {
      adjacentPairs.add(`${stages[i].stage}->${stages[i + 1].stage}`);
    }
    const extraEdges = edges.filter((e) => !adjacentPairs.has(`${e.from_stage}->${e.to_stage}`));
    if (extraEdges.length) {
      html.push(
        `<div class="dag-edge" style="min-width:160px; align-items:flex-start;">` +
          extraEdges
            .map(
              (e) =>
                `<span class="badge">${escapeHtml(e.from_stage)}→${escapeHtml(e.to_stage)} · ${e.total_ms.toFixed(1)}ms</span>`
            )
            .join("") +
          `</div>`
      );
    }

    dagEl.innerHTML = html.join("");
    dagEl.querySelectorAll("[data-stage-jump]").forEach((node) => {
      node.addEventListener("click", () => {
        const stNum = Number(node.dataset.stageJump);
        ctx.navigate("vllm_profiler", { initialStages: Number.isFinite(stNum) ? [stNum] : null });
      });
    });
  }

  function renderKpis(snap) {
    const v = snap?.values || {};
    const mods = new Set(snap?.extras?.active_modalities || []);
    const fmt = (x, unit = "", d = 1) => (x != null ? `${Number(x).toFixed(d)}${unit}` : "—");
    const rtf = v.audio_rtf_p50 ?? v.audio_rtf_mean;
    const rtfColor = rtf == null ? "var(--text)" : rtf >= 1.0 ? "var(--red)" : rtf >= 0.85 ? "var(--amber)" : "var(--green)";
    const cont = v.audio_continuity_ok_rate_pct;
    const transferTot =
      v.transfer_tx_ms_mean != null || v.transfer_rx_ms_mean != null || v.transfer_in_flight_ms_mean != null
        ? (v.transfer_tx_ms_mean || 0) + (v.transfer_rx_ms_mean || 0) + (v.transfer_in_flight_ms_mean || 0)
        : null;

    const showDiffPrimary = mods.has("diffusion") && !mods.has("audio");
    const thirdCard = showDiffPrimary
      ? `<div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("omni_kpi_diff_step"))}</div>
          <div class="kpi-value" style="color:var(--purple);">${fmt(v.diff_step_ms_mean, " ms")}</div>
          <div class="kpi-sub">${escapeHtml(t("omni_kpi_diff_exec"))}: ${fmt(v.diff_exec_ms_mean ?? v.diff_forward_ms_mean, " ms")} · VAE ${fmt(v.vae_decode_ms_mean, " ms")}</div>
        </div>`
      : `<div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("omni_kpi_audio_ttfp"))}</div>
          <div class="kpi-value" style="color:var(--accent);">${fmt(v.audio_ttfp_ms_p50 ?? v.audio_ttfp_ms_mean, " ms")}</div>
          <div class="kpi-sub">P99: ${fmt(v.audio_ttfp_ms_p99, " ms")} · Underrun ${fmt(v.audio_underrun_ms_p99, " ms")}</div>
        </div>`;

    const fourthCard = showDiffPrimary
      ? `<div class="kpi-card">
          <div class="kpi-label">Image Throughput</div>
          <div class="kpi-value" style="color:var(--green);">${fmt(v.image_throughput, " img/s", 2)}</div>
          <div class="kpi-sub">Steps: ${fmt(v.num_inference_steps_mean, "", 0)} · Peak ${v.peak_memory_mb_max != null ? `${(v.peak_memory_mb_max / 1024).toFixed(2)} GiB` : "—"}</div>
        </div>`
      : `<div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("omni_kpi_audio_rtf"))}</div>
          <div class="kpi-value" style="color:${rtfColor};">${fmt(rtf, "", 2)}</div>
          <div class="kpi-sub">${escapeHtml(t("omni_kpi_continuity"))}: ${cont != null ? `${cont.toFixed(1)}%` : "—"} · SLO &lt; 1.0</div>
        </div>`;

    const sixthCard = mods.has("realtime")
      ? `<div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("omni_kpi_rt_sessions"))}</div>
          <div class="kpi-value" style="color:var(--purple);">${(v.duplex_reserved_sessions ?? 0) + (v.live_active_sessions ?? 0) + (v.vad_active_sessions ?? 0)}</div>
          <div class="kpi-sub">Duplex ${v.duplex_reserved_sessions ?? 0} · VAD ${v.vad_active_sessions ?? 0} · Live ${v.live_active_sessions ?? 0}</div>
        </div>`
      : `<div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("omni_kpi_transfer"))}</div>
          <div class="kpi-value">${fmt(transferTot, " ms")}</div>
          <div class="kpi-sub">Size: ${fmt(v.transfer_size_kb_mean, " KB")} · KV Wait ${fmt(v.kv_wait_ms_mean, " ms")}</div>
        </div>`;

    root.querySelector("#omni-kpis").innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(t("omni_kpi_e2e"))}</div>
        <div class="kpi-value">${fmt(v.e2e_ms_p50 ?? v.e2e_ms_mean, " ms")}</div>
        <div class="kpi-sub">P99: ${fmt(v.e2e_ms_p99, " ms")} · ${escapeHtml(t("omni_kpi_queue_wait"))} ${fmt(v.queue_wait_ms_mean, " ms")}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(t("ov_kpi_queue"))}</div>
        <div class="kpi-value" style="color:${(v.waiting_reqs || 0) > 0 ? "var(--amber)" : "var(--text)"};">${v.running_reqs ?? 0} / ${v.waiting_reqs ?? 0}</div>
        <div class="kpi-sub">Req/s: ${(v.req_success_rate ?? 0).toFixed(2)} · Fail: ${(v.req_failed_rate ?? 0).toFixed(2)}</div>
      </div>
      ${thirdCard}
      ${fourthCard}
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(t("ov_kpi_gen"))}</div>
        <div class="kpi-value" style="color:var(--accent);">${fmt(v.gen_tok_s, " tok/s")}</div>
        <div class="kpi-sub">${escapeHtml(t("ov_kpi_prompt"))}: ${fmt(v.prompt_tok_s, " tok/s")}${v.kv_cache_usage_pct != null ? ` · KV ${v.kv_cache_usage_pct.toFixed(0)}%` : ""}</div>
      </div>
      ${sixthCard}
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

    const latest = mData.latest;
    if (latest) {
      lastSampleTsMs = latest.timestamp_ms || Date.now();
      lastHealthy = latest.healthy ?? true;
    }
    updateFreshnessBadge();
    const extras = latest?.extras || {};
    const mods = new Set(extras.active_modalities || []);
    const s = mData.series || {};
    const xMax = Date.now();
    const xMin = xMax - rangeToMs(reqRange);
    const bounds = { xMin, xMax };

    renderDag(extras);
    renderKpis(latest);

    setTimeSeriesOption(
      e2eChart,
      [
        { name: "E2E P50", color: "#34d399", data: s.e2e_ms_p50 || s.e2e_ms_mean || [] },
        { name: "E2E P99", color: "#fb7185", dashed: true, data: s.e2e_ms_p99 || [] },
        { name: "Queue Wait", color: "#fbbf24", data: s.queue_wait_ms_mean || [] },
      ],
      "ms",
      bounds
    );

    const stageSeriesKeys = Object.keys(s)
      .filter((k) => /^stage_.*_gen_ms$/.test(k))
      .sort();
    setTimeSeriesOption(
      stagesChart,
      stageSeriesKeys.map((k, idx) => ({
        name: k.replace(/^stage_/, "Stage ").replace(/_gen_ms$/, ""),
        color: STAGE_PALETTE[idx % STAGE_PALETTE.length],
        data: s[k] || [],
      })),
      "ms",
      bounds
    );

    setTimeSeriesOption(
      transferChart,
      [
        { name: "TX (Serialize)", color: "#38bdf8", stack: "tx", area: true, data: s.transfer_tx_ms_mean || [] },
        { name: "In-Flight", color: "#fbbf24", stack: "tx", area: true, data: s.transfer_in_flight_ms_mean || [] },
        { name: "RX (Decode)", color: "#a78bfa", stack: "tx", area: true, data: s.transfer_rx_ms_mean || [] },
      ],
      "ms",
      bounds
    );

    const hasAudio = mods.has("audio") || !mods.has("diffusion");
    root.querySelector("#card-audio-slo").style.display = hasAudio ? "flex" : "none";
    root.querySelector("#card-audio-cont").style.display = hasAudio ? "flex" : "none";
    if (hasAudio) {
      setDualAxisOption(
        audioSloChart,
        [
          { name: "Audio TTFP P50", color: "#38bdf8", area: true, data: s.audio_ttfp_ms_p50 || s.audio_ttfp_ms_mean || [] },
          { name: "Audio TTFP P99", color: "#a78bfa", dashed: true, data: s.audio_ttfp_ms_p99 || [] },
        ],
        [{ name: "Audio RTF", color: "#fb7185", dashed: true, data: s.audio_rtf_p50 || s.audio_rtf_mean || [] }],
        "ms",
        "",
        bounds
      );
      setDualAxisOption(
        audioContChart,
        [{ name: "Continuity OK %", color: "#34d399", area: true, data: s.audio_continuity_ok_rate_pct || [] }],
        [{ name: "Underrun P99 (ms)", color: "#fbbf24", dashed: true, data: s.audio_underrun_ms_p99 || s.audio_underrun_ms_mean || [] }],
        "%",
        "ms",
        { leftMax: 100, ...bounds }
      );
    }

    const hasDiff = mods.has("diffusion");
    root.querySelector("#card-diff-split").style.display = hasDiff ? "flex" : "none";
    root.querySelector("#card-diff-step").style.display = hasDiff ? "flex" : "none";
    if (hasDiff) {
      if (!diffSplitChart) diffSplitChart = initChart(root.querySelector("#chart-omni-diff-split"), "omni-ops");
      if (!diffStepChart) diffStepChart = initChart(root.querySelector("#chart-omni-diff-step"), "omni-ops");
      setTimeSeriesOption(
        diffSplitChart,
        [
          { name: "Preprocess", color: "#38bdf8", stack: "diff", area: true, data: s.diff_preprocess_ms_mean || [] },
          { name: "DiT Forward", color: "#a78bfa", stack: "diff", area: true, data: s.diff_forward_ms_mean || s.diff_exec_ms_mean || [] },
          { name: "VAE Decode", color: "#34d399", stack: "diff", area: true, data: s.vae_decode_ms_mean || s.diff_postprocess_ms_mean || [] },
        ],
        "ms",
        bounds
      );
      setDualAxisOption(
        diffStepChart,
        [{ name: "Denoise Step (ms)", color: "#fbbf24", data: s.diff_step_ms_mean || [] }],
        [{ name: "Image/s", color: "#34d399", dashed: true, data: s.image_throughput || [] }],
        "ms",
        " img/s",
        bounds
      );
    }

    const hasRt = mods.has("realtime");
    root.querySelector("#card-rt").style.display = hasRt ? "flex" : "none";
    if (hasRt) {
      if (!rtChart) rtChart = initChart(root.querySelector("#chart-omni-rt"), "omni-ops");
      setDualAxisOption(
        rtChart,
        [
          { name: "Duplex", color: "#a78bfa", step: "end", data: s.duplex_reserved_sessions || [] },
          { name: "Live", color: "#34d399", step: "end", data: s.live_active_sessions || [] },
          { name: "VAD", color: "#38bdf8", step: "end", data: s.vad_active_sessions || [] },
        ],
        [{ name: "VAD Latency (ms)", color: "#fbbf24", dashed: true, data: s.vad_inference_ms_mean || [] }],
        "",
        "ms",
        bounds
      );
    }

    const gpus = hwRows.filter((r) => r.kind === "gpu");
    const rightMem = [
      {
        name: "VRAM (GiB)",
        color: "#38bdf8",
        dashed: true,
        data: gpus.map((r) => [r.timestamp_ms, +((r.mem_used_bytes || 0) / 1024 ** 3).toFixed(2)]),
      },
    ];
    if (gpus.some((r) => r.gtt_total_bytes)) {
      rightMem.push({
        name: "GTT (GiB)",
        color: "#a78bfa",
        dashed: true,
        data: gpus.map((r) => [r.timestamp_ms, +((r.gtt_used_bytes || 0) / 1024 ** 3).toFixed(2)]),
      });
    }
    setDualAxisOption(
      gpuChart,
      [{ name: "GPU Busy %", color: "#34d399", area: true, data: gpus.map((r) => [r.timestamp_ms, r.util_compute_pct]) }],
      rightMem,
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
        if (!frozen) {
          renderDag(snap.extras);
          renderKpis(snap);
        }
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
