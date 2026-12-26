"""What a device's microphones do: their state now, what they heard, and statistics.

The voice assistant (repo drago_bot, voice/micreport.py) sends it every minute, PUT
/v1/devices/<name>/microphones. It never contains sound or spoken words: only loudness, and the
kind of each command or alert. Finished 5-minute windows are stored in Cosmos DB, in the partition
of the device:

    {"id": "drago_bot-mic-1766000100", "type": "mic", "ts": 1766000100, "listened": 300, "sound": 42,
     "level": -51.3, "peak": -18.2, "events": [{"t": 1766000130, "kind": "radio", "station": "jazz"}]}

"listened" and "sound" are seconds; levels are dB below the loudest a microphone can record. The
state now and the window that is not over yet are only kept in memory: they come again in a minute.
"""

from __future__ import annotations

import math
import time
from collections import Counter
from datetime import datetime, timedelta
from typing import Callable
from zoneinfo import ZoneInfo

import httpx

from app.tools.air import query, upsert_doc

WINDOW = 300
MAX_POINTS = 288
MAX_EVENTS = 200
CACHE_SECONDS = 60
MAX_CACHED = 12
MAX_DEVICES = 20
ALERTS = ("alert_voice", "alert_loud")  # raised by the assistant's alert mode; every other event is a command


class Microphones:
    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self.latest: dict[str, dict] = {}  # by device: when it reported, its state, its current window
        self._cache: dict[tuple, tuple[float, list[dict]]] = {}

    async def report(self, http: httpx.AsyncClient, settings, now: dict, windows: list[dict], current: dict) -> None:
        """`settings` are those of the device. An error means: send the windows again."""
        name = settings.air_device_id
        self.latest[name] = {"ts": int(self.clock()), "now": now, "current": current}
        if len(self.latest) > MAX_DEVICES:
            del self.latest[min(self.latest, key=lambda n: self.latest[n]["ts"])]
        for w in windows:
            await upsert_doc(http, settings, {"id": f"{name}-mic-{w['ts']}", "type": "mic", **w})
        if windows:
            self._cache = {k: v for k, v in self._cache.items() if k[0] != name}

    async def view(self, http: httpx.AsyncClient, settings, hours: int, tz: ZoneInfo) -> dict:
        name, until = settings.air_device_id, int(self.clock())
        since = until - hours * 3600
        latest = self.latest.get(name)
        rows = await self._stored(http, settings, hours, since)
        if latest and latest["current"]["ts"] >= since:
            rows = [r for r in rows if r["ts"] != latest["current"]["ts"]] + [latest["current"]]
        return {"device_id": name, "hours": hours, "since": since, "until": until,
                "now": latest and latest["now"], "now_ts": latest and latest["ts"],
                **statistics(rows, since, until, tz)}

    async def _stored(self, http: httpx.AsyncClient, settings, hours: int, since: int) -> list[dict]:
        key, now = (settings.air_device_id, hours), self.clock()
        hit = self._cache.get(key)
        if hit and now - hit[0] < CACHE_SECONDS:
            return hit[1]
        rows = await query(
            http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container,
            settings.air_device_id,
            "SELECT c.ts, c.listened, c.sound, c.level, c.peak, c.events FROM c WHERE c.type = 'mic' AND c.ts >= @since",
            [{"name": "@since", "value": since - WINDOW}])  # the window that `since` falls in
        self._cache[key] = (now, rows)
        if len(self._cache) > MAX_CACHED:
            del self._cache[min(self._cache, key=lambda k: self._cache[k][0])]
        return rows


def _average_db(rows: list[dict]) -> float | None:
    """The average loudness, by energy: ten quiet minutes and a loud one are not "medium"."""
    seconds = sum(r["listened"] for r in rows)
    if not seconds:
        return None
    return round(10 * math.log10(sum(10 ** (r["level"] / 10) * r["listened"] for r in rows) / seconds), 1)


def _points(rows: list[dict], hours: int) -> list[dict]:
    step = max(WINDOW, math.ceil(hours * 3600 / MAX_POINTS / WINDOW) * WINDOW)
    groups: dict[int, list[dict]] = {}
    for r in rows:
        groups.setdefault(r["ts"] // step * step, []).append(r)
    return [{"ts": ts, "level": _average_db(g), "peak": max(r["peak"] for r in g),
             "sound": round(100 * sum(r["sound"] for r in g) / sum(r["listened"] for r in g), 1)}
            for ts, g in sorted(groups.items())]


def _timeline(events: list[dict], since: int, until: int, tz: ZoneInfo) -> dict:
    """Commands and alerts for each hour of up to two days, for each day beyond, in the user's time zone."""
    hourly = until - since <= 48 * 3600
    start = datetime.fromtimestamp(since, tz).replace(minute=0, second=0, microsecond=0)
    if not hourly:
        start = start.replace(hour=0)
    starts = []
    while start.timestamp() <= until:
        starts.append(int(start.timestamp()))
        # An hour is always 3600 s; a day can be 23 or 25 hours long.
        start = datetime.fromtimestamp(starts[-1] + 3600, tz) if hourly else start + timedelta(days=1)
    bars = [{"ts": ts, "understood": 0, "missed": 0, "alerts": 0} for ts in starts]
    for e in events:
        bar = next((b for b in reversed(bars) if b["ts"] <= e["t"]), None)
        if bar:
            bar["alerts" if e["kind"] in ALERTS else "missed" if e["kind"] == "not_understood" else "understood"] += 1
    return {"hourly": hourly, "bars": bars}


def statistics(rows: list[dict], since: int, until: int, tz: ZoneInfo) -> dict:
    rows = sorted(rows, key=lambda r: r["ts"])
    heard = [r for r in rows if r.get("listened")]
    events = sorted((e for r in rows for e in r.get("events") or [] if since <= e["t"] <= until),
                    key=lambda e: e["t"], reverse=True)
    commands = [e for e in events if e["kind"] not in ALERTS]
    questions = [e for e in commands if e["kind"] == "ask"]
    by_hour = [0] * 24
    for e in commands:
        by_hour[datetime.fromtimestamp(e["t"], tz).hour] += 1
    kinds = Counter((e["kind"], e.get("label") if e["kind"] == "custom" else None) for e in commands)
    loudest = max(heard, key=lambda r: r["peak"], default=None)
    return {
        "summary": {
            "listened": sum(r["listened"] for r in heard), "sound": sum(r["sound"] for r in heard),
            "level": _average_db(heard), "loudest": loudest and {"ts": loudest["ts"], "peak": loudest["peak"]},
            "commands": len(commands), "not_understood": sum(e["kind"] == "not_understood" for e in commands),
            "questions": len(questions), "questions_failed": sum(e.get("ok") is False for e in questions),
            "alerts": len(events) - len(commands),
        },
        "points": _points(heard, round((until - since) / 3600)),
        "timeline": _timeline(events, since, until, tz),
        "by_hour": by_hour,
        "kinds": [{"kind": kind, "label": label, "count": n} for (kind, label), n in kinds.most_common()],
        "events": events[:MAX_EVENTS], "events_total": len(events),
    }
