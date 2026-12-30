"""The devices that belong to this home, and what each should have.

A device gets on the list by itself, the first time the gateway hears from it, or when the user
adds it on the dashboard, before it even exists. It stays there until the user removes it. So a
device that goes silent is missing, not forgotten, also after the gateway restarted.

One document holds the list, in a partition that no device can have (names never start with a dot):
  {"id": "device-registry", "type": "device_registry", "ttl": -1, "removed": {"old_pi": 1766000000},
   "devices": {"hall": {"added": 1766000000, "by": "user", "features": ["camera", "air"],
                        "chosen": true, "chosen_at": 1766000000.5, "watch": true, "strip": null,
                        "login": {"address": "192.168.1.50", "user": "pi", "port": 22},
                        "identities": {"camera": {"id": "CAM-01", "brand": "...", "model": "..."}}}}}
  by        "user", or "device": the gateway heard from it first
  features  what it should have; once the user chose them (`chosen`), reports no longer add any
  chosen_at when the options of its sentinel were chosen last, here or on the Pi's own page: the last
            choice counts (devices.py). Null when nobody chose, or that is not known
  watch     say so when the device or one of its features stops working (pi_watch.py)
  strip     the name its LED strip asks for the alarm lights with
  login     how the user logs in to it at home. It is only for the commands on the dashboard: the gateway is not in that
            network and never connects to a device, the device connects to the gateway
  identities  what the user says about its sensors; what is missing there, the sensor may report itself
"""

from __future__ import annotations

import asyncio
import copy
import time
from typing import Callable, NamedTuple

import httpx

from app.tools.air import read_doc, upsert_doc

PARTITION, DOCUMENT = ".gateway", "device-registry"
MAX_DEVICES = 20
MEMORY_ONLY = "The list of devices is lost when the gateway restarts: COSMOS_ENDPOINT / COSMOS_KEY are not set."


class Feature(NamedTuple):
    software: str  # the repo that provides it: "sentinel" (sentinel_sensor_gear) or "assistant" (drago_bot)
    agent: str     # the program of it that reports the feature


# The options of a device. One with a page of its own on the dashboard is also in web/src/sensors.ts.
FEATURES = {
    "camera": Feature("sentinel", "camera"),
    "air": Feature("sentinel", "air"),
    "temperature": Feature("sentinel", "temperature"),
    "network": Feature("sentinel", "net"),
    "microphones": Feature("assistant", "microphones"),
    "ledstrip": Feature("assistant", "ledstrip"),
}


def cosmos_ready(settings) -> bool:
    return bool(settings.cosmos_endpoint and settings.cosmos_key)


def in_order(features) -> list[str]:
    some = set(features)
    return [f for f in FEATURES if f in some]


class Registry:
    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self.devices: dict[str, dict] = {}
        self.removed: dict[str, int] = {}  # when: older reports no longer count
        self.loaded = False
        self._changed = False
        self._lock = asyncio.Lock()

    async def load(self, http: httpx.AsyncClient, settings) -> None:
        """Reads the stored list, once. Until that worked nothing is written: it could lose devices."""
        async with self._lock:
            if self.loaded:
                return
            if cosmos_ready(settings):
                doc = await read_doc(http, settings.for_device(PARTITION), DOCUMENT) or {}
                self.devices.update(doc.get("devices") or {})  # some may have reported before this worked
                for entry in self.devices.values():  # an option that there is no longer
                    entry["features"] = in_order(entry["features"])
                self.removed = {n: t for n, t in (doc.get("removed") or {}).items() if n not in self.devices}
                for name, entry in list(self.devices.items()):
                    self._forget_strip(entry["strip"], name)
            self.loaded = True

    async def save(self, http: httpx.AsyncClient, settings) -> None:
        async with self._lock:
            if not (self._changed and self.loaded and cosmos_ready(settings)):
                return
            self._changed = False
            try:
                await upsert_doc(http, settings.for_device(PARTITION), {
                    "id": DOCUMENT, "type": "device_registry", "ttl": -1, "ts": int(self.clock()),
                    "devices": self.devices, "removed": self.removed})
            except BaseException:  # also a request that was given up
                self._changed = True
                raise

    # ---- what the devices say

    def learn(self, name: str, features: list[str], strip: str | None, seen: float) -> None:
        """The gateway heard from a device. What the user chose stays as it is."""
        entry = self.devices.get(name)
        if entry is None:
            if self.is_removed(name, seen) or len(self.devices) >= MAX_DEVICES:
                return
            entry = self._add(name, "device", [])
        if not entry["chosen"] and not set(features) <= set(entry["features"]):
            entry["features"] = in_order({*entry["features"], *features})
            self._changed = True
        if strip and strip != entry["strip"]:
            entry["strip"] = strip
            self._changed = True
            self._forget_strip(strip, name)

    def take_over(self, name: str, options: list[str], at: float) -> None:
        """The options of its sentinel, chosen on the Pi at `at`. Those of the voice assistant stay."""
        entry = self.devices.get(name)
        if entry is None or at <= self.chosen_at(name):
            return
        others = [f for f in entry["features"] if FEATURES[f].software != "sentinel"]
        entry.update(features=in_order([*others, *options]), chosen_at=at)
        self._changed = True

    def chosen_at(self, name: str) -> float:
        return self.devices.get(name, {}).get("chosen_at") or 0.0

    def _forget_strip(self, strip: str | None, owner: str) -> None:
        """Until a device says that a strip is its own, the strip looks like another device."""
        entry = self.devices.get(strip)
        if strip != owner and entry and entry["by"] == "device" and not entry["features"]:
            del self.devices[strip]
            self._changed = True

    def is_removed(self, name: str, seen: float) -> bool:
        return seen <= self.removed.get(name, 0)

    # ---- what the user says

    def add(self, name: str, features: list[str], watch: bool, at: float, login: dict | None = None) -> None:
        self._add(name, "user", in_order(features)).update(chosen=True, chosen_at=at, watch=watch, login=login)

    def change(self, name: str, features: list[str] | None, watch: bool | None, at: float | None = None,
               login: dict | None = None) -> None:
        """`at`: when, if the options of its sentinel are other ones now."""
        entry = self.devices[name]
        if features is not None:
            entry.update(features=in_order(features), chosen=True, chosen_at=at or entry.get("chosen_at"))
        if watch is not None:
            entry["watch"] = watch
        if login is not None:
            entry["login"] = login
        self._changed = True

    def identify(self, name: str, feature: str, identity: dict[str, str]) -> None:
        """`identity`: "id", "brand" and "model", those that the user filled in. It is only for the dashboard: the Pi
        goes on recognising its air sensor by the ID that this has itself."""
        identities = self.devices[name].setdefault("identities", {})
        identities.pop(feature, None)
        if identity:
            identities[feature] = identity
        self._changed = True

    def remove(self, name: str) -> None:
        self.devices.pop(name, None)
        self.removed[name] = int(self.clock())
        self._changed = True

    def _add(self, name: str, by: str, features: list[str]) -> dict:
        self.removed.pop(name, None)
        self._changed = True
        self.devices[name] = {"added": int(self.clock()), "by": by, "features": features, "chosen": False, "chosen_at": None,
                              "watch": True, "strip": None}
        return self.devices[name]

    def copy(self) -> tuple[dict, dict]:
        return copy.deepcopy(self.devices), dict(self.removed)

    def restore(self, before: tuple[dict, dict]) -> None:
        """Takes back a change that could not be stored."""
        self.devices, self.removed = before
