"""Registry and auto-detection router for engine adapters."""

from __future__ import annotations

import httpx

from tracedash.engines.base import EngineAdapter


class EngineRegistry:
    """Stores engine adapters and resolves the best match for a server URL."""

    def __init__(self) -> None:
        self._adapters: dict[str, EngineAdapter] = {}

    def register(self, adapter: EngineAdapter) -> None:
        self._adapters[adapter.engine_type] = adapter

    def get(self, engine_type: str) -> EngineAdapter | None:
        return self._adapters.get(engine_type)

    def list_types(self) -> list[str]:
        return sorted(self._adapters.keys())

    async def detect(self, base_url: str, client: httpx.AsyncClient) -> EngineAdapter | None:
        best_score = 0.0
        best_adapter: EngineAdapter | None = None
        for adapter in self._adapters.values():
            try:
                score = await adapter.detect(base_url.rstrip("/"), client)
            except Exception:
                score = 0.0
            if score > best_score:
                best_score = score
                best_adapter = adapter
        return best_adapter


def default_registry() -> EngineRegistry:
    from tracedash.engines.vllm.adapter import VLLMEngineAdapter
    from tracedash.engines.vllm_omni.adapter import VLLMOmniEngineAdapter

    registry = EngineRegistry()
    registry.register(VLLMEngineAdapter())
    registry.register(VLLMOmniEngineAdapter())
    return registry
