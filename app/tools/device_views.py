"""The pages that the devices describe themselves and share with the dashboard (app/devicekit has the format;
web/src/DevicePages.tsx shows them). So something new on a device can be seen here without a change here.

Each program of a device sends a copy of its shared pages every five minutes, the voice assistant's also at
once when it is asked for one (device_link.py):

- The sentinel writes it to Cosmos DB: {"id": "<device>-view", "type": "device_view", "ts": ..., "view": {...}}.
- The voice assistant sends it with its status report. It is kept in memory, and in Cosmos DB so that a restart
  of the gateway does not lose it: {"id": "device_view-<device>", "type": "device_view", "name": ..., ...}.

Of what a device sends only what devicekit knows is kept. A copy that can't be used is left out with a line in
the log; it never costs the rest of the report.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Callable

import httpx

from app import devicekit
from app.tools.air import read_doc, upsert_doc
from app.tools.registry import cosmos_ready
from app.tools.sentinel import heard

log = logging.getLogger("gateway.views")

MAX_KEPT = 20
STORE_SECONDS = 240  # copies come every few seconds while a page is open: not every one has to outlast a restart


class Views:
    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self.latest: dict[str, dict] = {}  # of the voice assistants, by device: {"ts", "view"}
        self._stored: dict[str, float] = {}

    async def keep(self, http: httpx.AsyncClient, settings, name: str, sent) -> None:
        """What came from a voice assistant."""
        view = _clean(name, sent)
        if view is None:
            return
        kept = self.latest[name] = {"ts": int(self.clock()), "view": view}
        if len(self.latest) > MAX_KEPT:
            self.forget(min(self.latest, key=lambda n: self.latest[n]["ts"]))
        if not cosmos_ready(settings) or self.clock() - self._stored.get(name, 0.0) < STORE_SECONDS:
            return
        self._stored[name] = self.clock()  # also when it fails: the next try is in a few minutes
        try:
            await upsert_doc(http, settings, {"id": f"device_view-{name}", "type": "device_view", "name": name, **kept})
        except httpx.HTTPError as exc:
            log.warning("the pages of %s were not stored: %s", name, type(exc).__name__)

    def forget(self, name: str) -> None:
        self.latest.pop(name, None)
        self._stored.pop(name, None)

    async def of(self, http: httpx.AsyncClient, settings, name: str) -> list[dict]:
        """One for each program of the device that shares pages: {"software", "ts", "title", "port", "pages"}."""
        sentinel = assistant = None
        if cosmos_ready(settings):
            sentinel, assistant = await asyncio.gather(
                read_doc(http, settings.for_device(name), f"{name}-view"), read_doc(http, settings, f"device_view-{name}"))
        found = []
        if sentinel:
            found.append(("sentinel", heard(sentinel), _clean(name, sentinel.get("view"))))
        assistant = self.latest.get(name) or assistant
        if assistant:
            found.append(("assistant", assistant["ts"], _clean(name, assistant["view"])))
        return [{"software": software, "ts": int(ts), **view} for software, ts, view in found if view]


def _clean(name: str, sent) -> dict | None:
    try:
        return devicekit.clean(sent)
    except devicekit.Unfit as exc:
        log.warning("the pages of %s can't be shown: %s", name, exc)
        return None
