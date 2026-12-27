"""One alert with all that is known about it: the description of its photo, the air and the weather. Cosmos DB,
Open-Meteo and the media storage are stand-ins."""

import json
import logging
import time

import httpx
import pytest

from app import media
from app.tools import outdoors
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, COSMOS_KEY, JPEG

NOW = int(time.time())
START = NOW - 7200
PM, MOVE = f"pm-pm10-{START}", "motion-20261227-081502"
URL = "/v1/admin/alerts/details"
DOCS = {
    PM: {"id": f"attic-{PM}", "type": "pm_alarm", "alert_id": PM, "ts": START, "start": START, "end": START + 120, "active": False, "metric": "pm10",
         "label": "PM10", "threshold": 60, "peak": 64, "peak_ts": START + 60, "image": True},
    MOVE: {"id": f"attic-{MOVE}", "type": "motion_alert", "alert_id": MOVE, "ts": START, "score": 20.6, "mode": "day", "clip_uploaded": True, "duration": 12},
    f"attic-outage-{START}": {"id": f"attic-outage-{START}", "type": "pi_outage", "ts": START, "start": START, "end": None, "active": True},
}
# As detect_image_engine_local stores it (StoredResult in its detect_local/web.py).
RESULT = {
    "photo": f"attic/alerts/{PM}.jpg", "camera": "attic", "trigger": "a dust alarm (PM10)", "taken": "2026-12-27T23:36:00+01:00", "seen": "pet",
    "detections": [{"label": "cat", "category": "pet", "confidence": 0.9134567, "box": [0.1, 0.2, 0.41234567, 0.6], "outline": [[0.1, 0.2], [0.4, 0.21], [1.0000001, 0.6]]}],
    "action": "save", "description": "A cat sits on the sofa.", "finding": "Yes, the window is open.", "reason": "Only a cat.", "decided_by": "prompt",
    "processed": "2026-12-28T00:10:00+01:00", "detector": "yolo26m-seg.pt", "vision": "qwen3-vl:4b-instruct", "rotate": 180,
    "wish": {"objects": ["cat", "cup"], "instructions": "Is the window open?", "closely": True},
}


class Outside:
    """Cosmos DB, and Open-Meteo."""

    def __init__(self):
        self.air_up = self.weather_up = True
        self.rooms = [{"ts": START + 200, "temperature": 21.4, "humidity": 45, "pressure": None}, {"ts": START - 60, "temperature": 21.0}]

    def handler(self, request):
        if request.url.host == "acct.documents.azure.com":
            return httpx.Response(200, json={"Documents": self.documents(request)}) if request.method == "POST" else httpx.Response(404)
        if not self.weather_up:
            return httpx.Response(429)
        if request.url.host == "geocoding-api.open-meteo.com":
            return httpx.Response(200, json={"results": [{"name": "Bern", "latitude": 46.9, "longitude": 7.4}]})
        first = NOW // 86400 * 86400 - 2 * 86400
        times = [first + h * 3600 for h in range(96)]
        return httpx.Response(200, json={"hourly": {"time": times, **{n: [t % 1000 for t in times] for n in request.url.params["hourly"].split(",")}}})

    def documents(self, request):
        body = json.loads(request.content)
        given = {p["name"]: p["value"] for p in body["parameters"]}
        if json.loads(request.headers["x-ms-documentdb-partitionkey"]) != ["attic"]:
            return []
        if "@id" in given:
            return [d for d in DOCS.values() if given["@id"] in (d["id"], d.get("alert_id"))]
        if not self.air_up:
            raise httpx.ConnectError("down")
        if "'temperature'" in body["query"]:
            return self.rooms
        return [{"ts": t, "pm25": 10, "pm10": 64 if t == START else 20} for t in range(START - 3600, given["@until"], 60)]


@pytest.fixture
def home(client, monkeypatch, tmp_path):  # noqa: F811
    state = client.app.state
    for name, value in (("cosmos_endpoint", "https://acct.documents.azure.com:443/"), ("cosmos_key", COSMOS_KEY)):
        monkeypatch.setattr(state.settings, name, value)
    outside, real, store = Outside(), state.http, state.media
    state.http = httpx.AsyncClient(transport=httpx.MockTransport(outside.handler))
    state.media = media.LocalStore(tmp_path)
    state.outdoors = outdoors.Outdoors(lambda: "Bern", lambda: state.http)
    (tmp_path / "attic" / "alerts").mkdir(parents=True)
    yield client, outside, tmp_path / "attic" / "alerts"
    state.http, state.media = real, store


def details(c, alert_id, device="attic", status=200):
    r = c.get(URL, params={"device": device, "alert_id": alert_id}, headers=ADMIN)
    assert r.status_code == status, r.text
    return r.json()


def test_all_that_is_known(home):
    c, _, folder = home
    (folder / f"{PM}.jpg").write_bytes(JPEG)
    (folder / f"{PM}.result.json").write_text(json.dumps(RESULT))
    d = details(c, PM)
    assert d["alert"]["id"] == f"attic/{PM}" and d["alert"]["title"] == "PM10 alarm" and (d["metric"], d["peak"], d["threshold"]) == ("pm10", 64, 60)
    assert c.get(d["alert"]["image_url"]).content == JPEG

    photo = d["photo"]["data"]
    assert (photo["description"], photo["finding"], photo["action"], photo["reason"]) == \
        ("A cat sits on the sofa.", "Yes, the window is open.", "save", "Only a cat.")
    assert photo["rotate"] == 180 and photo["wish"] == RESULT["wish"] and photo["processed"] == RESULT["processed"]
    [cat] = photo["detections"]
    assert cat["box"] == [0.1, 0.2, 0.4123, 0.6] and cat["outline"][2] == [1, 0.6], "short, and within the photo"

    dust = d["air"]["data"]
    assert dust["at"]["pm10"] == 64 and dust["since"] == START - 3600 and dust["until"] == START + 120 + 3600 and len(dust["points"]) > 100
    assert dust["highest"] == {"pm25": 10, "pm10": 64}
    assert d["room"]["data"]["temperature"] == 21.0, "the reading closest to the alert"
    hour = START // 3600 * 3600
    assert d["weather"]["data"] == {"ts": hour, "town": "Bern", **{k: hour % 1000 for k in outdoors.UNITS}}


def test_a_part_that_is_missing_does_not_hide_the_others(home, caplog):
    c, outside, folder = home
    d = details(c, PM)
    assert d["photo"] == {"data": None, "error": None}, "not processed yet"

    outside.weather_up, outside.rooms = False, [{"ts": START + 1800, "temperature": 19}]
    c.app.state.outdoors = outdoors.Outdoors(lambda: "Bern", lambda: c.app.state.http)
    (folder / f"{PM}.result.json").write_text(json.dumps({**RESULT, "rotate": 45, "description": "A private thing."}))
    with caplog.at_level(logging.INFO):
        d = details(c, PM)
    assert "refuses more requests" in d["weather"]["error"] and "cannot be read" in d["photo"]["error"] and d["air"]["data"]
    assert d["room"] == {"data": None, "error": None}, "half an hour later is not that moment"
    assert "private" not in caplog.text

    outside.air_up = False
    d = details(c, PM)
    assert d["air"]["error"] == "could not be read (ConnectError)" and d["alert"]["title"] == "PM10 alarm"


@pytest.mark.parametrize("text", ["", "[]", "{", '{"detections": [{"label": "x", "confidence": NaN, "box": [0, 0, 1, 1]}]}', '{"processed": "yesterday"}'])
def test_a_broken_description(home, text):
    c, _, folder = home
    (folder / f"{PM}.result.json").write_text(text)
    assert details(c, PM)["photo"]["error"]


def test_an_older_or_newer_program(home):
    c, _, folder = home
    (folder / f"{PM}.result.json").write_text('{"description": "A room.", "new": 1}')
    photo = details(c, PM)["photo"]["data"]
    assert photo["description"] == "A room." and photo["detections"] == [] and photo["rotate"] == 0


def test_a_movement_and_an_alert_without_a_photo(home, monkeypatch):
    c, _, folder = home
    c.app.state.media = media.AzureBlobStore("acct", "a2V5", "sentinel-alerts", c.app.state.http)
    monkeypatch.setattr(c.app.state.media, "get", lambda key: media.LocalStore(folder.parent.parent).get(key))
    d = details(c, MOVE)
    assert d["score"] == 20.6 and d["duration"] == 12 and "sig=" in d["clip_url"] and d["clip_url"] != d["clip_download_url"]
    d = details(c, f"attic-outage-{START}")
    assert d["alert"]["active"] and "image_url" not in d["alert"] and d["photo"] == {"data": None, "error": None}
    assert abs(d["air"]["data"]["until"] - NOW) < 60, "it still goes on"


def test_who_can_ask_for_what(home, monkeypatch):
    c, *_ = home
    assert c.get(URL, params={"device": "attic", "alert_id": PM}).status_code == 401
    details(c, "pm-pm10-1", status=404)
    details(c, PM, device="hall", status=404)
    details(c, "../../etc/passwd", status=422)
    monkeypatch.setattr(c.app.state, "media", None)
    monkeypatch.setattr(c.app.state.settings, "media_storage", "azure")
    assert "not set up" in details(c, PM)["photo"]["error"]
