"""What an agent of the home can be given: data storages and services, each with the tools that read it.

To offer another one, write its tools here and add it to SOURCES; the Agents page of the dashboard then shows it. The tools only
read. What they return goes to OpenAI, so they leave out photos, and the text of the network monitor, which has names of
devices (langchain_agents.py also removes IP and MAC addresses).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Literal, NamedTuple

import httpx

from app.langchain_agents import Reply, Talk, ToolError, by_period
from app.tools import knowledge, transit, weather
from app.tools.alerts import GROUPS, KINDS, chosen, counted
from app.tools.outdoors import DUST, UNITS, Outdoors, by_hour, compared, means

Kind = Literal[("any", *KINDS)]
By = Literal[tuple(GROUPS)]
MAX_DAYS = 31  # of readings
MAX_ALERT_DAYS = 90
MAX_LISTED = 60


@dataclass
class Home:
    """How the tools get at the data."""

    settings: Any
    runtime: Any
    http: Callable[[], httpx.AsyncClient]
    clock: Callable[[], float]
    alerts: Callable[[float], Awaitable[list[dict]]]
    devices: Callable[[], Awaitable[list[dict]]]
    readings: Callable[[str, int, int], Awaitable[list[dict]]]
    temperatures: Any
    microphones: Any
    outdoors: Outdoors

    async def device_with(self, feature: str, device: str) -> str:
        known = [d["name"] for d in await self.devices() if not d["retired"] and feature in d["features"]]
        if not device and len(known) == 1:
            return known[0]
        if device not in known:
            raise ToolError(f"choose one of the devices with this sensor ({feature}): {', '.join(known) or 'there is none'}")
        return device


@dataclass
class Run:
    """One agent at work on one question: what it has read so far."""

    home: Home
    talk: Talk
    reply: Reply
    inside: dict[str, dict] = field(default_factory=dict)  # the dust, by device and hour
    outside: dict = field(default_factory=dict)  # the weather, by hour

    def period(self, start: str, end: str) -> tuple[float, float]:
        since, until = self.talk.moment(start), min(self.talk.moment(end), self.home.clock())
        if not 0 < until - since <= MAX_DAYS * 86400:
            raise ToolError(f"the start must be before the end and before now, and they can be {MAX_DAYS} days apart")
        return since, until


# ---------------------------------------------------------------- data storages


def _alerts(run: Run) -> list:
    talk = run.talk

    async def selected(days: float, kind: str, device: str, active: bool = False) -> list[dict]:
        return chosen(await run.home.alerts(min(max(days, 0.05), MAX_ALERT_DAYS)), None if kind == "any" else kind, device or None, active)

    async def find_alerts(days: float = 7, kind: Kind = "any", device: str = "", only_active: bool = False) -> dict:
        """Alerts of the last days, newest first. Kinds: movement (camera), combined (tasks of the cameras that came true together), air (fine dust above the limit), sensor (air sensor
        unplugged, swapped or silent), device (offline, or a part of it not working), network. An empty device means all."""
        found = await selected(days, kind, device, only_active)
        rows = [{"id": a["id"], "device": a["device"], "kind": a["kind"], "level": a["level"], "title": a["title"],
                 **({"detail": a["detail"]} if a["detail"] and a["kind"] != "network" else {}), "start": talk.when(a["ts"]),
                 **({"still_active": True} if a["active"] else {"lasted_minutes": round((a["end"] - a["ts"]) / 60)} if a["end"] else {})}
                for a in found[:MAX_LISTED]]
        return {"total": len(found), "shown": len(rows), "alerts": rows}

    async def count_alerts(by: By, days: float = 7, kind: Kind = "any", device: str = "") -> dict:
        """How many alerts there were, for each kind, device, level, day, weekday or hour of the day."""
        found = await selected(days, kind, device)
        return {"total": len(found), "by": by, "counts": counted(found, by, talk.zone)}

    return [find_alerts, count_alerts]


def _devices(run: Run) -> list:
    async def devices_now() -> list[dict]:
        """The devices: whether each is online, its options, what does not work, and its alert settings (null: off or automatic)."""
        keys, when = ("armed", "motion_sensitivity", "motion_min_percent", "motion_every_minutes", "pm25_alarm", "pm10_alarm", "pm_photo"), run.talk.when
        return [{"name": d["name"], "online": d["online"], "last_heard": d["ts"] and when(d["ts"]), "options": d["features"],
                 "problems": [f"{p['part']}: {p['text']}" for p in d["problems"]],
                 **({"alert_settings": {k: d["settings"].get(k) for k in keys}} if d.get("settings") else {})}
                for d in await run.home.devices() if not d["retired"]]

    return [devices_now]


def _air(run: Run) -> list:
    talk = run.talk

    async def indoor_air(start: str, end: str, device: str = "") -> dict:
        """The fine dust that the sensor at home measured, from `start` to `end` (local times like 2026-12-27T08:00), at most 31
        days. An empty device: the only one."""
        name = await run.home.device_with("air", device)
        since, until = run.period(start, end)
        rows = [r for r in await run.home.readings(name, int(since), int(until)) if r.get("pm25") is not None or r.get("pm10") is not None]
        if not rows:
            raise ToolError(f"{name} has no readings from this time")
        run.inside.setdefault(name, {}).update(by_hour(rows))
        return {"device": name, "unit": "µg/m³", "readings": len(rows), "average": means(rows, DUST),
                "highest": {key: _highest(rows, key, talk.when) for key in DUST},
                "average_by_period": by_period(rows, DUST, since, until, talk.when)}

    async def air_alarms(days: float = 7) -> list[dict]:
        """The air alarms of the last days (up to 90), newest first, peaks below the alarm that were only photographed, and trouble with an air sensor."""
        found = await run.home.alerts(min(max(days, 0.05), MAX_ALERT_DAYS))
        return [{"id": a["id"], "device": a["device"], "title": a["title"], "detail": a["detail"], "start": talk.when(a["ts"]),
                 "end": "still going on" if a["active"] else a["end"] and talk.when(a["end"])}
                for a in found if a["kind"] in ("air", "sensor")][:40]

    return [indoor_air, air_alarms]


def comparison(run: Run) -> list:
    """For an agent that gets both the air inside and the weather."""
    async def compare_with_outdoors(device: str = "") -> dict:
        """Compares hour by hour the fine dust that indoor_air read with the weather that was read or that another agent attached:
        averages, correlations, and the weather in the hours with the most dust inside. Get both of them before, for the same period."""
        name = await run.home.device_with("air", device)
        if not run.inside.get(name) or not run.outside:
            raise ToolError("first read the same period with indoor_air, and get the weather for it")
        return {"device": name, **compared(run.inside[name], run.outside, run.talk.when)}

    return [compare_with_outdoors]


def _temperature(run: Run) -> list:
    async def room_temperature(hours: int = 24, device: str = "") -> dict:
        """The temperature that a sensor at home measured in the last hours (up to 744), and humidity and air pressure if it
        has them. An empty device: the only one."""
        home, hours, keys = run.home, min(max(hours, 1), MAX_DAYS * 24), ("temperature", "humidity", "pressure")
        name = await home.device_with("temperature", device)
        rows = [r for r in await home.temperatures.rows(home.http(), home.settings.for_device(name), hours) if r.get("temperature") is not None]
        if not rows:
            raise ToolError(f"{name} has no readings from this time")
        until = home.clock()
        return {"device": name, "units": {"temperature": "°C", "humidity": "%", "pressure": "hPa"}, "average": means(rows, keys),
                "latest": {"at": run.talk.when(rows[-1]["ts"]), **means(rows[-1:], keys)},
                "highest": _highest(rows, "temperature", run.talk.when), "lowest": _highest(rows, "temperature", run.talk.when, lowest=True),
                "average_by_period": by_period(rows, keys, until - hours * 3600, until, run.talk.when)}

    return [room_temperature]


def _microphones(run: Run) -> list:
    async def microphone_activity(hours: int = 24, device: str = "") -> dict:
        """What the microphones of a voice assistant noticed in the last hours (up to 744): how long there was sound and how loud (dB),
        commands and alerts by kind. Never what was said: it is not stored. An empty device: the only one."""
        home = run.home
        name = await home.device_with("microphones", device)
        view = await home.microphones.view(home.http(), home.settings.for_device(name), min(max(hours, 1), MAX_DAYS * 24), run.talk.zone)
        return {"device": name, "summary_seconds_and_counts": {k: v for k, v in view["summary"].items() if k != "loudest"},
                "commands_by_hour_of_day": view["by_hour"], "commands_by_kind": view["kinds"],
                "last_events": [{"at": run.talk.when(e["t"]), "kind": e["kind"]} for e in view["events"][:20]]}

    return [microphone_activity]


def _search(collection: Callable[[Any], str], name: str, about: str):
    def tools(run: Run) -> list:
        async def search(query: str) -> dict:
            s = run.home.settings
            return await knowledge.search(run.home.http(), s.qdrant_manager_url, collection(s), query, limit=s.qdrant_search_limit,
                                          api_key=s.qdrant_manager_api_key, timeout=s.qdrant_timeout)
        search.__name__, search.__doc__ = name, about
        return [search]
    return tools


def _highest(rows: list[dict], key: str, when: Callable[[float], str], lowest: bool = False) -> dict | None:
    end = "min" if lowest else "max"
    known = [(r[key] if r.get(f"{key}_{end}") is None else r[f"{key}_{end}"], r["ts"]) for r in rows if r.get(key) is not None]
    if not known:
        return None
    value, ts = min(known) if lowest else max(known)
    return {"value": value, "at": when(ts)}


# ---------------------------------------------------------------- services


def _weather(run: Run) -> list:
    async def outdoor_weather(start: str, end: str) -> dict:
        """The weather and the fine dust outside, from `start` to `end` (local times like 2026-12-27T08:00): up to 91 days back and 6 ahead."""
        hours = await run.home.outdoors.hours(run.talk.moment(start), run.talk.moment(end))
        if not hours:
            raise ToolError("there is nothing for this period")
        run.reply.hours.update(hours)
        run.outside.update(hours)
        rows = [{"ts": ts, **row} for ts, row in hours.items()]
        return {"units": UNITS, "average": means(rows, UNITS),
                "by_period": by_period(rows, UNITS, min(hours), max(hours) + 3600, run.talk.when, shortest=3600)}

    return [outdoor_weather]


def _forecast(run: Run) -> list:
    async def weather_forecast(place: str, days: int = 3) -> dict:
        """The weather now and the forecast of the next days (1 to 7) for a town or place."""
        if not place.strip():
            raise ToolError("name a place")
        return await weather.get_weather(run.home.http(), place, min(max(days, 1), 7), "en")

    return [weather_forecast]


def _transit(run: Run) -> list:
    home = run.home

    def stop(name: str) -> str:
        if not (name or home.runtime.home_stop):
            raise ToolError("no home stop is set; it is on the Settings page. Name a stop")
        return name or home.runtime.home_stop

    async def departures(station: str = "", line: str = "") -> dict:
        """The next trams, buses and trains from a stop in Switzerland, with delays. An empty station: the home stop."""
        return await transit.departures(home.http(), stop(station), line=line, limit=8)

    async def connections(destination: str, origin: str = "", time: str = "") -> dict:
        """Public transport from one place to another. An empty origin: the home stop. `time`: HH:MM, or empty for now."""
        return await transit.connection(home.http(), stop(origin), destination, time=time)

    async def disruptions(line: str = "") -> dict:
        """What disturbs public transport in the area now."""
        s = home.settings
        return await transit.disruptions(home.http(), s.transit_alerts_url, s.opentransportdata_api_key, area=s.transit_area,
                                         terms=[line] if line else [])

    return [departures, connections, disruptions]


class Source(NamedTuple):
    kind: Literal["data", "service"]
    title: str
    about: str
    where: str
    names: tuple[str, ...]  # of its tools, for the role of an agent
    tools: Callable[[Run], list]


SOURCES: dict[str, Source] = {
    "alerts": Source("data", "Alerts", "Movements, air alarms, devices offline, findings on the network", "Azure Cosmos DB",
                     ("find_alerts", "count_alerts"), _alerts),
    "devices": Source("data", "Devices", "Which are online, their options, problems and alert settings", "Azure Cosmos DB", ("devices_now",), _devices),
    "air": Source("data", "Air readings", "Fine dust from the air sensors, and the air alarms", "Azure Cosmos DB", ("indoor_air", "air_alarms"), _air),
    "temperature": Source("data", "Temperature readings", "Temperature, humidity and air pressure in the rooms", "Azure Cosmos DB",
                          ("room_temperature",), _temperature),
    "microphones": Source("data", "Microphone activity", "How loud it was, commands and alerts; never what was said", "Azure Cosmos DB",
                          ("microphone_activity",), _microphones),
    "documents": Source("data", "Notes and documents", "Your own texts in the knowledge base", "Qdrant", ("search_documents",),
                        _search(lambda s: s.qdrant_general_collection, "search_documents", "Search the user's own notes and documents.")),
    "recipes": Source("data", "Recipes", "Your recipes in the knowledge base", "Qdrant", ("search_recipes",),
                      _search(lambda s: s.qdrant_cooking_collection, "search_recipes", "Search the user's own recipes and cooking notes.")),
    "weather": Source("service", "Weather at home", "Weather and fine dust outside, hour by hour, 91 days back and 6 ahead", "Open-Meteo",
                      ("outdoor_weather",), _weather),
    "forecast": Source("service", "Weather anywhere", "Now and the next 7 days, for any place", "Open-Meteo, MET Norway", ("weather_forecast",), _forecast),
    "transit": Source("service", "Public transport", "Departures, connections and disruptions. Your home stop goes to OpenAI",
                      "transport.opendata.ch, opentransportdata.swiss", ("departures", "connections", "disruptions"), _transit),
    "web": Source("service", "Web search", "News, prices and anything else online. OpenAI searches", "OpenAI", ("web_search",),
                  lambda run: [{"type": "web_search"}]),
}
DATA = tuple(k for k, s in SOURCES.items() if s.kind == "data")
SERVICES = tuple(k for k, s in SOURCES.items() if s.kind == "service")
