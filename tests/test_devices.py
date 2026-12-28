"""The Devices page: every device of the home, remembered and checked; and the entries of the knowledge base."""

import json

import httpx
import pytest

from app.tools import devices
from app.tools.registry import FEATURES
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, COSMOS_KEY

NOW = 1_766_000_000
HEALTH = {"boot": NOW - 5000, "temperature": 51.2, "disk_free_percent": 63}
WORKING = [{"agent": a, "state": "running"} for a in ("assistant", "microphones", "ledstrip")]


class Backend:
    """Cosmos DB with several Pis, and qdrant-manager."""

    def __init__(self):
        self.docs, self.requests, self.key = {}, [], ""
        self.cross_partition = self.up = self.writable = True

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
            if not self.writable:
                return httpx.Response(403)
            assert request.headers["x-ms-documentdb-partitionkey"] == json.dumps([body["deviceId"]])
            self.docs[body["id"]] = body
            return httpx.Response(201, json=body)
        assert request.headers["x-ms-documentdb-query-enablecrosspartition"] == "True"
        assert "x-ms-documentdb-partitionkey" not in request.headers
        if not self.cross_partition:
            return httpx.Response(400)
        return httpx.Response(200, json={"Documents": list(self.docs.values())})

    def written(self, prefix):
        return [json.loads(r.content) for r in self.requests
                if r.headers.get("x-ms-documentdb-is-upsert") and json.loads(r.content)["id"].startswith(prefix)]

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
    monkeypatch.setattr(state.alarm_lights, "clock", lambda: now[0])
    restart(client, now)
    yield client, backend, now
    state.http = real


def restart(c, now):
    """The gateway starts again: its memory is empty."""
    lights = c.app.state.alarm_lights
    lights.strips.clear()
    c.app.state.devices = devices.Devices(lambda: lights.strips, clock=lambda: now[0])


def pi(name, ts, *agents, **more):
    agents = agents or ({"agent": "air", "state": "running", "outbox": 3},)
    return {"id": f"{name}-status", "type": "pi_status", "deviceId": name, "ts": ts, "health": HEALTH,
            "agents": list(agents), "alerts": {"pm25_alarm": 60}, "_rid": "x", **more}


def listing(c):
    r = c.get("/v1/admin/devices", headers=ADMIN)
    assert r.status_code == 200, r.text
    return r.json(), {d["name"]: d for d in r.json()["devices"]}


def report(c, name="drago", agents=WORKING, strip=None):
    r = c.put(f"/v1/devices/{name}/status", json={"health": HEALTH, "agents": agents, "strip": strip}, headers=ADMIN)
    assert r.json() == {"ok": True}


def add(c, name, *features, status=200, **more):
    r = c.post("/v1/admin/devices", json={"name": name, "features": list(features), **more}, headers=ADMIN)
    assert r.status_code == status, r.text
    return {d["name"]: d for d in r.json()["devices"]} if status == 200 else r.json()["detail"]


def test_every_pi_is_listed_even_under_another_name(home):
    c, backend, _ = home
    backend.docs["a"] = pi("hall_pi", NOW - 20)
    answer, found = listing(c)
    assert answer["air_device_id"] == "sentinel-pi" and answer["error"] is None and list(found) == ["hall_pi"]
    other = found["hall_pi"]
    assert other["online"] and not other["selected"] and other["agents"][0]["outbox"] == 3 and "_rid" not in other

    backend.docs["b"] = pi("sentinel-pi", NOW - 4000)
    answer, found = listing(c)
    assert [d["name"] for d in answer["devices"]] == ["sentinel-pi", "hall_pi"]
    assert found["sentinel-pi"]["online"] is False and found["sentinel-pi"]["health"] == HEALTH


def test_which_version_of_its_scripts_a_device_has(home):
    c, backend, _ = home
    new, old = {"commit": "8322da6", "at": NOW - 100}, {"commit": "2b8c53d", "at": NOW - 9000}
    backend.docs["a"] = pi("attic", NOW - 20, {"agent": "air", "state": "running", "version": old}, version=new)
    url, agents = "/v1/devices/drago/status", [{"agent": "assistant", "state": "running", "version": old}, {"agent": "updates", "state": "running"}]
    assert c.put(url, json={"health": HEALTH, "agents": agents, "version": new}, headers=ADMIN).status_code == 200
    _, found = listing(c)
    assert found["attic"]["versions"] == {"sentinel": new} and found["attic"]["agents"][0]["version"] == old
    assert found["drago"]["versions"] == {"assistant": new}
    assert [a["version"] for a in found["drago"]["agents"]] == [old, None]
    report(c, "drago")
    assert listing(c)[1]["drago"]["versions"] == {}, "an older one does not say"
    assert c.put(url, json={"health": HEALTH, "version": {"commit": "main; rm", "at": 1}}, headers=ADMIN).status_code == 422


def test_the_assistant_reports_and_is_remembered(home):
    c, backend, now = home
    url, body = "/v1/devices/drago/status", {"health": {**HEALTH, "secret": 1},
                                             "agents": [{"agent": "ledstrip", "state": "error", "last_error": "away"}]}
    assert c.put(url, json=body).status_code == 401
    assert c.put("/v1/devices/a%20b/status", json=body, headers=ADMIN).status_code == 422
    for _ in range(4):  # a report a minute, stored every five
        assert c.put(url, json=body, headers=ADMIN).json() == {"ok": True}
        now[0] += 60
    assert len(backend.written("device-drago")) == 1
    _, found = listing(c)
    assert found["drago"]["online"] and found["drago"]["kind"] == "assistant"
    assert found["drago"]["agents"][0]["last_error"] == "away" and "secret" not in found["drago"]["health"]

    restart(c, now)
    now[0] += 3600
    _, found = listing(c)
    assert found["drago"]["online"] is False and found["drago"]["health"]["temperature"] == 51.2
    c.app.state.alarm_lights.check_in("drago")
    found = listing(c)[1]["drago"]
    assert found["online"], "its LED strip just checked in"
    assert found["health"]["temperature"] == 51.2 and backend.docs["device-drago"]["health"], "which hides nothing"


def test_each_device_says_which_sensors_it_has(home):
    c, backend, now = home
    backend.docs["a"] = pi("hall_pi", NOW - 20, *({"agent": a, "state": "running"} for a in ("air", "camera", "net", "alerts")))
    backend.docs["b"] = pi("put_away", NOW - 8 * 86400)
    c.app.state.alarm_lights.check_in("drago")
    assert listing(c)[1]["drago"]["sensors"] == [], "so far known by its LED strip only"

    microphones = {"agent": "microphones", "state": "running", "detail": "4 microphones, beamforming on"}
    report(c, "drago_bot", [{"agent": "assistant", "state": "running"}, microphones], strip="drago")
    _, found = listing(c)
    assert {name: d["sensors"] for name, d in found.items()} == {
        "hall_pi": ["camera", "air", "network"], "put_away": ["air"], "drago_bot": ["microphones"]}
    assert found["drago_bot"]["strip"]["name"] == "drago", "its LED strip is not a device of its own"
    assert found["drago_bot"]["agents"][1]["detail"] == "4 microphones, beamforming on"
    assert [name for name, d in found.items() if d["retired"]] == ["put_away"]
    assert not found["put_away"]["watch"], "an old name from before the list existed raises no alarm"


def test_a_silent_device_is_not_forgotten(home):
    """What happened on 26 December: the assistant crashed before its first report, so only its LED strip
    was known, and restarting the gateway made the device disappear."""
    c, backend, now = home
    c.app.state.alarm_lights.check_in("drago")
    assert listing(c)[1]["drago"]["online"]
    now[0] += 7200
    restart(c, now)
    drago = listing(c)[1]["drago"]
    assert not drago["online"] and drago["ts"] == NOW and drago["watch"] and not drago["retired"]
    now[0] += 30 * 86400
    assert not listing(c)[1]["drago"]["retired"], "missing until the user removes it"

    report(c, "drago_bot", strip="drago")  # an update makes it report, under its own name
    c.app.state.alarm_lights.check_in("drago")
    for _ in range(2):
        found = listing(c)[1]
        assert list(found) == ["drago_bot"] and found["drago_bot"]["online"]
        restart(c, now)
    assert list(backend.docs["device-registry"]["devices"]) == ["drago_bot"]


def test_an_online_device_says_what_does_not_work(home):
    c, backend, now = home
    broken = [{"agent": "assistant", "state": "error", "last_error": "AttributeError in assistant.py, line 142"},
              {"agent": "microphones", "state": "stopped"}, {"agent": "update", "state": "running"}]
    report(c)
    report(c, agents=broken)
    drago = listing(c)[1]["drago"]
    assert drago["online"] and drago["sensors"] == ["microphones"], "it stays on the page of its microphones"
    assert drago["problems"] == [
        {"part": "assistant", "text": "AttributeError in assistant.py, line 142", "kind": "fault"}], "the cause, once"
    assert len(backend.written("device-drago")) == 2, "a failure is stored at once"
    for state, why, text in (("starting", None, "still starting"), ("stopped", None, "its program is stopped"),
                             ("stopped", "not set up", "its program is stopped: not set up")):
        report(c, agents=[{"agent": "assistant", "state": state, "last_error": why}])
        assert listing(c)[1]["drago"]["problems"] == [
            {"part": "assistant", "text": text, "kind": "starting" if state == "starting" else "fault"}]

    iso = "2025-12-17T19:33:00Z"  # 20 seconds before NOW
    camera, net = {"agent": "camera", "state": "running", "updated": iso}, {"agent": "net", "state": "running", "updated": iso}
    backend.docs["a"] = pi("hall_pi", NOW, camera, net)
    assert listing(c)[1]["hall_pi"]["problems"] == []
    now[0] = NOW + 1000
    backend.docs["a"] = pi("hall_pi", NOW + 1000, camera, net)
    assert [(p["part"], "hangs" in p["text"]) for p in listing(c)[1]["hall_pi"]["problems"]] == [("camera", True)]
    backend.docs["a"] = pi("hall_pi", NOW + 1000, {"agent": "camera", "state": "error", "last_error": "no camera"})
    assert {p["part"]: p["text"] for p in listing(c)[1]["hall_pi"]["problems"]} == {
        "camera": "no camera", "network": "the device does not report it"}
    now[0] += 3600
    assert listing(c)[1]["hall_pi"]["problems"] == [], "its last words are old news once it is offline"


def test_a_sentinel_whose_pictures_arrive_is_not_offline(home, monkeypatch):
    """27 December 2026: its alert agent crashed after each status and picture, and waited 5 minutes to start again."""
    c, backend, now = home
    monkeypatch.setattr(c.app.state.settings, "sentinel_device_key", "device-key")
    backend.docs["a"] = pi("attic", NOW, {"agent": "camera", "state": "running"})
    listing(c)

    def frame(key="device-key", name="attic"):
        return c.put(f"/v1/sentinel/live?device={name}", content=b"\xff\xd8\xff\xe0 jpeg", headers={"X-Device-Key": key}).status_code
    now[0] += 240
    assert not listing(c)[1]["attic"]["online"]
    assert frame("wrong") == 401 and not listing(c)[1]["attic"]["online"]
    assert frame() == 200 and frame(name="stranger") == 200
    devices_now = listing(c)[1]
    assert set(devices_now) == {"attic"}, "a picture alone adds no device"
    d = devices_now["attic"]
    assert d["online"] and d["ts"] == now[0] and d["reported"] == NOW
    [problem] = d["problems"]
    assert problem["part"] == "sentinel" and problem["kind"] == "fault" and "pictures arrive" in problem["text"]
    now[0] += 200
    assert not listing(c)[1]["attic"]["online"]


def test_asking_a_device_to_report_now(home):
    c, backend, now = home
    add(c, "attic", "camera")
    report(c, "drago")
    listing(c)
    ask = lambda name: c.post(f"/v1/admin/devices/{name}/check", headers=ADMIN)  # noqa: E731
    assert ask("attic").json() == {"asked": True} and ask("drago").json() == {"asked": False}
    assert [d["asked"] for d in backend.written("attic-cmd-check")] == [NOW] and not backend.written("drago-cmd")
    assert ask("nobody").status_code == 404 and c.post("/v1/admin/devices/attic/check").status_code == 401
    backend.writable = False
    assert ask("attic").status_code == 502


def test_adding_a_device(home):
    c, backend, now = home
    assert c.post("/v1/admin/devices", json={"name": "attic", "features": ["camera"]}).status_code == 401
    for name in ("a b", ".gateway", "a/b", "", "x" * 65):
        add(c, name, "camera", status=422)
    add(c, "attic", status=422)
    add(c, "attic", "toaster", status=422)

    attic = add(c, "attic", "temperature", "camera")["attic"]
    assert attic["features"] == attic["sensors"] == ["camera", "temperature"] and attic["added_by"] == "user"
    assert attic["ts"] is None and not attic["online"] and not attic["retired"] and attic["problems"] == []
    assert backend.docs["attic-cmd-settings"]["values"] == {"features": ["camera", "temperature"], "features_at": NOW}
    assert backend.docs["attic-cmd-settings"]["deviceId"] == "attic"
    assert backend.docs["device-registry"]["deviceId"] == ".gateway" and backend.docs["device-registry"]["ttl"] == -1
    assert "already" in add(c, "attic", "air", status=409)

    kitchen = add(c, "kitchen", "microphones", watch=False)["kitchen"]
    assert kitchen["kind"] == "assistant" and kitchen["software"] == ["assistant"] and not kitchen["watch"]
    assert "kitchen-cmd-settings" not in backend.docs, "the voice assistant's options are set on the device"

    restart(c, now)
    assert set(listing(c)[1]) == {"attic", "kitchen"}
    backend.docs["a"] = pi("attic", NOW, {"agent": "camera", "state": "running"},
                           {"agent": "air", "state": "off"}, features=["camera", "temperature"])
    attic = listing(c)[1]["attic"]
    assert attic["online"] and attic["applied"] == ["camera", "temperature"] and attic["sensors"] == ["camera", "temperature"]
    assert attic["problems"] == [{"part": "temperature", "text": "the device does not report it", "kind": "fault"}]


def test_changing_and_removing_a_device(home):
    c, backend, now = home

    def change(name, status=200, **body):
        r = c.put(f"/v1/admin/devices/{name}", json=body, headers=ADMIN)
        assert r.status_code == status, r.text
        return {d["name"]: d for d in r.json()["devices"]}[name] if status == 200 else r.json()["detail"]

    camera, net = {"agent": "camera", "state": "running"}, {"agent": "net", "state": "running"}
    backend.docs["a"] = pi("hall_pi", NOW, camera, net)
    assert listing(c)[1]["hall_pi"]["features"] == ["camera", "network"]
    assert "hall_pi-cmd-settings" not in backend.docs, "nothing changes on a Pi until the user asks"
    change("nobody", 404, watch=False)
    change("hall_pi", 422, features=[])

    assert change("hall_pi", watch=False)["watch"] is False and "hall_pi-cmd-settings" not in backend.docs
    changed = change("hall_pi", features=["camera", "microphones"])
    assert changed["features"] == ["camera", "microphones"] and changed["chosen"] and not changed["watch"]
    assert backend.docs["hall_pi-cmd-settings"]["values"]["features"] == ["camera"]
    assert changed["sensors"] == ["camera", "network", "microphones"], "the network until the Pi has stopped it"
    assert changed["problems"] == [{"part": "assistant", "text": "it has not reported yet", "kind": "setup"}]

    gone = c.delete("/v1/admin/devices/hall_pi", headers=ADMIN)
    assert gone.status_code == 409 and "still reporting" in gone.json()["detail"]
    now[0] += 3600
    assert c.delete("/v1/admin/devices/hall_pi", headers=ADMIN).json()["devices"] == []
    assert c.delete("/v1/admin/devices/hall_pi", headers=ADMIN).status_code == 404
    restart(c, now)
    assert listing(c)[1] == {}, "its last report is still stored, but it is no longer expected"
    now[0] += 60
    backend.docs["a"] = pi("hall_pi", now[0], camera, net)
    assert listing(c)[1]["hall_pi"]["watch"], "switched on again: it is back"


def test_the_user_says_which_sensor_it_is(home):
    c, backend, now = home

    def identify(name, option, status=200, **body):
        r = c.put(f"/v1/admin/devices/{name}/sensors/{option}", json=body, headers=ADMIN)
        assert r.status_code == status, r.text
        return {d["name"]: d["identities"] for d in r.json()["devices"]}[name] if status == 200 else r.json()["detail"]

    add(c, "attic", "camera", "air")
    add(c, "cellar", "camera")
    backend.docs["a"] = pi("hall_pi", NOW, {"agent": "air", "state": "running", "sensor_id": "A1B2"})
    assert listing(c)[1]["hall_pi"]["identities"] == {}
    sent = {name for name in backend.docs if name.endswith("-cmd-settings")}
    assert identify("attic", "camera", id=" CAM-01 ", brand="OmniVision") == {"camera": {"id": "CAM-01", "brand": "OmniVision"}}
    assert identify("hall_pi", "air", id="kitchen dust") == {"air": {"id": "kitchen dust"}}
    assert {name for name in backend.docs if name.endswith("-cmd-settings")} == sent, "the Pi keeps the ID that it trusts"
    assert "the camera of attic" in identify("cellar", "camera", 409, id="cam-01")
    assert identify("cellar", "camera", brand="OmniVision") == {"camera": {"brand": "OmniVision"}}, "only the ID is one of a kind"
    assert identify("attic", "camera", id="CAM-01", model="OV5647") == {"camera": {"id": "CAM-01", "model": "OV5647"}}, "saved again"
    identify("attic", "microphones", 409, id="x")
    identify("nobody", "camera", 404, id="x")
    identify("attic", "toaster", 422, id="x")
    identify("attic", "camera", 422, id="x" * 65)
    identify("attic", "camera", 422, id="a\nb")
    assert c.put("/v1/admin/devices/attic/sensors/camera", json={"id": "x"}).status_code == 401

    restart(c, now)
    assert listing(c)[1]["attic"]["identities"] == {"camera": {"id": "CAM-01", "model": "OV5647"}}
    backend.writable = False
    identify("attic", "camera", 502, id="other")
    backend.writable = True
    assert listing(c)[1]["attic"]["identities"]["camera"]["id"] == "CAM-01"
    assert identify("attic", "camera") == {}, "empty: what the sensor reports itself"


def test_an_option_that_there_is_no_longer(home):
    """The Pioreactor had one. A device that was added with it is still there, and can get others."""
    c, backend, now = home
    add(c, "lab", "camera")
    add(c, "tank", "air")
    stored = backend.docs["device-registry"]["devices"]
    stored["lab"]["features"], stored["tank"]["features"] = ["camera", "bioreactor"], ["bioreactor"]
    restart(c, now)
    backend.docs["a"] = pi("lab", NOW, {"agent": "camera", "state": "running"}, {"agent": "bioreactor", "state": "running"})
    found = listing(c)[1]
    assert found["lab"]["features"] == found["lab"]["sensors"] == ["camera"] and found["lab"]["problems"] == []
    assert found["tank"]["features"] == found["tank"]["software"] == []
    r = c.put("/v1/admin/devices/tank", json={"features": ["temperature"]}, headers=ADMIN)
    assert {d["name"]: d["features"] for d in r.json()["devices"]}["tank"] == ["temperature"]


def test_a_removed_led_strip_is_gone_although_the_device_goes_on_about_it(home):
    c, backend, now = home
    away = [*WORKING[:2], {"agent": "ledstrip", "state": "error", "last_error": "not found"},
            {"agent": "alarm_lights", "state": "error", "last_error": "no answer"}, {"agent": "music", "state": "running"}]

    def strips():
        shown = [c.get("/v1/lights", headers=ADMIN), c.post("/v1/admin/lights", json={"alarm": False}, headers=ADMIN)]
        assert shown[0].json()["strips"] == shown[1].json()["strips"]
        return [s["name"] for s in shown[0].json()["strips"]]

    def drago(**change):
        assert c.get("/v1/lights?strip=drago", headers=ADMIN).status_code == 200  # it asks, connected or not
        report(c, "hall", away, strip="drago")
        if change:
            assert c.put("/v1/admin/devices/hall", json=change, headers=ADMIN).status_code == 200
        return listing(c)[1]["hall"]

    before = drago()
    assert before["features"] == ["microphones", "ledstrip"] and before["strip"]["name"] == "drago" and strips() == ["drago"]
    assert [p["part"] for p in before["problems"]] == ["ledstrip", "alarm_lights"]

    drago(features=["microphones"])
    restart(c, now)
    after = drago()
    assert after["features"] == after["sensors"] == ["microphones"] and after["problems"] == [] and "strip" not in after
    assert [a["agent"] for a in after["agents"]] == ["assistant", "microphones", "music"] and strips() == []

    again = drago(features=["ledstrip"])
    assert again["sensors"] == [] and [a["agent"] for a in again["agents"]] == ["assistant", "ledstrip", "alarm_lights", "music"]
    assert [p["part"] for p in again["problems"]] == ["ledstrip", "alarm_lights"] and strips() == ["drago"]


def test_an_updated_sentinel_gets_the_options_it_could_not_switch(home):
    c, backend, now = home

    async def look():
        return await c.app.state.devices.look(c.app.state.http, c.app.state.settings)

    def options_sent():
        c.portal.call(look)
        return [d["values"]["features"] for d in backend.written("attic-cmd-settings")]

    add(c, "attic", "camera")
    backend.docs["a"] = pi("attic", NOW, {"agent": "camera", "state": "running"})
    now[0] += 60
    assert options_sent() == [["camera"]], "its software is too old: once is enough"
    now[0] += 7200
    backend.docs["a"] = pi("attic", now[0], {"agent": "camera", "state": "running"}, features=["camera", "air"])
    assert options_sent() == options_sent() == [["camera"], ["camera"]], "and not every minute"
    now[0] += 900
    backend.docs["a"] = pi("attic", now[0], {"agent": "camera", "state": "running"}, features=["camera"])
    assert len(options_sent()) == 2, "it has them"


def test_the_last_choice_of_options_counts_wherever_it_was_made(home):
    """They can be changed here and on the Pi's own page (sentinel/features.py in sentinel_sensor_gear)."""
    c, backend, now = home

    def seen(options, at, *working):
        """The Pi reports, and the watch looks at the list."""
        backend.docs["a"] = pi("attic", now[0], *({"agent": a, "state": "running"} for a in working or options),
                               features=options, features_at=at)
        found = {d["name"]: d for d in c.portal.call(c.app.state.devices.look, c.app.state.http, c.app.state.settings)["devices"]}
        return found["attic"]["features"]

    def sent():
        return [(d["values"]["features"], d["values"]["features_at"]) for d in backend.written("attic-cmd-settings")]

    def choose(*options):
        assert c.put("/v1/admin/devices/attic", json={"features": options}, headers=ADMIN).status_code == 200

    add(c, "attic", "camera", "microphones")
    now[0] += 7200
    assert seen(["camera", "temperature"], NOW + 7100) == ["camera", "temperature", "microphones"], "added on the Pi"
    assert len(sent()) == 1, "nothing that would undo it"
    now[0] += 60
    assert seen(["temperature"], now[0] - 1, "camera", "temperature") == ["temperature", "microphones"], "the camera is just stopping"
    restart(c, now)
    assert listing(c)[1]["attic"]["features"] == ["temperature", "microphones"], "it is stored"

    now[0] += 60
    choose("air", "microphones")
    assert sent()[-1] == (["air"], now[0])
    assert seen(["temperature"], now[0] - 61) == ["air", "microphones"], "the Pi does not have it yet"
    now[0] += 900
    assert seen(["temperature"], now[0] - 961) == ["air", "microphones"] and sent()[1:] == [(["air"], now[0] - 900)] * 2, \
        "the same choice again, not a newer one"
    assert seen([], now[0] - 1) == ["microphones"], "all of them removed on the Pi"

    added = now[0] = now[0] + 60
    choose("microphones", "ledstrip")
    now[0] += 60
    assert seen(["air"], added - 1) == ["air", "microphones", "ledstrip"], "the LED strip is no choice about the sentinel"
    choose("air", "microphones")

    assert seen(["camera"], now[0] + 5000) == ["camera", "microphones"], "the clock of that Pi is ahead"
    choose("air")
    assert sent()[-1] == (["air"], now[0] + 5000.001), "still the newer choice"


def test_a_device_that_was_never_changed_here_follows_its_own_page(home):
    c, backend, now = home
    working = [{"agent": a, "state": "running"} for a in ("camera", "air", "net")]
    backend.docs["a"] = pi("hall_pi", NOW, *working, features=["camera", "air", "network"], features_at=None)
    assert listing(c)[1]["hall_pi"]["features"] == ["camera", "air", "network"]
    backend.docs["a"] = pi("hall_pi", NOW, *working, features=["camera", "network"], features_at=NOW - 2)
    hall = listing(c)[1]["hall_pi"]
    assert hall["features"] == ["camera", "network"] and hall["problems"] == []
    backend.docs["a"] = pi("hall_pi", NOW, *working[:1], features=["camera", "temperature"], features_at=NOW - 1)
    assert listing(c)[1]["hall_pi"]["features"] == ["camera", "temperature"]


def test_one_pi_can_be_a_sentinel_and_a_voice_assistant(home):
    c, backend, now = home
    backend.docs["a"] = pi("study", NOW, {"agent": "camera", "state": "running"})
    report(c, "study")
    study = listing(c)[1]["study"]
    assert study["software"] == ["sentinel", "assistant"] and study["sensors"] == ["camera", "microphones"]
    assert [a["agent"] for a in study["agents"]] == ["camera", "assistant", "microphones", "ledstrip"]
    now[0] += 600
    report(c, "study")
    study = listing(c)[1]["study"]
    assert study["online"] and study["problems"] == [
        {"part": "sentinel", "text": "nothing from it for 10 minutes", "kind": "fault"}]


def test_a_refused_key_is_shown_for_a_device_on_the_list(home):
    c, backend, now = home
    add(c, "attic", "camera", "microphones")
    for name in ("attic", "stranger"):
        assert c.put(f"/v1/devices/{name}/status", json={}, headers={"X-API-Key": "wrong"}).status_code == 401
    assert listing(c)[1]["attic"]["refused"] == NOW and "stranger" not in listing(c)[1]
    report(c, "attic")
    assert listing(c)[1]["attic"]["refused"] is None
    c.app.state.settings.sentinel_device_key = "pi-key"
    c.put("/v1/sentinel/live?device=attic", content=b"x", headers={"X-Device-Key": "wrong"})
    assert listing(c)[1]["attic"]["refused"] == NOW
    now[0] += 1000
    assert listing(c)[1]["attic"]["refused"] is None


def test_the_list_is_never_lost_to_trouble_with_cosmos_db(home):
    c, backend, now = home
    add(c, "attic", "camera")
    restart(c, now)
    backend.up = False
    report(c)
    answer, found = listing(c)
    assert "Cosmos DB" in answer["error"] and list(found) == ["drago"]
    r = c.post("/v1/admin/devices", json={"name": "cellar", "features": ["air"]}, headers=ADMIN)
    assert r.status_code == 502, "nothing is added to a list that could not be read"
    backend.up = True
    assert set(listing(c)[1]) == set(backend.docs["device-registry"]["devices"]) == {"attic", "drago"}

    backend.writable = False
    assert "read-write key" in add(c, "cellar", "air", status=502)
    c.app.state.alarm_lights.check_in("lamp")
    answer, found = listing(c)
    assert set(found) == {"attic", "drago", "lamp"} and "could not be stored" in answer["list_error"]
    assert set(backend.docs["device-registry"]["devices"]) == {"attic", "drago"}
    backend.writable = True
    assert listing(c)[0]["list_error"] is None and "lamp" in backend.docs["device-registry"]["devices"]


def test_without_cosmos_db_the_list_is_kept_in_memory(home, monkeypatch):
    c, backend, now = home
    monkeypatch.setattr(c.app.state.settings, "cosmos_key", "")
    report(c)
    assert set(add(c, "attic", "camera")) == {"attic", "drago"} and not backend.requests
    assert "lost when the gateway restarts" in listing(c)[0]["list_error"]


def test_devices_when_cosmos_refuses_or_is_down(home):
    c, backend, _ = home
    backend.docs["sentinel-pi-status"] = pi("sentinel-pi", NOW)
    backend.cross_partition = False
    assert listing(c)[1]["sentinel-pi"]["online"], "falls back to the configured Pi"
    add(c, "attic", "camera")
    backend.docs["attic-status"] = pi("attic", NOW, {"agent": "camera", "state": "running"})
    assert listing(c)[1]["attic"]["online"], "and to those on the list"
    backend.up = False
    c.app.state.alarm_lights.check_in("drago")
    answer, found = listing(c)
    assert "Cosmos DB" in answer["error"] and set(found) == {"drago", "attic", "sentinel-pi"}


def test_the_list_does_not_grow_without_end(home):
    c, backend, _ = home
    for i in range(25):
        report(c, f"pi{i}")
    listing(c)
    assert len(backend.docs["device-registry"]["devices"]) == 20
    assert "at most" in add(c, "attic", "camera", status=409)


def test_the_options_are_those_of_the_dashboard():
    text = open("web/src/sensors.ts", encoding="utf-8").read()
    assert all(f"  {name}: {{" in text for name in FEATURES)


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
