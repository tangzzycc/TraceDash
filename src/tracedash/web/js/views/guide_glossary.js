/**
 * Separated Quickstart (CLI + Shortcuts) and Categorized Glossary & Triage Matrix
 * covering vLLM, vLLM-Omni, GPU Telemetry, Single-Kernel ATT, and AMD RDNA/CDNA ISA.
 */

export function getQuickstartData(isZh) {
  if (isZh) {
    return {
      title: "快速上手命令与交互快捷键",
      sub: "常用一键启动命令（自动修复 ROCm 多进程 Profiler 丢 GPU 事件）以及站内时间轴 / 单算子周期视图快捷键全览",
      copyBtn: "复制命令",
      copiedBtn: "已复制 ✓",
      secCmds: "一、四大启动场景命令（直接复制即用）",
      cmds: [
        {
          num: "01",
          title: "启动带 Profiler 的 vLLM / vLLM-Omni（ROCm 必用 tracedash launch）",
          desc: "在 AMD ROCm 10+ 下，tracedash launch -- 会自动清理子进程继承的 ROCPROFILER_REGISTER_LIBRARY，避免 PyTorch Profiler 丢失所有 GPU Kernel 事件。",
          code: `tracedash launch -- vllm serve /path/to/model --port 8000 \\
  --profiler-config '{"profiler":"torch","torch_profiler_dir":"/tmp/tracedash_traces","torch_profiler_record_shapes":true,"ignore_frontend":true}'`,
        },
        {
          num: "02",
          title: "启动完整 TraceDash（同时挂载纯 vLLM 与 vLLM-Omni）",
          desc: "支持同时接入多个纯文本 vLLM 与多模态 vLLM-Omni 实例；也可运行后在顶栏点击「+」随时动态增删。",
          code: `tracedash serve --host 0.0.0.0 --port 9000 \\
  --vllm http://127.0.0.1:8000 \\
  --vllm-omni http://127.0.0.1:8091 --profiler-dir /tmp/tracedash_traces`,
        },
        {
          num: "03",
          title: "零推理框架：单独启动「单算子工作台 (Kernel Studio)」",
          desc: "无需任何 vLLM / Omni 服务，直接进入单算子 ATT/PMC 微架构剖析工作台，并可通过 --att-dir 预加载已有目录。",
          code: `tracedash kernel-lab --host 0.0.0.0 --port 9000 \\
  --att-dir /path/to/rocprofv3_att_dir`,
        },
        {
          num: "04",
          title: "手动用 rocprofv3 抓取单个 Kernel 的 ATT 线程跟踪",
          desc: "在终端独立采集后，打开「单算子工作台 → 扫描本机 ATT 目录」即可零拷贝可视化。",
          code: `rocprofv3 --att --kernel-trace --att-target-cu 1 --att-simd-select 0 \\
  --kernel-include-regex "rmsnorm|gemm" -d ./att_out -- python bench.py`,
        },
      ],
      secServingKeys: "二、推理时间轴快捷键（vLLM / vLLM-Omni 时间轴页）",
      servingKeys: [
        { keys: ["滚轮"], desc: "以鼠标指针为中心无级缩放时间轴（可放大至微秒级单个 Kernel）" },
        { keys: ["W", "S"], desc: "聚焦时间轴后快速放大 / 缩小视口" },
        { keys: ["左键拖拽"], desc: "左右平移时间轴；也可拖动顶部 Minimap 蓝框快速定位全局" },
        { keys: ["A", "D"], desc: "聚焦时间轴后向左 / 向右平移" },
        { keys: ["Shift", "拖拽"], desc: "框选区间测算精确耗时 Δt（1000 / Δt 即真实 Decode tok/s）" },
        { keys: ["F"], desc: "一键 Fit 复位全宽；点击 ↩ 返回上一视角" },
        { keys: ["Enter", "Shift+Enter"], desc: "在搜索框匹配项之间依次步进跳转" },
        { keys: ["单击热点行"], desc: "自动跳转并聚焦放大到该算子或空泡最耗时的一次切片" },
      ],
      secKernelKeys: "三、单算子周期时间轴 & ISA 快捷键（Kernel Studio）",
      kernelKeys: [
        { keys: ["滚轮"], desc: "缩放时钟周期（可放大至单周期 1 cyc 看每条指令发射与 Stall）" },
        { keys: ["Shift / 右键", "拖拽"], desc: "拉出周期测距尺，实时计算任意两点间隔 Δ cycles" },
        { keys: ["W / S / A / D / F"], desc: "聚焦画布后缩放、平移与复位全景" },
        { keys: ["单击切片 / ISA / 源码"], desc: "时间轴切片 ↔ ISA 汇编行 ↔ Python/HIP 源码行三向联动高亮" },
        { keys: ["◀", "Iter", "▶"], desc: "在选中 ISA 指令的不同循环迭代（第 1、2、3… 轮）之间步进" },
        { keys: ["← N mem", "→ #wait"], desc: "点击 ISA 表最右列徽标，沿 SVG Waitcnt 弧线在访存与等待间跳转" },
        { keys: ["Top 热点胶囊"], desc: "点击 ISA 表格上方 Top-8 热点速跳条，1 秒锁定关键路径指令" },
        { keys: ["模式切换"], desc: "一键在 Compute Unit / Pipe Utilization / Global View 三视图间切换" },
      ],
    };
  }

  return {
    title: "Quickstart Commands & Keyboard Shortcuts",
    sub: "Copy-paste launch commands (including ROCm mp.spawn GPU-kernel fix) and navigation shortcuts for both workspaces",
    copyBtn: "Copy Cmd",
    copiedBtn: "Copied ✓",
    secCmds: "1. Common Launch Commands",
    cmds: [
      {
        num: "01",
        title: "Launch vLLM / vLLM-Omni with ROCm GPU-Kernel Profiler Fix",
        desc: "tracedash launch -- unsets C-level ROCPROFILER_REGISTER_LIBRARY before mp.spawn so EngineCore workers emit full GPU kernels on ROCm 10+.",
        code: `tracedash launch -- vllm serve /path/to/model --port 8000 \\
  --profiler-config '{"profiler":"torch","torch_profiler_dir":"/tmp/tracedash_traces","torch_profiler_record_shapes":true,"ignore_frontend":true}'`,
      },
      {
        num: "02",
        title: "Start Full TraceDash (vLLM + vLLM-Omni)",
        desc: "Attach multiple standalone vLLM and vLLM-Omni instances at startup or dynamically via '+'.",
        code: `tracedash serve --host 0.0.0.0 --port 9000 \\
  --vllm http://127.0.0.1:8000 \\
  --vllm-omni http://127.0.0.1:8091 --profiler-dir /tmp/tracedash_traces`,
      },
      {
        num: "03",
        title: "Standalone Kernel Studio (Zero Serving Engines)",
        desc: "Boot directly into the single-kernel ATT microarchitecture profiler with optional --att-dir pre-imports.",
        code: `tracedash kernel-lab --host 0.0.0.0 --port 9000 \\
  --att-dir /path/to/rocprofv3_att_dir`,
      },
      {
        num: "04",
        title: "Manual rocprofv3 ATT Capture",
        desc: "Capture offline and open zero-copy via Kernel Studio -> Scan Local ATT Dir.",
        code: `rocprofv3 --att --kernel-trace --att-target-cu 1 --att-simd-select 0 \\
  --kernel-include-regex "rmsnorm|gemm" -d ./att_out -- python bench.py`,
      },
    ],
    secServingKeys: "2. Serving Timeline Shortcuts (vLLM / vLLM-Omni)",
    servingKeys: [
      { keys: ["Wheel"], desc: "Zoom around cursor down to microsecond GPU kernels" },
      { keys: ["W", "S"], desc: "Zoom in / out when focused on timeline" },
      { keys: ["Left Drag"], desc: "Pan horizontally or scrub top minimap" },
      { keys: ["A", "D"], desc: "Pan left / right when focused" },
      { keys: ["Shift", "Drag"], desc: "Measure exact interval Δt (1000 / Δt = tok/s)" },
      { keys: ["F"], desc: "Fit full trace span; ↩ pops previous view" },
      { keys: ["Enter", "Shift+Enter"], desc: "Step forward / backward across search matches" },
      { keys: ["Click Table Row"], desc: "Zoom straight to the hottest slice or idle gap" },
    ],
    secKernelKeys: "3. Kernel Studio Cycle-Timeline & ISA Shortcuts",
    kernelKeys: [
      { keys: ["Wheel"], desc: "Zoom down to single hardware cycles (1 cyc)" },
      { keys: ["Shift / Right", "Drag"], desc: "Cycle ruler displaying exact Δ cycles" },
      { keys: ["W / S / A / D / F"], desc: "Focus-scoped zoom, pan, and reset fit" },
      { keys: ["Click Slice / ISA / Src"], desc: "3-way highlight across Wave Canvas, ISA, and Source" },
      { keys: ["◀", "Iter", "▶"], desc: "Step loop iterations of the selected ISA instruction" },
      { keys: ["← N mem", "→ #wait"], desc: "Follow SVG waitcnt dependency arcs between waits and loads" },
      { keys: ["Top Hotspot Chips"], desc: "1-click jump to Top-8 Nonhidden/Total ISA bottlenecks" },
      { keys: ["View Switch"], desc: "Toggle Compute Unit / Pipe Utilization / Global View" },
    ],
  };
}

export function getGlossaryData(isZh) {
  if (isZh) {
    return {
      title: "专业术语词典与综合排障矩阵",
      sub: "与教程完全分离的权威速查手册：按领域筛选或直接搜索任意 vLLM、vLLM-Omni、GPU 遥测、单算子 ATT 与 AMD ISA 术语",
      searchPh: "实时搜索任意术语、指令或症状（如 TTFT、RTF、Underrun、GTT、Nonhidden、vmcnt、WMMA、VGPR）…",
      dirHigh: "↑ 越高越好",
      dirLow: "↓ 越低越好",
      dirCtx: "视场景",
      categories: [
        { id: "all", label: "全部术语" },
        { id: "llm", label: "vLLM 推理服务" },
        { id: "omni", label: "vLLM-Omni 多模态" },
        { id: "gpu", label: "GPU 遥测 & 统一内存" },
        { id: "att", label: "单算子微架构 & ATT" },
        { id: "isa", label: "AMD RDNA/CDNA ISA 指令" },
        { id: "triage", label: "综合排障决策表" },
      ],
      terms: [
        { cat: "llm", term: "Gen Throughput", cn: "系统总生成吞吐量", unit: "tok/s", dir: "high", formula: "所有并发请求合计每秒生成的 Output Token 总数", desc: "衡量整张 GPU 在当前并发下的总产出能力。单请求时约等于单流解码速度；高并发批处理时远高于单流速度。" },
        { cat: "llm", term: "Decode Speed", cn: "单流解码速度", unit: "tok/s", dir: "high", formula: "1000 / ITL (ms)", desc: "衡量单个用户肉眼看到的打字输出速度。流畅阅读需 15–25 tok/s，实时交互通常希望 ≥ 40 tok/s。" },
        { cat: "llm", term: "TTFT", cn: "首字延迟 (Time To First Token)", unit: "ms", dir: "low", formula: "Queue 排队 + Prefill 首字计算总耗时", desc: "决定用户“觉得响应快不快”的核心指标，受 Prompt 长度、Prefix Cache 命中率与并发排队共同影响。" },
        { cat: "llm", term: "ITL / TPOT", cn: "字间延迟 (Inter-Token Latency)", unit: "ms", dir: "low", formula: "相邻两个输出 Token 的时间间隔，Decode = 1000 / ITL", desc: "Decode 阶段通常是显存带宽受限（Memory-bandwidth bound），每步都需读取全部权重与 KV Cache。" },
        { cat: "llm", term: "KV Cache % & Preemption", cn: "KV 缓存占用率与抢占", unit: "% / 次数", dir: "low", formula: "已分配 KV Blocks / 总 KV Blocks", desc: "达到 ~100% 时调度器被迫踢出运行中请求（KV_PREEMPTION 告警），导致延迟剧烈抖动。" },
        { cat: "llm", term: "Prefix Cache Hit %", cn: "前缀缓存命中率", unit: "%", dir: "high", formula: "命中复用 Token / 查询 Token", desc: "多轮对话与相同 System Prompt 下复用历史 KV，可直接将 TTFT 压缩 50%–90%。" },
        { cat: "llm", term: "GPU Active % & Idle Bubbles", cn: "GPU 有效活跃度与空泡", unit: "% / ms", dir: "high", formula: "GPU Busy 并集时间 / Trace 总跨度", desc: "衡量 GPU 真正干活的时间占比。低于 80% 时重点查 Host Sync 同步阻塞或 Eager CPU 发射碎缝。" },
        { cat: "omni", term: "AUDIO_TTFP", cn: "首音延迟 (Time To First Packet)", unit: "ms", dir: "low", formula: "Stage 0 首块 + Connector 传递 + Code2Wav 首块解码", desc: "语音/TTS 流式交互的“开口速度”指标。核心抓手是开启 async_chunk 并调小 initial_codec_chunk_frames。" },
        { cat: "omni", term: "AUDIO_RTF", cn: "音频实时率 (Real-Time Factor)", unit: "ratio", dir: "low", formula: "生成耗时 / 产出音频时长（必须 < 1.0 才实时）", desc: "RTF = 0.5 代表生成 1 秒音频只需 0.5 秒（2x 实时）；一旦 ≥ 1.0 必然发生播放断音（AUDIO_RTF_HIGH 告警）。" },
        { cat: "omni", term: "Audio Underrun & Continuity OK %", cn: "音频欠载断音与连续率", unit: "ms / %", dir: "low", formula: "后一块音频到达晚于前一块播完的时间缺口", desc: "反映听觉流畅度。Continuity OK 接近 100% 且 Underrun P99 = 0 ms 才不会有卡顿杂音。" },
        { cat: "omni", term: "Stage DAG & Connector", cn: "多阶段拓扑与跨阶段传输", unit: "ms / MB", dir: "low", formula: "TX 发送 + In-Flight 在途 + RX Decode 反序列化", desc: "vLLM-Omni 各 Stage（Thinker/Talker/Code2Wav/DiT/VAE）通过共享内存或 ZMQ 异步接力，Connector 耗时高需查序列化负载或跨卡传输。" },
        { cat: "omni", term: "Denoise Step (Diffusion)", cn: "扩散模型单步去噪耗时", unit: "ms / step", dir: "low", formula: "总 DiT 耗时 / num_inference_steps", desc: "决定图/视频生成总时长的核心循环。可通过 Cache-DiT 跳步缓存、FP8 量化或 USP 序列并行大幅提速。" },
        { cat: "gpu", term: "VRAM + GTT (Unified Memory)", cn: "专用显存与统一共享内存", unit: "GiB", dir: "ctx", formula: "Strix Halo gfx1151 = 4 GiB VRAM + 96 GiB TTM GTT", desc: "APU/统一内存架构下大模型权重和 KV Cache 主要驻留在 GTT；监控时需同时盯住宿主机 MemAvailable。" },
        { cat: "gpu", term: "PPT / edge / SCLK / DPM", cn: "封装功耗 / 核心温度 / 频率 / 功耗档位", unit: "W / °C / MHz", dir: "ctx", formula: "直读 Linux sysfs / hwmon 传感器，零驱动封装误差", desc: "若负载时 SCLK 突然掉频且 edge ≥ 90°C，说明触发热节流；若功耗顶满 PPT 墙说明受功耗预算限制。" },
        { cat: "gpu", term: "Active Memory Pressure (Swap + PSI)", cn: "宿主机活跃内存压力", unit: "GiB / %", dir: "low", formula: "Swap 活跃写出 + MemAvailable < 12% + Linux PSI ≥ 5%", desc: "比单纯看静态 Swap 占用更科学：只有正在发生换出或可用内存告急时才触发 SWAP_PRESSURE 告警。" },
        { cat: "att", term: "ATT / SQTT", cn: "GPU 硬件级线程跟踪", unit: "cycles", dir: "ctx", formula: "rocprofv3 --att → ui_output_agent_*_dispatch_*", desc: "硬件单时钟周期粒度追踪，比 PyTorch Profiler（微秒级）细 1000 倍，直达每条 Wave 的指令发射与停顿。" },
        { cat: "att", term: "Nonhidden Latency", cn: "非隐藏延迟（暴露关键路径）", unit: "cycles", dir: "low", formula: "Total − 被高优忙碌管线掩盖的重叠周期", desc: "按 WMMA > VALU > VMEM/LDS > SALU 优先级剥离已隐藏的停顿。单算子优化永远优先盯 Nonhidden 热点！" },
        { cat: "att", term: "Hidden Latency %", cn: "管线延迟隐藏率", unit: "%", dir: "high", formula: "Hidden Cycles / Total Cycles × 100%", desc: "衡量多 Wave 交替掩盖延迟的效率。Stall 高且 Hidden 低说明并发波太少或全部同时撞墙。" },
        { cat: "att", term: "Wave32 / SE / WGP / CU / SIMD", cn: "GPU 硬件执行层级", unit: "拓扑", dir: "ctx", formula: "gfx1151: 2 SE → 20 WGP → 40 CU → 80 SIMD (≤16 Wave32/SIMD)", desc: "Wave32 等价于 CUDA 32 线程 Warp；每个 WGP 含 2 个 CU 共享 64 KiB LDS。" },
        { cat: "att", term: "VGPR / SGPR / LDS / Scratch", cn: "寄存器 / 共享内存 / 溢出", unit: "regs / B", dir: "ctx", formula: "gfx1151: 1536 VGPR/SIMD (24对齐), 64 KiB LDS/WGP, Scratch 必须=0", desc: "VGPR 过多压低并发波；LDS 过大限制每 WGP 驻留 Workgroup 数；Scratch > 0 表示灾难性寄存器溢出！" },
        { cat: "att", term: "Occupancy Limiter", cn: "理论占用率制约瓶颈", unit: "Waves/SIMD", dir: "high", formula: "min(16, VGPR上限, LDS上限, Workgroup上限)", desc: "精准定位是哪一项硬件资源卡住了同 SIMD 并发 Wave 上限，指导你该缩 Tile 还是压 LDS。" },
        { cat: "att", term: "Tail Effect (Tail %)", cn: "尾波效应 (Wave Quantization)", unit: "%", dir: "low", formula: "半数 CU 完工后的剩余拖尾时长 / 总跨度", desc: "Grid Block 数不能整除 CU 数（如 46 Block 跑 40 CU）导致尾部大批 CU 空转。用 Split-K 或细粒度切分消除。" },
        { cat: "att", term: "PMC & Derived Counters", cn: "硬件计数器与实时派生公式", unit: "counts", dir: "ctx", formula: "rocprofv3 --pmc + 自定义如 VALU_per_wave := SQ_INSTS_VALU / SQ_WAVES", desc: "提供全卡精确指令计数，配合自定义公式实时计算每 Wave 计算密度、LDS/VALU 比等派生指标。" },
        { cat: "isa", term: "v_wmma_* / v_mfma_*", cn: "矩阵乘加指令 (MATRIX · 深绿)", unit: "Matrix Core", dir: "high", formula: "如 v_wmma_f32_16x16x16_bf16（RDNA3/3.5 AI 矩阵引擎）", desc: "GPU 算力屋顶线核心指令，优化 GEMM/Attention 的目标是让 Pipe Utilization 中 MATRIX 轨尽量填满无气泡。" },
        { cat: "isa", term: "v_* (VALU)", cn: "向量算术逻辑指令 (VALU · 亮绿)", unit: "Vector ALU", dir: "ctx", formula: "v_fma_f32 / v_add_f32 / v_mul_f32 / v_rcp_f32", desc: "32 线程锁步向量运算，Norm / Softmax / 激活函数与地址计算主力。" },
        { cat: "isa", term: "buffer_load_* / global_load_*", cn: "全局显存访存 (VMEM · 天蓝)", unit: "Global Mem", dir: "ctx", formula: "buffer_load_b128 = 满宽 128-bit 向量化合并访存", desc: "数百周期高延迟 DRAM/GTT 访问，必须靠向量化 + 双缓冲预取掩盖延迟。" },
        { cat: "isa", term: "ds_load_* / ds_store_*", cn: "片上共享内存指令 (LDS · 橙色)", unit: "LDS SRAM", dir: "ctx", formula: "ds_load_b128 / ds_store_b128 / ds_swizzle_b32", desc: "20–40 周期超高速共享内存操作，但易受 32-Bank Conflict 拖慢，需配合 XOR Swizzle。" },
        { cat: "isa", term: "s_waitcnt vmcnt(N) lgkmcnt(M)", cn: "访存同步等待指令 (WAIT · 重中之重)", unit: "Sync", dir: "low", formula: "vmcnt=全局读 · lgkmcnt=LDS/SMEM · vscnt=全局写", desc: "暂停 Wave 等待在途访存返回；从保守的 vmcnt(0) 改为软件流水预取 vmcnt(1) 是最常见的大幅提速手段。" },
        { cat: "isa", term: "s_load_* / s_barrier / s_cbranch_*", cn: "标量缓存 & 组同步 & 控制流", unit: "Scalar / Ctrl", dir: "ctx", formula: "s_load_b128 (kernarg) · s_barrier (WG同步) · s_cbranch (循环)", desc: "s_barrier 若出现高 Nonhidden 耗时，往往意味着同一 Workgroup 内不同 Wave 负载不均。" },
      ],
      triageCols: ["所属层", "观察到的现象", "根因判断", "优先优化动作"],
      triageRows: [
        ["vLLM 推理", "GPU Active < 80% + 红色空泡正下方有黄色 Host Sync", "同步调用打断流水线", "排查 .item() / .cpu() / 同步 D2H，改 non_blocking=True。"],
        ["vLLM 推理", "CPU 算子轨铺满，GPU 轨碎成细针 + 满地微秒缝", "Eager 模式 CPU 发射受限", "去掉 --enforce-eager 启用 HIP/CUDA Graph，或融合小算子。"],
        ["vLLM 推理", "KV Cache 逼近 100% 且出现 KV_PREEMPTION 告警", "显存并发超载触发驱逐", "调低 max_num_seqs / max_model_len，或开启 FP8 KV Cache。"],
        ["vLLM-Omni", "TTFT 很快，但 AUDIO_TTFP > 800 ms", "未流式切分或首块太大", "开启 async_chunk=true，调小 initial_codec_chunk_frames（如 25）。"],
        ["vLLM-Omni", "AUDIO_RTF ≥ 1.0 或 Audio Underrun 断音", "Talker 或 Code2Wav 生产慢于实时播放", "为瓶颈 Stage 开启 Graph / 增加副本 / 拆分独立 GPU，适度增大稳态 Chunk。"],
        ["单算子 ATT", "s_waitcnt vmcnt(0) 占 Nonhidden > 30% + 高 Stall", "全局显存访存延迟暴露", "提前合并独立加载，增 num_stages 双缓冲，加 alignment 触发 b128。"],
        ["单算子 ATT", "LDS / lgkmcnt 占比高 + MATRIX 轨大片气泡", "LDS 拥堵或 32-Bank 冲突饿死 WMMA", "引入 XOR Swizzle 消除 Bank 冲突，增大 K-tile 算术强度与双缓冲。"],
        ["单算子 ATT", "Occupancy Limiter = VGPR/LDS 且 Hidden % 低", "资源吃满导致并发 Wave 不足", "缩小 Tile / 压低 LDS 中间精度 (BF16) / 调 num_warps 释放更多并发波。"],
        ["单算子 ATT", "Scratch > 0 B", "寄存器溢出到全局显存 (Spill)", "最高优修复：缩小局部累加数组与展开因子直至 Scratch = 0 B。"],
        ["单算子 ATT", "Global View 中 Tail % > 20%", "尾波效应（Block 数未整除 CU 数）", "调小分块增加总 Block 数，或启用 Split-K / Stream-K / Persistent Kernel。"],
      ],
    };
  }

  return {
    title: "Terminology Glossary & Bottleneck Triage Matrix",
    sub: "Dedicated reference separate from tutorials: filter by domain or search any vLLM, vLLM-Omni, GPU, ATT, or AMD ISA term",
    searchPh: "Search any term, ISA op, or symptom (e.g. TTFT, RTF, Underrun, GTT, Nonhidden, vmcnt, WMMA)…",
    dirHigh: "↑ Higher is better",
    dirLow: "↓ Lower is better",
    dirCtx: "Context dependent",
    categories: [
      { id: "all", label: "All Terms" },
      { id: "llm", label: "vLLM Serving" },
      { id: "omni", label: "vLLM-Omni Multimodal" },
      { id: "gpu", label: "GPU Telemetry" },
      { id: "att", label: "Single-Kernel ATT" },
      { id: "isa", label: "AMD RDNA/CDNA ISA" },
      { id: "triage", label: "Triage Matrix" },
    ],
    terms: [
      { cat: "llm", term: "Gen Throughput", cn: "System Output Throughput", unit: "tok/s", dir: "high", formula: "Sum of output tokens/s across all concurrent requests", desc: "Measures aggregate GPU token generation capacity under batching." },
      { cat: "llm", term: "Decode Speed", cn: "Per-Request Decode Rate", unit: "tok/s", dir: "high", formula: "1000 / ITL (ms)", desc: "User-perceived streaming speed per request (>=40 tok/s feels snappy)." },
      { cat: "llm", term: "TTFT", cn: "Time To First Token", unit: "ms", dir: "low", formula: "Queue wait + Prefill forward duration", desc: "Dominated by prompt length, Prefix Cache hits, and scheduler wait." },
      { cat: "llm", term: "KV Cache % & Preemption", cn: "KV Usage & Evictions", unit: "% / count", dir: "low", formula: "Used KV blocks / total KV blocks", desc: "Near 100% triggers KV_PREEMPTION recompute/swap stalls." },
      { cat: "llm", term: "GPU Active % & Idle Bubbles", cn: "Stream Efficiency", unit: "% / ms", dir: "high", formula: "GPU Busy union / total trace span", desc: "Below 80% signals Host Sync stalls or CPU eager dispatch overhead." },
      { cat: "omni", term: "AUDIO_TTFP", cn: "Time To First Audio Packet", unit: "ms", dir: "low", formula: "Stage 0 first chunk + Connector hop + Code2Wav first decode", desc: "Primary responsiveness metric for streaming TTS/Omni speech; optimize with async_chunk and smaller initial chunk." },
      { cat: "omni", term: "AUDIO_RTF", cn: "Real-Time Factor", unit: "ratio", dir: "low", formula: "Generation time / audio duration (must stay < 1.0)", desc: "RTF >= 1.0 means generation is slower than real-time playback, causing stutters." },
      { cat: "omni", term: "Audio Underrun & Continuity OK %", cn: "Playback Buffer Starvation", unit: "ms / %", dir: "low", formula: "Gap when next audio chunk arrives after playback drains", desc: "Target 100% Continuity OK and 0 ms Underrun P99." },
      { cat: "omni", term: "Stage DAG & Connector", cn: "Multi-Stage Handoff", unit: "ms / MB", dir: "low", formula: "TX + In-Flight + RX Decode across stages", desc: "Tracks inter-stage transport between Thinker, Talker, Code2Wav, or DiT/VAE." },
      { cat: "gpu", term: "VRAM + GTT (Unified Memory)", cn: "Dedicated + System-Shared GPU Memory", unit: "GiB", dir: "ctx", formula: "Strix Halo gfx1151 = 4 GiB VRAM + 96 GiB GTT", desc: "Watch GTT alongside host MemAvailable and Linux memory PSI." },
      { cat: "gpu", term: "PPT / edge / SCLK / DPM", cn: "Power / Temp / Clock / Power State", unit: "W / °C / MHz", dir: "ctx", formula: "Direct Linux sysfs / hwmon readings", desc: "Clock drops at edge >= 90°C indicate thermal throttling." },
      { cat: "att", term: "ATT / SQTT", cn: "Hardware Thread Trace", unit: "cycles", dir: "ctx", formula: "rocprofv3 --att -> ui_output_agent_*_dispatch_*", desc: "Cycle-accurate per-wave instruction trace, 1000x finer than PyTorch Profiler." },
      { cat: "att", term: "Nonhidden Latency", cn: "Exposed Critical-Path Cycles", unit: "cycles", dir: "low", formula: "Total - cycles masked by higher-priority busy pipes", desc: "Always optimize Nonhidden hotspots first (priority WMMA > VALU > VMEM/LDS > SALU)." },
      { cat: "att", term: "Hidden Latency %", cn: "Latency Hiding Efficiency", unit: "%", dir: "high", formula: "Hidden / Total * 100%", desc: "Measures how effectively sibling waves cover memory/pipe stalls." },
      { cat: "att", term: "VGPR / SGPR / LDS / Scratch", cn: "Registers, Shared SRAM & Spills", unit: "regs / B", dir: "ctx", formula: "gfx1151: 1536 VGPR/SIMD, 64 KiB LDS/WGP, Scratch must be 0 B", desc: "Scratch > 0 indicates catastrophic register spilling to global memory." },
      { cat: "att", term: "Occupancy Limiter & Tail %", cn: "Active Waves Ceiling & Trailing CUs", unit: "Waves / %", dir: "ctx", formula: "min(16, VGPR cap, LDS cap, WG cap) · Tail < 15%", desc: "Identifies what caps concurrent waves/SIMD and whether trailing CUs waste wall time." },
      { cat: "isa", term: "v_wmma_* / v_mfma_*", cn: "Matrix Pipe Instructions", unit: "Matrix Core", dir: "high", formula: "v_wmma_f32_16x16x16_bf16 on RDNA3/3.5", desc: "Keep the MATRIX lane densely filled in Pipe Utilization." },
      { cat: "isa", term: "buffer_load_* / ds_load_*", cn: "Global VMEM & On-Chip LDS", unit: "Memory", dir: "ctx", formula: "buffer_load_b128 (128-bit) · ds_load_b128 (32-bank SRAM)", desc: "Vectorize global loads and swizzle LDS layouts to prevent bank conflicts." },
      { cat: "isa", term: "s_waitcnt vmcnt(N) lgkmcnt(M)", cn: "Memory Sync Barrier", unit: "Sync", dir: "low", formula: "vmcnt=VMEM · lgkmcnt=LDS/SMEM · vscnt=Stores", desc: "Relax vmcnt(0) to vmcnt(1) via software pipelining to overlap loads with compute." },
    ],
    triageCols: ["Layer", "Observed Symptom", "Root Cause", "First Optimization Lever"],
    triageRows: [
      ["vLLM", "GPU Active < 80% + yellow Host Sync below red bubble", "Blocking host sync drains stream", "Remove .item()/.cpu() or switch transfers to non_blocking=True."],
      ["vLLM", "Solid CPU track + fragmented needle-thin GPU kernels", "Eager Python launch overhead", "Enable HIP/CUDA Graphs or fuse Norm/RoPE/Activation kernels."],
      ["vLLM-Omni", "Fast TTFT but AUDIO_TTFP > 800 ms", "Serial stage execution or large initial chunk", "Enable async_chunk and reduce initial_codec_chunk_frames."],
      ["vLLM-Omni", "AUDIO_RTF >= 1.0 or Underrun stutters", "Talker or Code2Wav slower than real-time", "Enable stage graphs, scale Talker replicas, or tune codec_chunk_frames."],
      ["Kernel ATT", "s_waitcnt vmcnt(0) > 30% Nonhidden + high Stall", "Exposed global DRAM latency", "Hoist loads together, raise num_stages, emit 128-bit buffer_load_b128."],
      ["Kernel ATT", "High LDS share + MATRIX lane bubbles", "LDS bank conflicts starving WMMA", "Apply XOR Swizzle + LDS double buffering + larger K-tile reuse."],
      ["Kernel ATT", "Scratch > 0 B", "VGPR register spill to global memory", "Shrink local accumulator tiles/unrolling until Scratch == 0 B."],
      ["Kernel ATT", "Global View Tail % > 20%", "Wave quantization across CUs", "Use smaller tiles, Split-K / Stream-K, or persistent kernels."],
    ],
  };
}
