"""Which movements the user should check, and what the user said about them."""

import json
import time

import pytest

from app.tools import checks
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, sentinel_app  # noqa: F401 (fixture)

PERSON = {"detections": [{"label": "man", "category": "person"}, {"label": "cat", "category": "pet"}]}


@pytest.mark.parametrize("result,seen,mode,who,needed", [
    (None, ["person", "cat"], "day", "person", True),
    (None, ["cat"], "night", "pet", False),
    (None, None, "day", "unknown", True),
    (None, [], "day", "nothing", False),
    (None, ["chair"], "night", "nothing", True),
    (PERSON, ["cat"], "day", "person", True),
    ({"detections": []}, ["cat"], "day", "pet", False),
])
def test_what_needs_a_look(result, seen, mode, who, needed):
    found = checks.check({"alert_id": "a", "ts": 1, "seen": seen, "mode": mode}, result, None)
    assert (found["who"], found["needed"]) == (who, needed)
    assert checks.check({"alert_id": "a", "ts": 1, "seen": seen, "mode": mode}, result, "fine")["needed"] is False


@pytest.fixture
def home(sentinel_app):  # noqa: F811
    c, cosmos, media = sentinel_app
    now = int(time.time())

    def moved(minutes, **more):
        ts = now - minutes * 60
        alert_id = "motion-" + time.strftime("%Y%m%d-%H%M%S", time.gmtime(ts))
        cosmos.docs[f"sentinel-pi-{alert_id}"] = {"id": f"sentinel-pi-{alert_id}", "alert_id": alert_id, "type": "motion_alert", "ts": ts, "score": 3.2, "mode": "day", **more}
        return alert_id
    c.moved, c.media = moved, media
    return c


def view(c):
    r = c.get("/v1/admin/sentinel/checks", headers=ADMIN)
    assert r.status_code == 200, r.text
    return r.json()


def test_the_last_movement_and_those_that_wait(home):
    assert view(home)["last"] is None
    old = home.moved(3 * 1440)
    assert view(home)["last"]["alert_id"] == old, "also when it was long ago"
    unknown, cat, person = home.moved(60), home.moved(30, seen=["cat"]), home.moved(5, seen=["person"])
    page = view(home)
    assert (page["last"]["alert_id"], page["last"]["who"], page["last"]["score"]) == (person, "person", 3.2)
    assert page["open"] == [person, unknown]

    url = f"/v1/admin/sentinel/alerts/{person}/check"
    assert home.put(url, json={"verdict": "intrusion"}, headers=ADMIN).json()["verdict"] == "intrusion"
    page = view(home)
    assert page["last"]["verdict"] == "intrusion" and page["last"]["needed"] is False and page["open"] == [unknown]
    assert home.get(url, headers=ADMIN).json()["verdict"] == "intrusion"
    home.put(url, json={"verdict": None}, headers=ADMIN)
    assert view(home)["open"] == [person, unknown]


def test_what_the_pc_found_counts_more(home):
    alert_id = home.moved(5, seen=["person"])
    folder = home.media / "sentinel-pi/alerts"
    folder.mkdir(parents=True)
    (folder / f"{alert_id}.result.json").write_text(json.dumps({"description": "A dog.", "detections": [
        {"label": "dog", "category": "pet", "confidence": 0.9, "box": [0, 0, 1, 1]}]}))
    page = view(home)
    assert (page["last"]["who"], page["last"]["names"], page["open"]) == ("pet", ["dog"], [])


def test_what_cannot_be_checked(home):
    url = "/v1/admin/sentinel/alerts/{}/check"
    assert home.get(url.format("pm-pm25-5"), headers=ADMIN).status_code == 422
    assert home.get(url.format("motion-20200101-000000"), headers=ADMIN).status_code == 404
    assert home.put(url.format(home.moved(5)), json={"verdict": "burglar"}, headers=ADMIN).status_code == 422
    assert home.put(url.format("motion-20200101-000000"), json={"verdict": "fine"}).status_code == 401
