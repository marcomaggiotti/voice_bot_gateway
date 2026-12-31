"""All alerts of the home in one list: movements, combined tasks of the cameras, air alarms, trouble with an air sensor, devices that were
offline or partly not working, and what the network monitor found.

Each has the same fields, whatever document in Cosmos DB it comes from:

  {"id": "attic/motion-20261227-081502", "alert_id": "motion-20261227-081502", "device": "attic", "kind": "movement", "level": "info",
   "title": "Movement", "code": "MOVE1", "detail": "3.2% of the picture moved, day", "ts": ..., "end": null, "active": false}

Two cameras can see something in the same second, so the device is part of the id. `level` is "info", "medium", "high" or "critical". A movement is "info": it may be anybody. So is a dust peak below the alarm.
`title` says what kind of alert it is, which the dashboard shows as a tag. The name of an alert is its local date and time with `code`,
29122026_1233_MOVE2, which the browser puts together: only it knows the user's time zone.
"""

from __future__ import annotations

import asyncio
import time
from collections import Counter
from datetime import datetime
from typing import Awaitable, Callable
from zoneinfo import ZoneInfo

import httpx

from app.tools.air import query

KINDS = ("movement", "combined", "air", "sensor", "device", "network")
LEVELS = ("info", "medium", "high", "critical")
PER_DEVICE = 3000
CACHE_SECONDS = 30
MAX_CACHED = 6
FIELDS = ("c.id, c.alert_id, c.type, c.ts, c.start, c[\"end\"], c.active, c.score, c.mode, c.label, c.metric, c.threshold, c.peak,"
          " c.image, c.detail, c.problem, c.parts, c.cause, c.home, c.severity, c.kind, c.message, c.ip, c.mac, c.network_id")
WANTED = ("(c.type = 'motion_alert' OR c.type = 'combination_alert' OR c.type = 'pm_alarm' OR c.type = 'pm_peak' OR c.type = 'sensor_alert' OR c.type = 'pi_outage'"
          " OR (c.type = 'net_event' AND c.severity IN ('medium', 'high', 'critical')))")
PAGE = " ORDER BY c.ts DESC OFFSET @offset LIMIT @limit"
SQL = f"SELECT {FIELDS} FROM c WHERE {WANTED} AND (c.ts >= @since OR c.active = true){PAGE}"
SQL_BETWEEN = f"SELECT {FIELDS} FROM c WHERE {WANTED} AND c.ts >= @since AND c.ts < @until{PAGE}"
CAUSES = {"restarted": "the Pi had restarted", "connection": "only its connection was gone"}


def alert_of(doc: dict, device: str) -> dict:
    kind, level, title, detail = _DESCRIBE[doc["type"]](doc)
    alert_id = str(doc.get("alert_id") or doc["id"])
    return {"id": f"{device}/{alert_id}", "alert_id": alert_id, "device": device, "kind": kind, "level": level, "title": title,
            "code": code_of(doc), "detail": detail, "ts": int(doc.get("start") or doc["ts"]), "end": doc.get("end"), "active": bool(doc.get("active")),
            "photo": doc["type"] == "motion_alert" or bool(doc.get("image")),
            **({"net": {k: doc.get(k) for k in ("ip", "mac", "network_id", "kind", "ts")}} if doc["type"] == "net_event" else {})}  # net_source.py


# The user's identifiers, always five characters. A number must keep its meaning: names are in files that the user saved.
DUST = {"pm1": "PM010", "pm25": "PM025", "pm10": "PM100"}
SENSOR = {"disconnected": "SENS1", "identity": "SENS2", "silent": "SENS3", "implausible": "SENS4", "stuck": "SENS5"}
MEDIUM, LARGE = 5, 20  # % of the picture that moved


def code_of(doc: dict) -> str:
    """Which type of alert it is."""
    match doc["type"]:
        case "motion_alert":
            return f"MOVE{_movement_type(doc.get('score'), doc.get('mode'))}"
        case "combination_alert":
            return "COMB0"
        case "pm_alarm" | "pm_peak":
            return DUST.get(doc.get("metric"), "PM000")
        case "sensor_alert":
            return SENSOR.get(doc.get("problem"), "SENS0")
        case "pi_outage":
            return "DEVI2" if doc.get("parts") else "DEVI1"
        case _:
            return "NETW0"


def _movement_type(score: float | None, mode: str | None) -> int:
    """0: not known; by day 1 small, 2 medium, 3 large; at night 4, 5, 6. 7 to 9 are free."""
    if score is None:
        return 0
    return 1 + (score >= MEDIUM) + (score >= LARGE) + (3 if mode == "night" else 0)


def _movement(d: dict) -> tuple:
    return "movement", "info", "Movement", _joined(d.get("score") is not None and f"{d['score']:g}% of the picture moved", d.get("mode"))


def _combined(d: dict) -> tuple:
    return "combined", "medium", "Combined tasks", f"{d.get('label') or 'Combination'}: {d.get('detail') or ''}"


def _air(d: dict) -> tuple:
    peak = d["type"] == "pm_peak"  # below the alarm: only a photo
    name = d.get("label") or {"pm25": "PM2.5", "pm10": "PM10"}.get(d.get("metric"), "Fine dust")
    return ("air", "info" if peak else "high" if d.get("active") else "medium", f"{name} {'peak' if peak else 'alarm'}",
            _joined(d.get("peak") is not None and f"peak {d['peak']:g} µg/m³", d.get("threshold") is not None and f"{'photo from' if peak else 'alarm at'} {d['threshold']:g}"))


def _sensor(d: dict) -> tuple:
    return "sensor", "high" if d.get("active") else "medium", "Air sensor problem", str(d.get("label") or d.get("problem") or "")


def _device(d: dict) -> tuple:
    if parts := d.get("parts"):
        return ("device", "high" if d.get("active") else "medium", "Part not working",
                "; ".join(f"{part}: {why}" for part, why in parts.items()))
    return ("device", "critical" if d.get("active") else "medium", "Device offline",
            _joined(CAUSES.get(d.get("cause")), d.get("home") == "silent" and "the other devices were silent too"))


def _network(d: dict) -> tuple:
    level = d.get("severity") if d.get("severity") in LEVELS else "medium"
    return "network", level, str(d.get("kind") or "network").replace("_", " ").capitalize(), str(d.get("message") or "")


_DESCRIBE = {"motion_alert": _movement, "combination_alert": _combined, "pm_alarm": _air, "pm_peak": _air, "sensor_alert": _sensor, "pi_outage": _device, "net_event": _network}


def _joined(*parts) -> str:
    return ", ".join(str(p) for p in parts if p)


class Alerts:
    """Read again after half a minute."""

    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self._cache: dict[tuple, tuple[float, list[dict]]] = {}

    async def since(self, http: httpx.AsyncClient, settings, devices: Callable[[], Awaitable[list[str]]], days: float) -> list[dict]:
        """Those that began in the last `days`, and older ones that still go on; newest first."""
        return await self._read(("last", days), http, settings, devices, int(self.clock() - days * 86400))

    async def between(self, http: httpx.AsyncClient, settings, devices: Callable[[], Awaitable[list[str]]], start: int, end: int) -> list[dict]:
        """Those that began from `start` until before `end`; newest first."""
        return await self._read((start, end), http, settings, devices, start, end)

    async def _read(self, key: tuple, http: httpx.AsyncClient, settings, devices, since: int, until: int | None = None) -> list[dict]:
        now = self.clock()
        if key not in self._cache or now - self._cache[key][0] >= CACHE_SECONDS:
            found = await asyncio.gather(*(_of_device(http, settings, name, since, until) for name in await devices()))
            self._cache.pop(key, None)
            self._cache[key] = now, sorted((a for rows in found for a in rows), key=lambda a: a["ts"], reverse=True)
            while len(self._cache) > MAX_CACHED:
                del self._cache[next(iter(self._cache))]
        return self._cache[key][1]


async def _of_device(http: httpx.AsyncClient, settings, device: str, since: int, until: int | None) -> list[dict]:
    rows = await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container, device, SQL if until is None else SQL_BETWEEN,
                       [{"name": "@since", "value": since}, *([] if until is None else [{"name": "@until", "value": until}]), {"name": "@offset", "value": 0}, {"name": "@limit", "value": PER_DEVICE}])
    return [alert_of(r, device) for r in rows]


def chosen(alerts: list[dict], kind: str | None = None, device: str | None = None, active: bool = False) -> list[dict]:
    return [a for a in alerts if (not kind or a["kind"] == kind) and (not device or a["device"] == device) and (a["active"] or not active)]


def at_time(alerts: list[dict], after: str | None, before: str | None, zone: ZoneInfo) -> list[dict]:
    """Those that began between two times of the day, on any day: "08:00" to "09:30", with both minutes. "22:00" to "06:00" is
    a night. Without one of them, from or until midnight."""
    if not (after or before):
        return alerts
    first, last = after or "00:00", before or "23:59"
    began = [(a, datetime.fromtimestamp(a["ts"], zone).strftime("%H:%M")) for a in alerts]
    return [a for a, at in began if (first <= at <= last if first <= last else at >= first or at <= last)]


GROUPS: dict[str, Callable[[dict, ZoneInfo], str]] = {
    "kind": lambda a, zone: a["kind"], "device": lambda a, zone: a["device"], "level": lambda a, zone: a["level"],
    "day": lambda a, zone: datetime.fromtimestamp(a["ts"], zone).strftime("%Y-%m-%d"),
    "weekday": lambda a, zone: datetime.fromtimestamp(a["ts"], zone).strftime("%A"),
    "hour": lambda a, zone: datetime.fromtimestamp(a["ts"], zone).strftime("%H:00"),
}


def counted(alerts: list[dict], by: str, zone: ZoneInfo) -> dict[str, int]:
    counts = Counter(GROUPS[by](a, zone) for a in alerts)
    return dict(sorted(counts.items())) if by in ("day", "hour") else dict(counts.most_common())
