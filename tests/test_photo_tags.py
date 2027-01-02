"""The Tagging page: what the user says about the photos, stored for the program that trains a model with it."""

import json
import logging
from datetime import datetime, timezone

import httpx
import pytest

from app import media
from app.tools import photo_tags
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, JPEG, FakeCosmos, sentinel_app  # noqa: F401 (fixture)

URL, PICTURES, T = "/v1/admin/tagging", "/v1/admin/sentinel/pictures", 1_798_000_000  # 23 December 2026, 04:26:40 UTC
CAT = {"label": "cat", "category": "pet", "confidence": .91, "box": [.1, .2, .4, .6], "outline": [[.1, .2], [.4, .2], [.4, .6]]}
MAN = {"label": "person", "category": "person", "confidence": .8, "box": [.5, .1, .9, .9], "outline": []}
MINOU = {"name": "Minou", "kind": "pet", "box": [.1, .2, .4, .6]}


def motion(i):
    return f"motion-20261223-{i:06d}"


@pytest.fixture
def photos(sentinel_app, monkeypatch, tmp_path):  # noqa: F811
    c, cosmos, _ = sentinel_app
    gateway = FakeCosmos(".gateway")
    one = cosmos.handler
    both = lambda request: (gateway.handler if request.headers["x-ms-documentdb-partitionkey"] == '[".gateway"]' else one)(request)  # noqa: E731
    c.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(both))
    monkeypatch.setattr(c.app.state, "media", media.LocalStore(tmp_path))

    async def names(app):
        return ["sentinel-pi"]
    monkeypatch.setattr("app.main._device_names", names)
    folder = tmp_path / "sentinel-pi" / "alerts"
    folder.mkdir(parents=True)

    def add(i, *found, kind="motion_alert", rotate=0, **more):
        alert_id = motion(i) if kind == "motion_alert" else f"combined-20261223-{i:06d}" if kind == "combination_alert" else f"pm-pm10-{T + i}"
        cosmos.docs[alert_id] = {"id": f"sentinel-pi-{alert_id}", "type": kind, "alert_id": alert_id, "ts": T + i, "deviceId": "sentinel-pi", "mode": "day", **more}
        (folder / f"{alert_id}.thumb.jpg").write_bytes(JPEG)
        if found:
            (folder / f"{alert_id}.result.json").write_text(json.dumps({"description": "A cat.", "detections": found, "rotate": rotate}))
        return alert_id
    return c, add, cosmos, folder, gateway


def send(c, method, path, body=None, status=200):
    r = c.request(method, URL + path, headers=ADMIN, json=body)
    assert r.status_code == status, r.text
    return r.json()


def tag(c, alert_id, status=200, **tags):
    return send(c, "PUT", f"/photos/{alert_id}", tags, status)


def gallery(c, **wanted):
    r = c.get(PICTURES, headers=ADMIN, params={"start": T, "end": T + 90000, **wanted})
    assert r.status_code == 200, r.text
    return r.json()


def ids(c, **wanted):
    return [p["alert_id"] for p in gallery(c, **wanted)["pictures"]]


def test_the_tags_of_a_photo_are_a_file_for_the_other_program(photos):
    c, add, cosmos, folder, _ = photos
    a = add(1, CAT, MAN, rotate=180)
    opened = send(c, "GET", f"/photos/{a}")
    assert [d["label"] for d in opened["found"]["data"]["detections"]] == ["cat", "person"] and opened["found"]["data"]["rotate"] == 180
    assert opened["tags"] == {"things": [], "behaviours": [], "secure": None, "note": "", "rotate": 0}, "nothing said yet"

    minou = {**MINOU, "outline": CAT["outline"]}
    bowl = {"name": "bowl", "kind": "other", "box": [.7, .8, .8, .9], "drawn": True}
    tag(c, a, things=[minou, {"name": "person-1", "kind": "person", "box": MAN["box"]}, bowl], behaviours=["cat eating"], secure=True, note="Her new bowl.", rotate=180)
    stored = json.loads((folder / f"{a}.tags.json").read_text())
    assert {k: stored[k] for k in ("format", "photo", "camera", "taken", "trigger", "mode", "rotate", "behaviours", "secure", "note")} == {
        "format": 1, "photo": f"sentinel-pi/alerts/{a}.jpg", "camera": "sentinel-pi", "taken": "2026-12-23T04:26:41+00:00", "trigger": "movement", "mode": "day",
        "rotate": 180, "behaviours": ["cat eating"], "secure": True, "note": "Her new bowl."}
    assert stored["things"] == [{**minou, "drawn": False}, {"name": "person-1", "kind": "person", "box": MAN["box"], "outline": [], "drawn": False}, {**bowl, "outline": []}]

    doc = cosmos.docs[f"sentinel-pi-tags-{a}"]
    assert doc["type"] == "photo_tags" and doc["ttl"] == -1 and doc["ts"] == T + 1, "it is found by the time of the photo, and stays"
    assert "outline" not in json.dumps(doc), "hundreds of points, which nobody looks for"
    assert send(c, "GET", f"/photos/{a}")["tags"]["things"][0]["outline"] == CAT["outline"]


def test_all_tags_taken_away(photos):
    c, add, cosmos, folder, _ = photos
    a = add(1)
    tag(c, a, secure=False)
    assert ids(c, tagged="insecure") == [a] and (folder / f"{a}.tags.json").exists()
    tag(c, a, note="  ")
    assert not (folder / f"{a}.tags.json").exists() and ids(c, tagged="none") == [a] and ids(c, tagged="any") == []
    assert cosmos.docs[f"sentinel-pi-tags-{a}"]["ttl"] == 86400, "Cosmos DB deletes it"
    b = add(2)
    tag(c, b)
    assert f"sentinel-pi-tags-{b}" not in cosmos.docs, "nothing said, nothing stored"


def test_without_its_file_what_cosmos_db_knows_counts(photos):
    c, add, _, folder, _ = photos
    a = add(1)
    tag(c, a, things=[MINOU], secure=True)
    (folder / f"{a}.tags.json").write_text("{")
    assert send(c, "GET", f"/photos/{a}")["tags"]["things"][0]["name"] == "Minou"


@pytest.mark.parametrize("name", ["Anna", "person-0", "person 1", "Person", "person-1234", ""])
def test_the_name_of_a_person_is_refused(photos, name):
    c, add, cosmos, folder, _ = photos
    a = add(1)
    tag(c, a, 422, things=[{"name": name, "kind": "person", "box": MAN["box"]}])
    assert not (folder / f"{a}.tags.json").exists() and not cosmos.writes


@pytest.mark.parametrize("bad", [
    {"things": [{**MINOU, "box": [.4, .2, .1, .6]}]}, {"things": [{**MINOU, "box": [.1, .2, .1, .6]}]}, {"things": [{**MINOU, "kind": "ghost"}]},
    {"things": [{**MINOU, "name": "  "}]}, {"things": [{**MINOU, "name": "x" * 61}]}, {"rotate": 45}, {"secure": "perhaps"}, {"who": "Anna"}])
def test_what_cannot_be(photos, bad):
    c, add, *_ = photos
    tag(c, add(1), 422, **bad)


def test_photos_that_cannot_be_tagged(photos):
    c, add, *_ = photos
    tag(c, motion(77), 404, secure=True)
    tag(c, add(3, kind="combination_alert", image=True), 404, secure=True)
    tag(c, add(4, kind="pm_alarm", image=False), 404, secure=True)
    tag(c, add(5, kind="pm_alarm", image=True), secure=True)
    send(c, "GET", "/photos/report-1", status=422)
    assert c.get(f"{URL}/photos/{motion(1)}").status_code == 401 and c.put(f"{URL}/photos/{motion(1)}", json={}).status_code == 401


def test_the_gallery_by_what_is_tagged(photos):
    c, add, *_ = photos
    a, b, d, e = (add(i) for i in (1, 2, 3, 4))
    air, combined = add(5, kind="pm_alarm", image=True), add(6, kind="combination_alert", image=True)
    tag(c, a, things=[MINOU, {**MINOU, "box": [.6, .6, .7, .7]}], behaviours=["cat eating"], secure=True)
    tag(c, b, behaviours=["somebody at the window"], secure=False)
    tag(c, d, note="Look again.")
    everything = gallery(c, tagged="all")
    assert [p["alert_id"] for p in everything["pictures"]] == [air, e, d, b, a] and everything["counts"] == {"movement": 4, "air": 1, "sensor": 0}
    assert [p["tags"] and p["tags"]["secure"] for p in everything["pictures"]] == [None, None, None, False, True]
    assert everything["pictures"][-1]["tags"] == {"things": [{"name": "Minou", "kind": "pet"}] * 2, "behaviours": ["cat eating"], "secure": True, "note": ""}
    assert "tags" not in gallery(c)["pictures"][0] and ids(c)[0] == combined, "the gallery of the Camera page is as it was"

    assert ids(c, tagged="none") == [air, e] and ids(c, tagged="none", tag="movement") == [e] and gallery(c, tagged="none")["counts"]["movement"] == 1
    assert ids(c, tagged="any") == [d, b, a] and ids(c, tagged="secure") == [a] and ids(c, tagged="insecure") == [b]
    named = {n["name"]: n["key"] for n in send(c, "GET", "")["names"]}
    assert ids(c, tagged=named["Minou"]) == [a] and ids(c, tagged=named["somebody at the window"]) == [b] and ids(c, tagged="0" * 12) == []
    place = lambda alert_id, wanted: c.get(f"{PICTURES}/{alert_id}/place", headers=ADMIN, params={"start": T, "end": T + 900, "tagged": wanted}).json()["newer"]  # noqa: E731
    assert place(a, "any") == 2 and place(a, "none") is None and place(e, "none") == 1
    for bad in ({"tagged": "Minou"}, {"tagged": "all", "tag": "combined"}):
        assert c.get(PICTURES, headers=ADMIN, params=bad).status_code == 422


def test_photos_stay_in_the_list_while_they_are_tagged(photos, monkeypatch):
    c, add, *_ = photos
    a, b = add(1), add(2)
    clock = [T + 5000]
    monkeypatch.setattr("app.main.time.time", lambda: clock[0])
    tag(c, a, secure=True)
    begun = send(c, "GET", "")["now"]
    clock[0] += 60
    tag(c, b, secure=True)
    assert ids(c, tagged="none") == [] and ids(c, tagged="none", as_of=begun) == [b], "what was tagged before is not shown"
    clock[0] += 60
    tag(c, a, secure=False)
    assert ids(c, tagged="none", as_of=begun + 90) == [], "a later change is not the first tag"
    for wanted in ("secure", "any"):
        assert a in ids(c, tagged=wanted, as_of=begun + 90), "it was in that list when they opened it"
    assert ids(c, tagged="secure") == [b]
    tag(c, a)
    assert ids(c, tagged="any", as_of=begun + 90) == [b, a] and gallery(c, tagged="any", as_of=begun + 90)["pictures"][1]["tags"] is None
    assert ids(c, tagged="any") == [b] and ids(c, tagged="none") == [a] and send(c, "GET", "")["tagged"] == 1


def test_many_photos_at_once(photos):
    c, add, _, folder, _ = photos
    a, b, d = add(1, CAT, rotate=180), add(2), add(3)
    tag(c, a, things=[{"name": "cat", "kind": "pet", "box": [.6, .4, .9, .8]}, {"name": "bowl", "kind": "other", "box": [0, 0, .1, .1]}], secure=False, note="Look again.")
    more = {"things": [MINOU], "rotate": 180, "behaviours": ["cat eating"], "secure": True, "only_unsaid": True}
    for _ in range(2):
        assert send(c, "POST", "/photos", {"photos": {a: more, b: more, motion(99): more}}) == {"stored": 2, "missing": 1, "kept": 1}, "the same once more changes nothing"
    first, second = (json.loads((folder / f"{i}.tags.json").read_text()) for i in (a, b))
    assert [(t["name"], t["box"]) for t in first["things"]] == [("bowl", [0, 0, .1, .1]), ("Minou", [.6, .4, .9, .8])], "the cat has a name now, in the photo as it was turned before"
    assert first["things"][1]["outline"] == [[.9, .8], [.6, .8], [.6, .4]], "the outline of the detection program, turned too"
    assert (first["rotate"], first["secure"], first["note"], first["behaviours"]) == (0, False, "Look again.", ["cat eating"])
    assert (second["rotate"], second["secure"], second["things"][0]["box"]) == (180, True, MINOU["box"])
    assert send(c, "POST", "/photos", {"photos": {i: {"secure": True} for i in (a, d)}}) == {"stored": 2, "missing": 0, "kept": 0}
    assert ids(c, tagged="secure") == [d, b, a], "asked for explicitly"
    send(c, "POST", "/photos", {"photos": {}}, 422)
    send(c, "POST", "/photos", {"photos": {motion(i): {"secure": True} for i in range(51)}}, 422)


def test_cosmos_db_is_busy_or_read_only(photos, monkeypatch):
    c, add, cosmos, _, _ = photos
    some, answer, busy = [add(i) for i in range(9)], cosmos.handler, [5]

    def sometimes(request):
        if request.headers.get("x-ms-documentdb-is-upsert") and busy[0]:
            busy[0] -= 1
            return httpx.Response(429, headers={"x-ms-retry-after-ms": "1"})
        return answer(request)
    c.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(sometimes))
    send(c, "POST", "/photos", {"photos": {i: {"secure": True} for i in some}})
    assert not busy[0] and len(ids(c, tagged="secure")) == 9
    cosmos.read_only = True
    assert "read-write" in send(c, "POST", "/photos", {"photos": {i: {"secure": False} for i in some}}, 502)["detail"]


def test_what_is_tagged_and_when(photos):
    c, add, *_ = photos
    hour = 3600
    couch = {"name": "couch", "kind": "other", "box": [.1, .7, .5, .95]}
    for i in range(30):  # in the evening
        tag(c, add(14 * hour + i), things=[MINOU, couch], behaviours=["cat eating"], secure=True)
    night = add(23 * hour)
    tag(c, night, things=[MINOU, {**MINOU, "box": [.6, .6, .9, .9]}, couch], secure=False, rotate=180)
    told = send(c, "GET", "?tz=Europe/Zurich")
    assert (told["tagged"], told["secure"], told["insecure"], told["rotate"]) == (31, 30, 1, 180)
    minou, seat, eating = told["names"]
    assert (minou["what"], minou["name"], minou["photos"], minou["examples"]) == ("pet", "Minou", 31, 32)
    assert minou["hours"][19] == 30 and minou["hours"][4] == 1, "local time"
    [rare] = minou["rare"]
    assert rare["hour"] == 4 and rare["photos"][0]["alert_id"] == night and "sig=" in rare["photos"][0]["thumb_url"]
    assert (eating["what"], eating["photos"], eating["rare"]) == ("behaviour", 30, [])
    assert seat["hours"][4] == 1 and not seat["rare"], "it stands there all day: only the photo was taken at an unusual time"
    send(c, "GET", "?tz=Mars", status=422)


def test_when_something_is_unusual():
    evening = [0] * 18 + [9, 30, 12, 0, 0, 0]
    assert photo_tags.rare(evening) == []
    assert photo_tags.rare([*evening[:3], 1, *evening[4:]]) == [3]
    assert photo_tags.rare([*evening[:21], 1, 0, 0]) == [], "the evening was a bit longer"
    assert photo_tags.rare([0] * 10 + [5, 0, 0, 1] + [0] * 10) == [], "too few photos to know"


def test_the_list_of_what_can_happen(photos):
    c, _, _, folder, gateway = photos
    assert send(c, "GET", "")["behaviours"] == [] and send(c, "GET", "")["version"] == 0
    some = [{"name": " cat   eating ", "secure": True}, {"name": "somebody at the window", "secure": False}]
    after = send(c, "PUT", "/behaviours", {"behaviours": some, "version": 0})
    assert after == {"behaviours": [{"name": "cat eating", "secure": True}, some[1]], "version": 1}
    assert json.loads((folder.parent.parent / "behaviours.json").read_text())["behaviours"] == after["behaviours"], "in no folder: those are the cameras"
    assert gateway.docs["photo-behaviours"]["ttl"] == -1 and send(c, "GET", "")["behaviours"] == after["behaviours"]
    assert "another window" in send(c, "PUT", "/behaviours", {"behaviours": [], "version": 0}, 409)["detail"]
    send(c, "PUT", "/behaviours", {"behaviours": [{"name": "Walking"}, {"name": "walking"}], "version": 1}, 422)


def test_each_new_person_gets_a_number_of_their_own(photos):
    """Also when it is asked for in another browser, or nobody is tagged with the last one any more."""
    c, add, _, _, gateway = photos
    assert [send(c, "POST", "/people")["person"] for _ in range(3)] == ["person-1", "person-2", "person-3"]
    assert next(d for d in gateway.docs.values() if d["type"] == "photo_people")["ttl"] == -1
    assert tag(c, add(1), things=[{"name": "person-3", "kind": "person", "box": MAN["box"]}])["tags"]["things"][0]["name"] == "person-3"


def test_a_name_corrected_in_all_photos(photos, monkeypatch):
    c, add, _, folder, _ = photos
    monkeypatch.setattr("app.main.RENAMED_AT_ONCE", 2)
    some = [add(i) for i in range(3)]
    for i in some:
        tag(c, i, things=[{**MINOU, "name": "Minuo", "outline": CAT["outline"]}, {**MINOU, "name": "Minuo", "kind": "other", "box": [.5, .5, .6, .6]}], behaviours=["Minuo", "eating"])
    wrong = {"what": "pet", "old": "Minuo", "new": "Minou"}
    assert send(c, "POST", "/rename", wrong) == {"renamed": 2, "left": 1} and send(c, "POST", "/rename", wrong) == {"renamed": 1, "left": 0}
    assert send(c, "POST", "/rename", wrong) == {"renamed": 0, "left": 0}
    for i in some:
        stored = json.loads((folder / f"{i}.tags.json").read_text())
        assert [t["name"] for t in stored["things"]] == ["Minou", "Minuo"] and stored["things"][0]["outline"] == CAT["outline"] and stored["trigger"] == "movement"
    send(c, "POST", "/rename", {"what": "behaviour", "old": "Minuo", "new": "eating"})
    assert json.loads((folder / f"{some[2]}.tags.json").read_text())["behaviours"] == ["eating"], "two become one"
    send(c, "POST", "/rename", {**wrong, "new": " Minuo"}, 422)


def test_two_numbers_that_are_the_same_person(photos):
    c, add, *_ = photos
    a = add(1)
    tag(c, a, things=[{"name": "person-2", "kind": "person", "box": MAN["box"]}])
    send(c, "POST", "/rename", {"what": "person", "old": "person-2", "new": "Anna"}, 422)
    assert send(c, "POST", "/rename", {"what": "person", "old": "person-2", "new": "person-1"}) == {"renamed": 1, "left": 0}
    assert gallery(c, tagged="all")["pictures"][0]["tags"]["things"] == [{"name": "person-1", "kind": "person"}]


def test_what_the_detection_program_found(photos):
    c, add, _, folder, _ = photos
    a, b = add(1, CAT, MAN, rotate=180), add(2, CAT)
    add(3), add(4, kind="combination_alert", image=True)
    (folder / f"{add(5)}.result.json").write_text("{")
    tag(c, a, things=[{**MINOU, "box": [.61, .4, .9, .8]}], rotate=0)
    r = send(c, "GET", f"/found?start={T}&end={T + 900}")
    assert (r["pictures"], r["processed"], r["unreadable"]) == (4, 2, 1)
    assert [p["alert_id"] for p in r["photos"]] == [a, b]
    assert [(t["label"], t["name"]) for t in r["photos"][0]["things"]] == [("cat", "Minou"), ("person", None)], "also when the user turned the photo otherwise"
    assert "outline" not in json.dumps(r) and "sig=" in r["photos"][0]["thumb_url"]


def test_everything_in_one_file(photos):
    c, add, *_ = photos
    a = add(1)
    tag(c, a, things=[MINOU], secure=True)
    send(c, "PUT", "/behaviours", {"behaviours": [{"name": "cat eating"}], "version": 0})
    r = send(c, "GET", "/export")
    assert r["format"] == 1 and r["behaviours"] == [{"name": "cat eating", "secure": True}]
    assert datetime.fromisoformat(r["exported"]).tzinfo == timezone.utc
    [photo] = r["photos"]
    assert photo["photo"] == f"sentinel-pi/alerts/{a}.jpg" and photo["things"] == [{**MINOU, "drawn": False}] and photo["secure"] is True
    assert not {"id", "deviceId", "first", "ttl"} & set(photo)


def test_tags_are_not_in_the_logs(photos, caplog):
    c, add, _, folder, _ = photos
    caplog.set_level(logging.DEBUG)
    a = add(1)
    tag(c, a, things=[MINOU], behaviours=["cat eating"], note="Her new bowl.")
    (folder / f"{a}.tags.json").write_text('{"note": 5}')
    send(c, "GET", f"/photos/{a}")
    log = caplog.text + c.get("/v1/admin/requests", headers=ADMIN).text
    assert "could not be read" in log
    for said in ("Minou", "eating", "bowl"):
        assert said not in log
