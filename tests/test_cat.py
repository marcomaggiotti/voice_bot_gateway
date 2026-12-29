"""The Cat page: how often the cat was seen, when, and its rush hours."""

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app import cat
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_photo_summary import T, photos  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, sentinel_app  # noqa: F401 (fixture)

ZURICH = ZoneInfo("Europe/Zurich")
BOX = {"box": [0, 0, 1, 1], "confidence": 0.9}


def found(*labels, **more):
    return {"description": "", "finding": "", "detections": [{"label": label, **BOX} for label in labels], "wish": {"objects": []}, **more}


@pytest.mark.parametrize("result, says", [
    (None, "unknown"), (found("cat"), "cat"), (found("person", "black Cat"), "cat"), (found("dog"), "none"), (found("caterpillar"), "none"),
    (found(description="No cat in the room."), "perhaps"), (found(finding="Un gatto sul divano."), "perhaps"),
    (found(wish={"objects": ["laundry basket"]}), "unknown"), (found(wish={"objects": ["cat", "ball"]}), "none"),
])
def test_what_a_photo_says(result, says):
    assert cat.seen(result) == says


def at(day, hour, minute=0):
    return int(datetime(2026, 12, day, hour, minute, tzinfo=ZURICH).timestamp())


def test_days_hours_and_rush_hours():
    seen = [(at(20, 7), "cat"), (at(20, 7, 30), "cat"), (at(20, 23, 59), "cat"), (at(20, 12), "none"), (at(22, 0), "cat"), (at(22, 7), "cat"),
            (at(22, 9), "perhaps"), (at(21, 9), "unknown")]
    r = cat.statistics(seen, at(20, 0), at(23, 0), ZURICH)
    assert r["days"] == [{"day": "2026-12-20", "cat": 3, "checked": 4, "photos": 4}, {"day": "2026-12-21", "cat": 0, "checked": 0, "photos": 1},
                         {"day": "2026-12-22", "cat": 2, "checked": 3, "photos": 3}]
    assert (r["total"], r["photos"], r["checked"]) == (5, 8, 7)
    assert r["per_day"] == 2.5, "the day without a checked photo does not count"
    assert r["rush_hours"] == [7], "once is no rush hour"
    assert r["hours"][7] == {"cat": 3, "checked": 3} and len(r["hours"]) == 24
    assert r["busiest_day"] == {"day": "2026-12-20", "cat": 3}
    assert cat.statistics(seen[:4], at(20, 0), at(21, 0), ZURICH)["rush_hours"] == [], "three times are chance"


def test_hours_with_the_same_number_are_all_named():
    seen = [(at(20, h, m), "cat") for h, n in {7: 3, 12: 2, 18: 2, 22: 2, 23: 1}.items() for m in range(n)]
    assert cat.statistics(seen, at(20, 0), at(21, 0), ZURICH)["rush_hours"] == [7, 12, 18, 22]


def test_nothing_known():
    r = cat.statistics([], at(20, 0), at(21, 0), ZURICH)
    assert (r["total"], r["per_day"], r["busiest_day"], r["rush_hours"], len(r["days"])) == (0, None, None, [], 1)


def test_a_day_when_the_clock_changes():
    start, end = (int(datetime(2026, 10, d, tzinfo=ZURICH).timestamp()) for d in (24, 27))
    assert [d["day"] for d in cat.statistics([], start, end, ZURICH)["days"]] == ["2026-10-24", "2026-10-25", "2026-10-26"]


def ask(c, status=200, headers=ADMIN, **params):
    r = c.get("/v1/admin/cat", headers=headers, params={"start": T, "end": T + 1000, "tz": "Europe/Zurich", **params})
    assert r.status_code == status, r.text
    return r.json()


def test_only_movements_count(photos):  # noqa: F811
    c, add = photos
    add(100, {"detections": [{"label": "cat", **BOX}]})
    add(200, {"description": "A cat behind the plant."})
    add(300)
    add(400, b"{")
    add(500, {"detections": [{"label": "cat", **BOX}]}, "pm_peak", image=True, metric="pm10", label="PM10", threshold=25, peak=30)
    add(1000, {"detections": [{"label": "cat", **BOX}]})  # after the period
    r = ask(c)
    assert (r["total"], r["photos"], r["checked"], r["looked"], r["unreadable"]) == (1, 4, 2, 4, 1)
    assert [p["ts"] for p in r["seen"]] == [T + 100] and "sig=" in r["seen"][0]["thumb_url"]
    assert [p["ts"] for p in r["perhaps"]] == [T + 200]
    assert [(m["ts"], m["what"]) for m in r["moments"]] == [(T + 100, "cat"), (T + 200, "perhaps"), (T + 300, "unknown"), (T + 400, "unknown")]


def test_only_the_newest_are_looked_at(photos, monkeypatch):  # noqa: F811
    c, add = photos
    for i in (100, 200, 300):
        add(i, {"detections": [{"label": "cat", **BOX}]})
    monkeypatch.setattr("app.main.MOST_PHOTOS", 2)
    r = ask(c)
    assert (r["total"], r["photos"], r["checked"], r["looked"]) == (2, 3, 2, 2) and [p["ts"] for p in r["seen"]] == [T + 200, T + 300]


def test_bad_questions(photos):  # noqa: F811
    c, _ = photos
    ask(c, 422, end=T)
    ask(c, 422, end=T + 92 * 86400)
    ask(c, 422, tz="Moon")
    ask(c, 422, device="a/b")
    assert c.get("/v1/admin/cat", params={"start": T, "end": T + 9}).status_code == 401
