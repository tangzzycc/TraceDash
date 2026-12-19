import { escapeHtml } from "../charts.js";
import { getLang } from "../i18n.js";

const CONTENT = {
  zh: {
    title: "单算子微架构剖析指南与术语百科",
    sub: "零基础读懂 rocprofv3 ATT 周期级时间轴、AMD RDNA/CDNA 汇编指令、Waitcnt 依赖、隐藏延迟与占用率优化",
    search_ph: "搜索术语、指令或症状（如 Nonhidden、s_waitcnt、WMMA、VGPR、LDS、Tail、Occupancy）…",
    copy_btn: "复制命令",
    copied_btn: "已复制 ✓",
    dir_high: "↑ 越高越好",
    dir_low: "↓ 越低越好",
    dir_ctx: "视算子类型",

    sec_workflow: "一、4 步上手单算子剖析（独立于 vLLM / 推理框架）",
    steps: [
      {
        num: "01",
        title: "进入独立的「单算子工作台」或独立 CLI 启动",
        desc: "在顶栏左上角切换为绿色「单算子工作台」（或直接收藏 #kernel-lab），界面会自动隐藏所有 vLLM/Omni 实例和推理告警；也可以不挂任何推理服务，用独立 CLI 命令单开本工作台。",
        code: `uv run tracedash kernel-lab --host 0.0.0.0 --port 9000 \\
  --att-dir /path/to/your_rocprofv3_output`,
      },
      {
        num: "02",
        title: "采集或零拷贝导入一个 Kernel（3 种方式任选）",
        desc: "点击右上角「+ 采集 / 扫描目录」：① 在「Python / Triton 在线采集」直接运行预置模板或粘贴自己的 Triton/PyTorch 算子代码（Triton 会自动附带 Python 源码行号映射）；② 在「命令行采集」运行任意 ./hip_bench 或 pytest 命令；③ 在「扫描本机 ATT 目录」直接挂载已有的 ui_output_agent_*_dispatch_* 文件夹（零拷贝，删记录不删原文件）。",
        code: `rocprofv3 --att --kernel-trace --att-target-cu 1 --att-simd-select 0 \\
  --kernel-include-regex "rmsnorm|gemm" -d ./att_out -- python my_kernel.py`,
      },
      {
        num: "03",
        title: "按「诊断 → 时间轴 → Top ISA → 源码/占用率」逐层定位瓶颈",
        desc: "先扫一眼顶部的 5 张 KPI 卡和自动诊断条，明确是「Waitcnt 访存卡顿」「LDS/WMMA 失衡」还是「VGPR/LDS 限制占用率」；接着在右上角切到「非隐藏延迟 (Nonhidden)」权重，点击 ISA 表格上方的「Top 热点 ISA 速跳」芯片，自动联动缩放时间轴与源码行。",
        code: null,
      },
      {
        num: "04",
        title: "改完算子后用「单算子 A/B 对比」做量化归因",
        desc: "优化 BLOCK_SIZE、num_stages、LDS Swizzle 或访存宽度后，重新采集一次，切到顶栏「单算子 A/B 对比」选中优化前 (A) 与优化后 (B)，直接看 Nonhidden 加速比、每条硬件管线和每条指令助记符的增减，并一键复制 PR Markdown。",
        code: null,
      },
    ],

    sec_views: "三、怎么读懂 3 种周期级时间轴视图（为什么横轴是 cycles 而不是 ms？）",
    views_intro:
      "GPU 在不同温度/功耗下频率（SCLK）会动态波动，毫秒数会漂移；但硬件流水线执行一条指令需要几个时钟周期（Clock Cycles）是确定的。因此微架构剖析统一以 cycles 为横轴，并提供 3 种互补视图：",
    views: [
      {
        order: "View 1",
        name: "Compute Unit (SIMD-Slot) — 单 SIMD 波调度视图",
        role: "看停顿与并发",
        desc: "每一行代表目标 SIMD 上的一条并发 Wave（如 Slot 0、Slot 1）。每块切片前半段的「红色斜纹」是 Stall（这条 Wave 准备发射指令却被堵住的时间），后半段彩色块是实际发射/执行时间。每行最底部的 6px 细彩条是 Wave 硬件状态（绿 EXEC / 黄 WAIT / 红 STALL / 灰 IDLE）。如果多条 Wave 都在同一时刻出现大片红色斜纹，说明遇到了共同的访存或同步瓶颈。",
      },
      {
        order: "View 2",
        name: "Pipe Utilization (管线气泡) — 硬件执行单元视图",
        role: "找算力空洞",
        desc: "把同一 SIMD 所有 Wave 干的活按硬件执行单元重新归类成泳道：MATRIX（v_wmma/v_mfma 矩阵单元）、VALU（向量计算）、VMEM（显存）、LDS（共享内存）、SALU/SMEM（标量）。它故意隐藏 Stall 和 IMMED 等待指令，只画真实干活的时刻——如果 MATRIX 或 VALU 泳道中间出现大片空白（气泡），而此时只有 VMEM/LDS 在忙，说明计算单元在「等数据喂饭」。",
      },
      {
        order: "View 3",
        name: "Global View (全局跨 SE/CU) — 全卡负载均衡视图",
        role: "抓尾波效应",
        desc: "展示整张 GPU 所有 Shader Engine / Compute Unit 的 Wave 生命周期（每个 CU 内再分 4 条 SIMD 细轨）。理想情况下所有 CU 齐头并进、同时结束；如果一半 CU 早就干完了，剩下少数 CU 还在跑（顶栏提示 Tail > 20%），就是典型的「尾波效应（Tail Effect）」，意味着 Grid 切分太粗，大量算力在尾部空转。",
      },
    ],
    playbook_title: "新手 5 步微架构读图法（照着做就会分析）：",
    playbook: [
      "① 先切 Nonhidden 模式：右上角保持选中「非隐藏延迟 (Nonhidden)」。因为 GPU 靠多线程掩盖延迟，某些指令 Total 周期很长但全被别的忙碌 Wave 盖住了，其实根本不拖慢总耗时；只盯 Nonhidden 才能找准真正暴露在关键路径上的瓶颈。",
      "② 点 Top 热点 ISA 速跳：在「ISA ↔ 源码与 Waitcnt」页直接点最左边的第 1 个热点胶囊（通常是 s_waitcnt、ds_load 或 v_wmma），页面会自动跳到那条指令，并把上方时间轴缩放到它执行的那一帧。",
      "③ 顺着 SVG 弧线查访存元凶：如果最热指令是 s_waitcnt，左侧边缘会自动画出琥珀色弧线连向上方对应的 buffer_load / global_load / ds_load，也可以直接点该行右侧的「← N mem」按钮跳过去，看对应的 Python/Triton 源码行到底在加载哪块张量。",
      "④ 用 ◀ Iter ▶ 看循环稳态：热点算子通常在 for K 循环里反复跑几十次，点时间轴右上角的「◀ Iter 1/12 ▶」切到第 3–5 次循环（避开冷启动首轮），切到「Pipe Utilization」检查循环体内 MATRIX/VALU 有没有周期性气泡。",
      "⑤ 切到「占用率 & Wave 状态」看天花板：查看顶部的「硬件占用率瓶颈分解」，一眼确认是 VGPR、LDS 还是 Workgroup 大小把并发 Wave 卡死了（例如 gfx1151 上 VGPR=256 会把上限从 16 Waves/SIMD 压到 5，LDS=24.8 KiB 更会压到 2）。",
    ],

    sec_shortcuts: "四、时间轴与 ISA 视图交互快捷键",
    shortcuts: [
      { keys: ["滚轮"], desc: "以鼠标位置为中心无级缩放时钟周期（可放大至单周期 1 cyc）" },
      { keys: ["W", "S"], desc: "聚焦画布后，快速放大 / 缩小当前周期视口" },
      { keys: ["左键拖拽"], desc: "左右平移时间轴" },
      { keys: ["A", "D"], desc: "聚焦画布后，向左 / 向右平移周期视口" },
      { keys: ["Shift", "拖拽"], desc: "（或右键拖拽）拉出测距尺，右下角实时显示精确间隔 Δ cycles" },
      { keys: ["F"], desc: "一键复位（Fit），还原到整条 Wave 或全局全景" },
      { keys: ["↩"], desc: "返回上一次缩放/跳转前的周期视角" },
      { keys: ["单击切片 / ISA"], desc: "时间轴切片 ↔ ISA 指令行 ↔ 右侧源码行三向同步高亮" },
      { keys: ["◀", "Iter", "▶"], desc: "在当前选中 ISA 指令的不同循环迭代（第 1、2、3… 次执行）之间快速步进" },
      { keys: ["← N mem", "→ #wait"], desc: "点击 ISA 表格最右列依赖徽标，沿 Waitcnt 链在等待指令与访存指令间跳转" },
    ],

    sec_arch_terms: "五、GPU 微架构与 ATT/SQTT 核心术语词典",
    arch_terms: [
      {
        term: "ATT / SQTT",
        cn: "硬件线程跟踪 (Advanced Thread Trace)",
        unit: "cycles",
        dir: "ctx",
        formula: "rocprofv3 --att → ui_output_agent_*_dispatch_*",
        desc: "AMD GPU 内置的硬件追踪单元，不插桩就能按单时钟周期记录目标 CU/SIMD 上每条 Wave 的指令发射、停顿、状态切换和全卡占用率。比 PyTorch Profiler（微秒级 Kernel 视角）细 1000 倍，直达单条汇编指令。",
      },
      {
        term: "Nonhidden Latency",
        cn: "非隐藏延迟（关键路径暴露耗时）",
        unit: "cycles",
        dir: "low",
        formula: "Total Latency − 被更高优先级忙碌管线掩盖的周期",
        desc: "最核心的优化指标！按管线优先级 WMMA > VALU > VMEM/LDS/FLAT > SALU/SMEM，扣除“本 Wave 停顿/执行时，同 SIMD 别的 Wave 正在让高优算力管线满转”的重叠周期。剩下的 Nonhidden 才是真正拖慢 Kernel 墙上时间的真凶。",
      },
      {
        term: "Hidden Latency %",
        cn: "延迟隐藏率",
        unit: "%",
        dir: "high",
        formula: "Hidden Cycles / Total Cycles × 100%",
        desc: "衡量 GPU 通过多线程切换（Wave 交替发射）掩盖访存与计算延迟的能力。隐藏率高（如 > 30%）说明硬件调度健康；若 Stall % 高且 Hidden % 很低（< 10%），说明并发 Wave 太少或所有 Wave 同时撞墙。",
      },
      {
        term: "Stall / Wait / Exec / Idle",
        cn: "Wave 硬件四态",
        unit: "cycles / %",
        dir: "ctx",
        formula: "Exec(绿) · Wait(黄) · Stall(红) · Idle(灰)",
        desc: "Exec 表示正在发射/执行有效指令；Wait 表示执行 s_waitcnt/s_barrier 等显式等待指令；Stall 表示指令想发但硬件资源堵住（如数据依赖未就绪、指令队列满、LDS Bank 冲突）；Idle 表示 Wave 尚未开始或无事可做。",
      },
      {
        term: "Wave / Wave32",
        cn: "波前 (Wavefront，等价于 CUDA Warp)",
        unit: "32 threads",
        dir: "ctx",
        formula: "RDNA3/3.5 (gfx1151) = 32 线程/Wave；CDNA (gfx9) = 64 线程/Wave",
        desc: "GPU 调度的最小执行单元，32 个线程锁步（SIMT）执行同一条 ISA 指令。一个 256 线程的 Workgroup 在 gfx1151 上会被拆成 8 条 Wave32 分配到 SIMD 上并发执行。",
      },
      {
        term: "SE / WGP / CU / SIMD",
        cn: "GPU 计算单元硬件层级",
        unit: "硬件拓扑",
        dir: "ctx",
        formula: "gfx1151 (8060S): 2 SE → 20 WGP → 40 CU → 80 SIMD (每 SIMD 最多 16 Waves)",
        desc: "Shader Engine (SE) 包含多个 Workgroup Processor (WGP)；RDNA 中每 1 个 WGP 由 2 个 CU（共 4 个 SIMD32）共享 64 KiB LDS。ATT 默认追踪 1 个 Target CU 上的详细指令流，同时记录全卡 Occupancy。",
      },
      {
        term: "VGPR / SGPR",
        cn: "向量寄存器 / 标量寄存器",
        unit: "regs / wave",
        dir: "low",
        formula: "gfx1151 每 SIMD 有 1536 个 VGPR（按 24 粒度对齐分配）",
        desc: "VGPR 存每个线程独有的变量（矩阵累加器、像素值），SGPR 存整条 Wave 共用的指针/循环计数器。VGPR 越多单线程能缓存越多数据，但会把同 SIMD 能同时驻留的 Wave 数压低（如 VGPR=256 时最多只剩 5/16 Waves/SIMD）。",
      },
      {
        term: "LDS",
        cn: "片上共享内存 (Local Data Share，等价 CUDA Shared Memory)",
        unit: "Bytes / KiB",
        dir: "ctx",
        formula: "gfx1151 每 WGP 共 64 KiB LDS，带宽远高于显存但有 32-Bank 冲突风险",
        desc: "同一 Workgroup 内所有线程共享的超高速片上 SRAM，用于 GEMM 分块缓存（Double Buffering）或归约（Reduction）。若单个 Workgroup 申请 32 KiB，一个 WGP 最多只能塞 2 个 Workgroup，会直接限制 Occupancy。",
      },
      {
        term: "Scratch (Register Spill)",
        cn: "寄存器溢出私有内存",
        unit: "Bytes",
        dir: "low",
        formula: "理想值必须严格等于 0 B",
        desc: "当 Kernel 局部变量太多超出 256 VGPR 上限时，编译器被迫把寄存器溢写（Spill）到全局显存的 Scratch 区域，导致性能断崖下跌。一旦在 PMC/资源表看到 Scratch > 0，优先缩小 Tile 消灭溢出！",
      },
      {
        term: "Occupancy & Limiter",
        cn: "活跃 Wave 占用率与制约瓶颈",
        unit: "Waves/SIMD (%)",
        dir: "high",
        formula: "Effective Waves = min(16, VGPR上限, LDS上限, Workgroup上限)",
        desc: "占用率不是必须 100% 才最快（大型 GEMM 常为了大 Tile 故意牺牲占用率），但当 Hidden Latency % 偏低且 Stall % 很高时，提高受限资源（VGPR 或 LDS）带来的额外 Wave 能显著隐藏访存延迟。",
      },
      {
        term: "Tail Effect (Tail %)",
        cn: "尾波效应 / Wave Quantization",
        unit: "%",
        dir: "low",
        formula: "Global View 中半数 CU 完工后，剩余尾部拖延时长 / 总跨度",
        desc: "举例：gfx1151 有 40 个 CU，若 Grid 只有 45 个 Workgroup，第一波 40 个 CU 满载跑完，第二波只剩 5 个 CU 在干活、35 个 CU 全在空等，Tail % 会飙升到近 50%。通过调小分块或 Split-K 可拉平尾部。",
      },
      {
        term: "PMC & Derived Counters",
        cn: "硬件性能计数器与自定义派生公式",
        unit: "counts / ratio",
        dir: "ctx",
        formula: "rocprofv3 --pmc SQ_WAVES SQ_INSTS_VALU SQ_INSTS_LDS ...",
        desc: "与 ATT 互补的硬件精确计数（全卡总和）：SQ_WAVES 是发射的总 Wave 数，SQ_INSTS_VALU/LDS/VMEM_RD 分别是各管线执行的总指令数。可在「PMC 计数器」页直接手写公式（如 VALU_per_wave := SQ_INSTS_VALU / SQ_WAVES）评估计算密度。",
      },
    ],

    sec_isa_terms: "六、AMD RDNA / CDNA 常见 ISA 汇编指令速查（看前缀即懂）",
    isa_terms: [
      {
        term: "v_wmma_* / v_mfma_*",
        cn: "矩阵乘加指令 (MATRIX 管线 · 深绿色)",
        unit: "Matrix Core",
        dir: "high",
        formula: "如 v_wmma_f32_16x16x16_bf16（RDNA3/3.5 硬件 AI 矩阵引擎）",
        desc: "GPU 最核心的高算力指令，单条完成 16×16×16 矩阵乘累加。GEMM/Attention 算子优化的终极目标就是让 Pipe Utilization 里的 MATRIX 轨道尽可能填满、少出气泡。",
      },
      {
        term: "v_* (VALU)",
        cn: "向量算术逻辑指令 (VALU 管线 · 亮绿色)",
        unit: "Vector ALU",
        dir: "ctx",
        formula: "如 v_fma_f32、v_add_f32、v_mul_f32、v_rcp_f32",
        desc: "对 Wave32 中 32 个线程同时做浮点/整数运算。Elementwise、RMSNorm、Softmax、激活函数和地址偏移计算的主力指令。",
      },
      {
        term: "buffer_load_* / global_load_* / flat_*",
        cn: "全局显存访存指令 (VMEM 管线 · 天蓝色)",
        unit: "Global Memory",
        dir: "ctx",
        formula: "如 buffer_load_b128（单指令每线程读 16 字节，向量化合并访存）",
        desc: "从 VRAM / GTT 统一内存读写数据。延迟高达数百周期！看到 b128 说明做了满带宽向量化；如果看到大量 b32/b16 且紧跟 s_waitcnt vmcnt(0)，通常说明访存未向量化或未隐藏。",
      },
      {
        term: "ds_load_* / ds_store_*",
        cn: "片上共享内存指令 (LDS 管线 · 橙色)",
        unit: "LDS SRAM",
        dir: "ctx",
        formula: "如 ds_store_b128、ds_load_b128、ds_swizzle_b32",
        desc: "读写片上 LDS 共享内存或执行 Warp 内洗牌归约。延迟约 20–40 周期，远快于 VMEM；但若 32 个线程同时踩中同一个 LDS Bank（Bank Conflict），单条指令延迟会成倍暴涨。",
      },
      {
        term: "s_waitcnt vmcnt(N) lgkmcnt(M)",
        cn: "访存同步等待指令 (WAIT · 灰白色 · 重点关注！)",
        unit: "Sync Barrier",
        dir: "low",
        formula: "vmcnt(0)=等所有显存读完；lgkmcnt(0)=等所有 LDS/SMEM 读完；vscnt(0)=等显存写完",
        desc: "GPU 的访存是异步发射的，直到遇到 s_waitcnt 才会真正停下来等数据返回。vmcnt(0) 最保守（全等完）；若能提前预取下一轮 Tile 并改成 vmcnt(1)（允许 1 个在途请求未回就先算当前轮），就能大幅消除停顿！",
      },
      {
        term: "s_load_* / s_buffer_load_*",
        cn: "标量缓存读取 (SMEM · 金黄色)",
        unit: "Scalar Cache",
        dir: "ctx",
        formula: "如 s_load_b128 s[4:7], s[0:1], 0x0（读取 Kernel 参数表）",
        desc: "整条 Wave 共享一份的只读常量/指针加载，走独立的标量 L1 缓存（K-Cache），开销通常很小，主要出现在 Kernel 开头加载 kernarg。",
      },
      {
        term: "s_cbranch_* / s_barrier / s_endpgm",
        cn: "分支、Workgroup 路障与结束指令 (BRANCH/CTRL)",
        unit: "Control Flow",
        dir: "ctx",
        formula: "s_cbranch_scc0 循环跳转 · s_barrier 组内同步 · s_endpgm 结束",
        desc: "s_barrier 强制同一个 Workgroup 内所有 Wave 在此对齐（常配合 LDS 写入后使用）；若 s_barrier 出现超高 Nonhidden 耗时，说明组内不同 Wave 负载不均（有的早到干等）。",
      },
    ],

    sec_triage: "七、单算子典型瓶颈速查决策表（看到现象 → 怎么改代码）",
    triage_cols: ["你在工作台看到的现象", "微架构根因", "对应 Triton / HIP 代码优化动作"],
    triage_rows: [
      [
        "s_waitcnt vmcnt(0) 占 Nonhidden > 30%，且 Stall % 高",
        "全局显存访存延迟直接暴露，计算没有与加载重叠（Memory-latency bound）",
        "增大 Triton num_stages（开启软件流水双/三缓冲）；确保连续维度向量化加载（128-bit）；将 tl.load 尽量提前到循环开头。",
      ],
      [
        "s_waitcnt lgkmcnt(0) 或 ds_* 占比极高，同时 MATRIX 管线有明显气泡",
        "LDS 共享内存搬运过慢或发生 Bank Conflict，卡住了 WMMA 供数",
        "对共享内存布局加 Swizzle / Padding 消除 32-Bank 冲突；增大 K 维度 Tile 提高算术强度；减少不必要的 LDS 中转。",
      ],
      [
        "Occupancy Limiter = VGPR（如 VGPR ≥ 128/256），且 Hidden % 偏低",
        "单线程寄存器占用过大，限制同 SIMD 并发 Wave 数，无法切换掩盖延迟",
        "适度缩小 BLOCK_M / BLOCK_N 或调整 num_warps；拆分过长活跃生命周期的临时张量；必要时在编译器指定 max VGPR 预算。",
      ],
      [
        "Occupancy Limiter = LDS（如 LDS ≥ 24 KiB/WG）",
        "单 Workgroup 占满过多 WGP 共享内存，每个 WGP 仅能驻留 1–2 个组",
        "压缩共享内存中间精度（如 FP32 → BF16）、降低流水线 stage 数或在寄存器内做归约替代 LDS。",
      ],
      [
        "资源表中 Scratch > 0 B",
        "发生寄存器溢出（Register Spill），把局部变量反复写回慢速显存",
        "最高优先级修复！缩小局部累加 Tile 或展开因子，直到 Scratch 降回 0 B。",
      ],
      [
        "Global View 中 Tail % > 20%，前半程满载、末尾只有几个 CU 在跑",
        "尾波效应（Grid Block 数不是 CU 数的整数倍，或存在长尾不均衡 Block）",
        "调小 Tile 增加 Block 总数；对小 M/N 大 K 的 GEMM 启用 Split-K / Stream-K 切分；改用 Persistent Kernel。",
      ],
      [
        "Hidden % > 35%，且 Nonhidden 主要集中在 MATRIX 或 VALU",
        "延迟隐藏充分，算子已逼近硬件计算屋顶线（Compute-bound）",
        "单算子本身已较健康！进一步提速应考虑「算子融合」（把相邻 Elementwise/Norm 融进来省一次显存读写）或低精度量化（FP8/INT4）。",
      ],
    ],
  },

  en: {
    title: "Single-Kernel Microarch Guide & Glossary",
    sub: "Step-by-step guide to rocprofv3 ATT cycle timelines, AMD RDNA/CDNA ISA, Waitcnt dependencies, Hidden Latency, and occupancy tuning",
    search_ph: "Search terms, ISA ops, or symptoms (e.g. Nonhidden, s_waitcnt, WMMA, VGPR, LDS, Tail)…",
    copy_btn: "Copy Cmd",
    copied_btn: "Copied ✓",
    dir_high: "↑ Higher is better",
    dir_low: "↓ Lower is better",
    dir_ctx: "Workload dependent",

    sec_workflow: "1. 4-Step Single-Kernel Workflow (Engine-Independent)",
    steps: [
      {
        num: "01",
        title: "Switch to Standalone Kernel Studio or Launch via CLI",
        desc: "Switch to the emerald 'Kernel Studio' workspace in the topbar (or bookmark #kernel-lab) to hide all vLLM/Omni pickers and serving alerts. Or run Kernel Studio standalone with zero serving engines via CLI.",
        code: `uv run tracedash kernel-lab --host 0.0.0.0 --port 9000 \\
  --att-dir /path/to/your_rocprofv3_output`,
      },
      {
        num: "02",
        title: "Capture or Zero-Copy Import a Kernel (3 Modes)",
        desc: "Click '+ Capture / Scan Dir': (1) Run Python/Triton presets or paste custom kernel code (Triton auto-emits Python source snapshots); (2) Profile any CLI command under rocprofv3 --att; or (3) Scan any local ui_output_agent_*_dispatch_* directory zero-copy.",
        code: `rocprofv3 --att --kernel-trace --att-target-cu 1 --att-simd-select 0 \\
  --kernel-include-regex "rmsnorm|gemm" -d ./att_out -- python my_kernel.py`,
      },
      {
        num: "03",
        title: "Drill Down: Diagnosis -> Timeline -> Top ISA -> Source & Occupancy",
        desc: "Read the 5 KPI cards and automated diagnoses first, keep 'Nonhidden' latency mode selected, and click the Top-8 Hotspot ISA chips above the assembly table to jump straight into the wave timeline and linked source line.",
        code: null,
      },
      {
        num: "04",
        title: "Verify Changes with Single-Kernel A/B Diff",
        desc: "After tuning BLOCK_SIZE, num_stages, LDS swizzling, or vector width, capture again and open 'Kernel A/B Diff' in the topbar to compare Nonhidden speedup, per-pipe deltas, opcode deltas, and copy a PR Markdown report.",
        code: null,
      },
    ],

    sec_views: "3. How to Read the 3 Cycle-Accurate Timeline Views",
    views_intro:
      "Because GPU clock frequency (SCLK) fluctuates with power and thermals, microarchitecture profiling measures time in hardware shader cycles rather than milliseconds across 3 complementary views:",
    views: [
      {
        order: "View 1",
        name: "Compute Unit (SIMD-Slot) — Per-Wave Execution",
        role: "Stalls & Concurrency",
        desc: "Each lane is one wave slot on the target SIMD. Red hatched prefixes mark Stall cycles; solid colored segments mark active issue/execution. The slim 6px bottom strip shows hardware wave states (green EXEC / amber WAIT / red STALL / slate IDLE).",
      },
      {
        order: "View 2",
        name: "Pipe Utilization — Hardware Pipeline Bubbles",
        role: "Find Idle Pipes",
        desc: "Aggregates all waves on the SIMD by hardware execution pipe (MATRIX, VALU, VMEM, LDS, FLAT, SALU, SMEM), hiding stalls and IMMED ops. Empty gaps inside MATRIX or VALU lanes expose pipeline bubbles where compute waits on data.",
      },
      {
        order: "View 3",
        name: "Global View — All-SE / All-CU Launch Balance",
        role: "Tail Effect",
        desc: "Reconstructs every wave across all Shader Engines and CUs from occupancy.json (sub-banded by 4 SIMDs per CU). Look at the Tail % badge: if >20%, a few trailing CUs keep the GPU busy while the rest sit idle.",
      },
    ],
    playbook_title: "5-Step Microarch Reading Playbook:",
    playbook: [
      "1) Keep 'Nonhidden' mode active: prioritize latency actually exposed on the critical path rather than stalls already hidden by sibling waves.",
      "2) Click the #1 Top ISA Hotspot chip above the ISA table to instantly jump to the hottest instruction and zoom the wave timeline to it.",
      "3) Follow SVG waitcnt arcs: click an s_waitcnt row or its '← N mem' badge to trace back to the exact global/LDS loads causing the stall.",
      "4) Step loop iterations (◀ Iter ▶): skip iteration #0 warmup and inspect steady-state iterations #3–5 in Pipe Utilization to spot periodic bubbles.",
      "5) Check the Occupancy Limiter card: confirm whether VGPR, LDS, or Workgroup size caps active waves/SIMD.",
    ],

    sec_shortcuts: "4. Timeline & ISA Navigation Shortcuts",
    shortcuts: [
      { keys: ["Wheel"], desc: "Zoom around cursor down to single shader cycles" },
      { keys: ["W", "S"], desc: "Zoom in / out when the wave canvas is focused" },
      { keys: ["Left Drag"], desc: "Pan horizontally across cycles" },
      { keys: ["A", "D"], desc: "Pan left / right when canvas is focused" },
      { keys: ["Shift", "Drag"], desc: "(Or Right-Drag) Measure exact Δ cycles between any two tokens" },
      { keys: ["F"], desc: "Fit full wave or global trace span" },
      { keys: ["↩"], desc: "Pop previous viewport from zoom/jump history" },
      { keys: ["Click Slice / ISA"], desc: "Synchronize wave token <-> ISA row <-> source line" },
      { keys: ["◀", "Iter", "▶"], desc: "Step across loop iterations of the selected ISA instruction" },
      { keys: ["← N mem", "→ #wait"], desc: "Jump along waitcnt dependency chains between waits and memory ops" },
    ],

    sec_arch_terms: "5. GPU Microarchitecture & ATT/SQTT Glossary",
    arch_terms: [
      {
        term: "ATT / SQTT",
        cn: "Advanced Thread Trace",
        unit: "cycles",
        dir: "ctx",
        formula: "rocprofv3 --att -> ui_output_agent_*_dispatch_*",
        desc: "Hardware cycle-accurate instruction tracing on a target CU/SIMD plus chip-wide occupancy, 1000x finer than PyTorch kernel-level traces.",
      },
      {
        term: "Nonhidden Latency",
        cn: "Exposed Critical-Path Cycles",
        unit: "cycles",
        dir: "low",
        formula: "Total Latency - cycles overlapped by higher-priority busy pipes",
        desc: "Using pipe priority WMMA > VALU > VMEM/LDS/FLAT > SALU/SMEM, removes cycles already masked by other active waves on the same SIMD. Always optimize Nonhidden hotspots first.",
      },
      {
        term: "Hidden Latency %",
        cn: "Latency Hiding Efficiency",
        unit: "%",
        dir: "high",
        formula: "Hidden Cycles / Total Cycles * 100%",
        desc: "Share of wave stall/issue cycles effectively covered by concurrent work. High stall % with low hidden % signals insufficient wave occupancy or ILP.",
      },
      {
        term: "Wave32 / Wave64",
        cn: "GPU Wavefront (AMD equivalent of Warp)",
        unit: "32 / 64 threads",
        dir: "ctx",
        formula: "RDNA3/3.5 (gfx1151) = 32 threads/wave; CDNA (gfx9) = 64 threads/wave",
        desc: "Smallest SIMT execution unit executing ISA instructions in lockstep.",
      },
      {
        term: "SE / WGP / CU / SIMD",
        cn: "GPU Compute Hierarchy",
        unit: "HW Topology",
        dir: "ctx",
        formula: "gfx1151 (8060S): 2 SE -> 20 WGP -> 40 CU -> 80 SIMD (max 16 waves/SIMD)",
        desc: "On RDNA, 1 WGP pairs 2 CUs (4 SIMD32s) sharing 64 KiB LDS. ATT traces instruction detail on 1 target CU while logging occupancy across all SEs.",
      },
      {
        term: "VGPR / SGPR / LDS / Scratch",
        cn: "Registers, Shared Memory & Register Spill",
        unit: "regs / Bytes",
        dir: "ctx",
        formula: "gfx1151: 1536 VGPR/SIMD (24-aligned), 64 KiB LDS/WGP, Scratch must be 0 B",
        desc: "VGPRs hold per-thread state, SGPRs hold wave-uniform scalars, LDS is fast on-chip SRAM. Scratch > 0 means catastrophic VGPR spill to global memory.",
      },
      {
        term: "Occupancy & Limiter",
        cn: "Theoretical Waves/SIMD Ceiling",
        unit: "Waves/SIMD (%)",
        dir: "high",
        formula: "Effective Waves = min(16, VGPR cap, LDS cap, Workgroup cap)",
        desc: "Pinpoints which single hardware budget restricts concurrent waves per SIMD when latency hiding is insufficient.",
      },
      {
        term: "Tail Effect (Tail %)",
        cn: "Wave Quantization / Trailing CUs",
        unit: "%",
        dir: "low",
        formula: "(global_end - median_CU_end) / total_span * 100%",
        desc: "Measures idle CU waste at the end of a dispatch when grid block count does not divide evenly across all CUs.",
      },
      {
        term: "PMC & Derived Counters",
        cn: "Hardware Counters & Formula Engine",
        unit: "counts / ratio",
        dir: "ctx",
        formula: "rocprofv3 --pmc SQ_WAVES SQ_INSTS_VALU SQ_INSTS_LDS ...",
        desc: "Exact chip-wide hardware counters complementing ATT, with live editable formulas (e.g. VALU_per_wave := SQ_INSTS_VALU / SQ_WAVES).",
      },
    ],

    sec_isa_terms: "6. Quick AMD RDNA / CDNA ISA Opcode Cheat-Sheet",
    isa_terms: [
      {
        term: "v_wmma_* / v_mfma_*",
        cn: "Matrix Multiply-Accumulate (MATRIX pipe)",
        unit: "Matrix Core",
        dir: "high",
        formula: "e.g. v_wmma_f32_16x16x16_bf16 on RDNA3/3.5",
        desc: "Peak-throughput hardware matrix engine instructions. Keep the MATRIX lane saturated with minimal bubbles.",
      },
      {
        term: "v_* (VALU)",
        cn: "Vector ALU Operations",
        unit: "Vector ALU",
        dir: "ctx",
        formula: "v_fma_f32, v_add_f32, v_mul_f32, v_rcp_f32",
        desc: "32-wide SIMT math instructions dominating norms, activations, softmax, and address arithmetic.",
      },
      {
        term: "buffer_load_* / global_load_*",
        cn: "Global Memory Loads/Stores (VMEM)",
        unit: "Global Mem",
        dir: "ctx",
        formula: "buffer_load_b128 = full 128-bit vectorized load per thread",
        desc: "High-latency (~300+ cyc) DRAM/GTT accesses; must be vectorized and overlapped with compute.",
      },
      {
        term: "ds_load_* / ds_store_*",
        cn: "On-Chip LDS Operations",
        unit: "LDS SRAM",
        dir: "ctx",
        formula: "ds_store_b128, ds_load_b128, ds_swizzle_b32",
        desc: "Low-latency shared memory accesses (~20–40 cyc), sensitive to 32-bank conflicts.",
      },
      {
        term: "s_waitcnt vmcnt(N) lgkmcnt(M)",
        cn: "Memory Sync Barrier (WAIT)",
        unit: "Sync",
        dir: "low",
        formula: "vmcnt = global loads; lgkmcnt = LDS/SMEM; vscnt = global stores",
        desc: "Pauses the wave until in-flight memory ops complete. Relaxing vmcnt(0) to vmcnt(1) via software pipelining unlocks major speedups.",
      },
      {
        term: "s_load_* / s_barrier / s_cbranch_*",
        cn: "Scalar Loads & Control Flow",
        unit: "Scalar / Ctrl",
        dir: "ctx",
        formula: "s_load_b128 (kernargs) · s_barrier (WG sync) · s_cbranch (loop)",
        desc: "Wave-uniform loads via scalar cache, workgroup barriers, and loop branches.",
      },
    ],

    sec_triage: "7. Single-Kernel Bottleneck Triage Matrix",
    triage_cols: ["Observed Symptom", "Microarch Root Cause", "Triton / HIP Tuning Action"],
    triage_rows: [
      [
        "s_waitcnt vmcnt(0) > 30% Nonhidden + high Stall %",
        "Exposed global memory latency (memory-latency bound)",
        "Increase num_stages (double/triple buffering), hoist tl.load earlier, ensure 128-bit coalesced vector loads.",
      ],
      [
        "High lgkmcnt(0) / ds_* share + bubbles in MATRIX pipe",
        "LDS bandwidth bottleneck or 32-bank conflicts starving WMMA",
        "Add LDS swizzling/padding, enlarge K-tile arithmetic intensity, remove redundant LDS round-trips.",
      ],
      [
        "Occupancy Limiter = VGPR (e.g. >=128/256) + low Hidden %",
        "Register pressure restricts concurrent waves/SIMD",
        "Reduce BLOCK_M/N or tune num_warps, shorten temporary lifetimes, constrain max VGPR budget.",
      ],
      [
        "Occupancy Limiter = LDS (>=24 KiB/WG)",
        "Shared memory per workgroup caps WGs per WGP to 1–2",
        "Store intermediates in BF16/FP16, reduce pipeline stages, or use warp-shuffle reductions.",
      ],
      [
        "Scratch > 0 B in kernel resources",
        "VGPR register spill to global memory",
        "Highest priority: shrink tile/unroll factor until Scratch drops to 0 B.",
      ],
      [
        "Global View Tail % > 20%",
        "Wave quantization across CUs or unbalanced blocks",
        "Use finer tiles, Split-K / Stream-K, or persistent kernels.",
      ],
      [
        "Hidden % > 35% with MATRIX/VALU dominating Nonhidden",
        "Well-hidden compute-bound kernel near roofline",
        "Fuse adjacent elementwise/norm kernels or adopt lower-precision FP8/BF16 matrix ops.",
      ],
    ],
  },
};

function renderTermCard(item, c) {
  const dirBadge =
    item.dir === "high"
      ? `<span class="badge badge-green">${escapeHtml(c.dir_high)}</span>`
      : item.dir === "low"
        ? `<span class="badge badge-amber">${escapeHtml(c.dir_low)}</span>`
        : `<span class="badge">${escapeHtml(c.dir_ctx)}</span>`;
  return `
    <div class="term-card" data-search="${escapeHtml(`${item.term} ${item.cn} ${item.formula} ${item.desc}`.toLowerCase())}">
      <div class="term-head">
        <div>
          <span class="term-name mono">${escapeHtml(item.term)}</span>
          <span class="term-cn">${escapeHtml(item.cn)}</span>
        </div>
        <div class="row-gap">
          <span class="term-unit mono">${escapeHtml(item.unit)}</span>
          ${dirBadge}
        </div>
      </div>
      <div class="term-formula mono">${escapeHtml(item.formula)}</div>
      <p class="term-desc">${escapeHtml(item.desc)}</p>
    </div>
  `;
}

function buildSvgDefs(uid) {
  return `
    <defs>
      <pattern id="stall-hatch-${uid}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
        <rect width="8" height="8" fill="rgba(239,68,68,0.28)" />
        <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(239,68,68,0.9)" stroke-width="2.4" />
      </pattern>
      <marker id="arrow-amber-${uid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
      </marker>
    </defs>
  `;
}

function buildVisualCaseStudies(isZh) {
  return [
    {
      id: "hidden-latency",
      badge: isZh ? "最核心概念 · 必须先看懂" : "Core Concept · Read First",
      title: isZh
        ? "图解 1：Nonhidden vs Hidden Latency — 同样等 240 cyc，为什么一种算瓶颈、一种不算？"
        : "Case 1: Nonhidden vs Hidden Latency — Why the Same 240-cyc Stall Can Be Critical or Harmless",
      summary: isZh
        ? "GPU 是靠同 SIMD 多条 Wave 轮流上台干活来「藏住」访存延迟的。下面两张图里，Wave 0 都在 40→280 cyc 干等数据（Total 都是 240 cyc），但你把上下一对比，瞬间就懂为什么优化只盯 Nonhidden！"
        : "GPUs hide memory latency by switching to sibling waves on the same SIMD. In both traces below Wave 0 stalls for 240 cyc (40->280), yet comparing them reveals why only Nonhidden cycles slow down the kernel.",
      takeaway: isZh
        ? "结论：左上方「问题态」240 cyc 全是 Nonhidden（整张卡在空转，必须修）；下方「健康态」里 Wave 1 用 WMMA/VALU 把 190 cyc 盖住了（Hidden = 79%），真正暴露在关键路径上的 Nonhidden 只剩 50 cyc！"
        : "Takeaway: In Before, all 240 cyc are Nonhidden (SIMD sits idle). In After, Wave 1 fills 190 cyc with WMMA/VALU (Hidden 79%), leaving only 50 cyc of exposed Nonhidden latency!",
      search: "nonhidden hidden latency stall wave wmma valu simd 隐藏延迟 非隐藏 停顿 关键路径",
      beforeTitle: isZh
        ? "问题态（Before）：单 Wave 裸等 → 240 cyc 全部暴露为 Nonhidden（算力空转）"
        : "Before (Bad): Single Wave Stalls Alone -> All 240 cyc Exposed as Nonhidden",
      afterTitle: isZh
        ? "健康态（After）：多 Wave 交替发射 → 190 cyc 被 WMMA/VALU 隐藏 (Hidden)，Nonhidden 仅剩 50 cyc"
        : "After (Good): Sibling Wave Overlaps -> 190 cyc Hidden Behind WMMA/VALU, Only 50 cyc Nonhidden",
      beforeSvg: `
        <svg class="kg-svg" viewBox="0 0 860 150" role="img">
          ${buildSvgDefs("c1b")}
          <rect x="0" y="0" width="860" height="150" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="860" height="24" rx="8" fill="var(--tl-ruler-bg)" />
          <rect x="0" y="24" width="126" height="126" fill="var(--tl-label-bg)" />
          <line x1="126" y1="0" x2="126" y2="150" stroke="var(--tl-divider)" />
          <line x1="0" y1="24" x2="860" y2="24" stroke="var(--tl-divider)" />
          ${[0, 100, 200, 300, 400]
            .map((cyc) => {
              const x = 136 + (cyc / 400) * 690;
              return `<line x1="${x}" y1="24" x2="${x}" y2="150" stroke="var(--tl-grid)" /><text x="${x + 4}" y="16" class="kg-svg-ruler">${cyc} cyc</text>`;
            })
            .join("")}
          <text x="10" y="16" class="kg-svg-ruler">SIMD 0</text>
          <text x="10" y="54" class="kg-svg-lbl">Slot 0 (Wave 0)</text>
          <text x="10" y="102" class="kg-svg-lbl" opacity="0.6">Slot 1 (无并发波)</text>

          <!-- Wave 0: VMEM load [0..40], Stall [40..280], VALU [280..360] -->
          <rect x="136" y="34" width="69" height="26" rx="3" fill="#f59e0b" />
          <text x="142" y="51" class="kg-svg-dark">buffer_load</text>
          <rect x="205" y="34" width="414" height="26" rx="3" fill="url(#stall-hatch-c1b)" stroke="#ef4444" stroke-width="1.3" />
          <text x="315" y="51" class="kg-svg-light">s_waitcnt vmcnt(0) — 红斜纹 Stall 240 cyc</text>
          <rect x="619" y="34" width="138" height="26" rx="3" fill="#22c55e" />
          <text x="652" y="51" class="kg-svg-dark">v_fma (80 cyc)</text>

          <!-- Wave 0 State strip -->
          <rect x="136" y="63" width="69" height="6" fill="#22c55e" />
          <rect x="205" y="63" width="414" height="6" fill="#ef4444" />
          <rect x="619" y="63" width="138" height="6" fill="#22c55e" />

          <!-- Empty Slot 1 callout -->
          <rect x="205" y="84" width="414" height="32" rx="4" fill="rgba(239,68,68,0.08)" stroke="#ef4444" stroke-dasharray="5 4" />
          <text x="275" y="104" class="kg-svg-warn">${isZh ? "⚠ 期间无任何其他 Wave 干活 → 240 cyc 全计为 Nonhidden！" : "⚠ No sibling wave active -> all 240 cyc count as Nonhidden!"}</text>

          <text x="136" y="138" class="kg-svg-foot">${isZh ? "结果：Total = 240 cyc | Hidden = 0 cyc (0%) | Nonhidden = 240 cyc（纯浪费，总时长 360 cyc）" : "Result: Total = 240 cyc | Hidden = 0 (0%) | Nonhidden = 240 cyc (total span 360 cyc)"}</text>
        </svg>
      `,
      afterSvg: `
        <svg class="kg-svg" viewBox="0 0 860 164" role="img">
          ${buildSvgDefs("c1a")}
          <rect x="0" y="0" width="860" height="164" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="860" height="24" rx="8" fill="var(--tl-ruler-bg)" />
          <rect x="0" y="24" width="126" height="140" fill="var(--tl-label-bg)" />
          <line x1="126" y1="0" x2="126" y2="164" stroke="var(--tl-divider)" />
          <line x1="0" y1="24" x2="860" y2="24" stroke="var(--tl-divider)" />
          ${[0, 100, 200, 300, 400]
            .map((cyc) => {
              const x = 136 + (cyc / 400) * 690;
              return `<line x1="${x}" y1="24" x2="${x}" y2="164" stroke="var(--tl-grid)" /><text x="${x + 4}" y="16" class="kg-svg-ruler">${cyc} cyc</text>`;
            })
            .join("")}
          <text x="10" y="16" class="kg-svg-ruler">SIMD 0</text>
          <text x="10" y="54" class="kg-svg-lbl">Slot 0 (Wave 0)</text>
          <text x="10" y="102" class="kg-svg-lbl">Slot 1 (Wave 1)</text>

          <!-- Wave 0 -->
          <rect x="136" y="34" width="69" height="24" rx="3" fill="#f59e0b" />
          <text x="142" y="50" class="kg-svg-dark">buffer_load</text>
          <rect x="205" y="34" width="414" height="24" rx="3" fill="url(#stall-hatch-c1a)" stroke="rgba(239,68,68,0.65)" />
          <text x="305" y="50" class="kg-svg-light">s_waitcnt (Total 240 cyc)</text>
          <rect x="619" y="34" width="138" height="24" rx="3" fill="#10b981" />
          <text x="646" y="50" class="kg-svg-dark">v_wmma (80 cyc)</text>

          <!-- Hidden overlap highlight band [60..250] => 190 cyc covered by Wave 1 -->
          <rect x="240" y="28" width="328" height="94" rx="4" fill="rgba(56,189,248,0.13)" stroke="#38bdf8" stroke-dasharray="4 3" />
          <text x="278" y="75" class="kg-svg-accent">${isZh ? "✓ 190 cyc 被 Wave 1 忙碌算力掩盖 = Hidden" : "✓ 190 cyc masked by busy Wave 1 = Hidden"}</text>

          <!-- Wave 1 working hard during [60..250] -->
          <rect x="240" y="84" width="190" height="24" rx="3" fill="#10b981" />
          <text x="280" y="100" class="kg-svg-dark">v_wmma_f32 (110 cyc)</text>
          <rect x="430" y="84" width="138" height="24" rx="3" fill="#22c55e" />
          <text x="462" y="100" class="kg-svg-dark">v_fma (80 cyc)</text>
          <rect x="568" y="84" width="51" height="24" rx="3" fill="#fb923c" />
          <text x="574" y="100" class="kg-svg-dark">ds_ld</text>

          <!-- Remaining exposed nonhidden callouts -->
          <rect x="205" y="124" width="35" height="12" rx="2" fill="rgba(239,68,68,0.35)" stroke="#ef4444" />
          <rect x="568" y="124" width="51" height="12" rx="2" fill="rgba(239,68,68,0.35)" stroke="#ef4444" />
          <text x="136" y="153" class="kg-svg-foot">${isZh ? "结果：虽然 Wave 0 Total 仍是 240 cyc，但 Hidden = 190 cyc (79%)，真正暴露的 Nonhidden 只有红框这 50 cyc！" : "Result: Wave 0 Total is still 240 cyc, but Hidden = 190 cyc (79%) and only 50 cyc remain exposed Nonhidden!"}</text>
        </svg>
      `,
    },
    {
      id: "waitcnt-prefetch",
      badge: isZh ? "对照本机 Triton RMSNorm" : "Matches Local Triton RMSNorm",
      title: isZh
        ? "图解 2：Compute Unit + SVG Waitcnt 弧线 — 如何把「同步死等 vmcnt(0)」改成「预取重叠 vmcnt(1)」？"
        : "Case 2: Compute Unit + SVG Waitcnt Arcs — Turning Synchronous vmcnt(0) into Software-Pipelined vmcnt(1)",
      summary: isZh
        ? "在你打开本机预置的「Triton RMSNorm BF16」时，会看到 Stall 高达 59.7%，最热指令就是 s_waitcnt。左侧的琥珀色弧线正是把 s_waitcnt 连回到它正在等待的那条 buffer_load / global_load。"
        : "In our pre-captured 'Triton RMSNorm BF16', Stall hits 59.7% with s_waitcnt at #1. The amber gutter arcs directly connect s_waitcnt back to the exact buffer_load / global_load it is waiting on.",
      takeaway: isZh
        ? "优化口诀：看到「load → 立刻 waitcnt(0) → compute」这种串行锯齿，就在 Triton 里加大 num_stages（双缓冲）：循环内先预取下一块 Tile[k+1]，再只等上一块 Tile[k]（vmcnt(1)），立刻边加载边算！"
        : "Rule of thumb: Whenever you see serial 'load -> waitcnt(0) -> compute', increase Triton num_stages (double buffering) so Tile[k+1] loads while Tile[k] computes via vmcnt(1).",
      search: "waitcnt vmcnt lgkmcnt stall prefetch num_stages double buffer arc 弧线 预取 双缓冲 rmsnorm",
      beforeTitle: isZh
        ? "问题态（Before）：load Tile[0] → s_waitcnt vmcnt(0) 死等 → compute → load Tile[1]（串行无重叠）"
        : "Before (Serial): load Tile[0] -> s_waitcnt vmcnt(0) stall -> compute -> load Tile[1]",
      afterTitle: isZh
        ? "健康态（After）：预取 load Tile[1] 后执行 vmcnt(1)（只等 Tile[0]）→ 计算与下一轮访存完美重叠！"
        : "After (Pipelined): Issue load Tile[1] then wait vmcnt(1) (only Tile[0]) -> Compute overlaps Tile[1] load!",
      beforeSvg: `
        <svg class="kg-svg" viewBox="0 0 860 156" role="img">
          ${buildSvgDefs("c2b")}
          <rect x="0" y="0" width="860" height="156" rx="8" fill="var(--tl-bg)" />
          <!-- Mini ISA + Waitcnt Arc Panel on Left -->
          <rect x="0" y="0" width="290" height="156" rx="8" fill="var(--tl-label-bg)" />
          <line x1="290" y1="0" x2="290" y2="156" stroke="var(--tl-divider)" />
          <text x="14" y="20" class="kg-svg-ruler">${isZh ? "左侧 ISA 表 + SVG 依赖弧线" : "ISA Pane + Waitcnt Arc"}</text>
          <text x="44" y="50" class="kg-svg-code" fill="#38bdf8">#2 buffer_load_b128 (Tile 0)</text>
          <text x="44" y="82" class="kg-svg-code" fill="#f59e0b">#3 s_waitcnt vmcnt(0)  ← 1 mem</text>
          <text x="44" y="114" class="kg-svg-code" fill="#4ade80">#4 v_fma_f32 (算 Tile 0)</text>
          <!-- Curved SVG waitcnt arc -->
          <path d="M 38 46 C 12 46, 12 78, 38 78" fill="none" stroke="#f59e0b" stroke-width="2" marker-end="url(#arrow-amber-c2b)" />
          <circle cx="38" cy="46" r="3" fill="#38bdf8" />

          <!-- Right Timeline -->
          <rect x="290" y="0" width="570" height="24" fill="var(--tl-ruler-bg)" />
          <text x="304" y="16" class="kg-svg-ruler">0 cyc</text>
          <text x="480" y="16" class="kg-svg-ruler">200 cyc</text>
          <text x="660" y="16" class="kg-svg-ruler">400 cyc</text>
          <text x="805" y="16" class="kg-svg-ruler">560 cyc</text>

          <rect x="304" y="42" width="38" height="26" rx="3" fill="#f59e0b" />
          <text x="308" y="59" class="kg-svg-dark">Ld0</text>
          <rect x="342" y="42" width="185" height="26" rx="3" fill="url(#stall-hatch-c2b)" stroke="#ef4444" />
          <text x="372" y="59" class="kg-svg-light">vmcnt(0) 死等 200 cyc</text>
          <rect x="527" y="42" width="90" height="26" rx="3" fill="#22c55e" />
          <text x="546" y="59" class="kg-svg-dark">算 Tile 0</text>
          <rect x="617" y="42" width="38" height="26" rx="3" fill="#f59e0b" />
          <text x="621" y="59" class="kg-svg-dark">Ld1</text>
          <rect x="655" y="42" width="175" height="26" rx="3" fill="url(#stall-hatch-c2b)" stroke="#ef4444" />
          <text x="690" y="59" class="kg-svg-light">再次死等 200 cyc</text>

          <!-- Wave State Bar -->
          <rect x="304" y="74" width="38" height="7" fill="#22c55e" />
          <rect x="342" y="74" width="185" height="7" fill="#ef4444" />
          <rect x="527" y="74" width="90" height="7" fill="#22c55e" />
          <rect x="617" y="74" width="38" height="7" fill="#22c55e" />
          <rect x="655" y="74" width="175" height="7" fill="#ef4444" />
          <text x="304" y="102" class="kg-svg-warn">${isZh ? "↑ 底部 Wave State 出现大片刺眼红条（STALL），两轮循环耗掉 ~560 cyc" : "↑ Wide red STALL segments in Wave State bar; 2 iterations cost ~560 cyc"}</text>
          <text x="304" y="136" class="kg-svg-foot">${isZh ? "点击表格里 s_waitcnt 右侧的「← N mem」，立刻顺着弧线定位到源头 Load 及其源码行！" : "Click the '← N mem' pill on s_waitcnt to jump straight to the culprit load and its Python/HIP source line!"}</text>
        </svg>
      `,
      afterSvg: `
        <svg class="kg-svg" viewBox="0 0 860 132" role="img">
          ${buildSvgDefs("c2a")}
          <rect x="0" y="0" width="860" height="132" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="290" height="132" rx="8" fill="var(--tl-label-bg)" />
          <line x1="290" y1="0" x2="290" y2="132" stroke="var(--tl-divider)" />
          <text x="14" y="20" class="kg-svg-ruler">${isZh ? "开启双缓冲 (num_stages=2)" : "Double-Buffered (num_stages=2)"}</text>
          <text x="14" y="46" class="kg-svg-code" fill="#38bdf8">#2 buffer_load (预取 Tile 1)</text>
          <text x="14" y="72" class="kg-svg-code" fill="#f59e0b">#3 s_waitcnt vmcnt(1) ← 只等 Tile 0</text>
          <text x="14" y="98" class="kg-svg-code" fill="#4ade80">#4 v_fma_f32 (边算 Tile 0 边拉 Tile 1)</text>

          <rect x="290" y="0" width="570" height="24" fill="var(--tl-ruler-bg)" />
          <text x="304" y="16" class="kg-svg-ruler">0 cyc</text>
          <text x="480" y="16" class="kg-svg-ruler">200 cyc</text>
          <text x="660" y="16" class="kg-svg-ruler">400 cyc</text>

          <rect x="304" y="38" width="36" height="26" rx="3" fill="#f59e0b" />
          <text x="308" y="55" class="kg-svg-dark">Ld0</text>
          <rect x="340" y="38" width="36" height="26" rx="3" fill="#f59e0b" />
          <text x="344" y="55" class="kg-svg-dark">Ld1</text>
          <rect x="376" y="38" width="42" height="26" rx="3" fill="url(#stall-hatch-c2a)" stroke="#ef4444" />
          <rect x="418" y="38" width="110" height="26" rx="3" fill="#22c55e" />
          <text x="440" y="55" class="kg-svg-dark">算 Tile 0</text>
          <rect x="528" y="38" width="36" height="26" rx="3" fill="#f59e0b" />
          <text x="532" y="55" class="kg-svg-dark">Ld2</text>
          <rect x="564" y="38" width="110" height="26" rx="3" fill="#22c55e" />
          <text x="588" y="55" class="kg-svg-dark">算 Tile 1</text>

          <rect x="304" y="70" width="72" height="7" fill="#22c55e" />
          <rect x="376" y="70" width="42" height="7" fill="#ef4444" />
          <rect x="418" y="70" width="256" height="7" fill="#22c55e" />
          <text x="304" y="108" class="kg-svg-ok">${isZh ? "✓ 同样完成 2 轮，周期从 560 cyc 压到 ~370 cyc（提速 1.5x），Wave State 几乎全绿！" : "✓ Same 2 tiles finish in ~370 cyc instead of 560 cyc (1.5x faster), Wave State mostly green!"}</text>
        </svg>
      `,
    },
    {
      id: "pipe-bubbles",
      badge: isZh ? "对照本机 BF16 GEMM (WMMA)" : "Matches Local BF16 GEMM (WMMA)",
      title: isZh
        ? "图解 3：Pipe Utilization（管线气泡）— 看懂为什么 GEMM 慢在 LDS 而不是 WMMA 算得慢"
        : "Case 3: Pipe Utilization Bubbles — Spotting When LDS Starves the WMMA Matrix Engine",
      summary: isZh
        ? "点进本机预置的「BF16 GEMM (WMMA)」切换到「Pipe Utilization (管线气泡)」视图：你会看到 LDS 耗时占了 55.4%，而真正的矩阵计算 v_wmma 只占 4.2%！这就是最典型的「计算单元等数据」气泡。"
        : "Switch our pre-captured 'BF16 GEMM (WMMA)' to 'Pipe Utilization': LDS takes 55.4% while MATRIX (v_wmma) is only 4.2%, showing classic bubbles where the matrix unit waits on shared memory.",
      takeaway: isZh
        ? "看图秘诀：在 Pipe Utilization 里，横向扫一眼最上面两条核心算力轨（MATRIX / VALU）。只要它们中间出现大片空白空洞，立刻往下看同一垂直时刻哪条轨道被塞满（通常是 LDS 或 VMEM），那就是卡住供水的瓶颈管线！"
        : "Reading tip: Scan the top compute lanes (MATRIX / VALU). Whenever a wide blank gap appears, look vertically down to see which memory lane (LDS or VMEM) is saturated during that gap.",
      search: "pipe utilization bubble matrix wmma mfma lds ds_load ds_store bank conflict gemm 管线 气泡 矩阵",
      beforeTitle: isZh
        ? "问题态（Before）：MATRIX 轨道断断续续出现大片气泡，下方 LDS 拥堵拖慢供数"
        : "Before (Starved): Wide Empty Bubbles in MATRIX Lane While LDS Lane Is Congested",
      afterTitle: isZh
        ? "健康态（After）：LDS 双缓冲与 Swizzle 消除 Bank 冲突 → MATRIX 轨道几乎连成密实深绿条"
        : "After (Balanced): LDS Double-Buffering + Swizzle -> Dense Continuous MATRIX Execution",
      beforeSvg: `
        <svg class="kg-svg" viewBox="0 0 860 150" role="img">
          <rect x="0" y="0" width="860" height="150" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="860" height="22" rx="8" fill="var(--tl-ruler-bg)" />
          <rect x="0" y="22" width="120" height="128" fill="var(--tl-label-bg)" />
          <line x1="120" y1="0" x2="120" y2="150" stroke="var(--tl-divider)" />
          <text x="10" y="15" class="kg-svg-ruler">HW Pipes</text>
          <text x="10" y="48" class="kg-svg-lbl" fill="#10b981">MATRIX (WMMA)</text>
          <text x="10" y="84" class="kg-svg-lbl" fill="#fb923c">LDS (ds_*)</text>
          <text x="10" y="118" class="kg-svg-lbl" fill="#f59e0b">VMEM (load)</text>

          <!-- MATRIX lane with huge bubbles -->
          <rect x="136" y="34" width="60" height="20" rx="3" fill="#10b981" />
          <rect x="196" y="32" width="190" height="24" rx="4" fill="rgba(239,68,68,0.1)" stroke="#ef4444" stroke-dasharray="5 4" />
          <text x="234" y="48" class="kg-svg-warn">${isZh ? "管线气泡 (WMMA 空等)" : "Bubble (WMMA idle)"}</text>
          <rect x="386" y="34" width="60" height="20" rx="3" fill="#10b981" />
          <rect x="446" y="32" width="190" height="24" rx="4" fill="rgba(239,68,68,0.1)" stroke="#ef4444" stroke-dasharray="5 4" />
          <text x="484" y="48" class="kg-svg-warn">${isZh ? "管线气泡 (WMMA 空等)" : "Bubble (WMMA idle)"}</text>
          <rect x="636" y="34" width="60" height="20" rx="3" fill="#10b981" />

          <!-- LDS saturated during the bubbles! -->
          <rect x="198" y="70" width="184" height="20" rx="3" fill="#fb923c" />
          <text x="225" y="84" class="kg-svg-dark">ds_load / ds_store 拥堵</text>
          <rect x="448" y="70" width="184" height="20" rx="3" fill="#fb923c" />
          <text x="475" y="84" class="kg-svg-dark">ds_load / ds_store 拥堵</text>

          <!-- VMEM -->
          <rect x="136" y="104" width="52" height="18" rx="3" fill="#f59e0b" />
          <rect x="390" y="104" width="52" height="18" rx="3" fill="#f59e0b" />
          <text x="136" y="141" class="kg-svg-foot">${isZh ? "诊断：MATRIX 轨道出现周期性大洞，正下方恰是密集 LDS 橙块 → 应优化 LDS Swizzle / 增大 K-tile 复用比" : "Diagnosis: Periodic gaps in MATRIX align vertically with dense LDS blocks -> optimize LDS swizzle / K-tile reuse"}</text>
        </svg>
      `,
      afterSvg: `
        <svg class="kg-svg" viewBox="0 0 860 142" role="img">
          <rect x="0" y="0" width="860" height="142" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="860" height="22" rx="8" fill="var(--tl-ruler-bg)" />
          <rect x="0" y="22" width="120" height="120" fill="var(--tl-label-bg)" />
          <line x1="120" y1="0" x2="120" y2="142" stroke="var(--tl-divider)" />
          <text x="10" y="15" class="kg-svg-ruler">HW Pipes</text>
          <text x="10" y="48" class="kg-svg-lbl" fill="#10b981">MATRIX (WMMA)</text>
          <text x="10" y="84" class="kg-svg-lbl" fill="#fb923c">LDS (ds_*)</text>
          <text x="10" y="116" class="kg-svg-lbl" fill="#f59e0b">VMEM (load)</text>

          <!-- Continuous MATRIX -->
          ${[0, 1, 2, 3, 4, 5, 6]
            .map((i) => `<rect x="${136 + i * 74}" y="34" width="70" height="20" rx="3" fill="#10b981" />`)
            .join("")}
          <text x="315" y="48" class="kg-svg-dark">v_wmma 连续满载发射（几乎无气泡！）</text>

          <!-- Overlapped LDS & VMEM underneath -->
          ${[0, 1, 2, 3, 4, 5]
            .map((i) => `<rect x="${155 + i * 86}" y="70" width="56" height="18" rx="3" fill="#fb923c" />`)
            .join("")}
          <rect x="136" y="102" width="90" height="16" rx="3" fill="#f59e0b" />
          <rect x="350" y="102" width="90" height="16" rx="3" fill="#f59e0b" />
          <text x="136" y="133" class="kg-svg-ok">${isZh ? "✓ LDS 与 VMEM 和上方的 MATRIX 完全上下重叠执行，矩阵算力管线接近屋顶线！" : "✓ LDS and VMEM overlap completely beneath continuous MATRIX execution!"}</text>
        </svg>
      `,
    },
    {
      id: "global-tail",
      badge: isZh ? "全卡 40 CU 负载均衡" : "Chip-Wide 40-CU Load Balance",
      title: isZh
        ? "图解 4：Global View 尾波效应（Tail Effect）— 为什么 Grid=46 个 Block 反而比 40 个慢一倍？"
        : "Case 4: Global View Tail Effect — Why 46 Blocks on a 40-CU GPU Runs Nearly 2x Slower",
      summary: isZh
        ? "你的 Radeon 8060S (gfx1151) 一共有 40 个 CU。如果一个算子只切出 46 个 Workgroup，第一波 40 个 CU 全满跑完，剩下 6 个 Workgroup 被迫开第二波，导致 34 个 CU 彻底白等半程！"
        : "Your Radeon 8060S (gfx1151) has 40 CUs. Launching 46 workgroups runs 40 in Wave 1 and just 6 in Wave 2—leaving 34 CUs completely idle for the entire second half!",
      takeaway: isZh
        ? "看图秘诀：在时间轴切到「Global View (全局跨 SE/CU)」，直接看顶栏的 Tail % 徽标：Tail < 10% 说明全卡负载均衡极佳；一旦 Tail > 20%，就调小分块增加总 Block 数，或启用 Split-K / Persistent Kernel。"
        : "Reading tip: Open 'Global View' and watch the Tail % badge: <10% is well balanced; >20% calls for smaller tiles, Split-K, or a persistent kernel.",
      search: "global view tail effect wave quantization cu se occupancy split-k 尾波效应 负载均衡",
      beforeTitle: isZh
        ? "问题态（Before）：46 Blocks 跑在 40 CU 上 → 第 2 波仅 6 个 CU 干活，34 个 CU 白等（Tail = 50%）"
        : "Before (Tail Effect): 46 Blocks on 40 CUs -> Wave 2 Uses Only 6 CUs, 34 Sit Idle (Tail = 50%)",
      afterTitle: isZh
        ? "健康态（After）：调小分块 / Split-K 切为 80 Blocks → 两波全满齐头并进（Tail = 1.2%）"
        : "After (Balanced): Smaller Tiles / Split-K -> 80 Blocks Fill All 40 CUs Evenly (Tail = 1.2%)",
      beforeSvg: `
        <svg class="kg-svg" viewBox="0 0 860 156" role="img">
          <rect x="0" y="0" width="860" height="156" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="860" height="22" rx="8" fill="var(--tl-ruler-bg)" />
          <rect x="0" y="22" width="110" height="134" fill="var(--tl-label-bg)" />
          <line x1="110" y1="0" x2="110" y2="156" stroke="var(--tl-divider)" />
          <text x="10" y="15" class="kg-svg-ruler">40 CUs</text>
          <text x="130" y="15" class="kg-svg-ruler">Wave 1 (40 Blocks 满载)</text>
          <text x="480" y="15" class="kg-svg-ruler">Wave 2 (仅剩 6 Blocks 拖尾！)</text>

          ${[0, 1, 2, 3, 4, 5]
            .map((i) => {
              const y = 30 + i * 16;
              const lbl = i === 0 ? "SE0 · CU0" : i === 1 ? "SE0 · CU5" : i === 2 ? "SE0 · CU6" : i === 3 ? "SE0 · CU19" : i === 4 ? "SE1 · CU20" : "SE1 · CU39";
              const hasWave2 = i < 2;
              return `
                <text x="10" y="${y + 10}" class="kg-svg-lbl">${lbl}</text>
                <rect x="126" y="${y}" width="330" height="12" rx="2" fill="#38bdf8" />
                ${hasWave2 ? `<rect x="462" y="${y}" width="330" height="12" rx="2" fill="#34d399" />` : ""}
              `;
            })
            .join("")}

          <rect x="462" y="62" width="330" height="62" rx="5" fill="rgba(239,68,68,0.1)" stroke="#ef4444" stroke-dasharray="5 4" />
          <text x="512" y="96" class="kg-svg-warn">${isZh ? "⚠ 34 个 CU 彻底闲置 (Tail = 50%)" : "⚠ 34 CUs Completely Idle (Tail = 50%)"}</text>
          <text x="126" y="145" class="kg-svg-foot">${isZh ? "虽然只多出 6 个 Block，整体耗时却暴涨 2 倍——这就是典型的 Wave Quantization 尾波效应！" : "Just 6 extra blocks double the total dispatch time — classic Wave Quantization tail effect!"}</text>
        </svg>
      `,
      afterSvg: `
        <svg class="kg-svg" viewBox="0 0 860 132" role="img">
          <rect x="0" y="0" width="860" height="132" rx="8" fill="var(--tl-bg)" />
          <rect x="0" y="0" width="860" height="22" rx="8" fill="var(--tl-ruler-bg)" />
          <rect x="0" y="22" width="110" height="110" fill="var(--tl-label-bg)" />
          <line x1="110" y1="0" x2="110" y2="132" stroke="var(--tl-divider)" />
          <text x="10" y="15" class="kg-svg-ruler">40 CUs</text>
          <text x="130" y="15" class="kg-svg-ruler">Split-K / 细粒度切分：80 Blocks 均摊到 40 CU</text>
          ${[0, 1, 2, 3, 4]
            .map((i) => {
              const y = 30 + i * 16;
              const lbl = i === 0 ? "SE0 · CU0" : i === 1 ? "SE0 · CU10" : i === 2 ? "SE0 · CU19" : i === 3 ? "SE1 · CU20" : "SE1 · CU39";
              return `
                <text x="10" y="${y + 10}" class="kg-svg-lbl">${lbl}</text>
                <rect x="126" y="${y}" width="195" height="12" rx="2" fill="#38bdf8" />
                <rect x="325" y="${y}" width="192" height="12" rx="2" fill="#34d399" />
              `;
            })
            .join("")}
          <line x1="522" y1="26" x2="522" y2="112" stroke="#22c55e" stroke-width="2" stroke-dasharray="4 3" />
          <text x="536" y="72" class="kg-svg-ok">${isZh ? "✓ 全卡齐头并进同时收工 (Tail ≈ 1.2%)" : "✓ All 40 CUs finish together (Tail ≈ 1.2%)"}</text>
          <text x="536" y="92" class="kg-svg-foot">${isZh ? "节省近 40% 墙上耗时！" : "~40% wall-time saved!"}</text>
        </svg>
      `,
    },
  ];
}

function renderVisualSection(isZh) {
  const cases = buildVisualCaseStudies(isZh);
  const title = isZh
    ? "二、4 组真实管线时间轴图解实战（先看图再看术语，一秒看懂！）"
    : "2. 4 Visual Annotated Pipeline Case Studies (See Before vs After!)";
  const sub = isZh
    ? "每一组都对照你在「微架构剖析」里真实看到的画面，支持切换「上下对照 / 问题态 / 健康态」，并可一键跳转打开本机真实采集数据对照验证："
    : "Each diagram mirrors the exact tracks rendered in Kernel Studio. Toggle Before/After or jump straight into your real gfx1151 captures:";

  return `
    <section class="guide-section">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <h2 class="guide-h2">${escapeHtml(title)}</h2>
        <button class="btn btn-primary btn-xs" id="kl-guide-open-lab">${isZh ? "打开本机真实案例实操 →" : "Open Real gfx1151 Captures →"}</button>
      </div>
      <p class="term-desc" style="margin:-4px 0 2px;">${escapeHtml(sub)}</p>
      <div class="kg-cases-stack">
        ${cases
          .map(
            (cs) => `
          <div class="card kg-case-card" data-case-id="${cs.id}" data-search="${escapeHtml(`${cs.title} ${cs.summary} ${cs.takeaway} ${cs.search}`.toLowerCase())}">
            <div class="card-header">
              <div class="row-gap" style="flex-wrap:wrap;">
                <span class="badge badge-green">${escapeHtml(cs.badge)}</span>
                <h3 style="margin:0;">${escapeHtml(cs.title)}</h3>
              </div>
              <div class="kl-lat-toggle">
                <button type="button" class="btn btn-xs btn-primary" data-vg-mode="both">${isZh ? "上下对照" : "Compare"}</button>
                <button type="button" class="btn btn-xs btn-secondary" data-vg-mode="before">${isZh ? "问题态" : "Before"}</button>
                <button type="button" class="btn btn-xs btn-secondary" data-vg-mode="after">${isZh ? "优化后" : "After"}</button>
              </div>
            </div>
            <p class="term-desc" style="margin:0;">${escapeHtml(cs.summary)}</p>
            <div class="kg-svg-pair" data-vg-stage="both">
              <div class="kg-svg-block" data-vg-panel="before">
                <div class="kg-panel-cap kg-cap-bad">${escapeHtml(cs.beforeTitle)}</div>
                ${cs.beforeSvg}
              </div>
              <div class="kg-svg-block" data-vg-panel="after">
                <div class="kg-panel-cap kg-cap-good">${escapeHtml(cs.afterTitle)}</div>
                ${cs.afterSvg}
              </div>
            </div>
            <div class="kg-takeaway">${escapeHtml(cs.takeaway)}</div>
          </div>
        `
          )
          .join("")}
      </div>
    </section>
  `;
}

export async function mountKernelGuideView(container, ctx = {}) {
  const lang = getLang();
  const isZh = lang === "zh";
  const c = CONTENT[lang] || CONTENT.zh;

  container.innerHTML = `
    <div class="view-header">
      <div>
        <h1>${escapeHtml(c.title)}</h1>
        <p class="subtitle">${escapeHtml(c.sub)}</p>
      </div>
      <div class="guide-search-wrap">
        <input id="kl-guide-search" class="guide-search" type="search" placeholder="${escapeHtml(c.search_ph)}" />
      </div>
    </div>

    <section class="guide-section">
      <h2 class="guide-h2">${escapeHtml(c.sec_workflow)}</h2>
      <div class="steps-grid">
        ${c.steps
          .map(
            (s) => `
          <div class="card step-card">
            <div class="step-head">
              <span class="step-num mono">${escapeHtml(s.num)}</span>
              <h3>${escapeHtml(s.title)}</h3>
            </div>
            <p class="term-desc">${escapeHtml(s.desc)}</p>
            ${
              s.code
                ? `<div class="code-box"><pre class="mono">${escapeHtml(s.code)}</pre><button class="btn btn-secondary btn-xs copy-cmd-btn" data-copy="${escapeHtml(s.code)}">${escapeHtml(c.copy_btn)}</button></div>`
                : ""
            }
          </div>
        `
          )
          .join("")}
      </div>
    </section>

    ${renderVisualSection(isZh)}

    <section class="guide-section">
      <h2 class="guide-h2">${escapeHtml(c.sec_views)}</h2>
      <p class="term-desc" style="margin:-4px 0 2px;">${escapeHtml(c.views_intro)}</p>
      <div class="terms-grid">
        ${c.views
          .map(
            (v) => `
          <div class="term-card" data-search="${escapeHtml(`${v.order} ${v.name} ${v.role} ${v.desc}`.toLowerCase())}">
            <div class="term-head">
              <div>
                <span class="term-name mono">${escapeHtml(v.order)}</span>
                <span class="term-cn">${escapeHtml(v.name)}</span>
              </div>
              <span class="badge">${escapeHtml(v.role)}</span>
            </div>
            <p class="term-desc">${escapeHtml(v.desc)}</p>
          </div>
        `
          )
          .join("")}
      </div>
      <div class="card">
        <div class="card-header"><h3>${escapeHtml(c.playbook_title)}</h3></div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${c.playbook.map((p) => `<p class="term-desc" style="color:var(--text-secondary);">${escapeHtml(p)}</p>`).join("")}
        </div>
      </div>
    </section>

    <section class="guide-section">
      <h2 class="guide-h2">${escapeHtml(c.sec_shortcuts)}</h2>
      <div class="shortcuts-grid">
        ${c.shortcuts
          .map(
            (sc) => `
          <div class="shortcut-card" data-search="${escapeHtml(`${sc.keys.join(" ")} ${sc.desc}`.toLowerCase())}">
            <div class="kbd-group">${sc.keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('<span class="muted">+</span>')}</div>
            <span class="shortcut-desc">${escapeHtml(sc.desc)}</span>
          </div>
        `
          )
          .join("")}
      </div>
    </section>

    <section class="guide-section">
      <h2 class="guide-h2">${escapeHtml(c.sec_arch_terms)}</h2>
      <div class="terms-grid">
        ${c.arch_terms.map((item) => renderTermCard(item, c)).join("")}
      </div>
    </section>

    <section class="guide-section">
      <h2 class="guide-h2">${escapeHtml(c.sec_isa_terms)}</h2>
      <div class="terms-grid">
        ${c.isa_terms.map((item) => renderTermCard(item, c)).join("")}
      </div>
    </section>

    <section class="guide-section">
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
                  (row) => `
                <tr data-search="${escapeHtml(row.join(" ").toLowerCase())}">
                  <td><strong>${escapeHtml(row[0])}</strong></td>
                  <td style="color:var(--text-secondary);">${escapeHtml(row[1])}</td>
                  <td style="color:var(--accent);">${escapeHtml(row[2])}</td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  container.querySelectorAll(".copy-cmd-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy || "");
        btn.textContent = c.copied_btn;
        setTimeout(() => {
          btn.textContent = c.copy_btn;
        }, 1600);
      } catch {
        /* ignore */
      }
    });
  });

  container.querySelector("#kl-guide-open-lab")?.addEventListener("click", () => {
    if (ctx.navigate) ctx.navigate("kernel_lab", { klPage: "inspect" });
  });

  container.querySelectorAll(".kg-case-card").forEach((card) => {
    const btns = card.querySelectorAll("[data-vg-mode]");
    const beforePanel = card.querySelector('[data-vg-panel="before"]');
    const afterPanel = card.querySelector('[data-vg-panel="after"]');
    btns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.vgMode;
        btns.forEach((b) => {
          const on = b.dataset.vgMode === mode;
          b.classList.toggle("btn-primary", on);
          b.classList.toggle("btn-secondary", !on);
        });
        if (beforePanel) beforePanel.style.display = mode === "after" ? "none" : "flex";
        if (afterPanel) afterPanel.style.display = mode === "before" ? "none" : "flex";
      });
    });
  });

  const searchInput = container.querySelector("#kl-guide-search");
  searchInput.addEventListener("input", () => {
    const q = searchInput.value.trim().toLowerCase();
    container.querySelectorAll("[data-search]").forEach((el) => {
      const hay = el.dataset.search || "";
      el.style.display = !q || hay.includes(q) ? "" : "none";
    });
  });

  return { destroy() {} };
}
