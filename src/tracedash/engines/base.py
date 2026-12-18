"""Engine adapter protocol enabling independent plugins for vLLM, vLLM-Omni, FastFlowLM, etc."""

from __future__ import annotations

from typing import Any, Protocol

import httpx
from pydantic import BaseModel

from tracedash.core.models import (
    EngineCapabilities,
    HealthStatus,
    InstanceConfig,
    NormalizedMetrics,
)


class ProfileTriggerParams(BaseModel):
    profile_prefix: str
    delay_iterations: int = 0
    max_iterations: int = 0
    stages: list[int] | None = None
    profiler_kwargs: dict[str, Any] | None = None


class EngineAdapter(Protocol):
    engine_type: str

    async def detect(self, base_url: str, client: httpx.AsyncClient) -> float: ...

    def capabilities(self) -> EngineCapabilities: ...

    async def health(self, instance: InstanceConfig, client: httpx.AsyncClient) -> HealthStatus: ...

    async def scrape_metrics(
        self, instance: InstanceConfig, client: httpx.AsyncClient
    ) -> NormalizedMetrics: ...

    async def start_profile(
        self,
        instance: InstanceConfig,
        client: httpx.AsyncClient,
        params: ProfileTriggerParams,
    ) -> dict[str, Any]: ...

    async def stop_profile(
        self,
        instance: InstanceConfig,
        client: httpx.AsyncClient,
        params: ProfileTriggerParams | None = None,
    ) -> dict[str, Any]: ...
