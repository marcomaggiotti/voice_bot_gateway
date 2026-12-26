"""What a Pioreactor (pioreactor.com, a small bioreactor) measured, read from Azure Cosmos DB.

A sentinel on the Pioreactor's own Pi (repo sentinel_sensor_gear, sentinel/bioreactor_agent.py) writes one
document for every five minutes of an experiment, in its own partition, with what was measured:

    {"type": "bioreactor", "ts": 1766000100, "experiment": "Yeast, 30 degrees", "od": {"2": 0.12667},
     "angles": {"2": "90"}, "od_filtered": 1.204, "growth_rate": 0.213, "temperature": 30.02, "rpm": 500.1}

`od`: optical density by light sensor, whose angles are in `angles`; "fused" combines them. `od_filtered`:
compared with the start of the experiment. Growth rate per hour, °C, turns per minute.

What it does at this moment, such as which activities run, is in the device's status (devices.py).
"""

from __future__ import annotations

import httpx

from app.tools.history import PERIOD, History, grouped

QUANTITIES = ("od_filtered", "growth_rate", "temperature", "rpm")


class Bioreactors(History):
    type = "bioreactor"
    fields = "c.ts, c.experiment, c.od, c.angles, c.od_filtered, c.growth_rate, c.temperature, c.rpm"

    async def view(self, http: httpx.AsyncClient, settings, hours: int) -> dict:
        since, until = self.period(hours)
        rows = await self.rows(http, settings, hours)
        return {"device_id": settings.air_device_id, "hours": hours, "since": since, "until": until,
                "latest": rows[-1] if rows else None, "experiments": _experiments(rows),
                "angles": {c: angle for r in rows for c, angle in (r.get("angles") or {}).items()},
                "points": [_point(ts, group) for ts, group in grouped(rows, hours)]}


def _point(ts: int, rows: list[dict]) -> dict:
    """The averages of one period. When a new experiment began in it, only those of the new one."""
    experiment = rows[-1].get("experiment")
    rows = [r for r in rows if r.get("experiment") == experiment]
    densities = [r.get("od") or {} for r in rows]
    channels = sorted({c for od in densities for c in od})
    return {"ts": ts, "experiment": experiment, "od": {c: _average([od.get(c) for od in densities]) for c in channels},
            **{q: _average([r.get(q) for r in rows]) for q in QUANTITIES}}


def _average(values: list) -> float | None:
    known = [v for v in values if v is not None]
    return float(f"{sum(known) / len(known):.5g}") if known else None


def _experiments(rows: list[dict]) -> list[dict]:
    """The one measured last first, each with its first and last measurement in the period asked for."""
    found: dict[str | None, dict] = {}
    for r in rows:
        name = r.get("experiment")
        start = found.pop(name, {"start": r["ts"]})["start"]  # one that goes on after another moves to the end
        found[name] = {"name": name, "start": start, "end": r["ts"] + PERIOD}
    return list(found.values())[::-1]
