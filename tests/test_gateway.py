"""Offline tests: OpenAI and the HTTP services are faked."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.tools import knowledge, weather


class FakeResponses:
    """Router answers with `route`; agents first call a tool, then answer."""

    def __init__(self, route: str, tool_call: tuple[str, dict] | None = None):
        self.route = route
        self.tool_call = tool_call
        self.calls: list[dict] = []

    async def create(self, **kwargs):
        self.calls.append(kwargs)
        if "text" in kwargs:  # router
            return SimpleNamespace(id="r", output=[], output_text=json.dumps({"agent": self.route}))
        if self.tool_call and "previous_response_id" not in kwargs:
            name, args = self.tool_call
            call = SimpleNamespace(type="function_call", call_id="c1", name=name, arguments=json.dumps(args))
            return SimpleNamespace(id="a1", output=[call], output_text="")
        return SimpleNamespace(id="a2", output=[], output_text="It is sunny.")


class FakeAudio:
    def __init__(self):
        self.transcriptions = SimpleNamespace(create=self._stt)
        self.speech = SimpleNamespace(create=self._tts)

    async def _stt(self, **kwargs):
        return SimpleNamespace(text="what's the weather in Milan?")

    async def _tts(self, **kwargs):
        return SimpleNamespace(content=b"RIFFfake")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("GATEWAY_API_KEY", "secret")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    monkeypatch.setenv("QDRANT_MANAGER_URL", "http://kb.invalid")
    get_settings.cache_clear()

    async def no_warm(*a, **k):
        return None

    monkeypatch.setattr(knowledge, "warm", no_warm)
    from app.main import app

    with TestClient(app) as c:
        fake = FakeResponses("weather", ("get_weather", {"location": "Milan", "days": 1, "language": "en"}))
        c.app.state.openai.responses = fake
        c.app.state.openai.audio = FakeAudio()

        async def fake_weather(http, location, days=1, language="en"):
            return {"location": location, "current": {"temperature_2m": 21}}

        monkeypatch.setattr(weather, "get_weather", fake_weather)
        c.fake = fake
        yield c
    get_settings.cache_clear()


def test_health_needs_no_key(client):
    assert client.get("/health").json() == {"status": "ok"}


def test_key_required(client):
    assert client.post("/v1/ask", json={"text": "hi"}).status_code == 401
    assert client.post("/v1/ask", json={"text": "hi"}, headers={"X-API-Key": "nope"}).status_code == 401


def test_ask_routes_and_runs_tool_loop(client):
    r = client.post("/v1/ask", json={"text": "weather in Milan?"}, headers={"X-API-Key": "secret"})
    assert r.status_code == 200
    assert r.json()["agent"] == "weather"
    assert r.json()["answer"] == "It is sunny."
    follow_up = client.fake.calls[-1]
    assert follow_up["previous_response_id"] == "a1"
    out = follow_up["input"][0]
    assert out["type"] == "function_call_output" and json.loads(out["output"])["location"] == "Milan"


def test_voice_returns_audio_with_headers(client):
    r = client.post(
        "/v1/voice",
        headers={"X-API-Key": "secret"},
        files={"audio": ("q.wav", b"RIFF....", "audio/wav")},
        data={"session_id": "kitchen"},
    )
    assert r.status_code == 200
    assert r.headers["content-type"] == "audio/wav"
    assert r.content == b"RIFFfake"
    assert r.headers["x-agent"] == "weather"


def test_voice_json_and_memory(client):
    h = {"X-API-Key": "secret"}
    files = {"audio": ("q.wav", b"RIFF....", "audio/wav")}
    r = client.post("/v1/voice?reply=json", headers=h, files=files, data={"session_id": "s1"})
    body = r.json()
    assert body["transcript"].startswith("what's the weather")
    assert body["audio_base64"]
    # second turn carries the first as history
    client.post("/v1/ask", json={"text": "and tomorrow?", "session_id": "s1"}, headers=h)
    agent_first_call = [c for c in client.fake.calls if "text" not in c and "previous_response_id" not in c][-1]
    roles = [m["role"] for m in agent_first_call["input"]]
    assert roles == ["user", "assistant", "user"]


@pytest.mark.anyio
async def test_knowledge_search_parses_hits():
    def handler(request: httpx.Request):
        assert request.url.path == "/api/search"
        assert request.url.params["collection"] == "recipes"
        return httpx.Response(200, json={"hits": [{"score": 0.9, "payload": {"text": "Risotto...", "title": "Risotto"}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        result = await knowledge.search(http, "http://kb", "recipes", "risotto")
    assert result["passages"][0]["title"] == "Risotto"


@pytest.mark.anyio
async def test_knowledge_search_degrades_when_down():
    def handler(request):
        raise httpx.ConnectError("down")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        result = await knowledge.search(http, "http://kb", "recipes", "risotto")
    assert "unreachable" in result["error"] and result["passages"] == []


@pytest.mark.anyio
async def test_weather_formats_forecast():
    def handler(request: httpx.Request):
        if "geocoding" in request.url.host:
            return httpx.Response(200, json={"results": [{"name": "Milan", "country": "Italy", "latitude": 45.4, "longitude": 9.2}]})
        return httpx.Response(200, json={
            "timezone": "Europe/Rome",
            "current": {"temperature_2m": 12.0, "weather_code": 3},
            "daily": {"time": ["2026-12-04"], "weather_code": [61], "temperature_2m_max": [13],
                      "temperature_2m_min": [6], "precipitation_probability_max": [80],
                      "precipitation_sum": [4.2], "wind_speed_10m_max": [15]},
        })

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        result = await weather.get_weather(http, "Milan")
    assert result["location"] == "Milan, Italy"
    assert result["current"]["conditions"] == "overcast"
    assert result["forecast"][0]["conditions"] == "light rain"


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_weather_falls_back_to_met_norway_on_429():
    seen = []

    def handler(request: httpx.Request):
        seen.append(request.url.host)
        if "geocoding" in request.url.host:
            return httpx.Response(200, json={"results": [{"name": "Zurich", "country": "Switzerland",
                                                          "latitude": 47.36667, "longitude": 8.55, "timezone": "Europe/Zurich"}]})
        if request.url.host == "api.open-meteo.com":
            return httpx.Response(429, json={"error": True, "reason": "Daily API request limit exceeded."})
        assert request.headers["User-Agent"].startswith("voice-bot-gateway")
        assert request.url.params["lat"] == "47.3667"
        now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        series = [
            {"time": (now + timedelta(hours=h)).isoformat().replace("+00:00", "Z"),
             "data": {"instant": {"details": {"air_temperature": 3.0 + h, "wind_speed": 2.0, "relative_humidity": 80}},
                      "next_1_hours": {"summary": {"symbol_code": "lightrain_day"}, "details": {"precipitation_amount": 0.5}}}}
            for h in range(3)
        ]
        return httpx.Response(200, json={"properties": {"timeseries": series}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        result = await weather.get_weather(http, "Zurich")
    assert seen == ["geocoding-api.open-meteo.com", "api.open-meteo.com", "api.met.no"]
    assert result["source"] == "MET Norway" and result["location"] == "Zurich, Switzerland"
    assert result["current"]["conditions"] == "light rain"
    assert result["current"]["wind_speed_10m"] == 7.2
    assert result["forecast"] and result["forecast"][0]["temp_min_c"] == 3.0
