"""The agents of the home: how each is defined, and where the user's changes are kept.

An agent is a role in words, the data storages and services that it can read (agent_sources.py), and the other agents that it can
ask. Three come with the gateway (alert_agent.py, air_agents.py). On the Agents page of the dashboard the user changes them and adds
others. All are run by langchain_agents.py.

One document keeps it, next to the list of devices (tools/registry.py):
  {"id": "agents", "type": "agents", "ttl": -1, "changed": {"air": {"role": "..."}}, "added": {"plants": {"title": "...", ...}}}
Of the three only what differs from the original is stored, so the rest still follows an update of the gateway.
"""

from __future__ import annotations

import asyncio
import re
import unicodedata
from dataclasses import dataclass, replace
from typing import Any

import httpx

from app.agent_sources import DATA, SERVICES, SOURCES, Home, Run, comparison
from app.langchain_agents import Agent, Model, NotAvailable, Reply, Talk, ToolError
from app.tools.air import read_doc, upsert_doc
from app.tools.outdoors import NoWeather
from app.tools.registry import PARTITION, cosmos_ready

DOCUMENT = "agents"
MAX_ADDED = 12
FIELDS = ("title", "about", "role", "report", "data", "services", "asks")


def unwrapped(text: str) -> str:
    """Without the line breaks that only the code needs: the user edits this text."""
    return re.sub(r"(?<!\n)\n(?![\n-]) *", " ", text)


@dataclass(frozen=True)
class Definition:
    key: str
    title: str
    about: str  # what the others can ask it: they read this
    role: str
    data: tuple[str, ...] = ()
    services: tuple[str, ...] = ()
    asks: tuple[str, ...] = ()
    report: str = ""  # only the alerts agent: how to write its report
    needs: tuple[str, ...] = ()  # sources that cannot be taken from it

    def fields(self) -> dict[str, Any]:
        return {f: list(v) if isinstance(v := getattr(self, f), tuple) else v for f in FIELDS}


class Refused(Exception):
    """A change that cannot be; the message says why."""


class HomeAgent(Agent):
    """An agent as it is defined now."""

    def __init__(self, team: "Team", key: str):
        super().__init__(team.model)
        self.team, self.key = team, key

    @property
    def definition(self) -> Definition:
        return self.team.definitions[self.key]

    @property
    def name(self) -> str:
        return self.definition.title

    @property
    def role(self) -> str:
        return self.definition.role

    async def reply(self, talk: Talk, question: str) -> Reply:
        d = self.definition
        if d.services == ("weather",) and not d.data and not d.asks:
            try:
                self.team.home.outdoors.home_town()
            except NoWeather as exc:  # no need to ask the language model
                raise NotAvailable(str(exc)) from None
        return await super().reply(talk, question)

    def tools(self, talk: Talk, reply: Reply) -> list:
        d, run = self.definition, Run(self.team.home, talk, reply)
        tools = [t for key in (*d.data, *d.services) for t in SOURCES[key].tools(run)]
        tools += [self._ask(run, self.team.definitions[key]) for key in d.asks]
        if "air" in d.data and self.team.gets_weather(d):
            tools += comparison(run)
        return tools

    def _ask(self, run: Run, other: Definition):
        async def ask(question: str) -> dict:
            agent = self.team.agents.get(other.key)
            if agent is None:
                raise ToolError("this agent was removed")
            answer = await run.talk.ask(self.name, agent, question)
            run.outside.update(answer.hours)
            return {"answer": answer.text, **({"hours_attached": len(answer.hours)} if answer.hours else {})}
        ask.__name__ = f"ask_{other.key}_agent"
        ask.__doc__ = f"Ask another agent, {other.title}: {other.about}"
        return ask


class Team:
    def __init__(self, model: Model, home: Home, originals: list[Definition]):
        self.model, self.home = model, home
        self.originals = {d.key: d for d in originals}
        self.definitions = dict(self.originals)
        self.agents = {key: HomeAgent(self, key) for key in self.definitions}
        self.version = 0  # another one after each change
        self.loaded = False
        self._lock = asyncio.Lock()

    def gets_weather(self, d: Definition) -> bool:
        return "weather" in d.services or any("weather" in self.definitions[k].services for k in d.asks)

    # ---- stored

    async def load(self, http: httpx.AsyncClient, settings) -> None:
        """Once. Until it worked nothing is changed: that could lose what is stored."""
        async with self._lock:
            await self._load(http, settings)

    async def _load(self, http: httpx.AsyncClient, settings) -> None:
        if self.loaded or not cosmos_ready(settings):
            return
        doc = await read_doc(http, settings.for_device(PARTITION), DOCUMENT) or {}
        found = {key: replace(d, **_known(doc.get("changed", {}).get(key, {}))) for key, d in self.originals.items()}
        found |= {key: Definition(key, **{"title": key, "about": "", "role": "", **_known(entry)}) for key, entry in doc.get("added", {}).items()}
        self._use({key: replace(d, asks=tuple(k for k in d.asks if k in found and k != key)) for key, d in found.items()})
        self.loaded = True

    async def _store(self, http: httpx.AsyncClient, settings, definitions: dict[str, Definition]) -> None:
        """First written, then used: a change that could not be stored is none."""
        if cosmos_ready(settings):
            changed = {key: {f: v for f, v in definitions[key].fields().items() if v != d.fields()[f]} for key, d in self.originals.items()}
            await upsert_doc(http, settings.for_device(PARTITION), {
                "id": DOCUMENT, "type": "agents", "ttl": -1, "ts": int(self.model.clock()), "changed": {k: c for k, c in changed.items() if c},
                "added": {k: d.fields() for k, d in definitions.items() if k not in self.originals}})
        self._use(definitions)

    def _use(self, definitions: dict[str, Definition]) -> None:
        old, self.definitions = self.definitions, definitions
        self.agents = {key: self.agents[key] if old.get(key) == d else HomeAgent(self, key) for key, d in definitions.items()}  # a changed one starts anew
        self.version += 1

    # ---- changed by the user

    async def add(self, http: httpx.AsyncClient, settings, fields: dict) -> str:
        async with self._lock:
            await self._load(http, settings)
            if len(self.definitions) - len(self.originals) >= MAX_ADDED:
                raise Refused(f"There can be {MAX_ADDED} agents of your own.")
            key = _key(fields["title"], self.definitions)
            await self._put(http, settings, Definition(key, **{**fields, **_tuples(fields), "report": ""}))
            return key

    async def change(self, http: httpx.AsyncClient, settings, key: str, fields: dict) -> None:
        async with self._lock:
            await self._load(http, settings)
            now = self.definitions[key]
            fields = {**fields, **_tuples(fields)}
            if not now.report:
                fields["report"] = ""
            elif not fields["report"]:
                raise Refused("Say how it should write the report.")
            if missing := [SOURCES[s].title for s in now.needs if s not in (*fields["data"], *fields["services"])]:
                raise Refused(f"{now.title} cannot work without {missing[0]}.")
            await self._put(http, settings, replace(now, **fields))

    async def remove(self, http: httpx.AsyncClient, settings, key: str) -> None:
        """One of the three is again as it was; another one is gone, also for those that asked it."""
        async with self._lock:
            await self._load(http, settings)
            if key in self.originals:
                return await self._put(http, settings, self.originals[key])
            del (rest := dict(self.definitions))[key]
            await self._store(http, settings, {k: replace(d, asks=tuple(a for a in d.asks if a != key)) for k, d in rest.items()})

    async def _put(self, http: httpx.AsyncClient, settings, d: Definition) -> None:
        after = {**self.definitions, d.key: d}
        for other in after.values():
            if other.key != d.key and other.title.lower() == d.title.lower():
                raise Refused(f"There is already an agent called {other.title}.")
        if unknown := [k for k in d.asks if k not in after]:
            raise Refused(f"There is no agent {unknown[0]}.")
        if not (d.data or d.services or d.asks):
            raise Refused("Choose at least one data storage, service or other agent: without one it knows nothing about your home.")
        if back := _way_back(after, d.key):
            raise Refused(f"{after[back].title} already asks {d.title}, itself or through another agent. Two agents cannot ask each other in a circle.")
        await self._store(http, settings, after)

    # ---- shown

    def shown(self) -> list[dict]:
        return [{"key": d.key, **d.fields(), "needs": list(d.needs), "original": d.key in self.originals,
                 "changed": d.key in self.originals and d != self.originals[d.key]} for d in self.definitions.values()]


def _way_back(definitions: dict[str, Definition], key: str) -> str | None:
    """Of those that `key` asks, one from which a question comes back to it."""
    for first in definitions[key].asks:
        seen, ahead = set(), [first]
        while ahead:
            k = ahead.pop()
            if k == key:
                return first
            if k not in seen:
                seen.add(k)
                ahead += definitions[k].asks
    return None


def _tuples(fields: dict) -> dict:
    """Each once, sources in the order of the catalogue."""
    return {"data": tuple(k for k in DATA if k in fields["data"]), "services": tuple(k for k in SERVICES if k in fields["services"]),
            "asks": tuple(dict.fromkeys(fields["asks"]))}


def _known(stored: dict) -> dict:
    """Without a source that there is no longer."""
    known = {f: v for f, v in stored.items() if f in FIELDS}
    lists = _tuples({"data": (), "services": (), "asks": (), **known})
    return {**known, **{f: v for f, v in lists.items() if f in known}}


def _key(title: str, taken) -> str:
    """Of letters that are allowed in the name of a tool."""
    plain = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode().lower()
    words = re.findall(r"[a-z0-9]+", plain)
    base = "_".join(words[:-1] if len(words) > 1 and words[-1] == "agent" else words)[:32].strip("_") or "own"
    return next(k for k in (base, *(f"{base}_{n}" for n in range(2, 99))) if k not in taken)
