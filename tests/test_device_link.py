"""Changes that the dashboard makes on a device, which has to ask for them."""

import asyncio
import threading
import time

import pytest

from app.tools import device_link
from app.tools.device_link import Declined, DeviceLink, NoAnswer, NotConnected
from tests.test_device_views import AGENTS
from tests.test_devices import home  # noqa: F401 (fixture)
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN

BOT = {"X-API-Key": "secret"}
VOLUME = ("PUT", "/api/audio", {"master_volume": 40})


def played(scenario):
    """Runs it, and fails when it takes longer than nothing should."""
    async def bounded():
        await asyncio.wait_for(scenario(), 10)
    asyncio.run(bounded())


async def asking(link, name="drago", wait=5.0, **more):
    task = asyncio.create_task(link.ask(name, wait, **more))
    await asyncio.sleep(0.01)
    return task


# ---------------------------------------------------------------- one change


def test_a_change_goes_out_at_once_and_its_result_comes_back():
    async def scenario():
        link = DeviceLink()
        poll = await asking(link)
        clicked = asyncio.create_task(link.change("drago", *VOLUME))
        answer = await poll
        assert answer["change"] == {"id": answer["seq"], "method": "PUT", "path": "/api/audio", "body": {"master_volume": 40}}
        assert answer["view"] is False
        await asyncio.sleep(0.01)
        assert not clicked.done(), "the device is busy with it"
        link.done("drago", answer["change"]["id"], None)
        poll = await asking(link)
        assert await clicked is None and not poll.done()
        refused = asyncio.create_task(link.change("drago", *VOLUME))
        number = (await poll)["change"]["id"]
        assert number > answer["seq"]
        link.done("drago", number, "Volume must be a number from 0 to 30.")
        with pytest.raises(Declined, match="from 0 to 30"):
            await refused
    played(scenario)


def test_nothing_is_changed_on_a_device_that_does_not_ask(monkeypatch):
    now = [1000.0]

    async def scenario():
        link = DeviceLink(lambda: now[0])
        with pytest.raises(NotConnected):
            await link.change("drago", *VOLUME)
        assert (await link.ask("drago", 0)) == {"seq": 0, "change": None, "view": False}
        assert link.connected("drago"), "it asks again at once, or is busy with a change"
        now[0] += device_link.AWAY_SECONDS + 1
        assert not link.connected("drago")
        with pytest.raises(NotConnected):
            await link.change("drago", *VOLUME)

        monkeypatch.setattr(device_link, "ANSWER_SECONDS", 0.05)
        assert (await link.ask("drago", 0))["change"] is None
        with pytest.raises(NotConnected):  # it did not come back
            await link.change("drago", *VOLUME)
        assert (await link.ask("drago", 0))["change"] is None, "and does not get it long after the click"
    played(scenario)


def test_a_device_that_does_not_say_what_came_of_it(monkeypatch):
    monkeypatch.setattr(device_link, "ANSWER_SECONDS", 0.05)

    async def scenario():
        link = DeviceLink()
        poll = await asking(link)
        with pytest.raises(NoAnswer):
            await link.change("drago", *VOLUME)
        number = (await poll)["change"]["id"]
        assert (await link.ask("drago", 0))["change"] is None, "at most once"
        link.done("drago", number, None)  # too late, and no harm
        link.done("drago", 12, None)
        link.done("nobody", 12, None)
        link.view_arrived("nobody")
    played(scenario)


# ---------------------------------------------------------------- several requests


def test_only_the_newest_request_of_a_device_gets_a_change():
    async def scenario():
        link = DeviceLink()
        before = await asking(link)  # the program started again while this one was open
        now = await asking(link)
        assert (await before)["change"] is None and not now.done() and link.connected("drago")
        clicked = asyncio.create_task(link.change("drago", *VOLUME))
        change = (await now)["change"]
        link.done("drago", change["id"], None)
        await clicked
    played(scenario)


def test_a_device_that_hung_up_gets_it_with_its_next_request():
    async def scenario():
        async def gone():
            return True

        link = DeviceLink()
        broken = await asking(link, gone=gone)
        clicked = asyncio.create_task(link.change("drago", *VOLUME))
        assert (await broken)["change"] is None
        link.done("drago", (await link.ask("drago", 1))["change"]["id"], None)
        await clicked
    played(scenario)


def test_changes_are_made_one_after_the_other():
    async def scenario():
        link = DeviceLink()
        await link.ask("drago", 0)
        clicks = [asyncio.create_task(link.change("drago", "PUT", "/api/audio", {"master_volume": v})) for v in range(device_link.MAX_WAITING)]
        await asyncio.sleep(0.01)
        with pytest.raises(Declined, match="has not made yet"):
            await link.change("drago", *VOLUME)
        for v in range(device_link.MAX_WAITING):
            change = (await link.ask("drago", 0))["change"]
            assert change["body"] == {"master_volume": v}
            link.done("drago", change["id"], None)
        await asyncio.gather(*clicks)
        assert link.devices["drago"].changes == []
    played(scenario)


def test_devices_do_not_get_each_others_changes():
    async def scenario():
        link = DeviceLink()
        kitchen, drago = await asking(link, "kitchen", 0.1), await asking(link)
        clicked = asyncio.create_task(link.change("drago", *VOLUME))
        link.done("drago", (await drago)["change"]["id"], None)
        await clicked
        assert (await kitchen)["change"] is None
        for i in range(30):
            await link.ask(f"pi{i}", 0)
        assert len(link.devices) == device_link.MAX_DEVICES and "pi29" in link.devices
    played(scenario)


# ---------------------------------------------------------------- a copy of the pages


def test_a_copy_of_the_pages_is_asked_for_once(monkeypatch):
    monkeypatch.setattr(device_link, "VIEW_SECONDS", 0.1)

    async def scenario():
        link = DeviceLink()
        await link.fresh_view("drago")  # not connected: no waiting
        poll = await asking(link)
        looks = [asyncio.create_task(link.fresh_view("drago")) for _ in range(2)]
        assert await poll == {"seq": 0, "change": None, "view": True}
        poll = await asking(link)
        assert not poll.done() and not looks[0].done()
        link.view_arrived("drago")
        await asyncio.gather(*looks)
        assert not poll.done() and link.devices["drago"].views == []
        started = time.monotonic()
        await link.fresh_view("drago")  # it does not send one
        assert (await poll)["view"] is True and 0.05 < time.monotonic() - started < 2
    played(scenario)


# ---------------------------------------------------------------- over HTTP


def put(c, body, wait=0, name="drago", headers=BOT):
    return c.put(f"/v1/devices/{name}/changes?wait={wait}", json=body, headers=headers)


def change(c, body={"method": "PUT", "path": "/api/audio", "body": {"master_volume": 40}}, name="drago", headers=ADMIN):  # noqa: B006
    r = c.post(f"/v1/admin/devices/{name}/changes", json=body, headers=headers)
    return r.status_code, r.json().get("detail")


def device(c, *answers):
    """A device that asks, makes a change and says what came of it, for each of `answers`."""
    got = []

    def run():
        body = {}
        for error in answers:
            answer = put(c, body, wait=5).json()
            got.append(answer["change"])
            body = {"done": {"id": answer["change"]["id"], "error": error}, "view": AGENTS}
        put(c, body)

    thread = threading.Thread(target=run)
    thread.start()
    return thread, got


def test_a_click_on_the_dashboard_reaches_the_device(home):  # noqa: F811
    c, backend, now = home
    assert change(c) == (409, "drago is not connected right now, so nothing was changed.")
    assert put(c, {}).json() == {"seq": 0, "change": None, "view": False}
    thread, got = device(c, None, "Volume must be a number from 0 to 30.")
    assert change(c) == (200, None)
    assert change(c) == (409, "Volume must be a number from 0 to 30.")
    thread.join(timeout=10)
    assert [g["body"] for g in got] == [{"master_volume": 40}] * 2
    shown = c.get("/v1/admin/devices/drago/view", headers=ADMIN).json()
    assert shown["connected"] is True and shown["views"][0]["pages"] == AGENTS["pages"]
    assert len(backend.written("device_view-drago")) == 1, "not every copy has to outlast a restart"
    now[0] += 300
    put(c, {"view": AGENTS})
    assert len(backend.written("device_view-drago")) == 2


def test_a_page_that_is_opened_gets_a_fresh_copy(home):  # noqa: F811
    c, _, now = home
    put(c, {"view": AGENTS})
    now[0] += 200

    def run():
        assert put(c, {}, wait=5).json()["view"] is True
        put(c, {"view": AGENTS})

    thread = threading.Thread(target=run)
    thread.start()
    time.sleep(0.1)
    assert c.get("/v1/admin/devices/drago/view", headers=ADMIN).json()["views"][0]["ts"] == now[0] - 200
    assert c.get("/v1/admin/devices/drago/view?fresh=true", headers=ADMIN).json()["views"][0]["ts"] == now[0]
    thread.join(timeout=10)


def test_who_may_ask_and_what(home):  # noqa: F811
    c, *_ = home
    assert put(c, {}, headers={}).status_code == 401 and change(c, headers={})[0] == 401
    assert put(c, {}, wait=31).status_code == 422 and put(c, {}, name="a%23b").status_code == 422
    for bad in ({"method": "GET", "path": "/api/x"}, {"method": "PUT", "path": "//elsewhere.example"}, {"method": "PUT", "path": "api/x"},
                {"method": "PUT", "path": "/api/x", "body": {"a": [1]}}, {"method": "PUT", "path": "/api/x", "body": [1]}, {"path": "/api/x"}):
        assert change(c, bad)[0] == 422, bad
