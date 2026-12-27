"""The pages that the devices describe themselves, on their way to the dashboard."""

import pytest

from app import devicekit
from tests.test_devices import HEALTH, NOW, WORKING, home, listing, pi, report, restart  # noqa: F401 (home: fixture)
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN

AGENTS = devicekit.snapshot(
    devicekit.menu("drago", [{"id": "agents", "title": "Agents", "icon": "pi", "share": True}]),
    lambda name: devicekit.page([devicekit.agents([{"name": "Speaker", "state": "running"}], "Drago", share=True)]), port=8080)


def send(c, view, name="drago"):
    r = c.put(f"/v1/devices/{name}/status", json={"health": HEALTH, "agents": WORKING, "view": view}, headers=ADMIN)
    assert r.json() == {"ok": True}, "whatever is wrong with the view, the status counts"


def views(c, name="drago", status=200):
    r = c.get(f"/v1/admin/devices/{name}/view", headers=ADMIN)
    assert r.status_code == status, r.text
    return r.json()["views"] if status == 200 else r.json()["detail"]


def sentinel(name, view, ts=NOW - 100):
    return {"id": f"{name}-view", "deviceId": name, "type": "device_view", "ts": ts, "_ts": ts + 1, "time": "x", "view": view}


def test_the_assistant_sends_its_pages_along(home):  # noqa: F811
    c, backend, now = home
    send(c, AGENTS)
    now[0] += 60
    report(c, "drago")  # most reports come without them
    shown = views(c)
    assert [(v["software"], v["ts"], v["title"], v["port"]) for v in shown] == [("assistant", NOW, "drago", 8080)]
    assert shown[0]["pages"] == AGENTS["pages"] and shown[0]["pages"][0]["cards"][0]["items"][0]["title"] == "Speaker"
    assert len(backend.written("device_view-drago")) == 1
    assert "view" not in backend.docs["device-drago"], "every look at the list reads that one"
    assert list(listing(c)[1]) == ["drago"] and "view" not in listing(c)[1]["drago"]
    restart(c, now)
    assert views(c) == shown, "a restart of the gateway does not lose them"


@pytest.mark.parametrize("bad", [[], "x", 3, {"title": "x"}, {"title": "x", "pages": 1},
                                 {"title": "x", "pages": [{"id": "a", "title": "A", "icon": "pi", "cards": [
                                     {"kind": "card", "title": "Long", "text": "x" * 2000}] * 40}]}])
def test_pages_that_cannot_be_used_cost_nothing_else(home, bad):  # noqa: F811
    c, backend, now = home
    send(c, AGENTS)
    now[0] += 300
    send(c, bad)
    assert listing(c)[1]["drago"]["online"]
    assert [v["ts"] for v in views(c)] == [NOW], "the last good ones stay"


def test_a_sentinel_writes_them_to_cosmos_db(home):  # noqa: F811
    c, backend, _ = home
    backend.docs["hall_pi-status"] = pi("hall_pi", NOW - 20)
    assert views(c, "hall_pi") == []
    backend.docs["hall_pi-view"] = sentinel("hall_pi", {"title": "hall_pi", "secret": 1, "port": 8080, "pages": [
        {"id": "alerts", "title": "Alerts", "icon": "alert", "cards": [
            {"kind": "facts", "title": "Alarm", "items": [{"label": "PM2.5", "value": 60}], "links": [{"text": "x", "href": "javascript:alert(1)"}]},
            {"kind": "hologram", "title": "From a newer kit"}, "nonsense"]}, {"title": "no id"}]})
    [view] = views(c, "hall_pi")
    assert view == {"software": "sentinel", "ts": NOW - 99, "title": "hall_pi", "port": 8080, "pages": [
        {"id": "alerts", "title": "Alerts", "icon": "alert", "cards": [
            {"kind": "facts", "title": "Alarm", "items": [{"label": "PM2.5", "value": 60}], "links": [{"text": "x"}]},
            {"kind": "newer", "title": "From a newer kit"}]}]}, "only what the kit knows"
    assert "hall_pi-view" not in listing(c)[1], "and it is no device"


def test_both_programs_on_one_device(home):  # noqa: F811
    c, backend, _ = home
    backend.docs["drago-view"] = sentinel("drago", {"title": "drago", "port": 8090, "pages": []})
    send(c, AGENTS)
    assert [(v["software"], v["port"]) for v in views(c)] == [("sentinel", 8090), ("assistant", 8080)]


def test_a_removed_device_takes_them_along(home):  # noqa: F811
    c, backend, now = home
    send(c, AGENTS)
    now[0] += 3600
    listing(c)
    assert c.delete("/v1/admin/devices/drago", headers=ADMIN).status_code == 200
    assert "drago" not in c.app.state.devices.views.latest


def test_who_may_see_them(home):  # noqa: F811
    c, backend, _ = home
    assert c.get("/v1/admin/devices/drago/view").status_code == 401
    assert views(c, "a%23b", status=422) == "not a device name"
    backend.up = False
    assert "Cosmos DB" in views(c, status=502)
