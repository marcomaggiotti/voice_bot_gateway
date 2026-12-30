"""Tasks of the cameras, combined: what is true when, and what follows from it."""

import base64
import io
import json
import re
from pathlib import Path
from typing import get_args

import httpx
import pytest
from PIL import Image

from app.tools import alerts, combinations
from app.tools.combinations import Combination, Condition, Watch
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, DEVICE, sentinel_app  # noqa: F401 (fixture)

NOON = 1767096000  # 2025-12-30 12:00 UTC


def jpeg(colour="red", size=(640, 480)):
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, "JPEG")
    return out.getvalue()


def sees(device, see, **more):
    return {"device": device, "see": see, **more}


def combination(*conditions, **more):
    return Combination(**{"id": "a1", "name": "Test", "conditions": list(conditions), **more})


class NoStore:
    cosmos_endpoint = cosmos_key = ""

    def for_device(self, name):
        return self


class Home:
    def __init__(self, *items):
        self.now, self.alerts = float(NOON), []
        self.watch = Watch(NoStore(), None, self.announce, clock=lambda: self.now)
        self.watch.items = list(items)

        async def nothing(now):
            pass
        self.watch._remember_fired = nothing

    async def announce(self, item, alert_id, detail, photo):
        self.alerts.append((item.id, alert_id, detail, photo))

    def says(self, device, photo=None, error=None, **answers):
        """cat=(True, 3): there is one, for 3 seconds."""
        self.watch.heard(device, {f"{see}:1:": answer if isinstance(answer, tuple) else (answer, 0.0) for see, answer in answers.items()}, error, photo)

    async def after(self, seconds):
        self.now += seconds
        await self.watch.check()
        return len(self.alerts)


@pytest.fixture
def anyio_backend():
    return "asyncio"


pytestmark = pytest.mark.anyio


async def test_night_at_one_camera_and_a_cat_at_the_other():
    home = Home(combination(sees("hall", "dark"), sees("kitchen", "cat")))
    home.says("hall", dark=True, photo=jpeg("navy"))
    assert await home.after(2) == 0, "the kitchen has said nothing: that is not a no, and not a yes"
    home.says("kitchen", cat=False, photo=jpeg())
    assert await home.after(2) == 0
    home.says("kitchen", cat=True, photo=jpeg("green"))
    assert await home.after(2) == 1
    _, alert_id, detail, photo = home.alerts[0]
    assert detail == "dark (hall) and cat (kitchen)" and re.fullmatch(r"combined-20251230-1200\d\d", alert_id)
    picture = Image.open(io.BytesIO(photo))
    assert picture.size == (1286, 480) and picture.getpixel((100, 100))[2] > 100 and picture.getpixel((1000, 100))[1] > 100
    home.says("hall", dark=(True, 60)), home.says("kitchen", cat=(True, 56))
    assert await home.after(30) == 1, "it still is so"


async def test_the_next_alert_waits_for_the_pause():
    home = Home(combination(sees("hall", "cat"), pause=600))
    home.says("hall", cat=True)
    assert await home.after(1) == 1
    home.says("hall", cat=False)
    await home.after(60)
    home.says("hall", cat=True)
    assert await home.after(60) == 1
    for minute in range(9):
        home.says("hall", cat=(True, 60 * minute + 60))
        await home.after(60)
    assert len(home.alerts) == 2, "it is still there after the pause: once"


async def test_a_restarted_gateway_does_not_say_it_again():
    item = combination(sees("hall", "cat"), pause=60)
    home = Home(item)
    home.watch.fired = {"a1": NOON - 300}
    home.says("hall", cat=(True, 303))
    assert await home.after(1) == 0


async def test_how_long_and_not_there():
    home = Home(combination(sees("hall", "animal"), sees("hall", "person", absent=True, seconds=1800)))
    home.says("hall", animal=True, person=(False, 1700))
    assert await home.after(60) == 0
    home.says("hall", animal=(True, 60), person=(False, 1760))
    assert await home.after(60) == 1
    assert home.alerts[0][2] == "cat or dog (hall) and no person (hall)"


async def test_a_camera_that_is_off_does_not_say_that_nobody_is_there():
    home = Home(combination(sees("hall", "person", absent=True, seconds=300)))
    home.says("hall", person=False)
    assert await home.after(400) == 0
    home.says("hall", person=None, error="broken")
    assert await home.after(1) == 0 and home.watch.view()["items"][0]["holds"] == [None]


async def test_one_is_enough():
    home = Home(combination(sees("hall", "blocked"), sees("kitchen", "blocked"), how="any"))
    home.says("hall", blocked=False, photo=jpeg())
    home.says("kitchen", blocked=True, photo=jpeg("black"))
    assert await home.after(1) == 1 and Image.open(io.BytesIO(home.alerts[0][3])).size == (640, 480), "only the one that is"


@pytest.mark.parametrize("wait,expected", [(30, 1), (300, 0)])
async def test_one_after_the_other(wait, expected):
    home = Home(combination(sees("hall", "person"), sees("kitchen", "person"), how="order", within=120))
    home.says("hall", person=False), home.says("kitchen", person=False)
    await home.after(5)
    home.says("hall", person=True)
    await home.after(10)
    home.says("hall", person=False)
    assert await home.after(wait) == 0
    home.says("hall", person=(False, wait)), home.says("kitchen", person=True)
    assert await home.after(1) == expected


async def test_the_other_way_round_is_something_else():
    home = Home(combination(sees("hall", "person"), sees("kitchen", "person"), how="order"))
    home.says("kitchen", person=True)
    await home.after(5)
    home.says("hall", person=True), home.says("kitchen", person=(True, 5))
    assert await home.after(5) == 0


async def test_only_at_certain_hours():
    night = combination(sees("hall", "cat"), start="22:00", end="06:00", zone="Europe/Zurich")
    assert not night.in_hours(NOON) and night.in_hours(NOON + 9 * 3600 + 60) and not night.in_hours(NOON + 9 * 3600 - 3601)
    home = Home(combination(sees("hall", "cat"), start="12:01", end="13:00"))
    home.says("hall", cat=True)
    assert await home.after(10) == 0
    assert await home.after(55) == 1, "it was there already when the time began"


@pytest.mark.parametrize("bad", [
    {"name": "  "}, {"conditions": []}, {"conditions": [sees("hall", "ghost")]}, {"conditions": [sees("../x", "cat")]}, {"conditions": [sees("hall", "cat", area=[9])]},
    {"how": "order"}, {"start": "22:00"}, {"start": "25:00", "end": "06:00"}, {"zone": "Mars/Base"}, {"id": "A/1"}, {"pause": 0}, {"script": "x"}])
def test_what_cannot_be(bad):
    with pytest.raises(ValueError):
        combination(**{"conditions": [sees("hall", "cat")], **bad}) if "conditions" in bad else combination(sees("hall", "cat"), **bad)


def test_what_makes_no_difference_is_left_out():
    assert Condition(**sees("hall", "dark", count=3, area=[1])).key == "dark:1:"
    assert Condition(**sees("hall", "cat", area=[5, 3, 3])).task == {"key": "cat:1:35", "see": "cat", "count": 1, "area": [3, 5]}


def test_the_dashboard_offers_the_same():
    text = (Path(__file__).parents[1] / "web/src/combinations.ts").read_text()
    offered = re.findall(r"(\w+): \"", re.search(r"const LIVING.*?export type See", text, re.S)[0])
    assert sorted(offered) == sorted(get_args(combinations.See)) and combinations.STATES == ("movement", "dark", "blocked")


# ---------------------------------------------------------------- through the API


@pytest.fixture
def api(sentinel_app, monkeypatch):  # noqa: F811
    c, _, media = sentinel_app
    docs, telegram, state = {}, [], c.app.state

    def outside(request):
        if request.url.host == "api.telegram.org":
            telegram.append((request.url.path.rsplit("/", 1)[1], request.content))
            return httpx.Response(200, json={"ok": True})
        if request.method == "GET":
            doc = docs.get(request.url.path.rsplit("/", 1)[1])
            return httpx.Response(200, json=doc) if doc else httpx.Response(404)
        doc = json.loads(request.content)
        docs[doc["id"]] = doc
        return httpx.Response(201, json=doc)
    monkeypatch.setattr(state, "http", httpx.AsyncClient(transport=httpx.MockTransport(outside)))
    monkeypatch.setattr(state.settings, "telegram_bot_token", "t")
    monkeypatch.setattr(state.settings, "telegram_chat_id", "1")
    c.docs, c.telegram, c.media = docs, telegram, media
    return c


ITEM = {"id": "a1", "name": "A cat at night", "conditions": [sees("hall", "dark"), sees("kitchen", "cat", area=[7])], "lights": True}


def put(c, items, version, status=200):
    r = c.put("/v1/admin/combinations", json={"items": items, "version": version}, headers=ADMIN)
    assert r.status_code == status, r.text
    return r.json()


def says(c, device, tasks, photo=None):
    r = c.post(f"/v1/sentinel/seen?device={device}", headers=DEVICE, json={
        "tasks": {k: {"on": on, "seconds": 1} for k, on in tasks.items()}, "error": None, "photo": photo and base64.b64encode(photo).decode()})
    assert r.status_code == 200, r.text
    return r.json()


def test_from_the_dashboard_to_the_cameras_and_back(api):
    assert api.get("/v1/admin/combinations", headers=ADMIN).json()["items"] == []
    page = put(api, [ITEM], 0)
    assert page["version"] == 1 and page["items"][0]["holds"] == [None, None] and page["telegram"] is True
    assert api.docs["kitchen-cmd-watch"]["tasks"] == [{"key": "cat:1:7", "see": "cat", "count": 1, "area": [7]}]
    assert api.docs["hall-cmd-watch"]["deviceId"] == "hall" and api.docs["combinations"]["deviceId"] == ".gateway"

    assert says(api, "hall", {"dark:1:": True}) == {"photo": True}, "it has none"
    assert says(api, "hall", {"dark:1:": True}, jpeg()) == {"photo": False}
    says(api, "kitchen", {"cat:1:7": True}, jpeg("blue"))
    api.portal.call(api.app.state.combinations.check)
    [alert] = [d for d in api.docs.values() if d["type"] == "combination_alert"]
    assert alert["deviceId"] == "hall" and alert["image"] is True and alert["devices"] == ["hall", "kitchen"]
    stored = api.media / "hall/alerts"
    assert (stored / f"{alert['alert_id']}.jpg").exists() and Image.open(stored / f"{alert['alert_id']}.thumb.jpg").width == 320
    [(method, message)] = api.telegram
    assert method == "sendPhoto" and b"A cat at night" in message
    assert api.app.state.alarm_lights.active and api.docs["combinations-fired"]["fired"]["a1"]
    shown = alerts.alert_of(alert, "hall")
    assert (shown["kind"], shown["code"], shown["photo"]) == ("combined", "COMB0", True)
    assert shown["detail"] == "A cat at night: dark (hall) and cat in a part of the picture (kitchen)"
    assert api.get(f"/v1/admin/sentinel/alerts/{alert['alert_id']}/image?device=hall", headers=ADMIN).content.startswith(b"\xff\xd8")

    put(api, [{**ITEM, "on": False}], 1)
    assert api.docs["hall-cmd-watch"]["tasks"] == [] and api.docs["kitchen-cmd-watch"]["tasks"] == []
    assert put(api, [], 2)["items"] == []


def test_an_older_window_does_not_overwrite(api):
    put(api, [ITEM], 0)
    assert "another window" in put(api, [], 0, 409)["detail"]
    put(api, [ITEM, ITEM], 1, 422)
    many = [{**ITEM, "id": f"b{i}", "conditions": [sees("hall", s) for s in ("cat", "dog", "bird", "cup")[: 4 if i < 4 else 1]]} for i in range(4)]
    for i, m in enumerate(many):
        m["conditions"] = [{**k, "count": i + 1} for k in m["conditions"]]
    assert "too much for its Pi" in put(api, many, 1, 422)["detail"]


def test_who_may_report_and_what(api):
    url, body = "/v1/sentinel/seen?device=hall", {"tasks": {}, "error": None}
    assert api.post(url, json=body).status_code == 401
    assert api.post(url, json={**body, "photo": "%%%"}, headers=DEVICE).status_code == 422
    assert api.post(url, json={**body, "photo": base64.b64encode(b"<html>").decode()}, headers=DEVICE).status_code == 415
    put(api, [], 0)
    assert says(api, "hall", {"cat:1:": True}, jpeg()) == {"photo": False} and not api.app.state.combinations.cameras, "nobody asked it"
