"""Streaming OpenAI-compatible diagnostic proxy with per-token TTFT/ITL instrumentation."""

from __future__ import annotations

import base64
import io
import json
import secrets
import time
import wave
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx

from tracedash.core.models import RequestTimingSummary


def _make_traceparent() -> tuple[str, str]:
    trace_id = secrets.token_hex(16)
    span_id = secrets.token_hex(8)
    return trace_id, f"00-{trace_id}-{span_id}-01"


async def run_streaming_chat(
    *,
    base_url: str,
    client: httpx.AsyncClient,
    request_id: str,
    model: str,
    messages: list[dict[str, Any]],
    max_tokens: int = 128,
    temperature: float = 0.0,
    seed: int | None = 42,
    extra_body: dict[str, Any] | None = None,
    on_token: Callable[[str, float], None] | None = None,
) -> RequestTimingSummary:
    """Execute a streaming /v1/chat/completions call and return exact client-side timing stats."""
    prompt_preview = ""
    for msg in reversed(messages):
        if msg.get("role") == "user":
            content = msg.get("content", "")
            prompt_preview = content if isinstance(content, str) else json.dumps(content)
            break

    body: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    if seed is not None:
        body["seed"] = seed
    if extra_body:
        body.update(extra_body)

    _, traceparent = _make_traceparent()
    headers = {
        "X-Request-Id": request_id,
        "traceparent": traceparent,
        "Content-Type": "application/json",
    }

    t_start = time.perf_counter()
    first_token_t: float | None = None
    prev_token_t: float | None = None
    itl_ms: list[float] = []
    chunk_timestamps_ms: list[int] = []
    pieces: list[str] = []
    chunk_count = 0
    prompt_tokens: int | None = None
    completion_tokens: int | None = None

    async with client.stream(
        "POST",
        f"{base_url.rstrip('/')}/v1/chat/completions",
        json=body,
        headers=headers,
        timeout=httpx.Timeout(connect=10.0, read=300.0, write=30.0, pool=10.0),
    ) as resp:
        if resp.status_code != 200:
            err_body = (await resp.aread()).decode("utf-8", errors="replace")[:500]
            raise RuntimeError(f"Upstream HTTP {resp.status_code}: {err_body}")

        async for raw_line in resp.aiter_lines():
            line = raw_line.strip()
            if not line or not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if data_str == "[DONE]":
                break
            try:
                chunk = json.loads(data_str)
            except json.JSONDecodeError:
                continue

            usage = chunk.get("usage")
            if isinstance(usage, dict):
                if usage.get("prompt_tokens") is not None:
                    prompt_tokens = int(usage["prompt_tokens"])
                if usage.get("completion_tokens") is not None:
                    completion_tokens = int(usage["completion_tokens"])

            choices = chunk.get("choices") or []
            if not choices:
                continue
            delta = choices[0].get("delta") or {}
            text_part = delta.get("content") or delta.get("reasoning_content") or ""
            if not text_part:
                continue

            now = time.perf_counter()
            now_ms = int(time.time() * 1000)
            chunk_timestamps_ms.append(now_ms)
            chunk_count += 1
            pieces.append(text_part)
            if first_token_t is None:
                first_token_t = now
                delta_ms = (now - t_start) * 1000.0
            else:
                delta_ms = (now - (prev_token_t or now)) * 1000.0
                itl_ms.append(round(delta_ms, 2))
            prev_token_t = now
            if on_token is not None:
                on_token(text_part, round(delta_ms, 2))

    e2e_ms = (time.perf_counter() - t_start) * 1000.0
    ttft_ms = round((first_token_t - t_start) * 1000.0, 2) if first_token_t is not None else None
    out_tokens = completion_tokens if completion_tokens is not None else chunk_count
    decode_s = (
        max(1e-6, (time.perf_counter() - first_token_t))
        if first_token_t is not None
        else e2e_ms / 1000.0
    )
    tok_per_s = round(out_tokens / decode_s, 2) if out_tokens > 0 and decode_s > 0 else None

    return RequestTimingSummary(
        request_id=request_id,
        model=model,
        prompt_preview=prompt_preview[:200],
        output_text="".join(pieces),
        ttft_ms=ttft_ms,
        e2e_ms=round(e2e_ms, 2),
        output_tokens=out_tokens,
        prompt_tokens=prompt_tokens,
        tok_per_s=tok_per_s,
        itl_ms=itl_ms,
        chunk_timestamps_ms=chunk_timestamps_ms,
    )


async def run_speech_request(
    *,
    base_url: str,
    client: httpx.AsyncClient,
    request_id: str,
    model: str,
    text: str,
    voice: str = "Vivian",
    response_format: str = "wav",
    sample_rate: int = 24000,
) -> RequestTimingSummary:
    """Call /v1/audio/speech on vLLM-Omni and measure Audio TTFP, duration, and RTF."""
    _, traceparent = _make_traceparent()
    headers = {
        "X-Request-Id": request_id,
        "traceparent": traceparent,
        "Content-Type": "application/json",
    }
    body: dict[str, Any] = {
        "model": model,
        "input": text,
        "voice": voice,
        "response_format": response_format,
    }
    t_start = time.perf_counter()
    first_chunk_t: float | None = None
    buf = bytearray()
    chunk_timestamps_ms: list[int] = []

    async with client.stream(
        "POST",
        f"{base_url.rstrip('/')}/v1/audio/speech",
        json=body,
        headers=headers,
        timeout=httpx.Timeout(connect=10.0, read=300.0, write=30.0, pool=10.0),
    ) as resp:
        if resp.status_code != 200:
            err_body = (await resp.aread()).decode("utf-8", errors="replace")[:500]
            raise RuntimeError(f"Upstream HTTP {resp.status_code}: {err_body}")
        content_type = resp.headers.get("content-type", f"audio/{response_format}")
        async for chunk in resp.aiter_bytes():
            if not chunk:
                continue
            if first_chunk_t is None:
                first_chunk_t = time.perf_counter()
            chunk_timestamps_ms.append(int(time.time() * 1000))
            buf.extend(chunk)

    e2e_s = max(1e-6, time.perf_counter() - t_start)
    ttfp_ms = round((first_chunk_t - t_start) * 1000.0, 2) if first_chunk_t is not None else None
    raw = bytes(buf)
    audio_dur_s: float | None = None
    if response_format == "wav" and len(raw) > 44:
        try:
            with wave.open(io.BytesIO(raw), "rb") as wf:
                if wf.getframerate() > 0:
                    audio_dur_s = round(wf.getnframes() / wf.getframerate(), 3)
        except Exception:
            audio_dur_s = None
    elif response_format == "pcm" and len(raw) > 0:
        audio_dur_s = round(len(raw) / (sample_rate * 2), 3)

    audio_rtf = round(e2e_s / audio_dur_s, 3) if audio_dur_s and audio_dur_s > 0 else None
    media_b64 = base64.b64encode(raw).decode("ascii") if 0 < len(raw) <= 4 * 1024 * 1024 else None
    mime = "audio/wav" if response_format == "wav" else content_type.split(";")[0]

    return RequestTimingSummary(
        request_id=request_id,
        model=model,
        prompt_preview=text[:200],
        ttft_ms=ttfp_ms,
        e2e_ms=round(e2e_s * 1000.0, 2),
        modality="audio",
        audio_bytes=len(raw),
        audio_duration_s=audio_dur_s,
        audio_rtf=audio_rtf,
        media_mime=mime if media_b64 else None,
        media_base64=media_b64,
        chunk_timestamps_ms=chunk_timestamps_ms,
    )


async def run_image_request(
    *,
    base_url: str,
    client: httpx.AsyncClient,
    request_id: str,
    model: str,
    prompt: str,
    size: str = "512x512",
    num_inference_steps: int | None = None,
) -> RequestTimingSummary:
    """Call /v1/images/generations on vLLM-Omni and return generation latency + preview."""
    _, traceparent = _make_traceparent()
    headers = {
        "X-Request-Id": request_id,
        "traceparent": traceparent,
        "Content-Type": "application/json",
    }
    body: dict[str, Any] = {
        "model": model,
        "prompt": prompt,
        "size": size,
        "response_format": "b64_json",
    }
    if num_inference_steps is not None and num_inference_steps > 0:
        body["num_inference_steps"] = num_inference_steps

    t_start = time.perf_counter()
    resp = await client.post(
        f"{base_url.rstrip('/')}/v1/images/generations",
        json=body,
        headers=headers,
        timeout=httpx.Timeout(connect=10.0, read=600.0, write=30.0, pool=10.0),
    )
    if resp.status_code != 200:
        raise RuntimeError(f"Upstream HTTP {resp.status_code}: {resp.text[:500]}")
    e2e_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
    payload = resp.json()
    data_list = payload.get("data") or []
    b64_img = data_list[0].get("b64_json") if data_list and isinstance(data_list[0], dict) else None
    if b64_img and len(b64_img) > 6 * 1024 * 1024:
        b64_img = None

    return RequestTimingSummary(
        request_id=request_id,
        model=model,
        prompt_preview=prompt[:200],
        ttft_ms=e2e_ms,
        e2e_ms=e2e_ms,
        modality="image",
        media_mime="image/png" if b64_img else None,
        media_base64=b64_img,
    )


async def sse_chat_generator(
    *,
    base_url: str,
    client: httpx.AsyncClient,
    request_id: str,
    model: str,
    messages: list[dict[str, Any]],
    max_tokens: int = 128,
    temperature: float = 0.0,
    seed: int | None = 42,
    extra_body: dict[str, Any] | None = None,
) -> AsyncIterator[str]:
    """Yield SSE events (`token`, `summary`, `error`) for the interactive browser playground."""
    import asyncio

    queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()

    def _on_token(text: str, delta_ms: float) -> None:
        queue.put_nowait(("token", {"text": text, "delta_ms": delta_ms}))

    async def _runner() -> None:
        try:
            summary = await run_streaming_chat(
                base_url=base_url,
                client=client,
                request_id=request_id,
                model=model,
                messages=messages,
                max_tokens=max_tokens,
                temperature=temperature,
                seed=seed,
                extra_body=extra_body,
                on_token=_on_token,
            )
            await queue.put(("summary", summary.model_dump()))
        except Exception as exc:
            await queue.put(("error", {"message": str(exc)}))
        finally:
            await queue.put(("done", None))

    task = asyncio.create_task(_runner())
    try:
        while True:
            event_type, payload = await queue.get()
            if event_type == "done":
                break
            yield f"event: {event_type}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
    finally:
        if not task.done():
            task.cancel()
