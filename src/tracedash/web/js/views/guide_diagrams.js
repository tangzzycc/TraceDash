/**
 * Rich, theme-adaptive, interactive SVG pipeline & swimlane diagrams + concrete
 * Before/After optimization case studies for:
 *   1. Pure LLM Serving (vLLM)
 *   2. Multimodal Multi-Stage Serving (vLLM-Omni: Audio/TTS & Diffusion)
 *   3. Standalone Single-Kernel Microarchitecture (Kernel Studio: Triton RMSNorm, BF16 GEMM, 40-CU Split-K)
 */

function defs(uid) {
  return `
    <defs>
      <pattern id="stall-h-${uid}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
        <rect width="8" height="8" fill="rgba(239,68,68,0.28)" />
        <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(239,68,68,0.9)" stroke-width="2.4" />
      </pattern>
      <marker id="arr-amb-${uid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
      </marker>
      <marker id="arr-cyn-${uid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
      </marker>
    </defs>
  `;
}

// ============================================================================
// 1. PURE LLM (vLLM) PIPELINE SWIMLANE & OPTIMIZATION CASE STUDIES
// ============================================================================
export function getLlmGuideData(isZh) {
  return {
    introTitle: isZh
      ? "纯文本 LLM 推理剖析指南（vLLM 时间轴泳道与优化实战）"
      : "LLM Serving Analysis Guide (vLLM Swimlanes & Optimization Playbook)",
    introSub: isZh
      ? "手把手教你看懂 vLLM 站内时间轴的 5 条核心泳道（Step 标尺 / GPU 主流 / 辅助流 / Host Sync / PyTorch 算子栈），并用真实优化前后对比掌握 TTFT 与 Decode tok/s 提速方法。"
      : "Understand the 5 vLLM timeline swimlanes (Step Annotations, Main/Aux GPU Streams, Host Sync, PyTorch Ops) and optimize TTFT & Decode tok/s with concrete Before/After traces.",
    actionLabel: isZh ? "去「时间轴分析」实操 →" : "Open Timeline Profiler →",
    actionView: "vllm_profiler",

    overviewDiagram: {
      title: isZh
        ? "一、vLLM 站内时间轴 5 条泳道全景图（一次完整请求的 Prefill → Decode 过程）"
        : "1. vLLM 5-Track Timeline Anatomy (Prefill -> Continuous Decode)",
      caption: isZh
        ? "同一横轴（单位 ms）自上而下严格对齐：先看 Track 1 区分 Prefill / Decode，再看 Track 2 主 GPU 流有没有红色空泡，若出现空泡直接垂直往下看 Track 4 Host Sync 与 Track 5 PyTorch CPU 算子栈！"
        : "All 5 tracks share one millisecond axis: spot Prefill vs Decode in Track 1, look for red idle bubbles in Track 2, then trace vertically down to Track 4 Host Sync and Track 5 CPU ops.",
      svg: `
        <svg class="kg-svg" viewBox="0 0 880 250" role="img">
          <rect x="0" y="0" width="880" height="250" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="880" height="24" rx="8" fill="var(--tl-ruler-bg)" />
          <rect x="0" y="24" width="150" height="226" fill="var(--tl-label-bg)" />
          <line x1="150" y1="0" x2="150" y2="250" stroke="var(--tl-divider)" />
          <line x1="0" y1="24" x2="880" y2="24" stroke="var(--tl-divider)" />
          ${[0, 10, 20, 30, 40, 50, 60]
            .map((ms) => {
              const x = 160 + (ms / 60) * 695;
              return `<line x1="${x}" y1="24" x2="${x}" y2="250" stroke="var(--tl-grid)" /><text x="${x + 3}" y="16" class="kg-svg-ruler">+${ms} ms</text>`;
            })
            .join("")}
          <text x="10" y="16" class="kg-svg-ruler">Tracks (Time ms)</text>

          <!-- Track 1: Step Annotations -->
          <text x="10" y="47" class="kg-svg-lbl" fill="#f472b6">1. Step Annotations</text>
          <rect x="160" y="32" width="230" height="22" rx="3" fill="#ec4899" />
          <text x="195" y="47" class="kg-svg-dark">Prefill (execute_ctx_1 · 20ms)</text>
          <rect x="405" y="32" width="140" height="22" rx="3" fill="#a855f7" />
          <text x="418" y="47" class="kg-svg-light">Decode Step 1 (12ms)</text>
          <rect x="556" y="32" width="140" height="22" rx="3" fill="#a855f7" />
          <text x="569" y="47" class="kg-svg-light">Decode Step 2 (12ms)</text>
          <rect x="707" y="32" width="140" height="22" rx="3" fill="#a855f7" />
          <text x="720" y="47" class="kg-svg-light">Decode Step 3 (12ms)</text>

          <!-- Track 2: GPU Stream Main -->
          <line x1="0" y1="62" x2="880" y2="62" stroke="var(--tl-divider)" />
          <text x="10" y="85" class="kg-svg-lbl" fill="#38bdf8">2. GPU Stream Main</text>
          <!-- Prefill dense GEMM + Attention -->
          <rect x="162" y="68" width="90" height="24" rx="3" fill="#38bdf8" />
          <text x="172" y="84" class="kg-svg-dark">GEMM (QKV)</text>
          <rect x="254" y="68" width="70" height="24" rx="3" fill="#a78bfa" />
          <text x="262" y="84" class="kg-svg-dark">FlashAttn</text>
          <rect x="326" y="68" width="64" height="24" rx="3" fill="#38bdf8" />
          <text x="336" y="84" class="kg-svg-dark">MLP GEMM</text>
          <!-- Red bubble -->
          <rect x="390" y="68" width="18" height="24" rx="2" fill="rgba(239,68,68,0.28)" stroke="#ef4444" stroke-dasharray="3 2" />
          <!-- Decode 1,2,3 -->
          ${[408, 559, 710]
            .map(
              (x) => `
              <rect x="${x}" y="68" width="38" height="24" rx="2" fill="#38bdf8" />
              <rect x="${x + 40}" y="68" width="28" height="24" rx="2" fill="#a78bfa" />
              <rect x="${x + 70}" y="68" width="22" height="24" rx="2" fill="#34d399" />
              <rect x="${x + 94}" y="68" width="40" height="24" rx="2" fill="#38bdf8" />
              <rect x="${x + 135}" y="68" width="15" height="24" rx="2" fill="rgba(239,68,68,0.24)" stroke="#ef4444" stroke-dasharray="3 2" />
            `
            )
            .join("")}

          <!-- Track 3: GPU Stream Aux -->
          <line x1="0" y1="100" x2="880" y2="100" stroke="var(--tl-divider)" />
          <text x="10" y="121" class="kg-svg-lbl" opacity="0.8">3. GPU Stream Aux</text>
          <rect x="372" y="108" width="24" height="16" rx="2" fill="#64748b" />
          <rect x="526" y="108" width="24" height="16" rx="2" fill="#64748b" />
          <rect x="677" y="108" width="24" height="16" rx="2" fill="#64748b" />
          <text x="404" y="120" class="kg-svg-ruler">${isZh ? "← 异步取回 4B sampled_token_id（与主计算并行属正常）" : "<- Async 4B sampled_token_id copy (normal overlap)"}</text>

          <!-- Track 4: Host Sync -->
          <line x1="0" y1="134" x2="880" y2="134" stroke="var(--tl-divider)" />
          <text x="10" y="154" class="kg-svg-lbl" fill="#fbbf24">4. Host Sync Calls</text>
          <rect x="390" y="141" width="16" height="18" rx="2" fill="#fbbf24" />
          <rect x="543" y="141" width="14" height="18" rx="2" fill="#fbbf24" />
          <rect x="694" y="141" width="14" height="18" rx="2" fill="#fbbf24" />
          <text x="166" y="154" class="kg-svg-ruler">${isZh ? "垂直对齐看这里：黄色 Host Sync 正上方常对应红色 GPU 空泡 →" : "Look vertically: yellow Host Sync directly triggers red GPU bubbles above ->"}</text>

          <!-- Track 5: PyTorch CPU Ops -->
          <line x1="0" y1="168" x2="880" y2="168" stroke="var(--tl-divider)" />
          <text x="10" y="192" class="kg-svg-lbl" fill="#60a5fa">5. PyTorch CPU Ops</text>
          <rect x="160" y="174" width="225" height="16" rx="2" fill="#2563eb" />
          <text x="168" y="186" class="kg-svg-light">vllm::forward (Prefill)</text>
          <rect x="168" y="193" width="84" height="14" rx="2" fill="#0284c7" />
          <rect x="256" y="193" width="66" height="14" rx="2" fill="#0d9488" />
          <rect x="326" y="193" width="58" height="14" rx="2" fill="#0284c7" />
          ${[405, 556, 707]
            .map(
              (x) => `
              <rect x="${x}" y="174" width="136" height="16" rx="2" fill="#2563eb" />
              <rect x="${x + 4}" y="193" width="38" height="14" rx="2" fill="#0284c7" />
              <rect x="${x + 46}" y="193" width="32" height="14" rx="2" fill="#0d9488" />
              <rect x="${x + 82}" y="193" width="48" height="14" rx="2" fill="#4f46e5" />
            `
            )
            .join("")}

          <!-- Measurement callout -->
          <rect x="556" y="216" width="151" height="24" rx="4" fill="rgba(56,189,248,0.14)" stroke="#38bdf8" />
          <text x="564" y="232" class="kg-svg-accent">${isZh ? "Shift+拖拽 Δt=12ms → 83 tok/s" : "Shift+Drag Δt=12ms -> 83 tok/s"}</text>
          <text x="160" y="232" class="kg-svg-foot">${isZh ? "Prefill = 算力密集（长 GEMM/Attn 决定 TTFT） · Decode = 带宽密集（步间 Δt 决定 tok/s）" : "Prefill = Compute-bound (governs TTFT) · Decode = Bandwidth-bound (step Δt governs tok/s)"}</text>
        </svg>
      `,
      steps: isZh
        ? [
            "① 看「Prefill 段」查 TTFT：如果 Prefill 的 GPU 块很长且密集，说明是纯算力瓶颈（可开 FP8 / Chunked Prefill / Prefix Cache）；如果 Prefill 之前有长空白，说明卡在排队 Queue 或 Tokenizer CPU 预处理。",
            "② 框选相邻两个 Decode Step 测真实 tok/s：按住 Shift 拖拽测 Δt，1000 / Δt(ms) 就是单流解码速度；再对比 GPU Busy 占比（Active %），立刻分清是「GPU 算得慢」还是「CPU 喂得慢」。",
            "③ 垂直对齐抓空泡元凶：点击下方「GPU 空泡区间」表格任意一行，时间轴自动放大到该红色空洞，垂直往下看 Track 4（Host Sync）和 Track 5（PyTorch CPU Ops）就能锁定精确函数名。",
          ]
        : [
            "1) Inspect Prefill for TTFT: long dense GEMM/Attn slices mean compute-bound (try Prefix Cache / FP8); long blank lead-in means scheduler queuing or CPU tokenization.",
            "2) Shift+drag one Decode step Δt: 1000 / Δt(ms) equals real tok/s; compare against GPU Active % to split GPU-bound vs host-bound overhead.",
            "3) Trace bubbles vertically: click any row in 'GPU Idle Bubbles' and look straight down into Host Sync and PyTorch CPU Ops to pinpoint the culprit.",
          ],
    },

    cases: [
      {
        id: "llm-host-sync",
        badge: isZh ? "vLLM 实战案例 1 · 消灭同步空泡" : "vLLM Case 1 · Eliminate Host Sync Bubbles",
        title: isZh
          ? "案例 1：消除每步 .item() / hipStreamSynchronize 同步停顿（GPU Active 61% → 93%）"
          : "Case 1: Removing Per-Step .item() / hipStreamSynchronize Stalls (GPU Active 61% -> 93%)",
        summary: isZh
          ? "在自定义 Sampler、LogitsProcessor 或 ROCm 早期分支里，如果在 forward 中间调用了 tensor.item() 或阻塞式 D2H 拷贝，CPU 会停下来死等 GPU 排空，紧接着 GPU 又反过来干等 CPU 下发下一批算子，形成「双向乒乓空泡」。"
          : "Calling tensor.item() or blocking D2H copies mid-step forces CPU to drain the GPU queue, creating ping-pong idle bubbles every decode step.",
        beforeTitle: isZh
          ? "优化前（Before）：每步中间插入 2 次 Host Sync → 出现 2 段 1.9ms 红色空泡，GPU Active 仅 61%（38 tok/s）"
          : "Before: 2 Mid-Step Host Syncs -> Two 1.9ms Red Idle Bubbles, GPU Active 61% (38 tok/s)",
        afterTitle: isZh
          ? "优化后（After）：改为异步非阻塞拷贝（non_blocking=True）与延迟取回 → GPU Active 93%（56 tok/s，+47%）"
          : "After: Async non_blocking=True + Deferred Readback -> GPU Active 93% (56 tok/s, +47%)",
        metrics: [
          [isZh ? "GPU 有效活跃度 (Active %)" : "GPU Active %", "61.4%", "93.2%", "+31.8 pp"],
          [isZh ? "单步 Decode Δt" : "Decode Step Δt", "26.3 ms", "17.8 ms", "1.48x"],
          [isZh ? "单流解码速度" : "Decode Speed", "38.0 tok/s", "56.2 tok/s", "+47.9%"],
          [isZh ? "每步 Host Sync 次数" : "Host Syncs / Step", "3 次", "1 次 (异步)", "-66%"],
        ],
        beforeSvg: `
          <svg class="kg-svg" viewBox="0 0 860 120" role="img">
            <rect x="0" y="0" width="860" height="120" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="130" height="120" rx="8" fill="var(--tl-label-bg)" />
            <line x1="130" y1="0" x2="130" y2="120" stroke="var(--tl-divider)" />
            <text x="10" y="34" class="kg-svg-lbl" fill="#38bdf8">GPU Main</text>
            <text x="10" y="72" class="kg-svg-lbl" fill="#fbbf24">Host Sync</text>
            <text x="10" y="104" class="kg-svg-lbl" fill="#60a5fa">CPU Launch</text>

            <rect x="142" y="18" width="150" height="24" rx="3" fill="#38bdf8" /><text x="168" y="34" class="kg-svg-dark">Layers 0..17</text>
            <rect x="292" y="18" width="135" height="24" rx="3" fill="rgba(239,68,68,0.22)" stroke="#ef4444" stroke-dasharray="4 3" /><text x="310" y="34" class="kg-svg-warn">GPU 空泡 1.9ms</text>
            <rect x="427" y="18" width="150" height="24" rx="3" fill="#a78bfa" /><text x="453" y="34" class="kg-svg-dark">Layers 18..35</text>
            <rect x="577" y="18" width="135" height="24" rx="3" fill="rgba(239,68,68,0.22)" stroke="#ef4444" stroke-dasharray="4 3" /><text x="595" y="34" class="kg-svg-warn">GPU 空泡 1.9ms</text>
            <rect x="712" y="18" width="90" height="24" rx="3" fill="#34d399" /><text x="726" y="34" class="kg-svg-dark">Sample</text>

            <rect x="292" y="56" width="85" height="18" rx="3" fill="#fbbf24" /><text x="298" y="69" class="kg-svg-dark">hipStreamSync</text>
            <rect x="577" y="56" width="85" height="18" rx="3" fill="#fbbf24" /><text x="583" y="69" class="kg-svg-dark">.item() Sync</text>

            <rect x="142" y="90" width="145" height="16" rx="2" fill="#2563eb" />
            <rect x="377" y="90" width="195" height="16" rx="2" fill="#2563eb" />
            <rect x="662" y="90" width="140" height="16" rx="2" fill="#2563eb" />
          </svg>
        `,
        afterSvg: `
          <svg class="kg-svg" viewBox="0 0 860 98" role="img">
            <rect x="0" y="0" width="860" height="98" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="130" height="98" rx="8" fill="var(--tl-label-bg)" />
            <line x1="130" y1="0" x2="130" y2="98" stroke="var(--tl-divider)" />
            <text x="10" y="34" class="kg-svg-lbl" fill="#38bdf8">GPU Main</text>
            <text x="10" y="72" class="kg-svg-lbl" fill="#60a5fa">CPU Launch</text>

            <rect x="142" y="18" width="150" height="24" rx="3" fill="#38bdf8" /><text x="168" y="34" class="kg-svg-dark">Layers 0..17</text>
            <rect x="294" y="18" width="150" height="24" rx="3" fill="#a78bfa" /><text x="320" y="34" class="kg-svg-dark">Layers 18..35</text>
            <rect x="446" y="18" width="90" height="24" rx="3" fill="#34d399" /><text x="460" y="34" class="kg-svg-dark">Sample</text>
            <line x1="542" y1="12" x2="542" y2="86" stroke="#22c55e" stroke-width="2" stroke-dasharray="4 3" />
            <text x="556" y="34" class="kg-svg-ok">${isZh ? "✓ 提前 8.5ms 结束！CPU 队列始终领先 GPU，零同步空泡" : "✓ Finishes 8.5ms earlier! CPU stays ahead of GPU with zero sync stalls"}</text>

            <rect x="142" y="58" width="290" height="16" rx="2" fill="#2563eb" /><text x="150" y="70" class="kg-svg-light">CPU 提前把整步 Kernel 全部塞进 GPU Stream 队列</text>
          </svg>
        `,
        takeaway: isZh
          ? "排查口诀：在时间轴看到红色空泡，先看下方「Host Sync Calls」泳道；凡是正下方有黄色块，99% 是 Python 里隐藏了 .item() / .cpu() / print(tensor) 或未设 non_blocking=True！"
          : "Rule: Whenever a red GPU bubble sits directly above a yellow Host Sync bar, inspect Python for hidden .item(), .cpu(), or blocking transfers.",
        search: "vllm llm prefill decode host sync item hipStreamSynchronize bubble 空泡 同步",
      },
      {
        id: "llm-graph-fusion",
        badge: isZh ? "vLLM 实战案例 2 · 算子融合 & CUDA/HIP Graph" : "vLLM Case 2 · Fusion & HIP Graph",
        title: isZh
          ? "案例 2：Eager 零碎小算子发射瓶颈 vs 融合算子 + HIP Graph（消灭 80% 碎缝）"
          : "Case 2: Eager Micro-Kernel Launch Overhead vs Operator Fusion + HIP Graph",
        summary: isZh
          ? "小模型（如 0.6B–4B）Decode 时，RMSNorm、RoPE、SiLU、Residual Add 等小算子在 GPU 上只需 4–8 µs，但 Python Eager 模式下 CPU 发射一个 Kernel 要花 15–25 µs，导致 GPU 主流碎成「芝麻粒 + 满屏红缝」（CPU Launch-bound）。"
          : "For small models (0.6B–4B) in Eager decode, tiny ops execute in 4–8 µs on GPU while Python dispatch takes 15–25 µs on CPU, shattering the GPU track into tiny slices separated by launch gaps.",
        beforeTitle: isZh
          ? "优化前（Before · --enforce-eager）：CPU 发射速度赶不上 GPU 消化速度，满屏微秒级碎缝"
          : "Before (--enforce-eager): CPU Dispatch Slower Than GPU Execution -> Microsecond Launch Gaps Everywhere",
        afterTitle: isZh
          ? "优化后（After · 融合 fused_add_rms_norm + HIP Graph 重放）：整步单次 Graph Launch，紧密无隙！"
          : "After (Fused Ops + HIP Graph Replay): Single Graph Launch Eliminates Python Dispatch Overhead!",
        metrics: [
          [isZh ? "每步 GPU Kernel 数量" : "Kernels / Decode Step", "420 个", "1 次 Graph Replay", "-99% Launch"],
          [isZh ? "小算子发射碎缝占比" : "Launch Gap Overhead", "38%", "< 4%", "-34 pp"],
          [isZh ? "适用场景" : "Best For", "调试 / 动态 Shape", "生产低并发 Decode", "显著提速"],
        ],
        beforeSvg: `
          <svg class="kg-svg" viewBox="0 0 860 98" role="img">
            <rect x="0" y="0" width="860" height="98" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="130" height="98" rx="8" fill="var(--tl-label-bg)" />
            <line x1="130" y1="0" x2="130" y2="98" stroke="var(--tl-divider)" />
            <text x="10" y="34" class="kg-svg-lbl" fill="#38bdf8">GPU Main</text>
            <text x="10" y="72" class="kg-svg-lbl" fill="#60a5fa">PyTorch CPU</text>
            ${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
              .map((i) => {
                const x = 142 + i * 58;
                return `
                  <rect x="${x}" y="18" width="16" height="22" rx="2" fill="${i % 3 === 0 ? "#38bdf8" : "#34d399"}" />
                  <rect x="${x + 17}" y="18" width="38" height="22" rx="2" fill="rgba(239,68,68,0.18)" stroke="rgba(239,68,68,0.5)" stroke-dasharray="2 2" />
                  <rect x="${x - 4}" y="58" width="54" height="16" rx="2" fill="#2563eb" />
                `;
              })
              .join("")}
            <text x="142" y="92" class="kg-svg-warn">${isZh ? "↑ 典型 Launch-bound 特征：下方蓝色 CPU 算子块严丝合缝满载，上方 GPU 却碎成细针且到处是红缝！" : "↑ Classic launch-bound signature: CPU track packed solid while GPU track is fragmented by gaps!"}</text>
          </svg>
        `,
        afterSvg: `
          <svg class="kg-svg" viewBox="0 0 860 92" role="img">
            <rect x="0" y="0" width="860" height="92" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="130" height="92" rx="8" fill="var(--tl-label-bg)" />
            <line x1="130" y1="0" x2="130" y2="92" stroke="var(--tl-divider)" />
            <text x="10" y="32" class="kg-svg-lbl" fill="#38bdf8">GPU Main</text>
            <text x="10" y="68" class="kg-svg-lbl" fill="#60a5fa">CPU Graph</text>
            ${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
              .map((i) => `<rect x="${142 + i * 24}" y="16" width="22" height="22" rx="2" fill="${i % 3 === 0 ? "#38bdf8" : "#34d399"}" />`)
              .join("")}
            <rect x="142" y="54" width="64" height="18" rx="3" fill="#10b981" /><text x="148" y="67" class="kg-svg-dark">GraphLaunch</text>
            <text x="444" y="32" class="kg-svg-ok">${isZh ? "✓ Kernel 首尾紧贴零缝隙，Decode 延迟骤降！" : "✓ Back-to-back GPU kernels with near-zero launch gaps!"}</text>
          </svg>
        `,
        takeaway: isZh
          ? "判断技巧：放大时间轴，如果「下方 PyTorch CPU 轨铺得满满当当，上方 GPU 轨却像虚线一样全是小缝」，就说明你被 CPU 发射速度卡死了——去掉 --enforce-eager 启用 Graph 或把连续 Norm/Activation 融合成单个 Triton 算子！"
          : "Rule: If CPU ops are packed edge-to-edge while GPU kernels look like thin needles with gaps, you are CPU launch-bound — enable CUDA/HIP graphs or fuse small ops.",
        search: "eager cuda graph hip graph launch bound fusion rmsnorm rope 小算子 发射瓶颈 融合",
      },
    ],
  };
}

// ============================================================================
// 2. MULTIMODAL OMNI (vLLM-Omni) MULTI-STAGE PIPELINE GUIDE
// ============================================================================
export function getOmniGuideData(isZh) {
  return {
    introTitle: isZh
      ? "多模态 Omni 流水线剖析指南（vLLM-Omni 跨阶段 DAG 与音频/Diffusion 实战）"
      : "Multimodal Omni Pipeline Guide (vLLM-Omni Multi-Stage DAG, Audio & Diffusion)",
    introSub: isZh
      ? "vLLM-Omni 不是单个模型，而是多个 Stage 通过 Connector 异步接力（如 Thinker → Talker → Code2Wav，或 TextEnc → DiT → VAE）。重点看懂跨阶段流水线重叠、AUDIO_TTFP、AUDIO_RTF 与 Underrun 断音诊断。"
      : "vLLM-Omni orchestrates multiple asynchronous stages via Connectors (Thinker -> Talker -> Code2Wav or TextEnc -> DiT -> VAE). Master async_chunk overlap, AUDIO_TTFP, RTF, and Underrun diagnosis.",
    actionLabel: isZh ? "去「推理总览 / Omni 采样」查看 →" : "Open Omni Overview →",
    actionView: "vllm_overview",

    overviewDiagram: {
      title: isZh
        ? "一、vLLM-Omni 多阶段异步流式流水线全景图（以 Qwen3-Omni / Qwen3-TTS 为例）"
        : "1. vLLM-Omni Multi-Stage Async Streaming Pipeline (Qwen3-Omni / Qwen3-TTS)",
      caption: isZh
        ? "看清 3 个最容易混淆的指标位置：TTFT 是 Stage 0 吐第 1 个文本 Token；AUDIO_TTFP 是 Stage 1/2 吐出第 1 块可播放音频波形（决定“开口快不快”）；Connector TX/In-Flight/RX 是跨阶段搬运隐藏态/Codec 的过路费！"
        : "Locate the 3 key latency milestones: TTFT (Stage 0 first text), AUDIO_TTFP (final stage first playable audio chunk), and Connector TX/In-Flight/RX hop overhead between stages.",
      svg: `
        <svg class="kg-svg" viewBox="0 0 880 236" role="img">
          ${defs("omni1")}
          <rect x="0" y="0" width="880" height="236" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="880" height="24" rx="8" fill="var(--tl-ruler-bg)" />
          <rect x="0" y="24" width="166" height="212" fill="var(--tl-label-bg)" />
          <line x1="166" y1="0" x2="166" y2="236" stroke="var(--tl-divider)" />
          <line x1="0" y1="24" x2="880" y2="24" stroke="var(--tl-divider)" />
          ${[0, 200, 400, 600, 800, 1000]
            .map((ms) => {
              const x = 176 + (ms / 1000) * 680;
              return `<line x1="${x}" y1="24" x2="${x}" y2="236" stroke="var(--tl-grid)" /><text x="${x + 3}" y="16" class="kg-svg-ruler">${ms} ms</text>`;
            })
            .join("")}
          <text x="10" y="16" class="kg-svg-ruler">Omni Stages</text>

          <!-- Stage 0: Thinker / Talker -->
          <text x="10" y="54" class="kg-svg-lbl" fill="#38bdf8">Stage 0 (AR Talker)</text>
          <rect x="176" y="36" width="68" height="26" rx="3" fill="#ec4899" /><text x="186" y="53" class="kg-svg-dark">Prefill</text>
          <rect x="246" y="36" width="110" height="26" rx="3" fill="#38bdf8" /><text x="256" y="53" class="kg-svg-dark">Chunk 0 (25帧)</text>
          <rect x="358" y="36" width="130" height="26" rx="3" fill="#38bdf8" /><text x="372" y="53" class="kg-svg-dark">Chunk 1 (50帧)</text>
          <rect x="490" y="36" width="130" height="26" rx="3" fill="#38bdf8" /><text x="504" y="53" class="kg-svg-dark">Chunk 2 (50帧)</text>
          <rect x="622" y="36" width="130" height="26" rx="3" fill="#38bdf8" /><text x="636" y="53" class="kg-svg-dark">Chunk 3 (50帧)</text>

          <!-- Connector Hop -->
          <line x1="0" y1="72" x2="880" y2="72" stroke="var(--tl-divider)" />
          <text x="10" y="96" class="kg-svg-lbl" fill="#a855f7">Connector (SHM/ZMQ)</text>
          <rect x="356" y="81" width="22" height="18" rx="3" fill="#a855f7" />
          <rect x="488" y="81" width="22" height="18" rx="3" fill="#a855f7" />
          <rect x="620" y="81" width="22" height="18" rx="3" fill="#a855f7" />
          <path d="M 356 62 L 367 80" stroke="#38bdf8" stroke-width="1.5" marker-end="url(#arr-cyn-omni1)" />
          <path d="M 367 99 L 378 118" stroke="#38bdf8" stroke-width="1.5" marker-end="url(#arr-cyn-omni1)" />
          <text x="386" y="94" class="kg-svg-ruler">${isZh ? "← TX + In-Flight + RX Decode（异步零拷贝传递 Codec）" : "<- TX + In-Flight + RX Decode (async codec handoff)"}</text>

          <!-- Stage 1: Code2Wav -->
          <line x1="0" y1="110" x2="880" y2="110" stroke="var(--tl-divider)" />
          <text x="10" y="136" class="kg-svg-lbl" fill="#34d399">Stage 1 (Code2Wav)</text>
          <rect x="378" y="119" width="52" height="26" rx="3" fill="#10b981" /><text x="384" y="136" class="kg-svg-dark">Wav 0</text>
          <rect x="510" y="119" width="76" height="26" rx="3" fill="#10b981" /><text x="524" y="136" class="kg-svg-dark">Wav 1</text>
          <rect x="642" y="119" width="76" height="26" rx="3" fill="#10b981" /><text x="656" y="136" class="kg-svg-dark">Wav 2</text>
          <rect x="760" y="119" width="76" height="26" rx="3" fill="#10b981" /><text x="774" y="136" class="kg-svg-dark">Wav 3</text>

          <!-- Client Audio Playback Track -->
          <line x1="0" y1="156" x2="880" y2="156" stroke="var(--tl-divider)" />
          <text x="10" y="182" class="kg-svg-lbl" fill="#fbbf24">Client Audio 播放</text>
          <rect x="430" y="166" width="145" height="24" rx="3" fill="#fbbf24" /><text x="456" y="182" class="kg-svg-dark">🔊 播放 Wav 0</text>
          <rect x="576" y="166" width="150" height="24" rx="3" fill="#fbbf24" /><text x="606" y="182" class="kg-svg-dark">🔊 播放 Wav 1</text>
          <rect x="727" y="166" width="128" height="24" rx="3" fill="#fbbf24" /><text x="752" y="182" class="kg-svg-dark">🔊 播放 Wav 2</text>

          <!-- TTFT & AUDIO_TTFP vertical markers -->
          <line x1="246" y1="24" x2="246" y2="216" stroke="#ec4899" stroke-width="1.4" stroke-dasharray="3 3" />
          <text x="178" y="218" class="kg-svg-code" fill="#f472b6">↑ TTFT (100ms)</text>
          <line x1="430" y1="24" x2="430" y2="216" stroke="#22c55e" stroke-width="1.6" stroke-dasharray="4 3" />
          <text x="436" y="218" class="kg-svg-ok">↑ AUDIO_TTFP (370ms · 首段可播放音频到达！)</text>
        </svg>
      `,
      steps: isZh
        ? [
            "① 先看「推理总览」的 Stage DAG 拓扑图：哪个 Stage 节点亮红或 Queue 积压，就说明瓶颈卡在哪个阶段；点任意 Stage 卡片可直接跳去单独采样该 Stage！",
            "② 查首音延迟（AUDIO_TTFP）看三段之和：Stage 0 首块生成 + Connector In-Flight 传输 + Stage 1 首块声码器解码。首块越小（如 initial_codec_chunk_frames=25），开口越快。",
            "③ 查播音流畅度看 AUDIO_RTF 和 Underrun：RTF < 1.0 且 Continuity OK ≈ 100% 才不会断音；若某段 Wav 产出晚于上一段播完时间，就会触发 AUDIO_UNDERRUN 告警！",
          ]
        : [
            "1) Check the Stage DAG in Omni Overview first: queued/red nodes immediately pinpoint the bottleneck stage; click any stage node to profile it.",
            "2) AUDIO_TTFP = Stage 0 first chunk + Connector hop + Stage 1 first vocoder decode; smaller initial_codec_chunk_frames lowers first-audio latency.",
            "3) AUDIO_RTF < 1.0 and ~100% Continuity OK guarantee smooth streaming; any chunk arriving after playback buffer empties triggers AUDIO_UNDERRUN.",
          ],
    },

    cases: [
      {
        id: "omni-async-chunk",
        badge: isZh ? "Omni 实战案例 1 · 首音延迟优化" : "Omni Case 1 · First-Audio Latency (AUDIO_TTFP)",
        title: isZh
          ? "案例 1：关闭 async_chunk（串行干等）vs 开启 async_chunk + 首块极速切分（TTFP 1.4s → 0.35s）"
          : "Case 1: Serial Stage Execution vs async_chunk + Small Initial Chunk (AUDIO_TTFP 1.4s -> 0.35s)",
        summary: isZh
          ? "未开启 async_chunk 时，Stage 1 (Code2Wav) 必须死等 Stage 0 (Talker) 把整句话的几百帧 Codec 全部生成完毕才开工；开启 async_chunk 后，Stage 0 每吐完一个小 Chunk 就通过 Connector 流式推给 Stage 1 并行解码，首音延迟暴降 4 倍！"
          : "Without async_chunk, Stage 1 sits idle until Stage 0 finishes the entire utterance. Enabling async_chunk streams small chunks over the Connector immediately, cutting AUDIO_TTFP by 4x.",
        beforeTitle: isZh
          ? "优化前（Before · async_chunk=false）：Stage 1 干等 1200ms 才启动 → AUDIO_TTFP 高达 1,450 ms"
          : "Before (async_chunk=false): Stage 1 Waits 1200ms -> AUDIO_TTFP = 1,450 ms",
        afterTitle: isZh
          ? "优化后（After · async_chunk=true, initial_chunk=25）：两阶段高度重叠 → AUDIO_TTFP 降至 350 ms（4.1x 提速）"
          : "After (async_chunk=true, initial_chunk=25): High Overlap -> AUDIO_TTFP = 350 ms (4.1x faster)",
        metrics: [
          ["AUDIO_TTFP (首音延迟)", "1,450 ms", "350 ms", "4.14x"],
          [isZh ? "Stage 1 初始空等时长" : "Stage 1 Idle Wait", "1,200 ms", "210 ms", "-82%"],
          [isZh ? "关键配置旋钮" : "Deploy YAML Knobs", "async_chunk: false", "async_chunk: true + chunk=25", "流式生效"],
        ],
        beforeSvg: `
          <svg class="kg-svg" viewBox="0 0 860 100" role="img">
            <rect x="0" y="0" width="860" height="100" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="146" height="100" rx="8" fill="var(--tl-label-bg)" />
            <line x1="146" y1="0" x2="146" y2="100" stroke="var(--tl-divider)" />
            <text x="10" y="34" class="kg-svg-lbl" fill="#38bdf8">Stage 0 (Talker)</text>
            <text x="10" y="72" class="kg-svg-lbl" fill="#34d399">Stage 1 (Code2Wav)</text>
            <rect x="158" y="18" width="520" height="24" rx="3" fill="#38bdf8" /><text x="305" y="34" class="kg-svg-dark">整句 Codec 串行生成 (1200 ms)</text>
            <rect x="158" y="56" width="520" height="24" rx="3" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-dasharray="5 4" /><text x="315" y="72" class="kg-svg-warn">Stage 1 彻底闲置等待 1200 ms！</text>
            <rect x="682" y="56" width="145" height="24" rx="3" fill="#10b981" /><text x="698" y="72" class="kg-svg-dark">整句 Wav 解码</text>
          </svg>
        `,
        afterSvg: `
          <svg class="kg-svg" viewBox="0 0 860 100" role="img">
            <rect x="0" y="0" width="860" height="100" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="146" height="100" rx="8" fill="var(--tl-label-bg)" />
            <line x1="146" y1="0" x2="146" y2="100" stroke="var(--tl-divider)" />
            <text x="10" y="34" class="kg-svg-lbl" fill="#38bdf8">Stage 0 (Talker)</text>
            <text x="10" y="72" class="kg-svg-lbl" fill="#34d399">Stage 1 (Code2Wav)</text>
            <rect x="158" y="18" width="95" height="24" rx="3" fill="#38bdf8" /><text x="174" y="34" class="kg-svg-dark">Chunk 0</text>
            <rect x="256" y="18" width="130" height="24" rx="3" fill="#38bdf8" /><text x="292" y="34" class="kg-svg-dark">Chunk 1</text>
            <rect x="389" y="18" width="130" height="24" rx="3" fill="#38bdf8" /><text x="425" y="34" class="kg-svg-dark">Chunk 2</text>
            <rect x="522" y="18" width="130" height="24" rx="3" fill="#38bdf8" /><text x="558" y="34" class="kg-svg-dark">Chunk 3</text>

            <rect x="258" y="56" width="54" height="24" rx="3" fill="#10b981" /><text x="266" y="72" class="kg-svg-dark">Wav0</text>
            <rect x="392" y="56" width="70" height="24" rx="3" fill="#10b981" /><text x="406" y="72" class="kg-svg-dark">Wav1</text>
            <rect x="525" y="56" width="70" height="24" rx="3" fill="#10b981" /><text x="539" y="72" class="kg-svg-dark">Wav2</text>
            <rect x="656" y="56" width="70" height="24" rx="3" fill="#10b981" /><text x="670" y="72" class="kg-svg-dark">Wav3</text>
            <line x1="312" y1="12" x2="312" y2="88" stroke="#22c55e" stroke-width="2" stroke-dasharray="4 3" />
            <text x="322" y="94" class="kg-svg-ok">${isZh ? "↑ 350ms 即吐出第 1 段音频（比串行快 4 倍！）" : "↑ First playable audio at 350ms (4x faster than serial!)"}</text>
          </svg>
        `,
        takeaway: isZh
          ? "注意权衡：async_chunk 会因为多次小 Chunk 推理略微增加总计算量（吞吐微降），但对实时语音对话/TTS 的首音体感提升极其巨大；离线批量合成则可适当增大 codec_chunk_frames 换取更高吞吐。"
          : "Trade-off: async_chunk trades slight extra compute for dramatically lower AUDIO_TTFP; for offline batch jobs, larger codec_chunk_frames maximizes throughput.",
        search: "omni async_chunk audio_ttfp talker code2wav connector stage 首音延迟 流式",
      },
      {
        id: "omni-rtf-underrun",
        badge: isZh ? "Omni 实战案例 2 · 音频卡顿断音排查" : "Omni Case 2 · Audio Underrun & RTF >= 1.0",
        title: isZh
          ? "案例 2：RTF ≥ 1.0 与 Audio Underrun 断音诊断（为什么语音播着播着卡一下？）"
          : "Case 2: Diagnosing AUDIO_RTF >= 1.0 & Streaming Audio Underrun Stutters",
        summary: isZh
          ? "流式音频播放要求「生产速度必须快于播放速度（RTF = 生成耗时 / 音频时长 < 1.0）」。当高并发下 Talker 饱和、或 Stage 0 与 Stage 1 挤在同一张 GPU 上抢算力时，第 2 块 Wav 迟到，客户端缓冲区播空，就会听到刺耳的咔哒断音（AUDIO_UNDERRUN）！"
          : "Smooth playback requires RTF = gen_time / audio_duration < 1.0. When Talker saturates or stages contend for one GPU, late chunks drain the playback buffer, causing audible stutters (AUDIO_UNDERRUN).",
        beforeTitle: isZh
          ? "问题态（Before · RTF=1.28）：Wav 1 迟到 180ms → 播放轨出现红色断音空窗（Underrun）"
          : "Before (RTF=1.28): Wav 1 Arrives 180ms Late -> Red Audible Underrun Gap on Playback",
        afterTitle: isZh
          ? "健康态（After · 增大 Chunk + 启用 Code2Wav Graph / 独立 Stage）：RTF=0.58，播放无缝衔接（Continuity 100%）"
          : "After (Larger Chunk + Code2Wav Graph): RTF=0.58, Seamless Continuous Playback (Continuity 100%)",
        metrics: [
          ["AUDIO_RTF (实时率)", "1.28 (告警)", "0.58 (安全)", "2.2x 余量"],
          ["Audio Underrun P99", "180 ms (断音)", "0 ms", "零卡顿"],
          ["Continuity OK %", "62%", "100%", "+38 pp"],
        ],
        beforeSvg: `
          <svg class="kg-svg" viewBox="0 0 860 96" role="img">
            <rect x="0" y="0" width="860" height="96" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="146" height="96" rx="8" fill="var(--tl-label-bg)" />
            <line x1="146" y1="0" x2="146" y2="96" stroke="var(--tl-divider)" />
            <text x="10" y="32" class="kg-svg-lbl" fill="#10b981">Code2Wav 产出</text>
            <text x="10" y="70" class="kg-svg-lbl" fill="#fbbf24">客户端播放</text>
            <rect x="158" y="16" width="160" height="22" rx="3" fill="#10b981" /><text x="195" y="31" class="kg-svg-dark">产出 Wav 0 (1s)</text>
            <rect x="498" y="16" width="180" height="22" rx="3" fill="#10b981" /><text x="530" y="31" class="kg-svg-dark">Wav 1 迟到产出！</text>
            <rect x="318" y="54" width="160" height="22" rx="3" fill="#fbbf24" /><text x="358" y="69" class="kg-svg-dark">🔊 播 Wav 0</text>
            <rect x="478" y="54" width="200" height="22" rx="3" fill="rgba(239,68,68,0.25)" stroke="#ef4444" stroke-dasharray="4 3" /><text x="502" y="69" class="kg-svg-warn">🔇 Underrun 断音 180ms!</text>
            <rect x="678" y="54" width="150" height="22" rx="3" fill="#fbbf24" /><text x="712" y="69" class="kg-svg-dark">🔊 播 Wav 1</text>
          </svg>
        `,
        afterSvg: `
          <svg class="kg-svg" viewBox="0 0 860 96" role="img">
            <rect x="0" y="0" width="860" height="96" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="146" height="96" rx="8" fill="var(--tl-label-bg)" />
            <line x1="146" y1="0" x2="146" y2="96" stroke="var(--tl-divider)" />
            <text x="10" y="32" class="kg-svg-lbl" fill="#10b981">Code2Wav 产出</text>
            <text x="10" y="70" class="kg-svg-lbl" fill="#fbbf24">客户端播放</text>
            <rect x="158" y="16" width="110" height="22" rx="3" fill="#10b981" /><text x="176" y="31" class="kg-svg-dark">产出 Wav0</text>
            <rect x="295" y="16" width="110" height="22" rx="3" fill="#10b981" /><text x="313" y="31" class="kg-svg-dark">提前产 Wav1</text>
            <rect x="435" y="16" width="110" height="22" rx="3" fill="#10b981" /><text x="453" y="31" class="kg-svg-dark">提前产 Wav2</text>
            <rect x="268" y="54" width="160" height="22" rx="3" fill="#fbbf24" /><text x="308" y="69" class="kg-svg-dark">🔊 播 Wav 0</text>
            <rect x="429" y="54" width="160" height="22" rx="3" fill="#fbbf24" /><text x="469" y="69" class="kg-svg-dark">🔊 播 Wav 1</text>
            <rect x="590" y="54" width="160" height="22" rx="3" fill="#fbbf24" /><text x="630" y="69" class="kg-svg-dark">🔊 播 Wav 2</text>
            <text x="760" y="69" class="kg-svg-ok">✓ 0 断音</text>
          </svg>
        `,
        takeaway: isZh
          ? "排查路径：在 Omni 总览看到 AUDIO_RTF ≥ 1 或 AUDIO_UNDERRUN 告警时，先对比 Stage 0 与 Stage 1 的单步耗时——Talker 慢就加 Talker 副本或开 Graph，Code2Wav 慢就调大 codec_chunk_frames 与启用声码器 Graph！此外 Diffusion 图像/视频模型同样适用：在时间轴里观察「TextEnc → DiT Denoise N 步循环 → VAE Decode」，通过步均耗时判断是否开启 Cache-DiT / USP 并行。"
          : "Triage: When AUDIO_RTF >= 1 or Underrun alerts fire, compare Stage 0 vs Stage 1 gen times — scale Talker replicas or enlarge codec_chunk_frames + enable Code2Wav graphs. For Diffusion pipelines, inspect TextEnc -> DiT Denoise Steps -> VAE Decode to size Cache-DiT or USP parallelism.",
        search: "omni rtf underrun continuity code2wav talker diffusion dit vae 断音 实时率 多模态",
      },
    ],
  };
}

// ============================================================================
// 3. PURE KERNEL MICROARCHITECTURE OPTIMIZATION CASE STUDIES (Kernel Studio)
// ============================================================================
export function getKernelGuideData(isZh) {
  return {
    introTitle: isZh
      ? "纯算子微架构优化实战（Kernel Studio · 真实算子优化前后剖析）"
      : "Single-Kernel Microarch Optimization Playbook (Real Before/After Case Studies)",
    introSub: isZh
      ? "完全脱离推理框架，直接深入单个 GPU Kernel 内部（rocprofv3 ATT 周期级时间轴 + ISA + 源码 + 占用率）。先用 1 分钟看懂核心原理 Nonhidden，再通过 3 个完整真实算子优化前后案例掌握实战打法。"
      : "Dive inside individual GPU kernels with cycle-accurate rocprofv3 ATT timelines, ISA, source correlation, and occupancy limits via 3 end-to-end optimization case studies.",
    actionLabel: isZh ? "打开本机真实案例实操 →" : "Open Real gfx1151 Captures →",
    actionView: "kernel_lab",

    overviewDiagram: {
      title: isZh
        ? "一、读图必知 1 分钟：为什么优化只盯「Nonhidden（非隐藏延迟）」？"
        : "1. Essential 1-Minute Concept: Why You Should Always Optimize 'Nonhidden Latency'",
      caption: isZh
        ? "同样是 Wave 0 停在 s_waitcnt 等了 240 cyc（红斜纹）：上方孤零零单波运行，240 cyc 全是浪费（Nonhidden=240）；下方同 SIMD 的 Wave 1 正用 v_wmma/v_fma 把算力管线喂满，盖住了 190 cyc（Hidden=79%），真正暴露的 Nonhidden 仅剩 50 cyc！"
        : "Wave 0 waits 240 cyc in both scenarios: alone (top) all 240 cyc stall the SIMD (Nonhidden=240); with sibling Wave 1 running WMMA/VALU (bottom), 190 cyc are masked (Hidden=79%), leaving only 50 cyc exposed!",
      svg: `
        <svg class="kg-svg" viewBox="0 0 880 232" role="img">
          ${defs("hl")}
          <rect x="0" y="0" width="880" height="232" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="880" height="22" rx="8" fill="var(--tl-ruler-bg)" />
          <rect x="0" y="22" width="146" height="210" fill="var(--tl-label-bg)" />
          <line x1="146" y1="0" x2="146" y2="232" stroke="var(--tl-divider)" />
          ${[0, 100, 200, 300, 400]
            .map((cyc) => {
              const x = 156 + (cyc / 400) * 695;
              return `<line x1="${x}" y1="22" x2="${x}" y2="232" stroke="var(--tl-grid)" /><text x="${x + 3}" y="15" class="kg-svg-ruler">${cyc} cyc</text>`;
            })
            .join("")}
          <text x="10" y="15" class="kg-svg-ruler">SIMD 0 对比</text>

          <!-- Top half: Bad (No hiding) -->
          <text x="10" y="48" class="kg-svg-lbl" fill="#f87171">差：单波裸等</text>
          <text x="10" y="64" class="kg-svg-ruler">Slot 1 空置</text>
          <rect x="156" y="34" width="69" height="24" rx="3" fill="#f59e0b" /><text x="162" y="50" class="kg-svg-dark">load</text>
          <rect x="225" y="34" width="417" height="24" rx="3" fill="url(#stall-h-hl)" stroke="#ef4444" stroke-width="1.3" />
          <text x="310" y="50" class="kg-svg-light">s_waitcnt (240 cyc 全暴露 = Nonhidden!)</text>
          <rect x="642" y="34" width="138" height="24" rx="3" fill="#22c55e" /><text x="676" y="50" class="kg-svg-dark">v_fma</text>
          <text x="156" y="76" class="kg-svg-warn">${isZh ? "↑ Total = 240 | Hidden = 0% | Nonhidden = 240 cyc（GPU 算力彻底空转）" : "↑ Total = 240 | Hidden = 0% | Nonhidden = 240 cyc (SIMD completely idle)"}</text>

          <line x1="0" y1="92" x2="880" y2="92" stroke="var(--tl-divider)" stroke-dasharray="4 3" />

          <!-- Bottom half: Good (Hidden by Wave 1) -->
          <text x="10" y="124" class="kg-svg-lbl" fill="#34d399">好：Slot 0 (W0)</text>
          <text x="10" y="172" class="kg-svg-lbl" fill="#34d399">好：Slot 1 (W1)</text>
          <rect x="156" y="106" width="69" height="24" rx="3" fill="#f59e0b" /><text x="162" y="122" class="kg-svg-dark">load</text>
          <rect x="225" y="106" width="417" height="24" rx="3" fill="url(#stall-h-hl)" stroke="rgba(239,68,68,0.6)" />
          <text x="330" y="122" class="kg-svg-light">s_waitcnt (Total 仍是 240)</text>
          <rect x="642" y="106" width="138" height="24" rx="3" fill="#10b981" /><text x="670" y="122" class="kg-svg-dark">v_wmma</text>

          <rect x="260" y="100" width="330" height="90" rx="4" fill="rgba(56,189,248,0.13)" stroke="#38bdf8" stroke-dasharray="4 3" />
          <text x="296" y="147" class="kg-svg-accent">${isZh ? "✓ 190 cyc 被 Wave 1 算力掩盖 (Hidden 79%)" : "✓ 190 cyc masked by Wave 1 (Hidden 79%)"}</text>

          <rect x="260" y="156" width="192" height="24" rx="3" fill="#10b981" /><text x="304" y="172" class="kg-svg-dark">v_wmma (110 cyc)</text>
          <rect x="452" y="156" width="138" height="24" rx="3" fill="#22c55e" /><text x="488" y="172" class="kg-svg-dark">v_fma (80)</text>
          <text x="156" y="216" class="kg-svg-ok">${isZh ? "✓ 真正拖慢 Kernel 的 Nonhidden 只有左右没被盖住的 50 cyc！优化永远按 Nonhidden 排序找热点。" : "✓ Only the uncovered 50 cyc are Nonhidden! Always sort ISA & Flamegraph by Nonhidden."}</text>
        </svg>
      `,
      steps: isZh
        ? [
            "① 管线隐藏优先级（与 AMD RCV 一致）：WMMA > VALU > VMEM/LDS/FLAT > SALU/SMEM > Wait/Other；高优管线忙碌时可隐藏低优管线的等待。",
            "② 为什么横轴单位是 cycles（时钟周期）？因为 GPU 频率会随功耗/温度波动，周期数才是微架构真实硬开销。",
          ]
        : [
            "1) Pipe hiding priority (matches AMD RCV): WMMA > VALU > VMEM/LDS/FLAT > SALU/SMEM > Wait/Other.",
            "2) Why shader cycles instead of ms? GPU clock frequency fluctuates dynamically; hardware cycles are deterministic.",
          ],
    },

    cases: [
      {
        id: "kern-rmsnorm",
        badge: isZh ? "纯算子案例 1 · 访存停顿优化（对照本机 Triton RMSNorm）" : "Kernel Case 1 · Memory Stall (Triton RMSNorm)",
        title: isZh
          ? "实战 1：Triton RMSNorm BF16 — 用 SVG Waitcnt 弧线定位 vmcnt(0) 死等，改向量化 + num_warps 提速 1.7x"
          : "Case 1: Triton RMSNorm BF16 — Tracing vmcnt(0) via SVG Arcs & Vectorizing Loads for 1.7x Speedup",
        summary: isZh
          ? "在本机 gfx1151 实采的 Triton RMSNorm (256×4096 BF16) 中，一打开微架构剖析就能看到 Stall 占 59.7%，Top-1 热点指令就是 s_waitcnt vmcnt(0)。点它右侧的「← mem」徽标，SVG 弧线立刻指向上方 tl.load 生成的 buffer_load 指令！"
          : "In our real gfx1151 Triton RMSNorm (256x4096 BF16) capture, Stall hits 59.7% with s_waitcnt vmcnt(0) at #1. Clicking its '← mem' pill traces the SVG arc directly to the culprit buffer_load.",
        beforeTitle: isZh
          ? "优化前（Before · num_warps=4, 单缓冲顺序加载）：load x → 死等 vmcnt(0) → load w → 再次死等，Stall 59.7%"
          : "Before (num_warps=4, Serial Loads): load x -> vmcnt(0) stall -> load w -> stall again (Stall 59.7%)",
        afterTitle: isZh
          ? "优化后（After · 提前合并发射 load x & w + 128-bit 向量化 + num_warps=8）：双路在途访存重叠，Nonhidden 降 42%"
          : "After (Hoisted Coalesced Loads x & w + 128-bit Vectorization + num_warps=8): Nonhidden -42% (1.72x)",
        codeBefore: `# Before: 串行加载 + 过早等待 (生成两次独立的 vmcnt(0) 死等)
x = tl.load(x_ptr + row * stride + cols, mask=mask).to(tl.float32)
var = tl.sum(x * x, axis=0) / N        # ← 这里被迫插 s_waitcnt vmcnt(0) 等 x
w = tl.load(w_ptr + cols, mask=mask)   # ← 等算完 var 才发 w 加载，又等一次！
y = (x * tl.rsqrt(var + eps) * w).to(tl.bfloat16)`,
        codeAfter: `# After: 提前一并发射 x 与 w 加载 + 16B 对齐提示 + num_warps=8 提升隐藏率
tl.multiple_of(cols, 8)                # 提示编译器生成 buffer_load_b128 (128-bit)
x = tl.load(x_ptr + row * stride + cols, mask=mask).to(tl.float32)
w = tl.load(w_ptr + cols, mask=mask).to(tl.float32)   # ← 与 x 并发在途！
var = tl.sum(x * x, axis=0) / N        # x 返回即算，w 延迟被归约计算完全掩盖！
y = (x * tl.rsqrt(var + eps) * w).to(tl.bfloat16)`,
        metrics: [
          ["Nonhidden Cycles", "100,754 cyc", "58,400 cyc", "1.72x"],
          ["Stall 占比", "59.7%", "34.1%", "-25.6 pp"],
          ["Hidden Latency %", "32.2%", "49.5%", "+17.3 pp"],
          ["VGPR / Scratch", "72V / 0 B", "64V / 0 B", "更低寄存器压力"],
        ],
        beforeSvg: `
          <svg class="kg-svg" viewBox="0 0 860 132" role="img">
            ${defs("k1b")}
            <rect x="0" y="0" width="860" height="132" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="275" height="132" rx="8" fill="var(--tl-label-bg)" />
            <line x1="275" y1="0" x2="275" y2="132" stroke="var(--tl-divider)" />
            <text x="12" y="18" class="kg-svg-ruler">ISA + SVG Waitcnt 弧线</text>
            <text x="40" y="46" class="kg-svg-code" fill="#38bdf8">#12 buffer_load_b64 (x)</text>
            <text x="40" y="76" class="kg-svg-code" fill="#f59e0b">#13 s_waitcnt vmcnt(0)</text>
            <text x="40" y="106" class="kg-svg-code" fill="#38bdf8">#24 buffer_load_b64 (w)</text>
            <path d="M 34 42 C 10 42, 10 72, 34 72" fill="none" stroke="#f59e0b" stroke-width="2" marker-end="url(#arr-amb-k1b)" />

            <rect x="288" y="28" width="38" height="24" rx="3" fill="#f59e0b" /><text x="292" y="44" class="kg-svg-dark">Ld x</text>
            <rect x="326" y="28" width="160" height="24" rx="3" fill="url(#stall-h-k1b)" stroke="#ef4444" /><text x="348" y="44" class="kg-svg-light">vmcnt(0) 死等 x</text>
            <rect x="486" y="28" width="76" height="24" rx="3" fill="#22c55e" /><text x="498" y="44" class="kg-svg-dark">sum(x²)</text>
            <rect x="562" y="28" width="36" height="24" rx="3" fill="#f59e0b" /><text x="566" y="44" class="kg-svg-dark">Ld w</text>
            <rect x="598" y="28" width="150" height="24" rx="3" fill="url(#stall-h-k1b)" stroke="#ef4444" /><text x="618" y="44" class="kg-svg-light">再次死等 w！</text>
            <rect x="748" y="28" width="60" height="24" rx="3" fill="#22c55e" /><text x="758" y="44" class="kg-svg-dark">x*w</text>

            <rect x="288" y="58" width="38" height="6" fill="#22c55e" /><rect x="326" y="58" width="160" height="6" fill="#ef4444" />
            <rect x="486" y="58" width="112" height="6" fill="#22c55e" /><rect x="598" y="58" width="150" height="6" fill="#ef4444" />
            <rect x="748" y="58" width="60" height="6" fill="#22c55e" />
            <text x="288" y="96" class="kg-svg-warn">${isZh ? "↑ 串行承受了「2 次完整 DRAM 往返延迟」，底部 Wave State 出现两段长红条！" : "↑ Pays TWO sequential DRAM round-trips; two wide red STALL bands!"}</text>
          </svg>
        `,
        afterSvg: `
          <svg class="kg-svg" viewBox="0 0 860 98" role="img">
            ${defs("k1a")}
            <rect x="0" y="0" width="860" height="98" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="275" height="98" rx="8" fill="var(--tl-label-bg)" />
            <line x1="275" y1="0" x2="275" y2="98" stroke="var(--tl-divider)" />
            <text x="12" y="34" class="kg-svg-code" fill="#38bdf8">#12 buffer_load_b128 (x)</text>
            <text x="12" y="58" class="kg-svg-code" fill="#38bdf8">#13 buffer_load_b128 (w)</text>
            <text x="12" y="82" class="kg-svg-code" fill="#f59e0b">#14 s_waitcnt vmcnt(1)</text>

            <rect x="288" y="20" width="34" height="24" rx="3" fill="#f59e0b" /><text x="292" y="36" class="kg-svg-dark">Ld x</text>
            <rect x="322" y="20" width="34" height="24" rx="3" fill="#f59e0b" /><text x="326" y="36" class="kg-svg-dark">Ld w</text>
            <rect x="356" y="20" width="120" height="24" rx="3" fill="url(#stall-h-k1a)" stroke="#ef4444" /><text x="366" y="36" class="kg-svg-light">vmcnt(1) 仅等 x</text>
            <rect x="476" y="20" width="76" height="24" rx="3" fill="#22c55e" /><text x="488" y="36" class="kg-svg-dark">sum(x²)</text>
            <rect x="552" y="20" width="60" height="24" rx="3" fill="#22c55e" /><text x="562" y="36" class="kg-svg-dark">x*w</text>
            <line x1="616" y1="14" x2="616" y2="86" stroke="#22c55e" stroke-width="2" stroke-dasharray="4 3" />
            <text x="628" y="36" class="kg-svg-ok">${isZh ? "✓ 省掉整整 1 次 DRAM 往返！" : "✓ Eliminated 1 full DRAM round-trip!"}</text>

            <rect x="288" y="50" width="68" height="6" fill="#22c55e" /><rect x="356" y="50" width="120" height="6" fill="#ef4444" /><rect x="476" y="50" width="136" height="6" fill="#22c55e" />
            <text x="288" y="82" class="kg-svg-ok">${isZh ? "✓ w 的访存延迟被 sum(x²) 规约计算完全吃掉，单波延迟直降 42%！" : "✓ w's load latency is fully masked by sum(x²) reduction!"}</text>
          </svg>
        `,
        takeaway: isZh
          ? "实战经验：在 Kernel Studio 遇到内存密集型算子（RMSNorm / LayerNorm / Softmax / RoPE），优先找有没有「连续两段独立 s_waitcnt vmcnt(0)」，把后续要用到的权重或偏置加载提前一并发射，并用 tl.multiple_of 触发 128-bit 向量化！"
          : "Tip: For memory-bound kernels (RMSNorm/Softmax/RoPE), hoist all independent weight/bias loads together and annotate alignment so the compiler emits 128-bit buffer_load_b128.",
        search: "triton rmsnorm vmcnt buffer_load_b128 stall prefetch vectorize 实战案例 优化前后",
      },
      {
        id: "kern-gemm-lds",
        badge: isZh ? "纯算子案例 2 · 矩阵管线气泡优化（对照本机 BF16 GEMM）" : "Kernel Case 2 · WMMA / LDS Bubbles (BF16 GEMM)",
        title: isZh
          ? "实战 2：BF16 GEMM (WMMA) — 破解 LDS 55% 拥堵 & Occupancy=2/16w，把 v_wmma 气泡填满"
          : "Case 2: BF16 GEMM (WMMA) — Fixing 55% LDS Congestion & 2/16w Occupancy to Saturate v_wmma",
        summary: isZh
          ? "本机实采的 BF16 GEMM 报告了三条精准诊断：① LDS 占比 55.4% 而 WMMA 仅 4.2%；② Occupancy Limiter 指向 LDS (24.8 KiB) 把并发波压到 2/16w（12.5%）；③ Pipe Utilization 里 MATRIX 轨道满是空洞！下面看如何通过 Swizzle + 压缩 LDS 双缓冲翻盘。"
          : "Our local BF16 GEMM capture flags 3 issues: LDS=55.4% vs WMMA=4.2%, LDS=24.8 KiB capping occupancy to 2/16w (12.5%), and wide bubbles in the MATRIX lane. Here is how Swizzle + compact double buffering fixes it.",
        beforeTitle: isZh
          ? "优化前（Before · 24.8 KiB LDS + Bank 冲突）：MATRIX 轨大片空洞，LDS 塞满 55%，仅 2 Waves/SIMD"
          : "Before (24.8 KiB LDS + Bank Conflicts): MATRIX Starved with Bubbles, LDS 55%, Only 2 Waves/SIMD",
        afterTitle: isZh
          ? "优化后（After · XOR Swizzle + 紧凑 16 KiB LDS 双缓冲）：Occupancy 翻倍至 4/16w，MATRIX 轨连片满载！"
          : "After (XOR Swizzle + Compact 16 KiB Double Buffer): 4/16w Occupancy, Dense MATRIX Execution!",
        codeBefore: `// Before: 按行连续存 LDS，32 个线程按列读取 B 矩阵时全部撞在同一 LDS Bank！
lds_B[k][n] = global_B[...];
__syncthreads();               // s_barrier + s_waitcnt lgkmcnt(0) 长时间卡住 WMMA
v_wmma_f32_16x16x16_bf16(acc, reg_A, lds_B[k][n]);`,
        codeAfter: `// After: XOR Swizzle 消除 32-Bank 冲突 + 双缓冲 (buf ^ 1) 让 LDS 与 WMMA 并行！
int col_swizzled = n ^ ((k & 0x7) << 3);   // 错开 32 Bank，单周期无冲突满速读
lds_B[stage ^ 1][k][col_swizzled] = prefetch_next_B; // 后台写入下一块缓冲
v_wmma_f32_16x16x16_bf16(acc, reg_A, lds_B[stage][k][col_swizzled]); // 同步满速算！`,
        metrics: [
          ["Occupancy (Waves/SIMD)", "2 / 16 (LDS 受限)", "4 / 16 (翻倍)", "2.0x 并发波"],
          ["MATRIX (WMMA) 耗时占比", "4.2% (气泡多)", "38.5% (接近满载)", "+34.3 pp"],
          ["LDS (ds_*) 占比", "55.4% (Bank冲突)", "22.1%", "-33.3 pp"],
          ["Nonhidden Speedup", "36,186 cyc", "18,900 cyc", "1.91x"],
        ],
        beforeSvg: `
          <svg class="kg-svg" viewBox="0 0 860 138" role="img">
            <rect x="0" y="0" width="860" height="138" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="124" height="138" rx="8" fill="var(--tl-label-bg)" />
            <line x1="124" y1="0" x2="124" y2="138" stroke="var(--tl-divider)" />
            <text x="10" y="34" class="kg-svg-lbl" fill="#10b981">MATRIX (WMMA)</text>
            <text x="10" y="72" class="kg-svg-lbl" fill="#fb923c">LDS (ds_*)</text>
            <text x="10" y="108" class="kg-svg-lbl" fill="#f59e0b">VMEM (load)</text>

            <rect x="138" y="20" width="54" height="22" rx="3" fill="#10b981" />
            <rect x="194" y="18" width="210" height="26" rx="4" fill="rgba(239,68,68,0.1)" stroke="#ef4444" stroke-dasharray="5 4" /><text x="234" y="35" class="kg-svg-warn">WMMA 气泡（等 LDS 供数）</text>
            <rect x="406" y="20" width="54" height="22" rx="3" fill="#10b981" />
            <rect x="462" y="18" width="210" height="26" rx="4" fill="rgba(239,68,68,0.1)" stroke="#ef4444" stroke-dasharray="5 4" /><text x="502" y="35" class="kg-svg-warn">WMMA 气泡（等 LDS 供数）</text>
            <rect x="674" y="20" width="54" height="22" rx="3" fill="#10b981" />

            <rect x="196" y="58" width="206" height="20" rx="3" fill="#fb923c" /><text x="218" y="72" class="kg-svg-dark">ds_load Bank Conflict 排队</text>
            <rect x="464" y="58" width="206" height="20" rx="3" fill="#fb923c" /><text x="486" y="72" class="kg-svg-dark">ds_load Bank Conflict 排队</text>
            <rect x="138" y="96" width="54" height="16" rx="3" fill="#f59e0b" />
            <rect x="406" y="96" width="54" height="16" rx="3" fill="#f59e0b" />
          </svg>
        `,
        afterSvg: `
          <svg class="kg-svg" viewBox="0 0 860 128" role="img">
            <rect x="0" y="0" width="860" height="128" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="124" height="128" rx="8" fill="var(--tl-label-bg)" />
            <line x1="124" y1="0" x2="124" y2="128" stroke="var(--tl-divider)" />
            <text x="10" y="34" class="kg-svg-lbl" fill="#10b981">MATRIX (WMMA)</text>
            <text x="10" y="70" class="kg-svg-lbl" fill="#fb923c">LDS (Swizzled)</text>
            <text x="10" y="102" class="kg-svg-lbl" fill="#f59e0b">VMEM Prefetch</text>

            ${[0, 1, 2, 3, 4, 5, 6]
              .map((i) => `<rect x="${138 + i * 74}" y="20" width="70" height="22" rx="3" fill="#10b981" />`)
              .join("")}
            <text x="275" y="35" class="kg-svg-dark">v_wmma 连续发射（几乎零气泡，提前 48% 完工！）</text>
            ${[0, 1, 2, 3, 4, 5]
              .map((i) => `<rect x="${152 + i * 86}" y="58" width="52" height="18" rx="3" fill="#fb923c" />`)
              .join("")}
            <rect x="138" y="90" width="86" height="16" rx="3" fill="#f59e0b" />
            <rect x="348" y="90" width="86" height="16" rx="3" fill="#f59e0b" />
            <text x="458" y="103" class="kg-svg-ok">${isZh ? "✓ LDS 与 VMEM 隐藏在 WMMA 下方并行跑，Hidden 率跃升至 58%+" : "✓ LDS & VMEM run completely overlapped underneath continuous WMMA!"}</text>
          </svg>
        `,
        takeaway: isZh
          ? "实战经验：改完 GEMM 的 Tile/Swizzle 后，切到顶栏「单算子 A/B 对比」对比前后两次采集：如果看到 MATRIX 占比上升、LDS & WAIT 的 Δ Nonhidden 大幅为负（绿色），就证明真的把矩阵硬件吃满了！"
          : "Tip: Use 'Kernel A/B Diff' after tuning Swizzle/Tiles — look for rising MATRIX share and large negative (green) Δ Nonhidden on LDS and WAIT pipes.",
        search: "gemm wmma mfma lds swizzle bank conflict occupancy limiter 矩阵 气泡 优化前后",
      },
      {
        id: "kern-splitk-tail",
        badge: isZh ? "纯算子案例 3 · 全卡 40 CU 尾波与寄存器溢出" : "Kernel Case 3 · 40-CU Tail Effect & Spill",
        title: isZh
          ? "实战 3：小 Batch Decode GEMV — 消灭 Global View 50% 尾波（Split-K）与 Scratch 寄存器溢出"
          : "Case 3: Small-Batch Decode GEMV — Eliminating 50% Tail Effect (Split-K) & Scratch Register Spills",
        summary: isZh
          ? "LLM 单用户 Decode 时 Batch=1，输出维度切分出来的 Block 数往往很少（比如 46 个 Block 跑在 gfx1151 的 40 个 CU 上），从 Global View 一眼就能看出第 2 波只剩 6 个 CU 在干活（Tail=50%），同时大局部数组还容易触发 Scratch > 0 寄存器溢出。"
          : "Single-request Decode (Batch=1) often yields too few blocks (e.g. 46 blocks on 40 CUs), causing 50% Tail idle waste in Global View plus register spills (Scratch > 0) when tiles are oversized.",
        beforeTitle: isZh
          ? "优化前（Before · Grid=46 Blocks, Scratch=512 B）：34 个 CU 尾部空等 50% + 寄存器溢出写显存"
          : "Before (Grid=46 Blocks, Scratch=512 B): 34 CUs Idle on Wave 2 (Tail=50%) + Register Spill",
        afterTitle: isZh
          ? "优化后（After · Split-K=2 → Grid=80 Blocks, Scratch=0 B）：40 CU 两轮齐头并进（Tail=1.2%，提速 2.1x）"
          : "After (Split-K=2 -> 80 Blocks, Scratch=0 B): All 40 CUs Finish Together (Tail=1.2%, 2.1x Faster)",
        codeBefore: `# Before: 只沿输出维度 N 切分 (46 Blocks 跑 40 CU)，局部累加数组太大触发 VGPR Spill!
grid = (triton.cdiv(N, BLOCK_N),)      # 仅 46 个 Block → 第 2 波 34 个 CU 白等！
acc = tl.zeros((BLOCK_N, 128), tl.float32)  # 超 256 VGPR → Scratch = 512 B 溢出！`,
        codeAfter: `# After: 沿归约维度 K 引入 Split-K 拆成 80 Blocks 铺满 40 CU，并缩小累加 Tile 消灭溢出！
grid = (triton.cdiv(N, BLOCK_N), SPLIT_K)   # 40 × 2 = 80 Blocks 刚好整除 40 CU！
acc = tl.zeros((BLOCK_N,), tl.float32)      # VGPR 降至 96，Scratch = 0 B！`,
        metrics: [
          ["Global View Tail %", "50.0% (34 CU 空转)", "1.2% (齐头并进)", "-48.8 pp"],
          ["Scratch (Spill)", "512 B (严重溢出)", "0 B (零溢出)", "彻底消除"],
          ["VGPR / Occupancy", "256V (5/16w)", "96V (16/16w)", "3.2x 并发波"],
          ["HW Duration 加速比", "84.0 µs", "39.5 µs", "2.13x"],
        ],
        beforeSvg: `
          <svg class="kg-svg" viewBox="0 0 860 128" role="img">
            <rect x="0" y="0" width="860" height="128" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="110" height="128" rx="8" fill="var(--tl-label-bg)" />
            <line x1="110" y1="0" x2="110" y2="128" stroke="var(--tl-divider)" />
            ${[0, 1, 2, 3, 4]
              .map((i) => {
                const y = 16 + i * 20;
                const lbl = ["SE0·CU0", "SE0·CU5", "SE0·CU6", "SE0·CU19", "SE1·CU39"][i];
                return `
                  <text x="10" y="${y + 11}" class="kg-svg-lbl">${lbl}</text>
                  <rect x="124" y="${y}" width="330" height="14" rx="2" fill="#38bdf8" />
                  ${i < 2 ? `<rect x="460" y="${y}" width="330" height="14" rx="2" fill="#34d399" />` : ""}
                `;
              })
              .join("")}
            <rect x="460" y="54" width="330" height="58" rx="4" fill="rgba(239,68,68,0.12)" stroke="#ef4444" stroke-dasharray="5 4" />
            <text x="498" y="88" class="kg-svg-warn">${isZh ? "⚠ 34 个 CU 尾部彻底空等 (Tail=50%)" : "⚠ 34 CUs Completely Idle (Tail=50%)"}</text>
          </svg>
        `,
        afterSvg: `
          <svg class="kg-svg" viewBox="0 0 860 116" role="img">
            <rect x="0" y="0" width="860" height="116" rx="8" fill="var(--tl-bg)" />
            <rect x="0" y="0" width="110" height="116" rx="8" fill="var(--tl-label-bg)" />
            <line x1="110" y1="0" x2="110" y2="116" stroke="var(--tl-divider)" />
            ${[0, 1, 2, 3, 4]
              .map((i) => {
                const y = 14 + i * 19;
                const lbl = ["SE0·CU0", "SE0·CU10", "SE0·CU19", "SE1·CU20", "SE1·CU39"][i];
                return `
                  <text x="10" y="${y + 11}" class="kg-svg-lbl">${lbl}</text>
                  <rect x="124" y="${y}" width="175" height="13" rx="2" fill="#38bdf8" />
                  <rect x="303" y="${y}" width="172" height="13" rx="2" fill="#34d399" />
                `;
              })
              .join("")}
            <line x1="480" y1="10" x2="480" y2="106" stroke="#22c55e" stroke-width="2" stroke-dasharray="4 3" />
            <text x="494" y="56" class="kg-svg-ok">${isZh ? "✓ Split-K 铺满 40 CU + 零 Scratch 溢出" : "✓ Split-K fills all 40 CUs + zero Scratch spill"}</text>
            <text x="494" y="76" class="kg-svg-foot">${isZh ? "Tail 从 50% 降至 1.2%，实测墙上耗时提速 2.1x！" : "Tail drops 50% -> 1.2%, 2.1x wall-time speedup!"}</text>
          </svg>
        `,
        takeaway: isZh
          ? "实战经验：每次优化完单算子，养成「三连检查」习惯——① PMC 资源表确认 Scratch == 0 B；② Global View 确认 Tail % < 15%；③ Pipe Utilization 确认主力算力管线（MATRIX/VALU）无大片周期气泡。"
          : "Checklist after every kernel tweak: (1) Scratch == 0 B, (2) Global View Tail % < 15%, (3) Pipe Utilization free of periodic compute bubbles.",
        search: "split-k tail effect global view scratch spill register gemv 尾波 寄存器溢出 优化前后",
      },
    ],
  };
}
