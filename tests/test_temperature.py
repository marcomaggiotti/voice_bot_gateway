"""The readings of a sentinel's temperature sensor."""

import time

from tests.test_device_choice import ATTIC, two_pis  # noqa: F401 (fixture)
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN

URL = "/v1/admin/temperature"


def reading(ts, temperature, **more):
    return {"id": f"t{ts}", "type": "temperature", "ts": ts, "temperature": temperature, "temperature_min": temperature - 0.5,
            "temperature_max": temperature + 0.5, **more}


def test_the_temperature_of_the_chosen_device(two_pis, monkeypatch):  # noqa: F811
    c, cosmos, _ = two_pis
    now = 1_790_000_000 // 1800 * 1800 + 600  # both readings are in the same half hour, whenever the test runs
    monkeypatch.setattr(c.app.state.temperatures, "clock", lambda: now)
    rows = [reading(now - 600, 0.5, humidity=40, sensor="bme280"), reading(now - 300, 2.5, humidity=50),
            reading(now - 90000, 30), {"id": "bad", "type": "temperature", "ts": now, "temperature": None}]
    cosmos[ATTIC].update({r["id"]: r for r in rows})
    assert c.get(URL).status_code == 401
    r = c.get(URL, params={"device": ATTIC, "hours": 24}, headers=ADMIN).json()
    assert r["device_id"] == ATTIC and r["latest"]["temperature"] == 2.5
    assert r["summary"] == {"temperature": {"avg": 1.5, "min": 0.0, "max": 3.0}, "humidity": {"avg": 45, "min": 40, "max": 50},
                            "pressure": None}
    assert [(p["temperature"], p["humidity"], p["pressure"]) for p in r["points"]] == [(0.5, 40, None), (2.5, 50, None)]
    week = c.get(URL, params={"device": ATTIC, "hours": 168}, headers=ADMIN).json()
    assert week["summary"]["temperature"]["max"] == 30.5 and len(week["points"]) == 2, "averages of half an hour"
    assert c.get(URL, headers=ADMIN).json()["latest"] is None, "the other Pi has no sensor"


def test_the_readings_are_read_again_after_a_minute(two_pis, monkeypatch):  # noqa: F811
    c, cosmos, _ = two_pis
    clock = [time.time()]
    monkeypatch.setattr(c.app.state.temperatures, "clock", lambda: clock[0])

    def latest():
        latest = c.get(URL, params={"device": ATTIC}, headers=ADMIN).json()["latest"]
        return latest and latest["temperature"]

    assert latest() is None
    cosmos[ATTIC]["t"] = reading(int(clock[0]), 21)
    assert latest() is None
    clock[0] += 61
    assert latest() == 21
