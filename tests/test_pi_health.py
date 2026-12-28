"""How a Raspberry Pi did over time, and when it was not connected (app/tools/pi_health.py)."""

import httpx
import pytest

from app.devicekit import pi
from app.main import DeviceHealth, PiPeriod
from app.tools import pi_health
from tests.test_device_choice import ATTIC, HOME, two_pis  # noqa: F401 (fixture)
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN

NOW = 1_790_000_100  # a multiple of 300
DAY = 86400


def period(ts, boot="aaaa1111", **more):
    return {"id": f"p{ts}{boot}", "type": "pi_health", "ts": ts, "temperature": 50.0, "temperature_max": 52.0, "cpu": 10, "cpu_max": 40, "memory": 30,
            "disk_free": 79, "wifi_dbm": -50, "weak_power": 0.0, "slowed": 0.0, "offline": 0.0, "offline_home": 0.0, "lost": 0, "boot_id": boot, **more}


def run(start, end, boot="aaaa1111", **more):
    return [period(ts, boot, **more) for ts in range(start, end, 300)]


@pytest.fixture
def pis(two_pis, monkeypatch):  # noqa: F811
    c, cosmos, _ = two_pis
    clock = [NOW]
    monkeypatch.setattr(c.app.state.pi_health, "clock", lambda: clock[0])

    def look(name=ATTIC, hours=24):
        clock[0] += 61  # past the cache
        r = c.get(f"/v1/admin/devices/{name}/health", params={"hours": hours}, headers=ADMIN)
        assert r.status_code == 200, r.text
        return r.json()

    def put(*docs, name=ATTIC):
        cosmos[name].update({d["id"]: d for d in docs})

    return c, look, put, cosmos, clock


# ---------------------------------------------------------------- when it was not connected


def states(rows, until=NOW):
    return [(g["state"], g["from"] - NOW, g["to"] and g["to"] - NOW, round(g["minutes"], 1), g["times"]) for g in pi_health.interruptions(rows, until)]


def test_a_pi_that_was_always_connected():
    assert states(run(NOW - 3600, NOW)) == [] and states([]) == []
    assert states(run(NOW - 3600, NOW - 900)) == [], "what is a little late still comes"


def test_why_it_was_not_connected():
    rows = [*run(NOW - 9000, NOW - 7200), period(NOW - 7200, offline=2.0, lost=1), period(NOW - 6900, offline=5.0), period(NOW - 6600, offline=1.0),
            *run(NOW - 6300, NOW - 6000), *run(NOW - 5400, NOW - 5100), *run(NOW - 4800, NOW - 4500, "bbbb2222"),
            period(NOW - 4500, "bbbb2222", offline=4.0, offline_home=3.0, lost=3), *run(NOW - 4200, NOW - 3600, "bbbb2222")]
    assert states(rows) == [
        ("internet", -7200, -6300, 8.0, 1), ("stopped", -6000, -5400, 10.0, 1), ("off", -5100, -4800, 5.0, 1),
        ("home", -4500, -4200, 4.0, 3), ("silent", -3600, None, 60.0, 1)]


def test_no_connection_after_a_power_cut_is_one_interruption():
    """The Pi starts faster than the router."""
    rows = [*run(NOW - 3000, NOW - 2400), period(NOW - 1800, "bbbb2222", offline=3.0, offline_home=3.0), *run(NOW - 1500, NOW, "bbbb2222")]
    assert states(rows) == [("off", -2400, -1800, 10.0, 1), ("home", -1800, -1500, 3.0, 0)]
    rows[2]["lost"] = 1
    assert states(rows)[1][-1] == 1, "it was there for a moment, and went"


def test_a_restart_within_five_minutes(pis):
    _, look, put, *_ = pis
    put(*run(NOW - 1800, NOW - 900), *run(NOW - 1200, NOW, "bbbb2222"))
    seen = look()["connection"]
    assert (seen["times"], seen["restarts"], seen["online_percent"]) == (0, 1, 100.0)
    assert round(sum(b["online"] for b in seen["bars"]), 1) == 30.0, "five minutes count once"


# ---------------------------------------------------------------- the endpoint


def test_the_last_day_of_a_pi(pis):
    c, look, put, *_ = pis
    assert c.get(f"/v1/admin/devices/{ATTIC}/health").status_code == 401
    put(*run(NOW - 2 * DAY, NOW - 7200), period(NOW - 7200, offline=5.0, lost=1, temperature=61.0, temperature_max=71.5, weak_power=2.0, slowed=1.0),
        *run(NOW - 6900, NOW - 3600), *run(NOW - 1800, NOW, "bbbb2222", temperature=None, temperature_max=None, wifi_dbm=None))
    d = look()
    assert (d["device_id"], d["hours"], d["until"] - d["since"], d["recorded_since"] - d["since"]) == (ATTIC, 24, DAY, 239)
    assert d["summary"]["temperature"]["max"] == 71.5 and d["summary"]["cpu"] == {"avg": 10, "min": 10, "max": 40}
    assert d["weak_power_minutes"] == 2.0 and d["slowed_minutes"] == 1.0
    worst = max((p for p in d["points"] if p["temperature_max"]), key=lambda p: p["temperature_max"])
    assert (worst["ts"], worst["temperature"], worst["cpu_max"], worst["wifi_dbm"]) == (NOW - 7200, 61.0, 40, -50)
    assert d["points"][-1]["temperature"] is None and d["points"][-1]["memory"] == 30
    link = d["connection"]
    assert (link["times"], link["offline_minutes"], link["off_minutes"], link["restarts"]) == (2, 5.0, 30.0, 1)
    assert link["online_percent"] == round(100 - 100 * 35 / 1440, 1)
    assert [(g["state"], g["from"]) for g in link["interruptions"]] == [("off", NOW - 3600), ("internet", NOW - 7200)], "the newest first"
    bars = {b["ts"]: b for b in link["bars"]}
    assert len(bars) in (48, 49) and {b["ts"] % 1800 for b in link["bars"]} == {0}
    assert bars[(NOW - 7200) // 1800 * 1800]["offline"] == 5.0
    assert round(sum(b["off"] for b in link["bars"]), 1) == 30.0 and all(b["online"] + b["offline"] + b["off"] <= 30.1 for b in link["bars"])


def test_a_month_has_as_many_bars_as_fit(pis):
    _, look, put, *_ = pis
    put(*run(NOW - 3 * DAY, NOW, offline=1.0, lost=1))
    month = look(hours=720)
    assert len(month["connection"]["bars"]) in (90, 91) and len(month["points"]) <= 360
    known = [b for b in month["connection"]["bars"] if b["online"]]
    assert len(known) in (9, 10) and known[1]["offline"] == 96.0 and known[1]["online"] == 384.0
    assert month["recorded_since"] == NOW - 3 * DAY and month["connection"]["online_percent"] == pytest.approx(80.0, abs=0.2)
    assert month["connection"]["times"] == 3 * 288 and len(month["connection"]["interruptions"]) == 1


def test_an_interruption_that_began_before(pis):
    _, look, put, *_ = pis
    put(*run(NOW - 3 * DAY, NOW - 2 * DAY), *run(NOW - 3600, NOW, "bbbb2222"))
    link = look()["connection"]
    assert [(g["state"], round(g["minutes"])) for g in link["interruptions"]] == [("off", 23 * 60 - 1)]
    assert link["restarts"] == 1 and link["online_percent"] == pytest.approx(100 / 24, abs=0.2)


def test_a_pi_that_has_been_silent_for_the_whole_time(pis):
    _, look, put, *_ = pis
    put(*run(NOW - 3 * DAY, NOW - 2 * DAY))
    d = look()
    assert d["recorded_since"] == d["since"] and d["points"] == []
    assert d["connection"]["online_percent"] == 0 and d["connection"]["interruptions"] == [
        {"from": d["since"], "to": None, "minutes": 1440.0, "times": 1, "state": "silent"}]


def test_before_the_first_record_there_is_what_the_gateway_noticed(pis):
    _, look, put, cosmos, _ = pis

    def outage(start, end, cause=None, **more):
        return {"id": f"o{start}", "type": "pi_outage", "ts": start, "start": start, "end": end, "active": end is None, "cause": cause, "parts": None, **more}

    assert look()["connection"] == {**look()["connection"], "times": 0, "restarts": None, "online_percent": None, "interruptions": []}
    put(outage(NOW - 30000, NOW - 27000, "restarted"), outage(NOW - 20000, NOW - 19400, "connection"),
        outage(NOW - 15000, NOW - 14000, parts={"camera": "no camera found"}), outage(NOW - 4000, None))
    d = look()
    assert d["recorded_since"] is None and d["connection"]["online_percent"] is None
    assert [(g["state"], round(g["minutes"])) for g in d["connection"]["interruptions"]] == [("silent", 70), ("connection", 10), ("off", 50)]
    assert d["connection"]["interruptions"][0]["to"] is None, "it goes on"
    assert (d["connection"]["offline_minutes"], d["connection"]["times"]) == (10.0, 3)
    put(*run(NOW - 3600, NOW))
    d = look()
    assert d["recorded_since"] == NOW - 3600 and d["connection"]["online_percent"] == 100.0
    assert [(g["state"], g["to"] - NOW) for g in d["connection"]["interruptions"]] == [("silent", -3600), ("connection", -19400), ("off", -27000)]


def test_only_a_device_name(pis):
    c, look, *_ = pis
    assert c.get("/v1/admin/devices/a%3Fb/health", headers=ADMIN).status_code == 422
    assert c.get(f"/v1/admin/devices/{ATTIC}/health", params={"hours": 745}, headers=ADMIN).status_code == 422
    assert look("Pi im Büro")["connection"]["times"] == 0


# ---------------------------------------------------------------- what a voice assistant sends


def sent(ts, **more):
    return {k: v for k, v in pi.summary("anyone", ts, [{"seconds": 60, "temperature": 50.1, "boot_id": "cccc3333", "missing": None, "lost": False}]).items()} | more


def test_the_history_comes_with_the_status(pis):
    c, look, _, cosmos, clock = pis
    c.app.state.devices.clock = lambda: clock[0]
    periods = [sent(NOW - 600), sent(NOW - 300, temperature=51.0)]

    def report(history, **more):
        return c.put("/v1/devices/drago/status", json={"health": {}, "agents": [], "history": history, **more}, headers=ADMIN)

    assert report(periods).json() == {"ok": True, "history": 2}
    kept = cosmos["drago"][f"drago-pi_health-{NOW - 300}-cccc3333"]
    assert kept["type"] == "pi_health" and kept["temperature"] == 51.0 and kept["deviceId"] == "drago"
    assert [p["temperature"] for p in look("drago")["points"]] == [50.1, 51.0]
    assert report([sent(NOW)]).json()["history"] == 1 and look("drago")["points"][-1]["ts"] == NOW
    cosmos.partition("drago").read_only = True
    assert report([sent(NOW + 300)]).json() == {"ok": True, "history": 0}, "it keeps them, and sends them again"
    for wrong in (sent(NOW + 1), sent(NOW, temperature="hot"), sent(NOW, boot_id="x/y"), {"ts": NOW}):
        assert report([wrong]).status_code == 422, wrong
    assert report([sent(NOW + 300 * i) for i in range(51)]).status_code == 422


def test_without_cosmos_db_nothing_can_be_kept(client):  # noqa: F811
    r = client.put("/v1/devices/drago/status", json={"health": {}, "history": [sent(NOW)]}, headers=ADMIN)
    assert r.json() == {"ok": True, "history": 0}
    assert client.get("/v1/admin/devices/drago/health", headers=ADMIN).status_code == 503


def test_the_gateway_takes_all_that_a_pi_knows():
    look = pi.Watch(pi.Pi("/nowhere", "/nowhere")).look()
    assert set(look) - {"seconds"} <= set(DeviceHealth.model_fields)
    made = pi.summary("attic", NOW, [look])
    assert set(made) - {"id", "deviceId", "type", "time", "period"} == set(PiPeriod.model_fields)
    stored = {name.removeprefix("c.") for name in pi_health.PiHealth.fields.split(", ")}
    assert stored == set(PiPeriod.model_fields) - {"samples"}
