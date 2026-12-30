"""Watches the devices from outside: a Raspberry Pi cannot report its own silence.

Every device on the list (devices.py) is watched, sentinel or voice assistant, unless the user
turned that off for it. Two things are noticed once they have lasted for PI_OFFLINE_MINUTES:

- Nothing arrives from the device: it is off, frozen, without a connection, or its program stopped.
- It reports, but a part of it does not work: the voice assistant does not start, the camera failed...

The outage is recorded and a Telegram message is sent; another follows when all is well again. For a
silent device it says whether the Pi had restarted (it was off or frozen) or had kept running.

One document per outage, in the device's partition, so a restart of the gateway neither forgets an
outage nor announces it twice:
  {"id": "<device>-outage-<start>", "type": "pi_outage", "ts": <start>, "start": <start>, "end": null,
   "active": true, "parts": null | {"camera": "no camera found"}, "cause": null | "restarted" | "connection",
   "home": null | "online" | "silent", "air": false, "told_start": false, "told_end": false}
  parts  what does not work; null: the whole device is silent
  home   whether the other devices still report
  air    a sentinel's air readings still arrive, so only its alert program has stopped

A free Render instance sleeps after 15 minutes without requests, and nothing is watched meanwhile.
A voice assistant that reports every minute keeps it awake.
"""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime
from typing import Awaitable, Callable
from zoneinfo import ZoneInfo

import httpx

from app.tools.air import query, upsert_doc
from app.tools.registry import FEATURES, cosmos_ready

log = logging.getLogger("gateway.watch")

CHECK_SECONDS = 60
# A failed program is tried again every few minutes, and looks well for a moment each time.
STEADY_SECONDS = 420
TELEGRAM_API = "https://api.telegram.org"
NEARBY_SECONDS = 3600  # devices that went silent together: something at home; long before: a coincidence
# The parts that are announced. The sentinel itself announces problems of the air sensor, and an LED
# strip is often switched off on purpose: the dashboard shows those.
PARTS = {
    "camera": "the camera", "temperature": "the temperature sensor", "network": "the network monitor",
    "microphones": "the microphones", "assistant": "the voice assistant", "sentinel": "the sentinel program",
}
CAUSES = {
    "restarted": "It had restarted, so it was switched off, without power or frozen.",
    "connection": "It had kept running, so its connection (Wi-Fi, router or internet) was gone or its program had stopped.",
}
HOME = {
    "online": "Your other devices still report, so your internet works: look at this Pi, its power and its Wi-Fi.",
    "silent": "Your other devices are silent too: your home's power or internet may be down.",
}
AIR_ARRIVES = ("Its air readings still arrive, so the Pi is on and only its alert program has stopped. "
               "To start it again, on the Pi: sudo systemctl restart sentinel-alerts")


class TelegramError(Exception):
    pass


def telegram_ready(settings) -> bool:
    return bool(settings.telegram_bot_token and settings.telegram_chat_id)


async def send_telegram(http: httpx.AsyncClient, settings, text: str, photo: bytes | None = None) -> None:
    """Errors never contain the token, which is part of the URL."""
    for chat in filter(None, (c.strip() for c in settings.telegram_chat_id.split(","))):
        try:
            url = f"{TELEGRAM_API}/bot{settings.telegram_bot_token}/"
            if photo:
                resp = await http.post(url + "sendPhoto", data={"chat_id": chat, "caption": text[:1024]}, files={"photo": ("photo.jpg", photo, "image/jpeg")})
            else:
                resp = await http.post(url + "sendMessage", json={"chat_id": chat, "text": text})
            answer = resp.json()
        except httpx.HTTPError as exc:
            raise TelegramError(f"Telegram unreachable: {type(exc).__name__}") from None
        except ValueError:
            raise TelegramError(f"Telegram answered {resp.status_code}") from None
        if not answer.get("ok"):
            raise TelegramError(f"Telegram refused: {answer.get('description') or resp.status_code}")


def _is_removed(part: str, device: dict) -> bool:
    return part in FEATURES and part not in device["features"]


def duration_text(seconds: float) -> str:
    minutes = max(1, round(seconds / 60))
    days, rest = divmod(minutes, 1440)
    hours, mins = divmod(rest, 60)
    parts = [f"{n} {unit}{'' if n == 1 else 's'}" for n, unit in ((days, "day"), (hours, "hour"), (mins, "minute")) if n]
    return " ".join(parts[:2])


async def _query(http: httpx.AsyncClient, settings, device: str | None, sql: str, since: int) -> list[dict]:
    return await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database,
                       settings.cosmos_container, device, sql, [{"name": "@since", "value": since}])


async def outages(http: httpx.AsyncClient, settings, since: int, devices: list[str]) -> list[dict]:
    """Of the whole home: the outages that started since `since`, plus those still going on; newest first.
    `devices`: the names on the list."""
    sql = "SELECT * FROM c WHERE c.type = 'pi_outage' AND (c.ts >= @since OR c.active = true)"
    try:
        rows = await _query(http, settings, None, sql, since)
    except httpx.HTTPStatusError:
        # Cosmos DB may refuse a query over all devices: ask for one after the other.
        rows = [r for name in devices for r in await _query(http, settings, name, sql, since)]
    rows = [{k: v for k, v in r.items() if not k.startswith("_")} for r in rows]
    return sorted(rows, key=lambda r: r["ts"], reverse=True)


class HomeWatch:
    def __init__(self, settings, http: httpx.AsyncClient, look: Callable[[], Awaitable[dict]],
                 clock: Callable[[], float] = time.time):
        """`look`: the devices as the dashboard lists them (Devices.listing)."""
        self.settings, self.http, self.look, self.clock = settings, http, look, clock
        self.started = clock()
        # By device and kind ("silent" or "parts"): those going on, or ended but not announced yet.
        self.outages: dict[tuple[str, str], dict] = {}
        self._broken: dict[tuple[str, str], tuple[float, float]] = {}  # a part: first and last seen not working
        self._loaded = False
        self._unsaved: set[str] = set()

    async def run(self) -> None:
        while True:
            await asyncio.sleep(CHECK_SECONDS)
            try:
                await self.check()
            except Exception as exc:  # Cosmos DB unreachable says nothing about the devices: try again later
                log.warning("the devices could not be checked: %s", type(exc).__name__)

    async def check(self) -> None:
        listing = await self.look()
        if listing["error"] and cosmos_ready(self.settings):
            return  # it could not be read: that says nothing about the devices either
        devices = {d["name"]: d for d in listing["devices"] if d["watch"]}
        await self._load(list(devices))
        for name, kind in list(self.outages):
            if name not in devices:
                self._end(name, kind, None, tell=False)  # removed, or no longer watched
        for name, device in devices.items():
            if device["ts"]:  # without a first report there is nothing to miss
                await self._check_device(device, [d for d in listing["devices"] if d is not device])
        for key in list(self.outages):
            await self._announce(key)

    async def _load(self, names: list[str]) -> None:
        if self._loaded:
            return
        if cosmos_ready(self.settings):
            for o in await outages(self.http, self.settings, int(self.clock()), names):
                if o.get("active"):
                    self.outages[o["deviceId"], "parts" if o.get("parts") else "silent"] = o
        self._loaded = True

    # ---- what is wrong

    async def _check_device(self, device: dict, others: list[dict]) -> None:
        name = device["name"]
        silent = self._is_silent(device)
        if silent is None:
            return
        if silent:
            # What does not work is not known any more; its own outage takes over.
            self._end(name, "parts", device, tell=False, at=device["ts"])
            if not self._active(name, "silent"):
                self._begin(name, "silent", device["ts"], home=_home(device, others), air=await self._air_arrives(device))
            return
        self._end(name, "silent", device)
        if not device["online"]:
            return  # it may be about to go silent: no news of its parts is not good news
        self._forget_removed(device)
        broken, steady = self._broken_parts(device)
        if broken:
            since = min(self._broken[name, part][0] for part in broken)
            outage = self._active(name, "parts") or self._begin(name, "parts", int(since), parts=broken)
            if set(broken) - set(outage["parts"]):  # one more: say so
                outage.update(parts=broken, told_start=False)
                self._unsaved.add(outage["id"])
        elif steady:
            self._end(name, "parts", device)

    def _is_silent(self, device: dict) -> bool | None:
        """None: not known yet. What reports to the gateway itself could not do so while it was restarting."""
        now, patience = self.clock(), self.settings.pi_offline_minutes * 60
        if now - device["ts"] <= patience:
            return False
        if "sentinel" not in device["software"] and now - self.started <= patience:
            return None
        return True

    def _forget_removed(self, device: dict) -> None:
        """An option that was removed neither fails nor "works again"."""
        name = device["name"]
        for key in [k for k in self._broken if k[0] == name and _is_removed(k[1], device)]:
            del self._broken[key]
        outage = self._active(name, "parts")
        if outage and all(_is_removed(part, device) for part in outage["parts"]):
            self._end(name, "parts", device, tell=False)

    def _broken_parts(self, device: dict) -> tuple[dict[str, str], bool]:
        """The parts that have not worked for long enough to say so, and whether all others work steadily."""
        now, name = self.clock(), device["name"]
        wrong = {p["part"]: p["text"] for p in device["problems"] if p["kind"] == "fault" and p["part"] in PARTS}
        for part in wrong:
            self._broken[name, part] = self._broken.get((name, part), (now, now))[0], now
        for key, (_, last) in list(self._broken.items()):
            if key[0] == name and now - last > STEADY_SECONDS:
                del self._broken[key]
        patience = self.settings.pi_offline_minutes * 60
        broken = {part: text for part, text in wrong.items() if now - self._broken[name, part][0] > patience}
        steady = now - self.started > STEADY_SECONDS and not any(key[0] == name for key in self._broken)
        return broken, steady

    async def _air_arrives(self, device: dict) -> bool:
        """The sentinel's programs report separately: air readings after its last status mean that it is on."""
        if "air" not in device["features"] or not cosmos_ready(self.settings):
            return False
        try:
            return bool(await _query(self.http, self.settings, device["name"],
                                     "SELECT c.ts FROM c WHERE c.type = 'air' AND c.ts >= @since", device["ts"] + 300))
        except httpx.HTTPError:  # it is only a hint
            return False

    # ---- the outages

    def _active(self, name: str, kind: str) -> dict | None:
        outage = self.outages.get((name, kind))
        return outage if outage and outage["active"] else None

    def _begin(self, name: str, kind: str, start: int, parts: dict | None = None, home: str | None = None,
               air: bool = False) -> dict:
        outage = {"id": f"{name}-{'fault' if parts else 'outage'}-{start}", "type": "pi_outage", "deviceId": name,
                  "ts": start, "start": start, "end": None, "active": True, "parts": parts, "cause": None,
                  "home": home, "air": air, "told_start": False, "told_end": False}
        self.outages[name, kind] = outage
        self._unsaved.add(outage["id"])
        log.warning("%s: %s", name, f"not working: {', '.join(parts)}" if parts else "offline")
        return outage

    def _end(self, name: str, kind: str, device: dict | None, tell: bool = True, at: float | None = None) -> None:
        outage = self._active(name, kind)
        if not outage:
            return
        cause = None
        if kind == "silent" and device:
            boot = (device["health"] or {}).get("boot")
            cause = None if not boot else "restarted" if boot > outage["start"] else "connection"
        outage.update(active=False, end=int(at or self.clock()), cause=cause, told_end=not tell)
        self._unsaved.add(outage["id"])
        log.info("%s: %s", name, "back" if kind == "silent" else "works again")

    async def _announce(self, key: tuple[str, str]) -> None:
        """One message for the start and one for the end, each repeated until Telegram takes it."""
        outage = self.outages[key]
        told = "told_start" if outage["active"] else "told_end"
        if not outage[told] and telegram_ready(self.settings):
            try:
                await send_telegram(self.http, self.settings, self.text(outage))
                outage[told] = True
                self._unsaved.add(outage["id"])
            except TelegramError as exc:
                log.warning("outage not announced, will retry: %s", exc)
        await self._save(outage)
        done = outage["told_end"] or not telegram_ready(self.settings)
        if not outage["active"] and done and outage["id"] not in self._unsaved:
            del self.outages[key]

    async def _save(self, outage: dict) -> None:
        if outage["id"] not in self._unsaved:
            return
        if cosmos_ready(self.settings):
            try:
                await upsert_doc(self.http, self.settings.for_device(outage["deviceId"]), outage)
            except httpx.HTTPError as exc:  # e.g. a read-only key: the message still goes out
                log.warning("outage not saved: %s", type(exc).__name__)
                return
        self._unsaved.discard(outage["id"])

    # ---- the messages

    def text(self, outage: dict) -> str:
        name = outage["deviceId"]
        since = datetime.fromtimestamp(outage["start"], ZoneInfo(self.settings.bot_timezone)).strftime("%d %b %H:%M")
        lasted = duration_text((outage["end"] or 0) - outage["start"])
        if outage.get("parts"):
            what = _and([PARTS.get(p, p) for p in outage["parts"]])
            if not outage["active"]:
                return f"✅ {name}: {what} work{_s(outage)} again, after {lasted}."
            why = " ".join(f"{PARTS.get(p, p).removeprefix('the ').capitalize()}: {text}." for p, text in outage["parts"].items())
            return f"⚠️ {name} is on, but {what} {'has' if _s(outage) else 'have'} not worked since {since}. {why}"
        if outage["active"] and outage.get("air"):
            return f"⚠️ {name} has not reported since {since}, so its alerts do not arrive. {AIR_ARRIVES}"
        if outage["active"]:
            return (f"⚠️ {name} is offline: nothing from it since {since}, so its alerts do not arrive. "
                    f"{HOME.get(outage['home'], '')}").rstrip()
        return f"✅ {name} is back after {lasted} (offline since {since}). {CAUSES.get(outage['cause'], '')}".rstrip()


def _home(device: dict, others: list[dict]) -> str | None:
    heard = [d for d in others if d["ts"] and d["ts"] > device["ts"] - NEARBY_SECONDS]
    return None if not heard else "online" if any(d["online"] for d in heard) else "silent"


def _and(words: list[str]) -> str:
    return words[0] if len(words) == 1 else f"{', '.join(words[:-1])} and {words[-1]}"


def _s(outage: dict) -> str:
    """The verb's ending: one part "works", several "work", and so do the microphones."""
    return "s" if len(outage["parts"]) == 1 and "microphones" not in outage["parts"] else ""
