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

export async function mountOmniProfiler(root, ctx) {
  const inst = ctx.instance;
  if (!inst) {
    root.innerHTML = `<div class="empty-state">${escapeHtml(t("omni_empty"))}</div>`;
    return { destroy() {} };
  }

  const draftKey = `omni_prof_${inst.id}`;
  const draft = ctx.drafts?.[draftKey] || {};

  let models = inst.latest_metrics?.models || [];
  try {
    const h = await apiJson(`/api/instances/${encodeURIComponent(inst.id)}/health`);
    if (h.models?.length) models = h.models;
  } catch {
    /* ignore */
  }
  const defaultModel = draft.model ?? models[0] ?? "";
  // Never fabricate stages [0, 1, 2]; show only stages detected from real telemetry.
  const stageCandidates = (inst.latest_metrics?.extras?.stages || [])
    .map((s) => Number(s.stage))
    .filter((n) => Number.isFinite(n));
  const selectedStages = new Set(ctx.initialStages || draft.stages || []);

  const defaultKind =
    draft.request_kind ||
    ((inst.latest_metrics?.extras?.active_modalities || []).includes("diffusion")
      ? "image"
      : (inst.latest_metrics?.extras?.active_modalities || []).includes("audio")
      ? "speech"
      : "chat");
  const defaultPrompt = draft.prompt ?? t("prof_default_prompt");
  const defaultMode = draft.mode ?? "live_window";
  const defaultVoice = draft.voice ?? "Vivian";
  const defaultImgSize = draft.image_size ?? "512x512";
  const defaultSteps = draft.num_inference_steps ?? 8;
  const defaultMaxTok = draft.max_tokens ?? 32;

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("omni_prof_title"))} · ${escapeHtml(inst.name)}</h1>
        <div id="prof-loaded-meta" class="page-sub">${escapeHtml(t("omni_prof_sub"))}</div>
      </div>
      <div class="btn-row">
        <div id="prof-history-bar" class="history-pills"></div>
        <button id="btn-toggle-capture" class="btn btn-primary btn-xs">${escapeHtml(t("prof_new_capture"))}</button>
      </div>
    </div>

    <div id="capture-card" class="card">
      <form id="omni-prof-form" class="form-stack">
        <div class="control-bar">
          <label class="field">
            <span>${escapeHtml(t("omni_req_kind"))}</span>
            <select name="request_kind" id="sel-req-kind">
              <option value="chat" ${defaultKind === "chat" ? "selected" : ""}>${escapeHtml(t("omni_kind_chat"))}</option>
              <option value="speech" ${defaultKind === "speech" ? "selected" : ""}>${escapeHtml(t("omni_kind_speech"))}</option>
              <option value="image" ${defaultKind === "image" ? "selected" : ""}>${escapeHtml(t("omni_kind_image"))}</option>
            </select>
          </label>
          <label class="field">
            <span>${escapeHtml(t("prof_prompt"))}</span>
            <input type="text" name="prompt" value="${escapeHtml(defaultPrompt)}" required />
          </label>
          <label class="field">
            <span>${escapeHtml(t("prof_model"))}</span>
            <input type="text" name="model" value="${escapeHtml(defaultModel)}" required />
          </label>
          <label class="field">
            <span>${escapeHtml(t("prof_mode"))}</span>
            <select name="mode">
              <option value="live_window" ${defaultMode === "live_window" ? "selected" : ""}>${escapeHtml(t("prof_mode_live"))}</option>
              <option value="isolated" ${defaultMode === "isolated" ? "selected" : ""}>${escapeHtml(t("prof_mode_isolated"))}</option>
            </select>
          </label>
          <div class="btn-row">
            <button type="button" id="btn-omni-test" class="btn btn-secondary">${escapeHtml(t("omni_btn_test"))}</button>
            <button type="submit" id="btn-omni-profile" class="btn btn-primary">${escapeHtml(t("omni_btn_profile"))}</button>
          </div>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
          <div class="stage-check-row" id="stage-selector">
            <span class="muted" style="font-size:11.5px; font-weight:600;">${escapeHtml(t("omni_stages_lbl"))}:</span>
            <button type="button" class="stage-chip ${selectedStages.size === 0 ? "active" : ""}" data-stage="all">${escapeHtml(t("omni_stages_all"))}</button>
            ${stageCandidates
              .map(
                (st) =>
                  `<button type="button" class="stage-chip ${selectedStages.has(st) ? "active" : ""}" data-stage="${st}">Stage ${st}</button>`
              )
              .join("")}
          </div>

          <div id="extra-kind-fields" class="btn-row">
            <label class="field field-speech" style="display:${defaultKind === "speech" ? "flex" : "none"}; flex-direction:row; align-items:center; gap:6px;">
              <span>${escapeHtml(t("omni_voice"))}</span>
              <input type="text" name="voice" value="${escapeHtml(defaultVoice)}" style="width:110px; padding:4px 8px;" />
            </label>
            <label class="field field-image" style="display:${defaultKind === "image" ? "flex" : "none"}; flex-direction:row; align-items:center; gap:6px;">
              <span>${escapeHtml(t("omni_img_size"))}</span>
              <input type="text" name="image_size" value="${escapeHtml(defaultImgSize)}" style="width:92px; padding:4px 8px;" />
            </label>
            <label class="field field-image" style="display:${defaultKind === "image" ? "flex" : "none"}; flex-direction:row; align-items:center; gap:6px;">
              <span>${escapeHtml(t("omni_diff_steps"))}</span>
              <input type="number" name="num_inference_steps" value="${escapeHtml(defaultSteps)}" min="1" max="100" style="width:72px; padding:4px 8px;" />
            </label>
            <label class="field field-chat" style="display:${defaultKind === "chat" ? "flex" : "none"}; flex-direction:row; align-items:center; gap:6px;">
              <span>${escapeHtml(t("prof_max_tokens"))}</span>
              <input type="number" name="max_tokens" value="${escapeHtml(defaultMaxTok)}" min="1" max="1024" style="width:74px; padding:4px 8px;" />
            </label>
          </div>
        </div>
      </form>

      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <span id="prof-status" class="muted" style="font-size:12px;">${escapeHtml(t("prof_ready"))}</span>
        <div id="req-badges" class="btn-row"></div>
      </div>
    </div>

    <div id="stage-files-bar" class="history-pills" style="display:none;"></div>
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
          <div id="media-preview" class="omni-media-preview"></div>
          <div id="chart-itl" class="chart-box-sm" style="display:none;"></div>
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
  const stageFilesBar = root.querySelector("#stage-files-bar");
  const timelineMount = root.querySelector("#timeline-mount");
  const detailsSection = root.querySelector("#details-section");
  const tablePanel = root.querySelector("#analysis-table");
  const breakdownPanel = root.querySelector("#panel-breakdown");
  const outputPanel = root.querySelector("#panel-output");
  const mediaPreviewEl = root.querySelector("#media-preview");
  const itlEl = root.querySelector("#chart-itl");
  const form = root.querySelector("#omni-prof-form");

  const saveDraft = () => {
    if (!ctx.drafts) return;
    const fd = new FormData(form);
    ctx.drafts[draftKey] = {
      request_kind: String(fd.get("request_kind") || "chat"),
      prompt: String(fd.get("prompt") || ""),
      model: String(fd.get("model") || ""),
      mode: String(fd.get("mode") || "live_window"),
      voice: String(fd.get("voice") || "Vivian"),
      image_size: String(fd.get("image_size") || "512x512"),
      num_inference_steps: Number(fd.get("num_inference_steps") || 8),
      max_tokens: Number(fd.get("max_tokens") || 32),
      stages: Array.from(selectedStages),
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

  let catChart = null;
  let itlChart = null;
  let activeProfile = null;
  let activeArtifactId = null;
  let lastRequestMetrics = null;
  let timelineViewer = null;
  let activeTab = "kernels";

  const reqKindSel = root.querySelector("#sel-req-kind");
  reqKindSel.addEventListener("change", () => {
    const k = reqKindSel.value;
    root.querySelectorAll(".field-chat").forEach((el) => (el.style.display = k === "chat" ? "flex" : "none"));
    root.querySelectorAll(".field-speech").forEach((el) => (el.style.display = k === "speech" ? "flex" : "none"));
    root.querySelectorAll(".field-image").forEach((el) => (el.style.display = k === "image" ? "flex" : "none"));
    saveDraft();
  });

  root.querySelectorAll("#stage-selector .stage-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const val = chip.dataset.stage;
      if (val === "all") selectedStages.clear();
      else {
        const num = Number(val);
        if (selectedStages.has(num)) selectedStages.delete(num);
        else selectedStages.add(num);
      }
      root.querySelectorAll("#stage-selector .stage-chip").forEach((c) => {
        if (c.dataset.stage === "all") c.classList.toggle("active", selectedStages.size === 0);
        else c.classList.toggle("active", selectedStages.has(Number(c.dataset.stage)));
      });
      saveDraft();
    });
  });

  function renderRequestResult(rm) {
    lastRequestMetrics = rm || null;
    if (!rm) {
      badgesEl.innerHTML = "";
      mediaPreviewEl.innerHTML = `<div class="muted">${escapeHtml(t("diag_tip_body"))}</div>`;
      itlEl.style.display = "none";
      return;
    }

    if (rm.modality === "audio") {
      const rtfCls = rm.audio_rtf != null && rm.audio_rtf >= 1.0 ? "badge-red" : "badge-green";
      badgesEl.innerHTML = `
        <span class="badge">Audio TTFP ${rm.ttft_ms ?? "—"} ms</span>
        <span class="badge ${rtfCls}">RTF ${rm.audio_rtf ?? "—"}</span>
        <span class="badge badge-amber">Dur ${rm.audio_duration_s ?? "—"} s · E2E ${rm.e2e_ms} ms</span>
      `;
      mediaPreviewEl.innerHTML = rm.media_base64
        ? `<audio controls src="data:${escapeHtml(rm.media_mime || "audio/wav")};base64,${rm.media_base64}"></audio>
           <div class="diag-item"><span class="diag-item-lbl">Audio TTFP / Duration / RTF</span><span class="diag-item-val">${rm.ttft_ms ?? "—"} ms · ${rm.audio_duration_s ?? "—"} s · RTF ${rm.audio_rtf ?? "—"}</span></div>`
        : `<div class="diag-item"><span class="diag-item-lbl">Speech Response</span><span class="diag-item-val">${rm.audio_bytes || 0} bytes · E2E ${rm.e2e_ms} ms</span></div>`;
      itlEl.style.display = "none";
      return;
    }

    if (rm.modality === "image") {
      badgesEl.innerHTML = `<span class="badge badge-amber">Image E2E ${rm.e2e_ms} ms</span>`;
      mediaPreviewEl.innerHTML = rm.media_base64
        ? `<img src="data:${escapeHtml(rm.media_mime || "image/png")};base64,${rm.media_base64}" alt="Generated output" />`
        : `<div class="muted">Image generated in ${rm.e2e_ms} ms.</div>`;
      itlEl.style.display = "none";
      return;
    }

    badgesEl.innerHTML = `
      <span class="badge">TTFT ${rm.ttft_ms ?? "—"} ms</span>
      <span class="badge badge-green">${rm.tok_per_s ?? "—"} tok/s</span>
      <span class="badge badge-amber">${rm.output_tokens} tok · E2E ${rm.e2e_ms} ms</span>
    `;
    mediaPreviewEl.innerHTML = `<div class="output-box">${escapeHtml(rm.output_text || "")}</div>`;
    if (activeTab === "output" && rm.itl_ms?.length) {
      itlEl.style.display = "block";
      if (!itlChart) itlChart = initChart(itlEl);
      const speeds = rm.itl_ms.map((ms) => (ms > 0 ? +(1000 / ms).toFixed(1) : 0));
      setBarOption(itlChart, speeds.map((_, i) => `#${i + 2}`), speeds, " tok/s", "#34d399");
      resizeChart(itlChart);
    } else {
      itlEl.style.display = "none";
    }
  }

  function renderBreakdown(rep) {
    if (!rep) return;
    if (!catChart) catChart = initChart(root.querySelector("#chart-cat-bar"));
    if (rep.gpu_event_count > 0 && rep.categories.length) {
      setCategoryBarOption(catChart, rep.categories, CATEGORY_COLORS);
    } else {
      const topCpu = rep.top_operators.slice(0, 8).map((o) => ({
        category: o.name.replace(/^(vllm::|aten::|_rocm_C::)/, ""),
        total_ms: o.self_cpu_ms,
        pct_of_gpu_busy: rep.trace_span_ms > 0 ? (100 * o.self_cpu_ms) / rep.trace_span_ms : 0,
      }));
      setCategoryBarOption(catChart, topCpu, CATEGORY_COLORS);
    }
    resizeChart(catChart);
  }

  function renderActiveTab() {
    const rep = activeProfile?.analysis;
    tablePanel.style.display = activeTab === "breakdown" || activeTab === "output" ? "none" : "block";
    breakdownPanel.style.display = activeTab === "breakdown" ? "block" : "none";
    outputPanel.style.display = activeTab === "output" ? "flex" : "none";

    if (activeTab === "breakdown") {
      requestAnimationFrame(() => renderBreakdown(rep));
      return;
    }
    if (activeTab === "output") {
      requestAnimationFrame(() => renderRequestResult(lastRequestMetrics));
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
      row.addEventListener("click", () => timelineViewer && timelineViewer.focusByName(row.dataset.focusName));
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
    activeArtifactId = detail.selected_artifact_id || detail.primary_artifact_id || detail.artifacts?.[0]?.artifact_id || null;

    if (timelineViewer) timelineViewer.destroy();
    timelineViewer = new TraceTimelineViewer(timelineMount, tlData);

    setCaptureVisible(false);
    loadedMetaEl.innerHTML = `<span class="mono">${escapeHtml(detail.profile_id)}</span> · <span class="badge">${escapeHtml(detail.mode)}</span> · ${escapeHtml(detail.prompt_preview || tlData.artifact_label || "")}`;

    // Multi-stage artifact switcher using deterministic artifact_id
    const arts = detail.artifacts || [];
    if (arts.length > 1) {
      stageFilesBar.style.display = "flex";
      stageFilesBar.innerHTML =
        `<span class="history-prefix">${escapeHtml(t("omni_trace_files"))}</span>` +
        arts
          .map(
            (a) =>
              `<button class="history-pill ${a.artifact_id === activeArtifactId ? "active" : ""}" data-art-id="${escapeHtml(a.artifact_id)}" title="${escapeHtml(a.rel_path)}">${escapeHtml(a.label)} <span class="muted">(${(a.size_bytes / 1024).toFixed(0)}KB)</span></button>`
          )
          .join("");
      stageFilesBar.querySelectorAll("[data-art-id]").forEach((btn) => {
        btn.addEventListener("click", () => openProfile(profileId, btn.dataset.artId));
      });
    } else {
      stageFilesBar.style.display = "none";
    }

    detailsSection.style.display = "flex";
    renderRequestResult(detail.request_metrics);

    const rep = detail.analysis;
    if (rep) {
      const hasGpu = rep.gpu_event_count > 0;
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
          <div class="kpi-sub">${escapeHtml(t("prof_kpi_syncs"))}: ${rep.sync_call_count}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(t("prof_kpi_hotspot"))}</div>
          <div class="kpi-value" style="font-size:13.5px;">${escapeHtml((hasGpu ? rep.top_kernels[0]?.name : rep.top_operators[0]?.name) || "—")}</div>
          <div class="kpi-sub">${hasGpu && rep.top_kernels[0] ? `${rep.top_kernels[0].total_ms} ms (${rep.top_kernels[0].pct_of_gpu_busy}%)` : rep.top_operators[0] ? `${rep.top_operators[0].self_cpu_ms} ms` : ""}</div>
        </div>
      `;

      const dlRef = activeArtifactId || rep.trace_file;
      const rawUrl = `/api/profiles/${encodeURIComponent(detail.profile_id)}/raw/${encodeURIComponent(dlRef)}`;
      root.querySelector("#raw-actions").innerHTML = `
        <a class="btn btn-secondary btn-xs" href="${rawUrl}" download>${escapeHtml(t("prof_btn_download"))}</a>
        <button id="btn-ext-perfetto" class="btn btn-secondary btn-xs">${escapeHtml(t("prof_btn_perfetto"))}</button>
      `;
      root.querySelector("#btn-ext-perfetto").addEventListener("click", () => {
        openTraceInPerfetto(rawUrl, `TraceDash Omni ${detail.profile_id}`, rep.trace_file).catch((err) => {
          statusEl.textContent = err.message;
        });
      });

      activeTab = hasGpu ? "kernels" : "operators";
      root.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === activeTab));
      renderActiveTab();
    }
    statusEl.textContent = `${t("prof_loaded")} ${profileId}。`;
  }

  async function refreshHistory(autoLoad = false) {
    const runs = (
      await apiJson(`/api/profiles?limit=12&instance_id=${encodeURIComponent(inst.id)}`)
    ).filter((r) => r.status === "completed" && r.analysis);
    const bar = root.querySelector("#prof-history-bar");
    const prefix = runs.length
      ? `<span class="history-prefix">${escapeHtml(getLang() === "zh" ? "历史 Trace：" : "Recent:")}</span>`
      : "";
    bar.innerHTML =
      prefix +
      runs
        .slice(0, 5)
        .map((r) => {
          const isImp = r.mode === "imported";
          const tag = isImp ? (getLang() === "zh" ? "导入" : "Import") : getLang() === "zh" ? "在线" : "Live";
          const raw = (r.prompt_preview || r.profile_id).trim();
          const shortLbl = raw.length > 20 ? `${raw.slice(0, 19)}…` : raw;
          return `<button class="history-pill ${activeProfile?.profile_id === r.profile_id ? "active" : ""}" data-pid="${escapeHtml(r.profile_id)}" title="${escapeHtml(raw)}">
            <span class="pill-tag ${isImp ? "pill-tag-import" : "pill-tag-live"}">${escapeHtml(tag)}</span>
            <span>${escapeHtml(shortLbl)}</span>
          </button>`;
        })
        .join("");
    bar.querySelectorAll("[data-pid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        bar.querySelectorAll(".history-pill").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        openProfile(btn.dataset.pid).catch((err) => (statusEl.textContent = err.message));
      });
    });
    if (autoLoad && runs.length && !activeProfile) {
      await openProfile(runs[0].profile_id);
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

  const btnTest = root.querySelector("#btn-omni-test");
  const btnProf = root.querySelector("#btn-omni-profile");

  btnTest.addEventListener("click", async () => {
    const fd = new FormData(form);
    const kind = String(fd.get("request_kind") || "chat");
    const model = String(fd.get("model") || "").trim();
    const prompt = String(fd.get("prompt") || "");
    detailsSection.style.display = "flex";
    activeTab = "output";
    root.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === "output"));
    renderActiveTab();
    btnTest.disabled = btnProf.disabled = true;
    statusEl.textContent = t("prof_streaming");
    try {
      if (kind === "chat") {
        let outText = "";
        mediaPreviewEl.innerHTML = `<div class="output-box" id="live-stream-out"></div>`;
        await streamSsePost(
          `/api/instances/${encodeURIComponent(inst.id)}/chat/stream`,
          {
            model,
            messages: [{ role: "user", content: prompt }],
            max_tokens: Number(fd.get("max_tokens") || 32),
            temperature: 0.0,
          },
          {
            onToken(d) {
              outText += d.text;
              const box = root.querySelector("#live-stream-out");
              if (box) box.textContent = outText;
            },
            onSummary(s) {
              renderRequestResult(s);
              statusEl.textContent = `${s.output_tokens} tok · ${s.e2e_ms} ms (${s.tok_per_s} tok/s)`;
            },
            onError(e) {
              statusEl.textContent = e.message;
            },
          }
        );
      } else {
        const res = await apiJson(`/api/instances/${encodeURIComponent(inst.id)}/omni/diagnose`, {
          method: "POST",
          body: JSON.stringify({
            request_kind: kind,
            model,
            prompt,
            voice: String(fd.get("voice") || "Vivian"),
            response_format: "wav",
            image_size: String(fd.get("image_size") || "512x512"),
            num_inference_steps: Number(fd.get("num_inference_steps") || 8),
          }),
        });
        renderRequestResult(res);
        statusEl.textContent = `${kind} completed in ${res.e2e_ms} ms`;
      }
    } catch (err) {
      statusEl.textContent = err.message;
    } finally {
      btnTest.disabled = btnProf.disabled = false;
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const kind = String(fd.get("request_kind") || "chat");
    const prompt = String(fd.get("prompt") || "");
    const stages = selectedStages.size > 0 ? Array.from(selectedStages).sort((a, b) => a - b) : null;
    btnTest.disabled = btnProf.disabled = true;
    statusEl.textContent = t("prof_capturing");
    try {
      const rec = await apiJson("/api/profiles/run", {
        method: "POST",
        body: JSON.stringify({
          instance_id: inst.id,
          mode: String(fd.get("mode") || "live_window"),
          request_kind: kind,
          model: String(fd.get("model") || "").trim(),
          prompt,
          messages: kind === "chat" ? [{ role: "user", content: prompt }] : [],
          max_tokens: Number(fd.get("max_tokens") || 32),
          temperature: 0.0,
          voice: String(fd.get("voice") || "Vivian"),
          response_format: "wav",
          image_size: String(fd.get("image_size") || "512x512"),
          num_inference_steps: Number(fd.get("num_inference_steps") || 8),
          stages,
          max_iterations: 0,
        }),
      });
      await openProfile(rec.profile_id);
      await refreshHistory(false);
      statusEl.textContent = `${t("prof_captured")} (${rec.profile_id})`;
    } catch (err) {
      statusEl.textContent = err.message;
    } finally {
      btnTest.disabled = btnProf.disabled = false;
    }
  });

  await refreshHistory(true);
  return {
    onThemeChange() {
      if (timelineViewer) timelineViewer.render();
      if (activeTab === "breakdown" && activeProfile?.analysis) renderBreakdown(activeProfile.analysis);
      if (activeTab === "output" && lastRequestMetrics) renderRequestResult(lastRequestMetrics);
    },
    destroy() {
      if (timelineViewer) timelineViewer.destroy();
      disposeChartsIn(root);
    },
  };
}
