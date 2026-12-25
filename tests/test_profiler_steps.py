"""Step extraction from serving traces."""

import gzip
import json
from unittest import mock

import tracedash.core.profiler.steps as steps_mod
from tracedash.core.profiler.classifier import classify_kernel
from tracedash.core.profiler.steps import (
    align_queue_clocks,
    drop_stray_records,
    extract_steps,
    representative_step,
)


def _trace(tmp_path, offset: float):
    """Five decode steps; the two middle kernels of each run on the late queue."""
    events, corr = [], 0
    for step in range(5):
        t0 = 1000.0 + step * 20_000.0
        events.append(
            {
                "cat": "user_annotation",
                "name": "execute_context_0(0)_generation_1(1)",
                "ts": t0,
                "dur": 500.0,
            }
        )
        names = (
            "_gather_block_tables_kernel.kd",
            "_rdna_lora_shrink_decode_kernel.kd",
            "wvSplitK_hf_sml_",
            "_post_update_kernel.kd",
        )
        for i, name in enumerate(names):
            corr += 1
            args = {"correlation": corr}
            start = t0 + 1000.0 + i * 100.0 + (offset if i in (1, 2) else 0.0)
            launch = {"cat": "cuda_runtime", "name": "hipLaunchKernel", "ts": t0 + i, "dur": 1.0}
            events.append({**launch, "args": args})
            events.append({"cat": "kernel", "name": name, "ts": start, "dur": 50.0, "args": args})
    path = tmp_path / "t.json.gz"
    with gzip.open(path, "wt") as fh:
        json.dump({"traceEvents": events}, fh)
    return path


def test_steps_follow_launch_not_gpu_time(tmp_path):
    # The late queue lands nine steps away on the GPU timeline.
    steps = extract_steps(_trace(tmp_path, offset=190_000.0))
    assert [s["kernels"] for s in steps] == [4] * 5
    assert all(s["span_us"] == 350.0 for s in steps)
    assert steps[2]["categories"]["LoRA"]["n"] == 1


def test_no_correction_without_backward_jumps(tmp_path):
    steps = extract_steps(_trace(tmp_path, offset=0.0))
    assert all(s["clock_offset_us"] == 0.0 and s["span_us"] == 350.0 for s in steps)
    # A genuine long wait only moves forward.
    waits = [[float(i * 300_000), 10.0, "k", "kernel", i, float(i)] for i in range(6)]
    assert align_queue_clocks(waits) == 0.0


def test_representative_step_reports_available_kinds(tmp_path):
    step = representative_step(_trace(tmp_path, offset=0.0))
    assert step["label"] == "Decode × 1" and step["sampled_steps"] == 5
    assert step["kernel_events"][0][0] == 0.0


def test_lora_category_ignores_fused_graph_names():
    assert classify_kernel("_lora_expand_kernel.kd") == "LoRA"
    assert classify_kernel("triton_red_fused_lora_shrink_apply_rms_norm_slice_0.kd") == (
        "Norm & Elementwise"
    )


def test_fragments_and_stray_kernels_do_not_mislead():
    def step(start, n, span):
        return {
            "label": "Decode × 1",
            "kind": "decode",
            "kernels": n,
            "span_us": span,
            "kernel_events": [(start, 1.0, "k", "Other")] * n,
        }

    # Dropped records: fragments of 4 kernels repeat more often than any full size.
    steps = [step(i * 100.0, 4, 5.0) for i in range(5)]
    steps += [step(500.0 + i * 100.0, 1000 + i, 90.0) for i in range(4)]
    steps.append(step(900.0, 1001, 5000.0))
    with mock.patch.object(steps_mod, "_cached_steps", return_value=steps):
        pick = representative_step(__file__)
    assert pick["kernels"] >= 1000
    assert max(q[1] for q in pick["sequence"]) <= 90.0


def test_drop_stray_records_only_removes_the_odd_graph_kernel():
    """A replay loses its misplaced record; a queue on a late clock stays."""
    replay = [[i * 100.0, 90.0, "k", "kernel", 1, 0.0] for i in range(200)]
    late_queue = [
        [(300_000.0 if i % 2 else 0.0) + i * 100.0, 90.0, "k", "kernel", 2, 0.0] for i in range(200)
    ]
    raw = [*replay, [900_000.0, 90.0, "stray", "kernel", 1, 0.0], *late_queue]
    assert drop_stray_records(raw) == 1
    assert len(raw) == 400
    assert all(item[2] == "k" for item in raw)


def test_representative_step_exposes_host_launches(tmp_path):
    step = representative_step(_trace(tmp_path, offset=0.0))
    assert [e[2] for e in step["launch_events"]] == ["hipLaunchKernel"] * 4
    assert step["launch_events"][0][0] == 0.0 and step["launch_span_us"] == 4.0


def test_hybrid_moe_kernels_get_their_own_categories():
    assert classify_kernel("(anonymous namespace)::moe_w4a8_gate_up_kernel(int)") == "MoE"
    assert classify_kernel("_hc_combine_norm_kernel.kd") == "Hyper Connection"
    assert classify_kernel("_qsa_sparse_paged_gqa_splitk_kernel.kd") == "Attention"
