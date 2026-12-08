"""Air quality readings from the Raspberry Pi's SDS011, read from Azure Cosmos DB.

The Pi (repo sentinel_sensor_gear) writes one document per minute into the container
COSMOS_CONTAINER, partition key /deviceId:

    {"deviceId": "sentinel-pi", "type": "air", "ts": 1765200000,
     "pm25": 7.4, "pm10": 12.1, "pm25_max": 8.0, "pm10_max": 13.5, "samples": 58}

This module queries them with the Cosmos DB REST API, so the gateway needs no Azure SDK.
Use the account's *read-only* key here.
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
    partition_key: str, sql: str, parameters: list[dict], timeout: float = 20.0,
) -> list[dict]:
    """Run a query inside one partition, following continuation pages."""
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
            "x-ms-documentdb-partitionkey": json.dumps([partition_key]),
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


async def air_since(http: httpx.AsyncClient, settings, since_ts: int) -> list[dict]:
    rows = await query(
        http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database,
        settings.cosmos_container, settings.air_device_id,
        f"SELECT {FIELDS} FROM c WHERE c.type = 'air' AND c.ts >= @since",
        [{"name": "@since", "value": since_ts}],
    )
    return sorted(rows, key=lambda r: r["ts"])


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
