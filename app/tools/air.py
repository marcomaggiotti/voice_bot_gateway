"""Air quality readings from the Raspberry Pi's SDS011, read from Azure Cosmos DB.

The Pi (repo sentinel_sensor_gear) writes one document per minute into the container
COSMOS_CONTAINER, partition key /deviceId:

    {"deviceId": "sentinel-pi", "type": "air", "ts": 1765200000,
     "pm25": 7.4, "pm10": 12.1, "pm25_max": 8.0, "pm10_max": 13.5, "samples": 58}

This module queries them with the Cosmos DB REST API, so the gateway needs no Azure SDK.
Reading needs only the account's read-only key; `upsert_doc` (requests from the dashboard to
the Pi) needs the read-write key.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import math
import time
from email.utils import formatdate
from urllib.parse import quote

import httpx

API_VERSION = "2018-12-31"
FIELDS = "c.ts, c.pm25, c.pm10, c.pm25_max, c.pm10_max, c.samples"


def auth_header(key: str, verb: str, resource_type: str, resource_link: str, date: str) -> str:
    """Cosmos DB master-key signature, see learn.microsoft.com/rest/api/cosmos-db/access-control-on-cosmosdb-resources"""
    text = f"{verb.lower()}\n{resource_type.lower()}\n{resource_link}\n{date.lower()}\n\n"
    sig = base64.b64encode(hmac.new(base64.b64decode(key), text.encode(), hashlib.sha256).digest()).decode()
    return quote(f"type=master&ver=1.0&sig={sig}", safe="")


async def query(
    http: httpx.AsyncClient, endpoint: str, key: str, database: str, container: str,
    partition_key: str | None, sql: str, parameters: list[dict], timeout: float = 20.0,
) -> list[dict]:
    """Run a query inside one partition, following continuation pages. Without a partition key it
    covers all devices; Cosmos DB then only takes plain filters (no ORDER BY, no COUNT)."""
    link = f"dbs/{database}/colls/{container}"
    url = f"{endpoint.rstrip('/')}/{link}/docs"
    out: list[dict] = []
    continuation = None
    for _ in range(100):  # 100 pages x 1000 items is far more than 31 days of minutes
        date = formatdate(usegmt=True)
        headers = {
            "Authorization": auth_header(key, "post", "docs", link, date),
            "x-ms-date": date,
            "x-ms-version": API_VERSION,
            "x-ms-documentdb-isquery": "True",
            **({"x-ms-documentdb-query-enablecrosspartition": "True"} if partition_key is None
               else {"x-ms-documentdb-partitionkey": json.dumps([partition_key])}),
            "x-ms-max-item-count": "1000",
            "Content-Type": "application/query+json",
        }
        if continuation:
            headers["x-ms-continuation"] = continuation
        resp = await http.post(url, json={"query": sql, "parameters": parameters}, headers=headers, timeout=timeout)
        resp.raise_for_status()
        out.extend(resp.json().get("Documents", []))
        continuation = resp.headers.get("x-ms-continuation")
        if not continuation:
            break
    return out


def _doc_headers(key: str, verb: str, link: str, partition_key: str) -> dict[str, str]:
    date = formatdate(usegmt=True)
    return {
        "Authorization": auth_header(key, verb, "docs", link, date),
        "x-ms-date": date,
        "x-ms-version": API_VERSION,
        "x-ms-documentdb-partitionkey": json.dumps([partition_key]),
    }


async def read_doc(http: httpx.AsyncClient, settings, doc_id: str, timeout: float = 20.0) -> dict | None:
    """Point read of one document of the Pi's partition (1 RU); None if it does not exist."""
    link = f"dbs/{settings.cosmos_database}/colls/{settings.cosmos_container}/docs/{doc_id}"
    resp = await http.get(f"{settings.cosmos_endpoint.rstrip('/')}/{link}", timeout=timeout,
                          headers=_doc_headers(settings.cosmos_key, "get", link, settings.air_device_id))
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.json()


async def upsert_doc(http: httpx.AsyncClient, settings, doc: dict, timeout: float = 20.0) -> dict:
    """Create or replace a document in the Pi's partition (needs the read-write key)."""
    link = f"dbs/{settings.cosmos_database}/colls/{settings.cosmos_container}"
    headers = _doc_headers(settings.cosmos_key, "post", link, settings.air_device_id)
    headers["x-ms-documentdb-is-upsert"] = "True"
    doc = {**doc, "deviceId": settings.air_device_id}
    resp = await http.post(f"{settings.cosmos_endpoint.rstrip('/')}/{link}/docs", json=doc, headers=headers,
                           timeout=timeout)
    resp.raise_for_status()
    return resp.json()


async def air_between(http: httpx.AsyncClient, settings, since_ts: int, until_ts: int | None = None) -> list[dict]:
    sql = f"SELECT {FIELDS} FROM c WHERE c.type = 'air' AND c.ts >= @since"
    params = [{"name": "@since", "value": since_ts}]
    if until_ts is not None:
        sql += " AND c.ts <= @until"
        params.append({"name": "@until", "value": until_ts})
    rows = await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database,
                       settings.cosmos_container, settings.air_device_id, sql, params)
    return sorted(rows, key=lambda r: r["ts"])


async def air_since(http: httpx.AsyncClient, settings, since_ts: int) -> list[dict]:
    return await air_between(http, settings, since_ts)


# -------------------------------------------------------------- chart data
# Same shape as the Pi's local web app (sentinel/series.py), so one chart page serves both.


def downsample(rows: list[dict], since_ts: int, until_ts: int, max_points: int = 360) -> list[dict]:
    if not rows:
        return []
    step = max(60, math.ceil(max(1, until_ts - since_ts) / max_points / 60) * 60)
    buckets: dict[int, list[dict]] = {}
    for r in rows:
        if r.get("pm25") is None or r.get("pm10") is None:
            continue
        buckets.setdefault(int(r["ts"]) // step * step, []).append(r)
    return [
        {
            "ts": ts,
            "pm25": round(sum(r["pm25"] for r in g) / len(g), 1),
            "pm10": round(sum(r["pm10"] for r in g) / len(g), 1),
            "pm25_max": max(r.get("pm25_max") or r["pm25"] for r in g),
            "pm10_max": max(r.get("pm10_max") or r["pm10"] for r in g),
        }
        for ts, g in sorted(buckets.items())
    ]


def durations(rows: list[dict]) -> list[float]:
    """Seconds each reading stands for: the gap to the next one, capped at twice the usual gap so
    the Pi being offline does not count. Rows must be sorted by time."""
    gaps = [b["ts"] - a["ts"] for a, b in zip(rows, rows[1:]) if b["ts"] > a["ts"]]
    usual = sorted(gaps)[len(gaps) // 2] if gaps else 60
    usual = min(max(usual, 10), 3600)
    out = [min(max(b["ts"] - a["ts"], 0), 2 * usual) for a, b in zip(rows, rows[1:])]
    return out + [usual] if rows else []


def value_filter(rows: list[dict], metric: str, low: float | None, high: float | None, limit: int = 500) -> dict:
    """The readings whose `metric` is within [low, high], newest first, and how long that lasted."""
    seconds = durations(rows)
    hits = [(r, d) for r, d in zip(rows, seconds)
            if r.get(metric) is not None and (low is None or r[metric] >= low) and (high is None or r[metric] <= high)]
    total = sum(seconds)
    matched = sum(d for _, d in hits)
    return {
        "metric": metric,
        "min": low,
        "max": high,
        "count": len(hits),
        "minutes": round(matched / 60),
        "share": round(100 * matched / total, 1) if total else 0.0,
        "rows": [r for r, _ in reversed(hits[-limit:])],
        "truncated": len(hits) > limit,
    }


def payload(rows: list[dict], since_ts: int, until_ts: int, device_id: str, hours: float) -> dict:
    summary = {}
    for key in ("pm25", "pm10"):
        values = [r[key] for r in rows if r.get(key) is not None]
        summary[key] = {"avg": round(sum(values) / len(values), 1), "max": max(values)} if values else None
    return {
        "device_id": device_id,
        "hours": hours,
        "since": since_ts,
        "until": until_ts,
        "count": len(rows),
        "latest": max(rows, key=lambda r: r["ts"]) if rows else None,
        "summary": summary,
        "points": downsample(rows, since_ts, until_ts),
    }


def now() -> int:
    return int(time.time())
