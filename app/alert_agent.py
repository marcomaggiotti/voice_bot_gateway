"""The agent of the Alerts page, made with LangChain: it looks up what happened at home and says what it means.

It has tools that only read: the alerts, how many there were and when, the devices and their alert settings. It decides
itself which to use. For the air it asks the air agent (air_agents.py). It writes a report for a period, and answers questions.

What the tools give it goes to OpenAI. So they leave out photos, and what identifies a device on the network:
IP and MAC addresses anywhere, and the text of the network monitor's messages, which has names.
"""

from __future__ import annotations

import asyncio
from typing import Awaitable, Callable, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field

from app import activity
from app.air_agents import AirAgent
from app.langchain_agents import Agent, Model, Reply, Talk
from app.tools.alerts import GROUPS, KINDS, chosen, counted

Kind = Literal[("any", *KINDS)]
By = Literal[tuple(GROUPS)]
MAX_DAYS = 90
MAX_LISTED = 60
MAX_REPORTS = 6

ROLE = """\
You look after the alerts of a home for the person who lives there. Sentinels (Raspberry Pis with a camera, an air
sensor and a network monitor) raise them.

- Count with count_alerts, not by yourself.
- A movement only says that part of the picture changed: a person, a pet, sunlight or a lamp. Nobody was recognised.
- Look for what belongs together: a device that was offline explains missing alerts; many movements at the same hour are a habit.
- The air agent reads the air sensors, and asks the weather agent about the weather outside. Ask it about the cause of an air alarm, and
  whenever the question is about the air, its values or the weather. Give it the device and the times; ask about alarms close
  together at once. Pass on what it found, with its doubts.
- You can only read. If a setting should change, say which one and where: movement and lights on the Alerts page, the
  air alarm on the Air page, options of a device on the Devices page."""

REPORT = """\
Report on the last {days} days. Start with find_alerts and count_alerts, and look closer where something stands out.
If there were air alarms, ask the air agent once what caused them and whether the weather played a part.
Say what matters first: what goes on now, what is unusual, what repeats. If all is calm, say just that."""

Level = Literal["good", "medium", "high", "critical"]


class Finding(BaseModel):
    title: str = Field(description="a few words")
    text: str = Field(description="one or two sentences with the facts: when, how often, how long")
    level: Level = Field(description="how much it needs attention; good: nothing to do")
    alerts: list[str] = Field(description="ids of up to four alerts that show it, exactly as find_alerts gives them; may be empty")


class Report(BaseModel):
    """What happened at home."""

    headline: str = Field(description="the most important thing, in at most twelve words")
    level: Level = Field(description="how much the whole period needs attention now")
    summary: str = Field(description="two to four sentences")
    findings: list[Finding] = Field(description="at most five, the most important first; none if all is calm")
    advice: list[str] = Field(description="at most three things that the user could do; none if there is nothing to do")


class AlertAgent(Agent):
    name = "alerts"
    role = ROLE

    def __init__(self, model: Model, air: AirAgent, alerts: Callable[[float], Awaitable[list[dict]]],
                 devices: Callable[[], Awaitable[list[dict]]]):
        super().__init__(model)
        self.air, self.alerts, self.devices = air, alerts, devices
        self._reports: dict[tuple[float, str], dict] = {}
        self._lock = asyncio.Lock()

    # ---- the report

    def report(self, days: float, zone: ZoneInfo, alerts: list[dict]) -> dict | None:
        """The last one, if there is one. `stale`: something happened since."""
        kept = self._reports.get((days, zone.key))
        if kept is None:
            return None
        by_id = {a["id"]: a for a in alerts}
        findings = [{**f, "alerts": [by_id[i] for i in f["alerts"] if i in by_id][:4]} for f in kept["report"]["findings"]]
        return {**kept["report"], "findings": findings, "talk": kept["talk"], "at": kept["at"], "stale": bool(_state(alerts) - kept["state"])}

    async def write_report(self, days: float, zone: ZoneInfo, again: bool = False) -> None:
        """One at a time: a second page that asks meanwhile gets the same one."""
        async with self._lock:
            alerts = await self.alerts(days)
            last = self.report(days, zone, alerts)
            if last and not last["stale"] and not again:
                return
            talk = Talk(zone)
            result = await self.run(talk, [{"role": "user", "content": REPORT.format(days=f"{days:g}")}], answer=Report)
            report = result["structured_response"].model_dump()
            self._reports.pop((days, zone.key), None)
            self._reports[days, zone.key] = {"report": report, "talk": talk.messages, "at": int(self.model.clock()), "state": _state(alerts)}
            while len(self._reports) > MAX_REPORTS:
                del self._reports[next(iter(self._reports))]
            if trace := activity.current():
                trace.answer = f"{report['headline']}\n{report['summary']}"

    # ---- its tools

    def tools(self, talk: Talk, reply: Reply) -> list:
        async def selected(days: float, kind: str, device: str, active: bool = False) -> list[dict]:
            alerts = await self.alerts(min(max(days, 0.05), MAX_DAYS))
            return chosen(alerts, None if kind == "any" else kind, device or None, active)

        async def find_alerts(days: float = 7, kind: Kind = "any", device: str = "", only_active: bool = False) -> dict:
            """Alerts of the last days, newest first. Kinds: movement (camera), air (fine dust above the limit), sensor (air sensor
            unplugged, swapped or silent), device (offline, or a part of it not working), network. An empty device means all."""
            found = await selected(days, kind, device, only_active)
            rows = [{"id": a["id"], "device": a["device"], "kind": a["kind"], "level": a["level"], "title": a["title"],
                     **({"detail": a["detail"]} if a["detail"] and a["kind"] != "network" else {}), "start": talk.when(a["ts"]),
                     **({"still_active": True} if a["active"] else {"lasted_minutes": round((a["end"] - a["ts"]) / 60)} if a["end"] else {})}
                    for a in found[:MAX_LISTED]]
            return {"total": len(found), "shown": len(rows), "alerts": rows}

        async def count_alerts(by: By, days: float = 7, kind: Kind = "any",
                               device: str = "") -> dict:
            """How many alerts there were, for each kind, device, level, day, weekday or hour of the day."""
            found = await selected(days, kind, device)
            return {"total": len(found), "by": by, "counts": counted(found, by, talk.zone)}

        async def ask_air_agent(question: str) -> dict:
            """Ask the agent that knows the fine dust inside, and compares it with the weather outside. Name the device and the times."""
            return {"answer": (await talk.ask(self.name, self.air, question)).text}

        async def devices_now() -> list[dict]:
            """The devices: whether each is online, its options, what does not work, and its alert settings (null: off or automatic)."""
            keys = ("armed", "motion_sensitivity", "motion_min_percent", "motion_every_minutes", "pm25_alarm", "pm10_alarm")
            return [{"name": d["name"], "online": d["online"], "last_heard": d["ts"] and talk.when(d["ts"]), "options": d["features"],
                     "problems": [f"{p['part']}: {p['text']}" for p in d["problems"]],
                     **({"alert_settings": {k: d["settings"].get(k) for k in keys}} if d.get("settings") else {})}
                    for d in await self.devices() if not d["retired"]]

        return [find_alerts, count_alerts, ask_air_agent, devices_now]


def _state(alerts: list[dict]) -> set[tuple]:
    return {(a["id"], a["active"]) for a in alerts}
