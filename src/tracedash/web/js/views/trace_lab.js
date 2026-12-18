import { apiJson, apiUpload } from "../api.js";
import { escapeHtml, initChart, setCategoryPieOption } from "../charts.js";
import { openTraceInPerfetto } from "../perfetto.js";

export async function mountTraceLab(root) {
  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Offline Trace Lab &amp; A/B Diff</h1>
        <div class="page-sub">Upload any PyTorch Chrome trace (.json / .json.gz) to inspect CUDA/ROCm kernels and generate PR-ready A vs B diffs</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3 class="card-title">Import Offline Trace</h3></div>
        <form id="import-form" class="form-stack">
          <label>
            <span>Chrome Trace File (.json or .json.gz)</span>
            <input type="file" name="file" accept=".json,.gz" required />
          </label>
          <label>
            <span>Label (optional)</span>
            <input type="text" name="label" placeholder="e.g. baseline_b4 or opt_fp16_b4" />
          </label>
          <div class="btn-row">
            <button type="submit" class="btn btn-primary">Import &amp; Analyze</button>
          </div>
          <div id="import-status" class="muted" style="font-size:12px;"></div>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3 class="card-title">A vs B Trace Diff</h3></div>
        <div class="form-stack">
          <div class="form-row">
            <label><span>Baseline (A)</span><select id="diff-a"></select></label>
            <label><span>Candidate (B)</span><select id="diff-b"></select></label>
          </div>
          <div class="btn-row">
            <button id="btn-run-diff" class="btn btn-accent">Compare A vs B</button>
            <button id="btn-copy-md" class="btn btn-secondary" disabled>Copy PR Markdown</button>
          </div>
        </div>
      </div>
    </div>

    <div id="diff-result-card" class="card" style="display:none;">
      <div class="card-header"><h3 class="card-title">Comparison Summary</h3></div>
      <div id="diff-kpis" class="kpi-grid"></div>
      <div id="diff-md" class="md-box"></div>
      <div id="diff-kernels" class="table-wrap"></div>
    </div>

    <div id="lab-detail-card" class="card" style="display:none;">
      <div class="card-header">
        <h3 id="lab-detail-title" class="card-title">Trace Detail</h3>
        <div id="lab-detail-actions" class="btn-row"></div>
      </div>
      <div class="grid-2">
        <div id="lab-pie" class="chart-box"></div>
        <div id="lab-ops-table" class="table-wrap"></div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">Stored Traces</h3></div>
      <div id="lab-list" class="table-wrap"></div>
    </div>
  `;

  const pieChart = initChart(root.querySelector("#lab-pie"));
  const statusEl = root.querySelector("#import-status");
  let lastMarkdown = "";

  async function inspectProfile(pid) {
    const d = await apiJson(`/api/profiles/${encodeURIComponent(pid)}`);
    if (!d.analysis) return;
    const rep = d.analysis;
    root.querySelector("#lab-detail-card").style.display = "flex";
    root.querySelector("#lab-detail-title").textContent = `${d.prompt_preview || d.profile_id} · GPU Busy ${rep.gpu_busy_union_ms} ms (${rep.gpu_active_pct}% active)`;
    const fileName = (d.trace_files[0] || "").split("/").pop();
    const rawUrl = `/api/profiles/${encodeURIComponent(d.profile_id)}/raw/${encodeURIComponent(fileName)}`;
    root.querySelector("#lab-detail-actions").innerHTML = `
      <button id="btn-lab-perfetto" class="btn btn-accent">Open in Perfetto</button>
    `;
    root.querySelector("#btn-lab-perfetto").addEventListener("click", () => {
      openTraceInPerfetto(rawUrl, `TraceDash ${d.profile_id}`, fileName).catch((err) => {
        statusEl.textContent = err.message;
      });
    });
    setCategoryPieOption(pieChart, rep.categories);
    root.querySelector("#lab-ops-table").innerHTML = `
      <table>
        <thead><tr><th>Top Kernel</th><th>Category</th><th class="num">Total (ms)</th><th class="num">% GPU</th></tr></thead>
        <tbody>
          ${rep.top_kernels
            .slice(0, 10)
            .map(
              (k) => `<tr>
                <td class="mono">${escapeHtml(k.name)}</td>
                <td><span class="badge">${escapeHtml(k.category)}</span></td>
                <td class="num">${k.total_ms.toFixed(2)}</td>
                <td class="num">${k.pct_of_gpu_busy.toFixed(1)}%</td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>`;
  }

  async function refreshList() {
    const runs = (await apiJson("/api/profiles?limit=50")).filter((r) => r.analysis);
    const selA = root.querySelector("#diff-a");
    const selB = root.querySelector("#diff-b");
    const opts = runs
      .map(
        (r) =>
          `<option value="${escapeHtml(r.profile_id)}">${escapeHtml(r.prompt_preview || r.profile_id)} (${r.analysis.gpu_busy_union_ms} ms)</option>`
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
      listEl.innerHTML = `<div class="empty-state">Import a .trace.json(.gz) file or run a live profile to populate the Trace Lab.</div>`;
      return;
    }
    listEl.innerHTML = `
      <table>
        <thead><tr><th>Profile ID</th><th>Label / Prompt</th><th>Mode</th><th class="num">GPU Busy (ms)</th><th class="num">Active %</th><th class="num">Kernels</th><th></th></tr></thead>
        <tbody>
          ${runs
            .map(
              (r) => `<tr>
                <td class="mono">${escapeHtml(r.profile_id)}</td>
                <td>${escapeHtml(r.prompt_preview || r.analysis.trace_file)}</td>
                <td><span class="badge">${escapeHtml(r.mode)}</span></td>
                <td class="num">${r.analysis.gpu_busy_union_ms.toFixed(2)}</td>
                <td class="num">${r.analysis.gpu_active_pct.toFixed(1)}%</td>
                <td class="num">${r.analysis.gpu_event_count}</td>
                <td><button class="btn btn-secondary" data-inspect="${escapeHtml(r.profile_id)}">Inspect</button></td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>`;
    listEl.querySelectorAll("[data-inspect]").forEach((btn) => {
      btn.addEventListener("click", () => inspectProfile(btn.dataset.inspect));
    });
  }

  root.querySelector("#import-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const file = fd.get("file");
    const label = String(fd.get("label") || "").trim();
    statusEl.textContent = "Uploading and analyzing Chrome trace...";
    try {
      const rec = await apiUpload("/api/profiles/import", file, label);
      statusEl.textContent = `Imported ${rec.profile_id} (${rec.analysis.gpu_busy_union_ms} ms GPU busy).`;
      await refreshList();
      await inspectProfile(rec.profile_id);
    } catch (err) {
      statusEl.textContent = `Import failed: ${err.message}`;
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
      <div class="kpi-card"><div class="kpi-label">GPU Busy Speedup</div><div class="kpi-value" style="color:var(--green);">${d.gpu_busy_speedup ? `${d.gpu_busy_speedup.toFixed(2)}x` : "n/a"}</div><div class="kpi-sub">${d.gpu_busy_baseline_ms} → ${d.gpu_busy_candidate_ms} ms</div></div>
      <div class="kpi-card"><div class="kpi-label">Span Speedup</div><div class="kpi-value">${d.trace_span_speedup ? `${d.trace_span_speedup.toFixed(2)}x` : "n/a"}</div><div class="kpi-sub">Active delta: ${d.gpu_active_pct_delta >= 0 ? "+" : ""}${d.gpu_active_pct_delta} pp</div></div>
    `;
    root.querySelector("#diff-md").textContent = d.markdown_table;
    root.querySelector("#diff-kernels").innerHTML = `
      <table>
        <thead><tr><th>Top Changed Kernel</th><th class="num">Baseline (ms)</th><th class="num">Candidate (ms)</th><th class="num">Delta (ms)</th></tr></thead>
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
    statusEl.textContent = "Copied PR Markdown diff table to clipboard.";
  });

  await refreshList();
  return { destroy() {} };
}
