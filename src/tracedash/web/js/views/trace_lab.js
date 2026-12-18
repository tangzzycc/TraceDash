import { apiJson, apiUpload } from "../api.js";
import { escapeHtml, initChart, resizeChart, setCategoryBarOption } from "../charts.js";
import { t } from "../i18n.js";
import { CATEGORY_COLORS, TraceTimelineViewer } from "../timeline.js";

export async function mountTraceLab(root) {
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("lab_title"))}</h1>
        <div class="page-sub">${escapeHtml(t("lab_sub"))}</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3 class="card-title">${escapeHtml(t("lab_import_title"))}</h3></div>
        <form id="import-form" class="form-stack">
          <div class="form-row">
            <label><span>${escapeHtml(t("lab_import_file"))}</span><input type="file" name="file" accept=".json,.gz" required /></label>
            <label><span>${escapeHtml(t("lab_import_label"))}</span><input type="text" name="label" placeholder="${escapeHtml(t("lab_import_ph"))}" /></label>
          </div>
          <div class="btn-row">
            <button type="submit" class="btn btn-primary btn-xs">${escapeHtml(t("lab_btn_import"))}</button>
            <span id="import-status" class="muted" style="font-size:12px;"></span>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3 class="card-title">${escapeHtml(t("lab_diff_title"))}</h3></div>
        <div class="form-stack">
          <div class="form-row">
            <label><span>${escapeHtml(t("lab_base"))}</span><select id="diff-a"></select></label>
            <label><span>${escapeHtml(t("lab_cand"))}</span><select id="diff-b"></select></label>
          </div>
          <div class="btn-row">
            <button id="btn-run-diff" class="btn btn-accent btn-xs">${escapeHtml(t("lab_btn_diff"))}</button>
            <button id="btn-copy-md" class="btn btn-secondary btn-xs" disabled>${escapeHtml(t("lab_btn_copy_md"))}</button>
          </div>
        </div>
      </div>
    </div>

    <div id="lab-timeline-mount"></div>

    <div id="diff-result-card" class="card" style="display:none;">
      <div class="card-header"><h3 class="card-title">${escapeHtml(t("lab_diff_result"))}</h3></div>
      <div id="diff-kpis" class="kpi-grid-4"></div>
      <div id="diff-md" class="md-box"></div>
      <div id="diff-kernels" class="table-wrap"></div>
    </div>

    <div id="lab-summary-card" class="card" style="display:none;">
      <div class="card-header"><h3 id="lab-summary-title" class="card-title">${escapeHtml(t("lab_summary_title"))}</h3></div>
      <div class="grid-2">
        <div id="lab-cat-bar" class="chart-box-tall"></div>
        <div id="lab-top-table" class="table-wrap"></div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">${escapeHtml(t("lab_stored_title"))}</h3></div>
      <div id="lab-list" class="table-wrap"></div>
    </div>
  `;

  const statusEl = root.querySelector("#import-status");
  const tlMount = root.querySelector("#lab-timeline-mount");
  let catChart = null;
  let activeReport = null;
  let viewer = null;
  let lastMarkdown = "";

  function renderCatChart(rep) {
    if (!rep) return;
    if (!catChart) catChart = initChart(root.querySelector("#lab-cat-bar"));
    if (rep.categories.length) {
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

  async function inspectProfile(pid) {
    statusEl.textContent = `${t("prof_loading")} ${pid}…`;
    const [d, tlData] = await Promise.all([
      apiJson(`/api/profiles/${encodeURIComponent(pid)}`),
      apiJson(`/api/profiles/${encodeURIComponent(pid)}/timeline`),
    ]);
    if (viewer) viewer.destroy();
    viewer = new TraceTimelineViewer(tlMount, tlData);

    const rep = d.analysis;
    activeReport = rep;
    if (rep) {
      root.querySelector("#lab-summary-card").style.display = "flex";
      root.querySelector("#lab-summary-title").textContent = `${d.prompt_preview || pid} · GPU Busy ${rep.gpu_busy_union_ms} ms (${rep.gpu_active_pct}% Active)`;
      requestAnimationFrame(() => renderCatChart(rep));
      root.querySelector("#lab-top-table").innerHTML = `
        <table>
          <thead><tr>
            <th>${escapeHtml(t("col_kernel"))}</th>
            <th>${escapeHtml(t("col_category"))}</th>
            <th class="num">${escapeHtml(t("col_total_ms"))}</th>
            <th class="num">${escapeHtml(t("col_pct_gpu"))}</th>
          </tr></thead>
          <tbody>
            ${(rep.top_kernels.length ? rep.top_kernels : rep.top_operators)
              .slice(0, 10)
              .map(
                (item) => `<tr class="clickable" data-focus="${escapeHtml(item.name)}">
                  <td class="mono">${escapeHtml(item.name)}</td>
                  <td><span class="badge">${escapeHtml(item.category || "CPU Op")}</span></td>
                  <td class="num">${(item.total_ms ?? item.self_cpu_ms).toFixed(2)}</td>
                  <td class="num">${(item.pct_of_gpu_busy ?? 0).toFixed(1)}%</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
      root.querySelectorAll("[data-focus]").forEach((row) => {
        row.addEventListener("click", () => viewer && viewer.focusByName(row.dataset.focus));
      });
    }
    statusEl.textContent = "";
  }

  async function refreshList(autoOpen = false) {
    const runs = (await apiJson("/api/profiles?limit=50")).filter((r) => r.analysis);
    const selA = root.querySelector("#diff-a");
    const selB = root.querySelector("#diff-b");
    const opts = runs
      .map(
        (r) =>
          `<option value="${escapeHtml(r.profile_id)}">${escapeHtml(r.prompt_preview || r.profile_id)} (${r.analysis.gpu_busy_union_ms || r.analysis.trace_span_ms} ms)</option>`
      )
      .join("");
    selA.innerHTML = opts;
    selB.innerHTML = opts;
    if (runs.length >= 2) {
      selA.selectedIndex = 1;
      selB.selectedIndex = 0;
    }

    const listEl = root.querySelector("#lab-list");
    if (!runs.length) {
      listEl.innerHTML = `<div class="empty-state">${escapeHtml(t("lab_empty_list"))}</div>`;
      return;
    }
    listEl.innerHTML = `
      <table>
        <thead><tr>
          <th>${escapeHtml(t("lab_col_id"))}</th>
          <th>${escapeHtml(t("lab_col_label"))}</th>
          <th>${escapeHtml(t("lab_col_mode"))}</th>
          <th class="num">${escapeHtml(t("lab_col_span"))}</th>
          <th class="num">${escapeHtml(t("lab_col_busy"))}</th>
          <th class="num">${escapeHtml(t("lab_col_active"))}</th>
          <th></th>
        </tr></thead>
        <tbody>
          ${runs
            .map(
              (r) => `<tr>
                <td class="mono">${escapeHtml(r.profile_id)}</td>
                <td>${escapeHtml(r.prompt_preview || r.analysis.trace_file)}</td>
                <td><span class="badge">${escapeHtml(r.mode)}</span></td>
                <td class="num">${r.analysis.trace_span_ms.toFixed(2)}</td>
                <td class="num">${r.analysis.gpu_busy_union_ms.toFixed(2)}</td>
                <td class="num">${r.analysis.gpu_active_pct.toFixed(1)}%</td>
                <td>
                  <div class="btn-row">
                    <button class="btn btn-secondary btn-xs" data-inspect="${escapeHtml(r.profile_id)}">${escapeHtml(t("lab_btn_open"))}</button>
                    <button class="btn btn-danger btn-xs" data-del-prof="${escapeHtml(r.profile_id)}">${escapeHtml(t("lab_btn_del"))}</button>
                  </div>
                </td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>`;
    listEl.querySelectorAll("[data-inspect]").forEach((btn) => {
      btn.addEventListener("click", () => inspectProfile(btn.dataset.inspect));
    });
    listEl.querySelectorAll("[data-del-prof]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await apiJson(`/api/profiles/${encodeURIComponent(btn.dataset.delProf)}`, { method: "DELETE" });
        await refreshList(false);
      });
    });
    if (autoOpen && runs.length && !viewer) {
      await inspectProfile(runs[0].profile_id);
    }
  }

  root.querySelector("#import-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    statusEl.textContent = t("lab_importing");
    try {
      const rec = await apiUpload("/api/profiles/import", fd.get("file"), String(fd.get("label") || "").trim());
      await refreshList(false);
      await inspectProfile(rec.profile_id);
    } catch (err) {
      statusEl.textContent = `${t("lab_import_fail")}: ${err.message}`;
    }
  });

  root.querySelector("#btn-run-diff").addEventListener("click", async () => {
    const a = root.querySelector("#diff-a").value;
    const b = root.querySelector("#diff-b").value;
    if (!a || !b) return;
    const d = await apiJson("/api/profiles/diff", {
      method: "POST",
      body: JSON.stringify({ baseline_profile_id: a, candidate_profile_id: b }),
    });
    lastMarkdown = d.markdown_table;
    root.querySelector("#btn-copy-md").disabled = false;
    root.querySelector("#diff-result-card").style.display = "flex";
    root.querySelector("#diff-kpis").innerHTML = `
      <div class="kpi-card"><div class="kpi-label">${escapeHtml(t("lab_gpu_speedup"))}</div><div class="kpi-value" style="color:var(--green);">${d.gpu_busy_speedup ? `${d.gpu_busy_speedup.toFixed(2)}x` : "n/a"}</div><div class="kpi-sub">${d.gpu_busy_baseline_ms} → ${d.gpu_busy_candidate_ms} ms</div></div>
      <div class="kpi-card"><div class="kpi-label">${escapeHtml(t("lab_span_speedup"))}</div><div class="kpi-value">${d.trace_span_speedup ? `${d.trace_span_speedup.toFixed(2)}x` : "n/a"}</div><div class="kpi-sub">${escapeHtml(t("lab_active_delta"))}: ${d.gpu_active_pct_delta >= 0 ? "+" : ""}${d.gpu_active_pct_delta} pp</div></div>
      <div class="kpi-card"><div class="kpi-label">${escapeHtml(t("lab_base"))}</div><div class="kpi-value" style="font-size:13px;">${escapeHtml(d.baseline_file)}</div></div>
      <div class="kpi-card"><div class="kpi-label">${escapeHtml(t("lab_cand"))}</div><div class="kpi-value" style="font-size:13px;">${escapeHtml(d.candidate_file)}</div></div>
    `;
    root.querySelector("#diff-md").textContent = d.markdown_table;
    root.querySelector("#diff-kernels").innerHTML = `
      <table>
        <thead><tr>
          <th>${escapeHtml(t("lab_col_changed"))}</th>
          <th class="num">${escapeHtml(t("lab_col_base_ms"))}</th>
          <th class="num">${escapeHtml(t("lab_col_cand_ms"))}</th>
          <th class="num">${escapeHtml(t("lab_col_delta"))}</th>
        </tr></thead>
        <tbody>
          ${d.top_kernel_diffs
            .map(
              (k) => `<tr>
                <td class="mono">${escapeHtml(k.name)}</td>
                <td class="num">${k.baseline_ms.toFixed(2)}</td>
                <td class="num">${k.candidate_ms.toFixed(2)}</td>
                <td class="num" style="color:${k.delta_ms <= 0 ? "var(--green)" : "var(--red)"};">${k.delta_ms >= 0 ? "+" : ""}${k.delta_ms.toFixed(2)}</td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>`;
  });

  root.querySelector("#btn-copy-md").addEventListener("click", async () => {
    if (!lastMarkdown) return;
    await navigator.clipboard.writeText(lastMarkdown);
    statusEl.textContent = t("lab_copied_md");
  });

  await refreshList(true);
  return {
    onThemeChange() {
      if (viewer) viewer.render();
      if (activeReport) renderCatChart(activeReport);
    },
    destroy() {
      if (viewer) viewer.destroy();
    },
  };
}
