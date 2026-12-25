# TraceDash

Lightweight GPU performance & serving dashboard with **two decoupled workspaces** — zero engine patches, zero Node.js, zero Docker.

- **Serving Ops (`#serving`)** — Real-time metrics, multi-stage DAG, built-in 60fps Canvas timeline, and A/B Trace Diff with one-step side-by-side kernel lanes for **`vLLM`** and **`vLLM-Omni`** (AR text, streaming Audio/TTS, Diffusion, Realtime).
- **Kernel Studio (`#kernel-lab`)** — Standalone, engine-free single-kernel microarchitecture profiler powered by **`rocprofv3` ATT / PMC** (Compute Unit / Pipe Utilization / Global View timelines, `gfx10+` Hidden Latency, Waitcnt arcs, Source ↔ ISA, Occupancy Limiter, and Kernel A/B Diff).
- **Hardware Telemetry** — AMD ROCm sysfs/KFD/hwmon (VRAM + unified GTT, PPT/edge/SCLK), AMD XDNA NPU, optional NVIDIA NVML, and host memory PSI.
- **Offline-Ready Web UI** — Single Python package (`FastAPI` + `SQLite WAL`), 3 synced themes (`Obsidian` / `Nordic` / `Daylight`), live **中文 / EN** toggle, and built-in visual playbooks.

## Install

```bash
git clone https://github.com/tangzzycc/TraceDash.git
cd TraceDash
uv sync --extra dev          # add `--extra nvidia` on CUDA hosts
uv run tracedash hardware    # verify local GPU / host detection
```

## Quick Start

### 1. Serving Ops (`vLLM` / `vLLM-Omni`)

On AMD ROCm 10+, use `tracedash launch --` so spawned worker processes capture full GPU kernels without modifying vLLM or PyTorch:

```bash
mkdir -p /tmp/tracedash_traces

uv run tracedash launch -- vllm serve /path/to/model --port 8000 \
  --profiler-config '{"profiler":"torch","torch_profiler_dir":"/tmp/tracedash_traces","torch_profiler_use_gzip":true,"torch_profiler_record_shapes":true,"ignore_frontend":true}'
```

Start the dashboard and open `http://127.0.0.1:9000`:

```bash
uv run tracedash serve --host 0.0.0.0 --port 9000 \
  --vllm http://127.0.0.1:8000 \
  --vllm-omni http://127.0.0.1:8091 \
  --profiler-dir /tmp/tracedash_traces
```

### 2. Standalone Kernel Studio (No Inference Server Needed)

Boot directly into `#kernel-lab` to profile Triton / PyTorch / HIP kernels or inspect local `rocprofv3` `ui_output_*` directories zero-copy:

```bash
uv run tracedash kernel-lab --host 0.0.0.0 --port 9000 \
  --att-dir /path/to/rocprofv3_att_dir
```

> Set `TRACEDASH_ROCPROFV3` / `TRACEDASH_KERNEL_PYTHON` if `rocprofv3` or PyTorch live in a separate virtualenv.

## CLI

| Command | Description |
|---|---|
| `tracedash serve` | Start the full dashboard and telemetry collectors (`--vllm`, `--vllm-omni`, `--profiler-dir`, `--auth-token`). |
| `tracedash kernel-lab` | Start standalone **Kernel Studio** with zero inference engines (`--att-dir` repeatable). |
| `tracedash launch -- <cmd>` | Launch a server with the ROCm `mp.spawn` GPU-kernel profiler fix. |
| `tracedash hardware [--json]` | Print detected local accelerators and host memory telemetry. |

Interactive OpenAPI docs are available at `/docs` while the server is running.

## Development

```bash
uv run ruff check src tests
uv run pytest -v
```

## License

Apache-2.0
