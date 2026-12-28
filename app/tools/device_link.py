"""What the dashboard asks of a device: to change one of its settings, press one of its buttons, or send a
fresh copy of its pages (device_views.py).

The gateway cannot reach a Raspberry Pi behind a home router, so the device asks, with long polling:

    PUT /v1/devices/<name>/changes?wait=25
        {"done": {"id": 1766000000123, "error": null}, "view": {...}}       both only when there is something to say
    -> {"seq": 1766000000124, "view": true,
        "change": {"id": 1766000000124, "method": "PUT", "path": "/api/audio", "body": {"master_volume": 40}} | null}

It is answered at once when there is a change or a copy is wanted, otherwise after `wait` seconds. The device
decides what it does: only what one of its own pages offers (devicekit.permitted). It then asks again, with what
came of it, and the dashboard's request, which waited for that, is answered.

A change is handed out once and at most once. One that nobody waits for any more is not handed out, so nothing
happens on a device long after a click. All this is in memory: a restart of the gateway forgets a change that was
under way, and the dashboard says that there was no answer.
"""

from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from typing import Awaitable, Callable

MAX_WAIT = 30.0        # longest a device's request is held open
ANSWER_SECONDS = 25.0  # so long the dashboard waits for what came of a change: a device may have to look for its strip
VIEW_SECONDS = 4.0     # and for a fresh copy of the pages
AWAY_SECONDS = 45.0    # a device that has not asked for so long is not connected; a change may keep it busy for a while
MAX_DEVICES = 20
MAX_WAITING = 5        # changes for one device


class NotConnected(Exception):
    """The device does not ask for changes now, so it did not get this one."""


class NoAnswer(Exception):
    """The device got the change, but did not say what came of it."""


class Declined(Exception):
    """The device did not do it; the message is its own."""


class _Change:
    def __init__(self, number: int, method: str, path: str, body):
        self.number, self.handed_out = number, False
        self.words = {"id": number, "method": method, "path": path, "body": body}
        self.done: asyncio.Future[str | None] = asyncio.get_running_loop().create_future()


class _Device:
    def __init__(self) -> None:
        self.seen = 0.0  # when it last asked, or was answered
        self.asking: object | None = None  # its open request; an older one that is still open gets nothing any more
        self.changes: list[_Change] = []
        self.views: list[asyncio.Future[None]] = []  # who waits for a copy of the pages
        self.view_asked = False
        self.news = asyncio.Event()

    def wake(self) -> None:
        self.news.set()


class DeviceLink:
    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self.devices: OrderedDict[str, _Device] = OrderedDict()
        self._last = 0

    # ---- the dashboard

    def connected(self, name: str) -> bool:
        device = self.devices.get(name)
        return device is not None and (device.asking is not None or self.clock() - device.seen < AWAY_SECONDS)

    async def change(self, name: str, method: str, path: str, body) -> None:
        """Returns once the device has done it."""
        if not self.connected(name):
            raise NotConnected
        device = self.devices[name]
        if len(device.changes) >= MAX_WAITING:
            raise Declined("There are changes that it has not made yet. Try again in a moment.")
        change = _Change(self._number(), method, path, body)
        device.changes.append(change)
        device.wake()
        try:
            error = await asyncio.wait_for(change.done, ANSWER_SECONDS)
        except asyncio.TimeoutError:
            raise (NoAnswer if change.handed_out else NotConnected) from None
        finally:
            device.changes.remove(change)
        if error:
            raise Declined(error)

    async def fresh_view(self, name: str) -> None:
        """Asks for a copy of its pages, and waits a moment for it. Without one, the last copy has to do."""
        if not self.connected(name):
            return
        device = self.devices[name]
        arrived: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        device.views.append(arrived)
        device.view_asked = False
        device.wake()
        try:
            await asyncio.wait_for(arrived, VIEW_SECONDS)
        except asyncio.TimeoutError:
            pass
        finally:
            if arrived in device.views:
                device.views.remove(arrived)

    # ---- the device

    def done(self, name: str, number: int, error: str | None) -> None:
        for change in self.devices[name].changes if name in self.devices else ():
            if change.number == number and not change.done.done():
                change.done.set_result(error)

    def view_arrived(self, name: str) -> None:
        for arrived in self.devices[name].views if name in self.devices else ():
            if not arrived.done():
                arrived.set_result(None)

    async def ask(self, name: str, wait: float, gone: Callable[[], Awaitable[bool]] | None = None) -> dict:
        """What there is to do for the device. `gone`: whether it has hung up meanwhile."""
        device = self._known(name)
        me = device.asking = object()
        device.seen = self.clock()
        until = asyncio.get_running_loop().time() + min(max(wait, 0), MAX_WAIT)
        try:
            while device.asking is me:
                found = self._next(device)
                if found and not (gone and await gone()) and device.asking is me:
                    return self._hand_out(device, found)
                left = until - asyncio.get_running_loop().time()
                if found or left <= 0:
                    break
                device.news.clear()
                try:
                    await asyncio.wait_for(device.news.wait(), left)
                except asyncio.TimeoutError:
                    pass
            return {"seq": self._last, "change": None, "view": False}
        finally:
            if device.asking is me:
                device.asking = None
            device.seen = self.clock()

    def _known(self, name: str) -> _Device:
        device = self.devices.setdefault(name, _Device())
        self.devices.move_to_end(name)
        while len(self.devices) > MAX_DEVICES:
            self.devices.popitem(last=False)
        if device.asking is not None:  # it started again, or its connection broke: only the newest request counts
            device.asking = None
            device.wake()
        return device

    @staticmethod
    def _next(device: _Device) -> list[_Change] | bool:
        """Something to do: a change that somebody waits for, or a copy of the pages."""
        waiting = [c for c in device.changes if not c.handed_out and not c.done.done()]
        return waiting[:1] or (bool(device.views) and not device.view_asked)

    def _hand_out(self, device: _Device, found: list[_Change] | bool) -> dict:
        change = found[0] if isinstance(found, list) else None
        if change:
            change.handed_out = True
        wanted = bool(device.views) and not device.view_asked
        device.view_asked = device.view_asked or wanted
        return {"seq": change.number if change else self._last, "change": change and change.words, "view": wanted}

    def _number(self) -> int:
        """Later than those of the gateway before a restart, which a device may still answer."""
        self._last = max(self._last + 1, int(self.clock() * 1000))
        return self._last
