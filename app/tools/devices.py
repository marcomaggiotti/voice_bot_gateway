"""The Raspberry Pis at home, the sensors each has and how it is doing.

The dashboard's Devices page lists them, and each sensor's page (camera, air, network...) lets the
user choose among the devices that have that sensor.

- Sentinels (repo sentinel_sensor_gear) write a pi_status document to Cosmos DB every minute.
  Every one of them is listed, whatever AIR_DEVICE_ID is.
- The voice assistant (repo drago_bot) reports here, PUT /v1/devices/<name>/status, also every
  minute. Its last report is kept in memory, and in Cosmos DB every few minutes so that a
  restart of the gateway does not forget the device:
    {"id": "device-drago_bot", "type": "device_status", "name": "drago_bot", "strip": "drago", "ts": ...,
     "health": {...}, "agents": [...]}
"""

from __future__ import annotations

import logging
import re
import time
from typing import Callable

import httpx

from app.tools.air import query, read_doc, upsert_doc
from app.tools.pi_watch import RETIRED_SECONDS
from app.tools.sentinel import ONLINE_SECONDS

log = logging.getLogger("gateway.devices")

SAVE_SECONDS = 300
MAX_DEVICES = 20
# The sensor each of a device's programs works with. A program added here makes its device a
# choice on that sensor's page of the dashboard (web/src/sensors.ts).
SENSORS = {"camera": "camera", "air": "air", "net": "network", "microphones": "microphones"}
# What a name can be: it is part of Cosmos DB ids, which exclude / \ ? #, and of photo paths.
NAME = re.compile(r"[^./\\?#\x00-\x1f\x7f][^/\\?#\x00-\x1f\x7f]{0,99}")


def valid_name(name: str) -> bool:
    return NAME.fullmatch(name) is not None


def cosmos_ready(settings) -> bool:
    return bool(settings.cosmos_endpoint and settings.cosmos_key)


class Reports:
    """The devices that report to the gateway itself."""

    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self.latest: dict[str, dict] = {}
        self._saved: dict[str, float] = {}

    async def report(self, http: httpx.AsyncClient, settings, name: str, status: dict) -> None:
        now = self.clock()
        self.latest[name] = {"name": name, "ts": int(now), **status}
        if len(self.latest) > MAX_DEVICES:
            del self.latest[min(self.latest, key=lambda n: self.latest[n]["ts"])]
        if not cosmos_ready(settings) or now - self._saved.get(name, 0.0) < SAVE_SECONDS:
            return
        self._saved[name] = now  # also when it fails: the next try is in a few minutes
        try:
            await upsert_doc(http, settings, {"id": f"device-{name}", "type": "device_status", **self.latest[name]})
        except httpx.HTTPError as exc:
            log.warning("the status of %s was not stored: %s", name, type(exc).__name__)


def _device(name: str, kind: str, selected: bool, doc: dict, now: float) -> dict:
    ts, agents = doc.get("ts"), doc.get("agents") or []
    silent = now - float(ts or 0)
    return {
        "name": name, "kind": kind, "selected": selected, "ts": ts, "online": silent < ONLINE_SECONDS,
        "retired": bool(ts) and silent > RETIRED_SECONDS and not selected,  # renamed or put away
        "health": doc.get("health"), "agents": agents,
        "sensors": [SENSORS[a["agent"]] for a in agents if a.get("agent") in SENSORS],
    }


def _sentinel(doc: dict, settings, now: float) -> dict:
    name = doc["deviceId"]
    return {**_device(name, "sentinel", name == settings.air_device_id, doc, now),
            "settings": doc.get("alerts"), "collection": doc.get("collection"), "channels": doc.get("channels")}


def _assistants(docs: list[dict], strips: list[dict], now: float) -> list[dict]:
    """`docs`: status reports, the stored ones first. A device says which LED strip is its own;
    the device of a strip that no report names is known by that strip alone."""
    newest: dict[str, dict] = {}
    for doc in docs:
        if doc["ts"] >= newest.get(doc["name"], {"ts": 0})["ts"]:
            newest[doc["name"]] = doc
    found = {name: _device(name, "assistant", False, doc, now) for name, doc in newest.items()}
    owner = {doc["strip"]: name for name, doc in newest.items() if doc.get("strip")}
    for strip in strips:
        name = owner.get(strip["name"], strip["name"])
        device = found.setdefault(name, _device(name, "assistant", False, {}, now))
        device["strip"] = strip
        device["online"] = device["online"] or not strip["away"]
    return sorted(found.values(), key=lambda d: d["name"])


async def _stored(http: httpx.AsyncClient, settings) -> list[dict]:
    try:
        return await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database,
                           settings.cosmos_container, None,
                           "SELECT * FROM c WHERE c.type IN ('pi_status', 'device_status')", [])
    except httpx.HTTPStatusError as exc:
        # Cosmos DB may refuse a query over all devices; the configured Pi can still be read.
        log.warning("devices: Cosmos DB answered %s", exc.response.status_code)
        doc = await read_doc(http, settings, f"{settings.air_device_id}-status")
        return [doc] if doc else []


async def listing(http: httpx.AsyncClient, settings, reports: Reports, strips: list[dict]) -> dict:
    """`strips`: the LED strips that checked in; an assistant too old to report is known by its strip."""
    now = reports.clock()
    stored, error = [], None
    if not cosmos_ready(settings):
        error = "The sentinel Pis are not shown: COSMOS_ENDPOINT / COSMOS_KEY are not set."
    else:
        try:
            stored = await _stored(http, settings)
        except httpx.HTTPError as exc:
            error = f"The sentinel Pis could not be read from Cosmos DB ({type(exc).__name__})."

    sentinels = [_sentinel(d, settings, now) for d in stored if d["type"] == "pi_status"]
    if error is None and not any(d["selected"] for d in sentinels):
        sentinels.append(_device(settings.air_device_id, "sentinel", True, {}, now))
    sentinels.sort(key=lambda d: (not d["selected"], d["name"]))
    reported = [d for d in stored if d["type"] == "device_status"] + list(reports.latest.values())
    return {"air_device_id": settings.air_device_id, "error": error,
            "devices": sentinels + _assistants(reported, strips, now)}
