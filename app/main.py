"""Voice bot gateway: the Raspberry Pi sends speech or text, gets an answer back.

Endpoints
  GET  /health              liveness for Render (no auth)
  POST /v1/ask              {"text": "...", "session_id": "..."} -> JSON answer
  POST /v1/voice            multipart audio upload -> spoken answer (audio body)
                            or JSON with ?reply=json
  POST /v1/reset            forget a session's conversation
  GET  /v1/agents           the agents the router can pick from
"""

from __future__ import annotations

import asyncio
import base64
import hmac
import logging
from contextlib import asynccontextmanager
from typing import Annotated, Literal
from urllib.parse import quote

import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse, Response
from openai import AsyncOpenAI
from pydantic import BaseModel, Field

from app import speech
from app.agents import Orchestrator
from app.config import Settings, get_settings
from app.memory import ConversationMemory
from app.tools import knowledge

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
    app.state.settings = settings
    app.state.http = http
    app.state.openai = openai
    app.state.orchestrator = Orchestrator(
        settings, openai, http, ConversationMemory(settings.memory_turns, settings.memory_ttl_seconds)
    )
    # Wake the knowledge base early in case it is a sleeping free instance.
    warm = asyncio.create_task(knowledge.warm(http, settings.qdrant_manager_url))
    yield
    warm.cancel()
    await http.aclose()
    await openai.close()


app = FastAPI(title="Voice Bot Gateway", version="1.0.0", lifespan=lifespan)


def require_key(
    request: Request, x_api_key: Annotated[str | None, Header()] = None
) -> None:
    expected = request.app.state.settings.gateway_api_key
    if expected and not hmac.compare_digest((x_api_key or "").encode(), expected.encode()):
        raise HTTPException(401, "invalid or missing X-API-Key")


Auth = Depends(require_key)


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


@app.get("/health", tags=["ops"])
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/v1/agents", dependencies=[Auth])
async def list_agents(orch: Annotated[Orchestrator, Depends(orchestrator)]) -> list[dict[str, str]]:
    return [{"name": a.name, "description": a.description} for a in orch.agents.values()]


@app.post("/v1/ask", response_model=AskResponse, dependencies=[Auth])
async def ask(body: AskRequest, orch: Annotated[Orchestrator, Depends(orchestrator)]) -> AskResponse:
    agent, answer = await orch.answer(body.session_id, body.text, body.agent)
    return AskResponse(session_id=body.session_id, agent=agent, answer=answer)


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

    transcript = await speech.transcribe(
        request.app.state.openai, settings, audio.filename or "audio.wav", data, language
    )
    if not transcript:
        return JSONResponse({"session_id": session_id, "transcript": "", "agent": None, "answer": ""})

    agent, answer = await orch.answer(session_id, transcript)

    tts = settings.tts_provider.lower() == "openai"
    audio_out = await speech.synthesize(request.app.state.openai, settings, answer) if tts else b""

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
