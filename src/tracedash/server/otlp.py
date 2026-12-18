"""Lightweight OTLP/HTTP JSON trace receiver (/v1/traces)."""

from __future__ import annotations

from typing import Any

from tracedash.core.models import OtlpSpanRecord


def _extract_attr_value(val_obj: dict[str, Any]) -> Any:
    if not isinstance(val_obj, dict):
        return val_obj
    for key in ("stringValue", "intValue", "doubleValue", "boolValue"):
        if key in val_obj:
            return val_obj[key]
    if "arrayValue" in val_obj:
        vals = val_obj["arrayValue"].get("values", [])
        return [_extract_attr_value(v) for v in vals]
    return val_obj


def _parse_attrs(raw_attrs: list[dict[str, Any]] | None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for item in raw_attrs or []:
        k = item.get("key")
        if k:
            out[str(k)] = _extract_attr_value(item.get("value", {}))
    return out


def parse_otlp_json_payload(payload: dict[str, Any]) -> list[OtlpSpanRecord]:
    """Extract normalized OtlpSpanRecords from OTLP/HTTP JSON trace exports."""
    records: list[OtlpSpanRecord] = []
    for res_span in payload.get("resourceSpans", []):
        res_attrs = _parse_attrs(res_span.get("resource", {}).get("attributes"))
        service_name = str(res_attrs.get("service.name", ""))
        for scope_span in res_span.get("scopeSpans", []):
            for span in scope_span.get("spans", []):
                start_ns = int(span.get("startTimeUnixNano", 0) or 0)
                end_ns = int(span.get("endTimeUnixNano", start_ns) or start_ns)
                attrs = _parse_attrs(span.get("attributes"))
                req_id = str(
                    attrs.get("gen_ai.request.id")
                    or attrs.get("request_id")
                    or attrs.get("vllm.request_id")
                    or attrs.get("http.request.header.x_request_id")
                    or ""
                )
                records.append(
                    OtlpSpanRecord(
                        trace_id=str(span.get("traceId", "")),
                        span_id=str(span.get("spanId", "")),
                        parent_span_id=str(span.get("parentSpanId", "")),
                        request_id=req_id,
                        service_name=service_name,
                        name=str(span.get("name", "")),
                        start_ns=start_ns,
                        end_ns=end_ns,
                        duration_ms=round(max(0, end_ns - start_ns) / 1e6, 3),
                        attrs=attrs,
                    )
                )
    return records
