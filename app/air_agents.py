"""Two agents that talk to each other: one about the air in the home, one about the weather outside.

The air agent reads the fine dust that the sensors at home measure. To find out whether it has to do with the weather, it
asks the weather agent about the same time, and compares the two hour by hour. The numbers of the comparison are computed
(app/tools/outdoors.py); what they mean is for the agent to say.
"""

from __future__ import annotations

from typing import Awaitable, Callable

from app.langchain_agents import Agent, Model, NotAvailable, Reply, Talk, ToolError, by_period
from app.tools.outdoors import DUST, UNITS, NoWeather, Outdoors, by_hour, compared, means

MAX_DAYS = 31

AIR_ROLE = """\
You look after the fine dust (PM2.5 and PM10, in µg/m³) inside a home. The person who lives there or the alerts agent asks you.

- Read the sensors with indoor_air, and find alarms with air_alarms. Give numbers with their time.
- For the cause of an alarm, for an analysis of the readings, or when the weather is mentioned: ask the weather agent about the same
  period, then use compare_with_outdoors. Take at least a day around an alarm, so that there are calm hours to compare with.
- Dust inside that follows the dust outside, and stays below it, comes in from outside. A short peak far above the value outside
  has its source inside, whatever the weather: cooking, candles, smoke, cleaning.
- Outside, dust collects in cold, still air, and wind and rain clear it. The sensor reads too high in very humid air, above 70 %;
  the humidity outside says little about the one in heated rooms.
- A correlation is not a cause. Say how sure you are, and when there are too few hours to tell.
- The WHO's guideline for 24 hours is 15 µg/m³ for PM2.5 and 45 for PM10. The values outside are calculated for the town.
- If the weather agent cannot help, say so in one sentence and answer from the readings alone.
- At most 150 words."""

WEATHER_ROLE = """\
You report the weather and the fine dust outside a home, hour by hour, in the past days and the next. The air agent asks you: it compares
them with the air inside.

- Call outdoor_weather for exactly the period asked about. The hours that it reads are attached to your answer, so do not list them.
- Say what matters for fine dust: temperature, wind, rain, humidity, the dust outside, and when they changed.
- The values are calculated by weather models for the town, not measured at the house.
- Only the weather: what it means for the air inside is for the air agent to say.
- At most 100 words."""


class WeatherAgent(Agent):
    name = "weather"
    role = WEATHER_ROLE

    def __init__(self, model: Model, outdoors: Outdoors):
        super().__init__(model)
        self.outdoors = outdoors

    async def reply(self, talk: Talk, question: str) -> Reply:
        try:
            self.outdoors.home_town()
        except NoWeather as exc:  # no need to ask the language model
            raise NotAvailable(str(exc)) from None
        return await super().reply(talk, question)

    def tools(self, talk: Talk, reply: Reply) -> list:
        async def outdoor_weather(start: str, end: str) -> dict:
            """The weather and the fine dust outside, from `start` to `end` (local times like 2026-12-27T08:00): up to 91 days back and 6 ahead."""
            since, until = talk.moment(start), talk.moment(end)
            hours = await self.outdoors.hours(since, until)
            if not hours:
                raise ToolError("there is nothing for this period")
            reply.hours.update(hours)
            rows = [{"ts": ts, **row} for ts, row in hours.items()]
            return {"units": UNITS, "average": means(rows, UNITS),
                    "by_period": by_period(rows, UNITS, min(hours), max(hours) + 3600, talk.when, shortest=3600)}

        return [outdoor_weather]


class AirAgent(Agent):
    name = "air"
    role = AIR_ROLE

    def __init__(self, model: Model, weather: WeatherAgent, alerts: Callable[[float], Awaitable[list[dict]]],
                 devices: Callable[[], Awaitable[list[dict]]], readings: Callable[[str, int, int], Awaitable[list[dict]]]):
        super().__init__(model)
        self.weather, self.alerts, self.devices, self.readings = weather, alerts, devices, readings

    def tools(self, talk: Talk, reply: Reply) -> list:
        inside: dict[str, dict] = {}  # what was read for this question: by device and hour
        outside: dict = {}

        async def the_sensor(device: str) -> str:
            known = [d["name"] for d in await self.devices() if not d["retired"] and "air" in d["features"]]
            if not device and len(known) == 1:
                return known[0]
            if device not in known:
                raise ToolError(f"choose one of the devices with an air sensor: {', '.join(known) or 'there is none'}")
            return device

        async def indoor_air(start: str, end: str, device: str = "") -> dict:
            """The fine dust that the sensor at home measured, from `start` to `end` (local times like 2026-12-27T08:00), at most 31
            days. An empty device: the only one."""
            name, since, until = await the_sensor(device), talk.moment(start), min(talk.moment(end), self.model.clock())
            if not 0 < until - since <= MAX_DAYS * 86400:
                raise ToolError(f"the start must be before the end and before now, and they can be {MAX_DAYS} days apart")
            rows = [r for r in await self.readings(name, int(since), int(until)) if r.get("pm25") is not None or r.get("pm10") is not None]
            if not rows:
                raise ToolError(f"{name} has no readings from this time")
            inside.setdefault(name, {}).update(by_hour(rows))
            return {"device": name, "unit": "µg/m³", "readings": len(rows), "average": means(rows, DUST),
                    "highest": {key: _highest(rows, key, talk.when) for key in DUST},
                    "average_by_period": by_period(rows, DUST, since, until, talk.when)}

        async def air_alarms(days: float = 7) -> list[dict]:
            """The air alarms of the last days (up to 90), newest first, and trouble with an air sensor."""
            found = await self.alerts(min(max(days, 0.05), 90))
            return [{"id": a["id"], "device": a["device"], "title": a["title"], "detail": a["detail"], "start": talk.when(a["ts"]),
                     "end": "still going on" if a["active"] else a["end"] and talk.when(a["end"])}
                    for a in found if a["kind"] in ("air", "sensor")][:40]

        async def ask_weather_agent(question: str) -> dict:
            """Ask the agent that knows the weather and the fine dust outside. Name the period with date and times."""
            answer = await talk.ask(self.name, self.weather, question)
            outside.update(answer.hours)
            return {"answer": answer.text, "hours_attached": len(answer.hours)}

        async def compare_with_outdoors(device: str = "") -> dict:
            """Compares hour by hour what indoor_air read with what the weather agent attached: averages, correlations, and
            the weather in the hours with the most dust inside. Use both of them before, for the same period."""
            name = await the_sensor(device)
            if not inside.get(name) or not outside:
                raise ToolError("first read the same period with indoor_air and ask the weather agent about it")
            return {"device": name, **compared(inside[name], outside, talk.when)}

        return [indoor_air, air_alarms, ask_weather_agent, compare_with_outdoors]


def _highest(rows: list[dict], key: str, when: Callable[[float], str]) -> dict | None:
    known = [(r.get(f"{key}_max") or r[key], r["ts"]) for r in rows if r.get(key) is not None]
    if not known:
        return None
    value, ts = max(known)
    return {"value": value, "at": when(ts)}
