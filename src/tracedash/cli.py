"""Command-line entry point for TraceDash."""

from __future__ import annotations

import argparse
from pathlib import Path

from tracedash import __version__
from tracedash.config import InitialInstanceSpec, Settings


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="tracedash",
        description="Unified serving ops and low-level operator/GPU profiling dashboard.",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    serve = sub.add_parser("serve", help="Start the TraceDash web dashboard and collector.")
    serve.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    serve.add_argument("--port", type=int, default=9000, help="Bind port (default: 9000)")
    serve.add_argument(
        "--data-dir",
        type=Path,
        default=Path.home() / ".tracedash",
        help="Directory for SQLite database and imported traces",
    )
    serve.add_argument(
        "--vllm",
        action="append",
        default=[],
        metavar="URL",
        help="Register a standalone vLLM server URL on startup (repeatable)",
    )
    serve.add_argument(
        "--vllm-omni",
        action="append",
        default=[],
        metavar="URL",
        help="Register a vLLM-Omni multi-stage server URL on startup (repeatable)",
    )
    serve.add_argument(
        "--profiler-dir",
        default="",
        help="Default torch_profiler_dir bound to initial --vllm instances",
    )
    serve.add_argument(
        "--metrics-interval",
        type=float,
        default=1.0,
        help="Prometheus scrape interval in seconds (default: 1.0)",
    )
    serve.add_argument(
        "--hardware-interval",
        type=float,
        default=0.5,
        help="Hardware telemetry interval in seconds (default: 0.5)",
    )
    serve.add_argument(
        "--auth-token",
        default=None,
        help="Optional Bearer token protecting mutating/profile endpoints",
    )

    hw = sub.add_parser("hardware", help="Inspect detected local accelerators and host telemetry.")
    hw.add_argument("--json", action="store_true", dest="as_json", help="Print JSON output")

    launch = sub.add_parser(
        "launch",
        help="Launch an inference server with ROCm GPU-kernel profiler spawn fix.",
    )
    launch.add_argument(
        "cmd",
        nargs=argparse.REMAINDER,
        help="Command to execute (prefix with --, e.g. tracedash launch -- vllm serve ...)",
    )

    kl = sub.add_parser(
        "kernel-lab",
        help="Start standalone Single-Kernel Microarch Profiler (Kernel Studio, engine-free).",
    )
    kl.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    kl.add_argument("--port", type=int, default=9000, help="Bind port (default: 9000)")
    kl.add_argument(
        "--data-dir",
        type=Path,
        default=Path.home() / ".tracedash",
        help="Directory for SQLite database and captured ATT traces",
    )
    kl.add_argument(
        "--att-dir",
        action="append",
        default=[],
        metavar="PATH",
        help="Auto-import an existing rocprofv3 ui_output_* ATT directory on startup (repeatable)",
    )
    kl.add_argument(
        "--auth-token",
        default=None,
        help="Optional Bearer token protecting mutating endpoints",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "hardware":
        import json

        from tracedash.core.hardware import HardwareCollector

        collector = HardwareCollector()
        samples = collector.sample_all()
        if args.as_json:
            print(json.dumps([s.model_dump() for s in samples], indent=2))
        else:
            for s in samples:
                mem_gb = (s.mem_used_bytes or 0) / 1024**3
                tot_gb = (s.mem_total_bytes or 0) / 1024**3
                gtt_str = ""
                if s.gtt_total_bytes:
                    gtt_str = (
                        f" gtt={(s.gtt_used_bytes or 0) / 1024**3:.2f}/"
                        f"{s.gtt_total_bytes / 1024**3:.2f}GiB"
                    )
                util = f"{s.util_compute_pct:.1f}%" if s.util_compute_pct is not None else "n/a"
                pwr = f" {s.power_w:.1f}W" if s.power_w is not None else ""
                temp = f" {s.temp_c:.1f}C" if s.temp_c is not None else ""
                print(
                    f"[{s.device_id}] {s.name} ({s.vendor}/{s.kind}) "
                    f"util={util} mem={mem_gb:.2f}/{tot_gb:.2f}GiB{gtt_str}{pwr}{temp}"
                )
        return 0

    if args.command == "serve":
        import uvicorn

        from tracedash.server.app import create_app

        initials = [
            InitialInstanceSpec(
                url=url.rstrip("/"),
                engine_type="vllm",
                profiler_dir=args.profiler_dir,
            )
            for url in args.vllm
        ] + [
            InitialInstanceSpec(
                url=url.rstrip("/"),
                engine_type="vllm_omni",
                profiler_dir=args.profiler_dir,
            )
            for url in args.vllm_omni
        ]
        settings = Settings(
            host=args.host,
            port=args.port,
            data_dir=args.data_dir,
            hardware_interval_s=args.hardware_interval,
            metrics_interval_s=args.metrics_interval,
            auth_token=args.auth_token,
            initial_instances=initials,
        )
        app = create_app(settings)
        uvicorn.run(app, host=settings.host, port=settings.port)
        return 0

    if args.command == "kernel-lab":
        import uvicorn

        from tracedash.server.app import create_app

        settings = Settings(
            host=args.host,
            port=args.port,
            data_dir=args.data_dir,
            auth_token=args.auth_token,
            default_workspace="kernel_lab",
            initial_att_dirs=list(args.att_dir),
        )
        app = create_app(settings)
        uvicorn.run(app, host=settings.host, port=settings.port)
        return 0

    if args.command == "launch":
        import os

        cmd = list(args.cmd)
        if cmd and cmd[0] == "--":
            cmd = cmd[1:]
        if not cmd:
            parser.error("Provide a command after 'tracedash launch --', e.g. vllm serve ...")

        hooks_dir = str(Path(__file__).resolve().parent / "hooks")
        env = os.environ.copy()
        prev_pp = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = f"{hooks_dir}{os.pathsep}{prev_pp}" if prev_pp else hooks_dir
        env["TRACEDASH_ROCM_SPAWN_FIX"] = "1"
        os.execvpe(cmd[0], cmd, env)
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
