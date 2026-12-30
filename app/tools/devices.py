"""The Raspberry Pis at home: which there are, what each should have, and how it is doing.

The dashboard's Devices page lists them, and each sensor's page (camera, air, network...) lets the
user choose among the devices that have that sensor. Two programs can run on a device, one or both,
and each reports every minute:

- The sentinel (repo sentinel_sensor_gear) writes a pi_status document to Cosmos DB. Every one of
  them is listed, whatever AIR_DEVICE_ID is.
- The voice assistant (repo drago_bot) reports here, PUT /v1/devices/<name>/status. Its last report
  is kept in memory, and in Cosmos DB, so that a restart of the gateway does not lose it:
    {"id": "device-drago_bot", "type": "device_status", "name": "drago_bot", "strip": "drago", "ts": ...,
     "health": {...}, "agents": [...]}
  One too old to report is known by its LED strip, which asks for the alarm lights.

Both also send a copy of some of their own pages now and then: device_views.py.

A sentinel's pictures come here directly. They too show that it is on, so one that sends them is never
"offline", even if its status does not arrive; that is then one of its `problems`.

A device heard from once, or added by the user, stays on the list (registry.py): when it goes
silent it is shown as offline, and pi_watch.py says so. `problems` names what an online device
should do but does not, such as a camera that failed or a voice assistant that does not start.

An option that the user removed is gone, whatever the device says: nothing is shown or missed of it.
A sentinel then stops that part itself. Its options can also be changed on the Pi's own page, with the same
effect: both sides say when their list was chosen, and take over one that is newer. The voice assistant goes on
reporting an LED strip that it does not find until the strip is switched off in its own settings, which can be done
from the dashboard too (device_link.py).
"""

from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from datetime import datetime
from typing import Callable

import httpx

from app.tools.air import query, read_doc, upsert_doc
from app.tools.alarm_lights import strip_view
from app.tools.device_views import Views
from app.tools.registry import FEATURES, MEMORY_ONLY, Registry, cosmos_ready, in_order
from app.tools.sentinel import ONLINE_SECONDS, heard, request_check, request_settings

log = logging.getLogger("gateway.devices")

SAVE_SECONDS = 300
MAX_DEVICES = 20
RETIRED_SECONDS = 7 * 86400  # a device that is not on the list and silent for longer was renamed or put away
REFUSED_SECONDS = 900  # how long a refused key is shown
RESEND_SECONDS = 600  # a sentinel that does not have the chosen options yet gets them again
# These write their state every minute, by the Pi's own clock: when it is older, the program hangs.
# The others can be busy for longer, for example with a network scan.
HANGS_AFTER = {"camera": 300, "temperature": 600}
STARTING = "still starting"
SERVES = {"alarm_lights": "ledstrip"}  # programs that are there for an option only, but have another name
# What a name can be: it is part of Cosmos DB ids, which exclude / \ ? #, and of photo paths.
NAME = re.compile(r"[^./\\?#\x00-\x1f\x7f][^/\\?#\x00-\x1f\x7f]{0,99}")


def valid_name(name: str) -> bool:
    return NAME.fullmatch(name) is not None


class DeviceError(Exception):
    """What the user asked for cannot be done; the message says why."""


class Devices:
    def __init__(self, strips: Callable[[], dict[str, float]] = dict, clock: Callable[[], float] = time.time):
        """`strips`: when each LED strip last asked for the alarm lights."""
        self.strips, self.clock = strips, clock
        self.registry = Registry(lambda: self.clock())
        self.views = Views(lambda: self.clock())
        self.latest: dict[str, dict] = {}  # what the devices reported to the gateway itself
        self.refused: dict[str, float] = {}  # when a device tried with a wrong key
        self.uploads: dict[str, float] = {}  # when a sentinel last sent a picture to the gateway itself
        self._saved: dict[str, tuple[float, list]] = {}
        self._sent: dict[str, float] = {}  # when a sentinel was last told its options

    # ---- the devices report

    async def report(self, http: httpx.AsyncClient, settings, name: str, status: dict) -> None:
        self.refused.pop(name, None)
        self._keep({"name": name, "ts": int(self.clock()), **status})
        await self._store(http, settings, name)

    def _keep(self, report: dict) -> None:
        self.latest[report["name"]] = report
        if len(self.latest) > MAX_DEVICES:
            del self.latest[min(self.latest, key=lambda n: self.latest[n]["ts"])]

    async def _store(self, http: httpx.AsyncClient, settings, name: str) -> None:
        """Every few minutes, and at once when a program of it failed or works again."""
        now, report = self.clock(), self.latest[name]
        states = [(a["agent"], a["state"]) for a in report["agents"]]
        saved_at, saved_states = self._saved.get(name, (0.0, None))
        if not cosmos_ready(settings) or (now - saved_at < SAVE_SECONDS and states == saved_states):
            return
        self._saved[name] = now, states  # also when it fails: the next try is in a few minutes
        try:
            await upsert_doc(http, settings, {"id": f"device-{name}", "type": "device_status", **report})
        except httpx.HTTPError as exc:
            log.warning("the status of %s was not stored: %s", name, type(exc).__name__)

    def note_refused(self, name: str) -> None:
        """A wrong key: worth showing for a device on the list; any other name could be anyone's."""
        if name in self.registry.devices:
            self.refused[name] = self.clock()

    def note_upload(self, name: str) -> None:
        if name in self.registry.devices:
            self.uploads[name] = self.clock()

    def uploads_now(self, name: str) -> bool:
        return self.clock() - self.uploads.get(name, 0.0) < ONLINE_SECONDS

    async def check(self, http: httpx.AsyncClient, settings, name: str) -> bool:
        """Asks the device to report now. False: it cannot be asked, but reports every minute by itself."""
        await self.registry.load(http, settings)
        if not cosmos_ready(settings) or not _of_sentinel(self.registry.devices[name]["features"]):
            return False
        await request_check(http, settings.for_device(name), self.clock())
        return True

    def shown_strips(self, strips: list[dict]) -> list[dict]:
        """Of the LED strips that ask for the alarm lights, without those of a device whose LED strip was removed:
        the voice assistant asks for its strip also when that is not connected."""
        removed = {e["strip"] for e in self.registry.devices.values() if e["chosen"] and "ledstrip" not in e["features"]}
        return [s for s in strips if s["name"] not in removed]

    # ---- the user adds, changes and removes them

    async def add(self, http: httpx.AsyncClient, settings, name: str, features: list[str], watch: bool,
                  login: dict | None = None) -> None:
        await self.registry.load(http, settings)
        if name in self.registry.devices:
            raise DeviceError(f"There is already a device called {name}.")
        if len(self.registry.devices) >= MAX_DEVICES:
            raise DeviceError(f"There can be {MAX_DEVICES} devices at most: remove one that is no longer used.")
        self._only_one_at(name, login)
        at = self._now_chosen(name)
        await self._switch(http, settings, name, [], features, at)  # first: if it fails, the user can just try again
        await self._edit(http, settings, lambda: self.registry.add(name, features, watch, at, login))

    async def change(self, http: httpx.AsyncClient, settings, name: str, features: list[str] | None,
                     watch: bool | None, login: dict | None = None) -> None:
        await self.registry.load(http, settings)
        before, at = self.registry.devices[name]["features"], None
        self._only_one_at(name, login)
        if features is not None and _of_sentinel(before) != _of_sentinel(features):
            at = self._now_chosen(name)
            await self._switch(http, settings, name, before, features, at)
        await self._edit(http, settings, lambda: self.registry.change(name, features, watch, at, login))

    def _only_one_at(self, name: str, login: dict | None) -> None:
        def place(of: dict) -> tuple[str, int]:
            return of["address"].lower(), of["port"]
        for other, entry in self.registry.devices.items():
            if login and other != name and entry.get("login") and place(entry["login"]) == place(login):
                raise DeviceError(f"{other} already has the address {login['address']}. One Raspberry Pi is one device: add the options there.")

    async def identify(self, http: httpx.AsyncClient, settings, name: str, feature: str, identity: dict[str, str]) -> None:
        await self.registry.load(http, settings)
        if feature not in self.registry.devices[name]["features"]:
            raise DeviceError(f"{name} does not have this sensor.")
        for other, entry in self.registry.devices.items():
            for f, known in entry.get("identities", {}).items():
                same = known.get("id", "").lower() == identity.get("id", "").lower() != ""
                if same and (other, f) != (name, feature) and f in entry["features"]:
                    raise DeviceError(f"Another sensor has the ID {known['id']}: the {f} of {other}.")
        await self._edit(http, settings, lambda: self.registry.identify(name, feature, identity))

    def _now_chosen(self, name: str) -> float:
        """Later than the choice that this one replaces, even if the Pi's clock was ahead."""
        return round(max(self.clock(), self.registry.chosen_at(name) + 0.001), 3)

    async def remove(self, http: httpx.AsyncClient, settings, name: str) -> None:
        listing = await self.listing(http, settings)
        device = next((d for d in listing["devices"] if d["name"] == name), None)
        if device is None:
            raise KeyError(name)
        if device["online"]:
            raise DeviceError(f"{name} is still reporting, so it would come back at once. Switch it off first.")
        await self._edit(http, settings, lambda: self.registry.remove(name))
        self.latest.pop(name, None)
        self.views.forget(name)

    async def _edit(self, http: httpx.AsyncClient, settings, edit: Callable[[], None]) -> None:
        before = self.registry.copy()
        edit()
        try:
            await self.registry.save(http, settings)
        except httpx.HTTPError:
            self.registry.restore(before)
            raise

    async def _switch(self, http: httpx.AsyncClient, settings, name: str, before: list[str], features: list[str],
                      at: float) -> None:
        """The sentinel switches its programs on and off itself: it gets the list like any other setting."""
        if cosmos_ready(settings) and _of_sentinel(before) != _of_sentinel(features):
            await request_settings(http, settings.for_device(name), {"features": _of_sentinel(features), "features_at": at})
            self._sent[name] = self.clock()

    async def look(self, http: httpx.AsyncClient, settings) -> dict:
        """The list, for the watch. A sentinel that does not have the options that were chosen here
        gets them again, for example once its software is new enough. (What was chosen on the Pi since, the list
        has taken over by then.)"""
        listing = await self.listing(http, settings)
        for d in listing["devices"]:
            due = self.clock() - self._sent.get(d["name"], 0.0) > RESEND_SECONDS
            if d["online"] and d["chosen"] and d["applied"] is not None and due:
                try:
                    await self._switch(http, settings, d["name"], d["applied"], d["features"],
                                       self.registry.chosen_at(d["name"]) or self.clock())
                except httpx.HTTPError as exc:
                    log.warning("the options of %s were not sent: %s", d["name"], type(exc).__name__)
        return listing

    # ---- the list

    async def listing(self, http: httpx.AsyncClient, settings) -> dict:
        now, stored, error = self.clock(), [], None
        if not cosmos_ready(settings):
            error = "The sentinel Pis are not shown: COSMOS_ENDPOINT / COSMOS_KEY are not set."
        try:
            await self.registry.load(http, settings)
            stored = await self._stored(http, settings) if cosmos_ready(settings) else []
        except httpx.HTTPError as exc:
            error = f"The sentinel Pis could not be read from Cosmos DB ({type(exc).__name__})."
        found = self._found(stored)
        for name, reports in found.items():
            self._learn(name, reports, now)
        list_error = await self._remember(http, settings, found, now)
        names = [n for n in {**self.registry.devices, **found} if not self._is_removed(n, found.get(n, {}))]
        devices = [self._device(name, found.get(name, {}), settings, now) for name in names]
        devices.sort(key=_place)
        return {"air_device_id": settings.air_device_id, "cosmos_endpoint": settings.cosmos_endpoint, "error": error,
                "list_error": list_error, "devices": devices}

    async def _stored(self, http: httpx.AsyncClient, settings) -> list[dict]:
        try:
            return await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database,
                               settings.cosmos_container, None,
                               "SELECT * FROM c WHERE c.type IN ('pi_status', 'device_status')", [])
        except httpx.HTTPStatusError as exc:
            # Cosmos DB may refuse a query over all devices; the known ones can still be read one by one.
            log.warning("devices: Cosmos DB answered %s", exc.response.status_code)
        names = [settings.air_device_id, *(n for n in self.registry.devices if n != settings.air_device_id)]
        docs = await asyncio.gather(
            *(read_doc(http, settings.for_device(n), f"{n}-status") for n in names),
            *(read_doc(http, settings, f"device-{n}") for n in names))
        return [doc for doc in docs if doc]

    def _found(self, stored: list[dict]) -> dict[str, dict[str, dict]]:
        """By device, its last report as a sentinel and as a voice assistant. `seen` is when it arrived by the
        clock of the gateway or of Cosmos DB: the Pi's own may be wrong after a power cut."""
        found: dict[str, dict[str, dict]] = {}
        for doc in stored:
            if doc["type"] == "pi_status":
                found.setdefault(doc["deviceId"], {})["sentinel"] = {**doc, "seen": heard(doc)}
        for doc in [d for d in stored if d["type"] == "device_status"] + list(self.latest.values()):
            known = found.setdefault(doc["name"], {}).get("assistant")
            if known is None or doc["ts"] >= known["seen"]:
                found[doc["name"]]["assistant"] = {**doc, "seen": doc["ts"]}
        self._add_strips(found)
        return found

    def _add_strips(self, found: dict[str, dict[str, dict]]) -> None:
        """A device says which LED strip is its own. The device of any other strip is known by that strip alone."""
        owners = {entry["strip"]: name for name, entry in self.registry.devices.items() if entry["strip"]}
        for name, reports in found.items():
            report = reports.get("assistant")
            if report and report.get("strip") and not _strip_only(report):
                owners[report["strip"]] = name
        for name in [n for n, r in found.items() if owners.get(n, n) != n and "sentinel" not in r]:
            if _strip_only(found[name]["assistant"]):
                del found[name]
        for strip, seen in self.strips().items():
            report = found.setdefault(owners.get(strip, strip), {}).setdefault(
                "assistant", {"name": strip, "ts": int(seen), "seen": seen, "health": None, "agents": [], "strip": strip})
            report["seen"] = max(report["seen"], seen)
            report["strip_seen"] = seen

    def _learn(self, name: str, reports: dict[str, dict], now: float) -> None:
        seen = max(r["seen"] for r in reports.values())
        if not valid_name(name) or (now - seen > RETIRED_SECONDS and name not in self.registry.devices):
            return
        options, at = _chosen_there(reports.get("sentinel", {}))
        reported = _reported(reports)
        if at:  # what it says about its options counts, not what its programs still do
            reported = [f for f in reported if f not in _of_sentinel(reported)] + options
        self.registry.learn(name, reported, reports.get("assistant", {}).get("strip"), seen)
        if at:
            self.registry.take_over(name, options, at)

    async def _remember(self, http: httpx.AsyncClient, settings, found: dict[str, dict[str, dict]], now: float) -> str | None:
        """Stores what is new. A device known by its strip alone does not report, so this does it for it.
        Returns why the list is only in memory, if so."""
        for name, reports in found.items():
            report = reports.get("assistant")
            if report and _strip_only(report) and now - report["seen"] < ONLINE_SECONDS:
                self._keep({"name": name, "ts": int(report["seen"]), "health": None, "agents": [], "strip": report["strip"]})
                await self._store(http, settings, name)
        if not cosmos_ready(settings):
            return MEMORY_ONLY
        try:
            await self.registry.save(http, settings)
        except httpx.HTTPError as exc:
            log.warning("the list of devices was not stored: %s", type(exc).__name__)
            return "New devices could not be stored in Cosmos DB, so they are lost when the gateway restarts."
        return None

    def _is_removed(self, name: str, reports: dict[str, dict]) -> bool:
        return name not in self.registry.devices and self.registry.is_removed(
            name, max((r["seen"] for r in reports.values()), default=0))

    def _device(self, name: str, reports: dict[str, dict], settings, now: float) -> dict:
        entry = self.registry.devices.get(name)
        features = entry["features"] if entry else _reported(reports)
        reported = max((r["seen"] for r in reports.values()), default=None)
        seen = reported and max(reported, self.uploads.get(name, 0.0))
        online = seen is not None and now - seen < ONLINE_SECONDS
        software = [s for s in ("sentinel", "assistant")
                    if s in reports or any(FEATURES[f].software == s for f in features)]
        sentinel, assistant = reports.get("sentinel", {}), reports.get("assistant", {})
        newest = max((r for r in reports.values() if r.get("health")), key=lambda r: r["seen"], default={})
        refused = self.refused.get(name, 0)
        device = {
            "name": name, "kind": "sentinel" if "sentinel" in software else "assistant", "software": software,
            "selected": name == settings.air_device_id, "ts": seen and int(seen),
            "reported": reported and int(reported), "clock": sentinel.get("ts"),
            "online": online, "retired": entry is None and not online, "health": newest.get("health"),
            "agents": [*(sentinel.get("agents") or []),
                       *(a for a in assistant.get("agents") or [] if not _is_removed_part(a, features))],
            # What a sentinel still does, although it was removed, it stops within seconds.
            "sensors": [f for f in in_order({*features, *_reported({"sentinel": sentinel})}) if f != "ledstrip"],
            "features": features, "chosen": bool(entry and entry["chosen"]), "watch": bool(entry and entry["watch"]),
            "off": [f for f in features if _is_off(f, assistant)],
            "identities": (entry or {}).get("identities", {}), "login": (entry or {}).get("login"),
            "added": entry and entry["added"], "added_by": entry and entry["by"],
            "problems": problems(features, reports, now, self.uploads_now(name)) if online else [],
            "applied": sentinel.get("features"),  # None: a sentinel too old to switch its options
            "versions": {s: r["version"] for s, r in reports.items() if r.get("version")},
            "refused": int(refused) if now - refused < REFUSED_SECONDS else None,
        }
        if sentinel:
            device.update(settings=sentinel.get("alerts"), collection=sentinel.get("collection"),
                          channels=sentinel.get("channels"))
        if "strip_seen" in assistant and ("ledstrip" in features or not device["chosen"]):
            device["strip"] = strip_view(assistant["strip"] or name, assistant["strip_seen"], now)
        return device


def _place(d: dict) -> tuple:
    """In the order they came, so that a device keeps its place; those not on the list last."""
    return d["retired"], d["added"] or math.inf, d["kind"] != "sentinel", not d["selected"], d["name"]


# ---------------------------------------------------------------- what a report says


def _chosen_there(sentinel: dict) -> tuple[list[str], float]:
    """The options that a sentinel has, and when they were chosen; 0 when it does not say."""
    options, at = sentinel.get("features"), sentinel.get("features_at")
    if not isinstance(options, list) or not isinstance(at, (int, float)):
        return [], 0.0
    return _of_sentinel(options), at


def _of_sentinel(features: list[str]) -> list[str]:
    return in_order(f for f in features if f in FEATURES and FEATURES[f].software == "sentinel")


def _is_removed_part(agent: dict, features: list[str]) -> bool:
    """Whether a program works on an option that the device does not have (any more)."""
    name = agent.get("agent")
    option = SERVES.get(name) or next((f for f, feature in FEATURES.items() if feature.agent == name), None)
    return option is not None and option not in features


def _is_off(feature: str, report: dict | None) -> bool:
    """Whether the device's own settings have it switched off."""
    return FEATURES[feature].agent in ((report or {}).get("off") or [])


def _strip_only(report: dict) -> bool:
    return not report.get("agents") and not report.get("health")


def _reported(reports: dict[str, dict]) -> list[str]:
    """The features that a device's programs work on, whether they succeed or not."""
    on = {a.get("agent") for r in reports.values() for a in r.get("agents") or [] if a.get("state") != "off"}
    return [name for name, feature in FEATURES.items() if feature.agent in on]


def problems(features: list[str], reports: dict[str, dict], now: float, uploads: bool = False) -> list[dict]:
    """What an online device should do but does not: {"part", "text", "kind"}. `part` is a feature, a program
    or its software. `uploads`: pictures arrive from its sentinel. `kind` is "fault", or when nothing broke "setup" (never set up) or "starting"."""
    found = []
    for software in ("sentinel", "assistant"):
        report = reports.get(software)
        wanted = {FEATURES[f].agent: f for f in features if FEATURES[f].software == software and not _is_off(f, report)}
        if report is None:
            if wanted:
                found.append({"part": software, "text": "it has not reported yet", "kind": "setup"})
        elif now - report["seen"] >= ONLINE_SECONDS:
            silence = _minutes(now - report["seen"])
            text = (f"its pictures arrive, but it has not sent its status for {silence}: its alert agent fails or restarts"
                    if uploads and software == "sentinel" else f"nothing from it for {silence}")
            found.append({"part": software, "text": text, "kind": "fault"})
        elif not _strip_only(report):
            expected = {**report, "agents": [a for a in report.get("agents") or [] if not _is_removed_part(a, features)]}
            found += [{**p, "kind": "starting" if p["text"] == STARTING else "fault"} for p in _broken(wanted, expected)]
    return found


def _broken(wanted: dict[str, str], report: dict) -> list[dict]:
    agents = {a.get("agent"): a for a in report.get("agents") or []}
    assistant = agents.get("assistant")
    if assistant and _why_not(assistant, report):  # it runs all the others
        return [{"part": "assistant", "text": _why_not(assistant, report)}]
    found = [{"part": feature, "text": _why_not(agents.get(agent), report)} for agent, feature in wanted.items()]
    found += [{"part": name, "text": _why_not(a, report)} for name, a in agents.items()
              if name not in wanted and a.get("state") == "error"]
    return [p for p in found if p["text"]]


def _why_not(agent: dict | None, report: dict) -> str | None:
    """Why a program does not do its work; None when it does."""
    if agent is None:
        return "the device does not report it"
    state = agent.get("state")
    if state == "stopped" and agent.get("last_error"):
        return f"its program is stopped: {agent['last_error']}"
    if state != "running":
        return {"off": "switched off on the device", "stopped": "its program is stopped",
                "starting": STARTING}.get(state) or agent.get("last_error") or "it failed without a reason"
    limit, updated = HANGS_AFTER.get(agent["agent"]), _unix(agent.get("updated"))
    if limit and updated and report["ts"] - updated > limit:
        return f"its program hangs, without a sign of life for {_minutes(report['ts'] - updated)}"
    return None


def _unix(iso) -> float | None:
    try:
        return datetime.fromisoformat(iso).timestamp()
    except (TypeError, ValueError):
        return None


def _minutes(seconds: float) -> str:
    minutes = max(1, round(seconds / 60))
    return "1 minute" if minutes == 1 else f"{minutes} minutes"
