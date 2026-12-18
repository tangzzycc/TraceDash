# TraceDash

**TraceDash** is a lightweight, engine-agnostic sidecar dashboard that unifies **serving operations monitoring**, **heterogeneous hardware telemetry**, and **on-demand per-request operator / GPU kernel profiling**.

- **Zero engine code modifications:** attaches via standard `/metrics`, `/health`, `/v1/chat/completions`, `/start_profile`, `/stop_profile`, and OTLP `/v1/traces`.
- **Zero Node/Docker dependency:** ships as a single Python package (`tracedash serve`) backed by FastAPI, SQLite WAL, and an offline-ready modular web UI with vendored ECharts.
- **Engine plugin architecture:** `vLLM` (v0.1) is strictly decoupled via `EngineAdapter` + `EngineCapabilities`, with clean extension slots for `vLLM-Omni` (v0.2), `FastFlowLM` (v0.3), and `SGLang` / `llama.cpp`.

## Features (v0.1 — Standalone vLLM Focus)

1. **vLLM Serving Operations Dashboard**
   - Live scraping of `vllm:*` Prometheus metrics with sliding-window counter rates (`tok/s`, `req/s`, prefix cache hit rate) and linear-interpolated Histogram quantiles (P50 / P90 / P99).
   - Native stage latency breakdown: Queue vs. Prefill vs. Decode vs. E2E, synchronized on the same time axis as GPU utilization and KV cache pressure.
2. **Heterogeneous Hardware Telemetry**
   - **AMD ROCm GPUs / APUs:** zero-fork Linux DRM sysfs + optional `amdsmi` metadata, tracking compute %, VRAM, unified **GTT**, power, temperature, and DPM clocks.
   - **AMD XDNA NPU:** detects `/sys/class/accel/accel*` (`amdxdna`) devices.
   - **NVIDIA CUDA GPUs:** optional `pynvml` telemetry.
   - **Host Memory & Swap Alerts:** flags unified-memory swap oversubscription automatically.
3. **On-Demand Request & Kernel Profiler**
   - Serialized `start_profile(profile_prefix=...) -> streaming request -> stop_profile` workflow with Isolated (idle-only) and Live Window modes, `try...finally` safety cleanup, and automatic GPU worker trace selection.
   - **CUDA + ROCm HIP Chrome Trace Analyzer:** computes true GPU Busy/Idle union %, 10ms active density buckets, 8-category kernel breakdown (GEMM, Attention, Convolution, Triton Custom, Norm/Elementwise, Copy/Memset, Collective Comm), PyTorch operator attribution, and Top GPU Idle Bubbles with CPU stack/sync attribution.
   - One-click **Open in Perfetto** (`ui.perfetto.dev` `postMessage`) and **Offline Trace Lab** with **A vs. B Trace Diff** + PR Markdown table export.

## Quick Start

### 1. Install

```bash
cd ~/TraceDash
uv sync --extra dev
# Optional on NVIDIA hosts:
# uv sync --extra nvidia --extra dev
```

Verify local hardware detection:

```bash
uv run tracedash hardware
```

### 2. Start a `vLLM` Server (with On-Demand Torch Profiler)

```bash
mkdir -p /tmp/tracedash_traces
vllm serve /path/to/model \
  --host 127.0.0.1 --port 8000 \
  --profiler-config '{"profiler":"torch","torch_profiler_dir":"/tmp/tracedash_traces","torch_profiler_use_gzip":true,"torch_profiler_record_shapes":true,"torch_profiler_with_stack":true}'
```

### 3. Start `TraceDash`

```bash
uv run tracedash serve --port 9000 \
  --vllm http://127.0.0.1:8000 \
  --profiler-dir /tmp/tracedash_traces
```

Open `http://127.0.0.1:9000` in your browser.

## Development & Tests

```bash
uv run ruff check src tests
uv run pytest -v
```

## Roadmap

- **v0.1 (Current):** Core engine-agnostic platform + standalone `vLLM` plugin + CUDA/ROCm Chrome trace analyzer & A/B Trace Lab.
- **v0.2:** Dedicated `vLLM-Omni` plugin (multi-stage topology, connector transfer telemetry, audio RTF/continuity SLOs, diffusion steps, per-stage profiling).
- **v0.3:** `FastFlowLM` plugin + transparent OpenAI proxy metrics + deeper AMD XDNA NPU telemetry.
- **v0.4:** `SGLang`, `llama.cpp`, Ascend NPU probe, and remote multi-node `tracedash-agent`.
