"""The Raspberry Pi sentinel's status, alerts and network results, in Azure Cosmos DB.

The Pi (repo sentinel_sensor_gear) writes, in the same container as the air readings:
  pi_status     its agents' health, settings and alert channels (every minute)
  motion_alert  one per movement the camera saw (the photo itself is in the media storage)
  pm_alarm      one per PM2.5 / PM10 alarm: start, end, peak
  pm_peak       the same for a peak below the alarm that the camera took a photo of
  sensor_alert  the air sensor was unplugged, swapped, silent...: start, end, photo
  net_summary   per network with cloud sync on: devices, open ports, findings, counts
  net_event     per network with cloud sync on: what changed (new device, port opened,
                a device scanning the network, ARP spoofing...)

The gateway cannot reach the Pi, so the dashboard's requests go the other way: the gateway
writes them as documents, which the Pi reads every few seconds:
  <device>-cmd-settings  {"rev": n, "values": {...}}  settings and options changed in the dashboard
  <device>-cmd-live      {"live_until": t}            live view until t

The lights settings are the gateway's own (app/tools/alarm_lights.py). They are kept in
<device>-lights, which the Pi never reads or receives.
"""

from __future__ import annotations

import asyncio
import math
import time
from typing import NamedTuple

import httpx

from app.tools import alarm_lights
from app.tools.air import query, read_doc, upsert_doc
from app.tools.alerts import code_of

EVENT_DAYS = 7
ONLINE_SECONDS = 180  # the Pi uploads its status every minute
LIVE_MAX_SECONDS = 300
# The settings the dashboard can change, with the Pi's own limits (sentinel/alert_settings.py,
# sentinel/collection.py, sentinel/camera_control.py).
ALERT_FIELDS = ("armed", "motion_sensitivity", "motion_min_percent", "motion_every_minutes", "pm25_alarm", "pm10_alarm", "pm_photo")
OTHER_FIELDS = ("camera_mode", "publish_seconds", "working_period_min")
LIGHTS_FIELDS = (*alarm_lights.DEFAULTS, "lights_minutes")  # minutes: in old commands only
# Which documents have a picture, by its tag. That of a movement may still be on its way.
PICTURES = {
    "movement": "c.type = 'motion_alert'",
    "combined": "c.type = 'combination_alert' AND c.image = true",
    "air": "c.type = 'pm_alarm' AND c.image = true OR c.type = 'pm_peak' AND c.image = true",
    "sensor": "c.type = 'sensor_alert' AND c.image = true",
}
OPTIONS = ("features", "features_at")  # sent like a setting (app/tools/devices.py), but not one of the camera's


class Only(NamedTuple):
    """Only these pictures, by their alert ids, or all without them."""

    ids: list[str]
    these: bool


def heard(status: dict) -> float:
    """When a status arrived, by the clock of Cosmos DB: the Pi's own may be wrong after a power cut."""
    return float(status.get("_ts") or status.get("ts") or 0)


def _clean(doc: dict) -> dict:
    return {k: v for k, v in doc.items() if not k.startswith("_")}  # drop Cosmos system fields


async def _docs(http: httpx.AsyncClient, settings, sql: str, parameters: list[dict]) -> list[dict]:
    return await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database,
                       settings.cosmos_container, settings.air_device_id, sql, parameters)


async def overview(http: httpx.AsyncClient, settings, now: float | None = None) -> dict:
    since = int((now or time.time()) - EVENT_DAYS * 86400)
    status = await _docs(http, settings, "SELECT * FROM c WHERE c.type = 'pi_status'", [])
    summaries = await _docs(http, settings, "SELECT * FROM c WHERE c.type = 'net_summary'", [])
    events = await _docs(
        http, settings,
        "SELECT c.network_id, c.ts, c.severity, c.kind, c.message, c.ip, c.mac FROM c"
        " WHERE c.type = 'net_event' AND c.ts >= @since",
        [{"name": "@since", "value": since}],
    )
    return {
        "device_id": settings.air_device_id,
        "status": _clean(status[0]) if status else None,
        "networks": sorted((_clean(d) for d in summaries), key=lambda d: d.get("ts", 0), reverse=True),
        "events": sorted(events, key=lambda e: e["ts"], reverse=True)[:200],
    }


async def _page(http: httpx.AsyncClient, settings, which: str, since: int, until: int, limit: int,
                offset: int, only: Only | None = None) -> list[dict]:
    """Documents of [since, until), newest first."""
    rows = await _docs(http, settings, f"SELECT * {_during(which, only)} ORDER BY c.ts DESC OFFSET @offset LIMIT @limit", [
        *_period(since, until, only), {"name": "@offset", "value": offset}, {"name": "@limit", "value": limit}])
    return [_clean(r) for r in rows]


async def _count(http: httpx.AsyncClient, settings, which: str, since: int, until: int, only: Only | None = None) -> int:
    parts = await _docs(http, settings, f"SELECT VALUE COUNT(1) {_during(which, only)}", _period(since, until, only))
    return sum(parts)  # a count can come in several parts


def _during(which: str, only: Only | None = None) -> str:
    among = "" if only is None else f" AND {'' if only.these else 'NOT '}ARRAY_CONTAINS(@ids, c.alert_id)"
    return f"FROM c WHERE ({which}) AND c.ts >= @since AND c.ts < @until{among}"


def _period(since: int, until: int, only: Only | None = None) -> list[dict]:
    return [{"name": "@since", "value": since}, {"name": "@until", "value": until}, *([{"name": "@ids", "value": only.ids}] if only else [])]


async def motion_alerts(http: httpx.AsyncClient, settings, since: int, until: int, limit: int,
                        offset: int = 0) -> tuple[list[dict], int]:
    """One page of the movements in [since, until), newest first, and how many there are in all."""
    movements, period = PICTURES["movement"], (since, until)
    rows, total = await asyncio.gather(_page(http, settings, movements, *period, limit, offset),
                                       _count(http, settings, movements, *period))
    return [{**row, "code": code_of(row)} for row in rows], total


async def pictures(http: httpx.AsyncClient, settings, since: int, until: int, tags: tuple[str, ...], limit: int,
                   offset: int = 0, only: Only | None = None) -> tuple[list[dict], dict[str, int]]:
    """One page of the camera's pictures in [since, until), newest first, each with its `tag`: why the
    camera took it, and `code`: the type of alert (app/tools/alerts.py). Those with one of `tags`. And how many there are with each tag."""
    rows, *counts = await asyncio.gather(
        _page(http, settings, _with_tag(tags), since, until, limit, offset, only),
        *(_count(http, settings, p, since, until, only) for p in PICTURES.values()))
    of = {"motion_alert": "movement", "combination_alert": "combined", "pm_alarm": "air", "pm_peak": "air", "sensor_alert": "sensor"}
    return [{**row, "tag": of[row["type"]], "code": code_of(row)} for row in rows], dict(zip(PICTURES, counts))


def _with_tag(tags: tuple[str, ...]) -> str:
    return " OR ".join(f"({PICTURES[t]})" for t in tags)


async def place(http: httpx.AsyncClient, settings, doc: dict, since: int, until: int, tags: tuple[str, ...], only: Only | None = None) -> int | None:
    """How many pictures come before this one in the list of `pictures`; None: it is not in it."""
    ts, alert_id = doc["ts"], doc.get("alert_id")
    if not since <= ts < until:
        return None
    after = math.nextafter(ts, math.inf)  # two alarms can begin with the same reading
    newer, same = await asyncio.gather(_count(http, settings, _with_tag(tags), after, until, only),
                                       _page(http, settings, _with_tag(tags), ts, after, 100, 0, only))
    return next((newer + i for i, d in enumerate(same) if d.get("alert_id") == alert_id), None)


async def pm_alarms(http: httpx.AsyncClient, settings, since: int, limit: int = 300, peaks: bool = False) -> list[dict]:
    """Alarms that started since `since`, plus any still going on. `peaks`: also those below the alarm that were photographed."""
    kinds = "(c.type = 'pm_alarm' OR c.type = 'pm_peak')" if peaks else "c.type = 'pm_alarm'"
    rows = await _docs(http, settings,
                       f"SELECT * FROM c WHERE {kinds} AND (c.ts >= @since OR c.active = true)",
                       [{"name": "@since", "value": since}])
    return sorted((_clean(r) for r in rows), key=lambda r: r["ts"], reverse=True)[:limit]


async def sensor_alerts(http: httpx.AsyncClient, settings, since: int, limit: int = 300) -> list[dict]:
    """Problems of the air sensor that started since `since`, plus one still going on."""
    rows = await _docs(http, settings,
                       "SELECT * FROM c WHERE c.type = 'sensor_alert' AND (c.ts >= @since OR c.active = true)",
                       [{"name": "@since", "value": since}])
    return sorted((_clean(r) for r in rows), key=lambda r: r["ts"], reverse=True)[:limit]


def _rev(doc: dict | None) -> int:
    try:
        return int((doc or {}).get("rev") or 0)
    except (TypeError, ValueError):
        return 0


def _applied_rev(status: dict | None) -> int:
    return _rev({"rev": ((status or {}).get("alerts") or {}).get("remote_rev")})


async def lights_settings(http: httpx.AsyncClient, settings) -> dict:
    doc = await read_doc(http, settings, f"{settings.air_device_id}-lights") or {}
    return {k: doc.get(k, default) for k, default in alarm_lights.DEFAULTS.items()}


async def save_lights_settings(http: httpx.AsyncClient, settings, changes: dict) -> dict:
    values = {**await lights_settings(http, settings), **changes}
    await upsert_doc(http, settings, {
        "id": f"{settings.air_device_id}-lights", "type": "lights_settings", **values, "ts": int(time.time()),
        "ttl": -1,  # settings do not expire with the readings
    })
    return values


async def settings_view(http: httpx.AsyncClient, settings, lights: dict, now: float | None = None) -> dict:
    """The lights settings (given: they are the home's, not one Pi's), the Pi's current settings (as it last
    reported them) and dashboard changes it has not applied yet."""
    now = time.time() if now is None else now
    device = settings.air_device_id
    status = await read_doc(http, settings, f"{device}-status")
    command = await read_doc(http, settings, f"{device}-cmd-settings")
    live = await read_doc(http, settings, f"{device}-cmd-live")
    current: dict = dict(lights)
    if status:
        alerts = status.get("alerts") or {}
        current.update({k: alerts.get(k) for k in ALERT_FIELDS if k != "pm_photo" or k in alerts})  # an older Pi has no such limit
        current.update(status.get("collection") or {})
        current["camera_mode"] = status.get("camera_mode")
    pending = None
    if command and _rev(command) > _applied_rev(status):
        # The lights are no longer the Pi's: an old command may still name them.
        pending = {k: v for k, v in (command.get("values") or {}).items() if k not in (*LIGHTS_FIELDS, *OPTIONS)} or None
    camera = next((a for a in (status or {}).get("agents", []) if a.get("agent") == "camera"), None)
    return {
        "device_id": device,
        "online": bool(status) and now - heard(status) < ONLINE_SECONDS,
        "status_ts": int(heard(status)) if status else None,
        "settings": current,
        "pending": pending,
        "pending_since": command.get("ts") if pending else None,
        "channels": (status or {}).get("channels") or {},
        "camera": camera,
        "live_until": float((live or {}).get("live_until") or 0),
    }


async def request_settings(http: httpx.AsyncClient, settings, changes: dict, now: float | None = None) -> int:
    """Write a new settings revision for the Pi. Changes it has not applied yet are kept, so two
    quick edits both arrive; changes already applied are not sent again, so they cannot undo an
    edit made on the Pi's own page since."""
    now = time.time() if now is None else now
    device = settings.air_device_id
    command = await read_doc(http, settings, f"{device}-cmd-settings")
    status = await read_doc(http, settings, f"{device}-status")
    values = dict(command.get("values") or {}) if command and _rev(command) > _applied_rev(status) else {}
    values.update(changes)
    values = {k: v for k, v in values.items() if k not in LIGHTS_FIELDS}
    rev = max(int(now * 1000), _rev(command) + 1)
    await upsert_doc(http, settings, {
        "id": f"{device}-cmd-settings", "type": "command", "rev": rev, "values": values, "ts": int(now),
        "time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)),
    })
    return rev


async def request_check(http: httpx.AsyncClient, settings, now: float) -> None:
    """Asks a sentinel to send its status now. It looks for requests every few seconds."""
    await upsert_doc(http, settings, {
        "id": f"{settings.air_device_id}-cmd-check", "type": "command", "asked": now, "ts": int(now),
    })


async def request_live(http: httpx.AsyncClient, settings, seconds: float, now: float | None = None) -> float:
    now = time.time() if now is None else now
    until = now + min(max(seconds, 0), LIVE_MAX_SECONDS) if seconds > 0 else 0.0
    await upsert_doc(http, settings, {
        "id": f"{settings.air_device_id}-cmd-live", "type": "command", "live_until": until, "ts": int(now),
    })
    return until
