import { apiJson, apiUpload } from "../api.js";
import { disposeChartsIn, escapeHtml, initChart, resizeChart, setCategoryBarOption } from "../charts.js";
import { t } from "../i18n.js";
import { StepCompare } from "../step_compare.js";
import { CATEGORY_COLORS, TraceTimelineViewer } from "../timeline.js";

const LAST_DIR_KEY = "tracedash_last_scan_dir";

function fmtSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function fmtTime(ms) {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

export async function mountTraceLab(root) {
  const savedDir = localStorage.getItem(LAST_DIR_KEY) || "";
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(t("lab_title"))}</h1>
        <div class="page-sub">${escapeHtml(t("lab_sub"))}</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t("lab_dir_title"))}</h3>
          <button type="button" id="btn-toggle-upload" class="btn btn-secondary btn-xs">${escapeHtml(t("lab_upload_toggle"))}</button>
        </div>
        <form id="dir-scan-form" class="form-stack">
          <div style="display:flex; gap:8px; align-items:center;">
            <input type="text" id="dir-path-input" name="dir_path" value="${escapeHtml(savedDir)}" placeholder="${escapeHtml(t("lab_dir_ph"))}" style="flex:1;" class="mono" />
            <button type="submit" class="btn btn-primary btn-xs">${escapeHtml(t("lab_btn_scan"))}</button>
            <button type="button" id="btn-import-all-dir" class="btn btn-secondary btn-xs" disabled>${escapeHtml(t("lab_btn_import_all"))}</button>
          </div>
          <div id="quick-dirs-bar" class="history-pills"></div>
          <span id="import-status" class="muted" style="font-size:12px;"></span>
        </form>

        <form id="import-form" class="form-stack" style="display:none; padding-top:8px; border-top:1px solid var(--border-subtle);">
          <div class="form-row">
            <label><span>${escapeHtml(t("lab_import_file"))}</span><input type="file" name="file" accept=".json,.gz" required /></label>
            <label><span>${escapeHtml(t("lab_import_label"))}</span><input type="text" name="label" placeholder="${escapeHtml(t("lab_import_ph"))}" /></label>
          </div>
          <div class="btn-row">
            <button type="submit" class="btn btn-primary btn-xs">${escapeHtml(t("lab_btn_import"))}</button>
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
            <button id="btn-run-diff" class="btn btn-accent btn-xs" disabled>${escapeHtml(t("lab_btn_diff"))}</button>
            <button id="btn-copy-md" class="btn btn-secondary btn-xs" disabled>${escapeHtml(t("lab_btn_copy_md"))}</button>
            <span id="diff-hint" class="muted" style="font-size:11.5px;"></span>
          </div>
        </div>
      </div>
    </div>

    <div id="dir-results-card" class="card" style="display:none;">
      <div class="card-header">
        <h3 id="dir-results-title" class="card-title"></h3>
        <span id="dir-results-hint" class="card-hint"></span>
      </div>
      <div id="dir-results-table" class="table-wrap"></div>
    </div>

    <div id="lab-timeline-mount"></div>

    <div id="diff-result-card" class="card" style="display:none;">
      <div class="card-header"><h3 class="card-title">${escapeHtml(t("lab_diff_result"))}</h3></div>
      <div id="diff-warnings" style="display:none;" class="alert-strip" style="margin:0;"></div>
      <div id="diff-kpis" class="kpi-grid-4"></div>
      <div id="diff-md" class="md-box"></div>
      <div id="diff-kernels" class="table-wrap"></div>
    </div>

    <div id="lab-step-mount"></div>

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
  const dirInput = root.querySelector("#dir-path-input");
  const btnImportAllDir = root.querySelector("#btn-import-all-dir");
  const dirResultsCard = root.querySelector("#dir-results-card");
  const dirResultsTitle = root.querySelector("#dir-results-title");
  const dirResultsHint = root.querySelector("#dir-results-hint");
  const dirResultsTable = root.querySelector("#dir-results-table");
  const uploadForm = root.querySelector("#import-form");
  const tlMount = root.querySelector("#lab-timeline-mount");

  let catChart = null;
  let activeReport = null;
  let viewer = null;
  let stepView = null;
  let lastMarkdown = "";
  let lastScannedDir = null;
  let lastScannedFiles = [];

  root.querySelector("#btn-toggle-upload").addEventListener("click", () => {
    uploadForm.style.display = uploadForm.style.display === "none" ? "flex" : "none";
  });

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
      const activeText =
        rep.gpu_event_count > 0
          ? `GPU Busy ${rep.gpu_busy_union_ms} ms (${rep.gpu_active_pct}% Active)`
          : t("cpu_only_na");
      root.querySelector("#lab-summary-title").textContent = `${d.prompt_preview || pid} · ${activeText}`;
      requestAnimationFrame(() => renderCatChart(rep));
      root.querySelector("#lab-top-table").innerHTML = `
        <table>
          <thead><tr>
            <th>${escapeHtml(t("col_kernel"))}</th>
            <th>${escapeHtml(t("col_category"))}</th>
            <th>${escapeHtml(t("col_backend"))}</th>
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
                  <td class="mono muted">${escapeHtml(item.backend || "—")}</td>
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

  async function scanDirectory(rawPath) {
    const dir = (rawPath || "").trim();
    if (!dir) return;
    dirInput.value = dir;
    localStorage.setItem(LAST_DIR_KEY, dir);
    statusEl.textContent = `${t("lab_btn_scan")} ${dir}…`;
    try {
      const res = await apiJson(`/api/profiles/scan-dir?path=${encodeURIComponent(dir)}`);
      lastScannedDir = res.directory;
      lastScannedFiles = res.files || [];
      dirResultsCard.style.display = "flex";
      dirResultsTitle.textContent = `${res.directory}`;
      dirResultsHint.textContent = `${t("lab_dir_found_prefix")} ${res.total_found} ${t("lab_dir_found_suffix")}`;
      btnImportAllDir.disabled = lastScannedFiles.length === 0;

      if (!lastScannedFiles.length) {
        dirResultsTable.innerHTML = `<div class="muted" style="padding:12px;">${escapeHtml(t("lab_dir_empty"))}</div>`;
      } else {
        dirResultsTable.innerHTML = `
          <table>
            <thead><tr>
              <th>File</th>
              <th class="num">Size</th>
              <th class="num">Modified</th>
              <th>Status</th>
              <th></th>
            </tr></thead>
            <tbody>
              ${lastScannedFiles
                .map(
                  (f) => `<tr>
                    <td class="mono">${escapeHtml(f.rel_path)}</td>
                    <td class="num">${fmtSize(f.size_bytes)}</td>
                    <td class="num muted">${fmtTime(f.mtime_ms)}</td>
                    <td><span class="badge ${f.existing_profile_id ? "badge-green" : ""}">${escapeHtml(f.existing_profile_id ? t("lab_status_imported") : t("lab_status_new"))}</span></td>
                    <td>
                      ${
                        f.existing_profile_id
                          ? `<button class="btn btn-secondary btn-xs" data-dir-open="${escapeHtml(f.existing_profile_id)}">${escapeHtml(t("lab_btn_open"))}</button>`
                          : `<button class="btn btn-primary btn-xs" data-dir-import="${escapeHtml(f.path)}">${escapeHtml(t("lab_btn_import_open"))}</button>`
                      }
                    </td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>`;
        dirResultsTable.querySelectorAll("[data-dir-open]").forEach((btn) => {
          btn.addEventListener("click", () => inspectProfile(btn.dataset.dirOpen));
        });
        dirResultsTable.querySelectorAll("[data-dir-import]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            btn.disabled = true;
            statusEl.textContent = t("lab_importing");
            try {
              const resImp = await apiJson("/api/profiles/import-path", {
                method: "POST",
                body: JSON.stringify({ directory: lastScannedDir, paths: [btn.dataset.dirImport] }),
              });
              await refreshList(false);
              await scanDirectory(lastScannedDir);
              const first = resImp.profiles?.[0];
              if (first) await inspectProfile(first.profile_id);
            } catch (err) {
              statusEl.textContent = `${t("lab_import_fail")}: ${err.message}`;
            }
          });
        });
      }
      statusEl.textContent = "";
    } catch (err) {
      dirResultsCard.style.display = "none";
      btnImportAllDir.disabled = true;
      statusEl.textContent = `${err.message}`;
    }
  }

  async function loadQuickDirs() {
    try {
      const dirs = await apiJson("/api/profiles/scan-dirs");
      const bar = root.querySelector("#quick-dirs-bar");
      bar.innerHTML = dirs
        .map(
          (d) =>
            `<button type="button" class="history-pill" data-quick-dir="${escapeHtml(d.path)}" title="${escapeHtml(d.path)}">${escapeHtml(d.label)}</button>`
        )
        .join("");
      bar.querySelectorAll("[data-quick-dir]").forEach((btn) => {
        btn.addEventListener("click", () => scanDirectory(btn.dataset.quickDir));
      });
      if (!dirInput.value && dirs.length) {
        dirInput.value = dirs[0].path;
      }
    } catch {
      /* ignore */
    }
  }

  root.querySelector("#dir-scan-form").addEventListener("submit", (e) => {
    e.preventDefault();
    scanDirectory(dirInput.value);
  });

  btnImportAllDir.addEventListener("click", async () => {
    if (!lastScannedDir) return;
    btnImportAllDir.disabled = true;
    statusEl.textContent = t("lab_importing");
    try {
      const res = await apiJson("/api/profiles/import-path", {
        method: "POST",
        body: JSON.stringify({ directory: lastScannedDir, max_files: 20 }),
      });
      await refreshList(false);
      await scanDirectory(lastScannedDir);
      statusEl.textContent = `+${res.imported_count} imported (${res.reused_count} reused).`;
    } catch (err) {
      statusEl.textContent = `${t("lab_import_fail")}: ${err.message}`;
    } finally {
      btnImportAllDir.disabled = false;
    }
  });

  async function refreshList(autoOpen = false) {
    const runs = (await apiJson("/api/profiles?limit=50")).filter((r) => r.analysis);
    const selA = root.querySelector("#diff-a");
    const selB = root.querySelector("#diff-b");
    const diffBtn = root.querySelector("#btn-run-diff");
    const diffHint = root.querySelector("#diff-hint");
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

    const syncDiffGuard = () => {
      const ok = runs.length >= 2 && selA.value && selB.value && selA.value !== selB.value;
      diffBtn.disabled = !ok;
      diffHint.textContent = ok ? "" : t("lab_need_two_distinct");
    };
    selA.onchange = syncDiffGuard;
    selB.onchange = syncDiffGuard;
    syncDiffGuard();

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
                <td class="num">${r.analysis.gpu_event_count > 0 ? r.analysis.gpu_busy_union_ms.toFixed(2) : "—"}</td>
                <td class="num">${r.analysis.gpu_event_count > 0 ? `${r.analysis.gpu_active_pct.toFixed(1)}%` : "N/A"}</td>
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
        if (lastScannedDir) await scanDirectory(lastScannedDir);
      });
    });
    if (autoOpen && runs.length && !viewer) {
      await inspectProfile(runs[0].profile_id);
    }
  }

  uploadForm.addEventListener("submit", async (e) => {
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
    if (!a || !b || a === b) return;
    const d = await apiJson("/api/profiles/diff", {
      method: "POST",
      body: JSON.stringify({ baseline_profile_id: a, candidate_profile_id: b }),
    });
    lastMarkdown = d.markdown_table;
    root.querySelector("#btn-copy-md").disabled = false;
    root.querySelector("#diff-result-card").style.display = "flex";

    const warnEl = root.querySelector("#diff-warnings");
    if (d.comparability_warnings?.length) {
      warnEl.style.display = "flex";
      warnEl.style.margin = "0";
      warnEl.innerHTML = `<div class="alert-strip-items">${d.comparability_warnings
        .map((w) => `<span>⚠ ${escapeHtml(w)}</span>`)
        .join("")}</div>`;
    } else {
      warnEl.style.display = "none";
    }

    const spColor = (x) => (x == null ? "var(--text)" : x >= 1.0 ? "var(--green)" : "var(--red)");
    const e2eCard =
      d.client_e2e_speedup != null
        ? `<div class="kpi-card"><div class="kpi-label">Client E2E Speedup</div><div class="kpi-value" style="color:${spColor(d.client_e2e_speedup)};">${d.client_e2e_speedup.toFixed(2)}x</div><div class="kpi-sub">${d.client_e2e_baseline_ms} → ${d.client_e2e_candidate_ms} ms</div></div>`
        : `<div class="kpi-card"><div class="kpi-label">${escapeHtml(t("lab_base"))} → ${escapeHtml(t("lab_cand"))}</div><div class="kpi-value" style="font-size:12.5px;">${escapeHtml(d.baseline_file)}</div><div class="kpi-sub">→ ${escapeHtml(d.candidate_file)}</div></div>`;

    root.querySelector("#diff-kpis").innerHTML = `
      <div class="kpi-card"><div class="kpi-label">${escapeHtml(t("lab_gpu_speedup"))}</div><div class="kpi-value" style="color:${spColor(d.gpu_busy_speedup)};">${d.gpu_busy_speedup ? `${d.gpu_busy_speedup.toFixed(2)}x` : "n/a"}</div><div class="kpi-sub">${d.gpu_busy_baseline_ms} → ${d.gpu_busy_candidate_ms} ms (${d.gpu_busy_delta_ms >= 0 ? "+" : ""}${d.gpu_busy_delta_ms} ms)</div></div>
      <div class="kpi-card"><div class="kpi-label">${escapeHtml(t("lab_span_speedup"))}</div><div class="kpi-value" style="color:${spColor(d.gpu_span_speedup)};">${d.gpu_span_speedup ? `${d.gpu_span_speedup.toFixed(2)}x` : "n/a"}</div><div class="kpi-sub">${escapeHtml(t("lab_active_delta"))}: ${d.gpu_active_pct_delta >= 0 ? "+" : ""}${d.gpu_active_pct_delta} pp</div></div>
      ${e2eCard}
      <div class="kpi-card"><div class="kpi-label">Decomposition Formula</div><div class="kpi-sub" style="white-space:normal;">${escapeHtml(d.decomposition_note || "")}</div></div>
    `;
    if (stepView) stepView.destroy();
    const nameOf = (sel) => root.querySelector(sel).selectedOptions[0]?.textContent.replace(/ \([\d.]+ ms\)$/, "").replace(/(\.pt)?(\.trace)?\.json(\.gz)?$/, "") || "";
    stepView = new StepCompare(root.querySelector("#lab-step-mount"), [
      { id: a, name: nameOf("#diff-a") },
      { id: b, name: nameOf("#diff-b") },
    ]);
    root.querySelector("#diff-md").textContent = d.markdown_table;
    root.querySelector("#diff-kernels").innerHTML = `
      <table>
        <thead><tr>
          <th>${escapeHtml(t("lab_col_changed"))}</th>
          <th class="num">${escapeHtml(t("lab_col_calls_ab"))}</th>
          <th class="num">${escapeHtml(t("lab_col_base_ms"))}</th>
          <th class="num">${escapeHtml(t("lab_col_cand_ms"))}</th>
          <th class="num">${escapeHtml(t("lab_col_count_delta"))}</th>
          <th class="num">${escapeHtml(t("lab_col_per_call_delta"))}</th>
          <th class="num">${escapeHtml(t("lab_col_delta"))}</th>
        </tr></thead>
        <tbody>
          ${d.top_kernel_diffs
            .map(
              (k) => `<tr>
                <td class="mono">${escapeHtml(k.name)} ${k.status && k.status !== "changed" ? `<span class="badge">${escapeHtml(k.status)}</span>` : ""}</td>
                <td class="num muted">${k.baseline_count ?? "—"} → ${k.candidate_count ?? "—"}</td>
                <td class="num">${k.baseline_ms.toFixed(2)}</td>
                <td class="num">${k.candidate_ms.toFixed(2)}</td>
                <td class="num">${k.count_delta_ms != null ? `${k.count_delta_ms >= 0 ? "+" : ""}${k.count_delta_ms.toFixed(2)}` : "—"}</td>
                <td class="num">${k.per_call_delta_ms != null ? `${k.per_call_delta_ms >= 0 ? "+" : ""}${k.per_call_delta_ms.toFixed(2)}` : "—"}</td>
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

  await Promise.all([loadQuickDirs(), refreshList(true)]);
  return {
    onThemeChange() {
      if (viewer) viewer.render();
      if (stepView) stepView.render();
      if (activeReport) renderCatChart(activeReport);
    },
    destroy() {
      if (viewer) viewer.destroy();
      if (stepView) stepView.destroy();
      disposeChartsIn(root);
    },
  };
}
