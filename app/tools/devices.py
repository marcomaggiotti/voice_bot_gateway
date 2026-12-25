"""The Raspberry Pis at home and how each is doing, for the dashboard's Devices page.

- Sentinels (repo sentinel_sensor_gear) write a pi_status document to Cosmos DB every minute.
  Every one of them is listed, not only AIR_DEVICE_ID, the one the other pages show: a Pi that
  reports under another name is then easy to spot.
- The voice assistant (repo drago_bot) reports here, PUT /v1/devices/<name>/status, also every
  minute. Its last report is kept in memory, and in Cosmos DB every few minutes so that a
  restart of the gateway does not forget the device:
    {"id": "device-drago", "type": "device_status", "name": "drago", "ts": ..., "health": {...}, "agents": [...]}
"""

from __future__ import annotations

import logging
import time
from typing import Callable

import httpx

from app.tools.air import query, read_doc, upsert_doc
from app.tools.sentinel import ONLINE_SECONDS

log = logging.getLogger("gateway.devices")

SAVE_SECONDS = 300
MAX_DEVICES = 20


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


def _sentinel(doc: dict, settings, now: float) -> dict:
    return {
        "name": doc["deviceId"], "kind": "sentinel", "selected": doc["deviceId"] == settings.air_device_id,
        "ts": doc.get("ts"), "online": now - float(doc.get("ts") or 0) < ONLINE_SECONDS,
        "health": doc.get("health"), "agents": doc.get("agents") or [], "settings": doc.get("alerts"),
        "collection": doc.get("collection"), "channels": doc.get("channels"),
    }


def _assistant(doc: dict, now: float) -> dict:
    return {
        "name": doc["name"], "kind": "assistant", "selected": False, "ts": doc.get("ts"),
        "online": now - float(doc.get("ts") or 0) < ONLINE_SECONDS,
        "health": doc.get("health"), "agents": doc.get("agents") or [],
    }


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
        sentinels.append({"name": settings.air_device_id, "kind": "sentinel", "selected": True, "ts": None,
                          "online": False, "health": None, "agents": []})
    sentinels.sort(key=lambda d: (not d["selected"], d["name"]))

    newest: dict[str, dict] = {}
    for doc in [d for d in stored if d["type"] == "device_status"] + list(reports.latest.values()):
        if doc["ts"] >= newest.get(doc["name"], {"ts": 0})["ts"]:
            newest[doc["name"]] = doc
    assistants = {name: _assistant(doc, now) for name, doc in newest.items()}
    for strip in strips:
        device = assistants.setdefault(strip["name"], {
            "name": strip["name"], "kind": "assistant", "selected": False, "ts": None, "online": False,
            "health": None, "agents": []})
        device["strip"] = strip
        device["online"] = device["online"] or not strip["away"]
    return {"air_device_id": settings.air_device_id, "error": error,
            "devices": sentinels + sorted(assistants.values(), key=lambda d: d["name"])}
