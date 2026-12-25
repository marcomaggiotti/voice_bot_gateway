"""The knowledge base in the qdrant-manager service: retrieval for the assistant (POST /api/search),
and browsing what is stored for the dashboard."""

from __future__ import annotations

import time
from typing import Any

import httpx

_last_warm = 0.0


def key_header(api_key: str) -> dict[str, str]:
    return {"X-API-Key": api_key} if api_key else {}


class KnowledgeError(Exception):
    """What went wrong, in words for the dashboard."""


async def _call(client: httpx.AsyncClient, settings, method: str, path: str, **kwargs) -> dict:
    try:
        resp = await client.request(method, f"{settings.qdrant_manager_url.rstrip('/')}/api{path}",
                                    headers=key_header(settings.qdrant_manager_api_key),
                                    timeout=settings.qdrant_timeout, **kwargs)
    except httpx.HTTPError as exc:
        raise KnowledgeError(f"qdrant-manager is not answering ({type(exc).__name__}). "
                             "If it was asleep, try again in a minute.") from exc
    if resp.status_code == 401:
        raise KnowledgeError("qdrant-manager wants its key: QDRANT_MANAGER_API_KEY on the gateway must be "
                             "the same as its QM_API_KEY.")
    if resp.status_code == 404:
        raise KnowledgeError("qdrant-manager does not have that (any more).")
    if resp.status_code >= 400:
        raise KnowledgeError(f"qdrant-manager answered with error {resp.status_code}.")
    return resp.json()


async def collections(client: httpx.AsyncClient, settings) -> dict:
    return await _call(client, settings, "GET", "/collections", params={"with_stats": "true"})


async def documents(client: httpx.AsyncClient, settings, collection: str) -> list[dict]:
    answer = await _call(client, settings, "GET", "/documents", params={"collection": collection})
    return [{"id": d["document_id"], "title": d.get("title") or d.get("source_name") or d["document_id"],
             "chunks": d.get("chunk_count", 0)} for d in answer.get("documents", [])]


def _entry(point: dict) -> dict:
    p = point.get("payload") or {}
    known = {"title", "text", "document_id", "source_name", "category", "tags", "embedding_model", "chunk_ordinal"}
    return {
        "id": point["id"], "score": point.get("score") or None, "title": p.get("title") or p.get("document_id") or "",
        "text": p.get("text") or "", "document_id": p.get("document_id"), "source": p.get("source_name") or None,
        "category": p.get("category") or None, "tags": p.get("tags") or [], "model": p.get("embedding_model"),
        "position": p.get("chunk_ordinal"), "other": {k: v for k, v in p.items() if k not in known},
    }


async def browse(client: httpx.AsyncClient, settings, collection: str, *, words: str = "", document: str = "",
                 offset: str | None = None, limit: int = 20) -> dict:
    """One page of the stored entries, optionally only those with these words or of one document."""
    params = {"collection": collection, "limit": limit, "q": words}
    if document:
        params["document_id"] = document
    if offset:
        params["offset"] = offset
    answer = await _call(client, settings, "GET", "/points", params=params)
    return {"entries": [_entry(p) for p in answer.get("points", [])], "next": answer.get("next_offset")}


async def by_meaning(client: httpx.AsyncClient, settings, collection: str, text: str, document: str = "",
                     limit: int = 20) -> dict:
    """The entries closest to `text`, the way the assistant finds them."""
    body: dict[str, Any] = {"query": text, "limit": limit, "mode": "hybrid"}
    if document:
        body["filters"] = {"document_ids": [document]}
    answer = await _call(client, settings, "POST", "/search", params={"collection": collection}, json=body)
    return {"entries": [_entry(p) for p in answer.get("hits", [])], "next": None}


async def entry(client: httpx.AsyncClient, settings, collection: str, entry_id: str) -> dict:
    """One entry with its embedding: the numbers the search compares."""
    point = await _call(client, settings, "GET", f"/points/{entry_id}", params={"collection": collection})
    return {**_entry(point), "vector": point.get("vector") or []}


async def search(
    client: httpx.AsyncClient,
    base_url: str,
    collection: str,
    query: str,
    limit: int = 5,
    timeout: float = 45.0,
    api_key: str = "",
) -> dict[str, Any]:
    """Hybrid search one collection; returns compact passages for the model."""
    try:
        resp = await client.post(
            f"{base_url.rstrip('/')}/api/search",
            params={"collection": collection},
            json={"query": query, "limit": limit, "mode": "hybrid"},
            headers=key_header(api_key),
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
