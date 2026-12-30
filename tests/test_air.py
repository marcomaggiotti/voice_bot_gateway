"""Air quality: Cosmos DB REST query, chart data and the /air endpoints (all offline)."""

from __future__ import annotations

import json
from urllib.parse import unquote

import httpx
import pytest

from app.tools import air
from tests.test_gateway import client  # noqa: F401  (fixture)

KEY = "dsZQi3KtZmCv1ljt3VNWNm7sQUF1y5rJfC6kv5JiwvW0EndXdDku/dkKBp8/ufDToSxLkbt0sm4n0mDvkzjMyA=="


def test_auth_header_matches_azure_sdk():
    # Expected value computed with azure-cosmos's own master-key signer.
    h = air.auth_header(KEY, "post", "docs", "dbs/sentinel/colls/readings", "Tue, 08 Dec 2026 13:20:00 GMT")
    assert unquote(h) == "type=master&ver=1.0&sig=4ijdO9U5RbzlYN0pRnBkd82p0Tjne8ogKpMeygUeulg="


@pytest.mark.anyio
async def test_query_follows_continuation_in_one_partition():
    calls = []

    def handler(request: httpx.Request):
        calls.append(request)
        if "x-ms-continuation" not in request.headers:
            return httpx.Response(200, json={"Documents": [{"ts": 120}]}, headers={"x-ms-continuation": "next"})
        return httpx.Response(200, json={"Documents": [{"ts": 60}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        rows = await air.query(http, "https://acct.documents.azure.com:443/", KEY, "sentinel", "readings",
                               "sentinel-pi", "SELECT * FROM c", [])
    assert [r["ts"] for r in rows] == [120, 60]
    first = calls[0]
    assert str(first.url) == "https://acct.documents.azure.com/dbs/sentinel/colls/readings/docs"
    assert first.headers["x-ms-documentdb-partitionkey"] == '["sentinel-pi"]'
    assert first.headers["content-type"] == "application/query+json"
    assert unquote(first.headers["authorization"]).startswith("type=master&ver=1.0&sig=")
    assert calls[1].headers["x-ms-continuation"] == "next"


def test_payload_downsamples_to_chart_points():
    rows = [{"ts": t, "pm25": 10.0 + (t // 60) % 2, "pm10": 20.0} for t in range(0, 86400, 60)]
    p = air.payload(rows, 0, 86400, "pi", 24)
    assert len(p["points"]) == 360 and p["points"][1]["ts"] == 240
    assert p["points"][0]["pm25"] == 10.5 and p["points"][0]["pm25_max"] == 11.0
    assert p["summary"]["pm25"] == {"avg": 10.5, "max": 11.0} and p["latest"]["ts"] == 86340
    assert air.payload([], 0, 60, "pi", 1)["latest"] is None


def test_air_endpoint(client, monkeypatch):
    s = client.app.state.settings
    assert client.get("/v1/air", headers={"X-API-Key": "secret"}).status_code == 503  # not configured

    monkeypatch.setattr(s, "cosmos_endpoint", "https://acct.documents.azure.com/")
    monkeypatch.setattr(s, "cosmos_key", KEY)
    seen = {}

    async def fake_between(http, settings, since_ts, until_ts=None):
        seen["since"] = since_ts
        return [{"ts": since_ts + 60, "pm25": 4.0, "pm10": 8.0}, {"ts": since_ts + 120, "pm25": 6.0, "pm10": 9.0}]

    monkeypatch.setattr(air, "air_between", fake_between)
    assert client.get("/v1/air").status_code == 401
    body = client.get("/v1/air?hours=6", headers={"X-API-Key": "secret"}).json()
    assert body["count"] == 2 and body["latest"]["pm25"] == 6.0 and body["summary"]["pm25"]["avg"] == 5.0
    assert body["until"] - seen["since"] == 6 * 3600

    monkeypatch.setattr(s, "air_public", True)
    assert client.get("/v1/air?hours=6").status_code == 200

    page = client.get("/air")
    assert page.status_code == 200 and 'data-api="/v1/air"' in page.text


def test_sentinel_endpoint(client, monkeypatch):
    from app.tools import sentinel

    s = client.app.state.settings
    admin = {"X-API-Key": "secret"}  # no ADMIN_API_KEY in the fixture: the gateway key is the admin key
    assert client.get("/v1/admin/sentinel", headers=admin).status_code == 503

    monkeypatch.setattr(s, "cosmos_endpoint", "https://acct.documents.azure.com/")
    monkeypatch.setattr(s, "cosmos_key", KEY)
    queries = []

    def handler(request: httpx.Request):
        if request.method == "GET":
            return httpx.Response(404)
        body = json.loads(request.content)
        queries.append(body)
        q = body["query"]
        if "pi_status" in q:
            docs = [{"type": "pi_status", "deviceId": "sentinel-pi", "ts": 10, "_rid": "x", "agents": [{"agent": "air", "state": "running"}],
                     "collection": {"publish_seconds": 60, "working_period_min": 0}}]
        elif "net_summary" in q:
            docs = [{"type": "net_summary", "ts": 5, "network": {"id": "h", "name": "Home"}, "devices": [], "counts": {}},
                    {"type": "net_summary", "ts": 9, "network": {"id": "l", "name": "Luca"}, "devices": [], "counts": {}}]
        else:
            docs = [{"ts": 1, "kind": "new_device"}, {"ts": 3, "kind": "port_scan"}]
        return httpx.Response(200, json={"Documents": docs})

    real_http = client.app.state.http
    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        body = client.get("/v1/admin/sentinel", headers=admin).json()
    finally:
        client.app.state.http = real_http
    assert body["status"]["collection"]["publish_seconds"] == 60 and "_rid" not in body["status"]
    assert [n["network"]["name"] for n in body["networks"]] == ["Luca", "Home"], "most recent first"
    assert [e["kind"] for e in body["events"]] == ["port_scan", "new_device"]
    since = next(q for q in queries if "net_event" in q["query"])["parameters"][0]["value"]
    assert body and since > 0
    assert client.get("/v1/admin/sentinel").status_code == 401
