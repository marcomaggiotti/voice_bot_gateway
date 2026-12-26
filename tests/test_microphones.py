"""What a device's microphones do: reports, statistics."""

import json
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.tools.microphones import statistics
from tests.test_device_choice import Partitions
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, COSMOS_KEY

ZURICH = ZoneInfo("Europe/Zurich")
URL = "/v1/devices/drago_bot/microphones"
STATE = {"channels": 4, "beamforming": True, "levels_db": [-52.0, -51.5, -53.1, -52.2], "dead_mics": [], "clipping_mics": [],
         "error": None, "recording": False, "alert_mode": {"available": True, "enabled": False, "sources": []}}


def window(ts, *events, listened=300, sound=30, level=-50.0, peak=-20.0):
    return {"ts": ts, "listened": listened, "sound": sound, "level": level, "peak": peak, "events": list(events)}


def test_statistics():
    noon = int(datetime(2026, 12, 25, 12, tzinfo=ZURICH).timestamp())
    rows = [
        window(noon, {"t": noon + 10, "kind": "radio", "station": "jazz"}, {"t": noon + 20, "kind": "not_understood"}),
        window(noon + 300, {"t": noon + 310, "kind": "ask", "ok": False}, level=-30.0, peak=-5.0, sound=300),
        {"ts": noon - 3600, "events": [{"t": noon - 3500, "kind": "custom", "label": "good night"},
                                       {"t": noon - 3400, "kind": "alert_loud"}]},  # from the log: no loudness
    ]
    s = statistics(rows, noon - 86400, noon + 600, ZURICH)
    assert s["summary"] == {
        "listened": 600, "sound": 330, "level": -33.0, "loudest": {"ts": noon + 300, "peak": -5.0}, "commands": 4,
        "not_understood": 1, "questions": 1, "questions_failed": 1, "alerts": 1}
    assert [(p["ts"], p["level"], p["sound"]) for p in s["points"]] == [(noon, -50.0, 10.0), (noon + 300, -30.0, 100.0)]
    bars = {b["ts"]: b for b in s["timeline"]["bars"]}
    assert s["timeline"]["hourly"] and bars[noon] == {"ts": noon, "understood": 2, "missed": 1, "alerts": 0}
    assert bars[noon - 3600]["alerts"] == 1
    assert (s["by_hour"][11], s["by_hour"][12]) == (1, 3)
    assert {"kind": "custom", "label": "good night", "count": 1} in s["kinds"]
    assert [e["kind"] for e in s["events"]] == ["ask", "not_understood", "radio", "alert_loud", "custom"]


def test_days_follow_the_clock_change():
    end = int(datetime(2026, 10, 28, 12, tzinfo=ZURICH).timestamp())
    s = statistics([], end - 7 * 86400, end, ZURICH)
    assert [datetime.fromtimestamp(b["ts"], ZURICH).hour for b in s["timeline"]["bars"]] == [0] * 8
    assert s["summary"]["level"] is None and s["points"] == []


@pytest.fixture
def drago(client, monkeypatch):  # noqa: F811
    state, cosmos = client.app.state, Partitions("sentinel-pi", "drago_bot")
    monkeypatch.setattr(state.settings, "cosmos_endpoint", "https://acct.documents.azure.com:443/")
    monkeypatch.setattr(state.settings, "cosmos_key", COSMOS_KEY)
    real, state.http = state.http, httpx.AsyncClient(transport=httpx.MockTransport(cosmos.handler))
    state.microphones.latest.clear(), state.microphones._cache.clear()
    yield client, cosmos
    state.http = real


def test_report_and_view(drago):
    c, cosmos = drago
    now = int(time.time())
    start = now // 300 * 300
    body = {"now": STATE, "windows": [window(start - 300, {"t": start - 200, "kind": "time"})],
            "current": window(start, {"t": start, "kind": "status"}, listened=20, sound=0)}
    assert c.put(URL, json=body).status_code == 401
    key = {"X-API-Key": "secret"}
    r = c.put(URL, json=body, headers=key)
    assert r.status_code == 200, r.text
    assert c.put(URL, json=body, headers=key).status_code == 200, "sent again after a lost answer"
    assert list(cosmos["drago_bot"]) == [f"drago_bot-mic-{start - 300}"] and not cosmos["sentinel-pi"]

    def view(**params):
        return c.get("/v1/admin/microphones", params={"device": "drago_bot", **params}, headers=ADMIN)

    d = view(tz="Europe/Zurich").json()
    assert d["now"]["levels_db"] == STATE["levels_db"] and d["now_ts"] >= now
    assert d["summary"]["commands"] == 2 and d["summary"]["listened"] == 320
    assert view(tz="Not/AZone").status_code == 422 and view(tz="../etc/passwd").status_code == 422
    assert c.get("/v1/admin/microphones", params={"device": "sentinel-pi"}, headers=ADMIN).json()["now"] is None
    assert c.get("/v1/admin/microphones").status_code == 401


def test_the_device_learns_when_nothing_was_stored(drago, monkeypatch):
    c, cosmos = drago
    key = {"X-API-Key": "secret"}
    body = {"now": STATE, "windows": [window(1_766_000_100)], "current": window(1_766_000_400)}
    real = cosmos.pis["drago_bot"].handler
    cosmos.pis["drago_bot"].handler = lambda request: httpx.Response(429)
    assert c.put(URL, json=body, headers=key).status_code == 502
    cosmos.pis["drago_bot"].handler = real
    monkeypatch.setattr(c.app.state.settings, "cosmos_key", "")
    assert c.put(URL, json=body, headers=key).status_code == 503
    assert c.put(URL, json={**body, "windows": []}, headers=key).status_code == 200
    spoken = {**body, "current": window(1_766_000_400, {"t": 1_766_000_401, "kind": "ask", "text": "my secret"})}
    assert c.put(URL, json={**spoken, "windows": []}, headers=key).status_code == 200
    assert "secret" not in json.dumps(c.app.state.microphones.latest)
