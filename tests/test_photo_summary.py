"""The Summary page: the descriptions of the photos of a period, and what the AI makes of them. OpenAI is a stand-in."""

import json

import pytest

from app import media, photo_summary
from tests.test_alerts import ai
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, sentinel_app  # noqa: F401 (fixture)

URL, T = "/v1/admin/photos/summary", 1_798_000_000
SUMMARY = {"headline": "A cat all afternoon", "summary": "A cat slept on the sofa.", "moments": [{"title": "Cat", "text": "It slept.", "photos": [2, 1, 2, 99, 0]}],
           "unusual": ["A window was open."]}


@pytest.fixture
def photos(sentinel_app, monkeypatch, tmp_path):  # noqa: F811
    c, cosmos, _ = sentinel_app
    monkeypatch.setattr(c.app.state, "media", media.LocalStore(tmp_path))
    monkeypatch.setattr(c.app.state.team, "loaded", True)  # this stand-in for Cosmos DB has only the data of one Pi

    async def names(app):
        return ["sentinel-pi"]
    monkeypatch.setattr("app.main._device_names", names)
    folder = tmp_path / "sentinel-pi" / "alerts"
    folder.mkdir(parents=True)

    def add(i, result=None, kind="motion_alert", **more):
        alert_id = f"motion-20261222-0{i:05d}" if kind == "motion_alert" else f"pm-pm10-{T + i}"
        cosmos.docs[alert_id] = {"id": f"sentinel-pi-{alert_id}", "type": kind, "alert_id": alert_id, "ts": T + i, "deviceId": "sentinel-pi", "score": 9, **more}
        if result is not None:
            (folder / f"{alert_id}.result.json").write_bytes(result if isinstance(result, bytes) else json.dumps(result).encode())
    return c, add


def ask(c, status=200, **body):
    r = c.post(URL, headers=ADMIN, json={"start": T, "end": T + 1000, "tz": "Europe/Zurich", **body})
    assert r.status_code == status, r.text
    return r.json()


def test_all_descriptions_of_the_period(photos):
    c, add = photos
    add(100, {"description": "A cat on the sofa.\nSeen from 192.168.1.20."})
    add(200, {"finding": "The window is open."}, "pm_peak", image=True, metric="pm10", label="PM10", threshold=25, peak=30)
    add(300)
    add(400, b"{")
    add(1000, {"description": "Too late."})
    fake = ai(c, answer=SUMMARY)
    r = ask(c)
    assert (r["pictures"], r["looked"], r["unreadable"]) == (4, 4, 1)
    assert [p["description"] for p in r["photos"]] == ["A cat on the sofa.\nSeen from 192.168.1.20.", "The window is open."]
    assert r["summary"]["headline"] == SUMMARY["headline"]
    [moment] = r["summary"]["moments"]
    assert [p["ts"] for p in moment["photos"]] == [T + 200, T + 100], "its numbers are now photos; those that do not exist are left out"
    assert "sig=" in moment["photos"][0]["thumb_url"]

    [asked] = fake.asked
    sent = json.dumps(asked["input"], ensure_ascii=False)
    assert "sentinel-pi, PM10 peak: The window is open." in sent and "[address]" in sent
    for private in ("192.168", "sig=", "Too late"):
        assert private not in sent
    log = c.get("/v1/admin/requests", headers=ADMIN)
    assert "sofa" not in log.text and "slept" not in log.text, "what was seen is not in the log"


def test_without_descriptions_the_ai_is_not_asked(photos):
    c, add = photos
    add(1)
    fake = ai(c, answer=SUMMARY)
    assert ask(c)["summary"] is None and ask(c, start=T + 500)["pictures"] == 0 and not fake.asked


def test_only_one_camera(photos):
    c, add = photos
    add(1, {"description": "A cat."})
    ai(c, answer=SUMMARY)
    assert ask(c, device="sentinel-pi")["photos"]


def test_many_are_summarised_in_parts(photos, monkeypatch):
    c, add = photos
    for i in range(6):
        add(i, {"description": "word " * 40})
    monkeypatch.setattr(photo_summary, "PART", 600)
    fake = ai(c, answer=SUMMARY)
    assert ask(c)["summary"] and len(fake.asked) == 4
    assert "part by part" in json.dumps(fake.asked[-1]["input"])
    monkeypatch.setattr("app.main.MOST_PHOTOS", 2)
    r = ask(c)
    assert (r["pictures"], r["looked"], r["photos"][0]["ts"]) == (6, 2, T + 4), "the newest"


def test_refused(photos):
    c, add = photos
    add(1, {"description": "A cat."})
    ask(c, 422, end=T)
    ask(c, 422, end=T + 91 * 86400)
    ask(c, 422, tz="Nowhere/City")
    ask(c, 422, device="../x")
    assert c.post(URL, json={"start": T, "end": T + 1}).status_code == 401
    ai(c, status=500)
    assert "secret detail" not in json.dumps(ask(c, 503))
