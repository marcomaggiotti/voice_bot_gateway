"""Retrieval from the qdrant-manager service (POST /api/search)."""

from __future__ import annotations

import time
from typing import Any

import httpx

_last_warm = 0.0


async def search(
    client: httpx.AsyncClient,
    base_url: str,
    collection: str,
    query: str,
    limit: int = 5,
    timeout: float = 45.0,
) -> dict[str, Any]:
    """Hybrid search one collection; returns compact passages for the model."""
    try:
        resp = await client.post(
            f"{base_url.rstrip('/')}/api/search",
            params={"collection": collection},
            json={"query": query, "limit": limit, "mode": "hybrid"},
            timeout=timeout,
        )
    except httpx.HTTPError as exc:
        return {"error": f"knowledge base unreachable: {type(exc).__name__}", "passages": []}
    if resp.status_code == 404:
        return {"error": f"collection {collection!r} does not exist", "passages": []}
    if resp.status_code >= 400:
        return {"error": f"knowledge base returned HTTP {resp.status_code}", "passages": []}

    passages = []
    for hit in resp.json().get("hits", []):
        payload = hit.get("payload") or {}
        passages.append(
            {
                "score": round(float(hit.get("score", 0.0)), 3),
                "title": payload.get("title") or payload.get("document_id"),
                "text": payload.get("text", ""),
            }
        )
    return {"collection": collection, "passages": passages}


async def warm(client: httpx.AsyncClient, base_url: str, every: float = 240.0) -> None:
    """Nudge a sleeping free-tier qdrant-manager awake while audio is transcribed."""
    global _last_warm
    now = time.monotonic()
    if now - _last_warm < every:
        return
    _last_warm = now
    try:
        await client.get(f"{base_url.rstrip('/')}/api/health", timeout=60.0)
    except httpx.HTTPError:
        pass
