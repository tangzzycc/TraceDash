"""Unit tests for SQLite WAL store, ring buffer, and heterogeneous hardware probes."""

from __future__ import annotations

from pathlib import Path

from tracedash.core.hardware.amd_xdna import AMDXDNAProbe
from tracedash.core.hardware.base import HardwareCollector
from tracedash.core.hardware.host import HostProbe
from tracedash.core.hardware.rocm_gpu import ROCmGPUProbe
from tracedash.core.models import (
    AcceleratorSample,
    EngineCapabilities,
    InstanceConfig,
    NormalizedMetrics,
    OtlpSpanRecord,
    ProfileRunRecord,
)
from tracedash.core.store import TelemetryStore


def test_sqlite_store_roundtrip(tmp_path: Path) -> None:
    store = TelemetryStore(tmp_path / "td.db", ring_capacity=4, retention_hours=1)
    inst = InstanceConfig(
        id="vllm-1",
        name="Local vLLM",
        engine_type="vllm",
        base_url="http://127.0.0.1:8000",
        profiler_dir="/tmp/traces",
        capabilities=EngineCapabilities(
            has_prometheus_metrics=True,
            supports_online_profiling=True,
        ),
        created_at_ms=1_000,
    )
    store.upsert_instance(inst)
    listed = store.list_instances()
    assert len(listed) == 1
    assert listed[0].id == "vllm-1"
    assert listed[0].capabilities.supports_online_profiling is True

    for i in range(6):
        ts = 10_000 + i * 1_000
        store.record_hardware(
            [
                AcceleratorSample(
                    timestamp_ms=ts,
                    device_id="rocm:0",
                    vendor="amd",
                    kind="gpu",
                    name="Test GPU",
                    util_compute_pct=float(i * 10),
                    mem_used_bytes=1024 * i,
                    mem_total_bytes=1024 * 10,
                    gtt_used_bytes=2048 * i,
                    gtt_total_bytes=2048 * 10,
                    power_w=55.5,
                    temp_c=61.0,
                )
            ]
        )
        store.record_metrics(
            NormalizedMetrics(
                timestamp_ms=ts,
                instance_id="vllm-1",
                engine_type="vllm",
                values={"gen_tok_s": 50.0 + i, "running_reqs": float(i)},
            )
        )

    latest_hw = store.latest_hardware()
    assert len(latest_hw) == 1
    assert latest_hw[0].util_compute_pct == 50.0

    hw_rows = store.query_hardware(from_ms=12_000, to_ms=15_000, device_id="rocm:0")
    assert [r.timestamp_ms for r in hw_rows] == [12_000, 13_000, 14_000, 15_000]

    series = store.query_metrics("vllm-1", from_ms=12_000, keys=["gen_tok_s"])
    assert list(series.keys()) == ["gen_tok_s"]
    assert len(series["gen_tok_s"]) == 4
    assert series["gen_tok_s"][-1] == (15_000, 55.0)

    rec = ProfileRunRecord(
        profile_id="prof_1",
        instance_id="vllm-1",
        request_id="req_1",
        mode="isolated",
        status="completed",
        started_ms=20_000,
        finished_ms=21_500,
        prompt_preview="Hello world",
        trace_files=["/tmp/traces/td_prof_1_rank-0.pt.trace.json.gz"],
    )
    store.save_profile_run(rec)
    loaded = store.get_profile_run("prof_1")
    assert loaded is not None
    assert loaded.trace_files == ["/tmp/traces/td_prof_1_rank-0.pt.trace.json.gz"]

    store.save_otlp_spans(
        [
            OtlpSpanRecord(
                trace_id="t1",
                span_id="s1",
                request_id="req_1",
                service_name="vllm",
                name="llm_request",
                start_ns=1_000_000_000,
                end_ns=1_250_000_000,
                duration_ms=250.0,
            )
        ]
    )
    spans = store.get_trace_spans("req_1")
    assert len(spans) == 1
    assert spans[0].duration_ms == 250.0

    store.prune_expired(now_ms=10_000 + 2 * 3600 * 1000)
    assert store.query_metrics("vllm-1", from_ms=0) == {}
    assert store.delete_instance("vllm-1") is True
    store.close()


def test_rocm_probe_reads_mock_sysfs(tmp_path: Path) -> None:
    dev = tmp_path / "card1" / "device"
    hwmon = dev / "hwmon" / "hwmon5"
    hwmon.mkdir(parents=True)
    (dev / "vendor").write_text("0x1002\n")
    (dev / "gpu_busy_percent").write_text("78\n")
    (dev / "mem_info_vram_used").write_text(str(2 * 1024**3))
    (dev / "mem_info_vram_total").write_text(str(4 * 1024**3))
    (dev / "mem_info_gtt_used").write_text(str(30 * 1024**3))
    (dev / "mem_info_gtt_total").write_text(str(96 * 1024**3))
    (dev / "pp_dpm_sclk").write_text("0: 800Mhz\n1: 2500Mhz *\n")
    (dev / "pp_dpm_mclk").write_text("0: 1000Mhz *\n")
    (hwmon / "temp1_input").write_text("64500\n")
    (hwmon / "power1_average").write_text("72500000\n")

    probe = ROCmGPUProbe(drm_root=tmp_path)
    assert probe.is_available() is True
    samples = probe.sample(ts_ms=12345)
    assert len(samples) == 1
    s = samples[0]
    assert s.device_id == "rocm:0"
    assert s.util_compute_pct == 78.0
    assert s.gtt_used_bytes == 30 * 1024**3
    assert s.clock_mhz == 2500
    assert s.mem_clock_mhz == 1000
    assert s.temp_c == 64.5
    assert s.power_w == 72.5
    assert s.extra["unified_used_bytes"] == 32 * 1024**3


def test_amd_xdna_probe_reads_mock_accel(tmp_path: Path) -> None:
    driver_dir = tmp_path / "drivers" / "amdxdna"
    driver_dir.mkdir(parents=True)
    dev = tmp_path / "accel0" / "device"
    dev.mkdir(parents=True)
    (dev / "driver").symlink_to(driver_dir)
    (dev / "fw_version").write_text("1.5.5.391\n")
    (dev / "power_state").write_text("D0\n")

    probe = AMDXDNAProbe(accel_root=tmp_path)
    assert probe.is_available() is True
    samples = probe.sample(ts_ms=999)
    assert len(samples) == 1
    assert samples[0].device_id == "xdna:0"
    assert samples[0].kind == "npu"
    assert samples[0].extra["fw_version"] == "1.5.5.391"
    assert samples[0].extra["active"] is True


def test_host_probe_and_collector() -> None:
    collector = HardwareCollector(probes=[HostProbe()])
    samples = collector.sample_all(ts_ms=5000)
    assert len(samples) == 1
    assert samples[0].device_id == "host:0"
    assert (samples[0].mem_total_bytes or 0) > 0
