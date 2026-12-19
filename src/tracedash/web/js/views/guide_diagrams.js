/**
 * Precision HTML/CSS Native Timeline Renderer + Deep Engineering Playbooks for:
 *   1. Pure LLM Serving (vLLM) — 5-Track Anatomy + 4 Before/After Case Studies
 *   2. Multimodal Serving (vLLM-Omni) — Multi-Stage DAG + 4 Before/After Case Studies (Audio + Diffusion)
 *   3. Single-Kernel Microarchitecture (Kernel Studio) — RDNA3.5 Geometry + Hidden Latency + 4 Real Kernel Cases
 *
 * Uses strict fixed-pixel CSS typography (11px Maple Mono) and percentage-positioned
 * flex/grid bars with ellipsis clipping so text NEVER scales up into giant cartoon fonts
 * and NEVER overlaps neighboring bars on 1080p, 2K, or 4K monitors.
 */

import { escapeHtml } from "../charts.js";

/**
 * Render a crisp, Perfetto/RCV-grade HTML/CSS timeline diagram from declarative track data.
 */
export function renderCssTimeline(spec) {
  const ticks = spec.ticks || [];
  const markers = spec.markers || [];
  const tracks = spec.tracks || [];
  const notes = spec.notes || [];

  const rulerHtml = ticks
    .map((tk) => `<span class="dtl-tick mono">${escapeHtml(tk)}</span>`)
    .join("");

  const markerTagsHtml = markers
    .map((m) => {
      const rightSide = Number(m.pct) > 72;
      const cls = rightSide ? "dtl-marker-tag dtl-marker-tag-left mono" : "dtl-marker-tag mono";
      return `<span class="${cls}" style="left:${m.pct}%;background:${m.color || "var(--accent)"};color:${m.fg || "#0f172a"};">${escapeHtml(m.label)}</span>`;
    })
    .join("");

  const markerLinesHtml = markers
    .map(
      (m) =>
        `<div class="dtl-marker-line" style="left:${m.pct}%;border-color:${m.color || "var(--accent)"};"></div>`
    )
    .join("");

  const tracksHtml = tracks
    .map((tr) => {
      const barsHtml = (tr.bars || [])
        .map((b) => {
          const cls =
            b.kind === "stall"
              ? "dtl-bar dtl-bar-stall"
              : b.kind === "bubble"
                ? "dtl-bar dtl-bar-bubble"
                : b.kind === "hidden"
                  ? "dtl-bar dtl-bar-hidden"
                  : "dtl-bar";
          const styleParts = [`left:${b.left}%`, `width:${b.width}%`];
          if (b.bg && !b.kind) styleParts.push(`background:${b.bg}`);
          if (b.fg) styleParts.push(`color:${b.fg}`);
          const tip = b.title || b.text || "";
          return `<div class="${cls}" style="${styleParts.join(";")}" title="${escapeHtml(tip)}"><span>${escapeHtml(b.text || "")}</span></div>`;
        })
        .join("");

      const statesHtml = (tr.states || []).length
        ? `<div class="dtl-state-strip">${tr.states
            .map(
              (s) =>
                `<span class="dtl-state-seg" style="left:${s.left}%;width:${s.width}%;background:${s.color};" title="${escapeHtml(s.label || "")}"></span>`
            )
            .join("")}</div>`
        : "";

      return `
        <div class="dtl-row ${tr.states?.length ? "dtl-row-tall" : ""}">
          <div class="dtl-label">
            <span class="dtl-label-main mono" style="${tr.color ? `color:${tr.color};` : ""}">${escapeHtml(tr.label)}</span>
            ${tr.sub ? `<span class="dtl-label-sub">${escapeHtml(tr.sub)}</span>` : ""}
          </div>
          <div class="dtl-lane">
            <div class="dtl-bars">${barsHtml}</div>
            ${statesHtml}
          </div>
        </div>
      `;
    })
    .join("");

  const notesHtml = notes.length
    ? `<div class="dtl-notes">${notes
        .map((n) => {
          const cls =
            n.tone === "bad"
              ? "dtl-note-bad"
              : n.tone === "good"
                ? "dtl-note-good"
                : "dtl-note-info";
          return `<span class="dtl-note ${cls}">${escapeHtml(n.text)}</span>`;
        })
        .join("")}</div>`
    : "";

  return `
    <div class="dtl-root">
      <div class="dtl-ruler-row">
        <div class="dtl-corner mono">${escapeHtml(spec.header || "Tracks")}</div>
        <div class="dtl-ruler">${rulerHtml}</div>
      </div>
      ${
        markers.length
          ? `<div class="dtl-milestone-row"><div class="dtl-corner mono">Milestones</div><div class="dtl-milestone-lane">${markerTagsHtml}</div></div>`
          : ""
      }
      <div class="dtl-body">
        ${markers.length ? `<div class="dtl-markers-layer">${markerLinesHtml}</div>` : ""}
        ${tracksHtml}
      </div>
      ${notesHtml}
    </div>
  `;
}

// ============================================================================
// 1. PURE LLM (vLLM) PLAYBOOK — 5-Track Anatomy + 4 Deep Optimization Cases
// ============================================================================
export function getLlmGuideData(isZh) {
  return {
    introTitle: isZh
      ? "纯文本 LLM 推理剖析指南（vLLM 时间轴泳道与实战优化）"
      : "LLM Serving Analysis Guide (vLLM Swimlanes & Optimization Playbook)",
    introSub: isZh
      ? "从站内 5 条泳道的结构与分工讲起，结合 4 类高频生产瓶颈（Host Sync 空泡、Eager 发射碎缝、长上下文 Chunked Prefill 抖动、显存带宽天花板与 KV 抢占），逐一展示优化前后时间轴对比与实操参数。"
      : "Master all 5 vLLM timeline tracks and diagnose 4 production bottlenecks (Host Sync bubbles, Eager launch overhead, Chunked Prefill tail spikes, and memory-bandwidth / KV preemption ceilings).",
    actionLabel: isZh ? "打开「时间轴分析」实操 →" : "Open Timeline Profiler →",
    actionView: "vllm_profiler",

    overview: {
      title: isZh
        ? "一、vLLM 站内时间轴 5 条核心泳道全景（一次 Prefill → Continuous Decode 请求）"
        : "1. vLLM 5-Track Timeline Anatomy (Prefill -> Continuous Decode)",
      caption: isZh
        ? "所有轨道严格对齐同一时间横轴（ms / µs）。定位问题遵循「自上而下垂直对齐」法则：先看 Track 1 区分 Prefill 与 Decode → 再看 Track 2 主计算流是否有红色空泡 → 垂直往下在 Track 4 & 5 找同步阻塞或慢 CPU 算子。"
        : "All 5 tracks share one aligned time axis. Follow top-down vertical alignment: locate Prefill/Decode in Track 1 -> spot idle bubbles in Track 2 -> trace vertically into Track 4 & 5.",
      diagram: {
        header: "Tracks (ms)",
        ticks: ["+0 ms", "+12 ms", "+24 ms", "+36 ms", "+48 ms", "+60 ms"],
        markers: [
          { pct: 36, color: "#ec4899", fg: "#fff", label: "TTFT 21ms" },
          { pct: 60, color: "#38bdf8", fg: "#0f172a", label: "Decode Δt=12ms (83 tok/s)" },
        ],
        tracks: [
          {
            label: "1. Step Annotations",
            sub: isZh ? "宏观阶段标尺" : "Step markers",
            color: "#f472b6",
            bars: [
              { left: 0, width: 35, text: "Prefill (execute_ctx_1 · 21ms)", bg: "#ec4899", fg: "#fff" },
              { left: 37, width: 20, text: "Decode #1 (12ms)", bg: "#a855f7", fg: "#fff" },
              { left: 58, width: 20, text: "Decode #2 (12ms)", bg: "#a855f7", fg: "#fff" },
              { left: 79, width: 20, text: "Decode #3 (12ms)", bg: "#a855f7", fg: "#fff" },
            ],
          },
          {
            label: "2. GPU Stream Main",
            sub: isZh ? "核心算力流" : "Primary compute",
            color: "#38bdf8",
            bars: [
              { left: 0.5, width: 13, text: "QKV GEMM", bg: "#38bdf8", fg: "#0f172a" },
              { left: 14, width: 10, text: "FlashAttn", bg: "#a78bfa", fg: "#0f172a" },
              { left: 24.5, width: 10, text: "MLP GEMM", bg: "#38bdf8", fg: "#0f172a" },
              { left: 34.8, width: 2.2, text: "", kind: "bubble", title: "Step 间空泡 1.3ms" },
              { left: 37.2, width: 6, text: "GEMV", bg: "#38bdf8", fg: "#0f172a" },
              { left: 43.5, width: 5, text: "Attn", bg: "#a78bfa", fg: "#0f172a" },
              { left: 48.8, width: 3.2, text: "Norm", bg: "#34d399", fg: "#0f172a" },
              { left: 52.3, width: 4.5, text: "MLP", bg: "#38bdf8", fg: "#0f172a" },
              { left: 57, width: 1.2, text: "", kind: "bubble" },
              { left: 58.3, width: 6, text: "GEMV", bg: "#38bdf8", fg: "#0f172a" },
              { left: 64.6, width: 5, text: "Attn", bg: "#a78bfa", fg: "#0f172a" },
              { left: 69.9, width: 3.2, text: "Norm", bg: "#34d399", fg: "#0f172a" },
              { left: 73.4, width: 4.5, text: "MLP", bg: "#38bdf8", fg: "#0f172a" },
              { left: 78.1, width: 1.2, text: "", kind: "bubble" },
              { left: 79.4, width: 6, text: "GEMV", bg: "#38bdf8", fg: "#0f172a" },
              { left: 85.7, width: 5, text: "Attn", bg: "#a78bfa", fg: "#0f172a" },
              { left: 91, width: 3.2, text: "Norm", bg: "#34d399", fg: "#0f172a" },
              { left: 94.5, width: 4.5, text: "MLP", bg: "#38bdf8", fg: "#0f172a" },
            ],
          },
          {
            label: "3. GPU Stream Aux",
            sub: isZh ? "异步小拷贝" : "Async D2H",
            color: "#94a3b8",
            bars: [
              { left: 32, width: 4, text: "copy4B", bg: "#64748b", fg: "#f8fafc", title: "异步取回 4B sampled_token_id" },
              { left: 55, width: 3, text: "copy", bg: "#64748b", fg: "#f8fafc" },
              { left: 76, width: 3, text: "copy", bg: "#64748b", fg: "#f8fafc" },
              { left: 96, width: 3, text: "copy", bg: "#64748b", fg: "#f8fafc" },
            ],
          },
          {
            label: "4. Host Sync Calls",
            sub: isZh ? "同步阻塞点" : "Sync points",
            color: "#fbbf24",
            bars: [
              { left: 34.8, width: 2.2, text: "Sync", bg: "#fbbf24", fg: "#0f172a", title: "hipStreamSynchronize" },
              { left: 57, width: 1.2, text: "S", bg: "#fbbf24", fg: "#0f172a" },
              { left: 78.1, width: 1.2, text: "S", bg: "#fbbf24", fg: "#0f172a" },
            ],
          },
          {
            label: "5. PyTorch CPU Ops",
            sub: isZh ? "算子调用栈" : "CPU dispatch",
            color: "#60a5fa",
            bars: [
              { left: 0, width: 34, text: "vllm::forward -> linear -> flash_attn -> silu_and_mul", bg: "#2563eb", fg: "#f8fafc" },
              { left: 37, width: 19.5, text: "decode_step -> paged_attn", bg: "#0284c7", fg: "#f8fafc" },
              { left: 58, width: 19.5, text: "decode_step -> paged_attn", bg: "#0284c7", fg: "#f8fafc" },
              { left: 79, width: 19.5, text: "decode_step -> paged_attn", bg: "#0284c7", fg: "#f8fafc" },
            ],
          },
        ],
        notes: isZh
          ? [
              { tone: "info", text: "Prefill = 算力密集（大矩阵 GEMM/FlashAttn 主导 TTFT）" },
              { tone: "info", text: "Decode = 显存带宽密集（每步读全量权重 + KV Cache，Δt 决定 tok/s）" },
              { tone: "good", text: "Aux 流与 Main 流重叠属正常异步回传，重点只看 Main 流的红色空泡" },
            ]
          : [
              { tone: "info", text: "Prefill = Compute-bound (large GEMM/FlashAttn drives TTFT)" },
              { tone: "info", text: "Decode = Bandwidth-bound (reads full weights + KV every step; 1000/Δt = tok/s)" },
              { tone: "good", text: "Aux stream overlapping Main stream is normal async token readback" },
            ],
      },
      walkthrough: isZh
        ? [
            { title: "Step 1 · 区分算力受限 vs 调度受限", body: "先看顶部 KPI「GPU Active %」：若 ≥ 88%，说明 GPU 一直在干活，瓶颈在算子本身或显存带宽（应考虑 FP8/INT4 量化或进单算子工作台优化热点 Kernel）；若 < 80%，说明有大量空泡，优先查 Host Sync 和 Python 发射。" },
            { title: "Step 2 · 量化单步 Decode 速度", body: "放大连续 Decode 区域，按住 Shift 拖拽量取相邻两步起始点 Δt（如 12 ms），1000 / Δt = 83.3 tok/s。再对比单步内 GPU Busy 时间（如 10.5 ms），就能算出「CPU 调度与步间开销 = 1.5 ms（12.5%）」。" },
            { title: "Step 3 · 区分正常 Aux 重叠与真瓶颈", body: "ROCm 上 Aux 流的 __amd_rocclr_copyBuffer.kd 常把等待主计算流事件的时间算进切片长度，显得很长；但只要 Main 流严丝合缝，这完全不拖慢吞吐——切勿被 Aux 流时长误导！" },
            { title: "Step 4 · 算子分类占比与 A/B Diff 闭环", body: "看时间轴下方的「算子分类分布」：正常 Decode 应由 GEMM (55%–70%) 与 Attention (15%–25%) 主导；若 Norm/Elementwise 或 Memory Copy 超过 20%，立即做算子融合或排查多余拷贝，再用「Trace 对比」验证 A/B 加速比。" },
          ]
        : [
            { title: "Step 1 · Compute-Bound vs Host-Bound Split", body: "Check GPU Active % first: >=88% means GPU is saturated (optimize kernels or quantize weights); <80% points to Host Sync stalls or Python launch gaps." },
            { title: "Step 2 · Measure Real Step Δt", body: "Shift+drag between consecutive Decode steps: 1000 / Δt(ms) = real tok/s. Subtract GPU busy time per step to isolate scheduler overhead." },
            { title: "Step 3 · Ignore Benign Aux Stream Overlap", body: "On ROCm, Aux copyBuffer slices include wait-on-event time while running parallel to Main compute — always judge idle bubbles on GPU Stream Main." },
            { title: "Step 4 · Category Mix & A/B Diff", body: "Healthy decode is dominated by GEMM (55-70%) and Attention (15-25%). If Norm/Elementwise or Memcpy exceeds 20%, fuse ops and verify with Trace Diff." },
          ],
    },

    cases: [
      {
        id: "llm-host-sync",
        badge: isZh ? "vLLM 案例 1 · 同步阻塞空泡" : "vLLM Case 1 · Host Sync Bubbles",
        title: isZh
          ? "案例 1：消除每步 .item() / hipStreamSynchronize 同步停顿（GPU Active 61% → 93%，Decode +48%）"
          : "Case 1: Eliminating Per-Step .item() / hipStreamSynchronize Stalls (Active 61% -> 93%)",
        summary: isZh
          ? "在自定义采样器、LogitsProcessor、早停条件或调试打印中若不小心调用了 tensor.item() / .cpu()，CPU 线程会被迫阻塞等待 GPU 排空当前所有指令，排空后 GPU 又要反过来干等 CPU 重新走完 Python 代码下发下一批 Kernel——形成经典的「双向乒乓空泡」。"
          : "Hidden .item() or blocking .cpu() calls mid-forward force CPU to wait for GPU drain, then GPU idles while CPU dispatches the next layers — classic ping-pong sync bubbles.",
        beforeTitle: isZh ? "优化前（Before）：每步 2 次同步阻塞 → GPU Active 61.4%（38 tok/s）" : "Before: 2 Mid-Step Syncs -> GPU Active 61.4% (38 tok/s)",
        afterTitle: isZh ? "优化后（After）：non_blocking=True + 延迟步末回传 → GPU Active 93.2%（56 tok/s）" : "After: non_blocking=True + Deferred Readback -> GPU Active 93.2% (56 tok/s)",
        beforeDiagram: {
          header: "Before (26.3ms)",
          ticks: ["0ms", "6ms", "13ms", "20ms", "26ms"],
          tracks: [
            {
              label: "GPU Main",
              color: "#38bdf8",
              bars: [
                { left: 0, width: 22, text: "Layers 0..17", bg: "#38bdf8", fg: "#0f172a" },
                { left: 22, width: 18, text: "空泡 4.7ms", kind: "bubble" },
                { left: 40, width: 22, text: "Layers 18..35", bg: "#a78bfa", fg: "#0f172a" },
                { left: 62, width: 18, text: "空泡 4.7ms", kind: "bubble" },
                { left: 80, width: 18, text: "LM Head + Sample", bg: "#34d399", fg: "#0f172a" },
              ],
            },
            {
              label: "Host Sync",
              color: "#fbbf24",
              bars: [
                { left: 22, width: 12, text: "hipStreamSync", bg: "#fbbf24", fg: "#0f172a" },
                { left: 62, width: 12, text: ".item() Sync", bg: "#fbbf24", fg: "#0f172a" },
              ],
            },
            {
              label: "CPU Launch",
              color: "#60a5fa",
              bars: [
                { left: 0, width: 21, text: "Dispatch 0..17", bg: "#2563eb", fg: "#f8fafc" },
                { left: 34, width: 27, text: "Wait + Dispatch 18..35", bg: "#2563eb", fg: "#f8fafc" },
                { left: 74, width: 24, text: "Sample", bg: "#2563eb", fg: "#f8fafc" },
              ],
            },
          ],
          notes: [{ tone: "bad", text: isZh ? "症状：红色 GPU 空泡正下方精准对齐黄色 Host Sync 块" : "Symptom: Yellow Host Sync sits directly below red GPU bubble" }],
        },
        afterDiagram: {
          header: "After (17.8ms)",
          ticks: ["0ms", "6ms", "13ms", "20ms", "26ms"],
          markers: [{ pct: 68, color: "#22c55e", fg: "#0f172a", label: "-8.5ms 提前完工" }],
          tracks: [
            {
              label: "GPU Main",
              color: "#38bdf8",
              bars: [
                { left: 0, width: 22, text: "Layers 0..17", bg: "#38bdf8", fg: "#0f172a" },
                { left: 22.5, width: 22, text: "Layers 18..35", bg: "#a78bfa", fg: "#0f172a" },
                { left: 45, width: 18, text: "LM Head + Sample", bg: "#34d399", fg: "#0f172a" },
              ],
            },
            {
              label: "Host Sync",
              color: "#fbbf24",
              bars: [{ left: 63.5, width: 3, text: "A", bg: "#64748b", fg: "#f8fafc", title: "仅步末 1 次异步事件查询" }],
            },
            {
              label: "CPU Launch",
              color: "#60a5fa",
              bars: [
                { left: 0, width: 42, text: "CPU 持续提前把全层 Kernel 塞满队列（零等待！）", bg: "#10b981", fg: "#0f172a" },
              ],
            },
          ],
          notes: [{ tone: "good", text: isZh ? "效果：CPU 发射始终跑在 GPU 前面，GPU 主流无缝衔接！" : "Result: CPU stays ahead of GPU; zero mid-step bubbles!" }],
        },
        metrics: [
          [isZh ? "GPU 有效活跃度" : "GPU Active %", "61.4%", "93.2%", "+31.8 pp"],
          [isZh ? "单步 Decode Δt" : "Decode Step Δt", "26.3 ms", "17.8 ms", "1.48x"],
          [isZh ? "单流解码速度" : "Decode Speed", "38.0 tok/s", "56.2 tok/s", "+47.9%"],
          [isZh ? "每步同步阻塞次数" : "Host Syncs / Step", "3 次", "0 次阻塞", "消除乒乓停顿"],
        ],
        takeaway: isZh
          ? "落地修改要点：① 全局检索模型 forward / sampler 中的 .item()、.tolist()、torch.nonzero()（动态输出 shape 会强制同步！）；② 所有 D2H 拷贝显式传 non_blocking=True 并配合 pinned memory；③ vLLM 开启 async output processing 让本步后处理与下一步 GPU 推理重叠。"
          : "Action checklist: audit forward/sampler for .item(), .tolist(), torch.nonzero(); use pinned memory + non_blocking=True; keep vLLM async output processing enabled.",
      },
      {
        id: "llm-graph-fusion",
        badge: isZh ? "vLLM 案例 2 · CPU 发射瓶颈与算子融合" : "vLLM Case 2 · Launch-Bound & Fusion",
        title: isZh
          ? "案例 2：Eager 零碎小算子发射碎缝 vs HIP/CUDA Graph + 融合算子（小模型提速 1.6x）"
          : "Case 2: Eager Micro-Kernel Launch Gaps vs HIP/CUDA Graph + Operator Fusion",
        summary: isZh
          ? "0.6B–4B 小模型单流 Decode 时，单层 Norm / RoPE / Add / SiLU 在 GPU 上只需 4–8 µs，但 Python Eager 下 CPU 发射一次 hipLaunchKernel 要花 15–25 µs，导致时间轴出现「下方 CPU 满载、上方 GPU 碎成细针」的典型 Launch-bound 形态。"
          : "Small models (0.6B–4B) execute elementwise kernels in 4–8 µs while Python Eager launch takes 15–25 µs, creating solid CPU bars above needle-thin fragmented GPU slices.",
        beforeTitle: isZh ? "优化前（--enforce-eager）：每层十几个小 Kernel，满屏微秒级发射缝隙" : "Before (--enforce-eager): Fragmented Microsecond Launch Gaps",
        afterTitle: isZh ? "优化后（HIP Graph + fused_add_rms_norm）：单次 Graph 重放，Kernel 首尾紧贴！" : "After (HIP Graph + Fused Ops): Single Graph Replay, Back-to-Back Kernels!",
        beforeDiagram: {
          header: "Eager (1.0 ms)",
          ticks: ["0 µs", "250 µs", "500 µs", "750 µs", "1000 µs"],
          tracks: [
            {
              label: "GPU Main",
              color: "#38bdf8",
              bars: [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [
                { left: i * 12.2, width: 3.5, text: i % 2 ? "Op" : "GEMM", bg: i % 2 ? "#34d399" : "#38bdf8", fg: "#0f172a" },
                { left: i * 12.2 + 3.7, width: 8.2, text: "", kind: "bubble", title: "CPU 发射空泡 ~18µs" },
              ]),
            },
            {
              label: "PyTorch CPU",
              color: "#60a5fa",
              bars: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
                left: i * 12.2,
                width: 11.8,
                text: "aten::launch",
                bg: "#2563eb",
                fg: "#f8fafc",
              })),
            },
          ],
          notes: [{ tone: "bad", text: isZh ? "判别特征：下方 CPU 轨 100% 铺满，上方 GPU 轨却只有 30% 细针块" : "Signature: CPU track 100% solid while GPU track is only ~30% thin needles" }],
        },
        afterDiagram: {
          header: "HIP Graph (0.42 ms)",
          ticks: ["0 µs", "250 µs", "500 µs", "750 µs", "1000 µs"],
          markers: [{ pct: 43, color: "#22c55e", fg: "#0f172a", label: "提前 58% 完工" }],
          tracks: [
            {
              label: "GPU Main",
              color: "#38bdf8",
              bars: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
                left: i * 5.2,
                width: 4.9,
                text: i % 2 ? "F" : "G",
                bg: i % 2 ? "#10b981" : "#38bdf8",
                fg: "#0f172a",
                title: "Graph 连续重放零缝隙",
              })),
            },
            {
              label: "CPU Graph",
              color: "#10b981",
              bars: [{ left: 0, width: 10, text: "hipGraphLaunch", bg: "#10b981", fg: "#0f172a" }],
            },
          ],
          notes: [{ tone: "good", text: isZh ? "单次 hipGraphLaunch 打包整步 400+ Kernel，消灭几乎所有 Python 调度开销" : "One hipGraphLaunch replays 400+ kernels back-to-back with near-zero CPU overhead" }],
        },
        metrics: [
          [isZh ? "每步 CPU 发射调用数" : "CPU Launches / Step", "420 次", "1 次 Graph", "-99.7%"],
          [isZh ? "发射碎缝占比" : "Launch Gap Share", "38.5%", "< 3.5%", "-35 pp"],
          [isZh ? "适用建议" : "When to Enable", "仅调试时开 --enforce-eager", "生产务必开启 Graph + 融合", "小模型收益最大"],
        ],
        takeaway: isZh
          ? "排查提示：不要被单个小算子耗时小迷惑——400 个 5 µs 小算子每个带 18 µs 发射缝就是整整 7.2 ms！除了去掉 --enforce-eager 开启 Graph，还可把 Residual Add + RMSNorm + Quant 融合成单个自定义算子，顺便省掉 2 次 HBM/GTT 中间读写。"
          : "400 tiny ops × 18 µs launch gap = 7.2 ms wasted every step! Disable --enforce-eager to enable graphs and fuse Residual+RMSNorm+Quant.",
      },
      {
        id: "llm-chunked-prefill",
        badge: isZh ? "vLLM 案例 3 · 长 Prompt 混跑与 P99 抖动" : "vLLM Case 3 · Chunked Prefill & P99 ITL",
        title: isZh
          ? "案例 3：长上下文 Prefill 卡死同批 Decode → 开启 Chunked Prefill 把 P99 ITL 从 185ms 压回 24ms"
          : "Case 3: Long Prefill Blocking Concurrent Decode -> Chunked Prefill Cuts P99 ITL from 185ms to 24ms",
        summary: isZh
          ? "在多并发线上服务中，如果突然进来一条 4,096 Token 的长文档请求，未开启 Chunked Prefill 时 GPU 会一口气花 180ms 跑完它的 Prefill，期间同批所有正在吐字的用户的 Decode 全部被迫卡顿冻结（Overview 页的 P99 Decode Speed 突然暴跌成 5 tok/s）！"
          : "Without Chunked Prefill, a sudden 4k-token prompt monopolizes the GPU for 180ms, freezing every active Decode user and collapsing P99 Decode Speed.",
        beforeTitle: isZh ? "优化前（无分块 Prefill）：4k 长 Prefill 独占 180ms → 正在 Decode 的用户卡顿掉速" : "Before (Monolithic Prefill): 4k Prefill Blocks GPU 180ms -> Severe Decode Stall",
        afterTitle: isZh ? "优化后（--enable-chunked-prefill, max_num_batched_tokens=512）：切片穿插 + Prefix Cache" : "After (Chunked Prefill 512 + Prefix Cache): Smooth Interleaved Decode (P99 ITL 24ms)",
        beforeDiagram: {
          header: "Monolithic (240ms)",
          ticks: ["0ms", "60ms", "120ms", "180ms", "240ms"],
          tracks: [
            {
              label: "User A (Decode)",
              color: "#34d399",
              bars: [
                { left: 0, width: 7, text: "Tok1", bg: "#34d399", fg: "#0f172a" },
                { left: 8, width: 76, text: "被迫冻结等待 185ms！(P99 ITL 尖峰)", kind: "bubble" },
                { left: 85, width: 7, text: "Tok2", bg: "#34d399", fg: "#0f172a" },
                { left: 93, width: 7, text: "Tok3", bg: "#34d399", fg: "#0f172a" },
              ],
            },
            {
              label: "User B (4k Prefill)",
              color: "#ec4899",
              bars: [{ left: 8, width: 76, text: "整块 4096-tok Prefill 独占整卡 GPU (180ms)", bg: "#ec4899", fg: "#fff" }],
            },
          ],
          notes: [{ tone: "bad", text: isZh ? "Overview 现象：Decode P50 正常，但 Decode P99 出现断崖式下探！" : "Overview symptom: Healthy P50 Decode, catastrophic P99 Decode drops!" }],
        },
        afterDiagram: {
          header: "Chunked (240ms)",
          ticks: ["0ms", "60ms", "120ms", "180ms", "240ms"],
          tracks: [
            {
              label: "User A (Decode)",
              color: "#34d399",
              bars: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
                left: i * 12.2,
                width: 4,
                text: `T${i + 1}`,
                bg: "#34d399",
                fg: "#0f172a",
              })),
            },
            {
              label: "User B (Chunk 512)",
              color: "#ec4899",
              bars: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
                left: i * 12.2 + 4.3,
                width: 7.4,
                text: `P${i + 1}`,
                bg: "#ec4899",
                fg: "#fff",
              })),
            },
          ],
          notes: [{ tone: "good", text: isZh ? "Decode 与 512-tok Prefill 块合并进同一批计算，同时提升 GEMM 算力利用率且消除卡顿！" : "512-tok Prefill chunks piggyback on Decode steps, boosting GEMM utilization and eliminating stalls!" }],
        },
        metrics: [
          ["Decode P99 ITL", "185 ms (5.4 tok/s)", "24 ms (41.7 tok/s)", "7.7x 更稳"],
          ["Prefix Cache 命中 TTFT", "180 ms", "22 ms (复用历史KV)", "8.2x"],
          [isZh ? "核心开关" : "Key Flags", "默认整块", "--enable-chunked-prefill --enable-prefix-caching", "生产必开"],
        ],
        takeaway: isZh
          ? "调优建议：在 TraceDash 总览里同时观察 Decode P50 与 P99，一旦两者差距拉大到 3 倍以上且伴随 Prompt Throughput 尖峰，90% 是长 Prefill 抢占所致——合理设置 --max-num-batched-tokens（如 1024 或 2048）即可把 P99 拉平。"
          : "Whenever P99 Decode speed drops >3x below P50 during prompt bursts, tune --max-num-batched-tokens (1024–2048) with chunked prefill + prefix caching.",
      },
      {
        id: "llm-bw-roofline",
        badge: isZh ? "vLLM 案例 4 · gfx1151 统一内存带宽屋顶线" : "vLLM Case 4 · gfx1151 Memory Bandwidth Ceiling",
        title: isZh
          ? "案例 4：算清本机 gfx1151 带宽屋顶线 — 为什么 GPU Busy=98% 还是只能跑 25 tok/s？"
          : "Case 4: Calculating Your gfx1151 Bandwidth Roofline — Why 98% GPU Busy Still Caps at 25 tok/s",
        summary: isZh
          ? "很多新手看到 GPU 遥测页 Busy 98%、时间轴里也没空泡，疑惑为什么单流 Decode 速度卡死在 ~25 tok/s 上不去。这是因为 Batch=1 Decode 是纯「显存/统一内存带宽受限」——每吐 1 个 Token 必须把整个模型权重从 LPDDR5X (GTT) 搬进计算核心一遍！"
          : "At Batch=1 Decode with 98% GPU Busy and zero idle bubbles, speed is bounded purely by memory bandwidth reading all model weights per token.",
        beforeTitle: isZh ? "BF16 权重（Qwen3.5-4B ≈ 8.0 GB）：每次 Decode 搬运 8 GB / ~212 GB/s ≈ 理论上限 26 tok/s" : "BF16 Weights (4B ≈ 8.0 GB): 8 GB / ~212 GB/s ≈ 26 tok/s Theoretical Ceiling",
        afterTitle: isZh ? "FP8 / INT4 权重量化（≈ 2.5–4.0 GB）+ 批处理复用：单流翻倍至 50+ tok/s，总吞吐 4x！" : "FP8 / INT4 Weights (2.5–4.0 GB) + Batching: 50+ tok/s Single-Stream, 4x Aggregate!",
        beforeDiagram: {
          header: "BF16 Decode (38ms)",
          ticks: ["0ms", "10ms", "20ms", "30ms", "38ms"],
          tracks: [
            {
              label: "内存搬运 (8.0 GB)",
              color: "#f59e0b",
              bars: [{ left: 0, width: 96, text: "LPDDR5X 满带宽搬运 BF16 权重 (212 GB/s 顶墙)", bg: "#f59e0b", fg: "#0f172a" }],
            },
            {
              label: "CU 实际算力",
              color: "#10b981",
              bars: [{ left: 0, width: 12, text: "算力仅用 ~8%", bg: "#10b981", fg: "#0f172a" }],
            },
          ],
          notes: [{ tone: "info", text: isZh ? "公式：理论极限 tok/s ≈ 实测有效带宽 (GB/s) ÷ 活跃权重体积 (GB)" : "Formula: Ceiling tok/s ≈ Effective Bandwidth (GB/s) / Active Weight Size (GB)" }],
        },
        afterDiagram: {
          header: "INT4/FP8 (18ms)",
          ticks: ["0ms", "10ms", "20ms", "30ms", "38ms"],
          markers: [{ pct: 48, color: "#22c55e", fg: "#0f172a", label: "搬运量减半 → 2.1x 提速" }],
          tracks: [
            {
              label: "内存搬运 (3.8 GB)",
              color: "#38bdf8",
              bars: [{ left: 0, width: 47, text: "FP8 / AWQ 权重搬运量直降 50%+", bg: "#38bdf8", fg: "#0f172a" }],
            },
            {
              label: "Batch=8 复用",
              color: "#10b981",
              bars: [{ left: 0, width: 52, text: "1 次读权重算 8 个请求 → 系统总吞吐暴涨 6x！", bg: "#10b981", fg: "#0f172a" }],
            },
          ],
          notes: [{ tone: "good", text: isZh ? "当你看到 GPU Active > 90% 且已逼近带宽极限，唯一突破口就是量化 / 投机解码 (MTP) / 提高 Batch！" : "Once Active > 90% near bandwidth ceiling, use quantization, speculative decoding (MTP), or higher batching!" }],
        },
        metrics: [
          [isZh ? "每步权重读取量 (4B)" : "Weight Read / Step (4B)", "8.0 GB (BF16)", "2.5–4.0 GB (INT4/FP8)", "2x–3x 减负"],
          [isZh ? "本机 gfx1151 单流极限" : "gfx1151 Single-Stream Cap", "~26 tok/s", "~52–75 tok/s", "直接突破物理墙"],
          [isZh ? "KV Cache 满载告警" : "KV Preemption Guard", "KV=100% 驱逐重算", "FP8 KV + 留足 MemAvailable", "避免 Swap 拖垮"],
        ],
        takeaway: isZh
          ? "黄金法则：拿到一台新 GPU 先算一遍「有效带宽 ÷ 权重体积」。如果实测 Decode 速度已经达到理论极限的 75%–85%，就别再死磕 Python 调度了，直接上 FP8/AWQ 量化、投机解码（Speculative Decoding）或把并发 Batch 拉起来！"
          : "Rule of thumb: always compute Effective Bandwidth / Weight GB first. At 75–85% of that ceiling, switch focus to FP8/INT4 quantization, speculative decoding, or batching.",
      },
    ],
  };
}

// ============================================================================
// 2. MULTIMODAL OMNI (vLLM-Omni) PLAYBOOK — Multi-Stage DAG + 4 Deep Cases
// ============================================================================
export function getOmniGuideData(isZh) {
  return {
    introTitle: isZh
      ? "多模态 Omni 流水线剖析指南（vLLM-Omni 跨阶段 DAG、音频与 Diffusion 实战）"
      : "Multimodal Omni Pipeline Guide (Multi-Stage DAG, Streaming Audio & Diffusion)",
    introSub: isZh
      ? "全面拆解 vLLM-Omni 多阶段异构架构（Thinker / Talker / Code2Wav 及 TextEnc / DiT / VAE），通过 4 组完整优化前后对比掌握 AUDIO_TTFP、AUDIO_RTF、Connector 拥堵与 Diffusion 提速策略。"
      : "Master vLLM-Omni multi-stage asynchronous pipelines (Thinker/Talker/Code2Wav and TextEnc/DiT/VAE) with 4 Before/After case studies covering AUDIO_TTFP, RTF/Underrun, Connector bottlenecks, and Cache-DiT.",
    actionLabel: isZh ? "去「推理总览 / Omni DAG」查看 →" : "Open Omni Overview & DAG →",
    actionView: "vllm_overview",

    overview: {
      title: isZh
        ? "一、vLLM-Omni 跨阶段异步流式流水线全景（Stage 0 AR → Connector → Stage 1 Code2Wav → 播放）"
        : "1. vLLM-Omni Multi-Stage Async Streaming Pipeline Anatomy",
      caption: isZh
        ? "Omni 模型本质是一条多进程 GPU 接力流水线。必须分清 3 个时间里程碑：TTFT（首字文本）、AUDIO_TTFP（首段可播放音频到达，决定开口快慢）以及稳态阶段每个 Chunk 的产出是否跑赢播放消耗（RTF < 1.0）。"
        : "Omni models run as an asynchronous multi-stage relay. Track 3 milestones: TTFT (first text), AUDIO_TTFP (first playable audio chunk), and steady-state production rate vs real-time playback (RTF < 1.0).",
      diagram: {
        header: "Omni Stages (ms)",
        ticks: ["0 ms", "200 ms", "400 ms", "600 ms", "800 ms", "1000 ms"],
        markers: [
          { pct: 12, color: "#ec4899", fg: "#fff", label: "TTFT 120ms" },
          { pct: 36, color: "#22c55e", fg: "#0f172a", label: "AUDIO_TTFP 360ms" },
        ],
        tracks: [
          {
            label: "Stage 0 · Talker AR",
            sub: isZh ? "生成音频 Codec" : "Codec tokens",
            color: "#38bdf8",
            bars: [
              { left: 0, width: 11, text: "Prefill", bg: "#ec4899", fg: "#fff" },
              { left: 11.5, width: 14, text: "Chunk 0 (25帧)", bg: "#38bdf8", fg: "#0f172a" },
              { left: 26, width: 18, text: "Chunk 1 (50帧)", bg: "#38bdf8", fg: "#0f172a" },
              { left: 44.5, width: 18, text: "Chunk 2 (50帧)", bg: "#38bdf8", fg: "#0f172a" },
              { left: 63, width: 18, text: "Chunk 3 (50帧)", bg: "#38bdf8", fg: "#0f172a" },
            ],
          },
          {
            label: "Connector (SHM/ZMQ)",
            sub: isZh ? "跨进程传输" : "TX/Flight/RX",
            color: "#a855f7",
            bars: [
              { left: 25.5, width: 3, text: "C0", bg: "#a855f7", fg: "#fff", title: "TX + In-Flight + RX Decode (~25ms)" },
              { left: 44, width: 3, text: "C1", bg: "#a855f7", fg: "#fff" },
              { left: 62.5, width: 3, text: "C2", bg: "#a855f7", fg: "#fff" },
              { left: 81, width: 3, text: "C3", bg: "#a855f7", fg: "#fff" },
            ],
          },
          {
            label: "Stage 1 · Code2Wav",
            sub: isZh ? "声码器转波形" : "Vocoder decode",
            color: "#10b981",
            bars: [
              { left: 28.5, width: 7.5, text: "Wav 0", bg: "#10b981", fg: "#0f172a" },
              { left: 47, width: 10, text: "Wav 1", bg: "#10b981", fg: "#0f172a" },
              { left: 65.5, width: 10, text: "Wav 2", bg: "#10b981", fg: "#0f172a" },
              { left: 84, width: 10, text: "Wav 3", bg: "#10b981", fg: "#0f172a" },
            ],
          },
          {
            label: "Client Audio 播放",
            sub: isZh ? "1.0x 实时消费" : "Real-time play",
            color: "#fbbf24",
            bars: [
              { left: 36, width: 20, text: "🔊 播放 Wav 0 (0.5s)", bg: "#fbbf24", fg: "#0f172a" },
              { left: 56.5, width: 21, text: "🔊 播放 Wav 1 (1.0s)", bg: "#fbbf24", fg: "#0f172a" },
              { left: 78, width: 21, text: "🔊 播放 Wav 2 (1.0s)", bg: "#fbbf24", fg: "#0f172a" },
            ],
          },
        ],
        notes: isZh
          ? [
              { tone: "good", text: "健康条件：Wav k+1 产出完成点必须早于客户端播完 Wav k 的时间点（RTF < 1.0，零 Underrun）" },
              { tone: "info", text: "TraceDash 的 Omni 时间轴支持单选某一个 Stage，也支持勾选 [Stage 0 + Stage 1] 同一次请求同步抓两张 Trace！" },
            ]
          : [
              { tone: "good", text: "Smooth condition: Wav k+1 must finish before client drains Wav k (RTF < 1.0, 0ms Underrun)" },
              { tone: "info", text: "TraceDash Omni Profiler lets you capture Stage 0 and Stage 1 simultaneously in one request!" },
            ],
      },
      walkthrough: isZh
        ? [
            { title: "Step 1 · 先看 Stage DAG 找最慢节点", body: "打开「推理总览」直接看顶部 Stage DAG：哪张 Stage 卡片的 Gen Time 最高、或者 Waiting Queue 出现积压（触发 STAGE_QUEUE_BACKLOG），瓶颈就在哪一阶段；点卡片即可跳转采样该 Stage。" },
            { title: "Step 2 · 拆解 AUDIO_TTFP 三段账本", body: "AUDIO_TTFP = Stage 0 首块生成 + Connector 过路费 + Stage 1 首块声码器解码。如果 TTFT 很快但 AUDIO_TTFP 很慢，八成是没开 async_chunk 或首块帧数太大。" },
            { title: "Step 3 · 盯住 AUDIO_RTF 与 Continuity OK %", body: "mean RTF 好看但用户仍反馈“偶尔卡一下”？看「Audio Underrun P99」和「Continuity OK %」：往往是某一步突发性慢 Chunk 导致播放缓冲区播空！" },
            { title: "Step 4 · 排查 Connector 虚高耗时", body: "若 DAG 箭头上的 In-Flight / RX Decode 超过 30ms，检查是否误把整段未裁剪的 Thinker Hidden States 通过网络 ZMQ 传输，改用同机 SharedMemory Connector 或裁剪冗余载荷。" },
          ]
        : [
            { title: "Step 1 · Pinpoint Slowest Node in Stage DAG", body: "Check Gen Time and Waiting Queue on every DAG node; click any stage card to jump directly into profiling that stage." },
            { title: "Step 2 · Decompose AUDIO_TTFP", body: "AUDIO_TTFP = Stage 0 first chunk + Connector hop + Stage 1 first decode. Fast TTFT with slow AUDIO_TTFP signals serial mode or oversized first chunk." },
            { title: "Step 3 · Check RTF P99 & Continuity OK %", body: "Mean RTF < 1.0 can still stutter if a bursty chunk drains the playback buffer — watch Underrun P99 and Continuity OK %." },
            { title: "Step 4 · Inspect Connector Edges", body: "In-Flight / RX Decode > 30ms indicates oversized hidden-state payloads or network serialization overhead." },
          ],
    },

    cases: [
      {
        id: "omni-async-chunk",
        badge: isZh ? "Omni 案例 1 · 首音延迟优化 (AUDIO_TTFP)" : "Omni Case 1 · First-Audio Latency",
        title: isZh
          ? "案例 1：关闭 async_chunk（整句串行）vs 开启 async_chunk + 首块渐进放大（TTFP 1.45s → 0.35s）"
          : "Case 1: Serial Execution vs async_chunk + Ramp Chunking (AUDIO_TTFP 1.45s -> 0.35s)",
        summary: isZh
          ? "未开 async_chunk 时 Stage 1 (Code2Wav) 干等整句话生成完毕才启动；开启 async_chunk 并把首块设为 25 帧（initial_codec_chunk_frames=25）、后续稳态块渐进放大到 50–100 帧（codec_chunk_ramp），既把首音延迟砍到 350ms，又保住了稳态高吞吐！"
          : "Enabling async_chunk with small initial_codec_chunk_frames=25 and ramping up steady-state chunks cuts AUDIO_TTFP by 4x without sacrificing steady-state throughput.",
        beforeTitle: isZh ? "优化前（async_chunk=false）：Stage 1 干等 1200ms → AUDIO_TTFP = 1,450ms" : "Before (async_chunk=false): Stage 1 Waits 1200ms -> AUDIO_TTFP = 1,450ms",
        afterTitle: isZh ? "优化后（async_chunk=true + 首块25帧渐进）：两阶段重叠 → AUDIO_TTFP = 350ms (4.1x)" : "After (async_chunk + ramp chunking): Overlap -> AUDIO_TTFP = 350ms (4.1x)",
        beforeDiagram: {
          header: "Serial (1500ms)",
          ticks: ["0ms", "500ms", "1000ms", "1500ms"],
          markers: [{ pct: 95, color: "#ef4444", fg: "#fff", label: "TTFP 1450ms" }],
          tracks: [
            { label: "Stage 0 (Talker)", color: "#38bdf8", bars: [{ left: 0, width: 78, text: "整句 400 帧 Codec 串行生成 (1200ms)", bg: "#38bdf8", fg: "#0f172a" }] },
            {
              label: "Stage 1 (Code2Wav)",
              color: "#10b981",
              bars: [
                { left: 0, width: 78, text: "彻底空等 1200ms！", kind: "bubble" },
                { left: 78.5, width: 17, text: "整句解码", bg: "#10b981", fg: "#0f172a" },
              ],
            },
          ],
        },
        afterDiagram: {
          header: "Streaming (1500ms)",
          ticks: ["0ms", "500ms", "1000ms", "1500ms"],
          markers: [{ pct: 23, color: "#22c55e", fg: "#0f172a", label: "TTFP 350ms!" }],
          tracks: [
            {
              label: "Stage 0 (Talker)",
              color: "#38bdf8",
              bars: [
                { left: 0, width: 14, text: "C0(25帧)", bg: "#38bdf8", fg: "#0f172a" },
                { left: 14.5, width: 22, text: "C1(50帧)", bg: "#38bdf8", fg: "#0f172a" },
                { left: 37, width: 28, text: "C2(100帧)", bg: "#38bdf8", fg: "#0f172a" },
                { left: 65.5, width: 28, text: "C3(100帧)", bg: "#38bdf8", fg: "#0f172a" },
              ],
            },
            {
              label: "Stage 1 (Code2Wav)",
              color: "#10b981",
              bars: [
                { left: 15, width: 8, text: "W0", bg: "#10b981", fg: "#0f172a" },
                { left: 37.5, width: 11, text: "W1", bg: "#10b981", fg: "#0f172a" },
                { left: 66, width: 14, text: "W2", bg: "#10b981", fg: "#0f172a" },
                { left: 94, width: 6, text: "W3", bg: "#10b981", fg: "#0f172a" },
              ],
            },
          ],
        },
        metrics: [
          ["AUDIO_TTFP (首音延迟)", "1,450 ms", "350 ms", "4.14x 提速"],
          [isZh ? "Stage 1 初始空等" : "Stage 1 Initial Wait", "1,200 ms", "210 ms", "-82%"],
          [isZh ? "Deploy YAML 关键参数" : "Deploy YAML Knobs", "async_chunk: false", "async_chunk: true + ramp", "兼顾延迟与吞吐"],
        ],
        takeaway: isZh
          ? "切记：async_chunk 与客户端流式输出相互依赖——没开 async_chunk 客户端收不到早包，客户端不流式接收也体会不到首音提前。同时小 Chunk 会轻微增加总 E2E 计算量，用首块小 + 稳态大（Ramp）是最优折中。"
          : "Remember: async_chunk and client streaming work together. Start with a small first chunk (25 frames) and ramp up steady-state chunk sizes to preserve throughput.",
      },
      {
        id: "omni-rtf-underrun",
        badge: isZh ? "Omni 案例 2 · 音频断音与 RTF 告警" : "Omni Case 2 · RTF >= 1.0 & Underrun",
        title: isZh
          ? "案例 2：RTF ≥ 1.0 与 Audio Underrun 断音定位 — 区分「Talker 慢」还是「Code2Wav 慢」"
          : "Case 2: Diagnosing AUDIO_RTF >= 1.0 & Audio Underrun — Talker Bound vs Code2Wav Bound",
        summary: isZh
          ? "当 Omni 总览亮起 AUDIO_RTF_HIGH 或 AUDIO_UNDERRUN 告警时，切勿盲调参数！看两阶段时间轴即可一秒定责：若 Stage 1 每次都等半天才收到数据，是 Stage 0 Talker 吐 Codec 慢；若 Stage 1 队列里堆满 Chunk 却解不过来，是 Code2Wav 声码器慢。"
          : "When AUDIO_RTF_HIGH or AUDIO_UNDERRUN fires, inspect stage occupancy: idle Stage 1 waiting on chunks means Talker-bound; queued Stage 1 means Code2Wav-bound.",
        beforeTitle: isZh ? "问题态（RTF=1.28）：Wav 1 产出晚于 Wav 0 播完 → 出现 180ms 刺耳断音（Underrun）" : "Before (RTF=1.28): Wav 1 Arrives 180ms After Playback Buffer Drains -> Audible Stutter",
        afterTitle: isZh ? "健康态（RTF=0.58）：为瓶颈 Stage 开启 Graph + 合理分块 → 每次提前备好下一块（0 断音）" : "After (RTF=0.58): Stage Graph + Tuned Chunks -> Every Chunk Arrives Early (0ms Underrun)",
        beforeDiagram: {
          header: "Underrun (RTF 1.28)",
          ticks: ["0s", "0.5s", "1.0s", "1.5s", "2.0s"],
          tracks: [
            {
              label: "Code2Wav 产出",
              color: "#10b981",
              bars: [
                { left: 0, width: 22, text: "产出 Wav 0", bg: "#10b981", fg: "#0f172a" },
                { left: 56, width: 24, text: "Wav 1 迟到产出！", bg: "#f59e0b", fg: "#0f172a" },
              ],
            },
            {
              label: "客户端播放",
              color: "#fbbf24",
              bars: [
                { left: 22, width: 30, text: "🔊 播 Wav 0", bg: "#fbbf24", fg: "#0f172a" },
                { left: 52, width: 28, text: "🔇 断音 Underrun!", kind: "bubble" },
                { left: 80, width: 20, text: "🔊 播 Wav 1", bg: "#fbbf24", fg: "#0f172a" },
              ],
            },
          ],
        },
        afterDiagram: {
          header: "Smooth (RTF 0.58)",
          ticks: ["0s", "0.5s", "1.0s", "1.5s", "2.0s"],
          tracks: [
            {
              label: "Code2Wav 产出",
              color: "#10b981",
              bars: [
                { left: 0, width: 16, text: "Wav 0", bg: "#10b981", fg: "#0f172a" },
                { left: 28, width: 16, text: "提前产 Wav 1", bg: "#10b981", fg: "#0f172a" },
                { left: 56, width: 16, text: "提前产 Wav 2", bg: "#10b981", fg: "#0f172a" },
              ],
            },
            {
              label: "客户端播放",
              color: "#fbbf24",
              bars: [
                { left: 16, width: 27.5, text: "🔊 播 Wav 0", bg: "#fbbf24", fg: "#0f172a" },
                { left: 44, width: 27.5, text: "🔊 播 Wav 1", bg: "#fbbf24", fg: "#0f172a" },
                { left: 72, width: 27.5, text: "🔊 播 Wav 2", bg: "#fbbf24", fg: "#0f172a" },
              ],
            },
          ],
        },
        metrics: [
          ["AUDIO_RTF (P99)", "1.28 (告警)", "0.58 (安全)", "2.2x 实时余量"],
          ["Audio Underrun P99", "180 ms", "0 ms", "零卡顿断音"],
          ["Continuity OK %", "62%", "100%", "+38 pp"],
        ],
        takeaway: isZh
          ? "分治策略：① Talker 饱和 → 开启 Talker Graph / 提高 Talker 副本数 (replicas) / 适当调大 max_num_seqs；② Code2Wav 饱和 → 开启 Code2Wav Graph Batch Sizes、适当增大 codec_chunk_frames 减少声码器左上下文 (left_context_frames) 重复计算！"
          : "Split diagnosis: if Talker saturates, add Talker replicas or graphs; if Code2Wav saturates, enable Code2Wav graph batching and enlarge codec_chunk_frames to amortize left context.",
      },
      {
        id: "omni-connector",
        badge: isZh ? "Omni 案例 3 · Connector 跨阶段传输拥堵" : "Omni Case 3 · Connector Hop Overhead",
        title: isZh
          ? "案例 3：跨阶段 Connector In-Flight / RX Decode 飙高排查（载荷裁剪 + 同机 SHM）"
          : "Case 3: Cutting Inter-Stage Connector Latency (Payload Trimming + SharedMemory Transport)",
        summary: isZh
          ? "在三阶段 Omni 模型（Thinker → Talker → Code2Wav）中，如果 Thinker 把完整的全序列 FP32 隐藏态未裁剪就序列化发给 Talker，单次传递动辄几十 MB，DAG 边上的 Connector TX/In-Flight/RX 会暴涨到 120ms+，让两张 GPU 互相干等。"
          : "Sending untrimmed FP32 hidden states across ZMQ/TCP inflates Connector TX/In-Flight/RX to 100ms+, starving downstream stages.",
        beforeTitle: isZh ? "优化前（ZMQ 传全量未裁剪载荷）：单跳传输 125ms，占比超 30%" : "Before (Untrimmed ZMQ Payload): 125ms Inter-Stage Hop (>30% Latency)",
        afterTitle: isZh ? "优化后（只传必需帧 BF16 + SharedMemory 零拷贝）：单跳降至 8ms（15x 缩减）" : "After (Trimmed BF16 + SharedMemory Zero-Copy): 8ms Hop (15x Faster)",
        beforeDiagram: {
          header: "ZMQ Heavy Hop",
          ticks: ["0ms", "100ms", "200ms", "300ms"],
          tracks: [
            { label: "Stage 0 Thinker", color: "#38bdf8", bars: [{ left: 0, width: 32, text: "Thinker Gen (95ms)", bg: "#38bdf8", fg: "#0f172a" }] },
            {
              label: "Connector Hop",
              color: "#ef4444",
              bars: [
                { left: 32, width: 12, text: "TX 35ms", bg: "#f59e0b", fg: "#0f172a" },
                { left: 44, width: 18, text: "In-Flight 55ms", kind: "stall" },
                { left: 62, width: 12, text: "RX 35ms", bg: "#a855f7", fg: "#fff" },
              ],
            },
            { label: "Stage 1 Talker", color: "#10b981", bars: [{ left: 74, width: 24, text: "Talker 开始", bg: "#10b981", fg: "#0f172a" }] },
          ],
        },
        afterDiagram: {
          header: "SHM Trimmed",
          ticks: ["0ms", "100ms", "200ms", "300ms"],
          markers: [{ pct: 60, color: "#22c55e", fg: "#0f172a", label: "提前 117ms 完成" }],
          tracks: [
            { label: "Stage 0 Thinker", color: "#38bdf8", bars: [{ left: 0, width: 32, text: "Thinker Gen (95ms)", bg: "#38bdf8", fg: "#0f172a" }] },
            { label: "Connector SHM", color: "#a855f7", bars: [{ left: 32, width: 3, text: "8m", bg: "#a855f7", fg: "#fff" }] },
            { label: "Stage 1 Talker", color: "#10b981", bars: [{ left: 35, width: 24, text: "Talker 立即接力！", bg: "#10b981", fg: "#0f172a" }] },
          ],
        },
        metrics: [
          ["Connector 单跳耗时", "125 ms", "8 ms", "15.6x 缩减"],
          [isZh ? "载荷大小 (Payload)" : "Payload Size", "48 MB (FP32全量)", "4.2 MB (BF16切片)", "-91% 带宽"],
          [isZh ? "推荐传输后端" : "Transport Backend", "TCP / Pickle", "SharedMemory / 同卡共置", "零拷贝"],
        ],
        takeaway: isZh
          ? "排查方法：在 Omni 总览直接看 DAG 节点之间的连线数字（TX / Flight / RX / MB）。Payload 大但 TX 慢是序列化瓶颈；Payload 小但 Flight 久说明下游 Stage 队列积压没来得及取包！"
          : "Read DAG edge numbers carefully: large MB + high TX means serialization bloat; tiny MB + high In-Flight means downstream stage queue backlog.",
      },
      {
        id: "omni-diffusion",
        badge: isZh ? "Omni 案例 4 · Diffusion 图像/视频多阶段剖析" : "Omni Case 4 · Diffusion Pipeline & Cache-DiT",
        title: isZh
          ? "案例 4：Diffusion 模型（TextEnc → DiT 去噪循环 → VAE）剖析与 Cache-DiT / USP 提速"
          : "Case 4: Profiling Diffusion Pipelines (TextEnc -> DiT Denoise -> VAE) with Cache-DiT & USP",
        summary: isZh
          ? "Wan / Qwen-Image / Flux 等扩散模型在 vLLM-Omni 里同样是多阶段流水线，90% 以上耗时集中在 DiT 连续 20–50 步去噪循环。通过 TraceDash 的 Diffusion 面板看「Preprocess / DiT Step / VAE」拆解，能精准判断是否该开 Cache-DiT 跳步缓存或 USP/CFG 多卡并行。"
          : "Diffusion workloads spend >90% of time in the 20–50 step DiT denoising loop. Inspect Preprocess / DiT Step / VAE splits to apply Cache-DiT or USP/CFG parallelism.",
        beforeTitle: isZh ? "优化前（30 步全量 DiT 去噪）：每步 140ms × 30 = 4.2s + VAE 0.4s" : "Before (30 Full DiT Steps): 140ms × 30 = 4.2s + VAE 0.4s",
        afterTitle: isZh ? "优化后（Cache-DiT 残差缓存复用 + FP8 DiT）：跳过 55% 冗余 Transformer 块 → 1.9s（2.4x）" : "After (Cache-DiT + FP8 DiT): Reuses 55% Redundant Residual Blocks -> 1.9s (2.4x)",
        beforeDiagram: {
          header: "Full 30 Steps (4.8s)",
          ticks: ["0s", "1.2s", "2.4s", "3.6s", "4.8s"],
          tracks: [
            { label: "Text Encoder", color: "#a855f7", bars: [{ left: 0, width: 5, text: "Enc", bg: "#a855f7", fg: "#fff" }] },
            {
              label: "DiT Denoise (30步)",
              color: "#38bdf8",
              bars: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({
                left: 5 + i * 8.5,
                width: 8.1,
                text: `S${i * 3 + 1}`,
                bg: "#38bdf8",
                fg: "#0f172a",
              })),
            },
            { label: "VAE Decode", color: "#10b981", bars: [{ left: 90.5, width: 9, text: "VAE", bg: "#10b981", fg: "#0f172a" }] },
          ],
        },
        afterDiagram: {
          header: "Cache-DiT + FP8 (1.9s)",
          ticks: ["0s", "1.2s", "2.4s", "3.6s", "4.8s"],
          markers: [{ pct: 41, color: "#22c55e", fg: "#0f172a", label: "提前 2.9s 出图！" }],
          tracks: [
            { label: "Text Encoder", color: "#a855f7", bars: [{ left: 0, width: 5, text: "Enc", bg: "#a855f7", fg: "#fff" }] },
            {
              label: "DiT (Cache-DiT)",
              color: "#38bdf8",
              bars: [
                { left: 5, width: 6, text: "Full", bg: "#38bdf8", fg: "#0f172a" },
                { left: 11.4, width: 2.5, text: "C", bg: "#22d3ee", fg: "#0f172a", title: "Cache hit step" },
                { left: 14.3, width: 2.5, text: "C", bg: "#22d3ee", fg: "#0f172a" },
                { left: 17.2, width: 6, text: "Full", bg: "#38bdf8", fg: "#0f172a" },
                { left: 23.6, width: 2.5, text: "C", bg: "#22d3ee", fg: "#0f172a" },
                { left: 26.5, width: 2.5, text: "C", bg: "#22d3ee", fg: "#0f172a" },
                { left: 29.4, width: 5, text: "End", bg: "#38bdf8", fg: "#0f172a" },
              ],
            },
            { label: "VAE Decode", color: "#10b981", bars: [{ left: 34.8, width: 6, text: "VAE", bg: "#10b981", fg: "#0f172a" }] },
          ],
        },
        metrics: [
          [isZh ? "DiT 单步均耗" : "Mean DiT Step", "140 ms", "48 ms (含缓存步)", "2.9x"],
          [isZh ? "端到端出图/视频耗时" : "End-to-End Latency", "4.8 s", "1.9 s", "2.5x 提速"],
          [isZh ? "多卡并行选型" : "Multi-GPU Scaling", "单卡", "CFG-Parallel (2卡) / USP (长视频)", "线性加速"],
        ],
        takeaway: isZh
          ? "视频生成若 VAE 显存 OOM 或耗时占比异常高，开启 VAE Tiling / VAE Parallel；若 DiT Attention 占主导，先看时间轴是否命中 FlashAttention / AOTriton 而不是回退到了慢速 SDPA！"
          : "For long video, enable VAE Tiling if VAE spikes memory; always verify DiT Attention uses FlashAttention/AOTriton rather than slow fallback math SDPA.",
      },
    ],
  };
}

// ============================================================================
// 3. PURE KERNEL MICROARCHITECTURE PLAYBOOK (Kernel Studio · 4 Real Cases)
// ============================================================================
export function getKernelGuideData(isZh) {
  return {
    introTitle: isZh
      ? "纯算子微架构优化实战（Kernel Studio · 脱离推理框架的硬件周期级剖析）"
      : "Single-Kernel Microarch Optimization Playbook (Hardware Cycle-Level Analysis)",
    introSub: isZh
      ? "深入单个 GPU Kernel 内部（rocprofv3 ATT + ISA + 源码 + PMC），以你的本机 AMD Radeon 8060S (gfx1151 · RDNA3.5) 硬件参数为蓝本，先讲透「Nonhidden 隐藏延迟」，再走完 4 个真实算子优化前后完整案例。"
      : "Dive inside single GPU kernels with rocprofv3 ATT, ISA, source correlation, and PMC counters on RDNA3.5 (gfx1151) through Hidden Latency fundamentals and 4 end-to-end kernel optimization cases.",
    actionLabel: isZh ? "打开本机真实采集实操 →" : "Open Real gfx1151 Captures →",
    actionView: "kernel_lab",

    overview: {
      title: isZh
        ? "一、核心原理 1 分钟：什么是 Nonhidden vs Hidden Latency？（为什么优化只看 Nonhidden？）"
        : "1. Core Principle: Nonhidden vs Hidden Latency (Why Only Nonhidden Matters)",
      caption: isZh
        ? "上下两段对比中，Wave 0 都在 40→280 cyc 撞上 s_waitcnt 停了 240 cyc（红斜纹）。上方只有它孤军奋战，SIMD 算力彻底闲置 240 cyc（全算 Nonhidden）；下方同 SIMD 的 Wave 1 在期间疯狂跑 v_wmma / v_fma，把 190 cyc 盖住了（Hidden 79%），真正拖慢总耗时的 Nonhidden 只剩 50 cyc！"
        : "Wave 0 stalls 240 cyc in both scenarios: alone (top), all 240 cyc are Nonhidden wasted time; with sibling Wave 1 running WMMA/VALU (bottom), 190 cyc are Hidden (79%), leaving only 50 cyc Nonhidden.",
      diagram: {
        header: "SIMD 0 (Cycles)",
        ticks: ["0 cyc", "100 cyc", "200 cyc", "300 cyc", "400 cyc"],
        tracks: [
          {
            label: isZh ? "差 · Slot 0 (单波)" : "Bad · Slot 0",
            sub: "Hidden 0%",
            color: "#f87171",
            bars: [
              { left: 0, width: 10, text: "load", bg: "#f59e0b", fg: "#0f172a" },
              { left: 10, width: 60, text: "s_waitcnt (240 cyc 全暴露 = Nonhidden!)", kind: "stall" },
              { left: 70, width: 20, text: "v_fma (80)", bg: "#22c55e", fg: "#0f172a" },
            ],
            states: [
              { left: 0, width: 10, color: "#22c55e", label: "EXEC" },
              { left: 10, width: 60, color: "#ef4444", label: "STALL" },
              { left: 70, width: 20, color: "#22c55e", label: "EXEC" },
            ],
          },
          {
            label: isZh ? "差 · Slot 1 (空置)" : "Bad · Slot 1",
            sub: isZh ? "无并发波掩盖" : "No sibling",
            color: "#64748b",
            bars: [{ left: 10, width: 60, text: isZh ? "SIMD 算力彻底空转 240 cyc！" : "SIMD completely idle 240 cyc!", kind: "bubble" }],
          },
          {
            label: isZh ? "好 · Slot 0 (W0)" : "Good · Slot 0",
            sub: "Hidden 79%",
            color: "#34d399",
            bars: [
              { left: 0, width: 10, text: "load", bg: "#f59e0b", fg: "#0f172a" },
              { left: 10, width: 7, text: "NH", kind: "stall", title: "暴露 Nonhidden 28 cyc" },
              { left: 17, width: 47, text: "190 cyc 被 Wave 1 掩盖 = Hidden", kind: "hidden" },
              { left: 64, width: 6, text: "NH", kind: "stall", title: "暴露 Nonhidden 22 cyc" },
              { left: 70, width: 20, text: "v_wmma (80)", bg: "#10b981", fg: "#0f172a" },
            ],
            states: [
              { left: 0, width: 10, color: "#22c55e" },
              { left: 10, width: 60, color: "#eab308" },
              { left: 70, width: 20, color: "#22c55e" },
            ],
          },
          {
            label: isZh ? "好 · Slot 1 (W1)" : "Good · Slot 1",
            sub: isZh ? "交替满速算" : "Busy sibling",
            color: "#34d399",
            bars: [
              { left: 17, width: 27, text: "v_wmma_f32 (110 cyc)", bg: "#10b981", fg: "#0f172a" },
              { left: 44, width: 20, text: "v_fma (80 cyc)", bg: "#22c55e", fg: "#0f172a" },
            ],
          },
        ],
        notes: isZh
          ? [
              { tone: "info", text: "隐藏优先级（同 AMD RCV）：WMMA > VALU > VMEM/LDS/FLAT > SALU/SMEM > Wait/Other" },
              { tone: "good", text: "读图黄金准则：切到「Nonhidden」权重，专修仍暴露在红框里的关键路径停顿！" },
            ]
          : [
              { tone: "info", text: "Hiding priority (exact AMD RCV): WMMA > VALU > VMEM/LDS/FLAT > SALU/SMEM > Wait" },
              { tone: "good", text: "Always sort ISA & Flamegraph by Nonhidden to target truly exposed critical-path stalls!" },
            ],
      },
      walkthrough: isZh
        ? [
            { title: "本机 gfx1151 (RDNA3.5) 硬件基线速记", body: "全卡 2 SE → 20 WGP → 40 CU → 80 SIMD；Wave32（每波 32 线程）；每 SIMD 上限 16 Waves & 1536 VGPR（24 对齐分配）；每 WGP 共享 64 KiB LDS（32-Bank）。记住这几个数，看占用率分解卡瞬间就懂！" },
            { title: "三视图配合口诀（CU / Pipe / Global）", body: "① Compute Unit 看红斜纹 Stall + 底部 4 态彩条，找单波卡在哪里；② Pipe Utilization 隐藏停顿看 MATRIX/VALU 有没有空白气泡；③ Global View 看全卡 40 CU 的 Tail % 尾波。" },
            { title: "善用 ISA 联动工具链", body: "点 ISA 表上方的「Top 热点 ISA 速跳」→ 点 s_waitcnt 右侧「← N mem」沿 SVG 弧线直达源头 Load 和 Python 源码行 → 用右上角「◀ Iter ▶」跳到第 3–5 轮循环看稳态！" },
            { title: "改完必走单算子 A/B Diff 验尸", body: "切顶栏「单算子 A/B 对比」：验证 Nonhidden Speedup > 1x、关键管线 Δ 为负（绿）、Scratch == 0 B、PMC 计数符合预期，并一键导出 PR Markdown。" },
          ]
        : [
            { title: "Your gfx1151 (RDNA3.5) Hardware Spec", body: "2 SE -> 20 WGP -> 40 CU -> 80 SIMD; Wave32; max 16 waves/SIMD & 1536 VGPR/SIMD (24-aligned); 64 KiB LDS/WGP (32 banks)." },
            { title: "3-View Workflow (CU / Pipe / Global)", body: "(1) Compute Unit shows red stall stripes + wave states; (2) Pipe Utilization hides stalls to expose compute bubbles; (3) Global View exposes 40-CU tail effect." },
            { title: "Interactive ISA Toolchain", body: "Click Top-8 ISA Hotspot chips -> follow '← N mem' SVG waitcnt arcs to source code -> step ◀ Iter ▶ into steady-state loop iterations." },
            { title: "Close the Loop with Kernel A/B Diff", body: "Verify Nonhidden speedup, pipe deltas, Scratch == 0 B, and export PR Markdown in 'Kernel A/B Diff'." },
          ],
    },

    cases: [
      {
        id: "kern-rmsnorm",
        badge: isZh ? "纯算子案例 1 · 对照本机 Triton RMSNorm BF16" : "Kernel Case 1 · Local Triton RMSNorm BF16",
        title: isZh
          ? "实战 1：Triton RMSNorm (256×4096) — 合并发射 Load + 128-bit 向量化，砍掉一半 vmcnt(0) 死等（1.72x）"
          : "Case 1: Triton RMSNorm (256×4096) — Hoisting Loads & 128-bit Vectorization Cuts vmcnt(0) Stalls (1.72x)",
        summary: isZh
          ? "在本机预置的「Triton RMSNorm BF16」真实采集里，Stall 高达 59.7%，最热指令就是 s_waitcnt vmcnt(0)。原因是先加载 x 立刻求方差触发第 1 次 vmcnt(0) 死等，算完后再加载权重 w 又触发第 2 次 vmcnt(0) 死等，串行承受了两次完整内存延迟！"
          : "In our real gfx1151 Triton RMSNorm capture (Stall 59.7%), loading x then reducing then loading w forces two sequential DRAM round-trip stalls via vmcnt(0).",
        beforeTitle: isZh ? "优化前：load x → 死等 vmcnt(0) → reduce → load w → 再次死等（Stall 59.7%）" : "Before: Serial load x -> stall -> reduce -> load w -> stall again (Stall 59.7%)",
        afterTitle: isZh ? "优化后：一并发射 b128 load x & w + vmcnt(1) 只等 x → w 延迟被归约完全隐藏！（1.72x）" : "After: Hoisted b128 load x & w + vmcnt(1) -> w load masked by reduction! (1.72x)",
        codeBefore: `# Before (串行访存，生成 2 次独立 s_waitcnt vmcnt(0) 死等)
x = tl.load(x_ptr + row * stride + cols, mask=mask).to(tl.float32)
var = tl.sum(x * x, axis=0) / N        # ← 强制停下等 x 从显存返回
w = tl.load(w_ptr + cols, mask=mask)   # ← 此时才发射 w 加载，再死等一遍！
y = (x * tl.rsqrt(var + eps) * w).to(tl.bfloat16)`,
        codeAfter: `# After (提前双路并发加载 + 16B 对齐触发 buffer_load_b128 + num_warps=8)
tl.multiple_of(cols, 8)                # 对齐提示 → 生成 128-bit 满宽加载指令
x = tl.load(x_ptr + row * stride + cols, mask=mask).to(tl.float32)
w = tl.load(w_ptr + cols, mask=mask).to(tl.float32)   # ← 与 x 并发在途！
var = tl.sum(x * x, axis=0) / N        # s_waitcnt vmcnt(1) 只等 x，w 后台抵达！
y = (x * tl.rsqrt(var + eps) * w).to(tl.bfloat16)`,
        beforeDiagram: {
          header: "Before (CU Wave · 560 cyc)",
          ticks: ["0", "140", "280", "420", "560 cyc"],
          tracks: [
            {
              label: "Slot 0 (W0)",
              color: "#f87171",
              bars: [
                { left: 0, width: 7, text: "Ld x", bg: "#f59e0b", fg: "#0f172a" },
                { left: 7, width: 32, text: "vmcnt(0) 死等 x", kind: "stall" },
                { left: 39, width: 15, text: "sum(x²)", bg: "#22c55e", fg: "#0f172a" },
                { left: 54, width: 7, text: "Ld w", bg: "#f59e0b", fg: "#0f172a" },
                { left: 61, width: 28, text: "vmcnt(0) 再等 w!", kind: "stall" },
                { left: 89, width: 11, text: "x*w", bg: "#22c55e", fg: "#0f172a" },
              ],
              states: [
                { left: 0, width: 7, color: "#22c55e" },
                { left: 7, width: 32, color: "#ef4444" },
                { left: 39, width: 22, color: "#22c55e" },
                { left: 61, width: 28, color: "#ef4444" },
                { left: 89, width: 11, color: "#22c55e" },
              ],
            },
          ],
          notes: [{ tone: "bad", text: isZh ? "Waitcnt 弧线：#13 vmcnt(0)←#12 Ld x；#25 vmcnt(0)←#24 Ld w（两次独立阻塞）" : "2 separate waitcnt barriers paying full DRAM latency twice" }],
        },
        afterDiagram: {
          header: "After (CU Wave · 325 cyc)",
          ticks: ["0", "140", "280", "420", "560 cyc"],
          markers: [{ pct: 58, color: "#22c55e", fg: "#0f172a", label: "提前 42% 完工!" }],
          tracks: [
            {
              label: "Slot 0 (W0)",
              color: "#34d399",
              bars: [
                { left: 0, width: 6, text: "Ld x", bg: "#f59e0b", fg: "#0f172a" },
                { left: 6, width: 6, text: "Ld w", bg: "#f59e0b", fg: "#0f172a" },
                { left: 12, width: 22, text: "vmcnt(1) 仅等 x", kind: "stall" },
                { left: 34, width: 14, text: "sum(x²)", bg: "#22c55e", fg: "#0f172a" },
                { left: 48, width: 10, text: "x*w", bg: "#22c55e", fg: "#0f172a" },
              ],
              states: [
                { left: 0, width: 12, color: "#22c55e" },
                { left: 12, width: 22, color: "#ef4444" },
                { left: 34, width: 24, color: "#22c55e" },
              ],
            },
          ],
          notes: [{ tone: "good", text: isZh ? "w 的访存延迟被 sum(x²) 归约完全掩盖，且 buffer_load_b128 合并访存带宽减半！" : "w's load hides behind sum(x²), and 128-bit vectorization halves load instructions!" }],
        },
        metrics: [
          ["Nonhidden Cycles", "100,754 cyc", "58,400 cyc", "1.72x 提速"],
          ["Stall 停顿占比", "59.7%", "34.1%", "-25.6 pp"],
          ["Hidden Latency %", "32.2%", "49.5%", "+17.3 pp"],
          ["VGPR / Scratch", "72V / 0 B", "64V / 0 B", "更省寄存器"],
        ],
        takeaway: isZh
          ? "验证方式：在「单算子工作台」里打开预置的 Triton RMSNorm，切到「ISA ↔ 源码与 Waitcnt」，点 Top-1 热点 s_waitcnt 并观察它对应的 Python 行号；改完重采后进「单算子 A/B 对比」直接验收 Nonhidden 加速比！"
          : "Verify in Kernel Studio: inspect pre-captured Triton RMSNorm, trace Top-1 s_waitcnt back to Python source, re-capture after hoisting, and confirm in Kernel A/B Diff.",
      },
      {
        id: "kern-gemm-lds",
        badge: isZh ? "纯算子案例 2 · 对照本机 BF16 GEMM (WMMA)" : "Kernel Case 2 · Local BF16 GEMM (WMMA)",
        title: isZh
          ? "实战 2：BF16 GEMM (WMMA) — 破解 LDS 55% 拥堵与 2/16w 占用率，填满 MATRIX 管线气泡（1.91x）"
          : "Case 2: BF16 GEMM (WMMA) — Solving 55% LDS Congestion & 2/16w Occupancy to Fill MATRIX Bubbles (1.91x)",
        summary: isZh
          ? "本机实采的 BF16 GEMM 给出了教科书级诊断：LDS (ds_*) 占了 55.4% 而 MATRIX (v_wmma) 只占 4.2%，且 24.8 KiB LDS 把 Occupancy Limiter 压死在 2/16w（12.5%）。切换到 Pipe Utilization 一看，MATRIX 轨中间全是等 LDS 喂数留下的大洞！"
          : "Our real BF16 GEMM capture flags LDS=55.4% vs MATRIX=4.2% and LDS=24.8 KiB capping occupancy to 2/16w (12.5%), leaving wide bubbles in the MATRIX pipe.",
        beforeTitle: isZh ? "优化前：24.8 KiB LDS + 32-Bank 冲突 → MATRIX 轨断断续续，仅 2 Waves/SIMD" : "Before: 24.8 KiB LDS + 32-Bank Conflicts -> MATRIX Starved, Only 2 Waves/SIMD",
        afterTitle: isZh ? "优化后：XOR Swizzle 消冲突 + 16 KiB 双缓冲流水 → 4 Waves/SIMD，MATRIX 轨连成密实深绿条！" : "After: XOR Swizzle + Compact 16 KiB Double Buffer -> 4 Waves/SIMD, Dense MATRIX!",
        codeBefore: `// Before: 连续行主序写 LDS，读取 B 列时 32 线程同踩一个 Bank + 单缓冲阻塞！
lds_B[k][n] = global_B[...];
__syncthreads();               // s_barrier + lgkmcnt(0) 阻塞 MATRIX 管线！
v_wmma_f32_16x16x16_bf16(acc, reg_A, lds_B[k][n]);`,
        codeAfter: `// After: XOR Swizzle 错开 32-Bank + 双缓冲 (stage ^ 1) 让 LDS 与 WMMA 并行！
int col_swiz = n ^ ((k & 0x7) << 3);          // 单周期无 Bank 冲突满速读
lds_B[stage ^ 1][k][col_swiz] = prefetch_B;   // 后台预填下一块 LDS
v_wmma_f32_16x16x16_bf16(acc, reg_A, lds_B[stage][k][col_swiz]); // 零气泡满速算`,
        beforeDiagram: {
          header: "Before (Pipe Util)",
          ticks: ["0", "200", "400", "600", "800 cyc"],
          tracks: [
            {
              label: "MATRIX (WMMA)",
              color: "#10b981",
              bars: [
                { left: 0, width: 9, text: "WMMA", bg: "#10b981", fg: "#0f172a" },
                { left: 9.5, width: 32, text: "气泡 (空等 LDS)", kind: "bubble" },
                { left: 42, width: 9, text: "WMMA", bg: "#10b981", fg: "#0f172a" },
                { left: 51.5, width: 32, text: "气泡 (空等 LDS)", kind: "bubble" },
                { left: 84, width: 9, text: "WMMA", bg: "#10b981", fg: "#0f172a" },
              ],
            },
            {
              label: "LDS (ds_*)",
              color: "#fb923c",
              bars: [
                { left: 10, width: 31, text: "ds_load Bank Conflict 排队", bg: "#fb923c", fg: "#0f172a" },
                { left: 52, width: 31, text: "ds_load Bank Conflict 排队", bg: "#fb923c", fg: "#0f172a" },
              ],
            },
            {
              label: "VMEM (load)",
              color: "#f59e0b",
              bars: [
                { left: 0, width: 8, text: "Ld", bg: "#f59e0b", fg: "#0f172a" },
                { left: 42, width: 8, text: "Ld", bg: "#f59e0b", fg: "#0f172a" },
              ],
            },
          ],
          notes: [{ tone: "bad", text: isZh ? "看图铁证：上方 MATRIX 一出洞，正下方必然被橙色 LDS 塞满！" : "Clear evidence: every blank gap in MATRIX aligns directly over congested orange LDS!" }],
        },
        afterDiagram: {
          header: "After (Pipe Util)",
          ticks: ["0", "200", "400", "600", "800 cyc"],
          markers: [{ pct: 54, color: "#22c55e", fg: "#0f172a", label: "提前 46% 完工!" }],
          tracks: [
            {
              label: "MATRIX (WMMA)",
              color: "#10b981",
              bars: [0, 1, 2, 3, 4].map((i) => ({
                left: i * 10.6,
                width: 10,
                text: "WMMA",
                bg: "#10b981",
                fg: "#0f172a",
              })),
            },
            {
              label: "LDS (Swizzled)",
              color: "#fb923c",
              bars: [0, 1, 2, 3].map((i) => ({
                left: 3 + i * 12,
                width: 8,
                text: "ds",
                bg: "#fb923c",
                fg: "#0f172a",
              })),
            },
            {
              label: "VMEM Prefetch",
              color: "#f59e0b",
              bars: [
                { left: 0, width: 14, text: "Prefetch", bg: "#f59e0b", fg: "#0f172a" },
                { left: 26, width: 14, text: "Prefetch", bg: "#f59e0b", fg: "#0f172a" },
              ],
            },
          ],
          notes: [{ tone: "good", text: isZh ? "LDS & VMEM 与上方连续 WMMA 完美重叠，Hidden 率跃升至 58%+！" : "LDS & VMEM run overlapped underneath dense MATRIX execution!" }],
        },
        metrics: [
          ["Occupancy (Waves/SIMD)", "2 / 16 (LDS 受限)", "4 / 16 (翻倍)", "2.0x 并发波"],
          ["MATRIX (WMMA) 占比", "4.2% (气泡多)", "38.5%", "+34.3 pp"],
          ["LDS (ds_*) 耗时占比", "55.4%", "22.1%", "-33.3 pp"],
          ["Nonhidden Speedup", "36,186 cyc", "18,900 cyc", "1.91x 提速"],
        ],
        takeaway: isZh
          ? "进阶技巧：当你在「占用率 & Wave 状态」页看到 Occupancy Limiter = LDS 且单 WG 用了 >24 KiB 时，哪怕只是把共享内存缓冲从 25 KiB 压到 16 KiB（比如去掉无用 Padding 改用 XOR Swizzle），就能让每 WGP 驻留 Workgroup 数直接翻倍！"
          : "Dropping per-WG LDS from 25 KiB to 16 KiB via XOR Swizzle (instead of waste padding) doubles active workgroups per 64 KiB WGP.",
      },
      {
        id: "kern-warp-shuffle",
        badge: isZh ? "纯算子案例 3 · 规约算子消除 s_barrier" : "Kernel Case 3 · Eliminating s_barrier via Warp Shuffle",
        title: isZh
          ? "实战 3：Softmax / Attention 规约 — 用 Wave32 寄存器洗牌 (ds_swizzle) 替代 LDS + s_barrier（1.55x）"
          : "Case 3: Softmax / Attention Reduction — Replacing LDS + s_barrier with Wave32 Warp Shuffle (1.55x)",
        summary: isZh
          ? "手写 Softmax / Online-Softmax 或归约 Kernel 时，常见写法是每一步把中间最大值/求和写回 LDS 再调用 __syncthreads()（编译出 s_barrier + lgkmcnt(0)），不仅频繁走共享内存，还强制整个 Workgroup 互相干等。"
          : "Tree reductions written via LDS + __syncthreads() emit repeated s_barrier + lgkmcnt(0) stalls; Wave32 warp shuffles stay entirely inside fast VGPRs.",
        beforeTitle: isZh ? "优化前：5 轮树形归约全走 LDS + s_barrier → 满屏黄色 WAIT 与同步停顿" : "Before: 5-Step LDS Tree Reduction + Repeated s_barrier Stalls",
        afterTitle: isZh ? "优化后：Wave32 内用 __shfl_xor (ds_swizzle / v_permlane) 全寄存器归约，仅跨波 1 次同步！" : "After: In-Register Wave32 Shuffle (__shfl_xor) with Only 1 Final Cross-Wave Sync!",
        codeBefore: `// Before: 每次折半都要写 LDS + __syncthreads()，产生 5 次 s_barrier + lgkmcnt(0)
for (int s = 16; s > 0; s >>= 1) {
    smem[tid] = val; __syncthreads();
    if (tid < s) val += smem[tid + s]; __syncthreads();
}`,
        codeAfter: `// After: Wave32 内全在 VGPR 寄存器用硬件洗牌指令完成（0 次 s_barrier、0 次 LDS！）
#pragma unroll
for (int offset = 16; offset > 0; offset >>= 1)
    val += __shfl_xor(val, offset, 32);   // 编译为极速 ds_swizzle_b32 / dpp！`,
        beforeDiagram: {
          header: "LDS + s_barrier (320 cyc)",
          ticks: ["0", "80", "160", "240", "320 cyc"],
          tracks: [
            {
              label: "Slot 0 (W0)",
              color: "#f59e0b",
              bars: [0, 1, 2, 3].flatMap((i) => [
                { left: i * 24, width: 7, text: "ds_wr", bg: "#fb923c", fg: "#0f172a" },
                { left: i * 24 + 7.2, width: 10, text: "s_barrier", kind: "stall" },
                { left: i * 24 + 17.5, width: 6, text: "add", bg: "#22c55e", fg: "#0f172a" },
              ]),
              states: [0, 1, 2, 3].flatMap((i) => [
                { left: i * 24, width: 7, color: "#22c55e" },
                { left: i * 24 + 7.2, width: 10, color: "#eab308" },
                { left: i * 24 + 17.5, width: 6, color: "#22c55e" },
              ]),
            },
          ],
          notes: [{ tone: "bad", text: isZh ? "症状：ISA 表里反复出现 s_barrier 与 s_waitcnt lgkmcnt(0)，Stall 占比近 50%" : "Repeated s_barrier + lgkmcnt(0) stalls dominate Nonhidden cycles" }],
        },
        afterDiagram: {
          header: "Wave32 Shuffle (115 cyc)",
          ticks: ["0", "80", "160", "240", "320 cyc"],
          markers: [{ pct: 37, color: "#22c55e", fg: "#0f172a", label: "零 s_barrier，快 2.8x！" }],
          tracks: [
            {
              label: "Slot 0 (W0)",
              color: "#34d399",
              bars: [
                { left: 0, width: 7, text: "swiz16", bg: "#22c55e", fg: "#0f172a" },
                { left: 7.4, width: 7, text: "swiz8", bg: "#22c55e", fg: "#0f172a" },
                { left: 14.8, width: 7, text: "swiz4", bg: "#22c55e", fg: "#0f172a" },
                { left: 22.2, width: 7, text: "swiz2", bg: "#22c55e", fg: "#0f172a" },
                { left: 29.6, width: 7, text: "swiz1", bg: "#22c55e", fg: "#0f172a" },
              ],
              states: [{ left: 0, width: 36.6, color: "#22c55e" }],
            },
          ],
          notes: [{ tone: "good", text: isZh ? "Wave32 硬件原生支持跨 Lane 寄存器交互（DPP/Swizzle），0 共享内存压力！" : "Hardware Wave32 DPP/swizzle stays 100% in VGPRs with zero LDS/barrier cost!" }],
        },
        metrics: [
          [isZh ? "s_barrier 次数" : "s_barrier Calls", "10 次", "0–1 次", "-90% 同步"],
          [isZh ? "归约段周期耗时" : "Reduction Cycles", "320 cyc", "115 cyc", "2.78x (段内)"],
          ["LDS 占用", "2,048 B", "0–64 B", "释放 Occupancy"],
        ],
        takeaway: isZh
          ? "判断标准：在 ISA 表搜索 s_barrier，如果一个算子里出现多条高 Nonhidden 的 s_barrier，检查归约维度是否可以优先在 Wave32 内部用 shuffle/DPP 收敛完毕，最后只做 1 次跨 Wave 归约！"
          : "Search 's_barrier' in the ISA table — replace intra-wave LDS tree reductions with Wave32 DPP/shuffle so only one cross-wave reduction remains.",
      },
      {
        id: "kern-splitk-tail",
        badge: isZh ? "纯算子案例 4 · 全卡 40 CU 尾波与寄存器溢出" : "Kernel Case 4 · 40-CU Tail Effect & Scratch Spill",
        title: isZh
          ? "实战 4：小 Batch Decode GEMV — 用 Global View 抓出 50% 尾波 + 512B Scratch 溢出（Split-K 提速 2.13x）"
          : "Case 4: Decode GEMV — Fixing 50% Global-View Tail Effect (Split-K) & 512B Scratch Spill (2.13x)",
        summary: isZh
          ? "单流 Decode 时 Batch=1，若只按输出维 N 切分出 46 个 Block 跑在 gfx1151 的 40 个 CU 上，Global View 一眼就能看到第 2 波只剩 6 个 CU 在干活、34 个 CU 彻底白等（Tail=50%）；同时过大的局部累加数组会触发 Scratch > 0 寄存器溢写到慢速显存！"
          : "Launching 46 blocks on 40 CUs leaves 34 CUs idle on Wave 2 (Tail=50% in Global View), while oversized local accumulators spill VGPRs to global Scratch memory.",
        beforeTitle: isZh ? "优化前（Grid=46 Blocks, Scratch=512 B）：34 个 CU 尾部空等（Tail 50%）+ 寄存器溢出" : "Before (Grid=46, Scratch=512 B): 34 CUs Idle on Tail (50%) + VGPR Spill",
        afterTitle: isZh ? "优化后（Split-K=2 → 80 Blocks, Scratch=0 B）：40 CU 两轮齐头并进（Tail 1.2%，2.13x）" : "After (Split-K=2 -> 80 Blocks, Scratch=0 B): All 40 CUs Balanced (Tail 1.2%, 2.13x)",
        codeBefore: `# Before: 只沿输出维 N 切 46 Blocks (40 CU 上严重尾波!) + 局部数组超 256 VGPR 溢出！
grid = (triton.cdiv(N, BLOCK_N),)           # 46 Blocks → 第 2 波 34 CU 白等
acc = tl.zeros((BLOCK_N, 128), tl.float32)  # Scratch = 512 B 溢写到全局显存！`,
        codeAfter: `# After: 沿归约维 K 做 Split-K=2 → 80 Blocks 刚好 2 轮铺满 40 CU + 消灭 Spill！
grid = (triton.cdiv(N, BLOCK_N), SPLIT_K)   # 80 Blocks 整除 40 CU (Tail=1.2%)
acc = tl.zeros((BLOCK_N,), tl.float32)      # VGPR=96，Scratch 彻底归零 0 B！`,
        beforeDiagram: {
          header: "Global View (40 CUs · 84 µs)",
          ticks: ["0 µs", "21 µs", "42 µs", "63 µs", "84 µs"],
          tracks: [
            { label: "SE0 · CU0..5", color: "#38bdf8", bars: [{ left: 0, width: 49, text: "Wave 1", bg: "#38bdf8", fg: "#0f172a" }, { left: 50, width: 49, text: "Wave 2 (6 Blocks)", bg: "#34d399", fg: "#0f172a" }] },
            { label: "SE0 · CU6..19", color: "#94a3b8", bars: [{ left: 0, width: 49, text: "Wave 1 (满载)", bg: "#38bdf8", fg: "#0f172a" }, { left: 50, width: 49, text: "空闲等待 (Tail=50%)", kind: "bubble" }] },
            { label: "SE1 · CU20..39", color: "#94a3b8", bars: [{ left: 0, width: 49, text: "Wave 1 (满载)", bg: "#38bdf8", fg: "#0f172a" }, { left: 50, width: 49, text: "34 个 CU 彻底白等！", kind: "bubble" }] },
          ],
        },
        afterDiagram: {
          header: "Global View (Split-K · 39.5 µs)",
          ticks: ["0 µs", "21 µs", "42 µs", "63 µs", "84 µs"],
          markers: [{ pct: 48, color: "#22c55e", fg: "#0f172a", label: "Tail 1.2% · 2.13x!" }],
          tracks: [
            { label: "SE0 · CU0..5", color: "#34d399", bars: [{ left: 0, width: 23, text: "W1", bg: "#38bdf8", fg: "#0f172a" }, { left: 23.5, width: 23, text: "W2", bg: "#34d399", fg: "#0f172a" }] },
            { label: "SE0 · CU6..19", color: "#34d399", bars: [{ left: 0, width: 23, text: "W1", bg: "#38bdf8", fg: "#0f172a" }, { left: 23.5, width: 23, text: "W2", bg: "#34d399", fg: "#0f172a" }] },
            { label: "SE1 · CU20..39", color: "#34d399", bars: [{ left: 0, width: 23, text: "W1", bg: "#38bdf8", fg: "#0f172a" }, { left: 23.5, width: 23, text: "W2", bg: "#34d399", fg: "#0f172a" }] },
          ],
        },
        metrics: [
          ["Global View Tail %", "50.0% (34 CU 空转)", "1.2% (齐头并进)", "-48.8 pp"],
          ["Scratch (Register Spill)", "512 B (严重溢出)", "0 B (零溢出)", "彻底消灭"],
          ["VGPR / 并发上限", "256V (5/16w)", "96V (16/16w)", "3.2x 并发波"],
          ["HW Duration 耗时", "84.0 µs", "39.5 µs", "2.13x 提速"],
        ],
        takeaway: isZh
          ? "单算子验收三连查：① PMC 资源表确认 Scratch 严格等于 0 B；② Global View 确认 Tail % < 15%；③ Pipe Utilization 确认主力算力轨（MATRIX / VALU）无明显周期性气泡。"
          : "Final 3-point check on every kernel: (1) Scratch == 0 B, (2) Global View Tail % < 15%, (3) Pipe Utilization free of periodic compute bubbles.",
      },
    ],
  };
}
