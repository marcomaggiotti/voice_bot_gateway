"""Transit tools, the activity log and the dashboard endpoints (all offline)."""

from __future__ import annotations

import json
from datetime import datetime, timezone

import httpx
import pytest

from app.tools import transit
from tests.test_gateway import client  # noqa: F401  (fixture)

NOW = datetime(2026, 12, 6, 14, 0, tzinfo=timezone.utc)

STATIONBOARD = {
    "station": {"id": "8591299", "name": "Zürich, Paradeplatz"},
    "stationboard": [
        {"category": "T", "number": "11", "to": "Zürich, Rehalp",
         "stop": {"departure": "2026-12-06T15:03:00+0100", "delay": 0, "prognosis": {"departure": None}}},
        {"category": "T", "number": "8", "to": "Zürich, Klusplatz",
         "stop": {"departure": "2026-12-06T15:05:00+0100", "delay": 2,
                  "prognosis": {"departure": "2026-12-06T15:07:00+0100"}}},
    ],
}

ALERTS = {
    "entity": [
        {"id": "1", "alert": {"cause": "ACCIDENT", "effect": "DETOUR",
                              "headerText": {"translation": [{"text": "Unfall Zürich, Paradeplatz", "language": "de"},
                                                             {"text": "Accident at Zürich, Paradeplatz", "language": "en"}]},
                              "descriptionText": {"translation": [{"text": "Trams 8 and 11 diverted.", "language": "en"}]}}},
        {"id": "2", "alert": {"header_text": {"translation": [{"text": "Bauarbeiten Bern Bahnhof", "language": "de"}]}}},
    ]
}


def mock(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.anyio
async def test_departures_minutes_and_line_filter():
    seen = {}

    def handler(request: httpx.Request):
        seen.update(request.url.params)
        return httpx.Response(200, json=STATIONBOARD)

    async with mock(handler) as http:
        board = await transit.departures(http, "Paradeplatz", now=NOW)
        only_8 = await transit.departures(http, "Paradeplatz", line="8", mode="tram", now=NOW)
    assert board["station"] == "Zürich, Paradeplatz"
    first, second = board["departures"]
    assert (first["line"], first["kind"], first["in_minutes"]) == ("11", "tram", 3)
    assert second["in_minutes"] == 7, "uses the live prognosis, not the timetable"
    assert [d["line"] for d in only_8["departures"]] == ["8"]
    assert seen["transportations[]"] == "tram"


@pytest.mark.anyio
async def test_connection_legs():
    payload = {"connections": [{
        "from": {"departure": "2026-12-06T15:03:00+0100"}, "to": {"arrival": "2026-12-06T15:20:00+0100"},
        "duration": "00d00:17:00", "transfers": 1,
        "sections": [
            {"journey": {"category": "T", "number": "11", "to": "Zürich, Auzelg"},
             "departure": {"station": {"name": "Zürich, Paradeplatz"}, "departure": "2026-12-06T15:03:00+0100"},
             "arrival": {"station": {"name": "Zürich HB"}, "arrival": "2026-12-06T15:09:00+0100"}},
            {"journey": None, "walk": {"duration": 120}, "departure": {}, "arrival": {"station": {"name": "Zürich HB"}}},
        ]}]}
    async with mock(lambda r: httpx.Response(200, json=payload)) as http:
        result = await transit.connection(http, "Paradeplatz", "Oerlikon")
    trip = result["connections"][0]
    assert (trip["departs"], trip["arrives"], trip["duration"]) == ("15:03", "15:20", "00:17")
    assert trip["legs"][0]["line"] == "tram 11" and trip["legs"][1] == {"walk_to": "Zürich HB"}


@pytest.mark.anyio
async def test_disruptions_filter_area_and_need_key():
    def handler(request: httpx.Request):
        assert request.headers["Authorization"] == "Bearer k"
        assert request.url.params["format"] == "JSON"
        return httpx.Response(200, json=ALERTS)

    async with mock(handler) as http:
        result = await transit.disruptions(http, "http://feed", "k", area="Zürich")
        missing = await transit.disruptions(http, "http://feed", "", area="Zürich")
    assert result["count"] == 1
    assert result["alerts"][0]["summary"] == "Accident at Zürich, Paradeplatz"
    assert result["alerts"][0]["cause"] == "ACCIDENT"
    assert "not configured" in missing["error"]


H = {"X-API-Key": "secret"}


def test_admin_requires_key(client):  # noqa: F811
    assert client.get("/v1/admin/overview").status_code == 401


def test_requests_are_logged_with_tool_calls(client):  # noqa: F811
    r = client.post("/v1/ask", json={"text": "weather in Milan?", "session_id": "pi"}, headers=H)
    rid = r.json()["request_id"]
    items = client.get("/v1/admin/requests", headers=H).json()
    assert items[0]["id"] == rid
    detail = client.get(f"/v1/admin/requests/{rid}", headers=H).json()
    assert detail["question"] == "weather in Milan?"
    assert detail["agent"] == "weather" and detail["answer"] == "It is sunny."
    assert detail["tools"][0]["name"] == "get_weather"
    assert json.loads(detail["tools"][0]["result"])["location"] == "Milan"
    assert {"route", "agent", "total"} <= set(detail["timings_ms"])
    assert client.get(f"/v1/admin/requests?after_id={rid}", headers=H).json() == []
    stats = client.get("/v1/admin/overview", headers=H).json()["stats"]
    assert stats["requests"] == 1 and stats["by_agent"] == {"weather": 1}


def test_settings_update_reaches_agents(client, tmp_path):  # noqa: F811
    client.app.state.runtime.path = str(tmp_path / "s.json")
    r = client.put("/v1/admin/settings", json={"home_stop": "Zürich, Bellevue"}, headers=H)
    assert r.json()["home_stop"] == "Zürich, Bellevue"
    assert json.loads((tmp_path / "s.json").read_text())["home_stop"] == "Zürich, Bellevue"
    client.post("/v1/ask", json={"text": "next tram?", "agent": "transit"}, headers=H)
    agent_call = [c for c in client.fake.calls if "text" not in c][0]
    assert "Zürich, Bellevue" in agent_call["instructions"]


@pytest.fixture
def anyio_backend():
    return "asyncio"


def test_failed_request_is_logged(client):  # noqa: F811
    async def boom(**kwargs):
        if "text" in kwargs:
            return type("R", (), {"output_text": '{"agent": "general"}', "usage": None})()
        raise RuntimeError("openai down")

    client.fake.create = boom
    with pytest.raises(RuntimeError):
        client.post("/v1/ask", json={"text": "hello there"}, headers=H)
    item = client.get("/v1/admin/requests", headers=H).json()[0]
    assert item["question"] == "hello there" and item["status"] == 500
    assert "openai down" in item["error"]
    assert client.get("/v1/admin/overview", headers=H).json()["stats"]["errors"] == 1


def test_admin_key_separate_from_pi_key(client, monkeypatch):  # noqa: F811
    client.app.state.settings.admin_api_key = "admin"
    try:
        assert client.get("/v1/admin/overview", headers=H).status_code == 401, "Pi key cannot read the log"
        assert client.get("/v1/admin/overview", headers={"X-API-Key": "admin"}).status_code == 200
        r = client.post("/v1/ask", json={"text": "hi"}, headers={"X-API-Key": "admin"})
        assert r.status_code == 200, "dashboard can send test questions"
    finally:
        client.app.state.settings.admin_api_key = ""


@pytest.mark.anyio
async def test_tool_http_error_shows_status_and_body():
    from app.agents import Orchestrator

    async def handler(args):
        req = httpx.Request("GET", "https://api.open-meteo.com/v1/forecast")
        raise httpx.HTTPStatusError("x", request=req, response=httpx.Response(429, text="Too many requests", request=req))

    out = json.loads(await Orchestrator._call_tool(None, {"get_weather": handler}, "get_weather", "{}"))
    assert out["error"] == "get_weather failed: HTTP 429 from api.open-meteo.com: Too many requests"
