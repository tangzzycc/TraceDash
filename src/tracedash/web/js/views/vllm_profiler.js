import { apiJson, streamSsePost } from "../api.js";
import {
  disposeChartsIn,
  escapeHtml,
  initChart,
  resizeChart,
  setBarOption,
  setCategoryBarOption,
} from "../charts.js";
import { getLang, t } from "../i18n.js";
import { openTraceInPerfetto } from "../perfetto.js";
import { CATEGORY_COLORS, TraceTimelineViewer } from "../timeline.js";

export async function mountVllmProfiler(root, ctx) {
  const inst = ctx.instance;
  if (!inst) {
    root.innerHTML = `<div class="empty-state">${escapeHtml(t("prof_empty"))}</div>`;
    return { destroy() {} };
  }

  const draftKey = `vllm_prof_${inst.id}`;
  const draft = ctx.drafts?.[draftKey] || {};

  let models = inst.latest_metrics?.models || [];
  try {
    const h = await apiJson(`/api/instances/${encodeURIComponent(inst.id)}/health`);
    if (h.models?.length) models = h.models;
  } catch {
    /* ignore */
  }
  const defaultModel = draft.model ?? models[0] ?? "";
  const defaultPrompt = draft.prompt ?? t("prof_default_prompt");
  const defaultMaxTokens = draft.max_tokens ?? 32;
  const defaultMode = draft.mode ?? "live_window";

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("prof_title"))} · ${escapeHtml(inst.name)}</h1>
        <div id="prof-loaded-meta" class="page-sub">${escapeHtml(t("prof_sub"))}</div>
      </div>
      <div class="btn-row">
        <div id="prof-history-bar" class="history-pills"></div>
        <button id="btn-toggle-capture" class="btn btn-primary btn-xs">${escapeHtml(t("prof_new_capture"))}</button>
      </div>
    </div>

    <div id="capture-card" class="card">
      <form id="prof-form" class="control-bar">
        <label class="field">
          <span>${escapeHtml(t("prof_model"))}</span>
          <input type="text" name="model" value="${escapeHtml(defaultModel)}" required />
        </label>
        <label class="field">
          <span>${escapeHtml(t("prof_prompt"))}</span>
          <input type="text" name="prompt" value="${escapeHtml(defaultPrompt)}" required />
        </label>
        <label class="field">
          <span>${escapeHtml(t("prof_max_tokens"))}</span>
          <input type="number" name="max_tokens" value="${escapeHtml(defaultMaxTokens)}" min="1" max="1024" />
        </label>
        <label class="field">
          <span>${escapeHtml(t("prof_mode"))}</span>
          <select name="mode">
            <option value="live_window" ${defaultMode === "live_window" ? "selected" : ""}>${escapeHtml(t("prof_mode_live"))}</option>
            <option value="isolated" ${defaultMode === "isolated" ? "selected" : ""}>${escapeHtml(t("prof_mode_isolated"))}</option>
          </select>
        </label>
        <div class="btn-row">
          <button type="button" id="btn-stream-only" class="btn btn-secondary">${escapeHtml(t("prof_btn_stream"))}</button>
          <button type="submit" id="btn-profile-run" class="btn btn-primary">${escapeHtml(t("prof_btn_capture"))}</button>
        </div>
      </form>
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <span id="prof-status" class="muted" style="font-size:12px;">${escapeHtml(t("prof_ready"))}</span>
        <div id="req-badges" class="btn-row"></div>
      </div>
    </div>

    <div id="timeline-mount"></div>

    <div id="details-section" style="display:none; flex-direction:column; gap:12px;">
      <div class="card">
        <div class="card-header">
          <div class="tabs">
            <button class="tab-btn active" data-tab="kernels">${escapeHtml(t("prof_tab_kernels"))}</button>
            <button class="tab-btn" data-tab="operators">${escapeHtml(t("prof_tab_ops"))}</button>
            <button class="tab-btn" data-tab="gaps">${escapeHtml(t("prof_tab_gaps"))}</button>
            <button class="tab-btn" data-tab="breakdown">${escapeHtml(t("tab_breakdown"))}</button>
            <button class="tab-btn" data-tab="output">${escapeHtml(t("tab_output"))}</button>
          </div>
          <div id="raw-actions" class="btn-row"></div>
        </div>
        <div id="analysis-table" class="table-wrap"></div>
        <div id="panel-breakdown" style="display:none;">
          <div id="chart-cat-bar" class="chart-box-tall"></div>
        </div>
        <div id="panel-output" style="display:none; flex-direction:column; gap:10px;">
          <div id="req-output" class="output-box"></div>
          <div id="chart-itl" class="chart-box-sm"></div>
        </div>
      </div>

      <div id="analysis-kpis" class="kpi-grid-4"></div>
    </div>
  `;

  const statusEl = root.querySelector("#prof-status");
  const loadedMetaEl = root.querySelector("#prof-loaded-meta");
  const badgesEl = root.querySelector("#req-badges");
  const captureCard = root.querySelector("#capture-card");
  const toggleCaptureBtn = root.querySelector("#btn-toggle-capture");
  const outEl = root.querySelector("#req-output");
  const timelineMount = root.querySelector("#timeline-mount");
  const detailsSection = root.querySelector("#details-section");
  const tablePanel = root.querySelector("#analysis-table");
  const breakdownPanel = root.querySelector("#panel-breakdown");
  const outputPanel = root.querySelector("#panel-output");
  const form = root.querySelector("#prof-form");

  // Save draft in memory on every input change so language switch never wipes user text
  const saveDraft = () => {
    if (!ctx.drafts) return;
    const fd = new FormData(form);
    ctx.drafts[draftKey] = {
      model: String(fd.get("model") || ""),
      prompt: String(fd.get("prompt") || ""),
      max_tokens: Number(fd.get("max_tokens") || 32),
      mode: String(fd.get("mode") || "live_window"),
    };
  };
  form.addEventListener("input", saveDraft);
  form.addEventListener("change", saveDraft);

  function setCaptureVisible(show) {
    captureCard.style.display = show ? "flex" : "none";
    toggleCaptureBtn.textContent = show ? t("prof_close_form") : t("prof_new_capture");
  }
  toggleCaptureBtn.addEventListener("click", () => {
    setCaptureVisible(captureCard.style.display === "none");
  });

  let itlChart = null;
  let catChart = null;
  let activeProfile = null;
  let lastRequestMetrics = null;
  let timelineViewer = null;
  let activeTab = "kernels";

  function renderRequestBadges(rm) {
    lastRequestMetrics = rm || null;
    if (!rm || (!rm.output_text && !(rm.itl_ms && rm.itl_ms.length))) {
      badgesEl.innerHTML = "";
      outEl.textContent = "";
      return;
    }
    badgesEl.innerHTML = `
      <span class="badge">TTFT ${rm.ttft_ms ?? "—"} ms</span>
      <span class="badge badge-green">${rm.tok_per_s ?? "—"} tok/s</span>
      <span class="badge badge-amber">${rm.output_tokens} tok · E2E ${rm.e2e_ms} ms</span>
    `;
    outEl.textContent = rm.output_text || "";
    if (activeTab === "output") {
      if (!itlChart) itlChart = initChart(root.querySelector("#chart-itl"));
      const decodeSpeeds = (rm.itl_ms || []).map((ms) => (ms > 0 ? +(1000 / ms).toFixed(1) : 0));
      setBarOption(itlChart, decodeSpeeds.map((_, i) => `#${i + 2}`), decodeSpeeds, " tok/s", "#34d399");
      resizeChart(itlChart);
    }
  }

  function renderBreakdownChart(rep) {
    if (!rep) return;
    if (!catChart) catChart = initChart(root.querySelector("#chart-cat-bar"));
    const hasGpu = rep.gpu_event_count > 0;
    if (hasGpu && rep.categories.length) {
      setCategoryBarOption(catChart, rep.categories, CATEGORY_COLORS);
    } else {
      const topCpuCats = rep.top_operators.slice(0, 8).map((o) => ({
        category: o.name.replace(/^(vllm::|aten::|_rocm_C::)/, ""),
        total_ms: o.self_cpu_ms,
        pct_of_gpu_busy: rep.trace_span_ms > 0 ? (100 * o.self_cpu_ms) / rep.trace_span_ms : 0,
      }));
      setCategoryBarOption(catChart, topCpuCats, CATEGORY_COLORS);
    }
    resizeChart(catChart);
  }

  function renderActiveTab() {
    const rep = activeProfile?.analysis;
    tablePanel.style.display = activeTab === "breakdown" || activeTab === "output" ? "none" : "block";
    breakdownPanel.style.display = activeTab === "breakdown" ? "block" : "none";
    outputPanel.style.display = activeTab === "output" ? "flex" : "none";

    if (activeTab === "breakdown") {
      requestAnimationFrame(() => renderBreakdownChart(rep));
      return;
    }
    if (activeTab === "output") {
      requestAnimationFrame(() => renderRequestBadges(lastRequestMetrics));
      return;
    }
    if (!rep) return;

    if (activeTab === "kernels") {
      tablePanel.innerHTML = rep.top_kernels.length
        ? `<table>
            <thead><tr>
              <th>${escapeHtml(t("col_kernel"))}</th>
              <th>${escapeHtml(t("col_category"))}</th>
              <th>${escapeHtml(t("col_backend"))}</th>
              <th class="num">${escapeHtml(t("col_calls"))}</th>
              <th class="num">${escapeHtml(t("col_total_ms"))}</th>
              <th class="num">${escapeHtml(t("col_pct_gpu"))}</th>
              <th class="num">${escapeHtml(t("col_avg_us"))}</th>
            </tr></thead>
            <tbody>
              ${rep.top_kernels
                .map(
                  (k) => `<tr class="clickable" data-focus-name="${escapeHtml(k.name)}">
                    <td class="mono">${escapeHtml(k.name)}</td>
                    <td><span class="badge">${escapeHtml(k.category)}</span></td>
                    <td class="mono muted">${escapeHtml(k.backend || "—")}</td>
                    <td class="num">${k.count}</td>
                    <td class="num">${k.total_ms.toFixed(3)}</td>
                    <td class="num">${k.pct_of_gpu_busy.toFixed(1)}%</td>
                    <td class="num">${k.avg_us.toFixed(1)}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>`
        : `<div class="muted" style="padding:14px;">${escapeHtml(t("prof_no_kernels"))}</div>`;
    } else if (activeTab === "operators") {
      tablePanel.innerHTML = `
        <table>
          <thead><tr>
            <th>${escapeHtml(t("col_op"))}</th>
            <th>${escapeHtml(t("col_shapes"))}</th>
            <th class="num">${escapeHtml(t("col_calls"))}</th>
            <th class="num">${escapeHtml(t("col_self_cpu"))}</th>
            <th class="num">${escapeHtml(t("col_incl_cpu"))}</th>
            <th class="num">${escapeHtml(t("col_gpu_ms"))}</th>
            <th class="num">${escapeHtml(t("col_pct_gpu"))}</th>
          </tr></thead>
          <tbody>
            ${rep.top_operators
              .map(
                (o) => `<tr class="clickable" data-focus-name="${escapeHtml(o.name)}">
                  <td class="mono">${escapeHtml(o.name)}</td>
                  <td class="mono muted">${escapeHtml(o.input_dims_sample)}</td>
                  <td class="num">${o.count}</td>
                  <td class="num">${o.self_cpu_ms.toFixed(3)}</td>
                  <td class="num muted">${(o.inclusive_cpu_ms ?? o.self_cpu_ms).toFixed(3)}</td>
                  <td class="num">${o.gpu_ms.toFixed(3)}</td>
                  <td class="num">${o.pct_of_gpu_busy.toFixed(1)}%</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
    } else {
      tablePanel.innerHTML = rep.top_idle_gaps.length
        ? `<table>
            <thead><tr>
              <th class="num">${escapeHtml(t("col_start_ms"))}</th>
              <th class="num">${escapeHtml(t("col_gap_ms"))}</th>
              <th>${escapeHtml(t("col_prev_next"))}</th>
              <th>${escapeHtml(t("col_cpu_ctx"))}</th>
            </tr></thead>
            <tbody>
              ${rep.top_idle_gaps
                .map(
                  (g) => `<tr class="clickable" data-gap-start="${g.start_ms_rel * 1000}" data-gap-dur="${g.duration_ms * 1000}">
                    <td class="num">+${g.start_ms_rel.toFixed(2)}</td>
                    <td class="num"><span class="badge badge-red">${g.duration_ms.toFixed(2)}</span></td>
                    <td class="mono">${escapeHtml(g.prev_kernel)} <span class="muted">→</span> ${escapeHtml(g.next_kernel)}</td>
                    <td class="mono muted">${g.cpu_context.map((c) => escapeHtml(c)).join("<br/>") || "—"}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>`
        : `<div class="muted" style="padding:14px;">${escapeHtml(t("prof_no_gaps"))}</div>`;
    }

    tablePanel.querySelectorAll("[data-focus-name]").forEach((row) => {
      row.addEventListener("click", () => {
        if (timelineViewer) timelineViewer.focusByName(row.dataset.focusName);
      });
    });
    tablePanel.querySelectorAll("[data-gap-start]").forEach((row) => {
      row.addEventListener("click", () => {
        if (timelineViewer) {
          timelineViewer.focusRange(Number(row.dataset.gapStart), Number(row.dataset.gapDur));
        }
      });
    });
  }

  async function openProfile(profileId, artifactId = null) {
    statusEl.textContent = `${t("prof_loading")} ${profileId}…`;
    const qs = artifactId ? `?artifact_id=${encodeURIComponent(artifactId)}` : "";
    const [detail, tlData] = await Promise.all([
      apiJson(`/api/profiles/${encodeURIComponent(profileId)}${qs}`),
      apiJson(`/api/profiles/${encodeURIComponent(profileId)}/timeline${qs}`),
    ]);
    activeProfile = detail;
    if (timelineViewer) timelineViewer.destroy();
    timelineViewer = new TraceTimelineViewer(timelineMount, tlData);

    // Collapse capture form when inspecting history and show the run's true metadata
    setCaptureVisible(false);
    loadedMetaEl.innerHTML = `<span class="mono">${escapeHtml(detail.profile_id)}</span> · <span class="badge">${escapeHtml(detail.mode)}</span> · ${escapeHtml(detail.prompt_preview || detail.analysis?.trace_file || "")}`;

    const rep = detail.analysis;
    detailsSection.style.display = "flex";
    renderRequestBadges(detail.request_metrics);

    if (rep) {
      const hasGpu = rep.gpu_event_count > 0;
      const syncPerTok =
        detail.request_metrics?.output_tokens > 0
          ? `${(rep.sync_call_count / detail.request_metrics.output_tokens).toFixed(2)}/tok`
          : `${rep.sync_call_count} total`;

      root.querySelector("#analysis-kpis").innerHTML = `
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(hasGpu ? t("prof_kpi_gpu_active") : t("prof_kpi_span"))}</div>
          <div class="kpi-value" style="color:${hasGpu ? "var(--green)" : "var(--accent)"};">${hasGpu ? `${rep.gpu_active_pct.toFixed(1)}%` : `${rep.trace_span_ms.toFixed(1)} ms`}</div>
          <div class="kpi-sub">${escapeHtml(hasGpu ? `${t("prof_kpi_idle_bubble")}: ${rep.gpu_idle_pct.toFixed(1)}% · GPU span ${(rep.gpu_span_ms || rep.trace_span_ms).toFixed(1)} ms` : t("cpu_only_na"))}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(hasGpu ? t("prof_kpi_gpu_busy") : t("prof_kpi_cpu_ops"))}</div>
          <div class="kpi-value">${hasGpu ? `${rep.gpu_busy_union_ms.toFixed(2)} ms` : rep.cpu_op_count.toLocaleString()}</div>
          <div class="kpi-sub">${escapeHtml(t("prof_kpi_span_sub"))}: ${rep.trace_span_ms.toFixed(2)} ms</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("prof_kpi_kernels"))}</div>
          <div class="kpi-value">${rep.gpu_event_count.toLocaleString()}</div>
          <div class="kpi-sub">${escapeHtml(t("prof_kpi_syncs"))}: ${escapeHtml(syncPerTok)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("prof_kpi_hotspot"))}</div>
          <div class="kpi-value" style="font-size:14px;">${escapeHtml((hasGpu ? rep.top_kernels[0]?.name : rep.top_operators[0]?.name) || "—")}</div>
          <div class="kpi-sub">${hasGpu && rep.top_kernels[0] ? `${rep.top_kernels[0].total_ms} ms (${rep.top_kernels[0].pct_of_gpu_busy}%)` : rep.top_operators[0] ? `${rep.top_operators[0].self_cpu_ms} ms (${rep.top_operators[0].count} ${t("prof_kpi_calls")})` : ""}</div>
        </div>
      `;

      const selArtId = detail.selected_artifact_id || detail.primary_artifact_id || detail.artifacts?.[0]?.artifact_id || rep.trace_file;
      const rawUrl = `/api/profiles/${encodeURIComponent(detail.profile_id)}/raw/${encodeURIComponent(selArtId)}`;
      root.querySelector("#raw-actions").innerHTML = `
        <a class="btn btn-secondary btn-xs" href="${rawUrl}" download>${escapeHtml(t("prof_btn_download"))}</a>
        <button id="btn-ext-perfetto" class="btn btn-secondary btn-xs">${escapeHtml(t("prof_btn_perfetto"))}</button>
      `;
      root.querySelector("#btn-ext-perfetto").addEventListener("click", () => {
        openTraceInPerfetto(rawUrl, `TraceDash ${detail.profile_id}`, rep.trace_file).catch((err) => {
          statusEl.textContent = err.message;
        });
      });

      activeTab = hasGpu ? "kernels" : "operators";
      root.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === activeTab));
      renderActiveTab();
    }
    statusEl.textContent = `${t("prof_loaded")} ${profileId}。`;
  }

  function formatHistoryPill(r) {
    const isImport = r.mode === "imported";
    const tag = isImport ? (getLang() === "zh" ? "导入" : "Import") : getLang() === "zh" ? "在线" : "Live";
    const tagCls = isImport ? "pill-tag-import" : "pill-tag-live";
    const rawLabel = (r.prompt_preview || r.profile_id).trim();
    const shortLabel = rawLabel.length > 20 ? `${rawLabel.slice(0, 19)}…` : rawLabel;
    const ms = r.analysis ? `${Math.round(r.analysis.gpu_busy_union_ms || r.analysis.trace_span_ms)}ms` : "";
    const tip = `${r.profile_id} (${r.mode})\n${rawLabel}`;
    return `<button class="history-pill ${activeProfile?.profile_id === r.profile_id ? "active" : ""}" data-pid="${escapeHtml(r.profile_id)}" title="${escapeHtml(tip)}">
      <span class="pill-tag ${tagCls}">${escapeHtml(tag)}</span>
      <span>${escapeHtml(shortLabel)}</span>
      ${ms ? `<span class="muted">${escapeHtml(ms)}</span>` : ""}
    </button>`;
  }

  async function refreshHistory(autoLoadLatest = false) {
    const runs = (
      await apiJson(`/api/profiles?limit=12&instance_id=${encodeURIComponent(inst.id)}`)
    ).filter((r) => r.status === "completed" && r.analysis);
    const bar = root.querySelector("#prof-history-bar");
    const prefix = runs.length
      ? `<span class="history-prefix">${escapeHtml(getLang() === "zh" ? "历史 Trace：" : "Recent:")}</span>`
      : "";
    bar.innerHTML = prefix + runs.slice(0, 5).map(formatHistoryPill).join("");
    bar.querySelectorAll("[data-pid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        bar.querySelectorAll(".history-pill").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        openProfile(btn.dataset.pid).catch((err) => (statusEl.textContent = err.message));
      });
    });
    if (autoLoadLatest && runs.length && !activeProfile) {
      await openProfile(runs[0].profile_id);
      bar.querySelector(`[data-pid="${runs[0].profile_id}"]`)?.classList.add("active");
    } else if (!runs.length) {
      setCaptureVisible(true);
      statusEl.textContent = t("prof_empty_instance");
    }
  }

  root.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      root.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeTab = btn.dataset.tab;
      renderActiveTab();
    });
  });

  const btnStream = root.querySelector("#btn-stream-only");
  const btnProfile = root.querySelector("#btn-profile-run");

  btnStream.addEventListener("click", async () => {
    const fd = new FormData(form);
    detailsSection.style.display = "flex";
    activeTab = "output";
    root.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === "output"));
    renderActiveTab();
    outEl.textContent = "";
    statusEl.textContent = t("prof_streaming");
    btnStream.disabled = btnProfile.disabled = true;
    try {
      await streamSsePost(
        `/api/instances/${encodeURIComponent(inst.id)}/chat/stream`,
        {
          model: String(fd.get("model") || "").trim(),
          messages: [{ role: "user", content: String(fd.get("prompt") || "") }],
          max_tokens: Number(fd.get("max_tokens") || 32),
          temperature: 0.0,
        },
        {
          onToken(d) {
            outEl.textContent += d.text;
          },
          onSummary(s) {
            renderRequestBadges(s);
            statusEl.textContent = `${s.output_tokens} tokens · ${s.e2e_ms} ms (${s.tok_per_s} tok/s)`;
          },
          onError(e) {
            statusEl.textContent = `Error: ${e.message}`;
          },
        }
      );
    } catch (err) {
      statusEl.textContent = `${err.message}`;
    } finally {
      btnStream.disabled = btnProfile.disabled = false;
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    btnStream.disabled = btnProfile.disabled = true;
    statusEl.textContent = t("prof_capturing");
    try {
      const rec = await apiJson("/api/profiles/run", {
        method: "POST",
        body: JSON.stringify({
          instance_id: inst.id,
          model: String(fd.get("model") || "").trim(),
          messages: [{ role: "user", content: String(fd.get("prompt") || "") }],
          max_tokens: Number(fd.get("max_tokens") || 32),
          temperature: 0.0,
          mode: String(fd.get("mode") || "live_window"),
          max_iterations: 48,
        }),
      });
      await openProfile(rec.profile_id);
      await refreshHistory(false);
      statusEl.textContent = `${t("prof_captured")} (${rec.profile_id})`;
    } catch (err) {
      statusEl.textContent = `${err.message}`;
    } finally {
      btnStream.disabled = btnProfile.disabled = false;
    }
  });

  await refreshHistory(true);
  return {
    onThemeChange() {
      if (timelineViewer) timelineViewer.render();
      if (activeTab === "breakdown" && activeProfile?.analysis) renderBreakdownChart(activeProfile.analysis);
      if (activeTab === "output" && lastRequestMetrics) renderRequestBadges(lastRequestMetrics);
    },
    destroy() {
      if (timelineViewer) timelineViewer.destroy();
      disposeChartsIn(root);
    },
  };
}
