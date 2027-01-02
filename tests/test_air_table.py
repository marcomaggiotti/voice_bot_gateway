"""The readings as a table with statistics."""

import time
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.tools import air_table
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, sentinel_app  # noqa: F401 (fixture)

UTC, ZURICH = ZoneInfo("UTC"), ZoneInfo("Europe/Zurich")


def reading(ts, pm10, **more):
    return {"ts": ts, "pm25": 1.0, "pm10": pm10, **more}


def test_the_numbers_of_a_row():
    rows = [reading(900 + i * 60, v) for i, v in enumerate((2, 4, 4, 10))] + [reading(1800, 7, pm10_max=9), {"ts": 1860, "pm25": 1, "pm10": None}]
    first, second = air_table.table(rows, 15, UTC)
    assert (first["ts"], first["n"], second["ts"], second["n"]) == (900, 4, 1800, 1), "a reading without a value does not count"
    assert first["pm10"] == {"mean": 5, "min": 2, "max": 10, "median": 4, "p95": 9.1, "sd": 3.46}
    assert second["pm10"] == {"mean": 7, "min": 7, "max": 9, "median": 7, "p95": 7, "sd": None}
    assert [r["ts"] for r in air_table.table(rows, 0, UTC)] == [900, 960, 1020, 1080, 1800]


def test_a_day_is_one_of_the_user():
    at = lambda *when: int(datetime(*when, tzinfo=ZURICH).timestamp())  # noqa: E731
    rows = [reading(at(2026, 10, 24, 23, 59), 1), reading(at(2026, 10, 25, 0, 1), 2), reading(at(2026, 10, 25, 23, 59), 4)]  # 25 hours long
    assert [(r["ts"], r["n"]) for r in air_table.table(rows, 1440, ZURICH)] == [(at(2026, 10, 24), 1), (at(2026, 10, 25), 2)]


def test_too_many_rows():
    with pytest.raises(air_table.TooMany):
        air_table.table([reading(i, 1) for i in range(air_table.MOST + 1)], 0, UTC)


def test_the_address(sentinel_app):  # noqa: F811
    c, cosmos, _ = sentinel_app
    now = int(time.time())
    for i in range(5):
        cosmos.docs[f"r{i}"] = {"id": f"r{i}", "type": "air", "ts": now - 600 + i * 60, "pm25": 5, "pm10": 10 + i}
    url = "/v1/admin/air/table"
    assert c.get(url).status_code == 401
    assert sum(r["n"] for r in c.get(url, params={"step": 5}, headers=ADMIN).json()["rows"]) == 5
    page = c.get(url, params={"step": 0, "start": now - 541, "end": now - 479}, headers=ADMIN).json()
    assert [r["pm10"]["mean"] for r in page["rows"]] == [11, 12]
    assert c.get(url, params={"step": 7}, headers=ADMIN).status_code == 422
    assert c.get(url, params={"tz": "x"}, headers=ADMIN).status_code == 422
