"""What an agent of a sentinel measured in the last hours, read from Azure Cosmos DB: one document for
every five minutes, in the partition of the device."""

from __future__ import annotations

import math
import time
from typing import Callable

import httpx

from app.tools.air import query

PERIOD = 300
MAX_POINTS = 360
CACHE_SECONDS = 60
MAX_CACHED = 12


class History:
    """The documents of one type. They are read again after a minute."""

    type: str
    fields: str

    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self._cache: dict[tuple[str, int], tuple[float, list[dict]]] = {}

    def period(self, hours: int) -> tuple[int, int]:
        until = int(self.clock())
        return until - hours * 3600, until

    async def rows(self, http: httpx.AsyncClient, settings, hours: int) -> list[dict]:
        """Those of the last hours, the oldest first."""
        key, now = (settings.air_device_id, hours), self.clock()
        hit = self._cache.get(key)
        if hit and now - hit[0] < CACHE_SECONDS:
            return hit[1]
        rows = await query(
            http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container,
            settings.air_device_id, f"SELECT {self.fields} FROM c WHERE c.type = '{self.type}' AND c.ts >= @since",
            [{"name": "@since", "value": self.period(hours)[0]}])
        self._cache[key] = now, sorted(rows, key=lambda r: r["ts"])
        if len(self._cache) > MAX_CACHED:
            del self._cache[min(self._cache, key=lambda k: self._cache[k][0])]
        return self._cache[key][1]

    def forget(self, name: str) -> None:
        """There are new ones of this device."""
        self._cache = {key: found for key, found in self._cache.items() if key[0] != name}


def summary_of(rows: list[dict], quantity: str) -> dict | None:
    """A row can have the lowest and the highest value too, such as "temperature_max"."""
    known = [r for r in rows if r.get(quantity) is not None]
    if not known:
        return None
    lowest, highest = ([r.get(f"{quantity}_{end}") for r in known] for end in ("min", "max"))
    return {"avg": round(sum(r[quantity] for r in known) / len(known), 1),
            "min": min(r[quantity] if v is None else v for r, v in zip(known, lowest)),
            "max": max(r[quantity] if v is None else v for r, v in zip(known, highest))}


def grouped(rows: list[dict], hours: int) -> list[tuple[int, list[dict]]]:
    """By equal periods, each with its start: as many as a chart can show."""
    step = max(PERIOD, math.ceil(hours * 3600 / MAX_POINTS / PERIOD) * PERIOD)
    groups: dict[int, list[dict]] = {}
    for r in rows:
        groups.setdefault(r["ts"] // step * step, []).append(r)
    return sorted(groups.items())
