"""The temperature sensor of a sentinel, read from Azure Cosmos DB.

The Pi (repo sentinel_sensor_gear, sentinel/temperature_agent.py) writes one document for every five
minutes, in its own partition. A sensor that also measures humidity or air pressure adds them:

    {"type": "temperature", "ts": 1766000100, "sensor": "bme280", "temperature": 21.4,
     "temperature_min": 21.3, "temperature_max": 21.6, "humidity": 45.2, "pressure": 1013.2}

°C, % and hPa.
"""

from __future__ import annotations

import httpx

from app.tools.history import History, grouped, summary_of

QUANTITIES = ("temperature", "humidity", "pressure")


class Temperatures(History):
    type = "temperature"
    fields = "c.ts, c.sensor, c.temperature, c.temperature_min, c.temperature_max, c.humidity, c.pressure"

    async def view(self, http: httpx.AsyncClient, settings, hours: int) -> dict:
        since, until = self.period(hours)
        rows = [r for r in await self.rows(http, settings, hours) if r.get("temperature") is not None]
        points = [{"ts": ts, **{q: (summary_of(group, q) or {}).get("avg") for q in QUANTITIES}} for ts, group in grouped(rows, hours)]
        return {"device_id": settings.air_device_id, "hours": hours, "since": since, "until": until,
                "latest": rows[-1] if rows else None, "summary": {q: summary_of(rows, q) for q in QUANTITIES},
                "points": points}
