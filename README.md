# TraceDash

**TraceDash** is a lightweight, zero-Node, zero-Docker GPU performance engineering dashboard with **two decoupled workspaces** in a single Python package:

1. **Serving Ops Workspace (`#serving`)** — Real-time serving telemetry, multi-stage pipeline DAG monitoring, and on-demand Perfetto-grade kernel timeline profiling for **`vLLM`** and **`vLLM-Omni`** (AR text, streaming TTS/Audio, Diffusion, and Realtime Duplex).
2. **Standalone Kernel Studio (`#kernel-lab`)** — An engine-free, cycle-accurate single-kernel microarchitecture profiler powered by **`rocprofv3` ATT / SQTT + PMC** (inspired by `ROCm/rocprof-compute-viewer`), launchable completely independently via `tracedash kernel-lab`.

- **Zero engine code modifications:** attaches via standard `/metrics`, `/health`, `/v1/chat/completions`, `/v1/audio/speech`, `/v1/images/generations`, `/start_profile`, `/stop_profile`, and OTLP `/v1/traces`.
- **Single-command offline-ready UI:** FastAPI + SQLite WAL + modular vanilla ES-module frontend with vendored **ECharts** and **Maple Mono** fonts, **3 synced themes** (`Obsidian`, `Nordic`, `Daylight`), and live **中文 / English** switching.
- **ROCm `mp.spawn` profiler fix included:** `tracedash launch -- <cmd>` automatically prevents spawned `vLLM` / `vLLM-Omni` workers on ROCm 10+ from dropping GPU kernel events — zero patches to vLLM or PyTorch required.

---

## Architecture

```text
                       ┌────────────────────────────────────────────────────┐
                       │           TraceDash Web UI (0.0.0.0:9000)          │
                       │  Serving Ops (#serving) │ Kernel Studio (#kernel-lab) │
                       │  60fps Canvas Timelines │ Wave/CU/Pipe/Global Canvas  │
                       │  5-Tab Visual Guide Hub │ 3 Themes · 中文 / EN        │
                       └─────────────┬──────────────────────────┬───────────┘
                                     │ REST + WebSocket /ws/stream
                       ┌─────────────▼──────────────────────────▼───────────┐
                       │         FastAPI Server + SQLite WAL Store          │
                       ├─────────────────────────┬──────────────────────────┤
                       │  Serving Engine Plugins │  Standalone Kernel Lab   │
                       │  • engines/vllm         │  • core/kernel_lab       │
                       │  • engines/vllm_omni    │    - ATT/SQTT parser     │
                       │  • Chrome trace + A/B   │    - gfx10+ Hidden Lat   │
                       │  • Local dir scanner    │    - Waitcnt deps & Diff │
                       └──────┬───────────┬──────┴────────────┬─────────────┘
                              │           │                   │
                 ┌────────────▼──┐  ┌─────▼────────┐   ┌──────▼──────────────┐
                 │ vLLM / Omni   │  │ Hardware     │   │ rocprofv3 --att     │
                 │ /metrics      │  │ ROCm sysfs + │   │ + --kernel-trace    │
                 │ /start_profile│  │ KFD + hwmon  │   │ + --pmc (engine-    │
                 │ /v1/* proxy   │  │ XDNA / NVML  │   │ free, local ATT dir)│
                 └───────────────┘  └──────────────┘   └─────────────────────┘
```

---

## Core Capabilities

### 1. Serving Ops Workspace (`#serving`)

- **Standalone `vLLM` Plugin (`engines/vllm/`)**
  - Live `vllm:*` Prometheus scraping with sliding-window counter rates (`tok/s`, `req/s`, Prefix Cache hit %) and linear-interpolated Histogram quantiles (`P50 / P90 / P99`), plus per-request decode speed in **`tok/s`** (`1000 / ITL`).
  - Stage latency breakdown (`Queue / Prefill / Decode / E2E`), KV cache pressure, preemption alerts, Freeze/Resume toggle, and explicit live-freshness / stale / server-down indicators.
- **Multi-Stage Multimodal `vLLM-Omni` Plugin (`engines/vllm_omni/`)**
  - Full `vllm_omni:*` + stage-labeled `vllm:*{stage,replica}` metrics normalization.
  - Interactive **Stage Pipeline DAG** (`Thinker → Talker → Code2Wav` or `TextEnc → DiT → VAE`) with observed **Connector** edges (`TX / In-Flight / RX Decode / Payload MB`).
  - Modality-adaptive panels & SLO alerts: **Audio/TTS** (`AUDIO_TTFP`, `AUDIO_RTF`, `Audio Underrun`, `Continuity OK %`), **Diffusion** (`Preprocess / DiT Denoise Step / VAE`, `Image/s`), and **Realtime** (`Duplex / VAD / Live`).
  - Multimodal diagnostic proxy (`Chat`, `Speech` with `<audio controls>`, `Image` with `<img>` preview) and multi-stage concurrent profiling (`stages=[0, 1]`, nested `trace_rank*.json.gz` resolution, `max_iterations=0` default for downstream stages).
- **Built-in 60fps HiDPI Canvas Timeline & Offline Trace Lab**
  - Native Perfetto-style Canvas viewer ordered `Step Annotations → GPU Stream Main → GPU Stream Aux → Host Sync → PyTorch Operators → GPU Busy/PPT`, with unified `origin_us` (zero idle-gap drift), WCAG-checked slice contrast, search stepping (`Enter` / `Shift+Enter`), `Shift+Drag` Δt ruler, `W/A/S/D/F` shortcuts, `↩ Back View`, and **Copy Full Name**.
  - **CUDA + ROCm Chrome Trace Analyzer:** true GPU busy-union %, true nested per-`(pid, tid)` CPU `self_cpu_ms` + `inclusive_cpu_ms`, kernel implementation **`backend`** attribution (`rocBLAS / Tensile`, `Composable Kernel`, `Triton`, `AOTriton`, `vLLM Custom`, `ROCm Runtime`, `ATen / PyTorch`), and full `all_kernels` **A vs. B Trace Diff** with `count_delta_ms` vs `per_call_delta_ms` decomposition, comparability warnings, and PR Markdown export.
  - **Zero-Copy Local Directory Scanner:** scan any local directory for `.trace.json(.gz)` / `trace_rank*.json(.gz)`, single or batch import without duplicating files, and safe deletion that never unlinks files outside TraceDash's own `imported_traces/` directory.

### 2. Standalone Kernel Studio (`#kernel-lab` · Engine-Free)

Completely decoupled from `vLLM` and `vLLM-Omni` (hides instance pickers and serving alerts; works with zero inference servers running):

- **Three Capture & Import Workflows**
  1. **Python / Triton Playground:** built-in presets (`Triton Vector Add`, `Triton RMSNorm BF16`, `BF16 GEMM WMMA`) + editable script runner executing `rocprofv3 --att --kernel-trace` (+ optional `--pmc`).
  2. **CLI Command Profiler:** profile any local Python / HIP / C++ benchmark command under `rocprofv3 --att`.
  3. **Local ATT Directory Scanner:** zero-copy scan & import any `ui_output_agent_*_dispatch_*` directory (plus sibling `*_results.db` rocpd symbols and `*_counter_collection.csv` PMC files).
- **Cycle-Accurate 3-Mode HiDPI Canvas (`kernel_wave_canvas.js`)**
  - **Compute Unit (`SIMD-Slot`):** per-wave tokens with hatched red **Stall** prefixes, color-coded execution segments, and a bottom 4-state **Wave State** strip (`EXEC / WAIT / STALL / IDLE`).
  - **Pipe Utilization:** aggregates all SIMD waves by hardware execution pipe (`MATRIX`, `VALU`, `VMEM`, `LDS`, `FLAT`, `SALU`, `SMEM`), hiding stalls/IMMED to expose pipeline bubbles (automatically upgrades `v_wmma_*` / `v_mfma_*` to `MATRIX`).
  - **Global View:** chip-wide all-SE / all-CU wave launch timeline reconstructed from `occupancy.json` with **Tail Effect (`Tail %`)** metric.
  - Supports `Shift+Drag` / right-drag **Cycle Ruler (`Δ cycles`)**, `W/A/S/D/F`, `↩ Back View`, and `◀ Iter N ▶` loop iteration stepping.
- **RCV-Grade Microarchitecture Analysis (`core/kernel_lab/analysis.py`)**
  - **`gfx10+` Hidden Latency Analysis:** exact priority interval-union (`WMMA > VALU > VMEM/LDS/FLAT > SALU/SMEM > Others`, including `other_simd_se*.json`) separating **Nonhidden** vs **Hidden** latency across ISA, source heatmaps, hotspot histograms, and flamegraphs.
  - **ISA ↔ Source Split View & SVG Waitcnt Arcs:** RCV mnemonic syntax coloring, label folding, **Top-8 Hotspot ISA Quick-Jump** strip, `Nonhidden / Total / Mean` cost modes, inline **SVG dependency arcs** linking `s_waitcnt` to `buffer_load`/`global_load`/`ds_load`, and `snapshots.json` source code correlation with syntax tinting.
  - **Zoomable Flamegraph, Hotspot Histogram, Occupancy & Wave States:** includes an **RDNA/CDNA Hardware Occupancy Limiter** (`VGPR` vs `LDS` vs `Workgroup` waves/SIMD ceilings) and automated microarchitecture diagnostics (`WAITCNT_STALL`, `MATRIX_PIPE_BALANCE`, `VGPR_OCCUPANCY_LIMIT`).
  - **Custom Derived PMC Formula Engine:** live-evaluate safe expressions (e.g., `VALU_per_wave := SQ_INSTS_VALU / max(SQ_WAVES, 1)`) on collected `--pmc` counters.
  - **Single-Kernel A/B Microarch Diff (`#kernel-lab/diff`):** compare two ATT dispatches side-by-side (`Nonhidden / Total / HW Duration` speedups, per-pipe diverging bar chart, top 20 changed ISA mnemonics, PMC diff, and PR Markdown export).

### 3. Heterogeneous Hardware Telemetry

- **AMD ROCm GPUs / APUs:** zero-fork Linux DRM sysfs + KFD topology (`gfx_arch`, `CU`, `SIMD`, PCI BDF) + `hwmon` sensor labels (`PPT`, `edge`, `sclk`) + VRAM and unified **GTT** memory (3 aligned chart groups: `Compute + SCLK/DPM`, `VRAM/GTT + MemAvailable`, `PPT + edge`).
- **AMD XDNA NPU:** detects `/sys/class/accel/accel*` (`amdxdna`) devices.
- **NVIDIA CUDA GPUs:** optional `pynvml` telemetry (`--extra nvidia`).
- **Active Host Memory Pressure:** evaluates `MemAvailable`, active swap-out deltas, and Linux memory PSI before raising `SWAP_PRESSURE`.

### 4. Built-in 5-Tab Visual Guide & Glossary Hub

Modular interactive documentation accessible from both workspaces with **12 Before/After pixel-accurate HTML/CSS timeline case studies**:
- **LLM Guide (`vLLM`)** · **Omni Guide (`vLLM-Omni`)** · **Single-Kernel Optimization (`Kernel Studio`)** · **Quickstart & Shortcuts** · **Categorized Glossary & Full-Stack Triage Matrix**.

---

## Quick Start

### 1. Install

```bash
git clone https://github.com/tangzzycc/TraceDash.git
cd TraceDash
uv sync --extra dev
# Optional on NVIDIA hosts:
# uv sync --extra nvidia --extra dev
```

Verify local hardware detection:

```bash
uv run tracedash hardware
```

### 2. Serving Mode — Launch `vLLM` / `vLLM-Omni` + TraceDash

On **AMD ROCm 10+ / PyTorch 2.x**, wrap `vllm serve` with **`tracedash launch --`** so spawned `EngineCore` / `StageEngine` workers cleanly record full GPU kernels (automatically unsets C-level `ROCPROFILER_REGISTER_LIBRARY` before `mp.spawn`):

```bash
mkdir -p /tmp/tracedash_traces

# Standalone vLLM
uv run tracedash launch -- vllm serve /path/to/model \
  --host 127.0.0.1 --port 8000 \
  --profiler-config '{"profiler":"torch","torch_profiler_dir":"/tmp/tracedash_traces","torch_profiler_use_gzip":true,"torch_profiler_record_shapes":true,"ignore_frontend":true}'
```

Start TraceDash attaching one or both engines:

```bash
uv run tracedash serve \
  --host 0.0.0.0 --port 9000 \
  --vllm http://127.0.0.1:8000 \
  --vllm-omni http://127.0.0.1:8091 \
  --profiler-dir /tmp/tracedash_traces
```

Open `http://127.0.0.1:9000` (or `http://<LAN-IP>:9000`) in your browser.

### 3. Standalone Kernel Studio Mode (No Inference Server Needed)

Boot directly into `#kernel-lab` without attaching any serving framework:

```bash
uv run tracedash kernel-lab \
  --host 0.0.0.0 --port 9000 \
  --att-dir /path/to/rocprofv3_att_output
```

Optional environment variables for Kernel Studio when `rocprofv3` or PyTorch/Triton live in a separate venv:

```bash
export TRACEDASH_ROCPROFV3=/path/to/venv/bin/rocprofv3
export TRACEDASH_KERNEL_PYTHON=/path/to/venv/bin/python
```

---

## CLI Reference

| Command | Purpose |
|---|---|
| `tracedash serve` | Start the full dashboard & background telemetry collectors (`--host`, `--port`, `--data-dir`, `--vllm`, `--vllm-omni`, `--profiler-dir`, `--metrics-interval`, `--hardware-interval`, `--auth-token`). |
| `tracedash kernel-lab` | Start standalone **Kernel Studio** (`default_workspace=kernel_lab`, repeatable `--att-dir PATH` auto-import, zero inference engines required). |
| `tracedash launch -- <cmd>` | Launch `vllm serve` (or any Python `mp.spawn` server) with the stdlib `sitecustomize.py` ROCm GPU-kernel profiler spawn fix. |
| `tracedash hardware [--json]` | Inspect detected local ROCm / CUDA / XDNA accelerators and host memory telemetry. |

---

## Key API Endpoints

| Group | Endpoints |
|---|---|
| **Instances & Telemetry** | `GET/POST /api/instances`, `PATCH/DELETE /api/instances/{id}`, `GET /api/instances/{id}/metrics`, `GET /api/hardware/devices`, `GET /api/hardware/history`, `WS /ws/stream` |
| **Serving Profiler & Trace Lab** | `POST /api/profiles/run`, `POST /api/profiles/import`, `POST /api/profiles/import-path`, `GET /api/profiles/scan-dirs`, `GET /api/profiles/scan-dir`, `GET /api/profiles/{id}/timeline`, `POST /api/profiles/diff`, `POST /api/instances/{id}/chat/stream`, `POST /api/instances/{id}/omni/diagnose` |
| **Standalone Kernel Studio** | `GET /api/kernel-lab/env`, `GET /api/kernel-lab/captures`, `POST /api/kernel-lab/capture`, `GET /api/kernel-lab/scan-dirs`, `GET /api/kernel-lab/scan-dir`, `POST /api/kernel-lab/import-dir`, `GET /api/kernel-lab/captures/{id}/dispatches/{key}/overview`, `GET /api/kernel-lab/captures/{id}/dispatches/{key}/wave`, `POST /api/kernel-lab/diff` |
| **OTLP Receiver** | `POST /v1/traces`, `GET /api/traces`, `GET /api/traces/{id}` |

---

## Project Structure

```text
src/tracedash/
├── cli.py                       # CLI entrypoints: serve, kernel-lab, launch, hardware
├── config.py                    # Runtime settings & storage paths (~/.tracedash)
├── hooks/
│   └── sitecustomize.py         # Zero-invasive ROCm mp.spawn ROCPROFILER_REGISTER_LIBRARY fix
├── core/
│   ├── models.py                # Pydantic v2 telemetry, artifact & analysis schemas
│   ├── prom_parser.py           # Multi-label Prometheus parser & histogram window quantiles
│   ├── store.py                 # Thread-safe SQLite WAL + in-memory ring buffers
│   ├── hardware/                # rocm_gpu (sysfs/KFD/hwmon), nvidia_gpu, amd_xdna, host (PSI)
│   ├── profiler/                # chrome_trace, timeline, classifier (category+backend), orchestrator
│   └── kernel_lab/              # att_parser, analysis (Hidden Latency/Waitcnt/Occupancy/Diff), runner
├── engines/
│   ├── base.py, registry.py     # Decoupled EngineAdapter + auto-detection registry
│   ├── vllm/                    # Standalone vLLM adapter & metric mappings
│   └── vllm_omni/               # Multi-stage vLLM-Omni adapter, DAG, Audio/Diffusion/Realtime
├── server/
│   ├── app.py                   # FastAPI factory, collectors, alerts, no-store JS/CSS middleware
│   ├── routes.py                # Serving, hardware, profiler, trace dir-scan & WebSocket routes
│   ├── kernel_routes.py         # Standalone /api/kernel-lab/* routes
│   ├── proxy.py, otlp.py        # Multimodal streaming diagnostic proxies & OTLP trace ingest
└── web/
    ├── index.html, css/app.css  # Dual-workspace glass topbar SPA & 3 synced themes
    ├── fonts/, vendor/          # Offline Maple Mono .woff2 & ECharts
    └── js/
        ├── app.js, api.js, charts.js, i18n.js
        ├── timeline.js          # 60fps Perfetto-style GPU/CPU Chrome trace Canvas
        ├── kernel_wave_canvas.js# 60fps CU / Pipe Utilization / Global View cycle Canvas
        └── views/               # vllm_*, omni_*, hardware, trace_lab, kernel_lab, guide*
```

---

## Development & Tests

```bash
uv run ruff check src tests
uv run pytest -v
```

The test suite (`27` unit & API integration tests) covers Prometheus parsing, ROCm/CUDA/XDNA/Host probes, Chrome trace timing/origin/self-CPU/A-B diff regressions, zero-copy directory scanning & safe deletion, `vLLM-Omni` multi-stage plugins, `rocprofv3` ATT/Hidden Latency/Waitcnt/Occupancy Limiter/Kernel A-B Diff, and ES-module import integrity across all frontend JS files.

---

## Roadmap

- **v0.1 (Done):** Core engine-agnostic platform, standalone `vLLM` plugin, hardware telemetry, built-in 60fps Canvas timeline, and Offline Trace Lab + A/B Diff.
- **v0.2 (Done):** Dedicated `vLLM-Omni` multi-stage multimodal plugin (Stage DAG, Connector telemetry, Audio RTF/TTFP/Underrun, Diffusion steps, multi-stage profiling), `tracedash launch` ROCm spawn fix, local directory trace scanner, standalone **Kernel Studio (`tracedash kernel-lab`)** with `rocprofv3` ATT/PMC + Hidden Latency + Waitcnt + Global View + Kernel A/B Diff, and the 5-tab Visual Guide Hub.
- **v0.3 (Planned):** `FastFlowLM` plugin, transparent OpenAI proxy metrics, deeper AMD XDNA NPU telemetry, and `rocprof-compute` / SPM counter alignment.
- **v0.4 (Planned):** `SGLang`, `llama.cpp`, Ascend NPU probe, and remote multi-node `tracedash-agent`.

## License

Apache-2.0
