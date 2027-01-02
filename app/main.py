"""Voice bot gateway: the Raspberry Pi sends speech or text, gets an answer back.

Bot endpoints (X-API-Key: GATEWAY_API_KEY or ADMIN_API_KEY)
  POST /v1/ask              {"text": "...", "session_id": "..."} -> JSON answer
  POST /v1/voice            multipart audio upload -> spoken answer (audio body)
                            or JSON with ?reply=json
  POST /v1/reset            forget a session's conversation
  GET  /v1/agents           the agents the router can pick from
  PUT  /v1/music/now-playing   {"player", "playing", "paused", "station", "category", "title"}:
                            what the radio plays; answers with its music style and the colours
                            for the LED strip (at least 3, shown one after the other, fading)
  GET  /v1/music/now-playing?player=   the same, for the dashboard or another device
  GET  /v1/music/styles     every style with its colours and timings
  GET  /v1/lights?after=&wait=&strip=   alarm lights for an LED strip (long polling: answers
                            when the alarm changes, or after `wait` s): white and red on a movement

Dashboard endpoints (X-API-Key: ADMIN_API_KEY)
  GET  /v1/admin/overview   stats, settings and service status
  GET  /v1/admin/requests   recent requests, newest first (?after_id= for polling)
  GET  /v1/admin/requests/{id}
  GET/PUT /v1/admin/settings     home stop and home location
  GET  /v1/admin/stations?q=     stop search, for picking the home stop
  GET  /v1/admin/alerts          all alerts of the home, and the agent's last report on them
  GET  /v1/admin/alerts/details  one alert with its photo's description, the air and the weather (app/tools/alert_details.py)
  POST /v1/admin/alerts/report   {"days": 7} the agent looks again and reports (app/alert_agent.py)
  POST /v1/admin/alerts/ask      {"text"} a question about the alerts; `talk`: what the agents asked each other
  GET  /v1/admin/air/table       the readings as rows with statistics, for the table and its export
  POST /v1/admin/air/ask         {"text"} a question to the air agent, which asks the weather agent (app/air_agents.py)
  GET/POST /v1/admin/agents      the agents of the home, and what they can read; add one (app/home_agents.py)
  PUT/DELETE /v1/admin/agents/{key}      change it; remove it, or have the original again; POST .../ask asks it
  GET  /v1/admin/transit         live departures from the home stop + disruptions
  GET  /v1/admin/knowledge       qdrant-manager collections
  GET  /v1/admin/knowledge/...   what is stored: documents, entries (search), one entry's embedding
  GET  /v1/admin/devices         the Raspberry Pis, the options of each and how it is doing
  POST /v1/admin/devices         {"name", "features": ["camera", "air", ...]} add a device
  PUT/DELETE /v1/admin/devices/{name}   change its options, or whether it is watched; remove it
  PUT  /v1/admin/devices/{name}/sensors/{option}   {"id", "brand", "model"} what the user calls a sensor of it
  POST /v1/admin/devices/{name}/check    asks it to report now
  GET  /v1/admin/devices/{name}/view     the pages that it describes itself (app/devicekit); ?fresh=true asks it
                                 for a new copy, if it is connected
  POST /v1/admin/devices/{name}/changes  {"method", "path", "body"} a setting or a button on one of these pages:
                                 the device does it, or says why not (app/tools/device_link.py)
  GET  /v1/admin/devices/{name}/health?hours=    how its Raspberry Pi did: temperature, processor, memory, Wi-Fi,
                                 and when it was not connected (app/tools/pi_health.py)
  GET  /v1/admin/devices/{name}/setup    the steps that set it up, for each of its programs
  GET  /v1/admin/devices/outages when devices were offline or a part of them did not work, and
                                 whether Telegram is set up; POST .../outages/test sends a message
  PUT  /v1/devices/{name}/status a Pi reports how it is doing
  PUT  /v1/devices/{name}/microphones  and what its microphones do: loudness, commands, alerts
  PUT  /v1/devices/{name}/changes?wait=  asks what the dashboard wants of it (long polling), and says what came of it
  GET  /v1/admin/microphones?device=&hours=&tz=  their state, activity and statistics
  GET  /v1/admin/temperature?device=&hours=  the readings of a sentinel's temperature sensor
Everything below about a sentinel, /v1/air included, takes ?device=<name>; without it, it is
about AIR_DEVICE_ID.
  GET  /v1/admin/sentinel        the Raspberry Pi sentinel: agents, collection frequency,
                                 network devices, findings and events (from Cosmos DB)
  GET  /v1/admin/sentinel/pictures       the camera's pictures, each with its tag (movement, air
                                 alarm, air sensor): ?tag=, and the same as the next one. A
                                 movement also has signed links to its clip in the media storage
  GET  /v1/admin/sentinel/pictures/{id}/place   where a picture is in that list, with the same ?tag= and period:
                                 how many are newer; null if it is not in it
  GET  /v1/admin/sentinel/descriptions?ids=&ids=  what the detection program wrote about these photos
  POST /v1/admin/photos/summary  {"start", "end", "tz", "device"}: what all descriptions of a period say together (app/photo_summary.py)
  GET  /v1/admin/tagging?tz=     what the user tagged in the photos of a camera, and the list of what can happen (app/tools/photo_tags.py).
                                 With ?tagged=all|none|any|secure|insecure|<key of a name>, /pictures has the tags and only those photos
  GET, PUT /v1/admin/tagging/photos/{id}   what is in one photo; POST /v1/admin/tagging/photos adds the same to many
  PUT  /v1/admin/tagging/behaviours        that list; POST .../rename: another name, in all photos; POST .../people: a number for a person
  GET  /v1/admin/tagging/found?start=&end= what the detection program found in the photos of a period; GET .../export: all tags
  GET  /v1/admin/cat?start=&end=&tz=&device=  how often the cat was seen, by day and by hour, and its photos (app/cat.py)
  GET/PUT /v1/admin/combinations tasks of the cameras and what they mean together (app/tools/combinations.py)
  POST /v1/sentinel/seen         what a camera answers to its tasks (X-Device-Key)
  GET/PUT /v1/admin/charts/cat   the charts that the user put on the Cat page (app/charts.py)
  GET  /v1/admin/air/peaks?over= the peaks of the /v1/air chart, each with the photos of that time (app/tools/air_peaks.py)
  GET  /v1/admin/sentinel/alerts         movement alerts, with signed photo URLs: ?hours=, or
                                         ?start=&end= (unix time); pages with &limit=&offset=
  GET  /v1/admin/sentinel/alerts/{id}/image?variant=full|thumb   a photo (key or signed URL)
  GET  /v1/admin/sentinel/checks         the last movement and which ones of the last day the user should check (app/tools/checks.py)
  GET, PUT /v1/admin/sentinel/alerts/{id}/check   {"verdict": "intrusion" | "fine" | null}
  GET  /v1/admin/sentinel/alarms         PM2.5 / PM10 alarms, with the photo of each start;
                                         &peaks=true: also the photographed peaks below the alarm
  GET  /v1/admin/sentinel/sensor-alerts  the air sensor unplugged, swapped, silent..., with photos
  GET/PUT /v1/admin/sentinel/settings    alert settings, PM alarm thresholds, camera mode,
                                         collection frequency (sent to the Pi via Cosmos DB)
  POST /v1/admin/sentinel/live           {"seconds": 90} start or extend the live view; 0 stops
  GET  /v1/admin/sentinel/live/frame?after=seq   the latest live frame (204 if none newer)
  POST /v1/admin/lights                  {"alarm": true, "seconds": 10} test the alarm lights;
                                         {"alarm": false} stops them

Raspberry Pi uploads (X-Device-Key: SENTINEL_DEVICE_KEY; ?device= says which Pi it is)
  PUT  /v1/sentinel/alerts/{id}/image?variant=full|thumb   alert photo -> media storage
                             (id: a movement, motion-..., a PM alarm, pm-pm25-..., or the
                             air sensor, sensor-disconnected-...). With
                             X-Event-Time (unix time) and X-Camera-Mode (day | night), a
                             movement's photo is also its report: the gateway then decides
                             whether the LED strips flash (GET /v1/lights)
  POST /v1/sentinel/alerts/{id}/clip    where the Pi uploads a movement's clip: signed links to
                             the media storage. DELETE: the Pi does not have this clip any more
  PUT  /v1/sentinel/live                                    live view frame (kept in memory).
                             X-Motion, X-Motion-Needed: how much of the picture moved, and how
                             much is needed for an alert, in %; the dashboard gets them back

Air quality (X-API-Key: either key, or none when AIR_PUBLIC=true)
  GET  /air                 chart page of the Raspberry Pi's PM2.5 / PM10 readings
  GET  /v1/air?hours=24     the readings from Cosmos DB, averaged for the chart;
                            or ?start=&end= (unix time), and &metric=pm25|pm10&min=&max= to
                            list the readings within a µg/m³ range

GET /health needs no key, and neither do the set-up steps for a new Pi, as text for its terminal:
  GET  /setup/{name}/{options}   curl https://.../setup/attic/camera,air
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import logging
import re
import time
from collections import OrderedDict
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import quote
from zoneinfo import ZoneInfo

import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi import Path as PathParam
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, Response
from openai import AsyncOpenAI
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app import activity, cat, charts, media, speech
from app.agents import Orchestrator
from app.agent_sources import DATA, SERVICES, SOURCES, Home
from app.air_agents import AIR, WEATHER
from app.alert_agent import ALERTS, AlertReports
from app.home_agents import Refused, Team
from app.langchain_agents import COMMON, Model, NotAvailable, Talk
from app.charts import MOST as MOST_CHARTS, Chart
from app.config import Settings, get_settings
from app.media import photo_key
from app.memory import ConversationMemory
from app.photo_summary import FILES_AT_ONCE, MOST as MOST_PHOTOS, PhotoSummary, described, taken
from app.runtime import RuntimeSettings
from app.tools import (
    air, air_peaks, air_table, alarm_lights, alert_details, alerts, checks, combinations, device_link, device_setup, devices, knowledge, live, microphones, music, net_source, outdoors, photo_tags, pi_health, pi_watch, registry, sentinel, temperature, transit,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("gateway")
# httpx logs every request URL at INFO, and Telegram's URLs contain the bot token.
logging.getLogger("httpx").setLevel(logging.WARNING)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    if not settings.openai_api_key:
        log.warning("OPENAI_API_KEY is not set: /v1 endpoints will fail")
    if not settings.gateway_api_key:
        log.warning("GATEWAY_API_KEY is not set: the API is open to anyone")
    http = httpx.AsyncClient(timeout=20.0, headers={"User-Agent": "voice-bot-gateway"})
    openai = AsyncOpenAI(api_key=settings.openai_api_key or "missing", timeout=settings.openai_timeout)
    runtime = RuntimeSettings(settings)
    app.state.settings = settings
    app.state.http = http
    app.state.openai = openai
    app.state.runtime = runtime
    app.state.activity = activity.ActivityLog(settings.activity_capacity)
    app.state.overviews = {}  # by device: when it was read, and what
    app.state.air_rows = OrderedDict()
    app.state.live = live.LiveFrames()
    app.state.microphones = microphones.Microphones()
    app.state.temperatures = temperature.Temperatures()
    app.state.pi_health = pi_health.PiHealth()
    app.state.media = None
    app.state.music = music.NowPlaying()
    app.state.music_styles = music.Classifier()
    lights = app.state.alarm_lights = alarm_lights.AlarmLights()
    home = app.state.devices = devices.Devices(lambda: lights.strips)
    app.state.device_link = device_link.DeviceLink()
    app.state.alerts = alerts.Alerts()
    app.state.photo_results = checks.Results()
    _make_home_agents(app)
    app.state.lights_settings = dict(alarm_lights.DEFAULTS)  # the last ones read
    app.state.orchestrator = Orchestrator(
        settings, openai, http,
        ConversationMemory(settings.memory_turns, settings.memory_ttl_seconds), runtime,
    )
    # Wake the knowledge base early in case it is a sleeping free instance.
    warm = asyncio.create_task(knowledge.warm(http, settings.qdrant_manager_url))
    watch = asyncio.create_task(pi_watch.HomeWatch(settings, http, lambda: home.look(http, settings)).run())
    app.state.combinations = combinations.Watch(settings, lambda: app.state.http, partial(_combination_came_true, app.state))
    combine = asyncio.create_task(app.state.combinations.run())
    yield
    watch.cancel()
    combine.cancel()
    warm.cancel()
    await http.aclose()
    await openai.close()


app = FastAPI(title="Voice Bot Gateway", version="1.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in get_settings().cors_allow_origins.split(",") if o.strip()],
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["X-API-Key", "Content-Type"],
    expose_headers=["X-Agent", "X-Transcript", "X-Answer", "X-Session-Id", "X-Frame-Seq", "X-Frame-Time", "X-Motion", "X-Motion-Needed"],
)


def _matches(given: str | None, expected: str) -> bool:
    return bool(expected) and hmac.compare_digest((given or "").encode(), expected.encode())


def _admin_key(settings: Settings) -> str:
    return settings.admin_api_key or settings.gateway_api_key


def require_key(request: Request, x_api_key: Annotated[str | None, Header()] = None) -> None:
    """Bot access: the Pi's key, or the dashboard's (so it can send test questions)."""
    s: Settings = request.app.state.settings
    if not s.gateway_api_key and not s.admin_api_key:
        return
    if not (_matches(x_api_key, s.gateway_api_key) or _matches(x_api_key, s.admin_api_key)):
        raise HTTPException(401, "invalid or missing X-API-Key")


def require_admin(request: Request, x_api_key: Annotated[str | None, Header()] = None) -> None:
    expected = _admin_key(request.app.state.settings)
    if expected and not _matches(x_api_key, expected):
        raise HTTPException(401, "invalid or missing X-API-Key")


Auth = Depends(require_key)
Admin = Depends(require_admin)


def orchestrator(request: Request) -> Orchestrator:
    return request.app.state.orchestrator


class AskRequest(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    session_id: str = Field(default="default", max_length=128)
    agent: str | None = Field(default=None, description="Skip routing and force this agent.")


class AskResponse(BaseModel):
    session_id: str
    agent: str
    answer: str
    request_id: int


@app.get("/health", tags=["ops"])
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/v1/agents", dependencies=[Auth])
async def list_agents(orch: Annotated[Orchestrator, Depends(orchestrator)]) -> list[dict[str, str]]:
    return [{"name": a.name, "description": a.description} for a in orch.agents.values()]


@app.post("/v1/ask", response_model=AskResponse, dependencies=[Auth])
async def ask(
    request: Request, body: AskRequest, orch: Annotated[Orchestrator, Depends(orchestrator)]
) -> AskResponse:
    log_ = request.app.state.activity
    trace, token = activity.begin("ask", body.session_id)
    trace.question = body.text
    try:
        agent, answer = await orch.answer(body.session_id, body.text, body.agent)
    except Exception as exc:
        trace.error, trace.status = f"{type(exc).__name__}: {exc}"[:500], 500
        raise
    finally:
        log_.finish(trace, token)
    return AskResponse(session_id=body.session_id, agent=agent, answer=answer, request_id=trace.id)


class NowPlayingReport(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player: str = Field(default="drago", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    playing: bool
    paused: bool = False
    station: str | None = Field(default=None, max_length=200)
    category: str | None = Field(default=None, max_length=100)
    title: str | None = Field(default=None, max_length=300)


@app.put("/v1/music/now-playing", dependencies=[Auth])
async def report_now_playing(request: Request, body: NowPlayingReport) -> dict:
    """The radio's player says what it plays; the answer is the style and colours for its LED strip."""
    station = (body.station or "").strip() or None
    category = (body.category or "").strip() or None
    title = (body.title or "").strip() or None
    style = matched = None
    if body.playing and not body.paused:
        style, matched = await request.app.state.music_styles.classify(
            request.app.state.openai, request.app.state.settings, station, category, title)
    now_playing = request.app.state.music
    now_playing.report(body.player, body.playing, body.paused, station, category, title, style, matched)
    return now_playing.view(body.player)


@app.get("/v1/music/now-playing", dependencies=[Auth])
async def get_now_playing(
    request: Request, player: str | None = Query(None, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
) -> dict:
    return request.app.state.music.view(player)


@app.get("/v1/music/styles", dependencies=[Auth])
async def music_styles() -> dict:
    return {"styles": [{**music.style_view(s), "keywords": list(s.keywords)} for s in music.STYLES]}


@app.post("/v1/reset", dependencies=[Auth])
async def reset(
    orch: Annotated[Orchestrator, Depends(orchestrator)], session_id: str = Form("default")
) -> dict[str, str]:
    orch.memory.clear(session_id)
    return {"session_id": session_id, "status": "cleared"}


@app.post("/v1/voice", dependencies=[Auth])
async def voice(
    request: Request,
    orch: Annotated[Orchestrator, Depends(orchestrator)],
    audio: UploadFile = File(..., description="wav/mp3/m4a/ogg/webm recording"),
    session_id: str = Form("default"),
    language: str = Form(""),
    reply: Literal["audio", "json"] = Query("audio"),
) -> Response:
    settings: Settings = request.app.state.settings
    data = await audio.read()
    if not data:
        raise HTTPException(400, "empty audio upload")
    if len(data) > settings.max_audio_bytes:
        raise HTTPException(413, "audio too large")

    # Runs alongside transcription so a sleeping qdrant-manager is awake in time.
    asyncio.create_task(knowledge.warm(request.app.state.http, settings.qdrant_manager_url))

    trace, token = activity.begin("voice", session_id)
    try:
        started = time.perf_counter()
        transcript = await speech.transcribe(
            request.app.state.openai, settings, audio.filename or "audio.wav", data, language
        )
        trace.mark("transcribe", started)
        trace.question = transcript
        if not transcript:
            trace.error = "nothing recognised in the audio"
            return JSONResponse({"session_id": session_id, "transcript": "", "agent": None, "answer": ""})

        agent, answer = await orch.answer(session_id, transcript)

        tts = settings.tts_provider.lower() == "openai"
        audio_out = b""
        if tts:
            started = time.perf_counter()
            audio_out = await speech.synthesize(request.app.state.openai, settings, answer)
            trace.mark("speak", started)
    except Exception as exc:
        trace.error, trace.status = f"{type(exc).__name__}: {exc}"[:500], 500
        raise
    finally:
        request.app.state.activity.finish(trace, token)

    if reply == "json" or not tts:
        return JSONResponse(
            {
                "session_id": session_id,
                "transcript": transcript,
                "agent": agent,
                "answer": answer,
                "audio_format": settings.tts_format if tts else None,
                "audio_base64": base64.b64encode(audio_out).decode() if tts else None,
            }
        )
    # Headers must be latin-1, so text is percent-encoded (urllib.parse.unquote on the Pi).
    return Response(
        content=audio_out,
        media_type=speech.media_type(settings.tts_format),
        headers={
            "X-Session-Id": quote(session_id),
            "X-Agent": agent,
            "X-Transcript": quote(transcript[:2000]),
            "X-Answer": quote(answer[:4000]),
        },
    )


# ---------------------------------------------------------------- dashboard


class SettingsUpdate(BaseModel):
    home_stop: str | None = Field(default=None, max_length=200)
    home_location: str | None = Field(default=None, max_length=200)


def _settings_view(request: Request) -> dict:
    s: Settings = request.app.state.settings
    rt: RuntimeSettings = request.app.state.runtime
    return {
        **rt.values,
        "transit_area": s.transit_area,
        "disruption_feed": bool(s.opentransportdata_api_key),
        "models": {"router": s.router_model, "agent": s.agent_model, "stt": s.stt_model,
                   "tts": s.tts_model if s.tts_provider.lower() == "openai" else None},
        "qdrant_manager_url": s.qdrant_manager_url,
        "collections": {"cooking": s.qdrant_cooking_collection, "general": s.qdrant_general_collection},
        "timezone": s.bot_timezone,
    }


@app.get("/v1/admin/overview", dependencies=[Admin])
async def overview(request: Request, orch: Annotated[Orchestrator, Depends(orchestrator)]) -> dict:
    return {
        "stats": request.app.state.activity.stats(),
        "settings": _settings_view(request),
        "agents": [{"name": a.name, "description": a.description} for a in orch.agents.values()],
    }


@app.get("/v1/admin/requests", dependencies=[Admin])
async def requests_list(
    request: Request, limit: int = Query(100, ge=1, le=500), after_id: int = Query(0, ge=0)
) -> list[dict]:
    return request.app.state.activity.list(limit=limit, after_id=after_id)


@app.get("/v1/admin/requests/{request_id}", dependencies=[Admin])
async def request_detail(request: Request, request_id: int) -> dict:
    item = request.app.state.activity.get(request_id)
    if item is None:
        raise HTTPException(404, "no such request (the log is kept in memory and resets on restart)")
    return item


@app.get("/v1/admin/settings", dependencies=[Admin])
async def get_runtime_settings(request: Request) -> dict:
    return _settings_view(request)


@app.put("/v1/admin/settings", dependencies=[Admin])
async def put_runtime_settings(request: Request, body: SettingsUpdate) -> dict:
    request.app.state.runtime.update(body.model_dump(exclude_none=True))
    return _settings_view(request)


@app.get("/v1/admin/stations", dependencies=[Admin])
async def stations(request: Request, q: str = Query(..., min_length=2, max_length=100)) -> list[dict]:
    try:
        return await transit.find_stations(request.app.state.http, q)
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"timetable service unavailable: {type(exc).__name__}") from exc


@app.get("/v1/admin/transit", dependencies=[Admin])
async def transit_board(request: Request, station: str = Query("", max_length=200)) -> dict:
    s: Settings = request.app.state.settings
    rt: RuntimeSettings = request.app.state.runtime
    http = request.app.state.http
    stop = station or rt.home_stop
    board: dict = {"station": stop, "departures": []}
    if stop:
        try:
            board = await transit.departures(http, stop, limit=12)
        except httpx.HTTPError as exc:
            board["error"] = f"timetable service unavailable: {type(exc).__name__}"
    terms = [stop.split(",")[-1].strip()] if stop else []
    try:
        alerts = await transit.disruptions(
            http, s.transit_alerts_url, s.opentransportdata_api_key, area=s.transit_area, terms=terms, limit=20
        )
    except httpx.HTTPError as exc:
        alerts = {"error": f"disruption feed unavailable: {type(exc).__name__}", "alerts": []}
    return {"board": board, "disruptions": alerts}


@app.get("/v1/admin/knowledge", dependencies=[Admin])
async def knowledge_status(request: Request) -> dict:
    s: Settings = request.app.state.settings
    try:
        return {"url": s.qdrant_manager_url, "reachable": True,
                **await knowledge.collections(request.app.state.http, s)}
    except knowledge.KnowledgeError as exc:
        return {"url": s.qdrant_manager_url, "reachable": False, "error": str(exc)}


Collection = Annotated[str, Query(min_length=1, max_length=255)]


@app.exception_handler(knowledge.KnowledgeError)
async def knowledge_failed(request: Request, exc: knowledge.KnowledgeError) -> JSONResponse:
    return JSONResponse({"detail": str(exc)}, status_code=502)


@app.get("/v1/admin/knowledge/documents", dependencies=[Admin])
async def knowledge_documents(request: Request, collection: Collection) -> dict:
    return {"documents": await knowledge.documents(request.app.state.http, request.app.state.settings, collection)}


@app.get("/v1/admin/knowledge/entries", dependencies=[Admin])
async def knowledge_entries(
    request: Request, collection: Collection, q: str = Query("", max_length=500),
    by: Literal["words", "meaning"] = Query("words", description="how `q` is searched"),
    document: str = Query("", max_length=500), offset: str | None = Query(None, max_length=500),
    limit: int = Query(20, ge=1, le=100),
) -> dict:
    http, s = request.app.state.http, request.app.state.settings
    if q.strip() and by == "meaning":
        return await knowledge.by_meaning(http, s, collection, q.strip(), document, limit)
    return await knowledge.browse(http, s, collection, words=q.strip(), document=document, offset=offset, limit=limit)


@app.get("/v1/admin/knowledge/entries/{entry_id}", dependencies=[Admin])
async def knowledge_entry(
    request: Request, collection: Collection, entry_id: str = PathParam(pattern=r"^[A-Za-z0-9-]{1,64}$")
) -> dict:
    return await knowledge.entry(request.app.state.http, request.app.state.settings, collection, entry_id)


# ---------------------------------------------------------------- devices


Word = Annotated[str | None, Field(max_length=100)]
BootId = Annotated[str | None, Field(pattern=r"^[0-9a-f]{1,8}$")]


class DeviceHealth(BaseModel):
    """A Raspberry Pi at this moment: Watch.look() in app/devicekit/pi.py."""
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)
    boot: float | None = None
    boot_id: BootId = None
    temperature: float | None = None
    undervoltage: bool | None = Field(default=None, description="since the start; _now: at this moment")
    undervoltage_now: bool | None = None
    slowed: bool | None = Field(default=None, description="the processor ran slower, being too hot or short of power")
    slowed_now: bool | None = None
    cpu_percent: float | None = None
    cpu_mhz: float | None = None
    cpu_max_mhz: float | None = None
    cores: int | None = None
    load: list[float] | None = Field(default=None, max_length=3)
    memory_percent: float | None = None
    memory_mb: float | None = None
    swap_percent: float | None = None
    disk_free_percent: float | None = None
    disk_gb: float | None = None
    disk_read_only: bool | None = None
    written_gb: float | None = Field(default=None, description="to the disk, since the start")
    wifi_dbm: float | None = None
    clock_synced: bool | None = None
    model: Word = None
    os: Word = None
    kernel: Word = None
    bits: int | None = None
    python: Word = None
    hostname: Word = None
    ip: str | None = Field(default=None, max_length=45)


class PiPeriod(BaseModel):
    """Five minutes of it: summary() there."""
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)
    ts: int = Field(ge=0, multiple_of=pi_health.PERIOD)
    samples: int = Field(ge=1)
    temperature: float | None = None
    temperature_max: float | None = None
    cpu: float | None = None
    cpu_max: float | None = None
    memory: float | None = None
    disk_free: float | None = None
    wifi_dbm: float | None = None
    weak_power: float | None = None
    slowed: float | None = None
    offline: float | None = None
    offline_home: float | None = None
    lost: int | None = None
    boot_id: BootId = None


class ScriptVersion(BaseModel):
    """The last change of a program, or of the scripts of one part of it."""
    model_config = ConfigDict(extra="ignore")
    commit: str = Field(pattern=r"^[0-9a-f]{4,40}$")
    at: int = Field(ge=0, description="when it was made")


class DevicePart(BaseModel):
    model_config = ConfigDict(extra="ignore")
    agent: str = Field(max_length=40, description="a sensor's program is named in app/tools/devices.py")
    state: Literal["running", "starting", "error", "stopped"]
    last_error: str | None = Field(default=None, max_length=300, description="why it does not work")
    detail: str | None = Field(default=None, max_length=200, description="shown next to the state")
    version: ScriptVersion | None = None


class DeviceStatus(BaseModel):
    model_config = ConfigDict(extra="ignore")
    health: DeviceHealth
    agents: list[DevicePart] = Field(default=[], max_length=10)
    strip: str | None = Field(default=None, max_length=64, description="the name its LED strip checks in with")
    off: list[Annotated[str, Field(max_length=40)]] = Field(
        default=[], max_length=10, description="programs that are switched off in its own settings: not a fault")
    version: ScriptVersion | None = None
    history: list[PiPeriod] = Field(default=[], max_length=50, description="what the gateway does not have yet")
    view: Any = Field(default=None, description="now and then: a copy of its own pages, see app/tools/device_views.py")


# Also part of Cosmos DB ids and of the addresses that a device reports to.
DeviceName = Annotated[str, PathParam(max_length=64, pattern=r"^[A-Za-z0-9_-][A-Za-z0-9_.-]*$")]


def require_reporter_key(request: Request, name: DeviceName, x_api_key: Annotated[str | None, Header()] = None) -> None:
    """Like require_key. The Devices page shows that a device tries with a wrong one."""
    try:
        require_key(request, x_api_key)
    except HTTPException:
        request.app.state.devices.note_refused(name)
        raise


Reporter = Depends(require_reporter_key)


@app.put("/v1/devices/{name}/status", dependencies=[Reporter])
async def report_device(request: Request, body: DeviceStatus, name: DeviceName) -> dict:
    """A Pi at home says how it is doing: that of the voice assistant does every minute, also when the
    assistant itself does not run. `history`: how many of the periods are stored now."""
    state, s = request.app.state, request.app.state.settings
    await state.devices.report(state.http, s, name, body.model_dump(exclude={"view", "history"}))
    if body.view is not None:
        await state.devices.views.keep(state.http, s, name, body.view)
    if not body.history:
        return {"ok": True}
    stored = await state.pi_health.keep(state.http, s.for_device(name), [p.model_dump(exclude_none=True) for p in body.history]) if registry.cosmos_ready(s) else 0
    return {"ok": True, "history": stored}


class MadeChange(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: int
    error: str | None = Field(default=None, max_length=1000, description="why it was not made")


class DeviceAsks(BaseModel):
    model_config = ConfigDict(extra="ignore")
    done: MadeChange | None = Field(default=None, description="what came of the last change")
    view: Any = Field(default=None, description="a copy of its own pages")


@app.put("/v1/devices/{name}/changes", dependencies=[Reporter])
async def changes_for_device(request: Request, body: DeviceAsks, name: DeviceName,
                             wait: float = Query(0, ge=0, le=device_link.MAX_WAIT)) -> dict:
    """What the dashboard wants of a device, which asks for it: app/tools/device_link.py."""
    state = request.app.state
    if body.view is not None:
        await state.devices.views.keep(state.http, state.settings, name, body.view)
        state.device_link.view_arrived(name)
    if body.done:
        state.device_link.done(name, body.done.id, body.done.error)
    return await state.device_link.ask(name, wait, request.is_disconnected)


@app.get("/v1/admin/devices", dependencies=[Admin])
async def list_devices(request: Request) -> dict:
    state, s = request.app.state, request.app.state.settings
    # What a device needs here to communicate. Of the keys only whether there is one.
    ready = {"gateway": _own_address(request), "cosmos": registry.cosmos_ready(s), "sentinel_key": bool(s.sentinel_device_key),
             "assistant_key": bool(s.gateway_api_key)}
    return {**await state.devices.listing(state.http, s), "ready": ready}


Option = Literal[tuple(registry.FEATURES)]


class Login(BaseModel):
    """How to log in to the device at home, for the commands that the dashboard shows. No password."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    address: str = Field(max_length=253, description="its IP address or name in the home network")
    user: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_.-]{0,31}$")
    port: int = Field(default=22, ge=1, le=65535)

    @field_validator("address")
    @classmethod
    def _an_address(cls, address: str) -> str:
        if not device_setup.valid_address(address):
            raise ValueError("not an IP address like 192.168.1.50, nor a name like attic.local")
        return address


class NewDevice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(max_length=64, pattern=r"^[A-Za-z0-9_-][A-Za-z0-9_.-]*$")
    features: list[Option] = Field(min_length=1, max_length=20)
    watch: bool = Field(default=True, description="say so when it goes silent or a part of it stops working")
    login: Login | None = None


class DeviceChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    features: list[Option] | None = Field(default=None, min_length=1, max_length=20)
    watch: bool | None = None
    login: Login | None = None


@app.post("/v1/admin/devices", dependencies=[Admin])
async def add_device(request: Request, body: NewDevice) -> dict:
    """The device is expected from now on. Its options are what the dashboard and the watch check;
    a sentinel also switches its programs on and off by them."""
    return await _change_devices(request, request.app.state.devices.add, body.name, body.features, body.watch,
                                 body.login and body.login.model_dump())


@app.put("/v1/admin/devices/{name}", dependencies=[Admin])
async def change_device(request: Request, body: DeviceChange, name: str = PathParam(max_length=100)) -> dict:
    return await _change_devices(request, request.app.state.devices.change, name, body.features, body.watch,
                                 body.login and body.login.model_dump())


class SensorIdentity(BaseModel):
    """What is left empty is again what the sensor reports itself, if it does."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id: str = Field(default="", max_length=64, pattern=r"^[^\x00-\x1f\x7f]*$")
    brand: str = Field(default="", max_length=64, pattern=r"^[^\x00-\x1f\x7f]*$")
    model: str = Field(default="", max_length=64, pattern=r"^[^\x00-\x1f\x7f]*$")


@app.put("/v1/admin/devices/{name}/sensors/{option}", dependencies=[Admin])
async def identify_sensor(request: Request, body: SensorIdentity, option: Option, name: str = PathParam(max_length=100)) -> dict:
    identity = {key: value for key, value in body.model_dump().items() if value}
    return await _change_devices(request, request.app.state.devices.identify, name, option, identity)


@app.delete("/v1/admin/devices/{name}", dependencies=[Admin])
async def remove_device(request: Request, name: str = PathParam(max_length=100)) -> dict:
    """What it stored (readings, photos) stays."""
    return await _change_devices(request, request.app.state.devices.remove, name)


@app.post("/v1/admin/devices/{name}/check", dependencies=[Admin])
async def check_device(request: Request, name: str = PathParam(max_length=100)) -> dict:
    """Its answer is a newer `reported` in the list of devices, within seconds."""
    state = request.app.state
    try:
        return {"asked": await state.devices.check(state.http, state.settings, name)}
    except KeyError:
        raise HTTPException(404, f"there is no device called {name}") from None
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing=True) from exc


@app.get("/v1/admin/devices/{name}/view", dependencies=[Admin])
async def device_view(request: Request, name: str = PathParam(max_length=100), fresh: bool = False) -> dict:
    """The pages that the device describes itself, as it sent them last. `connected`: it would make a change
    now; that goes for those of the voice assistant."""
    state = request.app.state
    if not devices.valid_name(name):
        raise HTTPException(422, "not a device name")
    if fresh:
        await state.device_link.fresh_view(name)
    try:
        views = await state.devices.views.of(state.http, state.settings, name)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    return {"views": views, "connected": state.device_link.connected(name)}


class DeviceChangeAsked(BaseModel):
    """What the page of a device would send to the device itself (app/devicekit)."""
    model_config = ConfigDict(extra="forbid")
    method: Literal["POST", "PUT", "DELETE"]
    path: str = Field(max_length=200, pattern=r"^/[^/]")
    body: dict[str, str | int | float | bool | None] | None = Field(default=None, max_length=20)


@app.post("/v1/admin/devices/{name}/changes", dependencies=[Admin])
async def change_on_device(request: Request, body: DeviceChangeAsked, name: DeviceName) -> dict:
    """Answers once the device has made the change. The device decides: it does only what its pages offer."""
    try:
        await request.app.state.device_link.change(name, body.method, body.path, body.body)
    except device_link.NotConnected:
        raise HTTPException(409, f"{name} is not connected right now, so nothing was changed.") from None
    except device_link.Declined as exc:
        raise HTTPException(409, str(exc)) from None
    except device_link.NoAnswer:
        raise HTTPException(504, f"{name} got this, but has not said yet what came of it. Look again in a moment.") from None
    return {"done": True}


@app.get("/v1/admin/devices/{name}/setup", dependencies=[Admin])
async def device_setup_steps(request: Request, name: str = PathParam(max_length=100)) -> dict:
    device = next((d for d in (await list_devices(request))["devices"] if d["name"] == name), None)
    if device is None:
        raise HTTPException(404, f"there is no device called {name}")
    return {"programs": device_setup.programs(device, _own_address(request), request.app.state.settings.cosmos_endpoint or None)}


def _own_address(request: Request) -> str:
    """As the caller reaches the gateway. In front of it, Render takes https and passes http on."""
    scheme = request.headers.get("x-forwarded-proto", "").split(",")[0].strip()
    host = request.url.netloc
    if not re.fullmatch(r"[A-Za-z0-9.-]+(:\d+)?|\[[0-9a-fA-F:]+\](:\d+)?", host):
        raise HTTPException(400, "not a host name")  # it becomes part of a command
    return f"{scheme if scheme in ('http', 'https') else request.url.scheme}://{host}"


@app.get("/setup", response_class=PlainTextResponse, include_in_schema=False)
async def setup_usage(request: Request) -> str:
    return device_setup.usage(_own_address(request))


@app.get("/setup/{name}", response_class=PlainTextResponse, include_in_schema=False)
async def setup_usage_for(request: Request, name: DeviceName) -> str:
    return device_setup.usage(_own_address(request), name)


@app.get("/setup/{name}/{options}", response_class=PlainTextResponse, include_in_schema=False)
@app.get("/setup/{name}/{options}/{second}", response_class=PlainTextResponse, include_in_schema=False)
async def setup_text(request: Request, name: DeviceName, options: str = PathParam(max_length=200),
                     second: Literal["second"] | None = None) -> Response:
    """For a Pi without a screen, and without a key: made from the address alone (app/tools/device_setup.py)."""
    try:
        return PlainTextResponse(device_setup.for_terminal(_own_address(request), name, options, second is not None))
    except device_setup.NoSuchOption as exc:
        return PlainTextResponse(str(exc), status_code=404)


async def _change_devices(request: Request, change, name: str, *args) -> dict:
    state = request.app.state
    try:
        await change(state.http, state.settings, name, *args)
    except KeyError:
        raise HTTPException(404, f"there is no device called {name}") from None
    except devices.DeviceError as exc:
        raise HTTPException(409, str(exc)) from None
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing=True) from exc
    return await list_devices(request)


@app.get("/v1/admin/devices/outages", dependencies=[Admin])
async def device_outages(request: Request, days: float = Query(90, gt=0, le=365)) -> dict:
    """Of all devices: `deviceId` says which."""
    state, s = request.app.state, request.app.state.settings
    rows = []
    if registry.cosmos_ready(s):
        try:
            await state.devices.registry.load(state.http, s)
            rows = await pi_watch.outages(state.http, s, int(time.time() - days * 86400), list(state.devices.registry.devices))
        except httpx.HTTPError as exc:
            raise _cosmos_error(exc) from exc
    return {"days": days, "outages": rows, "telegram": pi_watch.telegram_ready(s), "offline_minutes": s.pi_offline_minutes}


@app.post("/v1/admin/devices/outages/test", dependencies=[Admin])
async def outage_message_test(request: Request) -> dict:
    s: Settings = request.app.state.settings
    if not pi_watch.telegram_ready(s):
        raise HTTPException(503, "Telegram is not set up: add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID")
    try:
        await pi_watch.send_telegram(request.app.state.http, s,
                                     "Test: you will get a message here when a device goes offline or a part of it stops working.")
    except pi_watch.TelegramError as exc:
        raise HTTPException(502, str(exc)) from exc
    return {"sent": True}


def chosen_device(
    request: Request, device: str | None = Query(None, max_length=100, description="a Pi's name; default AIR_DEVICE_ID")
) -> Settings:
    """The settings, about the Pi that the dashboard chose or that is uploading."""
    s: Settings = request.app.state.settings
    if not device or device == s.air_device_id:
        return s
    if not devices.valid_name(device):
        raise HTTPException(422, "not a device name")
    return s.for_device(device)


# What an endpoint about a sensor takes instead of the app's settings.
OfDevice = Annotated[Settings, Depends(chosen_device)]


# ---------------------------------------------------------------- microphones


class HeardSource(BaseModel):
    kind: Literal["voice", "music", "noise"]
    where: str = Field(max_length=40)


class MicAlertMode(BaseModel):
    model_config = ConfigDict(extra="ignore")
    available: bool = False
    enabled: bool = False
    reason: str | None = Field(default=None, max_length=300)
    people: int | None = Field(default=None, ge=0)
    sources: list[HeardSource] = Field(default=[], max_length=8)


class MicState(BaseModel):
    model_config = ConfigDict(extra="ignore")
    channels: int = Field(ge=1, le=16)
    beamforming: bool | None = None
    levels_db: list[float] | None = Field(default=None, max_length=16)
    dead_mics: list[int] | None = Field(default=None, max_length=16)
    clipping_mics: list[int] | None = Field(default=None, max_length=16)
    error: str | None = Field(default=None, max_length=500)
    recording: bool = False
    alert_mode: MicAlertMode = MicAlertMode()


class MicEvent(BaseModel):
    model_config = ConfigDict(extra="ignore")
    t: int = Field(ge=0, le=4_000_000_000)
    kind: str = Field(max_length=40, pattern=r"^[a-z_]+$")
    ok: bool | None = None
    station: str | None = Field(default=None, max_length=80)
    label: str | None = Field(default=None, max_length=80)
    where: str | None = Field(default=None, max_length=40)
    people: int | None = Field(default=None, ge=0)


class MicWindow(BaseModel):
    model_config = ConfigDict(extra="ignore")
    ts: int = Field(ge=0, le=4_000_000_000)
    listened: int = Field(default=0, ge=0, le=3600)
    sound: int = Field(default=0, ge=0, le=3600)
    level: float = Field(default=-120, ge=-200, le=10)
    peak: float = Field(default=-120, ge=-200, le=10)
    events: list[MicEvent] = Field(default=[], max_length=100)


class MicReport(BaseModel):
    now: MicState
    windows: list[MicWindow] = Field(default=[], max_length=40, description="finished: stored in Cosmos DB")
    current: MicWindow


@app.put("/v1/devices/{name}/microphones", dependencies=[Reporter])
async def report_microphones(request: Request, body: MicReport, name: DeviceName) -> dict:
    """What a device's microphones do. An error means that the device should send the windows again."""
    state = request.app.state
    report = body.model_dump(exclude_none=True)
    if report["windows"] and not registry.cosmos_ready(state.settings):
        raise HTTPException(503, "nothing can be stored: COSMOS_ENDPOINT / COSMOS_KEY are not set")
    try:
        await state.microphones.report(state.http, state.settings.for_device(name), **report)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing=True) from exc
    return {"ok": True}


@app.get("/v1/admin/microphones", dependencies=[Admin])
async def microphones_view(
    request: Request, s: OfDevice, hours: int = Query(24, ge=1, le=24 * 31),
    tz: str = Query("UTC", max_length=60, description="time zone of the hours and days"),
) -> dict:
    _cosmos_ready(s)
    zone = _zone(tz)
    try:
        return await request.app.state.microphones.view(request.app.state.http, s, hours, zone)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc


# ---------------------------------------------------------------- alerts of the whole home, and the agent for them


async def _all_alerts(app: FastAPI, days: float) -> list[dict]:
    state = app.state

    return await state.alerts.since(state.http, state.settings, lambda: _device_names(app), days)


async def _device_names(app: FastAPI) -> list[str]:
    state = app.state
    await state.devices.listing(state.http, state.settings)  # also learns of one that reported just now
    return list({state.settings.air_device_id: None, **state.devices.registry.devices})


def _make_home_agents(app: FastAPI) -> None:
    """The alerts agent asks the air agent, and that the weather agent; the user can change them and add others."""
    state = app.state

    async def the_devices() -> list[dict]:
        return (await state.devices.listing(state.http, state.settings))["devices"]

    async def air_readings(device: str, since: int, until: int) -> list[dict]:
        return await air.air_between(state.http, state.settings.for_device(device), since, until)

    async def the_alerts(days: float) -> list[dict]:
        return await _all_alerts(app, days)

    state.home_model = Model(state.settings)
    state.outdoors = outdoors.Outdoors(lambda: state.runtime.home_location, lambda: state.http)
    home = Home(settings=state.settings, runtime=state.runtime, http=lambda: state.http, clock=time.time, alerts=the_alerts, devices=the_devices,
                readings=air_readings, temperatures=state.temperatures, microphones=state.microphones, outdoors=state.outdoors)
    state.team = Team(state.home_model, home, [ALERTS, AIR, WEATHER])
    state.alert_reports = AlertReports(state.team)
    state.photo_summary = PhotoSummary(state.home_model)


def _zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (KeyError, ValueError, OSError):  # an unknown name is a KeyError
        raise HTTPException(422, "not a time zone") from None


def _with_photos(s: Settings, rows: list[dict]) -> list[dict]:
    now = time.time()
    return [{**a, **({f"{link}_url": signed_image_url(s.for_device(a["device"]), a["alert_id"], variant, now)
                      for link, variant in (("thumb", "thumb"), ("image", "full"))}
                     if a["photo"] and ALERT_ID.match(a["alert_id"]) else {})} for a in rows]


def _shown_report(s: Settings, report: dict | None) -> dict | None:
    return report and {**report, "findings": [{**f, "alerts": [{k: v for k, v in a.items() if k != "net"} for a in _with_photos(s, f["alerts"])]} for f in report["findings"]]}


Days = Annotated[float, Field(gt=0, le=90)]
MAX_ALERT_SPAN = 367 * 86400
CLOCK = r"^([01]\d|2[0-3]):[0-5]\d$"


@app.get("/v1/admin/alerts", dependencies=[Admin])
async def all_alerts(
    request: Request, days: Annotated[float, Query(gt=0, le=90)] = 7, kind: Literal[alerts.KINDS] | None = None,
    limit: int = Query(30, ge=1, le=200), offset: int = Query(0, ge=0, le=100_000), tz: str = Query("UTC", max_length=60),
    start: Annotated[int | None, Query(ge=0, description="unix time; with `end`, instead of `days`: those that began in between")] = None,
    end: Annotated[int | None, Query(ge=0)] = None,
    after: Annotated[str | None, Query(pattern=CLOCK, description="time of the day in `tz`, such as 22:00")] = None,
    before: Annotated[str | None, Query(pattern=CLOCK, description="earlier than `after`: over midnight")] = None,
) -> dict:
    state, s, zone = request.app.state, request.app.state.settings, _zone(tz)
    if (start is None) != (end is None) or (start is not None and not 0 < end - start <= MAX_ALERT_SPAN):
        raise HTTPException(422, "start and end belong together: end after start, at most a year")
    _cosmos_ready(s)
    try:
        found = (await _all_alerts(request.app, days) if start is None
                 else await state.alerts.between(state.http, s, lambda: _device_names(request.app), start, end))
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    shown = alerts.at_time(found, after, before, zone)
    rows = alerts.chosen(shown, kind)
    return {"days": days, "counts": {k: len(alerts.chosen(shown, k)) for k in alerts.KINDS}, "total": len(rows), "offset": offset,
            "active": len(alerts.chosen(shown, active=True)), "alerts": await _with_sources(request, _with_photos(s, rows[offset:offset + limit])),
            "report": _shown_report(s, state.alert_reports.report(days, zone, found)) if start is None else None, "agent": bool(s.openai_api_key)}


@app.get("/v1/admin/alerts/details", dependencies=[Admin])
async def alert_with_details(request: Request, s: OfDevice, alert_id: Annotated[str, Query(max_length=200, pattern=r"^[\w.:-]+$")]) -> dict:
    """What there is to know about one alert. A part that cannot be read says why, and the others are still there."""
    _cosmos_ready(s)
    state, http = request.app.state, request.app.state.http
    try:
        doc = await alert_details.find(http, s, alert_id)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    if doc is None:
        raise HTTPException(404, "no such alert")
    [alert] = await _with_sources(request, _with_photos(s, [alerts.alert_of(doc, s.air_device_id)]))
    _link_clips(request, s, [doc])

    async def in_the_photo() -> dict | None:
        if "image_url" not in alert:
            return None
        try:
            return await _described(request, s, alert["alert_id"])
        except HTTPException as exc:  # no media storage
            raise media.MediaError(exc.detail) from exc
    start, now = alert["ts"], int(time.time())
    end = max(start, now if alert["active"] else int(alert["end"] or start))
    parts = {"photo": in_the_photo(), "air": alert_details.dust(http, s, start, end, now), "room": alert_details.room(http, s, start),
             "weather": alert_details.weather(state.outdoors, start)}
    found = await asyncio.gather(*(alert_details.part(work) for work in parts.values()))
    more = {k: doc.get(k) for k in ("metric", "threshold", "peak", "peak_ts", "score", "mode", "duration", "clip_url", "clip_download_url")}
    return {"alert": alert, **more, **dict(zip(parts, found))}


class ReportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    days: Days = 7
    tz: str = Field(default="UTC", max_length=60)
    again: bool = Field(default=False, description="also when nothing happened since the last one")


class AlertQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=2000)
    tz: str = Field(default="UTC", max_length=60)


@app.post("/v1/admin/alerts/report", dependencies=[Admin])
async def alerts_report(request: Request, body: ReportRequest) -> dict:
    state, zone = request.app.state, _zone(body.tz)
    await _with_agent(request, "alerts", f"Report on the last {body.days:g} days",
                      lambda: state.alert_reports.write_report(body.days, zone, body.again))
    return {"report": _shown_report(state.settings, state.alert_reports.report(body.days, zone, await _all_alerts(request.app, body.days)))}


@app.post("/v1/admin/alerts/ask", dependencies=[Admin])
async def ask_about_alerts(request: Request, body: AlertQuestion) -> dict:
    zone = _zone(body.tz)
    return await _with_agent(request, "alerts", body.text, lambda: request.app.state.team.agents["alerts"].answer("dashboard", body.text, zone))


@app.post("/v1/admin/air/ask", dependencies=[Admin])
async def ask_about_air(request: Request, body: AlertQuestion, s: OfDevice) -> dict:
    """The air agent directly, about the sensor of the chosen device."""
    zone, device = _zone(body.tz), s.air_device_id
    return await _with_agent(request, "air", body.text, lambda: request.app.state.team.agents["air"].answer(
        f"dashboard/{device}", body.text, zone, about=f"(The sensor of the device {device}.) "))


class SummaryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: int = Field(ge=0, description="unix time")
    end: int = Field(le=4_000_000_000, description="unix time, not included")
    tz: str = Field(default="UTC", max_length=60)
    device: str | None = Field(default=None, max_length=100, description="only this camera")


@app.post("/v1/admin/photos/summary", dependencies=[Admin])
async def summary_of_photos(request: Request, body: SummaryRequest) -> dict:
    """All descriptions of the photos of a period, and what they say together. Without any, OpenAI is not asked."""
    state, zone = request.app.state, _zone(body.tz)
    if not 0 < body.end - body.start <= 90 * 86400:
        raise HTTPException(422, "the start must be before the end, and they can be 90 days apart")
    if body.device and not devices.valid_name(body.device):
        raise HTTPException(422, "not a device name")
    media_store(request)

    async def work() -> dict:
        s = state.settings
        names = [body.device] if body.device else await _device_names(request.app)
        photos = await taken(state.http, s, names, body.start, body.end)
        looked = [p for p in photos if ALERT_ID.match(p["alert_id"])][-MOST_PHOTOS:]
        found, unreadable = await described(looked, lambda p: alert_details.part(_described(request, s.for_device(p["device"]), p["alert_id"])))
        found = _with_photos(s, found)
        summary = await state.photo_summary.summarise(Talk(zone), found) if found else None
        return {"start": body.start, "end": body.end, "device": body.device, "pictures": len(photos), "looked": len(looked),
                "unreadable": unreadable, "photos": found, "summary": summary}
    return await _with_agent(request, "photos", "A summary of the photo descriptions", work)


@app.get("/v1/admin/cat", dependencies=[Admin])
async def cat_statistics(
    request: Request, start: Annotated[int, Query(ge=0)], end: Annotated[int, Query(le=4_000_000_000)],
    tz: str = Query("UTC", max_length=60), device: str | None = Query(None, max_length=100),
) -> dict:
    """The movement photos of a period in which the detection program found a cat."""
    state, zone = request.app.state, _zone(tz)
    if not 0 < end - start <= 91 * 86400:  # 90 days, with the hour that the clock may be set back
        raise HTTPException(422, "the start must be before the end, and they can be 90 days apart")
    if device and not devices.valid_name(device):
        raise HTTPException(422, "not a device name")
    s = state.settings
    _cosmos_ready(s)
    media_store(request)
    turn = asyncio.Semaphore(FILES_AT_ONCE)

    async def look(photo: dict) -> dict:
        async with turn:
            return await alert_details.part(_described(request, s.for_device(photo["device"]), photo["alert_id"]))
    try:
        names = [device] if device else await _device_names(request.app)
        photos = [p for p in await taken(state.http, s, names, start, end) if p["kind"] == "movement" and ALERT_ID.match(p["alert_id"])]
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    looked = photos[-MOST_PHOTOS:]
    results = await asyncio.gather(*map(look, looked))
    said = ["unknown"] * (len(photos) - len(looked)) + [cat.seen(r["data"]) for r in results]
    found = {what: _with_photos(s, [p for p, w in zip(photos, said) if w == what]) for what in ("cat", "perhaps")}
    return {"start": start, "end": end, "device": device, "looked": len(looked), "unreadable": sum(bool(r["error"]) for r in results),
            **cat.statistics([(p["ts"], w) for p, w in zip(photos, said)], start, end, zone), "seen": found["cat"], "perhaps": found["perhaps"],
            "moments": [{"ts": p["ts"], "device": p["device"], "alert_id": p["alert_id"], "what": w} for p, w in zip(photos, said)]}


class ChartList(BaseModel):
    model_config = ConfigDict(extra="forbid")
    charts: list[Chart] | None = Field(max_length=MOST_CHARTS, description="null: those that the page starts with")
    version: int = Field(ge=0, description="of the charts that were changed")


@app.get("/v1/admin/charts/{page}", dependencies=[Admin])
async def report_charts(request: Request, page: charts.Page) -> dict:
    s = request.app.state.settings
    _cosmos_ready(s)
    try:
        return await charts.read(request.app.state.http, s, page)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc


@app.put("/v1/admin/charts/{page}", dependencies=[Admin])
async def change_report_charts(request: Request, page: charts.Page, body: ChartList) -> dict:
    s = request.app.state.settings
    _cosmos_ready(s)
    if len({c.id for c in body.charts or []}) != len(body.charts or []):
        raise HTTPException(422, "two charts have the same id")
    try:
        return await charts.store(request.app.state.http, s, page, body.charts, body.version, int(time.time()))
    except charts.Changed:
        raise HTTPException(409, "The charts were changed in another window. Reload the page, then try again.") from None
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing=True) from exc


async def _with_agent(request: Request, agent: str, question: str, work):
    """Shown on the Activity page like every other question."""
    _cosmos_ready(request.app.state.settings)
    trace, token = activity.begin(agent, "dashboard")
    trace.question, trace.agent = question, agent
    try:
        await request.app.state.team.load(request.app.state.http, request.app.state.settings)
        return await work()
    except NotAvailable as exc:
        trace.error, trace.status = str(exc), 503
        raise HTTPException(503, str(exc)) from exc
    except httpx.HTTPError as exc:
        trace.error, trace.status = type(exc).__name__, 502
        raise _cosmos_error(exc) from exc
    except Exception as exc:
        trace.error, trace.status = type(exc).__name__, 500
        raise
    finally:
        request.app.state.activity.finish(trace, token)


# ---------------------------------------------------------------- the agents of the home


class AgentDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=40, pattern=r"^[^\x00-\x1f\x7f]*$")
    about: str = Field(min_length=1, max_length=400, description="what the other agents can ask it")
    role: str = Field(min_length=1, max_length=8000)
    report: str = Field(default="", max_length=4000, description="only the alerts agent: how to write the report")
    data: list[Literal[DATA]] = Field(default=[], max_length=len(DATA))
    services: list[Literal[SERVICES]] = Field(default=[], max_length=len(SERVICES))
    asks: list[str] = Field(default=[], max_length=20)


AgentKey = Annotated[str, PathParam(max_length=40)]


@app.get("/v1/admin/agents", dependencies=[Admin])
async def home_agents(request: Request) -> dict:
    return await _change_agents(request)


@app.post("/v1/admin/agents", dependencies=[Admin])
async def add_agent(request: Request, body: AgentDefinition) -> dict:
    return await _change_agents(request, request.app.state.team.add, body.model_dump())


@app.put("/v1/admin/agents/{key}", dependencies=[Admin])
async def change_agent(request: Request, body: AgentDefinition, key: AgentKey) -> dict:
    return await _change_agents(request, request.app.state.team.change, key, body.model_dump())


@app.delete("/v1/admin/agents/{key}", dependencies=[Admin])
async def remove_agent(request: Request, key: AgentKey) -> dict:
    """One of those that come with the gateway is not removed: it is again as it was originally."""
    return await _change_agents(request, request.app.state.team.remove, key)


async def _change_agents(request: Request, change=None, *args) -> dict:
    state, key = request.app.state, None
    try:
        if change:
            key = await change(state.http, state.settings, *args)
        else:
            await state.team.load(state.http, state.settings)
    except KeyError:
        raise HTTPException(404, "there is no such agent") from None
    except Refused as exc:
        raise HTTPException(409, str(exc)) from exc
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing=bool(change)) from exc
    return {"agents": state.team.shown(), "added": key, "always": COMMON, "stored": registry.cosmos_ready(state.settings),
            "ready": bool(state.settings.openai_api_key),
            "sources": [{"key": k, "kind": s.kind, "title": s.title, "about": s.about, "where": s.where, "tools": s.names} for k, s in SOURCES.items()]}


@app.post("/v1/admin/agents/{key}/ask", dependencies=[Admin])
async def ask_agent(request: Request, body: AlertQuestion, key: AgentKey) -> dict:
    zone, team = _zone(body.tz), request.app.state.team

    async def work() -> dict:
        if key not in team.agents:
            raise HTTPException(404, "there is no such agent")
        return await team.agents[key].answer("dashboard", body.text, zone)
    return await _with_agent(request, key, body.text, work)


# ---------------------------------------------------------------- temperature sensor

LastHours = Annotated[int, Query(ge=1, le=24 * 31)]


@app.get("/v1/admin/temperature", dependencies=[Admin])
async def temperature_view(request: Request, s: OfDevice, hours: LastHours = 24) -> dict:
    return await _history(request, s, request.app.state.temperatures, hours)


async def _history(request: Request, s, source, hours: int) -> dict:
    _cosmos_ready(s)
    try:
        return await source.view(request.app.state.http, s, hours)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc


# ---------------------------------------------------------------- the Raspberry Pis themselves


@app.get("/v1/admin/devices/{name}/health", dependencies=[Admin])
async def device_health(request: Request, name: str = PathParam(max_length=100), hours: LastHours = 24) -> dict:
    if not devices.valid_name(name):
        raise HTTPException(422, "not a device name")
    return await _history(request, request.app.state.settings.for_device(name), request.app.state.pi_health, hours)


# ---------------------------------------------------------------- air quality

AIR_PAGE = Path(__file__).parent / "static" / "air.html"
AIR_CACHE_SECONDS = 30


def require_air_access(request: Request, s: OfDevice, x_api_key: Annotated[str | None, Header()] = None) -> None:
    """AIR_PUBLIC opens the readings of AIR_DEVICE_ID, not those of every device."""
    home: Settings = request.app.state.settings
    if home.air_public and s.air_device_id == home.air_device_id:
        return
    require_key(request, x_api_key)


@app.get("/air", response_class=HTMLResponse, include_in_schema=False)
async def air_page() -> HTMLResponse:
    # The page itself holds no data; it asks for the key when /v1/air answers 401.
    return HTMLResponse(AIR_PAGE.read_text(), headers={"Cache-Control": "no-cache"})


AIR_ROWS_BUDGET = 150_000  # readings kept in the cache (about 100 days of one a minute)


async def _air_rows(
    request: Request, s: Settings, period: tuple, since: int, until: int, ttl: int
) -> tuple[int, int, list[dict]]:
    """The readings of a time range, cached so that changing the µg/m³ filter costs no query."""
    cache: OrderedDict = request.app.state.air_rows
    key = (s.air_device_id, *period)
    now = air.now()
    hit = cache.get(key)
    if hit and now - hit[0] < ttl:
        cache.move_to_end(key)
        return hit[1], hit[2], hit[3]
    try:
        rows = await air.air_between(request.app.state.http, s, since, None if period[0] == "hours" else until)
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"Cosmos DB answered {exc.response.status_code}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"Cosmos DB unreachable: {type(exc).__name__}") from exc
    cache[key] = (now, since, until, rows)
    cache.move_to_end(key)
    while len(cache) > 1 and sum(len(v[3]) for v in cache.values()) > AIR_ROWS_BUDGET:
        cache.popitem(last=False)
    return since, until, rows


async def _air_during(request: Request, s: Settings, hours: float, start: int | None, end: int | None) -> tuple[int, int, list[dict]]:
    if not (s.cosmos_endpoint and s.cosmos_key):
        raise HTTPException(503, "air quality is not configured (COSMOS_ENDPOINT / COSMOS_KEY)")
    now = air.now()
    if start is None:
        return await _air_rows(request, s, ("hours", round(hours, 2)), now - int(hours * 3600), now, AIR_CACHE_SECONDS)
    until = min(end if end is not None else now, now)
    if until <= start:
        raise HTTPException(400, "end must be after start")
    if until - start > 31 * 86400:
        raise HTTPException(400, "at most 31 days at a time")
    recent = now - until < 600  # a range that ends now still gets new readings
    return await _air_rows(request, s, ("range", start, until), start, until, AIR_CACHE_SECONDS if recent else 600)


@app.get("/v1/air", dependencies=[Depends(require_air_access)])
async def air_readings(
    request: Request, s: OfDevice,
    hours: float = Query(24, gt=0, le=24 * 31),
    start: int | None = Query(None, ge=0, description="unix time; replaces hours"),
    end: int | None = Query(None, ge=0, description="unix time, default now"),
    metric: Literal["pm25", "pm10"] = Query("pm25"),
    min_value: float | None = Query(None, alias="min", ge=0, le=5000),
    max_value: float | None = Query(None, alias="max", ge=0, le=5000),
) -> dict:
    since, until, rows = await _air_during(request, s, hours, start, end)
    if start is not None:
        hours = (until - since) / 3600
    result = air.payload(rows, since, until, s.air_device_id, round(hours, 2))
    if min_value is not None or max_value is not None:
        if min_value is not None and max_value is not None and max_value < min_value:
            raise HTTPException(400, "max must not be below min")
        result["filter"] = air.value_filter(rows, metric, min_value, max_value)
    return result


@app.get("/v1/admin/air/table", dependencies=[Admin])
async def air_as_table(
    request: Request, s: OfDevice, step: int = Query(15, description="minutes of one row: 0 (each reading), 5, 15, 60 or 1440 (a day)"),
    hours: float = Query(24, gt=0, le=24 * 31), start: int | None = Query(None, ge=0), end: int | None = Query(None, ge=0), tz: str = Query("UTC", max_length=60),
) -> dict:
    if step not in air_table.STEPS:
        raise HTTPException(422, f"step must be one of {', '.join(map(str, air_table.STEPS))}")
    zone = _zone(tz)
    since, until, rows = await _air_during(request, s, hours, start, end)
    try:
        return {"since": since, "until": until, "step": step, "rows": air_table.table(rows, step, zone)}
    except air_table.TooMany as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/v1/admin/air/peaks", dependencies=[Admin])
async def air_peak_photos(
    request: Request, s: OfDevice, over: float = Query(25, ge=1, le=2000), hours: float = Query(24, gt=0, le=24 * 31),
    start: int | None = Query(None, ge=0), end: int | None = Query(None, ge=0),
) -> dict:
    """The peaks of the chart that /v1/air gives for the same period, with their photos. Not part of /v1/air: that can be public."""
    since, until, rows = await _air_during(request, s, hours, start, end)
    peaks = air_peaks.find(rows, over)
    try:
        taken = await air_peaks.photos(request.app.state.http, s, since, until) if peaks else []
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    return {"over": over, "peaks": [{**p, "photos": _with_photos(s, air_peaks.of_peak(p, taken))} for p in peaks]}


@app.get("/v1/admin/sentinel", dependencies=[Admin])
async def sentinel_overview(request: Request, s: OfDevice) -> dict:
    if not (s.cosmos_endpoint and s.cosmos_key):
        raise HTTPException(503, "the sentinel is not configured (COSMOS_ENDPOINT / COSMOS_KEY)")
    state, now = request.app.state, air.now()
    cache: dict = state.overviews
    hit = cache.get(s.air_device_id)
    if hit and now - hit[0] < AIR_CACHE_SECONDS:
        return hit[1]
    try:
        result = await sentinel.overview(state.http, s, now)
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"Cosmos DB answered {exc.response.status_code}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"Cosmos DB unreachable: {type(exc).__name__}") from exc
    if result["networks"]:
        known = (await state.devices.listing(state.http, state.settings))["devices"]
        net_source.name_rows(result["networks"], known)
        result["events"] = [{**e, "source": net_source.source(e, result["networks"], known)} for e in result["events"]]
    cache[s.air_device_id] = (now, result)
    return result


async def _with_sources(request: Request, rows: list[dict]) -> list[dict]:
    """The page of alerts. `net` stays here: the agents, which read the same alerts, get nothing of the network."""
    state, s = request.app.state, request.app.state.settings
    networks: dict[str, list[dict]] = {}
    for name in {a["device"] for a in rows if a.get("net")}:
        try:
            networks[name] = (await sentinel_overview(request, s.for_device(name)))["networks"]
        except HTTPException:  # the alerts are still there
            networks[name] = []
    known = (await state.devices.listing(state.http, s))["devices"] if networks else []
    return [{**{k: v for k, v in a.items() if k != "net"},
             **({"source": net_source.source(a["net"], networks[a["device"]], known)} if a.get("net") else {})} for a in rows]


# ------------------------------------------------- sentinel: alert photos, live view, settings

# A movement alert, or a PM alarm (its photo is the moment it started).
ALERT_ID = re.compile(r"^(motion-\d{8}-\d{6}(-\d+)?|combined-\d{8}-\d{6}|pm-pm(25|10)-\d{1,12}|sensor-(disconnected|identity)-\d{1,12})$")
LIVE_MAX_BYTES = 2 * 1024 * 1024


def require_device(request: Request, x_device_key: Annotated[str | None, Header()] = None) -> None:
    """The Raspberry Pi's uploads: X-Device-Key must be SENTINEL_DEVICE_KEY."""
    expected = request.app.state.settings.sentinel_device_key
    if not expected:
        raise HTTPException(503, "uploads from the Pi are off: set SENTINEL_DEVICE_KEY on the gateway")
    if not _matches(x_device_key, expected):
        request.app.state.devices.note_refused(request.query_params.get("device", ""))
        raise HTTPException(401, "invalid or missing X-Device-Key")
    request.app.state.devices.note_upload(request.query_params.get("device", ""))


Device = Depends(require_device)


def _cosmos_ready(s: Settings) -> None:
    if not (s.cosmos_endpoint and s.cosmos_key):
        raise HTTPException(503, "the sentinel is not configured (COSMOS_ENDPOINT / COSMOS_KEY)")


def _cosmos_error(exc: httpx.HTTPError, writing: bool = False) -> HTTPException:
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        if writing and code == 403:
            return HTTPException(502, "Cosmos DB refused the write: COSMOS_KEY must be the account's "
                                      "read-write key to send requests to the Pi")
        return HTTPException(502, f"Cosmos DB answered {code}")
    return HTTPException(502, f"Cosmos DB unreachable: {type(exc).__name__}")


def media_store(request: Request):
    return _media_of(request.app.state)


def _media_of(state):
    if state.media is None:
        try:
            state.media = media.build(state.settings, state.http)
        except media.MediaError as exc:
            raise HTTPException(503, f"media storage: {exc}") from exc
    return state.media


async def _stored(request: Request, s: Settings, alert_id: str, variant: str) -> photo_tags.File | None:
    """An alert's photo, or what is stored next to it. A Pi that does not say its name yet has its photos stored under
    AIR_DEVICE_ID, which may have been another name (its default) when they were uploaded."""
    state, store, device = request.app.state, media_store(request), s.air_device_id
    data = await store.get(photo_key(device, alert_id, variant))
    if data is not None:
        return photo_tags.File(device, data)
    for folder in {state.settings.air_device_id, Settings.model_fields["air_device_id"].default} - {device}:
        data = await store.get(photo_key(folder, alert_id, variant))
        # Two cameras can see something in the same second: it is then the other's photo.
        if data is not None and not await air.read_doc(state.http, s.for_device(folder), f"{folder}-{alert_id}"):
            return photo_tags.File(folder, data)
    return None


async def _photo(request: Request, s: Settings, alert_id: str, variant: str) -> bytes | None:
    found = await _stored(request, s, alert_id, variant)
    return found and found.data


def _image_path(s: Settings, alert_id: str, variant: str) -> str:
    return (f"/v1/admin/sentinel/alerts/{alert_id}/image?variant={variant}"
            f"&device={quote(s.air_device_id, safe='')}")


def _media_signature(s: Settings, path: str, exp: int) -> str:
    secret = hashlib.sha256(b"sentinel-media\n" + _admin_key(s).encode()).digest()
    return hmac.new(secret, f"{path}\n{exp}".encode(), hashlib.sha256).hexdigest()[:40]


def signed_image_url(s: Settings, alert_id: str, variant: str, now: float) -> str:
    """A photo URL the dashboard can put in an <img>, valid 1-2 hours: the same URL for a whole
    hour, so the browser caches the photo."""
    path = _image_path(s, alert_id, variant)
    exp = (int(now) // 3600 + 2) * 3600
    return f"{path}&exp={exp}&sig={_media_signature(s, path, exp)}"


async def _read_jpeg(request: Request, limit: int) -> bytes:
    length = request.headers.get("content-length", "")
    if length.isdigit() and int(length) > limit:
        raise HTTPException(413, f"image larger than {limit // 1024} KB")
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > limit:
            raise HTTPException(413, f"image larger than {limit // 1024} KB")
    if not data.startswith(b"\xff\xd8\xff"):
        raise HTTPException(415, "not a JPEG image")
    return bytes(data)


@app.put("/v1/sentinel/alerts/{alert_id}/image", dependencies=[Device])
async def upload_alert_image(
    request: Request, s: OfDevice, alert_id: str, variant: Literal["full", "thumb"] = Query("full"),
    x_event_time: Annotated[float | None, Header()] = None,
    x_camera_mode: Annotated[Literal["day", "night"] | None, Header()] = None,
) -> dict:
    if not ALERT_ID.match(alert_id):
        raise HTTPException(400, "bad alert id")
    data = await _read_jpeg(request, s.max_image_bytes)
    # Before storing it: the lights must not wait for the storage, or fail with it.
    if variant == "full" and x_event_time is not None and alert_id.startswith("motion-"):
        await _movement_reported(request, alert_id, x_event_time, x_camera_mode)
    store = media_store(request)
    key = photo_key(s.air_device_id, alert_id, variant)
    try:
        await store.put(key, data, "image/jpeg")
    except media.MediaError as exc:
        log.warning("alert photo %s not stored: %s", key, exc)
        raise HTTPException(502, f"media storage: {exc}") from exc
    return {"stored": key, "bytes": len(data), "storage": store.name}


async def _movement_reported(request: Request, alert_id: str, seen_at: float, mode: str | None) -> None:
    """The gateway's decision, with its own settings: do the LED strips flash?"""
    state = request.app.state
    s: Settings = state.settings
    if s.cosmos_endpoint and s.cosmos_key:
        try:
            state.lights_settings = await sentinel.lights_settings(state.http, s)
        except httpx.HTTPError as exc:
            log.warning("lights settings not read, using the last ones: %s", type(exc).__name__)
    decision = state.alarm_lights.movement(alert_id, seen_at, mode, state.lights_settings)
    log.info("movement %s: alarm lights %s", alert_id, decision)


# ---- tasks of the cameras, and combinations of them (app/tools/combinations.py)

SEEN_MAX_BYTES = 2 * 1024 * 1024


class Seen(BaseModel):
    on: bool | None
    seconds: float = Field(ge=0, allow_inf_nan=False)


class SeenReport(BaseModel):
    """What a camera answers to its tasks, for how long already, and the picture of the last change (JPEG, base64)."""
    tasks: dict[Annotated[str, Field(max_length=80)], Seen] = Field(max_length=combinations.MOST_TASKS)
    error: str | None = Field(default=None, max_length=500)
    photo: Annotated[str, Field(max_length=SEEN_MAX_BYTES)] | None = None


@app.post("/v1/sentinel/seen", dependencies=[Device])
async def camera_saw(request: Request, s: OfDevice, body: SeenReport) -> dict:
    try:
        photo = base64.b64decode(body.photo, validate=True) if body.photo else None
    except ValueError:
        raise HTTPException(422, "the photo is not base64") from None
    if photo and not photo.startswith(b"\xff\xd8\xff"):
        raise HTTPException(415, "not a JPEG image")
    watch: combinations.Watch = request.app.state.combinations
    return {"photo": watch.heard(s.air_device_id, {key: (t.on, t.seconds) for key, t in body.tasks.items()}, body.error, photo)}


async def _combination_came_true(state, item: combinations.Combination, alert_id: str, detail: str, photo: bytes | None) -> None:
    """Each step without the others: a message goes out also when the photo cannot be stored."""
    s: Settings = state.settings
    device = item.conditions[0].device
    if item.lights:
        state.alarm_lights.trigger(state.lights_settings["lights_seconds"], alert_id, "combination")
    stored = False
    if photo:
        try:
            store = _media_of(state)
            await store.put(photo_key(device, alert_id, "thumb"), combinations.thumbnail(photo), "image/jpeg")
            await store.put(photo_key(device, alert_id, "full"), photo, "image/jpeg")
            stored = True
        except (HTTPException, media.MediaError) as exc:
            log.warning("photo of %s not stored: %s", alert_id, getattr(exc, "detail", exc))
    try:
        await air.upsert_doc(state.http, s.for_device(device), {
            "id": f"{device}-{alert_id}", "alert_id": alert_id, "type": "combination_alert", "ts": int(state.combinations.clock()), "label": item.name,
            "detail": detail, "combination": item.id, "devices": list(dict.fromkeys(c.device for c in item.conditions)), "image": stored})
    except httpx.HTTPError as exc:
        log.warning("alert %s not stored: %s", alert_id, type(exc).__name__)
    if item.telegram and pi_watch.telegram_ready(s):
        try:
            await pi_watch.send_telegram(state.http, s, f"{item.name}\n{detail}", photo)
        except pi_watch.TelegramError as exc:
            log.warning("alert %s not sent: %s", alert_id, exc)


class CombinationList(BaseModel):
    items: list[combinations.Combination] = Field(max_length=combinations.MOST)
    version: int = Field(ge=0, description="of those that were changed")


def _combinations_view(request: Request) -> dict:
    return {**request.app.state.combinations.view(), "telegram": pi_watch.telegram_ready(request.app.state.settings)}


@app.get("/v1/admin/combinations", dependencies=[Admin])
async def list_combinations(request: Request) -> dict:
    _cosmos_ready(request.app.state.settings)
    try:
        await request.app.state.combinations.load()
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    return _combinations_view(request)


@app.put("/v1/admin/combinations", dependencies=[Admin])
async def change_combinations(request: Request, body: CombinationList) -> dict:
    _cosmos_ready(request.app.state.settings)
    if len({item.id for item in body.items}) != len(body.items):
        raise HTTPException(422, "two combinations have the same id")
    try:
        await request.app.state.combinations.store(body.items, body.version)
    except combinations.Changed:
        raise HTTPException(409, "The combinations were changed in another window. Reload the page, then try again.") from None
    except combinations.TooMany as exc:
        raise HTTPException(422, str(exc)) from None
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing=True) from exc
    return _combinations_view(request)


# ---- clips: they never pass through here (app/media.py), only links to them

CLIP_UPLOAD_SECONDS = 30 * 60  # to begin the upload
CLIP_LINK_SECONDS = 2 * 3600


def clip_key(device: str, alert_id: str) -> str:
    return f"{device}/alerts/{alert_id}.mp4"


def _clip_of_the_pi(s: OfDevice, alert_id: str) -> str:
    if not (ALERT_ID.match(alert_id) and alert_id.startswith("motion-")):
        raise HTTPException(400, "bad alert id: only a movement has a clip")
    return clip_key(s.air_device_id, alert_id)


ClipKey = Annotated[str, Depends(_clip_of_the_pi)]


@app.post("/v1/sentinel/alerts/{alert_id}/clip", dependencies=[Device])
async def where_to_upload_a_clip(request: Request, key: ClipKey) -> dict:
    links = media_store(request).upload_links(key, "video/mp4", datetime.now(timezone.utc), CLIP_UPLOAD_SECONDS)
    if not links:
        raise HTTPException(501, "this media storage takes no clips: MEDIA_STORAGE must be azure, s3 or r2")
    return {"uploads": [link._asdict() for link in links]}


@app.delete("/v1/sentinel/alerts/{alert_id}/clip", dependencies=[Device])
async def delete_a_clip(request: Request, key: ClipKey) -> dict:
    try:
        await media_store(request).delete(key)
    except media.MediaError as exc:
        raise HTTPException(502, f"media storage: {exc}") from exc
    return {"deleted": key}


def _link_clips(request: Request, s: Settings, rows: list[dict]) -> None:
    """The same links for a whole hour, so the browser does not load a clip again when the list is read again."""
    try:
        store = media_store(request)
    except HTTPException:
        return  # no storage, no photos either: loading one of those says why
    hour = datetime.fromtimestamp(time.time() // 3600 * 3600, timezone.utc)
    for row in rows:
        alert_id = str(row.get("alert_id", ""))
        if row.get("clip_uploaded") and ALERT_ID.match(alert_id):
            key, name = clip_key(s.air_device_id, alert_id), f"{s.air_device_id}_{alert_id}.mp4"
            row["clip_url"] = store.link(key, hour, CLIP_LINK_SECONDS)
            row["clip_download_url"] = store.link(key, hour, CLIP_LINK_SECONDS, download_as=name)


@app.put("/v1/sentinel/live", dependencies=[Device])
async def upload_live_frame(
    request: Request, s: OfDevice, device: str | None = Query(None),
    x_frame_time: Annotated[str | None, Header()] = None,
    x_motion: Annotated[str | None, Header()] = None, x_motion_needed: Annotated[str | None, Header()] = None,
) -> dict:
    data = await _read_jpeg(request, LIVE_MAX_BYTES)
    try:
        taken = float(x_frame_time) if x_frame_time else time.time()
    except ValueError:
        taken = time.time()
    frames: live.LiveFrames = request.app.state.live
    camera = frames.sender(device, s.air_device_id)
    if camera is None:
        raise HTTPException(409, "several cameras are live and this one does not say its name: update its sentinel")
    return {"seq": frames.put(camera, data, taken, _motion(x_motion, x_motion_needed))}


def _motion(moved: str | None, needed: str | None) -> tuple[float, float] | None:
    """In %. None from an older sentinel, and while the camera learns the scene: the picture counts without it."""
    try:
        values = float(moved or ""), float(needed or "")
    except ValueError:
        return None
    return values if all(0 <= v <= 100 for v in values) else None


def _period(
    hours: float = Query(24 * 7, gt=0, le=24 * 90),
    start: int | None = Query(None, ge=0, description="unix time; with end, replaces hours"),
    end: int | None = Query(None, ge=0, le=4_000_000_000, description="unix time, not included"),
) -> tuple[int, int]:
    if (start is None) != (end is None) or (start is not None and start >= end):
        raise HTTPException(422, "start and end go together, start first")
    now = time.time()
    # A minute of margin at the end: the Pi's clock may be slightly ahead.
    return (start, end) if start is not None else (int(now - hours * 3600), int(now) + 60)


During = Annotated[tuple[int, int], Depends(_period)]
Offset = Annotated[int, Query(ge=0, le=100_000)]


@app.get("/v1/admin/sentinel/alerts", dependencies=[Admin])
async def sentinel_alerts(
    request: Request, s: OfDevice, during: During, limit: int = Query(200, ge=1, le=500), offset: Offset = 0
) -> dict:
    _cosmos_ready(s)
    try:
        rows, total = await sentinel.motion_alerts(request.app.state.http, s, *during, limit, offset)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    _link_photos(s, rows)
    return {"device_id": s.air_device_id, "storage": s.media_storage, "total": total, "offset": offset, "limit": limit,
            "alerts": rows}


async def _checked(request: Request, s: Settings, movement: dict, verdict: str | None) -> dict:
    """The PC's result is read only where it can change something."""
    async def read() -> dict | None:
        try:
            return (await alert_details.part(_described(request, s, movement["alert_id"])))["data"]
        except HTTPException:  # no media storage
            return None
    known = verdict or not ALERT_ID.match(movement["alert_id"])
    result = None if known else await request.app.state.photo_results.get(s.air_device_id, movement["alert_id"], read)
    return checks.check(movement, result, verdict)


@app.get("/v1/admin/sentinel/checks", dependencies=[Admin])
async def movements_to_check(request: Request, s: OfDevice) -> dict:
    _cosmos_ready(s)
    try:
        movements, said = await checks.recent(request.app.state.http, s, time.time())
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    turn = asyncio.Semaphore(DESCRIPTIONS_AT_ONCE)

    async def one(m: dict) -> dict:
        async with turn:
            return await _checked(request, s, m, said.get(m["alert_id"]))
    found = await asyncio.gather(*map(one, movements))
    last = {**found[0], "score": movements[0].get("score"), "mode": movements[0].get("mode")} if found else None
    return {"device_id": s.air_device_id, "last": last, "open": [c["alert_id"] for c in found if c["needed"]]}


class CheckAnswer(BaseModel):
    verdict: checks.Verdict | None = Field(description="null: not checked after all")


async def _movement(request: Request, s: Settings, alert_id: str) -> dict:
    if not (ALERT_ID.match(alert_id) and alert_id.startswith("motion-")):
        raise HTTPException(422, "only a movement can be checked")
    _cosmos_ready(s)
    doc = await alert_details.find(request.app.state.http, s, alert_id)
    if doc is None:
        raise HTTPException(404, "no such movement")
    return doc


@app.get("/v1/admin/sentinel/alerts/{alert_id}/check", dependencies=[Admin])
async def check_of_a_movement(request: Request, s: OfDevice, alert_id: str) -> dict:
    try:
        doc = await _movement(request, s, alert_id)
        return await _checked(request, s, doc, await checks.verdict(request.app.state.http, s, alert_id))
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc


@app.put("/v1/admin/sentinel/alerts/{alert_id}/check", dependencies=[Admin])
async def check_a_movement(request: Request, s: OfDevice, alert_id: str, body: CheckAnswer) -> dict:
    try:
        doc = await _movement(request, s, alert_id)
        await checks.store(request.app.state.http, s, doc, body.verdict, time.time())
        return await _checked(request, s, doc, body.verdict)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing=True) from exc


class Gallery:
    """Which pictures a gallery shows, besides the period: those with this tag. On the Tagging page (`tagged`) each picture of this
    camera alone, with what the user says about it (app/tools/photo_tags.py)."""

    def __init__(
        self, tag: Literal["movement", "combined", "air", "sensor"] | None = None,
        tagged: str | None = Query(None, pattern=photo_tags.WANTED), as_of: int | None = Query(None, ge=0, le=photo_tags.FOREVER),
    ):
        self.tagged, self.as_of = tagged, as_of
        self.all_kinds = tuple(sentinel.PICTURES) if tagged is None else photo_tags.OF_ONE_CAMERA
        self.kinds = (tag,) if tag else self.all_kinds
        if tag and tag not in self.all_kinds:
            raise HTTPException(422, "such a picture is put together from several cameras")

    async def tags(self, http: httpx.AsyncClient, s: Settings, during: tuple[int, int]) -> tuple[sentinel.Only | None, dict[str, dict]]:
        if self.tagged is None:
            return None, {}
        docs = await photo_tags.docs(http, s, *during, emptied=True)
        return photo_tags.chosen(docs, self.tagged, self.as_of), {d["alert_id"]: photo_tags.shown(d) for d in docs}


OfGallery = Annotated[Gallery, Depends()]


@app.get("/v1/admin/sentinel/pictures", dependencies=[Admin])
async def sentinel_pictures(
    request: Request, s: OfDevice, during: During, gallery: OfGallery, limit: int = Query(24, ge=1, le=500), offset: Offset = 0,
) -> dict:
    _cosmos_ready(s)
    http = request.app.state.http
    try:
        only, tags = await gallery.tags(http, s, during)
        rows, counts = await sentinel.pictures(http, s, *during, gallery.kinds, limit, offset, only)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    _link_photos(s, rows)
    _link_clips(request, s, rows)
    if gallery.tagged is not None:
        rows = [{**r, "tags": tags.get(r["alert_id"])} for r in rows]
    return {"device_id": s.air_device_id, "counts": {k: counts[k] for k in gallery.all_kinds}, "offset": offset, "limit": limit, "pictures": rows}


@app.get("/v1/admin/sentinel/pictures/{alert_id}/place", dependencies=[Admin])
async def place_of_a_picture(request: Request, s: OfDevice, alert_id: str, during: During, gallery: OfGallery) -> dict:
    if not ALERT_ID.match(alert_id):
        raise HTTPException(422, "bad alert id")
    _cosmos_ready(s)
    http = request.app.state.http
    try:
        doc = await alert_details.find(http, s, alert_id)
        if doc is None:
            raise HTTPException(404, "no such picture")
        only, _ = await gallery.tags(http, s, during)
        return {"ts": int(doc["ts"]), "newer": await sentinel.place(http, s, doc, *during, gallery.kinds, only)}
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc


DESCRIPTIONS_AT_ONCE = 8


@app.get("/v1/admin/sentinel/descriptions", dependencies=[Admin])
async def photo_descriptions(request: Request, s: OfDevice, ids: Annotated[list[str], Query(min_length=1, max_length=60)]) -> dict:
    """What the detection program wrote about some photos; null for those that it has not described."""
    if not all(ALERT_ID.match(i) for i in ids):
        raise HTTPException(422, "bad alert id")
    _cosmos_ready(s)
    media_store(request)
    turn = asyncio.Semaphore(DESCRIPTIONS_AT_ONCE)

    async def one(alert_id: str) -> dict | None:
        async with turn:
            part = await alert_details.part(_described(request, s, alert_id))
        found = part["data"] or {}
        text = found.get("description") or found.get("finding")
        return {"text": text or None, "error": part["error"]} if text or part["error"] else None
    unique = list(dict.fromkeys(ids))
    return {"descriptions": dict(zip(unique, await asyncio.gather(*map(one, unique))))}


async def _described(request: Request, s: Settings, alert_id: str) -> dict | None:
    return alert_details.photo_result(await _photo(request, s, alert_id, "result"))


# ---------------------------------------------------------------- the user's tags of the photos (app/tools/photo_tags.py)


@contextmanager
def _tagging(writing: bool = False):
    """What the dashboard says when Cosmos DB or the media storage does not do it."""
    try:
        yield
    except media.MediaError as exc:
        raise HTTPException(502, f"media storage: {exc}") from exc
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing) from exc


def _desk(request: Request, s: Settings) -> photo_tags.Desk:
    _cosmos_ready(s)
    return photo_tags.Desk(request.app.state.http, s, media_store(request), partial(_stored, request, s), time.time())


@app.get("/v1/admin/tagging", dependencies=[Admin])
async def all_tags(request: Request, s: OfDevice, tz: str = Query("UTC", max_length=60)) -> dict:
    """What is tagged in the photos of this camera, and the list of what can happen."""
    _cosmos_ready(s)
    http, zone, now = request.app.state.http, _zone(tz), time.time()
    with _tagging():
        docs, listed = await asyncio.gather(photo_tags.docs(http, s), photo_tags.behaviours(http, s))
    told = photo_tags.statistics(docs, zone)
    for photo in (p for name in told["names"] for hour in name["rare"] for p in hour["photos"]):
        photo["thumb_url"] = signed_image_url(s, photo["alert_id"], "thumb", now)
    return {"device_id": s.air_device_id, "now": int(now), **listed, **told}


@app.get("/v1/admin/tagging/photos/{alert_id}", dependencies=[Admin])
async def photo_to_tag(request: Request, s: OfDevice, alert_id: str) -> dict:
    """What the detection program found in this photo, and what the user said about it."""
    if not ALERT_ID.match(alert_id):
        raise HTTPException(422, "bad alert id")
    desk = _desk(request, s)
    with _tagging():
        found, tags = await asyncio.gather(alert_details.part(_described(request, s, alert_id)), desk.read(alert_id))
    return {"alert_id": alert_id, "found": found, "tags": tags.model_dump()}


@app.put("/v1/admin/tagging/photos/{alert_id}", dependencies=[Admin])
async def tag_a_photo(request: Request, s: OfDevice, alert_id: str, body: photo_tags.Tags) -> dict:
    desk = _desk(request, s)
    with _tagging(writing=True):
        photo = (await photo_tags.photos(request.app.state.http, s, [alert_id])).get(alert_id)
        if photo is None:
            raise HTTPException(404, "no such photo")
        return {"tags": (await desk.change(photo, lambda _: body)).model_dump()}


class ManyPhotos(BaseModel):
    model_config = ConfigDict(extra="forbid")
    photos: dict[str, photo_tags.More] = Field(min_length=1, max_length=50, description="by alert id")


@app.post("/v1/admin/tagging/photos", dependencies=[Admin])
async def tag_many_photos(request: Request, s: OfDevice, body: ManyPhotos) -> dict:
    """Adds to the tags of these photos. The same once more changes nothing, so what failed can simply be sent again.

    `kept`: how many were marked the other way, secure or not, and stay so because of `only_unsaid`."""
    desk = _desk(request, s)
    with _tagging(writing=True):
        photos = await photo_tags.photos(request.app.state.http, s, list(body.photos))
        now = await _all_of(desk.change(photo, lambda tags, more=body.photos[i]: tags.and_also(more)) for i, photo in photos.items())
    kept = sum(body.photos[i].secure not in (None, tags.secure) for i, tags in zip(photos, now))
    return {"stored": len(photos), "missing": len(body.photos) - len(photos), "kept": kept}


async def _all_of(work) -> list:
    """Ends when nothing is running any more, also when something went wrong."""
    results = await asyncio.gather(*work, return_exceptions=True)
    for result in results:
        if isinstance(result, BaseException):
            raise result
    return results


class BehaviourList(BaseModel):
    model_config = ConfigDict(extra="forbid")
    behaviours: list[photo_tags.Behaviour] = Field(max_length=photo_tags.MOST_BEHAVIOURS)
    version: int = Field(ge=0, description="of the list that was changed")

    @field_validator("behaviours")
    @classmethod
    def _all_different(cls, some: list[photo_tags.Behaviour]) -> list[photo_tags.Behaviour]:
        if len({b.name.lower() for b in some}) != len(some):
            raise ValueError("two behaviours have the same name")
        return some


@app.put("/v1/admin/tagging/behaviours", dependencies=[Admin])
async def change_behaviours(request: Request, body: BehaviourList) -> dict:
    """What can happen in front of the cameras. Photos that are tagged with one that is not in the list any more keep it."""
    s = request.app.state.settings
    _cosmos_ready(s)
    try:
        with _tagging(writing=True):
            return await photo_tags.store_behaviours(request.app.state.http, s, media_store(request), body.behaviours, body.version, time.time())
    except photo_tags.Changed:
        raise HTTPException(409, "The list was changed in another window. Look at it, then try again.") from None


@app.post("/v1/admin/tagging/people", dependencies=[Admin])
async def number_of_a_person(request: Request) -> dict:
    """For somebody who is tagged by name for the first time. Who that is stays in the browser."""
    s = request.app.state.settings
    _cosmos_ready(s)
    with _tagging(writing=True):
        return {"person": await photo_tags.next_person(request.app.state.http, s, time.time())}


RENAMED_AT_ONCE = 40


@app.post("/v1/admin/tagging/rename", dependencies=[Admin])
async def rename_a_tag(request: Request, body: photo_tags.Rename) -> dict:
    """In the photos of all cameras, some at a time: to be sent again as long as some are `left`."""
    state, left, now = request.app.state, 0, []
    _cosmos_ready(state.settings)
    with _tagging(writing=True):
        for name in await _device_names(request.app):
            s = state.settings.for_device(name)
            desk, key = _desk(request, s), photo_tags.key_of(body.what, body.old)
            for doc in await photo_tags.docs(state.http, s):
                if key not in photo_tags.keys_of(doc):
                    continue
                if len(now) < RENAMED_AT_ONCE:
                    now.append(desk.change(doc, lambda tags: tags.renamed(body)))
                else:
                    left += 1
        await _all_of(now)
    return {"renamed": len(now), "left": left}


@app.get("/v1/admin/tagging/found", dependencies=[Admin])
async def found_in_photos(request: Request, s: OfDevice, during: During) -> dict:
    """All that the detection program found in the photos of a period, for the page to put together what looks alike."""
    _cosmos_ready(s)
    media_store(request)
    http, turn, now = request.app.state.http, asyncio.Semaphore(FILES_AT_ONCE), time.time()

    async def look(photo: dict) -> dict:
        async with turn:
            return await alert_details.part(_described(request, s, photo["alert_id"]))
    with _tagging():
        taken_then, docs = await asyncio.gather(taken(http, s, [s.air_device_id], *during), photo_tags.docs(http, s, *during))
        photos = [p for p in taken_then if p["kind"] in photo_tags.OF_ONE_CAMERA and ALERT_ID.match(p["alert_id"])][-MOST_PHOTOS:]
        results = await asyncio.gather(*map(look, photos))
    tagged = {d["alert_id"]: d for d in docs}
    return {
        "device_id": s.air_device_id, "pictures": len(photos), "processed": sum(r["data"] is not None for r in results), "unreadable": sum(bool(r["error"]) for r in results),
        "photos": [{"alert_id": p["alert_id"], "ts": p["ts"], "rotate": r["data"]["rotate"], "thumb_url": signed_image_url(s, p["alert_id"], "thumb", now),
                    "things": photo_tags.found_in(r["data"], tagged.get(p["alert_id"]))} for p, r in zip(photos, results) if r["data"] and r["data"]["detections"]]}


@app.get("/v1/admin/tagging/export", dependencies=[Admin])
async def export_tags(request: Request, s: OfDevice) -> dict:
    _cosmos_ready(s)
    http = request.app.state.http
    with _tagging():
        docs, listed = await asyncio.gather(photo_tags.docs(http, s), photo_tags.behaviours(http, s))
    return photo_tags.export(docs, listed["behaviours"], time.time())


@app.get("/v1/admin/sentinel/alerts/{alert_id}/image")
async def sentinel_alert_image(
    request: Request,
    s: OfDevice,
    alert_id: str,
    variant: Literal["full", "thumb"] = Query("full"),
    exp: int | None = Query(None),
    sig: str | None = Query(None, max_length=64),
    x_api_key: Annotated[str | None, Header()] = None,
) -> Response:
    signed = bool(exp and sig and exp >= time.time() and hmac.compare_digest(
        sig.encode(), _media_signature(s, _image_path(s, alert_id, variant), exp).encode()))
    if not signed:
        require_admin(request, x_api_key)
    if not ALERT_ID.match(alert_id):
        raise HTTPException(404, "no such alert")
    try:
        data = await _photo(request, s, alert_id, variant)
    except media.MediaError as exc:
        raise HTTPException(502, f"media storage: {exc}") from exc
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    if data is None:
        raise HTTPException(404, "photo not uploaded (yet)")
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


@app.get("/v1/admin/sentinel/alarms", dependencies=[Admin])
async def sentinel_alarms(
    request: Request, s: OfDevice, days: float = Query(30, gt=0, le=365), limit: int = Query(200, ge=1, le=500), peaks: bool = False,
) -> dict:
    _cosmos_ready(s)
    try:
        rows = await sentinel.pm_alarms(request.app.state.http, s, int(time.time() - days * 86400), limit, peaks)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    _link_photos(s, rows)
    return {"device_id": s.air_device_id, "days": days, "alarms": [{**r, "code": alerts.code_of(r)} for r in rows]}


@app.get("/v1/admin/sentinel/sensor-alerts", dependencies=[Admin])
async def sentinel_sensor_alerts(
    request: Request, s: OfDevice, days: float = Query(30, gt=0, le=365), limit: int = Query(200, ge=1, le=500)
) -> dict:
    _cosmos_ready(s)
    try:
        rows = await sentinel.sensor_alerts(request.app.state.http, s, int(time.time() - days * 86400), limit)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    _link_photos(s, rows)
    return {"device_id": s.air_device_id, "days": days, "alerts": rows}


def _link_photos(s: Settings, rows: list[dict]) -> None:
    now = time.time()
    for row in rows:
        has_one = row.get("image") or row.get("type") == "motion_alert"  # a movement does not say so
        if has_one and ALERT_ID.match(str(row.get("alert_id", ""))):
            row["thumb_url"] = signed_image_url(s, row["alert_id"], "thumb", now)
            row["image_url"] = signed_image_url(s, row["alert_id"], "full", now)


class SentinelSettings(BaseModel):
    """What the dashboard can change on the Pi (the limits are the Pi's own), and the lights
    settings, which stay on the gateway."""

    model_config = ConfigDict(extra="forbid")
    armed: bool | None = None
    motion_sensitivity: Literal["low", "medium", "high"] | None = None
    motion_min_percent: float | None = Field(default=None, ge=0.1, le=45,
                                             description="% of the picture; null: the sensitivity decides")
    motion_every_minutes: int | None = Field(default=None, ge=0, le=1440, description="pause between movement alerts")
    lights_on_motion: bool | None = None
    lights_seconds: int | None = Field(default=None, ge=5, le=7200)
    lights_only_at_night: bool | None = None
    pm25_alarm: float | None = Field(default=None, ge=1, le=2000, description="µg/m³; null turns it off")
    pm10_alarm: float | None = Field(default=None, ge=1, le=2000, description="µg/m³; null turns it off")
    pm_photo: float | None = Field(default=None, ge=1, le=2000, description="a photo, but no alarm, from this many µg/m³; null: none")
    camera_mode: Literal["auto", "day", "night"] | None = None
    publish_seconds: int | None = Field(default=None, ge=10, le=3600)
    working_period_min: int | None = Field(default=None, ge=0, le=30)


NULLABLE_SETTINGS = {"motion_min_percent", "pm25_alarm", "pm10_alarm", "pm_photo"}


@app.get("/v1/admin/sentinel/settings", dependencies=[Admin])
async def sentinel_settings(request: Request, s: OfDevice) -> dict:
    _cosmos_ready(s)
    state = request.app.state
    try:
        lights = await sentinel.lights_settings(state.http, state.settings)
        view = await sentinel.settings_view(state.http, s, lights)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc) from exc
    view["online"] = view["online"] or state.devices.uploads_now(s.air_device_id)
    return {**view, "live_frame": state.live.meta(s.air_device_id)}


@app.put("/v1/admin/sentinel/settings", dependencies=[Admin])
async def put_sentinel_settings(request: Request, s: OfDevice, body: SentinelSettings) -> dict:
    _cosmos_ready(s)
    changes = body.model_dump(exclude_unset=True)
    empty = sorted(k for k, v in changes.items() if v is None and k not in NULLABLE_SETTINGS)
    if empty:
        raise HTTPException(422, f"{', '.join(empty)} cannot be empty")
    if not changes:
        raise HTTPException(422, "nothing to change")
    for k in NULLABLE_SETTINGS:
        if changes.get(k) is not None:
            changes[k] = round(changes[k], 1)
    state = request.app.state
    try:
        lights = {k: changes.pop(k) for k in sentinel.LIGHTS_FIELDS if k in changes}
        if lights:
            state.lights_settings = await sentinel.save_lights_settings(state.http, state.settings, lights)
        if changes:
            await sentinel.request_settings(state.http, s, changes)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing=True) from exc
    state.overviews.pop(s.air_device_id, None)
    return await sentinel_settings(request, s)


class LiveRequest(BaseModel):
    seconds: float = Field(default=90, ge=0, le=sentinel.LIVE_MAX_SECONDS, description="0 stops the live view")


@app.post("/v1/admin/sentinel/live", dependencies=[Admin])
async def sentinel_live(request: Request, s: OfDevice, body: LiveRequest) -> dict:
    _cosmos_ready(s)
    frames: live.LiveFrames = request.app.state.live
    try:
        until = await sentinel.request_live(request.app.state.http, s, body.seconds)
    except httpx.HTTPError as exc:
        raise _cosmos_error(exc, writing=True) from exc
    frames.ask(s.air_device_id, until)
    return {"live_until": until, **frames.meta(s.air_device_id)}


@app.get("/v1/admin/sentinel/live/frame", dependencies=[Admin])
async def sentinel_live_frame(request: Request, s: OfDevice, after: int = Query(0, ge=0)) -> Response:
    frame = request.app.state.live.get(s.air_device_id)
    # A different number than the dashboard's last one, not a higher one: the count restarts
    # with the gateway.
    if not frame["data"] or frame["seq"] == after:
        return Response(status_code=204, headers={"X-Frame-Seq": str(frame["seq"])})
    motion = dict(zip(("X-Motion", "X-Motion-Needed"), map(str, frame["motion"] or ())))
    return Response(frame["data"], media_type="image/jpeg", headers={
        **motion, "X-Frame-Seq": str(frame["seq"]), "X-Frame-Time": f"{frame['ts']:.3f}", "Cache-Control": "no-store"})


# ------------------------------------------------- alarm lights (white and red on a movement)

STRIP_NAME = r"^[A-Za-z0-9_.-]+$"


class LightsCommand(BaseModel):
    alarm: bool = True
    seconds: float = Field(default=180, gt=0, le=alarm_lights.MAX_SECONDS)


@app.post("/v1/admin/lights", dependencies=[Admin])
async def admin_lights(request: Request, body: LightsCommand) -> dict:
    """The dashboard's Test and Stop buttons. A movement starts the alarm in _movement_reported."""
    lights: alarm_lights.AlarmLights = request.app.state.alarm_lights
    if not body.alarm:
        log.info("alarm lights stopped (dashboard)")
        return _of_our_strips(request, lights.stop("dashboard"))
    log.info("alarm lights on for %.0f s (dashboard)", body.seconds)
    return _of_our_strips(request, lights.trigger(body.seconds, None, "dashboard"))


def _of_our_strips(request: Request, view: dict) -> dict:
    return {**view, "strips": request.app.state.devices.shown_strips(view["strips"])}


@app.get("/v1/lights", dependencies=[Auth])
async def get_lights(
    request: Request,
    after: int | None = Query(None, description="the seq of the last answer: wait for a change"),
    wait: float = Query(0, ge=0, le=alarm_lights.MAX_WAIT),
    strip: str | None = Query(None, max_length=64, pattern=STRIP_NAME,
                              description="the strip asking (shown on the dashboard)"),
) -> dict:
    lights: alarm_lights.AlarmLights = request.app.state.alarm_lights
    if strip:
        lights.check_in(strip)
    view = await lights.wait(after, wait)
    if strip:
        lights.check_in(strip)
        view["strips"] = lights.view()["strips"]
    return _of_our_strips(request, view)
