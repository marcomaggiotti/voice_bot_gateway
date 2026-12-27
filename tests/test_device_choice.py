"""Several Pis with the same sensors: each request is about the one named by ?device=."""

import json
import re
import time

import httpx
import pytest

from app.tools import air
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, COSMOS_KEY, DEVICE, JPEG, FakeCosmos

HOME, ATTIC = "sentinel-pi", "hall_pi"
MOVEMENT = "motion-20261225-213000"
PHOTO = f"/v1/sentinel/alerts/{MOVEMENT}/image"


class Partitions:
    """Cosmos DB with a partition for each device, and the gateway's own."""

    def __init__(self, *names):
        self.pis = {name: FakeCosmos(name) for name in names}
        self.whole_home = True  # False: it refuses a query over all partitions

    def __getitem__(self, name):
        return self.partition(name).docs

    def partition(self, name):
        return self.pis.setdefault(name, FakeCosmos(name))

    def handler(self, request):
        partition = request.headers.get("x-ms-documentdb-partitionkey")
        if partition:
            return self.partition(json.loads(partition)[0]).handler(request)
        assert request.headers["x-ms-documentdb-query-enablecrosspartition"] == "True"
        if not self.whole_home:
            return httpx.Response(400)
        body = json.loads(request.content)
        types = re.findall(r"'(\w+)'", body["query"])
        since = next((p["value"] for p in body["parameters"] if p["name"] == "@since"), 0)
        return httpx.Response(200, json={"Documents": [
            {**d, "deviceId": name} for name, pi in self.pis.items() for d in pi.docs.values()
            if d["type"] in types and (d["ts"] >= since or d.get("active") is True)]})


@pytest.fixture
def two_pis(client, monkeypatch, tmp_path):  # noqa: F811
    state = client.app.state
    for name, value in (("cosmos_endpoint", "https://acct.documents.azure.com:443/"), ("cosmos_key", COSMOS_KEY),
                        ("sentinel_device_key", "pi-key"), ("media_storage", "local"),
                        ("media_local_dir", str(tmp_path))):
        monkeypatch.setattr(state.settings, name, value)
    cosmos, real = Partitions(HOME, ATTIC), state.http
    state.http, state.media = httpx.AsyncClient(transport=httpx.MockTransport(cosmos.handler)), None
    yield client, cosmos, tmp_path
    state.http = real


def get(c, path, device=None, **params):
    r = c.get(path, params={**params, **({"device": device} if device else {})}, headers=ADMIN)
    assert r.status_code == 200, r.text
    return r.json()


def test_every_sensor_page_shows_the_chosen_pi(two_pis):
    c, cosmos, _ = two_pis
    now = int(time.time())
    for name, n in ((HOME, 1), (ATTIC, 2)):
        cosmos[name].update({f"{kind}{i}": {"id": f"{kind}{i}", "type": kind, "ts": now - i, "alert_id": f"{kind}-{i}"}
                             for kind in ("motion_alert", "pm_alarm", "sensor_alert", "net_summary")
                             for i in range(n)})
        cosmos[name][f"{name}-status"] = {"type": "pi_status", "ts": now, "alerts": {"pm25_alarm": 60 * n}}
    for path, field in (("alerts", "alerts"), ("alarms", "alarms"), ("sensor-alerts", "alerts"), ("", "networks")):
        path = f"/v1/admin/sentinel/{path}".rstrip("/")
        for device, name, n in ((None, HOME, 1), (HOME, HOME, 1), (ATTIC, ATTIC, 2)) * 2:  # twice: from the cache too
            answer = get(c, path, device)
            assert answer["device_id"] == name and len(answer[field]) == n, (path, device)

    settings = "/v1/admin/sentinel/settings"
    assert get(c, settings, ATTIC)["settings"]["pm25_alarm"] == 120 and get(c, settings)["settings"]["pm25_alarm"] == 60
    c.put(settings, params={"device": ATTIC}, json={"pm25_alarm": 80}, headers=ADMIN)
    assert cosmos[ATTIC][f"{ATTIC}-cmd-settings"]["values"] == {"pm25_alarm": 80}
    assert f"{HOME}-cmd-settings" not in cosmos[HOME]


def test_the_lights_belong_to_the_home_not_to_a_pi(two_pis):
    c, cosmos, _ = two_pis
    settings = "/v1/admin/sentinel/settings"
    c.put(settings, params={"device": ATTIC}, json={"lights_seconds": 30}, headers=ADMIN)
    assert cosmos[HOME][f"{HOME}-lights"]["lights_seconds"] == 30 and not cosmos[ATTIC]
    assert get(c, settings)["settings"]["lights_seconds"] == get(c, settings, ATTIC)["settings"]["lights_seconds"] == 30


def test_readings_are_cached_for_each_pi(two_pis, monkeypatch):
    c, _, _ = two_pis
    asked = []

    async def between(http, settings, since, until=None):
        asked.append(settings.air_device_id)
        return [{"ts": since + 60, "pm25": float(len(asked)), "pm10": 1.0}]

    monkeypatch.setattr(air, "air_between", between)
    latest = [get(c, "/v1/air", device, hours=6)["latest"]["pm25"] for device in (None, ATTIC, None, ATTIC)]
    assert asked == [HOME, ATTIC] and latest == [1, 2, 1, 2]


def test_public_readings_are_only_those_of_the_configured_pi(two_pis, monkeypatch):
    c, _, _ = two_pis
    monkeypatch.setattr(c.app.state.settings, "air_public", True)
    assert c.get("/v1/air").status_code == 200 and c.get(f"/v1/air?device={HOME}").status_code == 200
    assert c.get(f"/v1/air?device={ATTIC}").status_code == 401
    assert c.get(f"/v1/air?device={ATTIC}", headers=ADMIN).status_code == 200


def test_photos_of_two_cameras_never_mix(two_pis):
    c, cosmos, folder = two_pis
    photos = {HOME: JPEG + b"home", ATTIC: JPEG + b"attic"}
    links = {}
    for name, photo in photos.items():
        cosmos[name]["m"] = {"type": "motion_alert", "alert_id": MOVEMENT, "ts": int(time.time())}
        stored = c.put(PHOTO, params={"device": name}, content=photo, headers=DEVICE).json()["stored"]
        assert stored == f"{name}/alerts/{MOVEMENT}.jpg" and (folder / stored).read_bytes() == photo
        links[name] = get(c, "/v1/admin/sentinel/alerts", name)["alerts"][0]["image_url"]
        assert c.get(links[name]).content == photo
    assert c.get(links[ATTIC].replace(ATTIC, HOME)).status_code == 401, "the signature is for one camera"


def test_photos_of_a_pi_that_does_not_say_its_name(two_pis, monkeypatch):
    c, _, _ = two_pis
    assert c.put(PHOTO, content=JPEG, headers=DEVICE).json()["stored"].startswith(HOME), "AIR_DEVICE_ID was wrong"
    image = f"/v1/admin/sentinel/alerts/{MOVEMENT}/image"
    assert c.get(image, params={"device": ATTIC}, headers=ADMIN).content == JPEG
    monkeypatch.setattr(c.app.state.settings, "air_device_id", ATTIC)  # corrected in Render
    assert c.get(image, headers=ADMIN).content == JPEG
    assert c.get(image.replace("2130", "2131"), headers=ADMIN).status_code == 404


def test_a_photo_of_the_same_second_from_the_other_camera_is_not_shown(two_pis):
    c, cosmos, _ = two_pis
    for name in (HOME, ATTIC):  # a light was switched on: both cameras saw it
        cosmos[name][f"{name}-{MOVEMENT}"] = {"type": "motion_alert", "alert_id": MOVEMENT, "ts": int(time.time())}
    c.put(PHOTO, params={"device": HOME}, content=JPEG + b"home", headers=DEVICE)
    image = f"/v1/admin/sentinel/alerts/{MOVEMENT}/image"
    assert c.get(image, params={"device": HOME}, headers=ADMIN).content == JPEG + b"home"
    assert c.get(image, params={"device": ATTIC}, headers=ADMIN).status_code == 404, "its own is still on its way"
    c.put(PHOTO, params={"device": ATTIC}, content=JPEG + b"attic", headers=DEVICE)
    assert c.get(image, params={"device": ATTIC}, headers=ADMIN).content == JPEG + b"attic"


def test_each_camera_has_its_own_live_view(two_pis):
    c, cosmos, _ = two_pis
    live, frame = "/v1/admin/sentinel/live", "/v1/admin/sentinel/live/frame"

    def shown(device):
        return c.get(frame, params={"device": device}, headers=ADMIN).content

    c.put("/v1/sentinel/live", params={"device": HOME}, content=JPEG + b"home", headers=DEVICE)
    assert shown(HOME) == JPEG + b"home" and shown(ATTIC) == b""
    c.post(live, params={"device": ATTIC}, json={"seconds": 90}, headers=ADMIN)
    assert f"{ATTIC}-cmd-live" in cosmos[ATTIC] and not cosmos[HOME]
    c.put("/v1/sentinel/live", content=JPEG + b"attic", headers=DEVICE)  # an older Pi: the one that was asked
    assert shown(ATTIC) == JPEG + b"attic" and shown(HOME) == JPEG + b"home"
    assert get(c, "/v1/admin/sentinel/settings", ATTIC)["live_frame"]["seq"] == 1


def test_live_frames_of_several_cameras_never_mix(two_pis):
    c, _, _ = two_pis
    frames, now = c.app.state.live, time.time()
    frames.clock = lambda: now

    def send(photo, **params):
        return c.put("/v1/sentinel/live", params=params, content=JPEG + photo, headers=DEVICE)

    def shown(device):
        return c.get("/v1/admin/sentinel/live/frame", params={"device": device}, headers=ADMIN).content[len(JPEG):]

    for name in (HOME, ATTIC):  # both are shown together
        assert c.post("/v1/admin/sentinel/live", params={"device": name}, json={"seconds": 90}, headers=ADMIN).status_code == 200
    r = send(b"home")  # an older Pi, which does not say its name: it could be either
    assert r.status_code == 409 and "update its sentinel" in r.json()["detail"]
    assert shown(HOME) == shown(ATTIC) == b""
    send(b"attic", device=ATTIC)
    assert send(b"home").status_code == 200, "the other one says its name, so this is the only one left"
    assert (shown(HOME), shown(ATTIC)) == (b"home", b"attic")
    now += 100  # nobody watches any more
    assert send(b"late").status_code == 200 and shown(ATTIC) == b"attic"


@pytest.mark.parametrize("name", ["..", "../x", "a/b", ".hidden", "a\\b", "a?b", "a\nb", "x" * 101])
def test_a_name_cannot_leave_its_folder(two_pis, name):
    c, _, folder = two_pis
    assert c.put(PHOTO, params={"device": name}, content=JPEG, headers=DEVICE).status_code == 422
    assert c.get("/v1/admin/sentinel/alerts", params={"device": name}, headers=ADMIN).status_code == 422
    assert not list(folder.rglob("*.jpg"))
