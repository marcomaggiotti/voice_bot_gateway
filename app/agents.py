"""A router plus specialist agents, all on the OpenAI Responses API.

Flow for one question:
  1. the router (a small model with a strict JSON schema) picks one agent;
  2. that agent runs a tool loop (its own function tools and/or OpenAI's
     hosted web search) until it produces a spoken-style answer.

Adding an agent = append one `Agent(...)` in `build_agents`.
"""

from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Awaitable, Callable
from zoneinfo import ZoneInfo

import httpx
from openai import AsyncOpenAI

from app import activity
from app.config import Settings
from app.memory import ConversationMemory
from app.runtime import RuntimeSettings
from app.tools import knowledge, transit, weather

log = logging.getLogger("gateway.agents")

Handler = Callable[[dict[str, Any]], Awaitable[Any]]


@dataclass
class FunctionTool:
    name: str
    description: str
    parameters: dict[str, Any]
    handler: Handler

    def spec(self) -> dict[str, Any]:
        return {
            "type": "function",
            "name": self.name,
            "description": self.description,
            "parameters": self.parameters,
            "strict": True,
        }


@dataclass
class Agent:
    name: str
    description: str  # what the router reads
    # May contain {home_location} and {home_stop}; filled in on every request
    # so dashboard changes apply immediately.
    instructions: str
    functions: list[FunctionTool] = field(default_factory=list)
    web_search: bool = False

    def tool_specs(self) -> list[dict[str, Any]]:
        specs = [f.spec() for f in self.functions]
        if self.web_search:
            specs.append({"type": "web_search"})
        return specs


VOICE_STYLE = """\
You are {bot_name}, a voice assistant running on a small speaker. Everything you
write is converted to speech, so:
- Reply in the same language the user spoke.
- Be brief: one to three sentences unless the user asks for detail or steps.
- Plain text only: no markdown, lists with symbols, emoji, URLs or tables.
- Write numbers, units and times the way a person would say them.
- If you are unsure, say so briefly instead of inventing facts.
The current local date and time is {now} ({tz})."""


def _object(properties: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


def build_agents(
    settings: Settings, http: httpx.AsyncClient, runtime: RuntimeSettings
) -> dict[str, Agent]:
    async def weather_tool(args: dict[str, Any]) -> Any:
        location = args.get("location") or runtime.home_location
        if not location:
            return {"error": "No location given and no home location configured."}
        return await weather.get_weather(http, location, args.get("days", 1), args.get("language", "en"))

    def kb_tool(collection: str) -> Handler:
        async def run(args: dict[str, Any]) -> Any:
            return await knowledge.search(
                http,
                settings.qdrant_manager_url,
                collection,
                args["query"],
                limit=settings.qdrant_search_limit,
                api_key=settings.qdrant_manager_api_key,
                timeout=settings.qdrant_timeout,
            )

        return run

    async def departures_tool(args: dict[str, Any]) -> Any:
        station = args.get("station") or runtime.home_stop
        if not station:
            return {"error": "No stop given and no home stop configured."}
        return await transit.departures(
            http, station, line=args.get("line", ""), mode=args.get("mode", ""),
            limit=args.get("limit") or 6,
        )

    async def connection_tool(args: dict[str, Any]) -> Any:
        origin = args.get("origin") or runtime.home_stop
        if not origin:
            return {"error": "No starting point given and no home stop configured."}
        return await transit.connection(http, origin, args["destination"], time=args.get("time", ""))

    async def disruptions_tool(args: dict[str, Any]) -> Any:
        terms = [t for t in (args.get("line"), runtime.home_stop.split(",")[-1].strip()) if t]
        return await transit.disruptions(
            http, settings.transit_alerts_url, settings.opentransportdata_api_key,
            area=settings.transit_area, terms=terms,
        )

    get_weather = FunctionTool(
        name="get_weather",
        description="Current weather and a daily forecast (up to 7 days) for a place.",
        parameters=_object(
            {
                "location": {
                    "type": "string",
                    "description": "City or place name. Empty string means the user's home.",
                },
                "days": {"type": "integer", "description": "Forecast days, 1 to 7."},
                "language": {
                    "type": "string",
                    "description": "ISO-639-1 code of the user's language, e.g. en, it.",
                },
            }
        ),
        handler=weather_tool,
    )
    search_recipes = FunctionTool(
        name="search_recipes",
        description="Search the user's own recipe and cooking knowledge base. "
        "Try this first for any recipe or cooking question.",
        parameters=_object({"query": {"type": "string", "description": "What to look for."}}),
        handler=kb_tool(settings.qdrant_cooking_collection),
    )
    search_knowledge = FunctionTool(
        name="search_knowledge",
        description="Search the user's personal knowledge base (notes and documents).",
        parameters=_object({"query": {"type": "string", "description": "What to look for."}}),
        handler=kb_tool(settings.qdrant_general_collection),
    )

    get_departures = FunctionTool(
        name="get_departures",
        description="Next departures (tram, bus, train) from a stop, with live delays.",
        parameters=_object(
            {
                "station": {"type": "string", "description": "Stop name, e.g. 'Zürich, Bellevue'. Empty = home stop."},
                "line": {"type": "string", "description": "Only this line number, e.g. '11'. Empty = all lines."},
                "mode": {"type": "string", "enum": ["", "tram", "bus", "train"], "description": "Empty = all."},
                "limit": {"type": "integer", "description": "How many departures, 1 to 10."},
            }
        ),
        handler=departures_tool,
    )
    get_connection = FunctionTool(
        name="get_connection",
        description="Public transport connections from one place to another.",
        parameters=_object(
            {
                "origin": {"type": "string", "description": "Start stop or address. Empty = home stop."},
                "destination": {"type": "string", "description": "Destination stop or address."},
                "time": {"type": "string", "description": "Departure time HH:MM, empty = now."},
            }
        ),
        handler=connection_tool,
    )
    get_disruptions = FunctionTool(
        name="get_disruptions",
        description="Current public transport disruptions, accidents and diversions in the area.",
        parameters=_object(
            {"line": {"type": "string", "description": "Line number to focus on, empty for all."}}
        ),
        handler=disruptions_tool,
    )

    agents = [
        Agent(
            name="weather",
            description="Weather, temperature, rain, snow, wind, forecasts.",
            instructions="You answer weather questions using get_weather. "
            "The user's home location is: {home_location}. Use it when no place is named. "
            "Mention conditions and temperatures; add rain chance only if relevant.",
            functions=[get_weather],
        ),
        Agent(
            name="transit",
            description="Public transport in Zurich: next tram, bus or train, timetables, "
            "connections, delays, disruptions and accidents affecting lines.",
            instructions="You help with public transport in {area}. The user's home stop is "
            "{home_stop}; use it when no stop is named. Say departures as minutes from now "
            "(\"tram eleven to Rehalp in four minutes\"), at most three. Mention delays. "
            "For disruptions or accidents call get_disruptions; if it is not configured or "
            "finds nothing relevant and the user asked about accidents, use web search "
            "for current reports (VBZ, ZVV, Stadtpolizei Zürich).",
            functions=[get_departures, get_connection, get_disruptions],
            web_search=True,
        ),
        Agent(
            name="cooking",
            description="Recipes, ingredients, substitutions, cooking times, techniques, meal ideas.",
            instructions="You are a friendly cooking assistant. Call search_recipes first; "
            "prefer the user's own recipes when they match. Otherwise use your knowledge, "
            "or web search for something specific. When guiding through a recipe, give "
            "ingredients first, then at most two or three steps at a time and offer to continue.",
            functions=[search_recipes],
            web_search=True,
        ),
        Agent(
            name="web",
            description="Anything that needs current or online information: news, sports "
            "results, prices, opening hours, events, people in the news, facts that change.",
            instructions="Use web search to answer with up-to-date facts. "
            "Summarise the answer in speech form; never read out links or source lists.",
            web_search=True,
        ),
        Agent(
            name="general",
            description="Small talk, general knowledge, maths, definitions, advice, and "
            "questions about the user's own notes or documents.",
            instructions="Answer from your own knowledge. If the question is about the "
            "user's own notes, documents or personal information, call search_knowledge.",
            functions=[search_knowledge],
        ),
    ]
    return {a.name: a for a in agents}


class Orchestrator:
    def __init__(
        self,
        settings: Settings,
        openai: AsyncOpenAI,
        http: httpx.AsyncClient,
        memory: ConversationMemory,
        runtime: RuntimeSettings,
    ) -> None:
        self.settings = settings
        self.openai = openai
        self.memory = memory
        self.runtime = runtime
        self.agents = build_agents(settings, http, runtime)
        self.default_agent = "general"

    def _style(self) -> str:
        tz = self.settings.bot_timezone
        now = datetime.now(ZoneInfo(tz)).strftime("%A %d %B %Y, %H:%M")
        return VOICE_STYLE.format(bot_name=self.settings.bot_name, now=now, tz=tz)

    def _reasoning(self) -> dict[str, Any]:
        effort = self.settings.reasoning_effort
        return {"reasoning": {"effort": effort}} if effort else {}

    async def route(self, text: str, history: list[dict[str, str]], last_agent: str | None) -> str:
        catalogue = "\n".join(f"- {a.name}: {a.description}" for a in self.agents.values())
        instructions = (
            "Pick the single best agent to answer the user's latest message.\n"
            f"Agents:\n{catalogue}\n"
            "Short follow-ups (\"and tomorrow?\", \"next step\") belong to the agent of the "
            f"previous turn, which was: {last_agent or 'none'}."
        )
        started = time.perf_counter()
        trace = activity.current()
        try:
            resp = await self.openai.responses.create(
                model=self.settings.router_model,
                instructions=instructions,
                input=[*history[-4:], {"role": "user", "content": text}],
                text={
                    "format": {
                        "type": "json_schema",
                        "name": "route",
                        "strict": True,
                        "schema": _object({"agent": {"type": "string", "enum": list(self.agents)}}),
                    }
                },
                **self._reasoning(),
            )
            if trace:
                trace.add_usage(getattr(resp, "usage", None))
            name = json.loads(resp.output_text)["agent"]
        except Exception:  # routing must never take the bot down
            log.exception("routing failed; falling back to %s", self.default_agent)
            return self.default_agent
        finally:
            if trace:
                trace.mark("route", started)
        return name if name in self.agents else self.default_agent

    async def run_agent(self, agent: Agent, text: str, history: list[dict[str, str]]) -> str:
        started = time.perf_counter()
        trace = activity.current()
        details = agent.instructions.format(
            home_location=self.runtime.home_location or "not configured",
            home_stop=self.runtime.home_stop or "not configured",
            area=self.settings.transit_area,
        )
        instructions = f"{self._style()}\n\n{details}"
        tools = agent.tool_specs()
        handlers = {f.name: f.handler for f in agent.functions}
        kwargs: dict[str, Any] = {
            "model": self.settings.agent_model,
            "instructions": instructions,
            **self._reasoning(),
        }
        if tools:
            kwargs["tools"] = tools

        resp = await self.openai.responses.create(
            input=[*history, {"role": "user", "content": text}], **kwargs
        )
        self._observe(trace, resp)
        for _ in range(self.settings.max_tool_rounds):
            calls = [item for item in resp.output if item.type == "function_call"]
            if not calls:
                break
            outputs = []
            for call in calls:
                outputs.append(
                    {
                        "type": "function_call_output",
                        "call_id": call.call_id,
                        "output": await self._call_tool(handlers, call.name, call.arguments),
                    }
                )
            resp = await self.openai.responses.create(
                previous_response_id=resp.id, input=outputs, **kwargs
            )
            self._observe(trace, resp)
        if trace:
            trace.mark("agent", started)
        return resp.output_text.strip() or "Sorry, I don't have an answer for that."

    @staticmethod
    def _observe(trace: activity.Trace | None, resp: Any) -> None:
        if trace is None:
            return
        trace.add_usage(getattr(resp, "usage", None))
        for item in getattr(resp, "output", []) or []:
            if getattr(item, "type", "") == "web_search_call":
                action = getattr(item, "action", None)
                query = getattr(action, "query", None) if action is not None else None
                trace.web_searches.append(query or "(web search)")

    async def _call_tool(self, handlers: dict[str, Handler], name: str, arguments: str) -> str:
        handler = handlers.get(name)
        try:
            args = json.loads(arguments or "{}")
        except ValueError:
            args = {}
        call = activity.ToolCall(name=name, arguments=args)
        started = time.perf_counter()
        if handler is None:
            result: Any = {"error": f"unknown tool {name}"}
        else:
            try:
                result = await handler(args)
            except httpx.HTTPStatusError as exc:
                log.warning("tool %s: HTTP %s from %s", name, exc.response.status_code, exc.request.url)
                result = {
                    "error": f"{name} failed: HTTP {exc.response.status_code} from "
                    f"{exc.request.url.host}: {exc.response.text[:300]}"
                }
            except Exception as exc:
                log.exception("tool %s failed", name)
                result = {"error": f"{name} failed: {type(exc).__name__}: {exc}"[:400]}
        output = json.dumps(result, ensure_ascii=False)
        call.ms = int((time.perf_counter() - started) * 1000)
        call.result = output
        if isinstance(result, dict) and result.get("error"):
            call.error = str(result["error"])
        trace = activity.current()
        if trace:
            trace.tools.append(call)
        return output

    async def answer(self, session_id: str, text: str, agent: str | None = None) -> tuple[str, str]:
        history = self.memory.history(session_id)
        name = agent if agent in self.agents else await self.route(
            text, history, self.memory.last_agent(session_id)
        )
        trace = activity.current()
        if trace:
            trace.question, trace.agent = text, name
        reply = await self.run_agent(self.agents[name], text, history)
        if trace:
            trace.answer = reply
        self.memory.add(session_id, text, reply, name)
        log.info("session=%s agent=%s", session_id, name)
        return name, reply
