"""Alarm lights: the Pi reports a movement, the gateway decides, LED strips ask by long polling."""

from __future__ import annotations

import asyncio
import threading
import time

import pytest

from app.tools import alarm_lights
from tests.test_gateway import client  # noqa: F401  (fixture)

BOT = {"X-API-Key": "secret"}
ADMIN = {"X-API-Key": "admin"}
DEVICE = {"X-Device-Key": "pi-key"}


class Clock:
    def __init__(self, t=1_765_667_000.0):
        self.t = t

    def __call__(self):
        return self.t


def test_trigger_extends_and_expires():
    clock = Clock()
    lights = alarm_lights.AlarmLights(clock)
    assert lights.view()["alarm"] is None and lights.view()["last"] is None
    seq = lights.seq
    view = lights.trigger(180, "motion-20261213-231503")
    assert view["seq"] == seq + 1
    alarm = view["alarm"]
    assert alarm["colors"] == [[255, 255, 255], [255, 0, 0]] and alarm["flash"] == 0.5
    assert alarm["seconds_left"] == 180 and alarm["alert_id"] == "motion-20261213-231503"
    assert alarm["source"] == "sentinel"
    started = alarm["started"]

    clock.t += 100
    alarm = lights.trigger(180, "motion-20261213-231643")["alarm"]
    assert alarm["seconds_left"] == 180 and alarm["started"] == started  # one alarm, kept going
    clock.t += 10
    assert lights.trigger(30)["alarm"]["seconds_left"] == 170  # never shortened

    clock.t += 171
    view = lights.view()
    assert view["alarm"] is None
    assert view["last"]["started"] == started and view["last"]["ended"]


def test_stop_and_limits():
    clock = Clock()
    lights = alarm_lights.AlarmLights(clock)
    lights.trigger(10 ** 6)
    assert lights.view()["alarm"]["seconds_left"] == alarm_lights.MAX_SECONDS
    view = lights.stop("dashboard")
    assert view["alarm"] is None and view["last"]["stopped_by"] == "dashboard"
    clock.t += 5
    assert lights.trigger(60, source="dashboard")["alarm"]["started"] == alarm_lights._iso(clock.t)


def test_strips_checking_in():
    clock = Clock()
    lights = alarm_lights.AlarmLights(clock)
    lights.check_in("drago")
    clock.t += 60
    lights.check_in("kitchen")
    clock.t += 40
    strips = lights.view()["strips"]
    assert [s["name"] for s in strips] == ["kitchen", "drago"]
    assert [s["away"] for s in strips] == [False, True]


def test_wait_answers_at_once_on_a_new_seq_and_on_a_change():
    async def scenario():
        lights = alarm_lights.AlarmLights()
        start = time.monotonic()
        assert (await lights.wait(None, 5))["seq"] == lights.seq  # first ask: no waiting
        assert (await lights.wait(lights.seq - 7, 5))["seq"] == lights.seq  # gateway restarted
        assert time.monotonic() - start < 0.5
        timed_out = await lights.wait(lights.seq, 0.2)
        assert timed_out["seq"] == lights.seq and timed_out["alarm"] is None

        async def later():
            await asyncio.sleep(0.2)
            lights.trigger(60, "motion-20261213-231503")

        task = asyncio.create_task(later())
        start = time.monotonic()
        woken = await lights.wait(lights.seq, 10)
        await task
        assert woken["alarm"]["alert_id"] == "motion-20261213-231503"
        assert time.monotonic() - start < 2

    asyncio.run(scenario())


@pytest.fixture
def lights_app(client, monkeypatch):  # noqa: F811
    s = client.app.state.settings
    monkeypatch.setattr(s, "sentinel_device_key", "pi-key")
    monkeypatch.setattr(s, "admin_api_key", "admin")
    client.app.state.alarm_lights = alarm_lights.AlarmLights()
    return client


JPEG = b"\xff\xd8\xff" + b"x" * 50
MOVEMENT = "motion-20261213-231503"


def report(c, alert_id=MOVEMENT, seen_at=None, mode="night", variant="full", **headers):
    return c.put(f"/v1/sentinel/alerts/{alert_id}/image?variant={variant}", content=JPEG, headers={
        **DEVICE, "X-Event-Time": str(time.time() if seen_at is None else seen_at), "X-Camera-Mode": mode, **headers})


def alarm(c):
    return c.get("/v1/lights", headers=BOT).json()["alarm"]


def test_a_reported_movement_makes_the_gateway_start_the_alarm(lights_app):
    c = lights_app
    report(c, variant="thumb")
    assert alarm(c) is None
    report(c)  # the photo storage is not set up in this app: the alarm starts all the same
    started = alarm(c)
    assert started["alert_id"] == MOVEMENT and started["source"] == "sentinel"
    assert started["colors"] == [[255, 255, 255], [255, 0, 0]] and 175 < started["seconds_left"] <= 180

    c.post("/v1/admin/lights", json={"alarm": False}, headers=ADMIN)
    report(c)  # the Pi retries the upload
    assert alarm(c) is None, "a retry does not restart an alarm stopped by hand"
    report(c, "pm-pm25-1765667000")
    report(c, "motion-20261213-231600", seen_at=time.time() - 121)
    assert alarm(c) is None, "neither an air alarm nor a late report starts it"
    c.put("/v1/sentinel/alerts/motion-20261213-231700/image", content=JPEG, headers=DEVICE)
    assert alarm(c) is None, "a photo without the time of the movement is only a photo"


def test_the_pi_cannot_command_or_read_the_lights(lights_app):
    c = lights_app
    assert c.post("/v1/sentinel/lights", json={"seconds": 60}, headers=DEVICE).status_code in (404, 405)
    assert c.post("/v1/admin/lights", json={"seconds": 60}, headers=DEVICE).status_code == 401
    assert c.get("/v1/lights", headers=DEVICE).status_code == 401
    assert c.put(f"/v1/sentinel/alerts/{MOVEMENT}/image", content=JPEG,
                 headers={"X-Device-Key": "wrong", "X-Event-Time": str(time.time())}).status_code == 401
    assert alarm(c) is None


def test_the_settings_decide():
    clock = Clock()
    lights = alarm_lights.AlarmLights(clock)
    on = alarm_lights.DEFAULTS
    assert lights.movement("m1", clock(), "day", {**on, "lights_on_motion": False}) == "turned off in the settings"
    assert lights.movement("m2", clock(), "day", {**on, "lights_only_at_night": True}) == "daytime"
    assert lights.view()["alarm"] is None
    assert lights.movement("m3", clock(), "night", {**on, "lights_only_at_night": True, "lights_seconds": 60}) == "on"
    assert lights.view()["alarm"]["seconds_left"] == 60


def test_the_dashboard_tests_and_stops_the_alarm(lights_app):
    c = lights_app
    assert c.post("/v1/admin/lights", json={"seconds": 10}, headers=BOT).status_code == 401
    r = c.post("/v1/admin/lights", json={"seconds": 10}, headers=ADMIN).json()
    assert r["alarm"]["source"] == "dashboard" and r["alarm"]["seconds_left"] == 10
    assert c.get("/v1/lights", headers=ADMIN).json()["alarm"] is not None  # the dashboard reads it too
    r = c.post("/v1/admin/lights", json={"alarm": False}, headers=ADMIN).json()
    assert r["alarm"] is None and r["last"]["stopped_by"] == "dashboard"


def test_a_waiting_strip_hears_of_the_alarm_at_once(lights_app):
    c = lights_app
    seq = c.get("/v1/lights?strip=drago", headers=BOT).json()["seq"]
    answers = []

    def strip():
        answers.append(c.get(f"/v1/lights?strip=drago&after={seq}&wait=20", headers=BOT).json())

    waiting = threading.Thread(target=strip)
    start = time.monotonic()
    waiting.start()
    time.sleep(0.3)
    assert not answers  # still waiting
    report(c)
    waiting.join(timeout=10)
    assert answers and answers[0]["seq"] == seq + 1
    assert answers[0]["alarm"]["alert_id"] == "motion-20261213-231503"
    assert time.monotonic() - start < 5

    start = time.monotonic()
    same = c.get(f"/v1/lights?strip=drago&after={seq + 1}&wait=0.3", headers=BOT).json()
    assert same["seq"] == seq + 1 and 0.25 < time.monotonic() - start < 5
    assert c.get("/v1/lights?wait=31", headers=BOT).status_code == 422
