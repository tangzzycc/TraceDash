"""Semantic classification rules for CUDA and ROCm GPU kernels."""

from __future__ import annotations

import re

KERNEL_CATEGORIES: tuple[str, ...] = (
    "LoRA",
    "GEMM / MatMul",
    "MoE",
    "Attention",
    "Hyper Connection",
    "Convolution",
    "Triton Custom",
    "Norm & Elementwise",
    "Memory Copy / Memset",
    "Collective Comm",
    "Other",
)

_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    # Fused graph kernels embed the names of neighbouring ops; match them first.
    ("Norm & Elementwise", re.compile(r"^triton_(red|poi|per)_fused", re.I)),
    ("LoRA", re.compile(r"^_?(rdna_|fused_moe_|prepare_uniform_)?lora_", re.I)),
    ("MoE", re.compile(r"(^|::)_?(moe_w4a8|moe_q4|moe_gptq|fused_moe)|moe::", re.I)),
    ("Hyper Connection", re.compile(r"^_?(hc_|grouped_gemma_rmsnorm)", re.I)),
    ("Attention", re.compile(r"_qsa_|topKPerRow|rdna_decode_attn|fused_recurrent_gated|_gdn_mtp_update", re.I)),
    (
        "Collective Comm",
        re.compile(r"nccl|rccl|all_?reduce|all_?gather|reduce_?scatter|broadcast_kernel", re.I),
    ),
    (
        "Memory Copy / Memset",
        re.compile(
            r"^(memcpy|memset)|hipmemcpy|cudamemcpy|rocclr_copybuffer|rocclr_fillbuffer|"
            r"copybuffer|fillbuffer|copy_kernel|cat_?kernel|index_select|"
            r"scatter_?kernel|gather_?kernel|scatter_states|gather_initial_states|"
            r"compute_slot_mappings|transpose_?kernel|contiguous|fill_?kernel",
            re.I,
        ),
    ),
    (
        "Attention",
        re.compile(
            r"flash_?attn|fmha|attn_fwd|attn_bwd|sdpa|paged_?attention|aotriton.*attn|"
            r"fused_attention|xformers|flashinfer|mla_|short_kv|gdn_.*attn|"
            r"gdn_chunked|gated_delta_rule|chunk_gated_delta|unified_attention|"
            r"rdna::(decode|prefill)|^attn_fwd",
            re.I,
        ),
    ),
    (
        "Convolution",
        re.compile(
            r"miopen|cudnn.*conv|naive_conv|implicitgemm|conv1d|conv2d|conv3d|"
            r"conv_transpose|ck::tensor_operation.*conv|im2col|col2im|winograd|"
            r"post_conv",
            re.I,
        ),
    ),
    (
        "GEMM / MatMul",
        re.compile(
            r"cijk_|rocblas|cublas|cutlass|gemm(?!a)|gemv|matmul|wvsplitk|wmma|mfma|"
            r"bmm_|addmm|w4a16|marlin|awq|gptq|fp8_scaled_mm|ck::tensor_operation.*gemm",
            re.I,
        ),
    ),
    (
        "Triton Custom",
        re.compile(
            r"triton_|_triton_|fused_snake|codec_nucleus|update_cnn_cache|"
            r"fused_qkv|fused_residual|rotary_embedding|reshape_and_cache|silu_and_mul|"
            r"act_and_mul|rms_norm_kernel|fused_add_rms_norm|^_fwd_kernel",
            re.I,
        ),
    ),
    (
        "Norm & Elementwise",
        re.compile(
            r"elementwise|vectorized_elementwise|unrolled_elementwise|layer_?norm|"
            r"rms_?norm|group_?norm|batch_?norm|softmax|topk|radix_?sort|bitonic|"
            r"silu|gelu|relu|mish|tanh|sigmoid|reduce_kernel|argmax|multinomial|"
            r"gumbel_sample",
            re.I,
        ),
    ),
)


_BACKEND_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("Triton", re.compile(r"triton_|_triton_|^_fwd_kernel", re.I)),
    ("AOTriton", re.compile(r"aotriton", re.I)),
    ("Composable Kernel", re.compile(r"ck::tensor_operation|_ZN2ck\d+", re.I)),
    ("rocBLAS / Tensile", re.compile(r"cijk_|rocblas|hipblas", re.I)),
    ("cuBLAS / CUTLASS", re.compile(r"cublas|cutlass|nvjet", re.I)),
    ("MIOpen / cuDNN", re.compile(r"miopen|cudnn", re.I)),
    ("RCCL / NCCL", re.compile(r"rccl|nccl", re.I)),
    (
        "vLLM Custom",
        re.compile(
            r"wvsplitk|vllm|rdna35_|_gemma_|paged_?attention|gated_delta_rule|reshape_and_cache",
            re.I,
        ),
    ),
    ("ROCm Runtime", re.compile(r"rocclr|hipmemcpy|hipmemset", re.I)),
    ("ATen / PyTorch", re.compile(r"at::native::|c10::", re.I)),
)


def classify_backend(name: str, cat: str = "") -> str:
    """Identify the kernel implementation backend independently from semantic category."""
    if cat.lower() in ("gpu_memcpy", "gpu_memset"):
        return "Runtime Copy"
    for label, pattern in _BACKEND_RULES:
        if pattern.search(name):
            return label
    return "Other"


def classify_kernel(name: str, cat: str = "") -> str:
    """Classify a raw GPU kernel or memcpy/memset event into a high-level category."""
    cat_low = cat.lower()
    if cat_low in ("gpu_memcpy", "gpu_memset"):
        return "Memory Copy / Memset"
    for category, pattern in _RULES:
        if pattern.search(name):
            return category
    return "Other"
