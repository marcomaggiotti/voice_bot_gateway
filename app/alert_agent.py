"""The agent of the Alerts page: it looks up what happened at home and says what it means. For the air it asks the air
agent (air_agents.py). It answers questions, and writes a report for a period.

ALERTS is its original definition: the Agents page of the dashboard can change it (home_agents.py).
"""

from __future__ import annotations

import asyncio
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field

from app import activity
from app.home_agents import Definition, Team, unwrapped
from app.langchain_agents import Talk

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
Start with find_alerts and count_alerts, and look closer where something stands out.
If there were air alarms, ask the air agent once what caused them and whether the weather played a part.
Say what matters first: what goes on now, what is unusual, what repeats. If all is calm, say just that."""

ALERTS = Definition("alerts", "Alerts agent", "What happened at home: movements, alarms and devices that were offline.",
                    unwrapped(ROLE), data=("alerts", "devices"), asks=("air",), report=unwrapped(REPORT), needs=("alerts",))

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


class AlertReports:
    """The last one for each period. One is outdated when something happened since, or an agent was changed."""

    def __init__(self, team: Team):
        self.team = team
        self._reports: dict[tuple[float, str], dict] = {}
        self._lock = asyncio.Lock()

    def report(self, days: float, zone: ZoneInfo, alerts: list[dict]) -> dict | None:
        """The last one, if there is one. `stale`: something happened since."""
        kept = self._reports.get((days, zone.key))
        if kept is None:
            return None
        by_id = {a["id"]: a for a in alerts}
        findings = [{**f, "alerts": [by_id[i] for i in f["alerts"] if i in by_id][:4]} for f in kept["report"]["findings"]]
        return {**kept["report"], "findings": findings, "talk": kept["talk"], "at": kept["at"], "stale": kept["version"] != self.team.version or bool(_state(alerts) - kept["state"])}

    async def write_report(self, days: float, zone: ZoneInfo, again: bool = False) -> None:
        """One at a time: a second page that asks meanwhile gets the same one."""
        async with self._lock:
            alerts = await self.team.home.alerts(days)
            last = self.report(days, zone, alerts)
            if last and not last["stale"] and not again:
                return
            talk = Talk(zone)
            version, agent = self.team.version, self.team.agents["alerts"]
            text = f"Report on the last {days:g} days. {agent.definition.report}"
            result = await agent.run(talk, [{"role": "user", "content": text}], answer=Report)
            report = result["structured_response"].model_dump()
            self._reports.pop((days, zone.key), None)
            self._reports[days, zone.key] = {"report": report, "talk": talk.messages, "at": int(self.team.model.clock()), "state": _state(alerts), "version": version}
            while len(self._reports) > MAX_REPORTS:
                del self._reports[next(iter(self._reports))]
            if trace := activity.current():
                trace.answer = f"{report['headline']}\n{report['summary']}"


def _state(alerts: list[dict]) -> set[tuple]:
    return {(a["id"], a["active"]) for a in alerts}
