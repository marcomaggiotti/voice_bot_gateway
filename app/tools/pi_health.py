"""How a Raspberry Pi did over time: its temperature, processor, memory and Wi-Fi, and when it was not connected.

Each Pi looks at itself every minute, and makes a document of every five minutes (app/devicekit/pi.py). It keeps
them while it is offline, so afterwards they tell whether it was on but without a connection, or off:

    {"id": "attic-pi_health-1766000100-1a2b3c4d", "type": "pi_health", "ts": 1766000100, "samples": 5, "temperature": 57.9,
     "temperature_max": 60.1, "cpu": 12, "cpu_max": 48, "memory": 25, "disk_free": 79, "wifi_dbm": -52, "weak_power": 0.0,
     "slowed": 0.0, "offline": 2.0, "offline_home": 0.0, "lost": 1, "boot_id": "1a2b3c4d"}

The times are minutes: with too little voltage, with a slowed down processor, without internet, and of these without
the home network. `lost` is how often the connection went, `boot_id` another one after each start of the Pi.

A sentinel writes them to Cosmos DB itself, a voice assistant sends them with its status. Of the time before the first
of them there is what the gateway noticed itself (pi_watch.py).

An interruption is {"from", "to", "minutes", "times", "state"}: how long and how often the Pi was not connected, and why:
  internet    it was on and in the home network, which had no internet
  home        it was on, but not in the home network
  connection  it was on, and one of these: the gateway cannot tell which
  off         it was switched off or frozen, for it had started again
  stopped     it had not, so only its program did not run
  silent      nobody knows yet; `to` is None
"""

from __future__ import annotations

import math

import httpx

from app.tools.air import query, upsert_doc
from app.tools.history import PERIOD, History, grouped, summary_of

QUANTITIES = ("temperature", "cpu", "memory", "wifi_dbm", "disk_free")
LATE_SECONDS = 900  # what has not come after so long does not come at the moment
BAR_SECONDS = (1800, 3600, 7200, 14400, 28800, 86400)
MAX_BARS = 90
MAX_LISTED = 30
RECORDED = ("internet", "home")  # these come from the documents, all others from what is missing between them
ON = (*RECORDED, "connection")


class PiHealth(History):
    type = "pi_health"
    fields = ", ".join("c." + name for name in (
        "ts", "temperature", "temperature_max", "cpu", "cpu_max", "memory", "disk_free", "wifi_dbm", "weak_power", "slowed",
        "offline", "offline_home", "lost", "boot_id"))

    async def keep(self, http: httpx.AsyncClient, settings, periods: list[dict]) -> int:
        """What came with the status of a voice assistant. `settings` are those of the device. How many were stored,
        from the first one on: the device sends the others again."""
        name, stored = settings.air_device_id, 0
        try:
            for p in periods:
                await upsert_doc(http, settings, {**p, "id": f"{name}-{self.type}-{p['ts']}-{p.get('boot_id') or 0}", "type": self.type})
                stored += 1
        except httpx.HTTPError:
            pass
        if stored:
            self.forget(name)
        return stored

    async def view(self, http: httpx.AsyncClient, settings, hours: int) -> dict:
        since, until = self.period(hours)
        rows = await self.rows(http, settings, hours)
        before, noticed = [], []
        if not rows or rows[0]["ts"] - since > PERIOD:  # it was off at that time, or did not record it yet
            before = await self._ask(http, settings, "c.type = 'pi_health' AND c.ts < @until ORDER BY c.ts DESC OFFSET @offset LIMIT @limit",
                                     {"@until": since, "@offset": 0, "@limit": 1})
            if not before:
                noticed = await self._ask(http, settings, "c.type = 'pi_outage' AND (c.ts >= @since OR c.active = true)", {"@since": since})
        recorded = since if before else rows[0]["ts"] if rows else None
        gaps = noticed_outages(noticed, since, recorded, until) + _since(interruptions(before + rows, until), since, until)
        return {
            "device_id": settings.air_device_id, "hours": hours, "since": since, "until": until, "recorded_since": recorded,
            "summary": {q: summary_of(rows, q) for q in QUANTITIES},
            "points": [_point(ts, group) for ts, group in grouped(rows, hours)],
            "connection": {**_connection(before + rows, gaps, recorded, until), "bars": _bars(rows, gaps, since, until),
                           "interruptions": [{**g, "minutes": round(g["minutes"], 1)} for g in gaps[::-1][:MAX_LISTED]]},
            "weak_power_minutes": _total(rows, "weak_power"), "slowed_minutes": _total(rows, "slowed"),
        }

    async def _ask(self, http: httpx.AsyncClient, settings, which: str, values: dict) -> list[dict]:
        return await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container,
                           settings.air_device_id, f"SELECT * FROM c WHERE {which}", [{"name": k, "value": v} for k, v in values.items()])


def _point(ts: int, group: list[dict]) -> dict:
    found = {q: summary_of(group, q) or {} for q in QUANTITIES}
    return {"ts": ts, **{q: f.get("avg") for q, f in found.items()}, **{f"{q}_max": found[q].get("max") for q in ("temperature", "cpu")}}


def _total(rows: list[dict], name: str) -> float | None:
    known = [r[name] for r in rows if r.get(name) is not None]
    return round(sum(known), 1) if known else None


# ---------------------------------------------------------------- the connection


def interruptions(rows: list[dict], until: float) -> list[dict]:
    """When the Pi was not connected, the oldest first."""
    found: list[dict] = []
    end, boot = None, None
    for r in sorted(rows, key=lambda r: r["ts"]):
        if end is not None and r["ts"] > end:
            found.append(_gap(end, r["ts"], "stopped" if boot and boot == r.get("boot_id") else "off"))
        if r.get("offline"):
            _add_offline(found, r)
        end, boot = max(end or 0, r["ts"] + PERIOD), r.get("boot_id")
    if end is not None and until - end > LATE_SECONDS:
        found.append(_gap(end, None, "silent", until))
    return found


def _gap(start: float, end: float | None, state: str, until: float = 0) -> dict:
    return {"from": start, "to": end, "minutes": ((end or until) - start) / 60, "times": 1, "state": state}


def _add_offline(found: list[dict], r: dict) -> None:
    """Five minutes with a missing connection continue those before them."""
    last = found[-1] if found else None
    if not last or last["state"] not in RECORDED or last["to"] < r["ts"]:
        # Not connected again after it was off: that is still the same interruption.
        same = last is not None and last["to"] == r["ts"]
        last = {"from": r["ts"], "minutes": 0.0, "times": 0, "least": 0 if same else 1, "home": 0.0}
        found.append(last)
    last["to"] = r["ts"] + PERIOD
    last["minutes"] += r["offline"]
    last["home"] += r.get("offline_home") or 0
    last["times"] = max(last["times"] + (r.get("lost") or 0), last["least"])
    last["state"] = "home" if 2 * last["home"] >= last["minutes"] else "internet"


def noticed_outages(outages: list[dict], since: float, recorded: float | None, until: float) -> list[dict]:
    """Those that the gateway noticed itself, before the Pi recorded them. Faults of a part of it are no interruptions."""
    causes, found = {"restarted": "off", "connection": "connection"}, []
    for o in sorted((o for o in outages if not o.get("parts")), key=lambda o: o["start"]):
        end = min((at for at in (o["end"], recorded) if at), default=None)
        if o["start"] < (recorded or until) and (end or until) > since:
            found.append(_gap(max(o["start"], since), end, causes.get(o.get("cause"), "silent"), until))
    return found


def _since(gaps: list[dict], since: float, until: float) -> list[dict]:
    """Without what was over by then: only the first one can have begun before."""
    kept = [g for g in gaps if g["to"] is None or g["to"] > since]
    if kept and kept[0]["from"] < since:
        kept[0].update(minutes=((kept[0]["to"] or until) - since) / 60)
        kept[0]["from"] = since
    return [{k: g[k] for k in ("from", "to", "minutes", "times", "state")} for g in kept]


def _connection(rows: list[dict], gaps: list[dict], recorded: float | None, until: float) -> dict:
    offline = sum(g["minutes"] for g in gaps if g["state"] in ON)
    off = sum(g["minutes"] for g in gaps if g["state"] not in ON)
    away = sum(g["minutes"] for g in gaps if recorded is not None and g["from"] >= recorded)
    starts = {r["boot_id"] for r in rows if r.get("boot_id")}
    known = recorded is not None and until > recorded
    return {"times": sum(g["times"] for g in gaps), "offline_minutes": round(offline, 1), "off_minutes": round(off, 1),
            "restarts": max(len(starts) - 1, 0) if rows else None,
            "online_percent": round(max(0.0, 100 - 6000 * away / (until - recorded)), 1) if known else None}


def _bars(rows: list[dict], gaps: list[dict], since: float, until: float) -> list[dict]:
    """The period in equal parts: how many minutes it was connected, on without a connection, and off. What is
    missing is not known."""
    step = next((s for s in BAR_SECONDS if (until - since) / s <= MAX_BARS), BAR_SECONDS[-1])
    start = since // step * step
    bars = [{"ts": start + i * step, "online": 0.0, "offline": 0.0, "off": 0.0} for i in range(math.ceil((until - start) / step))]

    def add(begin: float, end: float, minutes: float, name: str) -> None:
        """Shared among the parts that it lies in."""
        for bar in bars[max(0, int((begin - start) // step)):]:
            if bar["ts"] >= end:
                break
            bar[name] += minutes * (min(end, bar["ts"] + step) - max(begin, bar["ts"])) / (end - begin)

    windows: dict[int, float] = {}
    for r in rows:  # two of the same five minutes, when the Pi restarted in them
        windows[r["ts"]] = min(windows.get(r["ts"], 0) + (r.get("offline") or 0), PERIOD / 60)
    for ts, offline in windows.items():
        add(ts, ts + PERIOD, PERIOD / 60 - offline, "online")
        add(ts, ts + PERIOD, offline, "offline")
    for g in gaps:
        if g["state"] not in RECORDED:
            add(g["from"], g["to"] or until, g["minutes"], "offline" if g["state"] in ON else "off")
    return [{"ts": b["ts"], **{name: round(b[name], 1) for name in ("online", "offline", "off")}} for b in bars]
