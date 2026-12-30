"""The peaks of the air chart with their photos, and what the detection program wrote about photos."""

import json

from app.tools import air_peaks
from tests.test_alert_details import MOVE, PM, RESULT, START, home  # noqa: F401 (fixture)
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, JPEG, sentinel_app  # noqa: F401 (fixture)


def rows(*values, start=0, step=60):
    return [{"ts": start + i * step, "pm25": v / 2, "pm10": v} for i, v in enumerate(values)]


def test_a_peak_ends_below_90_percent():
    [first, second] = air_peaks.find(rows(5, 25, 45, 24, 30, 22, 26, 5), 25)
    assert first == {"start": 60, "ts": 120, "metric": "pm10", "value": 45, "end": 240}, "24 is still part of it"
    assert (second["start"], second["value"]) == (360, 26)
    assert air_peaks.find(rows(24.9, 10), 25) == [] == air_peaks.find([{"ts": 1, "pm25": None}], 25)


def test_either_value_makes_one_peak_and_a_silence_ends_it():
    [one] = air_peaks.find([{"ts": 0, "pm25": 30, "pm10": 26}, {"ts": 60, "pm25": 20, "pm10": 33}], 25)
    assert (one["metric"], one["value"], one["ts"]) == ("pm10", 33, 60)
    assert len(air_peaks.find(rows(30, start=0) + rows(30, start=3 * 3600), 25)) == 2


def test_only_the_highest_of_many():
    many = air_peaks.find(rows(*[v for i in range(300) for v in (30 + i, 1)]), 25)
    assert len(many) == air_peaks.MOST and many[0]["value"] == 130 and many == sorted(many, key=lambda p: p["ts"])


def test_the_photos_of_a_peak():
    peak = {"start": 1000, "ts": 1100, "end": 1300}
    taken = [{"ts": ts, "kind": kind} for ts, kind in ((1100, "movement"), (1000, "air"), (800, "air"), (1410, "movement"), (1500, "movement"))]
    assert [(a["ts"], a["kind"]) for a in air_peaks.of_peak(peak, taken)] == [(1000, "air"), (1100, "movement"), (1410, "movement")]


def store(cosmos, kind, alert_id, ts, **more):
    cosmos.docs[f"sentinel-pi-{alert_id}"] = {"id": f"sentinel-pi-{alert_id}", "type": kind, "alert_id": alert_id, "ts": ts, "deviceId": "sentinel-pi", **more}


def test_peaks_come_with_signed_photos(sentinel_app):  # noqa: F811
    c, cosmos, _ = sentinel_app
    import time
    now = int(time.time())
    at = now - 3600
    for i, value in enumerate((8, 32, 27, 6)):
        cosmos.docs[f"r{i}"] = {"id": f"r{i}", "type": "air", "ts": at + i * 60, "pm25": 5, "pm10": value}
    peak = f"pm-pm10-{at + 60}"
    store(cosmos, "pm_peak", peak, at + 60, image=True, metric="pm10", label="PM10", threshold=25, peak=32, start=at + 60, end=at + 240, active=False)
    store(cosmos, "pm_peak", f"pm-pm25-{at}", at, image=False, metric="pm25")

    assert c.get("/v1/admin/air/peaks").status_code == 401
    found = c.get("/v1/admin/air/peaks?over=25&hours=6", headers=ADMIN).json()
    [one] = found["peaks"]
    assert (one["value"], one["ts"], one["end"]) == (32, at + 60, at + 120)
    [photo] = one["photos"]
    assert photo["title"] == "PM10 peak" and photo["level"] == "info" and photo["detail"] == "peak 32 µg/m³, photo from 25"
    assert "sig=" in photo["thumb_url"]
    assert c.get("/v1/admin/air/peaks?over=40&hours=6", headers=ADMIN).json()["peaks"] == []

    pictures = c.get("/v1/admin/sentinel/pictures?hours=6", headers=ADMIN).json()
    assert pictures["counts"]["air"] == 1 and pictures["pictures"][0]["tag"] == "air", "in the gallery too"
    assert c.get("/v1/admin/sentinel/alarms", headers=ADMIN).json()["alarms"] == [], "but it is no alarm"
    listed = c.get("/v1/admin/sentinel/alarms", params={"peaks": True}, headers=ADMIN).json()["alarms"]
    assert [(p["type"], p["code"], "image_url" in p) for p in listed] == [("pm_peak", "PM100", True), ("pm_peak", "PM025", False)]
    details = c.get("/v1/admin/alerts/details", params={"device": "sentinel-pi", "alert_id": peak}, headers=ADMIN)
    assert details.status_code in (200, 404)


def test_the_photo_limit_is_only_there_when_the_pi_knows_it(sentinel_app):  # noqa: F811
    c, cosmos, _ = sentinel_app
    status = {"id": "sentinel-pi-status", "type": "pi_status", "ts": 1, "alerts": {"armed": True}}
    cosmos.docs["sentinel-pi-status"] = status
    url = "/v1/admin/sentinel/settings"
    assert "pm_photo" not in c.get(url, headers=ADMIN).json()["settings"]
    status["alerts"]["pm_photo"] = None
    assert c.get(url, headers=ADMIN).json()["settings"]["pm_photo"] is None, "off"
    assert c.put(url, headers=ADMIN, json={"pm_photo": 30.04}).json()["pending"] == {"pm_photo": 30.0}
    assert c.put(url, headers=ADMIN, json={"pm_photo": 0}).status_code == 422


def test_descriptions_of_photos(home):  # noqa: F811
    c, _, folder = home
    url = "/v1/admin/sentinel/descriptions"

    def ask(*ids, status=200):
        r = c.get(url, params={"device": "attic", "ids": list(ids)}, headers=ADMIN)
        assert r.status_code == status, r.text
        return r.json().get("descriptions")
    assert ask(PM, MOVE, PM) == {PM: None, MOVE: None}
    (folder / f"{PM}.jpg").write_bytes(JPEG)
    (folder / f"{PM}.result.json").write_text(json.dumps(RESULT))
    (folder / f"{MOVE}.result.json").write_text("{")
    found = ask(PM, MOVE)
    assert found[PM] == {"text": "A cat sits on the sofa.", "error": None}
    assert found[MOVE]["text"] is None and "cannot be read" in found[MOVE]["error"]
    (folder / f"{PM}.result.json").write_text('{"finding": "Yes, it is open."}')
    assert ask(PM)[PM]["text"] == "Yes, it is open."
    (folder / f"{PM}.result.json").write_text('{"detections": []}')
    assert ask(PM) == {PM: None}
    ask("../secret", status=422)
    ask(*[PM] * 61, status=422)
    assert c.get(url, params={"ids": PM}).status_code == 401
