"""Voice bot gateway: the Raspberry Pi sends speech or text, gets an answer back.

Bot endpoints (X-API-Key: GATEWAY_API_KEY or ADMIN_API_KEY)
  POST /v1/ask              {"text": "...", "session_id": "..."} -> JSON answer
  POST /v1/voice            multipart audio upload -> spoken answer (audio body)
                            or JSON with ?reply=json
  POST /v1/reset            forget a session's conversation
  GET  /v1/agents           the agents the router can pick from

Dashboard endpoints (X-API-Key: ADMIN_API_KEY)
  GET  /v1/admin/overview   stats, settings and service status
  GET  /v1/admin/requests   recent requests, newest first (?after_id= for polling)
  GET  /v1/admin/requests/{id}
  GET/PUT /v1/admin/settings     home stop and home location
  GET  /v1/admin/stations?q=     stop search, for picking the home stop
  GET  /v1/admin/transit         live departures from the home stop + disruptions
  GET  /v1/admin/knowledge       qdrant-manager collections
  GET  /v1/admin/sentinel        the Raspberry Pi sentinel: agents, collection frequency,
                                 network devices, findings and events (from Cosmos DB)

Air quality (X-API-Key: either key, or none when AIR_PUBLIC=true)
  GET  /air                 chart page of the Raspberry Pi's PM2.5 / PM10 readings
  GET  /v1/air?hours=24     the readings from Cosmos DB, averaged for the chart

GET /health needs no key.
"""

from __future__ import annotations

import asyncio
import base64
import hmac
import logging
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote

import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response
from openai import AsyncOpenAI
from pydantic import BaseModel, Field

from app import activity, speech
from app.agents import Orchestrator
from app.config import Settings, get_settings
from app.memory import ConversationMemory
from app.runtime import RuntimeSettings
from app.tools import air, knowledge, sentinel, transit

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("gateway")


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
    app.state.air_cache = {}
    app.state.orchestrator = Orchestrator(
        settings, openai, http,
        ConversationMemory(settings.memory_turns, settings.memory_ttl_seconds), runtime,
    )
    # Wake the knowledge base early in case it is a sleeping free instance.
    warm = asyncio.create_task(knowledge.warm(http, settings.qdrant_manager_url))
    yield
    warm.cancel()
    await http.aclose()
    await openai.close()


app = FastAPI(title="Voice Bot Gateway", version="1.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in get_settings().cors_allow_origins.split(",") if o.strip()],
    allow_methods=["GET", "POST", "PUT"],
    allow_headers=["X-API-Key", "Content-Type"],
    expose_headers=["X-Agent", "X-Transcript", "X-Answer", "X-Session-Id"],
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
        resp = await request.app.state.http.get(
            f"{s.qdrant_manager_url.rstrip('/')}/api/collections",
            params={"with_stats": "true"}, timeout=s.qdrant_timeout,
        )
        resp.raise_for_status()
        return {"url": s.qdrant_manager_url, "reachable": True, **resp.json()}
    except httpx.HTTPError as exc:
        return {"url": s.qdrant_manager_url, "reachable": False, "error": type(exc).__name__}


# ---------------------------------------------------------------- air quality

AIR_PAGE = Path(__file__).parent / "static" / "air.html"
AIR_CACHE_SECONDS = 30


def require_air_access(request: Request, x_api_key: Annotated[str | None, Header()] = None) -> None:
    if request.app.state.settings.air_public:
        return
    require_key(request, x_api_key)


@app.get("/air", response_class=HTMLResponse, include_in_schema=False)
async def air_page() -> HTMLResponse:
    # The page itself holds no data; it asks for the key when /v1/air answers 401.
    return HTMLResponse(AIR_PAGE.read_text(), headers={"Cache-Control": "no-cache"})


@app.get("/v1/air", dependencies=[Depends(require_air_access)])
async def air_readings(request: Request, hours: float = Query(24, gt=0, le=24 * 31)) -> dict:
    s: Settings = request.app.state.settings
    if not (s.cosmos_endpoint and s.cosmos_key):
        raise HTTPException(503, "air quality is not configured (COSMOS_ENDPOINT / COSMOS_KEY)")
    cache: dict = request.app.state.air_cache
    now = air.now()
    key = round(hours, 2)
    hit = cache.get(key)
    if hit and now - hit[0] < AIR_CACHE_SECONDS:
        return hit[1]
    since = now - int(hours * 3600)
    try:
        rows = await air.air_since(request.app.state.http, s, since)
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"Cosmos DB answered {exc.response.status_code}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"Cosmos DB unreachable: {type(exc).__name__}") from exc
    result = air.payload(rows, since, now, s.air_device_id, hours)
    cache[key] = (now, result)
    return result


@app.get("/v1/admin/sentinel", dependencies=[Admin])
async def sentinel_overview(request: Request) -> dict:
    s: Settings = request.app.state.settings
    if not (s.cosmos_endpoint and s.cosmos_key):
        raise HTTPException(503, "the sentinel is not configured (COSMOS_ENDPOINT / COSMOS_KEY)")
    cache: dict = request.app.state.air_cache
    now = air.now()
    hit = cache.get("sentinel")
    if hit and now - hit[0] < AIR_CACHE_SECONDS:
        return hit[1]
    try:
        result = await sentinel.overview(request.app.state.http, s, now)
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"Cosmos DB answered {exc.response.status_code}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"Cosmos DB unreachable: {type(exc).__name__}") from exc
    cache["sentinel"] = (now, result)
    return result
