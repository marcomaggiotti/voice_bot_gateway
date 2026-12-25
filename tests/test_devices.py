"""The Devices page, and the stored entries of the knowledge base."""

import json

import httpx
import pytest

from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, COSMOS_KEY

NOW = 1_766_000_000
HEALTH = {"boot": NOW - 5000, "temperature": 51.2, "disk_free_percent": 63}


class Backend:
    """Cosmos DB with several Pis, and qdrant-manager."""

    def __init__(self):
        self.docs, self.requests, self.cross_partition, self.up, self.key = {}, [], True, True, ""

    def handler(self, request):
        self.requests.append(request)
        if request.url.host == "kb.invalid":
            return self.knowledge(request)
        if not self.up:
            raise httpx.ConnectError("down")
        if request.method == "GET":
            doc = self.docs.get(request.url.path.rsplit("/", 1)[1])
            return httpx.Response(200, json=doc) if doc else httpx.Response(404)
        body = json.loads(request.content)
        if request.headers.get("x-ms-documentdb-is-upsert"):
            self.docs[body["id"]] = body
            return httpx.Response(201, json=body)
        assert request.headers["x-ms-documentdb-query-enablecrosspartition"] == "True"
        assert "x-ms-documentdb-partitionkey" not in request.headers
        if not self.cross_partition:
            return httpx.Response(400)
        return httpx.Response(200, json={"Documents": list(self.docs.values())})

    def knowledge(self, request):
        if self.key and request.headers.get("x-api-key") != self.key:
            return httpx.Response(401)
        point = {"id": "7c9e", "score": 0.8, "payload": {
            "title": "Risotto", "text": "Toast the rice.", "document_id": "d1", "chunk_ordinal": 2,
            "embedding_model": "bge", "page": 4}}
        path = request.url.path
        if path == "/api/points":
            return httpx.Response(200, json={"points": [{**point, "score": 0}], "next_offset": "abc"})
        if path == "/api/search":
            return httpx.Response(200, json={"hits": [point]})
        if path == "/api/points/7c9e":
            return httpx.Response(200, json={**point, "vector": [0.25, -0.5]})
        if path == "/api/documents":
            return httpx.Response(200, json={"documents": [{"document_id": "d1", "title": "Risotto", "chunk_count": 3}]})
        return httpx.Response(404)


@pytest.fixture
def home(client, monkeypatch):  # noqa: F811
    state = client.app.state
    monkeypatch.setattr(state.settings, "cosmos_endpoint", "https://acct.documents.azure.com:443/")
    monkeypatch.setattr(state.settings, "cosmos_key", COSMOS_KEY)
    backend, real, now = Backend(), state.http, [NOW]
    state.http = httpx.AsyncClient(transport=httpx.MockTransport(backend.handler))
    monkeypatch.setattr(state.devices, "clock", lambda: now[0])
    monkeypatch.setattr(state.alarm_lights, "clock", lambda: now[0])
    state.devices.latest.clear()
    state.devices._saved.clear()
    state.alarm_lights.strips.clear()
    yield client, backend, now
    state.http = real


def pi(name, ts):
    return {"id": f"{name}-status", "type": "pi_status", "deviceId": name, "ts": ts, "health": HEALTH,
            "agents": [{"agent": "air", "state": "running", "outbox": 3}], "alerts": {"pm25_alarm": 60}, "_rid": "x"}


def listing(c):
    r = c.get("/v1/admin/devices", headers=ADMIN)
    assert r.status_code == 200, r.text
    return r.json(), {d["name"]: d for d in r.json()["devices"]}


def test_every_pi_is_listed_even_under_another_name(home):
    c, backend, _ = home
    backend.docs["a"] = pi("hall_pi", NOW - 20)
    answer, found = listing(c)
    assert answer["air_device_id"] == "sentinel-pi" and answer["error"] is None
    assert found["sentinel-pi"]["ts"] is None and found["sentinel-pi"]["selected"], "the one it looks for: no report"
    other = found["hall_pi"]
    assert other["online"] and not other["selected"] and other["agents"][0]["outbox"] == 3 and "_rid" not in other

    backend.docs["b"] = pi("sentinel-pi", NOW - 4000)
    answer, found = listing(c)
    assert [d["name"] for d in answer["devices"]] == ["sentinel-pi", "hall_pi"]
    assert found["sentinel-pi"]["online"] is False and found["sentinel-pi"]["health"] == HEALTH


def test_the_assistant_reports_and_is_remembered(home):
    c, backend, now = home
    url, body = "/v1/devices/drago/status", {"health": {**HEALTH, "secret": 1},
                                             "agents": [{"agent": "ledstrip", "state": "error", "last_error": "away"}]}
    assert c.put(url, json=body).status_code == 401
    assert c.put("/v1/devices/a%20b/status", json=body, headers=ADMIN).status_code == 422
    for _ in range(4):  # a report a minute, stored every five
        assert c.put(url, json=body, headers=ADMIN).json() == {"ok": True}
        now[0] += 60
    assert len([r for r in backend.requests if r.headers.get("x-ms-documentdb-is-upsert")]) == 1
    _, found = listing(c)
    assert found["drago"]["online"] and found["drago"]["kind"] == "assistant"
    assert found["drago"]["agents"][0]["last_error"] == "away" and "secret" not in found["drago"]["health"]

    c.app.state.devices.latest.clear()  # the gateway restarted
    now[0] += 3600
    _, found = listing(c)
    assert found["drago"]["online"] is False and found["drago"]["health"]["temperature"] == 51.2
    c.app.state.alarm_lights.check_in("drago")
    assert listing(c)[1]["drago"]["online"], "its LED strip just checked in"


def test_each_device_says_which_sensors_it_has(home):
    c, backend, now = home
    sentinel = pi("hall_pi", NOW - 20)
    sentinel["agents"] = [{"agent": a, "state": "running"} for a in ("air", "camera", "net", "alerts")]
    backend.docs["a"], backend.docs["b"] = sentinel, pi("put_away", NOW - 8 * 86400)
    c.app.state.alarm_lights.check_in("drago")
    assert listing(c)[1]["drago"]["sensors"] == [], "so far known by its LED strip only"

    microphones = {"agent": "microphones", "state": "running", "detail": "4 microphones, beamforming on"}
    c.put("/v1/devices/drago_bot/status", headers=ADMIN, json={
        "health": HEALTH, "strip": "drago", "agents": [{"agent": "assistant", "state": "running"}, microphones]})
    _, found = listing(c)
    assert {name: d["sensors"] for name, d in found.items()} == {
        "sentinel-pi": [], "hall_pi": ["air", "camera", "network"], "put_away": ["air"],
        "drago_bot": ["microphones"]}
    assert found["drago_bot"]["strip"]["name"] == "drago", "its LED strip is not a device of its own"
    assert found["drago_bot"]["agents"][1]["detail"] == "4 microphones, beamforming on"
    assert [name for name, d in found.items() if d["retired"]] == ["put_away"]


def test_devices_when_cosmos_refuses_or_is_down(home):
    c, backend, _ = home
    backend.docs["sentinel-pi-status"] = pi("sentinel-pi", NOW)
    backend.cross_partition = False
    assert listing(c)[1]["sentinel-pi"]["online"], "falls back to the configured Pi"
    backend.up = False
    c.app.state.alarm_lights.check_in("drago")
    answer, found = listing(c)
    assert "Cosmos DB" in answer["error"] and list(found) == ["drago"]


def test_browsing_the_knowledge_base(home, monkeypatch):
    c, backend, _ = home
    base = "/v1/admin/knowledge"
    assert c.get(f"{base}/entries?collection=recipes").status_code == 401
    page = c.get(f"{base}/entries?collection=recipes&q=rice&document=d1&offset=xyz", headers=ADMIN).json()
    assert dict(backend.requests[-1].url.params) == {
        "collection": "recipes", "limit": "20", "q": "rice", "document_id": "d1", "offset": "xyz"}
    assert page["next"] == "abc" and page["entries"][0]["text"] == "Toast the rice."
    assert page["entries"][0]["score"] is None and page["entries"][0]["other"] == {"page": 4}

    found = c.get(f"{base}/entries?collection=recipes&q=how to start&by=meaning", headers=ADMIN).json()
    assert json.loads(backend.requests[-1].content)["query"] == "how to start"
    assert found["entries"][0]["score"] == 0.8 and found["next"] is None
    assert c.get(f"{base}/entries/7c9e?collection=recipes", headers=ADMIN).json()["vector"] == [0.25, -0.5]
    assert c.get(f"{base}/entries/..%2Fcollections?collection=recipes", headers=ADMIN).status_code in (404, 422)
    assert c.get(f"{base}/documents?collection=recipes", headers=ADMIN).json()["documents"] == [
        {"id": "d1", "title": "Risotto", "chunks": 3}]

    backend.key = "kb-key"
    refused = c.get(f"{base}/entries?collection=recipes", headers=ADMIN)
    assert refused.status_code == 502 and "QDRANT_MANAGER_API_KEY" in refused.json()["detail"]
    monkeypatch.setattr(c.app.state.settings, "qdrant_manager_api_key", "kb-key")
    assert c.get(f"{base}/entries?collection=recipes", headers=ADMIN).status_code == 200
