import { apiJson, streamSsePost } from "../api.js";
import { escapeHtml, initChart, setBarOption, setCategoryBarOption } from "../charts.js";
import { openTraceInPerfetto } from "../perfetto.js";
import { CATEGORY_COLORS, TraceTimelineViewer } from "../timeline.js";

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
        <h1 class="page-title">Interactive Timeline Profiler · ${escapeHtml(inst.name)}</h1>
        <div class="page-sub">Built-in Perfetto-style trace viewer: profile a live request and zoom straight into GPU streams, PyTorch ops, and idle bubbles</div>
      </div>
      <div id="prof-history-bar" class="history-pills"></div>
    </div>

    <div class="card">
      <form id="prof-form" class="control-bar">
        <label class="field">
          <span>Model</span>
          <input type="text" name="model" value="${escapeHtml(defaultModel)}" required />
        </label>
        <label class="field">
          <span>Prompt</span>
          <input type="text" name="prompt" value="Explain how paged attention eliminates KV cache fragmentation in 3 concise sentences." required />
        </label>
        <label class="field">
          <span>Max Tokens</span>
          <input type="number" name="max_tokens" value="32" min="1" max="1024" />
        </label>
        <label class="field">
          <span>Mode</span>
          <select name="mode">
            <option value="live_window">Live Window</option>
            <option value="isolated">Isolated (Idle Only)</option>
          </select>
        </label>
        <div class="btn-row">
          <button type="button" id="btn-stream-only" class="btn btn-secondary">Stream</button>
          <button type="submit" id="btn-profile-run" class="btn btn-primary">Profile Request</button>
        </div>
      </form>
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <span id="prof-status" class="muted" style="font-size:12px;">Ready. Click "Profile Request" to capture a trace and open the interactive timeline below.</span>
        <div id="req-badges" class="btn-row"></div>
      </div>
    </div>

    <div id="timeline-mount"></div>

    <div id="details-section" style="display:none; flex-direction:column; gap:14px;">
      <div id="analysis-kpis" class="kpi-grid-4"></div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Response Output &amp; Per-Token ITL</h3>
            <span class="card-hint">ms between consecutive tokens</span>
          </div>
          <div id="req-output" class="output-box"></div>
          <div id="chart-itl" class="chart-box-sm"></div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Execution Breakdown</h3>
            <div id="raw-actions" class="btn-row"></div>
          </div>
          <div id="chart-cat-bar" class="chart-box"></div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="tabs" style="border:none; padding:0;">
            <button class="tab-btn active" data-tab="operators">Top PyTorch Operators</button>
            <button class="tab-btn" data-tab="kernels">Top GPU Kernels</button>
            <button class="tab-btn" data-tab="gaps">GPU Idle Bubbles</button>
          </div>
          <span class="card-hint">Click any row to locate &amp; zoom in Timeline above</span>
        </div>
        <div id="analysis-table" class="table-wrap"></div>
      </div>
    </div>
  `;

  const statusEl = root.querySelector("#prof-status");
  const badgesEl = root.querySelector("#req-badges");
  const outEl = root.querySelector("#req-output");
  const timelineMount = root.querySelector("#timeline-mount");
  const detailsSection = root.querySelector("#details-section");
  const itlChart = initChart(root.querySelector("#chart-itl"));
  const catChart = initChart(root.querySelector("#chart-cat-bar"));

  let activeProfile = null;
  let timelineViewer = null;
  let activeTab = "operators";

  function renderRequestBadges(rm) {
    if (!rm) {
      badgesEl.innerHTML = "";
      return;
    }
    badgesEl.innerHTML = `
      <span class="badge">TTFT ${rm.ttft_ms ?? "—"} ms</span>
      <span class="badge badge-green">${rm.tok_per_s ?? "—"} tok/s</span>
      <span class="badge badge-amber">${rm.output_tokens} tok · E2E ${rm.e2e_ms} ms</span>
    `;
    outEl.textContent = rm.output_text || "(empty)";
    setBarOption(
      itlChart,
      (rm.itl_ms || []).map((_, i) => `#${i + 2}`),
      rm.itl_ms || [],
      "ms",
      "#58a6ff"
    );
  }

  function renderTable() {
    const rep = activeProfile?.analysis;
    const el = root.querySelector("#analysis-table");
    if (!rep) return;

    if (activeTab === "kernels") {
      el.innerHTML = rep.top_kernels.length
        ? `<table>
            <thead><tr><th>GPU Kernel</th><th>Category</th><th class="num">Calls</th><th class="num">Total (ms)</th><th class="num">% GPU</th><th class="num">Avg (us)</th></tr></thead>
            <tbody>
              ${rep.top_kernels
                .map(
                  (k) => `<tr class="clickable" data-focus-name="${escapeHtml(k.name)}">
                    <td class="mono">${escapeHtml(k.name)}</td>
                    <td><span class="badge">${escapeHtml(k.category)}</span></td>
                    <td class="num">${k.count}</td>
                    <td class="num">${k.total_ms.toFixed(3)}</td>
                    <td class="num">${k.pct_of_gpu_busy.toFixed(1)}%</td>
                    <td class="num">${k.avg_us.toFixed(1)}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>`
        : `<div class="muted" style="padding:12px;">No GPU kernel events in this trace (see PyTorch Operators tab).</div>`;
    } else if (activeTab === "operators") {
      el.innerHTML = `
        <table>
          <thead><tr><th>PyTorch Operator</th><th>Input Shapes</th><th class="num">Calls</th><th class="num">Self CPU (ms)</th><th class="num">GPU (ms)</th><th class="num">% GPU</th></tr></thead>
          <tbody>
            ${rep.top_operators
              .map(
                (o) => `<tr class="clickable" data-focus-name="${escapeHtml(o.name)}">
                  <td class="mono">${escapeHtml(o.name)}</td>
                  <td class="mono muted">${escapeHtml(o.input_dims_sample)}</td>
                  <td class="num">${o.count}</td>
                  <td class="num">${o.self_cpu_ms.toFixed(3)}</td>
                  <td class="num">${o.gpu_ms.toFixed(3)}</td>
                  <td class="num">${o.pct_of_gpu_busy.toFixed(1)}%</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
    } else {
      el.innerHTML = rep.top_idle_gaps.length
        ? `<table>
            <thead><tr><th class="num">Start (ms)</th><th class="num">Gap (ms)</th><th>Prev → Next Kernel</th><th>CPU Context</th></tr></thead>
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
        : `<div class="muted" style="padding:12px;">No GPU idle gaps ≥ 0.5 ms recorded.</div>`;
    }

    el.querySelectorAll("[data-focus-name]").forEach((row) => {
      row.addEventListener("click", () => {
        if (timelineViewer) timelineViewer.focusByName(row.dataset.focusName);
      });
    });
    el.querySelectorAll("[data-gap-start]").forEach((row) => {
      row.addEventListener("click", () => {
        if (timelineViewer) {
          timelineViewer.focusRange(Number(row.dataset.gapStart), Number(row.dataset.gapDur));
        }
      });
    });
  }

  async function openProfile(profileId) {
    statusEl.textContent = `Loading timeline for ${profileId}...`;
    const [detail, tlData] = await Promise.all([
      apiJson(`/api/profiles/${encodeURIComponent(profileId)}`),
      apiJson(`/api/profiles/${encodeURIComponent(profileId)}/timeline`),
    ]);
    activeProfile = detail;
    if (timelineViewer) timelineViewer.destroy();
    timelineViewer = new TraceTimelineViewer(timelineMount, tlData);

    const rep = detail.analysis;
    detailsSection.style.display = "flex";
    if (detail.request_metrics) renderRequestBadges(detail.request_metrics);

    if (rep) {
      const hasGpu = rep.gpu_event_count > 0;
      root.querySelector("#analysis-kpis").innerHTML = `
        <div class="kpi-card">
          <div class="kpi-label">${hasGpu ? "GPU Active %" : "Trace Span"}</div>
          <div class="kpi-value" style="color:${hasGpu ? "var(--green)" : "var(--accent)"};">${hasGpu ? `${rep.gpu_active_pct.toFixed(1)}%` : `${rep.trace_span_ms.toFixed(1)} ms`}</div>
          <div class="kpi-sub">${hasGpu ? `Idle bubble: ${rep.gpu_idle_pct.toFixed(1)}%` : "CPU operator flame trace"}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">${hasGpu ? "GPU Busy Union" : "PyTorch CPU Ops"}</div>
          <div class="kpi-value">${hasGpu ? `${rep.gpu_busy_union_ms.toFixed(2)} ms` : rep.cpu_op_count.toLocaleString()}</div>
          <div class="kpi-sub">Span: ${rep.trace_span_ms.toFixed(2)} ms</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">GPU Kernels / Syncs</div>
          <div class="kpi-value">${rep.gpu_event_count.toLocaleString()}</div>
          <div class="kpi-sub">Host sync calls: ${rep.sync_call_count}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Top Hotspot</div>
          <div class="kpi-value" style="font-size:14px;">${escapeHtml((hasGpu ? rep.top_kernels[0]?.name : rep.top_operators[0]?.name) || "—")}</div>
          <div class="kpi-sub">${hasGpu && rep.top_kernels[0] ? `${rep.top_kernels[0].total_ms} ms (${rep.top_kernels[0].pct_of_gpu_busy}%)` : rep.top_operators[0] ? `${rep.top_operators[0].self_cpu_ms} ms (${rep.top_operators[0].count} calls)` : ""}</div>
        </div>
      `;

      const primaryFile = detail.trace_files.find((f) => f.endsWith(rep.trace_file)) || detail.trace_files[0];
      const fileName = primaryFile ? primaryFile.split("/").pop() : rep.trace_file;
      const rawUrl = `/api/profiles/${encodeURIComponent(detail.profile_id)}/raw/${encodeURIComponent(fileName)}`;
      root.querySelector("#raw-actions").innerHTML = `
        <a class="btn btn-secondary btn-xs" href="${rawUrl}" download>Download .gz</a>
        <button id="btn-ext-perfetto" class="btn btn-secondary btn-xs">External Perfetto ↗</button>
      `;
      root.querySelector("#btn-ext-perfetto").addEventListener("click", () => {
        openTraceInPerfetto(rawUrl, `TraceDash ${detail.profile_id}`, fileName).catch((err) => {
          statusEl.textContent = err.message;
        });
      });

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

      activeTab = hasGpu ? "kernels" : "operators";
      root.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === activeTab));
      renderTable();
    }
    statusEl.textContent = `Loaded ${profileId}.`;
  }

  async function refreshHistory(autoLoadLatest = false) {
    const runs = (await apiJson("/api/profiles?limit=12")).filter((r) => r.status === "completed" && r.analysis);
    const bar = root.querySelector("#prof-history-bar");
    bar.innerHTML = runs
      .slice(0, 6)
      .map(
        (r) =>
          `<button class="history-pill ${activeProfile?.profile_id === r.profile_id ? "active" : ""}" data-pid="${escapeHtml(r.profile_id)}">${escapeHtml(r.profile_id)}</button>`
      )
      .join("");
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
    }
  }

  root.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      root.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeTab = btn.dataset.tab;
      renderTable();
    });
  });

  const form = root.querySelector("#prof-form");
  const btnStream = root.querySelector("#btn-stream-only");
  const btnProfile = root.querySelector("#btn-profile-run");

  btnStream.addEventListener("click", async () => {
    const fd = new FormData(form);
    detailsSection.style.display = "flex";
    outEl.textContent = "";
    statusEl.textContent = "Streaming...";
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
            statusEl.textContent = `Streamed ${s.output_tokens} tokens in ${s.e2e_ms} ms.`;
          },
          onError(e) {
            statusEl.textContent = `Error: ${e.message}`;
          },
        }
      );
    } catch (err) {
      statusEl.textContent = `Stream failed: ${err.message}`;
    } finally {
      btnStream.disabled = btnProfile.disabled = false;
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    btnStream.disabled = btnProfile.disabled = true;
    statusEl.textContent = "Capturing live profile (/start_profile → request → /stop_profile → timeline)...";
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
    } catch (err) {
      statusEl.textContent = `Profile failed: ${err.message}`;
    } finally {
      btnStream.disabled = btnProfile.disabled = false;
    }
  });

  await refreshHistory(true);
  return {
    destroy() {
      if (timelineViewer) timelineViewer.destroy();
    },
  };
}
