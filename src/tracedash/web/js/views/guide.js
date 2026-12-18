import { escapeHtml } from "../charts.js";
import { getLang } from "../i18n.js";

const CONTENT = {
  zh: {
    title: "使用指南与专业术语百科",
    sub: "快速上手 TraceDash 运维监控、站内 Perfetto 级时间轴分析，以及 vLLM 与 GPU 底层性能术语全解",
    search_ph: "实时搜索术语或操作（如 TTFT、Decode、KV Cache、GTT、空泡、Shift）…",
    copy_btn: "复制命令",
    copied_btn: "已复制 ✓",
    dir_high: "↑ 越高越好",
    dir_low: "↓ 越低越好",
    dir_ctx: "视负载而定",

    sec_workflow: "一、快速上手流程（4 步定位推理与算子瓶颈）",
    steps: [
      {
        num: "01",
        title: "启动带 Profiler 的 vLLM 服务（ROCm 推荐用 tracedash launch）",
        desc: "启动 vLLM 时开启 --profiler-config 指定可写目录即可抓取时间轴。在 AMD ROCm 10+ 环境下，推荐使用 tracedash launch -- 启动，可自动修复多进程 spawn 继承 ROCPROFILER_REGISTER_LIBRARY 导致丢失 GPU Kernel 的问题。",
        code: `tracedash launch -- vllm serve /path/to/model --port 8000 \\
  --profiler-config '{"profiler":"torch","torch_profiler_dir":"/tmp/tracedash_traces","torch_profiler_record_shapes":true,"torch_profiler_with_stack":false,"ignore_frontend":true}'`,
      },
      {
        num: "02",
        title: "接入 vLLM 或 vLLM-Omni 实例并观察总览",
        desc: "在顶栏实例选择器旁的「+」添加服务（支持同时挂载多个纯 vLLM 与 vLLM-Omni 实例并自动识别），也可通过 --vllm 与 --vllm-omni 启动参数预接入。纯 vLLM 展示吞吐/TTFT/Decode；vLLM-Omni 自动切换至多阶段 DAG、Connector 传输与 Audio/Diffusion/Duplex 面板。",
        code: `tracedash serve --host 0.0.0.0 --port 9000 \\
  --vllm http://127.0.0.1:8000 \\
  --vllm-omni http://127.0.0.1:8091 --profiler-dir /tmp/tracedash_traces`,
      },
      {
        num: "03",
        title: "在「时间轴分析」在线采样并缩放排障",
        desc: "进入「时间轴分析」，可点「流式测速」先看逐 Token 解码速度 (tok/s)，或点「采样并分析」抓取一次完整请求，在站内原生 Canvas 时间轴中滚轮缩放 GPU Stream、PyTorch 算子调用栈与空泡。",
        code: null,
      },
      {
        num: "04",
        title: "用「Trace 对比」导入离线文件做 A/B Diff",
        desc: "有任何本机 PyTorch .trace.json / .trace.json.gz 文件都可直接拖拽上传到「Trace 对比」，对比优化前（Baseline A）与优化后（Candidate B）的加速比与 Kernel 差值，一键复制 PR Markdown 表格。",
        code: null,
      },
    ],

    sec_shortcuts: "二、站内时间轴交互快捷键（Perfetto 同款手感）",
    shortcuts: [
      { keys: ["滚轮"], desc: "以鼠标指针为中心无级缩放时间轴（可放大至微秒级单个 Kernel）" },
      { keys: ["W", "S"], desc: "键盘快速放大 / 缩小当前时间视口" },
      { keys: ["左键拖拽"], desc: "左右平移时间轴；也可拖动顶部 Minimap 蓝框快速定位全局" },
      { keys: ["A", "D"], desc: "键盘向左 / 向右平移当前视口" },
      { keys: ["Shift", "拖拽"], desc: "框选任意时间区间，底部自动计算精确耗时 Δt 与覆盖切片数" },
      { keys: ["F"], desc: "一键复位（Fit），重新适配整段 Trace 全宽" },
      { keys: ["单击切片"], desc: "底部 Inspector 展示精确起止时间、Tensor Input Shapes 与全局累计占比" },
      { keys: ["单击热点表行"], desc: "自动跳转并聚焦放大到时间轴上该算子/空泡最耗时的一次实例" },
      { keys: ["点击轨道标题"], desc: "折叠 / 展开该泳道（如折叠 5 层 PyTorch 算子栈聚焦 GPU Stream）" },
      { keys: ["Esc"], desc: "取消当前切片选中与区间测量高亮" },
    ],

    sec_timeline: "三、如何读懂「时间轴分析」（泳道结构与 4 步实战排查）",
    tl_intro: "时间轴（Timeline）按「宏观阶段 → GPU 硬件真实执行 → 同步阻塞 → 上层 CPU 算子发射 → 硬件波形」自上而下严格对齐同一横轴时间（单位 ms / us），这与 Google Perfetto 的工业标准一致：",
    tl_lanes: [
      {
        order: "Track 1",
        name: "Step Annotations（推理步进标尺）",
        role: "宏观定位",
        desc: "标出 vLLM 每一次前向步进（如 execute_context_1 为 Prefill，execute_context_0_generation_1 为连续 Decode Step）。先看这一行就能瞬间区分哪一段是首字 Prefill、哪一段是逐 Token 解码。",
      },
      {
        order: "Track 2",
        name: "GPU Stream Main（主计算流，如 GPU Stream 1）",
        role: "核心算力轨",
        desc: "模型 99% 的真实计算 Kernel（GEMM 矩阵乘、PagedAttention、Gated DeltaNet、RMSNorm、Triton 融合算子）都在这条主泳道按时间顺序紧凑执行。切片之间的红色高亮区就是 GPU 空泡（Idle Bubbles）。",
      },
      {
        order: "Track 3",
        name: "GPU Stream Aux（辅助异步流，如 GPU Stream 3）",
        role: "异步拷贝/通信轨",
        desc: "vLLM 为了不阻塞主计算，会另开辅助流做异步小数据拷贝（如每步取回 4 字节 sampled_token_id）。注意：在 ROCm 上辅助流的 __amd_rocclr_copyBuffer.kd 常把「等待主计算流完成事件」的时间算进切片长度，看到它与主计算流平行重叠是正常现象，重点仍是看主计算流有没有空泡。",
      },
      {
        order: "Track 4",
        name: "Host Sync Calls（主机同步阻塞点）",
        role: "空泡元凶定位",
        desc: "专门提取出 hipStreamSynchronize / cudaDeviceSynchronize 等强制 CPU 死等 GPU 的调用，紧贴 GPU 泳道下方。如果 GPU 出现红色空泡且正下方正好有一个黄色 Host Sync 切片，就说明是同步调用打断了流水线。",
      },
      {
        order: "Track 5",
        name: "PyTorch Operators（CPU 算子火焰栈）",
        role: "代码归因层",
        desc: "按调用嵌套深度叠放的 aten:: / vllm:: / _rocm_C:: 算子栈。GPU 干的每一块活都是由这里的 CPU 算子下发的；点击切片可查看精确输入张量 Input Shapes，帮你定位到具体网络层和矩阵维度。",
      },
      {
        order: "Track 6",
        name: "GPU Util / Power（硬件实时波形）",
        role: "宏观印证",
        desc: "在采样窗口内以高频采集的 GPU 利用率曲线，用于与上方微秒级 Kernel 密度相互印证。",
      },
    ],
    tl_playbook_title: "实战 4 步读图法：",
    tl_playbook: [
      "① 框选一步测速：放大到连续 Decode 区域，按住 Shift 拖拽框选相邻两个 Step 之间的区间 Δt，1000 / Δt(ms) 就是当前真实的单流 Decode 速度（tok/s），可与「推理总览」直接对照。",
      "② 垂直对齐抓空泡：如果 GPU Active % 偏低（< 80%），放大红色空泡区（或直接点下方「GPU 空泡区间」表格任意行），垂直向下看 Host Sync Calls 和 PyTorch Operators，立刻锁定是 .item() 同步、Python 调度还是小算子发射开销。",
      "③ 分类过滤找大头：点击时间轴上方的算子分类色块（GEMM / Attention / Triton Custom / Norm / Memory Copy）可单独开关高亮，配合下方「热点 GPU Kernels」表，点击任意一行自动缩放定位到该算子最耗时的一次调用。",
      "④ 区分历史胶囊来源：右上角「历史 Trace」栏中，绿色「在线」是当前页面点击「采样并分析」抓取的实时请求，紫色「导入」是在「Trace 对比」上传的离线文件，鼠标悬停可看完整 Prompt 与 Profile ID。",
    ],

    sec_serving: "四、大模型推理服务指标术语（vLLM / Serving）",
    serving_terms: [
      {
        term: "Gen Throughput",
        cn: "系统总生成吞吐量",
        unit: "tok/s",
        dir: "high",
        formula: "所有并发请求合计每秒生成的 Output Token 总数",
        desc: "衡量整张 GPU / 整台服务在当前并发下的总产出能力。单请求时约等于单流解码速度；高并发批处理（Continuous Batching）时会远高于单流速度。",
      },
      {
        term: "Decode Speed",
        cn: "单流解码速度",
        unit: "tok/s",
        dir: "high",
        formula: "1000 / ITL (ms)",
        desc: "衡量单个用户肉眼看到的打字输出速度（每秒吐出多少 Token）。人类顺畅阅读约需 15–25 tok/s，实时交互通常希望 ≥ 40 tok/s。P99 下限代表最卡顿那 1% 步骤时的速度。",
      },
      {
        term: "Prompt Throughput",
        cn: "提示词处理吞吐量 (Prefill 速度)",
        unit: "tok/s",
        dir: "high",
        formula: "每秒完成预填充的输入 Prompt Token 数",
        desc: "反映长上下文输入处理（Prefill 阶段）的算力效率。该阶段通常是计算密集型（Compute-bound），受 GEMM 与 FlashAttention 效率主导。",
      },
      {
        term: "TTFT",
        cn: "首字延迟 (Time To First Token)",
        unit: "ms",
        dir: "low",
        formula: "从发出请求到收到第 1 个 Token 的总耗时（Queue + Prefill）",
        desc: "决定用户感觉“响应快不快”的核心指标。受排队等待时间、输入 Prompt 长度、Prefix Cache 命中率及 Prefill 计算速度共同影响。",
      },
      {
        term: "ITL / TPOT",
        cn: "字间延迟 (Inter-Token Latency)",
        unit: "ms",
        dir: "low",
        formula: "相邻两个输出 Token 之间的时间间隔，Decode Speed = 1000 / ITL",
        desc: "Decode Speed (tok/s) 的倒数表达。Decode 阶段通常是显存带宽密集型（Memory-bandwidth bound），每步都要把全部模型权重和 KV Cache 从显存读入计算单元。",
      },
      {
        term: "Queue / Prefill / Decode",
        cn: "单请求三阶段耗时拆分",
        unit: "ms",
        dir: "low",
        formula: "E2E ≈ Queue + Prefill + Decode（整条请求总耗时）",
        desc: "Queue 是因显存/并发满载在调度器里排队的时间；Prefill 是吞掉全部输入 Prompt 的时间；Decode 是生成整段回答累计花掉的总时长（区别于单步 tok/s 速率）。",
      },
      {
        term: "Running / Waiting",
        cn: "调度器运行中 / 排队中请求数",
        unit: "reqs",
        dir: "ctx",
        formula: "vLLM Continuous Batching 实时队列长度",
        desc: "Running 是当前批次内正在并行推理的请求数；Waiting > 0 说明 GPU 显存（KV Cache）或 max_num_seqs 已打满，新请求被迫排队，TTFT 将随之攀升。",
      },
      {
        term: "KV Cache Usage",
        cn: "KV 缓存显存占用率",
        unit: "%",
        dir: "low",
        formula: "已分配 PagedAttention Block / 总 Block 数 × 100%",
        desc: "存储历史上下文 Key/Value 向量的显存池占用率。持续 > 85% 时极易触发 Preemption（抢占换出/重算），导致尾延迟 P99 剧烈抖动。",
      },
      {
        term: "Prefix Cache Hit",
        cn: "前缀缓存命中率 (APC)",
        unit: "%",
        dir: "high",
        formula: "命中复用 KV Block 数 / 总查询 Block 数 × 100%",
        desc: "多轮对话、System Prompt 共享或 RAG 公共文档场景下，直接复用已计算好的 KV Cache，可大幅压低 TTFT 并节省 Prefill 算力。",
      },
      {
        term: "P50 / Mean / P99",
        cn: "分位数统计（中位数 / 均值 / 长尾）",
        unit: "统计",
        dir: "ctx",
        formula: "P50 = 50% 请求优于此值；P99 = 99% 请求优于此值",
        desc: "只看平均值会掩盖毛刺。P50 代表典型用户体验；P99 暴露 GC、显存换出、Host Sync 或长 Prompt 抢占造成的极端卡顿。",
      },
      {
        term: "Stage Pipeline & Connector",
        cn: "vLLM-Omni 多阶段流水线与跨阶段传输",
        unit: "ms / KB",
        dir: "low",
        formula: "E2E = Stage 0(Thinker) → Edge(TX+Flight+RX) → Stage 1(Talker) → Stage 2(Code2Wav/DiT)",
        desc: "vLLM-Omni 将多模态大模型拆分为独立 Stage 进程（如 Thinker / Talker / Code2Wav 或 AR + DiT），各阶段通过 SHM / Mooncake / NIXL Connector 传递隐藏态或语音 Codec。若某条边 TX/RX 过高，说明序列化或载荷过大。",
      },
      {
        term: "Audio TTFP",
        cn: "语音首包延迟 (Time To First Audio Packet)",
        unit: "ms",
        dir: "low",
        formula: "从请求到达至收到第 1 帧可播放音频的时间",
        desc: "语音对话与实时 TTS 的首要响应指标，受 Thinker 首段文本生成、Talker 首个 Codec Chunk 长度与 Code2Wav 首次声码器解码共同决定。",
      },
      {
        term: "Audio RTF",
        cn: "语音实时率 (Real-Time Factor)",
        unit: "ratio",
        dir: "low",
        formula: "生成耗时 / 音频播放时长（流式播音红线 < 1.0）",
        desc: "衡量语音合成是否跟得上播放速度。RTF = 0.5 表示 1 秒能合成 2 秒语音（流畅无压力）；一旦 RTF ≥ 1.0，合成速度慢于播放，听众必然听到断音卡顿，TraceDash 会自动发出 AUDIO_RTF_HIGH 告警。",
      },
      {
        term: "Audio Underrun & Continuity OK",
        cn: "音频欠载断流与连续播放达标率",
        unit: "ms / %",
        dir: "high",
        formula: "Underrun = 播放器缓冲区耗尽的静音缺口；Continuity OK = 缺口低于阈值的请求占比",
        desc: "即使平均 RTF < 1.0，若音频 Chunk 交付忽快忽慢（Bursty），仍会出现明显卡顿。Continuity OK % 越高代表流式语音越丝滑连续。",
      },
      {
        term: "Denoise Step & VAE Decode",
        cn: "Diffusion 单步去噪与 VAE 解码耗时",
        unit: "ms",
        dir: "low",
        formula: "Image/Video E2E ≈ Preprocess + (Steps × Denoise Step) + VAE Decode",
        desc: "图像与视频 Diffusion 模型的核心性能拆解：DiT 主干步进耗时受去噪步数、USP/CFG 并行与 Cache-DiT 影响；高分辨率下 VAE Decode 往往成为尾段瓶颈。",
      },
      {
        term: "Duplex / VAD / Live Sessions",
        cn: "全双工实时语音与 VAD 会话",
        unit: "sessions",
        dir: "ctx",
        formula: "vLLM-Omni /v1/realtime · /v1/live/sessions · /v1/duplex",
        desc: "监控边听边说全双工模型的并发占位（Duplex Reserved）、服务端语音活动检测延迟（VAD Inference / Endpoint Delay）与拒绝计数，定位实时对话容量上限。",
      },
    ],

    sec_gpu: "五、底层 GPU 遥测与算子时间轴术语（GPU & Profiler）",
    gpu_terms: [
      {
        term: "GPU Active % / Busy Union",
        cn: "GPU 真实活跃占比与并集忙时",
        unit: "% / ms",
        dir: "high",
        formula: "GPU Busy Union = 所有 GPU Kernel 时间区间的去重并集总时长",
        desc: "即使多条 Stream 重叠并发也不会重复累加。GPU Active % = Busy Union / Trace 总跨度；若远低于 80%，说明 GPU 大量时间在干等 CPU 下发任务。",
      },
      {
        term: "Idle Bubbles",
        cn: "GPU 空泡区间（算力空转）",
        unit: "ms",
        dir: "low",
        formula: "时间轴上前后两个 GPU Kernel 之间的连续空隙（标红高亮）",
        desc: "性能优化的头号金矿！常见元凶：Python 循环开销、未开启 CUDA/HIP Graph、张量 .item()/.cpu() 强制同步、或小算子 Launch Overhead 大于执行本身。",
      },
      {
        term: "Host Sync",
        cn: "主机-设备阻塞同步",
        unit: "calls",
        dir: "low",
        formula: "cudaDeviceSynchronize / hipStreamSynchronize / D2H 同步拷贝",
        desc: "强制 CPU 死等 GPU 把队列跑空后才能下发下一步，直接打破异步流水线并砸出巨大空泡。优化推理时应尽量消除推理热路径上的同步调用。",
      },
      {
        term: "GPU Stream",
        cn: "GPU 执行流泳道",
        unit: "Track",
        dir: "ctx",
        formula: "同一 Stream 内 Kernel 顺序执行，不同 Stream 可并行重叠",
        desc: "时间轴最上方的彩色切片轨道，每一块就是一个真实跑在 GPU 计算单元（CU / SM）上的 CUDA / ROCm Kernel。",
      },
      {
        term: "PyTorch Op Flame Stack",
        cn: "PyTorch 算子调用火焰栈",
        unit: "Track",
        dir: "ctx",
        formula: "按嵌套深度自动排布的 aten:: / vllm:: / _rocm_C:: 算子层",
        desc: "展示上层 Python/C++ 模型代码是如何层层调用到底层算子的。点击切片可查看精确输入张量 Input Shapes（如 [32, 64, 401]），帮你锁定大矩阵或非对齐 Shape。",
      },
      {
        term: "GEMM / Attention / Norm / Comm",
        cn: "算子分类色系",
        unit: "类别",
        dir: "ctx",
        formula: "GEMM(蓝) · Attention(紫) · Norm/逐元素(绿) · Conv(橙) · Comm(红)",
        desc: "GEMM 为线性层矩阵乘（rocBLAS/hipBLASLt/cuBLAS）；Attention 为注意力计算；Norm/Elementwise 为 RMSNorm/RoPE/激活函数（常可通过 Triton 融合）；Comm 为多卡 AllReduce。",
      },
      {
        term: "VRAM + GTT Unified Memory",
        cn: "专用显存 + 统一共享显存 (APU / Strix Halo)",
        unit: "GiB",
        dir: "ctx",
        formula: "GPU 总可用显存 = 固定 VRAM + 动态 TTM GTT 池",
        desc: "在 AMD Ryzen AI Max+ (Strix Halo / gfx1151) 等统一内存架构上，模型权重和 KV Cache 主要驻留在 GTT 池（如 96 GiB GTT + 4 GiB VRAM），因此 TraceDash 统一合并展示 VRAM + GTT 总占用。",
      },
      {
        term: "SCLK / MCLK / FCLK",
        cn: "GPU 核心 / 显存 / 互连总线频率",
        unit: "MHz",
        dir: "high",
        formula: "SCLK = Shader 核心频率 · MCLK = 内存频率 · FCLK = Infinity Fabric 频率",
        desc: "判断 GPU 是否满血跑频或因温度/功耗墙降频。Decode 速度高度依赖 MCLK 与内存带宽；Prefill 高度依赖 SCLK 算力频率。",
      },
      {
        term: "SWAP_PRESSURE",
        cn: "宿主机 Swap 压力告警",
        unit: "GiB",
        dir: "low",
        formula: "宿主机 Swap 占用超过 256 MiB 时触发",
        desc: "在统一内存机器上，一旦 GPU 分配的 GTT 与系统内存之和逼近物理内存上限，Linux 会把内存页换出到磁盘 Swap，引发严重延迟毛刺甚至 OOM，应调低 gpu_memory_utilization。",
      },
    ],

    sec_triage: "六、典型性能问题速查决策表",
    triage_cols: ["现象 / 症状", "先去哪里看", "常见根因", "建议排查动作"],
    triage_rows: [
      [
        "TTFT 突然变高，但单流 Decode 速度正常",
        "推理总览 → 阶段拆分 & 调度队列",
        "Waiting 队列积压，或输入 Prompt 极长且 Prefix Cache 未命中",
        "开启 Prefix Caching、适当增大 max_num_batched_tokens 或控制并发入队速率",
      ],
      [
        "单流 Decode (tok/s) 偏低且 GPU 利用率不高",
        "时间轴分析 → GPU Stream 空泡 & Host Sync",
        "小算子发射开销过大、未启用 CUDA/HIP Graph 或热路径存在 .item() 同步",
        "放大时间轴检查红色 Idle Bubbles 与上方 CPU 算子上下文，消除同步并开启图捕获",
      ],
      [
        "GPU 利用率接近 100%，但 Decode 速度仍不理想",
        "时间轴分析 → Execution Breakdown & 热点表",
        "带宽受限（Memory-bound）或某类未融合的 Elementwise / Attention Kernel 占大头",
        "优先考虑 FP8/MXFP4 量化降低权重读取带宽，或针对 Top 1 热点算子做 Triton 融合",
      ],
      [
        "高并发下 P99 剧烈抖动，伴随 KV_PREEMPTION",
        "推理总览 → KV Cache 占用率 & GPU 遥测",
        "KV Cache 打满触发请求抢占重算（Recompute），或统一内存触发 Swap",
        "降低 max_num_seqs / max_model_len，或调优 gpu_memory_utilization 与 KV 量化",
      ],
    ],
  },

  en: {
    title: "User Guide & Performance Glossary",
    sub: "How to operate TraceDash, navigate the built-in Perfetto-style timeline, and interpret vLLM + GPU kernel metrics",
    search_ph: "Filter terms or shortcuts (e.g. TTFT, Decode, KV Cache, GTT, Idle Bubble, Shift)…",
    copy_btn: "Copy",
    copied_btn: "Copied ✓",
    dir_high: "↑ Higher is better",
    dir_low: "↓ Lower is better",
    dir_ctx: "Workload dependent",

    sec_workflow: "1. Quickstart Workflow (4 Steps from Ops to Kernel Bottleneck)",
    steps: [
      {
        num: "01",
        title: "Start vLLM with Profiler (use tracedash launch on ROCm)",
        desc: "Pass --profiler-config pointing to a writable directory. On AMD ROCm 10+, wrapping with 'tracedash launch --' automatically clears parent-injected ROCPROFILER_REGISTER_LIBRARY before mp.spawn so EngineCore captures full GPU kernels.",
        code: `tracedash launch -- vllm serve /path/to/model --port 8000 \\
  --profiler-config '{"profiler":"torch","torch_profiler_dir":"/tmp/tracedash_traces","torch_profiler_record_shapes":true,"torch_profiler_with_stack":false,"ignore_frontend":true}'`,
      },
      {
        num: "02",
        title: "Connect vLLM or vLLM-Omni Servers",
        desc: "Click '+' in the top bar (or pass --vllm and --vllm-omni flags) to monitor multiple engines side by side. TraceDash auto-detects vLLM vs vLLM-Omni and loads the stage DAG + Audio/Diffusion/Duplex panels automatically.",
        code: `tracedash serve --host 0.0.0.0 --port 9000 \\
  --vllm http://127.0.0.1:8000 \\
  --vllm-omni http://127.0.0.1:8091 --profiler-dir /tmp/tracedash_traces`,
      },
      {
        num: "03",
        title: "Profile Live Requests in the Native Timeline",
        desc: "Open Timeline, click 'Stream' to inspect per-token decode speed (tok/s), or 'Profile Request' to capture a full trace and zoom directly into GPU streams, PyTorch flame stacks, and red idle bubbles.",
        code: null,
      },
      {
        num: "04",
        title: "Run A/B Kernel Diffs in Trace Lab",
        desc: "Import any offline .trace.json / .trace.json.gz file into Trace Lab to inspect its interactive timeline, diff Baseline (A) vs Candidate (B), and copy a ready-to-paste PR Markdown summary.",
        code: null,
      },
    ],

    sec_shortcuts: "2. Built-in Timeline Controls (Perfetto-Style Navigation)",
    shortcuts: [
      { keys: ["Wheel"], desc: "Zoom in/out anchored at the mouse cursor (down to microsecond kernels)" },
      { keys: ["W", "S"], desc: "Keyboard zoom in / zoom out" },
      { keys: ["Drag"], desc: "Pan left/right across the timeline, or scrub the top minimap viewport" },
      { keys: ["A", "D"], desc: "Keyboard pan left / right" },
      { keys: ["Shift", "Drag"], desc: "Measure an arbitrary interval Δt and count overlapping slices" },
      { keys: ["F"], desc: "Reset viewport to fit the entire trace duration" },
      { keys: ["Click Slice"], desc: "Inspect exact timing, tensor input shapes, and trace-wide aggregate calls" },
      { keys: ["Click Table Row"], desc: "Jump & zoom directly to the slowest instance of that operator or idle gap" },
      { keys: ["Click Track Name"], desc: "Collapse / expand multi-row tracks (e.g. PyTorch flame stack)" },
      { keys: ["Esc"], desc: "Clear selected slice and measurement overlay" },
    ],

    sec_timeline: "3. How to Read the Timeline Profiler (Tracks & 4-Step Playbook)",
    tl_intro: "All tracks share a single synchronized microsecond/millisecond time axis ordered from macro inference steps down to GPU execution, sync stalls, CPU operator launches, and hardware telemetry—matching Google Perfetto conventions:",
    tl_lanes: [
      {
        order: "Track 1",
        name: "Step Annotations (Inference Step Ruler)",
        role: "Macro phases",
        desc: "Marks each vLLM forward step (Prefill vs Decode steps). Scan this top track first to separate the initial prompt prefill from steady-state token decoding.",
      },
      {
        order: "Track 2",
        name: "GPU Stream (Main, e.g. GPU Stream 1)",
        role: "Primary compute",
        desc: "Executes 99% of model math kernels (GEMM, PagedAttention, Gated DeltaNet, RMSNorm, Triton ops). Red shaded overlays highlight GPU Idle Bubbles where compute units sat waiting.",
      },
      {
        order: "Track 3",
        name: "GPU Stream (Aux, e.g. GPU Stream 3)",
        role: "Async copy / comm",
        desc: "Auxiliary streams handle non-blocking work such as vLLM async D2H token-ID copies (4 bytes/step). On ROCm, __amd_rocclr_copyBuffer.kd durations on Aux streams often include event-wait time while overlapping with the Main stream—focus primarily on Main stream continuity.",
      },
      {
        order: "Track 4",
        name: "Host Sync Calls",
        role: "Stall attribution",
        desc: "Highlights blocking hip/cudaStreamSynchronize calls right below the GPU streams. A yellow Host Sync slice directly beneath a red GPU gap pinpoints a CPU-GPU pipeline stall.",
      },
      {
        order: "Track 5",
        name: "PyTorch Operators (CPU Flame Stack)",
        role: "Code attribution",
        desc: "Depth-stacked aten:: / vllm:: / _rocm_C:: operators that launched the GPU kernels above. Click any slice to inspect exact tensor Input Shapes and trace-wide call counts.",
      },
      {
        order: "Track 6",
        name: "GPU Util / Power",
        role: "Hardware strip",
        desc: "High-frequency GPU compute utilization waveform captured during the profiling window to cross-check macro saturation.",
      },
    ],
    tl_playbook_title: "4-Step Timeline Analysis Playbook:",
    tl_playbook: [
      "1. Measure one decode step: zoom into consecutive Decode steps and Shift+drag across one step (Δt). 1000 / Δt(ms) equals your real per-request decode speed in tok/s.",
      "2. Align red idle bubbles vertically: if GPU Active % is low (< 80%), click any row in the GPU Idle Bubbles tab to zoom in, then look straight down at Host Sync Calls and PyTorch Operators to find .item() syncs or Python dispatch overhead.",
      "3. Filter by category & jump from hotspots: toggle category chips above the minimap (GEMM / Attention / Triton / Norm / Memory Copy) or click any row in Top GPU Kernels to jump directly to its slowest execution.",
      "4. Switch history traces: in the top-right Recent Traces pills, green 'Live' badges are real-time captures from this server while purple 'Import' badges are offline files uploaded in Trace Lab.",
    ],

    sec_serving: "4. LLM Serving & vLLM Metrics Glossary",
    serving_terms: [
      {
        term: "Gen Throughput",
        cn: "Aggregate Output Throughput",
        unit: "tok/s",
        dir: "high",
        formula: "Sum of output tokens generated per second across all concurrent requests",
        desc: "Measures total server capacity under continuous batching. Equals per-request decode speed at concurrency 1, and scales up with larger batches.",
      },
      {
        term: "Decode Speed",
        cn: "Per-Request Decode Rate",
        unit: "tok/s",
        dir: "high",
        formula: "1000 / ITL (ms)",
        desc: "The streaming token rate perceived by a single user. Comfortable reading speed is ~15–25 tok/s; snappy interactive UX usually targets ≥ 40 tok/s. P99 floor shows the slowest 1% decode steps.",
      },
      {
        term: "Prompt Throughput",
        cn: "Prefill Processing Rate",
        unit: "tok/s",
        dir: "high",
        formula: "Input prompt tokens prefilled per second",
        desc: "Reflects compute efficiency during the prefill phase, which is typically compute-bound and dominated by GEMM and FlashAttention kernels.",
      },
      {
        term: "TTFT",
        cn: "Time To First Token",
        unit: "ms",
        dir: "low",
        formula: "Queue wait + Prefill duration before token #1 arrives",
        desc: "Primary responsiveness metric. Driven by scheduler queue length, prompt length, Prefix Cache hit rate, and prefill compute throughput.",
      },
      {
        term: "ITL / TPOT",
        cn: "Inter-Token Latency",
        unit: "ms",
        dir: "low",
        formula: "Delay between consecutive output tokens; Decode Speed = 1000 / ITL",
        desc: "Inverse of Decode Speed. Decoding is usually memory-bandwidth bound since every step streams model weights and KV cache from GPU memory.",
      },
      {
        term: "Queue / Prefill / Decode",
        cn: "Per-Request Phase Split",
        unit: "ms",
        dir: "low",
        formula: "E2E ≈ Queue + Prefill + total Decode duration",
        desc: "Breaks down where each request spends its total wall-clock time: waiting in scheduler queue, prefilling the prompt, or accumulating all decode steps.",
      },
      {
        term: "Running / Waiting",
        cn: "Active & Queued Requests",
        unit: "reqs",
        dir: "ctx",
        formula: "Live vLLM continuous-batching scheduler counts",
        desc: "Running requests execute in the active batch; Waiting > 0 means KV Cache or max_num_seqs is saturated and incoming requests are queueing.",
      },
      {
        term: "KV Cache Usage",
        cn: "KV Cache Pool Utilization",
        unit: "%",
        dir: "low",
        formula: "Allocated PagedAttention blocks / total blocks × 100%",
        desc: "Sustained usage above 85% risks KV cache preemptions (swap/recompute), causing sharp P99 latency spikes.",
      },
      {
        term: "Prefix Cache Hit",
        cn: "Automatic Prefix Caching (APC)",
        unit: "%",
        dir: "high",
        formula: "Reused KV blocks / total queried blocks × 100%",
        desc: "Reuses already-computed KV blocks across shared system prompts, multi-turn chats, or RAG prefixes to slash TTFT.",
      },
      {
        term: "P50 / Mean / P99",
        cn: "Latency & Speed Percentiles",
        unit: "stats",
        dir: "ctx",
        formula: "P50 = median · P99 = 99th-percentile tail",
        desc: "Averages hide jitter. P50 captures typical UX while P99 reveals tail stalls from preemptions, host syncs, or long prefill bursts.",
      },
      {
        term: "Stage Pipeline & Connector",
        cn: "vLLM-Omni Multi-Stage DAG & Transfers",
        unit: "ms / KB",
        dir: "low",
        formula: "E2E = Stage 0(Thinker) → Edge(TX+Flight+RX) → Stage 1(Talker) → Stage 2(Code2Wav/DiT)",
        desc: "vLLM-Omni splits multimodal models into independent stage workers connected via SHM / Mooncake / NIXL connectors. High edge TX/RX points to serialization or oversized intermediate payloads.",
      },
      {
        term: "Audio TTFP",
        cn: "Time To First Audio Packet",
        unit: "ms",
        dir: "low",
        formula: "Arrival to first playable audio chunk",
        desc: "Primary responsiveness metric for streaming TTS and omni speech models, governed by first text chunk, initial codec chunk size, and first vocoder decode.",
      },
      {
        term: "Audio RTF",
        cn: "Audio Real-Time Factor",
        unit: "ratio",
        dir: "low",
        formula: "Generation time / generated audio duration (SLO < 1.0)",
        desc: "Values below 1.0 mean synthesis outpaces playback. RTF >= 1.0 causes audible stalls and triggers the AUDIO_RTF_HIGH alert.",
      },
      {
        term: "Audio Underrun & Continuity OK",
        cn: "Streaming Playback Continuity",
        unit: "ms / %",
        dir: "high",
        formula: "Underrun = worst silent buffer gap; Continuity OK = % of streams below gap threshold",
        desc: "Captures bursty chunk delivery even when mean RTF looks healthy. Higher Continuity OK % means glitch-free streaming audio.",
      },
      {
        term: "Denoise Step & VAE Decode",
        cn: "Diffusion Latency Breakdown",
        unit: "ms",
        dir: "low",
        formula: "E2E ≈ Preprocess + (Steps × Denoise Step) + VAE Decode",
        desc: "Separates per-step DiT transformer compute from final latent-to-pixel VAE decoding to guide Cache-DiT, USP/CFG, or VAE optimization.",
      },
      {
        term: "Duplex / VAD / Live Sessions",
        cn: "Full-Duplex & Realtime Voice",
        unit: "sessions",
        dir: "ctx",
        formula: "/v1/realtime · /v1/live/sessions · /v1/duplex",
        desc: "Tracks active full-duplex reservations, server-side VAD inference/endpoint delay, and capacity rejections.",
      },
    ],

    sec_gpu: "5. GPU Telemetry & Kernel Timeline Glossary",
    gpu_terms: [
      {
        term: "GPU Active % / Busy Union",
        cn: "True Non-Overlapping GPU Busy Time",
        unit: "% / ms",
        dir: "high",
        formula: "Union of all GPU kernel intervals divided by total trace span",
        desc: "Avoids double-counting concurrent streams. Low GPU Active % means the GPU is starved waiting on CPU launch overhead or sync stalls.",
      },
      {
        term: "Idle Bubbles",
        cn: "GPU Starvation Gaps",
        unit: "ms",
        dir: "low",
        formula: "Continuous gaps between GPU kernels (highlighted red on GPU tracks)",
        desc: "Top optimization target. Usually caused by eager Python overhead, missing CUDA/HIP Graphs, .item() host syncs, or tiny un-fused kernels.",
      },
      {
        term: "Host Sync",
        cn: "Blocking CPU↔GPU Synchronization",
        unit: "calls",
        dir: "low",
        formula: "cuda/hipDeviceSynchronize, StreamSynchronize, blocking D2H copies",
        desc: "Forces the host CPU to drain the GPU command queue before queuing new work, breaking async pipelining and creating wide idle bubbles.",
      },
      {
        term: "GPU Stream",
        cn: "Hardware Execution Stream Track",
        unit: "Track",
        dir: "ctx",
        formula: "Ordered kernel queue per stream; multiple streams may overlap",
        desc: "Each colored slice represents a CUDA / ROCm kernel running on GPU compute units.",
      },
      {
        term: "PyTorch Op Flame Stack",
        cn: "Nested Operator Call Hierarchy",
        unit: "Track",
        dir: "ctx",
        formula: "Depth-packed aten:: / vllm:: / _rocm_C:: CPU operator intervals",
        desc: "Shows which PyTorch ops launched the underlying kernels along with tensor Input Shapes (e.g. [32, 64, 401]).",
      },
      {
        term: "GEMM / Attention / Norm / Comm",
        cn: "Kernel Classification Palette",
        unit: "Category",
        dir: "ctx",
        formula: "GEMM (Blue) · Attention (Purple) · Norm/Elem (Green) · Conv (Orange) · Comm (Red)",
        desc: "Groups thousands of mangled kernel names into actionable compute categories so you immediately know whether matmul, attention, fusion, or collective comm dominates.",
      },
      {
        term: "VRAM + GTT Unified Memory",
        cn: "Dedicated VRAM + Shared TTM GTT Pool",
        unit: "GiB",
        dir: "ctx",
        formula: "Total GPU memory = VRAM + GTT (critical for AMD Strix Halo APUs)",
        desc: "On unified-memory ROCm APUs (e.g. gfx1151 with 4 GiB VRAM + 96 GiB GTT), model weights and KV cache live mostly in GTT, so TraceDash tracks combined VRAM + GTT.",
      },
      {
        term: "SCLK / MCLK / FCLK",
        cn: "Shader / Memory / Fabric Clocks",
        unit: "MHz",
        dir: "high",
        formula: "SCLK = GPU core · MCLK = memory clock · FCLK = Infinity Fabric",
        desc: "Helps verify boost clocks and spot thermal/power throttling. Decode speed is tightly linked to MCLK bandwidth; prefill tracks SCLK.",
      },
      {
        term: "SWAP_PRESSURE",
        cn: "Host Swap Usage Warning",
        unit: "GiB",
        dir: "low",
        formula: "Triggered when host swap usage exceeds 256 MiB",
        desc: "On unified-memory systems, GTT + host RAM oversubscription spills pages to disk swap and destroys tail latency. Reduce gpu_memory_utilization.",
      },
    ],

    sec_triage: "6. Quick Bottleneck Triage Matrix",
    triage_cols: ["Symptom", "Where to Look", "Likely Root Cause", "Recommended Action"],
    triage_rows: [
      [
        "High TTFT while Decode Speed (tok/s) stays healthy",
        "Overview → Phase Split & Scheduler Queue",
        "Waiting queue backlog or long uncached prompts",
        "Enable Prefix Caching, raise max_num_batched_tokens, or throttle admission concurrency",
      ],
      [
        "Low Decode Speed (tok/s) & low GPU utilization",
        "Timeline → Red Idle Bubbles & Host Sync",
        "Python launch overhead, eager mode without GPU graphs, or .item() sync stalls",
        "Zoom into red gaps & inspect CPU context; remove host syncs and enable CUDA/HIP Graphs",
      ],
      [
        "GPU near 100% busy, yet Decode Speed is capped",
        "Timeline → Execution Breakdown & Hotspot Table",
        "Memory-bandwidth bound weights or unfused elementwise / attention kernels",
        "Use FP8/MXFP4 quantization to shrink weight traffic, or fuse top elementwise ops in Triton",
      ],
      [
        "P99 spikes under load with KV_PREEMPTION alerts",
        "Overview → KV Cache % & GPU Telemetry",
        "KV pool full causing request recomputation or unified-memory swap",
        "Lower max_num_seqs / max_model_len, tune gpu_memory_utilization, or enable FP8 KV cache",
      ],
    ],
  },
};

export async function mountGuideView(root) {
  const c = CONTENT[getLang()] || CONTENT.zh;

  function dirBadge(dir) {
    if (dir === "high") return `<span class="badge badge-green">${escapeHtml(c.dir_high)}</span>`;
    if (dir === "low") return `<span class="badge badge-amber">${escapeHtml(c.dir_low)}</span>`;
    return `<span class="badge">${escapeHtml(c.dir_ctx)}</span>`;
  }

  function renderTermCards(terms, query) {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? terms.filter((item) =>
          `${item.term} ${item.cn} ${item.formula} ${item.desc} ${item.unit}`.toLowerCase().includes(q)
        )
      : terms;
    if (!filtered.length) return "";
    return filtered
      .map(
        (item) => `
        <article class="term-card">
          <div class="term-head">
            <div>
              <span class="term-name mono">${escapeHtml(item.term)}</span>
              <span class="term-cn">${escapeHtml(item.cn)}</span>
            </div>
            <div class="btn-row">
              <span class="term-unit mono">${escapeHtml(item.unit)}</span>
              ${dirBadge(item.dir)}
            </div>
          </div>
          <div class="term-formula mono">${escapeHtml(item.formula)}</div>
          <p class="term-desc">${escapeHtml(item.desc)}</p>
        </article>`
      )
      .join("");
  }

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">${escapeHtml(c.title)}</h1>
        <div class="page-sub">${escapeHtml(c.sub)}</div>
      </div>
      <div class="guide-search-wrap">
        <input id="guide-search" type="search" class="guide-search" placeholder="${escapeHtml(c.search_ph)}" />
      </div>
    </div>

    <section class="guide-section" id="sec-workflow">
      <h2 class="guide-h2">${escapeHtml(c.sec_workflow)}</h2>
      <div class="steps-grid">
        ${c.steps
          .map(
            (s, idx) => `
          <div class="card step-card">
            <div class="step-head">
              <span class="step-num mono">${escapeHtml(s.num)}</span>
              <h3 class="card-title">${escapeHtml(s.title)}</h3>
            </div>
            <p class="term-desc">${escapeHtml(s.desc)}</p>
            ${
              s.code
                ? `<div class="code-box">
                    <pre class="mono">${escapeHtml(s.code)}</pre>
                    <button class="btn btn-secondary btn-xs copy-cmd-btn" data-cmd-idx="${idx}">${escapeHtml(c.copy_btn)}</button>
                  </div>`
                : ""
            }
          </div>`
          )
          .join("")}
      </div>
    </section>

    <section class="guide-section" id="sec-shortcuts">
      <h2 class="guide-h2">${escapeHtml(c.sec_shortcuts)}</h2>
      <div class="shortcuts-grid">
        ${c.shortcuts
          .map(
            (sc) => `
          <div class="shortcut-card">
            <div class="kbd-group">${sc.keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join(`<span class="muted">+</span>`)}</div>
            <span class="shortcut-desc">${escapeHtml(sc.desc)}</span>
          </div>`
          )
          .join("")}
      </div>
    </section>

    <section class="guide-section" id="sec-timeline">
      <h2 class="guide-h2">${escapeHtml(c.sec_timeline)}</h2>
      <p class="term-desc" style="font-size:12.5px; color:var(--text-secondary);">${escapeHtml(c.tl_intro)}</p>
      <div class="terms-grid">
        ${c.tl_lanes
          .map(
            (lane) => `
          <article class="term-card">
            <div class="term-head">
              <span class="term-name mono">${escapeHtml(lane.order)} · ${escapeHtml(lane.name)}</span>
              <span class="badge">${escapeHtml(lane.role)}</span>
            </div>
            <p class="term-desc">${escapeHtml(lane.desc)}</p>
          </article>`
          )
          .join("")}
      </div>
      <div class="card">
        <div class="card-header"><h3 class="card-title">${escapeHtml(c.tl_playbook_title)}</h3></div>
        <div class="diag-list">
          ${c.tl_playbook
            .map((step) => `<div class="diag-tip" style="background:var(--bg-elevated); border-color:var(--border-subtle);">${escapeHtml(step)}</div>`)
            .join("")}
        </div>
      </div>
    </section>

    <section class="guide-section" id="sec-serving">
      <h2 class="guide-h2">${escapeHtml(c.sec_serving)}</h2>
      <div id="serving-terms-grid" class="terms-grid"></div>
    </section>

    <section class="guide-section" id="sec-gpu">
      <h2 class="guide-h2">${escapeHtml(c.sec_gpu)}</h2>
      <div id="gpu-terms-grid" class="terms-grid"></div>
    </section>

    <section class="guide-section" id="sec-triage">
      <h2 class="guide-h2">${escapeHtml(c.sec_triage)}</h2>
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>${c.triage_cols.map((col) => `<th>${escapeHtml(col)}</th>`).join("")}</tr>
            </thead>
            <tbody>
              ${c.triage_rows
                .map(
                  (row) => `<tr>
                    <td><strong>${escapeHtml(row[0])}</strong></td>
                    <td class="mono" style="color:var(--accent);">${escapeHtml(row[1])}</td>
                    <td>${escapeHtml(row[2])}</td>
                    <td style="color:var(--green);">${escapeHtml(row[3])}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  const servingGrid = root.querySelector("#serving-terms-grid");
  const gpuGrid = root.querySelector("#gpu-terms-grid");
  const searchInput = root.querySelector("#guide-search");

  function updateTerms(q = "") {
    const sHtml = renderTermCards(c.serving_terms, q);
    const gHtml = renderTermCards(c.gpu_terms, q);
    servingGrid.innerHTML = sHtml || `<div class="muted">—</div>`;
    gpuGrid.innerHTML = gHtml || `<div class="muted">—</div>`;
    root.querySelector("#sec-serving").style.display = sHtml || !q ? "flex" : "none";
    root.querySelector("#sec-gpu").style.display = gHtml || !q ? "flex" : "none";
  }

  updateTerms("");
  searchInput.addEventListener("input", () => updateTerms(searchInput.value));

  root.querySelectorAll(".copy-cmd-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.cmdIdx);
      const code = c.steps[idx]?.code;
      if (!code) return;
      await navigator.clipboard.writeText(code);
      btn.textContent = c.copied_btn;
      setTimeout(() => {
        btn.textContent = c.copy_btn;
      }, 1500);
    });
  });

  return { destroy() {} };
}
