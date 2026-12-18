import { apiJson, streamSsePost } from "../api.js";
import {
  escapeHtml,
  initChart,
  setBarOption,
  setCategoryPieOption,
  setTimeSeriesOption,
} from "../charts.js";
import { openTraceInPerfetto } from "../perfetto.js";

export async function mountVllmProfiler(root, ctx) {
  const inst = ctx.instance;
  if (!inst) {
    root.innerHTML = `<div class="empty-state">Select a vLLM instance first.</div>`;
    return { destroy() {} };
  }

  let models = inst.latest_metrics?.models || [];
  try {
    const h = await apiJson(`/api/instances/${encodeURIComponent(inst.id)}/health`);
    if (h.models?.length) models = h.models;
  } catch {
    /* ignore */
  }
  const defaultModel = models[0] || "";

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Request &amp; Kernel Profiler · ${escapeHtml(inst.name)}</h1>
        <div class="page-sub">Stream a live diagnostic request or capture a prefix-matched PyTorch Chrome trace with GPU kernel, operator, and idle-bubble attribution</div>
      </div>
    </div>

    <div class="grid-profiler">
      <div class="card">
        <div class="card-header"><h3 class="card-title">Diagnostic Request</h3></div>
        <form id="prof-form" class="form-stack">
          <label>
            <span>Model ID</span>
            <input type="text" name="model" value="${escapeHtml(defaultModel)}" placeholder="Model path or served name" required />
          </label>
          <label>
            <span>User Prompt</span>
            <textarea name="prompt" rows="4" required>Explain KV cache paging in vLLM in three concise bullet points.</textarea>
          </label>
          <div class="form-row">
            <label>
              <span>Max Tokens</span>
              <input type="number" name="max_tokens" value="64" min="1" max="2048" />
            </label>
            <label>
              <span>Temperature</span>
              <input type="number" name="temperature" value="0" step="0.1" min="0" max="2" />
            </label>
          </div>
          <div class="form-row">
            <label>
              <span>Profile Mode</span>
              <select name="mode">
                <option value="isolated">Isolated (require idle)</option>
                <option value="live_window">Live Window (allow concurrency)</option>
              </select>
            </label>
            <label>
              <span>Max Iterations</span>
              <input type="number" name="max_iterations" value="64" min="0" max="500" />
            </label>
          </div>
          <div class="btn-row">
            <button type="button" id="btn-stream-only" class="btn btn-secondary">Stream Only</button>
            <button type="submit" id="btn-profile-run" class="btn btn-primary">Profile This Request</button>
          </div>
          <div id="prof-status" class="muted" style="font-size:12px;"></div>
        </form>

        <div style="border-top:1px solid var(--border); padding-top:10px;">
          <div class="card-header"><h3 class="card-title">Recent Profile Runs</h3></div>
          <div id="prof-history" class="instance-list" style="margin-top:6px;"></div>
        </div>
      </div>

      <div style="display:flex; flex-direction:column; gap:14px;">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Response Output &amp; Per-Token ITL</h3>
            <div id="req-badges" class="btn-row"></div>
          </div>
          <div id="req-output" class="output-box">Send or profile a request to see live output and kernel breakdown.</div>
          <div id="chart-itl" class="chart-box-sm"></div>
        </div>

        <div id="analysis-panel" style="display:none; flex-direction:column; gap:14px;">
          <div id="analysis-kpis" class="kpi-grid"></div>

          <div class="grid-2">
            <div class="card">
              <div class="card-header">
                <h3 class="card-title">GPU Kernel Category Breakdown</h3>
                <div id="perfetto-actions" class="btn-row"></div>
              </div>
              <div id="chart-cat-pie" class="chart-box"></div>
            </div>
            <div class="card">
              <div class="card-header"><h3 class="card-title">GPU Active Density (10ms Buckets)</h3></div>
              <div id="chart-density" class="chart-box"></div>
            </div>
          </div>

          <div class="card">
            <div class="card-header"><h3 class="card-title">Synchronized Hardware Utilization Window</h3></div>
            <div id="chart-hw-win" class="chart-box-sm"></div>
          </div>

          <div class="card">
            <div class="tabs">
              <button class="tab-btn active" data-tab="kernels">Top GPU Kernels</button>
              <button class="tab-btn" data-tab="operators">Top PyTorch Operators</button>
              <button class="tab-btn" data-tab="gaps">Top GPU Idle Bubbles</button>
            </div>
            <div id="analysis-table" class="table-wrap"></div>
          </div>
        </div>
      </div>
    </div>
  `;

  const itlChart = initChart(root.querySelector("#chart-itl"));
  const pieChart = initChart(root.querySelector("#chart-cat-pie"));
  const densityChart = initChart(root.querySelector("#chart-density"));
  const hwWinChart = initChart(root.querySelector("#chart-hw-win"));

  const statusEl = root.querySelector("#prof-status");
  const outEl = root.querySelector("#req-output");
  const badgesEl = root.querySelector("#req-badges");
  const analysisPanel = root.querySelector("#analysis-panel");

  let activeProfile = null;
  let activeTab = "kernels";

  function renderBadges(rm) {
    if (!rm) {
      badgesEl.innerHTML = "";
      return;
    }
    badgesEl.innerHTML = `
      <span class="badge">TTFT ${rm.ttft_ms ?? "—"} ms</span>
      <span class="badge badge-green">${rm.tok_per_s ?? "—"} tok/s</span>
      <span class="badge badge-amber">${rm.output_tokens} tok · E2E ${rm.e2e_ms} ms</span>
    `;
    const labels = (rm.itl_ms || []).map((_, i) => `#${i + 2}`);
    setBarOption(itlChart, labels, rm.itl_ms || [], "ms", "#38bdf8");
  }

  function renderTable() {
    const rep = activeProfile?.analysis;
    const el = root.querySelector("#analysis-table");
    if (!rep) {
      el.innerHTML = `<div class="muted">No trace analysis data.</div>`;
      return;
    }
    if (activeTab === "kernels") {
      el.innerHTML = `
        <table>
          <thead><tr><th>Kernel Name</th><th>Category</th><th class="num">Calls</th><th class="num">Total (ms)</th><th class="num">% GPU</th><th class="num">Avg (us)</th><th class="num">Max (us)</th></tr></thead>
          <tbody>
            ${rep.top_kernels
              .map(
                (k) => `<tr>
                  <td class="mono">${escapeHtml(k.name)}</td>
                  <td><span class="badge">${escapeHtml(k.category)}</span></td>
                  <td class="num">${k.count}</td>
                  <td class="num">${k.total_ms.toFixed(3)}</td>
                  <td class="num">${k.pct_of_gpu_busy.toFixed(1)}%</td>
                  <td class="num">${k.avg_us.toFixed(1)}</td>
                  <td class="num">${k.max_us.toFixed(1)}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
    } else if (activeTab === "operators") {
      el.innerHTML = `
        <table>
          <thead><tr><th>PyTorch Op</th><th>Input Shapes</th><th class="num">Calls</th><th class="num">GPU (ms)</th><th class="num">% GPU</th><th class="num">CPU (ms)</th><th class="num">Avg GPU (us)</th></tr></thead>
          <tbody>
            ${rep.top_operators
              .map(
                (o) => `<tr>
                  <td class="mono">${escapeHtml(o.name)}</td>
                  <td class="mono muted">${escapeHtml(o.input_dims_sample)}</td>
                  <td class="num">${o.count}</td>
                  <td class="num">${o.gpu_ms.toFixed(3)}</td>
                  <td class="num">${o.pct_of_gpu_busy.toFixed(1)}%</td>
                  <td class="num">${o.self_cpu_ms.toFixed(3)}</td>
                  <td class="num">${o.avg_gpu_us.toFixed(1)}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
    } else {
      el.innerHTML = rep.top_idle_gaps.length
        ? `<table>
            <thead><tr><th class="num">Start (ms)</th><th class="num">Gap (ms)</th><th>Prev → Next Kernel</th><th>Active CPU Context</th></tr></thead>
            <tbody>
              ${rep.top_idle_gaps
                .map(
                  (g) => `<tr>
                    <td class="num">${g.start_ms_rel.toFixed(2)}</td>
                    <td class="num"><span class="badge badge-red">${g.duration_ms.toFixed(2)}</span></td>
                    <td class="mono">${escapeHtml(g.prev_kernel)}<br/><span class="muted">→ ${escapeHtml(g.next_kernel)}</span></td>
                    <td class="mono">${g.cpu_context.map((c) => escapeHtml(c)).join("<br/>") || "<span class='muted'>—</span>"}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>`
        : `<div class="muted" style="padding:12px;">No GPU idle gaps ≥ 0.5 ms detected.</div>`;
    }
  }

  function renderProfileDetail(detail) {
    activeProfile = detail;
    if (detail.request_metrics) {
      outEl.textContent = detail.request_metrics.output_text || "(empty response)";
      renderBadges(detail.request_metrics);
    }
    const rep = detail.analysis;
    if (!rep) {
      analysisPanel.style.display = "none";
      statusEl.textContent = detail.error_message || "Profile finished without GPU trace.";
      return;
    }
    analysisPanel.style.display = "flex";
    root.querySelector("#analysis-kpis").innerHTML = `
      <div class="kpi-card"><div class="kpi-label">GPU Active %</div><div class="kpi-value" style="color:var(--green);">${rep.gpu_active_pct.toFixed(1)}%</div><div class="kpi-sub">Idle bubble: ${rep.gpu_idle_pct.toFixed(1)}%</div></div>
      <div class="kpi-card"><div class="kpi-label">GPU Busy Union</div><div class="kpi-value">${rep.gpu_busy_union_ms.toFixed(2)} ms</div><div class="kpi-sub">Span: ${rep.trace_span_ms.toFixed(2)} ms</div></div>
      <div class="kpi-card"><div class="kpi-label">GPU Kernels / CPU Ops</div><div class="kpi-value">${rep.gpu_event_count}</div><div class="kpi-sub">CPU ops: ${rep.cpu_op_count} · Syncs: ${rep.sync_call_count}</div></div>
      <div class="kpi-card"><div class="kpi-label">Trace File</div><div class="kpi-value" style="font-size:13px;">${escapeHtml(rep.trace_file)}</div><div class="kpi-sub">Mode: ${escapeHtml(detail.mode)}</div></div>
    `;

    const primaryFile = detail.trace_files.find((f) => f.endsWith(rep.trace_file)) || detail.trace_files[0];
    const fileName = primaryFile ? primaryFile.split("/").pop() : rep.trace_file;
    const rawUrl = `/api/profiles/${encodeURIComponent(detail.profile_id)}/raw/${encodeURIComponent(fileName)}`;
    root.querySelector("#perfetto-actions").innerHTML = `
      <button id="btn-perfetto" class="btn btn-accent">Open in Perfetto</button>
      <a class="btn btn-secondary" href="${rawUrl}" download>Download .gz</a>
    `;
    root.querySelector("#btn-perfetto").addEventListener("click", async () => {
      try {
        statusEl.textContent = "Opening trace in Perfetto UI...";
        await openTraceInPerfetto(rawUrl, `TraceDash ${detail.profile_id}`, fileName);
        statusEl.textContent = "";
      } catch (err) {
        statusEl.textContent = `Perfetto launch failed: ${err.message}`;
      }
    });

    setCategoryPieOption(pieChart, rep.categories);
    const dLabels = rep.density_buckets.map((_, i) => `${(i * rep.density_bucket_ms).toFixed(0)}ms`);
    setBarOption(densityChart, dLabels, rep.density_buckets, "%", "#34d399");

    const hwWin = detail.hardware_window || [];
    const gpuWin = hwWin.filter((h) => h.kind === "gpu");
    setTimeSeriesOption(
      hwWinChart,
      [
        { name: "GPU Util %", color: "#38bdf8", area: true, data: gpuWin.map((h) => [h.timestamp_ms, h.util_compute_pct]) },
        { name: "Power (W)", color: "#fbbf24", data: gpuWin.map((h) => [h.timestamp_ms, h.power_w]) },
      ],
      "val"
    );
    if (rep.gpu_event_count === 0 && rep.cpu_op_count > 0) {
      activeTab = "operators";
      root.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === "operators");
      });
    }
    renderTable();
  }

  root.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      root.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeTab = btn.dataset.tab;
      renderTable();
    });
  });

  async function loadHistory() {
    const runs = await apiJson("/api/profiles?limit=15");
    const listEl = root.querySelector("#prof-history");
    const filtered = runs.filter((r) => r.instance_id === inst.id || r.mode === "imported");
    if (!filtered.length) {
      listEl.innerHTML = `<div class="muted" style="font-size:12px;">No profiles yet.</div>`;
      return;
    }
    listEl.innerHTML = filtered
      .map(
        (r) => `
        <div class="instance-item" data-pid="${escapeHtml(r.profile_id)}">
          <div class="instance-meta">
            <span class="instance-name">${escapeHtml(r.profile_id)}</span>
            <span class="instance-url">${escapeHtml(r.prompt_preview || r.mode)}</span>
          </div>
          <span class="badge ${r.status === "completed" ? "badge-green" : "badge-red"}">${escapeHtml(r.status)}</span>
        </div>`
      )
      .join("");
    listEl.querySelectorAll("[data-pid]").forEach((el) => {
      el.addEventListener("click", async () => {
        const detail = await apiJson(`/api/profiles/${encodeURIComponent(el.dataset.pid)}`);
        renderProfileDetail(detail);
      });
    });
  }

  const form = root.querySelector("#prof-form");
  const btnStream = root.querySelector("#btn-stream-only");
  const btnProfile = root.querySelector("#btn-profile-run");

  btnStream.addEventListener("click", async () => {
    const fd = new FormData(form);
    const body = {
      model: String(fd.get("model") || "").trim(),
      messages: [{ role: "user", content: String(fd.get("prompt") || "") }],
      max_tokens: Number(fd.get("max_tokens") || 64),
      temperature: Number(fd.get("temperature") || 0),
    };
    outEl.textContent = "";
    statusEl.textContent = "Streaming request...";
    btnStream.disabled = btnProfile.disabled = true;
    const liveItls = [];
    try {
      await streamSsePost(`/api/instances/${encodeURIComponent(inst.id)}/chat/stream`, body, {
        onToken(d) {
          outEl.textContent += d.text;
          liveItls.push(d.delta_ms);
        },
        onSummary(s) {
          renderBadges(s);
          statusEl.textContent = `Done in ${s.e2e_ms} ms (${s.output_tokens} tokens).`;
        },
        onError(e) {
          statusEl.textContent = `Error: ${e.message}`;
        },
      });
    } catch (err) {
      statusEl.textContent = `Request failed: ${err.message}`;
    } finally {
      btnStream.disabled = btnProfile.disabled = false;
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = {
      instance_id: inst.id,
      model: String(fd.get("model") || "").trim(),
      messages: [{ role: "user", content: String(fd.get("prompt") || "") }],
      max_tokens: Number(fd.get("max_tokens") || 64),
      temperature: Number(fd.get("temperature") || 0),
      mode: String(fd.get("mode") || "isolated"),
      max_iterations: Number(fd.get("max_iterations") || 64),
    };
    btnStream.disabled = btnProfile.disabled = true;
    statusEl.textContent = "Running /start_profile -> request -> /stop_profile -> trace analysis...";
    try {
      const rec = await apiJson("/api/profiles/run", {
        method: "POST",
        body: JSON.stringify(body),
      });
      const detail = await apiJson(`/api/profiles/${encodeURIComponent(rec.profile_id)}`);
      renderProfileDetail(detail);
      statusEl.textContent = `Profile ${rec.profile_id} completed.`;
      await loadHistory();
    } catch (err) {
      statusEl.textContent = `Profile failed: ${err.message}`;
    } finally {
      btnStream.disabled = btnProfile.disabled = false;
    }
  });

  await loadHistory();
  return { destroy() {} };
}
