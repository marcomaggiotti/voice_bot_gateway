"""Watches the Raspberry Pi sentinels from outside: a Pi cannot report its own silence.

Every sentinel that reports is watched, whatever AIR_DEVICE_ID is. A Pi uploads its status to
Cosmos DB every minute. When none has arrived for PI_OFFLINE_MINUTES, the outage is recorded and
a Telegram message is sent; another follows when the Pi is back, saying whether it had restarted
(it was off or frozen) or had kept running (only its connection was gone).

One document per outage, in the Pi's partition, so a restart of the gateway neither forgets an
outage nor announces it twice:
  {"id": "<device>-outage-<last seen>", "type": "pi_outage", "ts": <last seen>, "start": <last seen>,
   "end": null, "active": true, "cause": null | "restarted" | "connection", "home": null | "online" |
   "silent", "told_start": false, "told_end": false}

A free Render instance sleeps after 15 minutes without requests, and nothing is watched
meanwhile. Drago's open request (GET /v1/lights) keeps it awake.
"""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime
from typing import Callable
from zoneinfo import ZoneInfo

import httpx

from app.tools.air import query, read_doc, upsert_doc

log = logging.getLogger("gateway.watch")

CHECK_SECONDS = 60
FIND_SECONDS = 600  # how often to look for sentinels that are not watched yet
RETIRED_SECONDS = 7 * 86400  # a Pi silent for longer was renamed or put away
TELEGRAM_API = "https://api.telegram.org"
CAUSES = {
    "restarted": "It had restarted, so it was switched off, without power or frozen.",
    "connection": "It had kept running, so only its connection (Wi-Fi, router or internet) was gone.",
}
HOME = {
    "online": "Drago is still connected, so your internet works: look at the Pi, its power and its Wi-Fi.",
    "silent": "Drago is silent too: your home's power or internet may be down.",
}


class TelegramError(Exception):
    pass


def telegram_ready(settings) -> bool:
    return bool(settings.telegram_bot_token and settings.telegram_chat_id)


async def send_telegram(http: httpx.AsyncClient, settings, text: str) -> None:
    """Errors never contain the token, which is part of the URL."""
    for chat in filter(None, (c.strip() for c in settings.telegram_chat_id.split(","))):
        try:
            resp = await http.post(f"{TELEGRAM_API}/bot{settings.telegram_bot_token}/sendMessage",
                                   json={"chat_id": chat, "text": text})
            answer = resp.json()
        except httpx.HTTPError as exc:
            raise TelegramError(f"Telegram unreachable: {type(exc).__name__}") from None
        except ValueError:
            raise TelegramError(f"Telegram answered {resp.status_code}") from None
        if not answer.get("ok"):
            raise TelegramError(f"Telegram refused: {answer.get('description') or resp.status_code}")


def duration_text(seconds: float) -> str:
    minutes = max(1, round(seconds / 60))
    days, rest = divmod(minutes, 1440)
    hours, mins = divmod(rest, 60)
    parts = [f"{n} {unit}{'' if n == 1 else 's'}" for n, unit in ((days, "day"), (hours, "hour"), (mins, "minute")) if n]
    return " ".join(parts[:2])


async def outages(http: httpx.AsyncClient, settings, since: int) -> list[dict]:
    """The outages that started since `since`, plus one still going on; newest first."""
    rows = await query(
        http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container,
        settings.air_device_id,
        "SELECT * FROM c WHERE c.type = 'pi_outage' AND (c.ts >= @since OR c.active = true)",
        [{"name": "@since", "value": since}])
    rows = [{k: v for k, v in r.items() if not k.startswith("_")} for r in rows]
    return sorted(rows, key=lambda r: r["ts"], reverse=True)


async def reporting(http: httpx.AsyncClient, settings, since: int) -> set[str]:
    """The names of all sentinels heard from since `since`."""
    rows = await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database,
                       settings.cosmos_container, None,
                       "SELECT c.deviceId FROM c WHERE c.type = 'pi_status' AND c._ts >= @since",
                       [{"name": "@since", "value": since}])
    return {r["deviceId"] for r in rows}


class HomeWatch:
    """A PiWatch for each sentinel: the one of AIR_DEVICE_ID, and all others that report."""

    def __init__(self, settings, http: httpx.AsyncClient, strips: Callable[[], list[dict]] = list,
                 clock: Callable[[], float] = time.time):
        self.settings, self.http, self.strips, self.clock = settings, http, strips, clock
        self.pis: dict[str, PiWatch] = {}
        self._looked = float("-inf")

    async def run(self) -> None:
        while True:
            await asyncio.sleep(CHECK_SECONDS)
            await self.check()

    async def check(self) -> None:
        if not (self.settings.cosmos_endpoint and self.settings.cosmos_key):
            return
        await self._find()
        for name, pi in self.pis.items():
            try:
                await pi.check()
            except Exception as exc:  # Cosmos DB unreachable says nothing about the Pi: try again later
                log.warning("the Pi %s could not be checked: %s", name, type(exc).__name__)

    async def _find(self) -> None:
        now = self.clock()
        if now - self._looked < FIND_SECONDS:
            return
        self._looked = now
        names = {self.settings.air_device_id}
        try:
            names |= await reporting(self.http, self.settings, int(now) - RETIRED_SECONDS)
        except Exception as exc:  # the known ones are still watched
            log.warning("other sentinels could not be looked up: %s", type(exc).__name__)
        for name in sorted(names - self.pis.keys()):
            self.pis[name] = PiWatch(self.settings.for_device(name), self.http, self.strips, self.clock)


class PiWatch:
    """Watches one Pi: the settings' air_device_id."""

    def __init__(self, settings, http: httpx.AsyncClient, strips: Callable[[], list[dict]] = list,
                 clock: Callable[[], float] = time.time):
        """`strips`: the LED strips that checked in with the gateway, to tell a Pi problem from a
        home without internet."""
        self.settings, self.http, self.strips, self.clock = settings, http, strips, clock
        self.outage: dict | None = None  # the one going on, or ended but not announced yet
        self._loaded = False
        self._unsaved = False

    async def check(self) -> None:
        s = self.settings
        status = await read_doc(self.http, s, f"{s.air_device_id}-status")
        if not status:
            return  # this Pi never reported
        if not self._loaded:
            self.outage = next((o for o in await outages(self.http, s, int(self.clock())) if o.get("active")), None)
            self._loaded = True
        # _ts is Cosmos DB's own clock: the Pi's may be wrong after a power cut.
        seen = float(status.get("_ts") or status.get("ts") or 0)
        offline = self.clock() - seen > s.pi_offline_minutes * 60
        if offline and not (self.outage and self.outage["active"]):
            self._start(seen)
        elif not offline and self.outage and self.outage["active"]:
            self._end(status)
        if self.outage:
            await self._announce()
            await self._save()
            if not self.outage["active"] and not self._unsaved and (self.outage["told_end"] or not telegram_ready(s)):
                self.outage = None

    def _start(self, seen: float) -> None:
        device, strips = self.settings.air_device_id, self.strips()
        home = None if not strips else "silent" if all(x["away"] for x in strips) else "online"
        self.outage = {"id": f"{device}-outage-{int(seen)}", "type": "pi_outage", "ts": int(seen), "start": int(seen),
                       "end": None, "active": True, "cause": None, "home": home, "told_start": False, "told_end": False}
        self._unsaved = True
        log.warning("the Pi %s is offline", device)

    def _end(self, status: dict) -> None:
        boot = (status.get("health") or {}).get("boot")
        cause = None if not boot else "restarted" if boot > self.outage["start"] else "connection"
        self.outage.update(active=False, end=int(self.clock()), cause=cause)
        self._unsaved = True
        log.info("the Pi %s is back", self.settings.air_device_id)

    async def _announce(self) -> None:
        """One message for the start and one for the end, each repeated until Telegram takes it."""
        key = "told_start" if self.outage["active"] else "told_end"
        if self.outage[key] or not telegram_ready(self.settings):
            return
        try:
            await send_telegram(self.http, self.settings, self._text())
        except TelegramError as exc:
            log.warning("outage not announced, will retry: %s", exc)
            return
        self.outage[key] = True
        self._unsaved = True

    def _text(self) -> str:
        o, name = self.outage, self.settings.air_device_id
        since = datetime.fromtimestamp(o["start"], ZoneInfo(self.settings.bot_timezone)).strftime("%d %b %H:%M")
        if o["active"]:
            text = f"⚠️ {name} is offline: nothing from this Pi since {since}. Its movement and air alerts are not arriving."
            return f"{text} {HOME[o['home']]}" if o["home"] else text
        text = f"✅ {name} is back after {duration_text(o['end'] - o['start'])} (offline since {since})."
        return f"{text} {CAUSES[o['cause']]}" if o["cause"] else text

    async def _save(self) -> None:
        if not self._unsaved:
            return
        try:
            await upsert_doc(self.http, self.settings, self.outage)
        except httpx.HTTPError as exc:  # e.g. a read-only key: the message still goes out
            log.warning("outage not saved: %s", type(exc).__name__)
            return
        self._unsaved = False
