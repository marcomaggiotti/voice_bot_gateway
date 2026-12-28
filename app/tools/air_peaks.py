"""The peaks of the fine dust in the air chart, each with the photos that the camera took at that time.

A peak goes from the reading where PM2.5 or PM10 reaches `over` to the one where both are below 90 % of it, as on the
Pi (its sentinel/pm_alarm.py). The Pi takes a photo when an alarm begins and, since December 2026, at each peak from its
lower limit `pm_photo` on. For others there is perhaps a photo of a movement.
"""

from __future__ import annotations

import httpx

from app.tools import alerts, sentinel

CLEAR_RATIO = 0.9
MISSING = 1800  # s without a reading: what comes after it is another peak
AROUND = 120  # s: a photo this close to the peak still belongs to it
MOST = 200
PHOTOS = 4


def find(rows: list[dict], over: float) -> list[dict]:
    """`rows` sorted by time. The highest MOST of them, sorted by time."""
    found: list[dict] = []
    now: dict | None = None
    for r in rows:
        values = {m: r[m] for m in ("pm25", "pm10") if r.get(m) is not None}
        if not values:
            continue
        metric = max(values, key=values.__getitem__)
        value, ts = values[metric], int(r["ts"])
        if now and (value < over * CLEAR_RATIO or ts - now["end"] > MISSING):
            now = None
        if now is None and value >= over:
            now = {"start": ts, "ts": ts, "metric": metric, "value": value}
            found.append(now)
        if now:
            now["end"] = ts
            if value > now["value"]:
                now.update(ts=ts, metric=metric, value=value)
    return sorted(sorted(found, key=lambda p: p["value"], reverse=True)[:MOST], key=lambda p: p["ts"])


async def photos(http: httpx.AsyncClient, settings, since: int, until: int) -> list[dict]:
    """Those of the dust and of movements, as alerts (app/tools/alerts.py)."""
    which = f"({sentinel.PICTURES['air']}) OR ({sentinel.PICTURES['movement']})"
    rows = await sentinel._docs(http, settings, f"SELECT {alerts.FIELDS} FROM c WHERE ({which}) AND c.ts >= @since AND c.ts < @until",
                                [{"name": "@since", "value": since - AROUND}, {"name": "@until", "value": until + AROUND}])
    return [alerts.alert_of(r, settings.air_device_id) for r in rows]


def of_peak(peak: dict, taken: list[dict]) -> list[dict]:
    """The photos of its time: first those taken because of the dust, then those of movements, the closest first."""
    then = [a for a in taken if peak["start"] - AROUND <= a["ts"] <= peak["end"] + AROUND]
    return sorted(then, key=lambda a: (a["kind"] != "air", abs(a["ts"] - peak["ts"])))[:PHOTOS]
