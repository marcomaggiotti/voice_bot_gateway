"""The temperature sensor of a sentinel, read from Azure Cosmos DB.

The Pi (repo sentinel_sensor_gear, sentinel/temperature_agent.py) writes one document for every five
minutes, in its own partition. A sensor that also measures humidity or air pressure adds them:

    {"type": "temperature", "ts": 1766000100, "sensor": "bme280", "temperature": 21.4,
     "temperature_min": 21.3, "temperature_max": 21.6, "humidity": 45.2, "pressure": 1013.2}

°C, % and hPa.
"""

from __future__ import annotations

import math
import time
from typing import Callable

import httpx

from app.tools.air import query

FIELDS = "c.ts, c.sensor, c.temperature, c.temperature_min, c.temperature_max, c.humidity, c.pressure"
QUANTITIES = ("temperature", "humidity", "pressure")
PERIOD = 300
MAX_POINTS = 360
CACHE_SECONDS = 60
MAX_CACHED = 12


class Temperatures:
    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self._cache: dict[tuple[str, int], tuple[float, list[dict]]] = {}

    async def view(self, http: httpx.AsyncClient, settings, hours: int) -> dict:
        until = int(self.clock())
        since = until - hours * 3600
        rows = [r for r in await self._rows(http, settings, hours, since) if r.get("temperature") is not None]
        return {"device_id": settings.air_device_id, "hours": hours, "since": since, "until": until,
                "latest": rows[-1] if rows else None, "summary": {q: _summary(rows, q) for q in QUANTITIES},
                "points": _points(rows, hours)}

    async def _rows(self, http: httpx.AsyncClient, settings, hours: int, since: int) -> list[dict]:
        key, now = (settings.air_device_id, hours), self.clock()
        hit = self._cache.get(key)
        if hit and now - hit[0] < CACHE_SECONDS:
            return hit[1]
        rows = await query(
            http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container,
            settings.air_device_id, f"SELECT {FIELDS} FROM c WHERE c.type = 'temperature' AND c.ts >= @since",
            [{"name": "@since", "value": since}])
        self._cache[key] = now, sorted(rows, key=lambda r: r["ts"])
        if len(self._cache) > MAX_CACHED:
            del self._cache[min(self._cache, key=lambda k: self._cache[k][0])]
        return self._cache[key][1]


def _summary(rows: list[dict], quantity: str) -> dict | None:
    known = [r for r in rows if r.get(quantity) is not None]
    if not known:
        return None
    return {"avg": round(sum(r[quantity] for r in known) / len(known), 1),
            "min": min(r.get(f"{quantity}_min", r[quantity]) for r in known),
            "max": max(r.get(f"{quantity}_max", r[quantity]) for r in known)}


def _points(rows: list[dict], hours: int) -> list[dict]:
    """The averages of equal periods, as many as a chart can show."""
    step = max(PERIOD, math.ceil(hours * 3600 / MAX_POINTS / PERIOD) * PERIOD)
    groups: dict[int, list[dict]] = {}
    for r in rows:
        groups.setdefault(r["ts"] // step * step, []).append(r)
    return [{"ts": ts, **{q: (_summary(group, q) or {}).get("avg") for q in QUANTITIES}}
            for ts, group in sorted(groups.items())]
