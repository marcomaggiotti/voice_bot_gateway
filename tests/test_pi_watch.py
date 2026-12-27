"""A device's silence, or a part of it that stopped working: noticed, recorded and announced once,
whatever fails or restarts meanwhile."""

import json

import httpx
import pytest

from app.tools import pi_watch
from app.tools.devices import Devices
from app.tools.pi_watch import HomeWatch, duration_text
from tests.test_device_choice import Partitions
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, COSMOS_KEY, DEVICE, sentinel_app  # noqa: F401 (fixture)

START = 1_766_000_000
TOKEN = "123:secret-token"
HOME = "sentinel-pi"  # AIR_DEVICE_ID
CRASHED = "AttributeError in assistant.py, line 142"


class World:
    """Cosmos DB, Telegram, the LED strips and the clock."""

    def __init__(self, settings):
        self.now, self.settings = START + 0.0, settings
        self.cosmos, self.messages, self.telegram_up, self.cosmos_up = Partitions(HOME), [], True, True
        self.strips: dict[str, float] = {}
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(self.handler))
        self.restart()

    def restart(self):
        """The gateway starts (again): it knows only what is stored."""
        self.strips.clear()
        self.devices = Devices(lambda: self.strips, clock=lambda: self.now)
        self.watch = HomeWatch(self.settings, self.http, lambda: self.devices.look(self.http, self.settings),
                               clock=lambda: self.now)

    def handler(self, request):
        if request.url.host == "api.telegram.org":
            assert request.url.path == f"/bot{TOKEN}/sendMessage"
            if not self.telegram_up:
                return httpx.Response(400, json={"ok": False, "description": "chat not found"})
            self.messages.append(json.loads(request.content)["text"])
            return httpx.Response(200, json={"ok": True})
        return self.cosmos.handler(request) if self.cosmos_up else httpx.Response(503)

    def report(self, name=HOME, *agents, at=None, **health):
        """A sentinel's status, by Cosmos DB's clock: the Pi's own is wrong."""
        self.cosmos[name][f"{name}-status"] = {"id": f"{name}-status", "type": "pi_status", "deviceId": name, "ts": 5,
                                               "_ts": int(self.now if at is None else at), "agents": list(agents), "health": health}

    async def assistant(self, error=None, name="drago_bot"):
        agents = [{"agent": "assistant", "state": "error" if error else "running", "last_error": error},
                  {"agent": "microphones", "state": "stopped" if error else "running"}]
        await self.devices.report(self.http, self.settings, name, {
            "health": {"boot": START - 999}, "strip": "drago", "agents": agents})

    async def minutes(self, n, each=None):
        """The watch checks once a minute; `each` is what the devices do meanwhile."""
        for _ in range(n):
            self.now += 60
            if each:
                await each()
            await self.watch.check()

    def outages(self, name=HOME):
        return sorted((d for d in self.cosmos[name].values() if d["type"] == "pi_outage"), key=lambda o: o["ts"])


@pytest.fixture
def world(client, monkeypatch):  # noqa: F811
    s = client.app.state.settings
    for k, v in (("cosmos_endpoint", "https://acct.documents.azure.com:443/"), ("cosmos_key", COSMOS_KEY),
                 ("telegram_bot_token", TOKEN), ("telegram_chat_id", "42")):
        monkeypatch.setattr(s, k, v)
    return World(s)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_one_message_when_offline_and_one_when_back(world):
    await world.watch.check()
    assert not world.messages
    world.report(boot=START - 999)
    await world.minutes(10)
    assert not world.messages
    await world.minutes(3)
    assert len(world.messages) == 1 and "sentinel-pi is offline" in world.messages[0]
    [outage] = world.outages()
    assert outage["start"] == START and outage["active"] is True and outage["deviceId"] == HOME

    world.now = START + 3 * 86400 + 7200
    world.report(boot=int(world.now) - 60)
    await world.watch.check()
    await world.watch.check()
    assert len(world.messages) == 2 and "back after 3 days 2 hours" in world.messages[1]
    assert "had restarted" in world.messages[1]
    [outage] = world.outages()
    assert outage["cause"] == "restarted" and outage["active"] is False


@pytest.mark.anyio
async def test_a_lost_connection_is_told_from_a_restart(world):
    world.report(boot=START - 999)
    await world.minutes(12)
    world.report(boot=START - 999)
    await world.watch.check()
    assert "kept running" in world.messages[1] and world.outages()[0]["cause"] == "connection"


@pytest.mark.anyio
async def test_a_gateway_restart_neither_repeats_nor_forgets(world):
    world.report()
    await world.minutes(12)
    world.restart()
    await world.minutes(2)
    assert len(world.messages) == 1
    world.report()
    await world.watch.check()
    assert len(world.messages) == 2 and world.outages()[0]["cause"] is None, "an older Pi reports no health"


@pytest.mark.anyio
async def test_telegram_is_retried_and_its_token_never_logged(world, caplog):
    world.report()
    world.telegram_up = False
    await world.minutes(12)
    assert not world.messages and "chat not found" in caplog.text and TOKEN not in caplog.text
    world.telegram_up = True
    await world.minutes(2)
    assert len(world.messages) == 1


@pytest.mark.anyio
async def test_cosmos_trouble_is_not_the_pis(world):
    world.report()
    await world.minutes(2)
    world.cosmos_up = False
    await world.minutes(20)
    assert not world.messages
    world.cosmos_up = True
    world.cosmos.partition(HOME).read_only = True
    await world.minutes(2)
    assert len(world.messages) == 1, "a read-only key still gets the message, once"
    world.cosmos.partition(HOME).read_only = False
    await world.minutes(1)
    assert len(world.messages) == 1 and world.outages()[0]["told_start"], "and it is stored as soon as it can be"


@pytest.mark.anyio
@pytest.mark.parametrize("other, hint", [("online", "Your other devices still report"), ("silent", "silent too"),
                                         ("off since yesterday", None)])
async def test_the_other_devices_tell_the_home_from_the_pi(world, other, hint):
    world.report()
    world.report("hall_pi", at=START - 86400 if other == "off since yesterday" else START)
    await world.devices.listing(world.http, world.settings)
    world.devices.registry.change("hall_pi", None, watch=False)
    await world.minutes(12, None if other != "online" else lambda: again(world))
    [message] = world.messages
    assert "sentinel-pi is offline" in message and (hint in message if hint else "other devices" not in message)


async def again(world):
    world.report("hall_pi")


@pytest.mark.anyio
async def test_air_readings_show_that_only_the_alert_program_stopped(world):
    world.report(HOME, {"agent": "air", "state": "running"})
    await world.minutes(5)
    world.cosmos[HOME]["air"] = {"type": "air", "ts": START + 600}
    await world.minutes(7)
    [message] = world.messages
    assert "the Pi is on" in message and "sentinel-alerts" in message and "offline" not in message
    assert world.outages()[0]["air"] is True


@pytest.mark.anyio
async def test_without_telegram_the_outage_is_still_recorded(world, monkeypatch):
    monkeypatch.setattr(world.settings, "telegram_bot_token", "")
    world.report()
    await world.minutes(12)
    world.report()
    await world.minutes(1)
    assert world.outages()[0]["active"] is False and not world.watch.outages and not world.messages


@pytest.mark.anyio
async def test_every_device_is_watched_whatever_air_device_id_is(world):
    world.report("hall_pi")
    world.report("put_away", at=START - 8 * 86400)  # from before the list existed
    await world.watch.check()
    await world.minutes(11)
    world.report("attic")  # a new Pi is found while the gateway runs
    await world.minutes(1)
    assert len(world.messages) == 1 and "hall_pi is offline" in world.messages[0]
    [outage] = world.outages("hall_pi")
    assert outage["deviceId"] == "hall_pi" and outage["active"]

    world.cosmos.partition("hall_pi").read_only = True
    await world.minutes(12)
    assert "attic is offline" in world.messages[-1], "trouble with one device does not stop the others"


@pytest.mark.anyio
async def test_the_known_devices_are_watched_when_cosmos_refuses_a_query_over_all(world):
    world.report("hall_pi")
    await world.watch.check()
    world.report()
    world.cosmos.whole_home = False
    await world.minutes(12)
    assert len(world.messages) == 2 and all(any(name in m for m in world.messages) for name in (HOME, "hall_pi"))
    world.restart()
    await world.minutes(2)
    assert len(world.messages) == 2


@pytest.mark.anyio
async def test_the_assistant_that_was_missing_on_26_december(world):
    """Its Pi was on, but the voice assistant crashed at every start. Only its LED strip had ever been
    heard, the gateway restarted twice, and nobody was told."""
    world.strips["drago"] = world.now
    await world.minutes(1)
    await world.minutes(8)
    world.restart()
    await world.minutes(8)
    assert not world.messages, "the gateway has only listened for 8 minutes itself"
    await world.minutes(4)
    [message] = world.messages
    assert "drago is offline" in message
    world.restart()
    await world.minutes(20)
    assert len(world.messages) == 1 and [d["name"] for d in (await world.devices.look(world.http, world.settings))["devices"]] == ["drago"]

    # From now on the Pi itself reports, also while the assistant does not start.
    await world.minutes(12, lambda: world.assistant(CRASHED))
    assert len(world.messages) == 2, "the strip was that of drago_bot: one device, one message"
    assert "drago_bot is on, but the voice assistant has not worked since" in world.messages[1] and CRASHED in world.messages[1]
    assert not any(o["active"] for o in world.outages("drago"))
    world.restart()
    await world.minutes(12, lambda: world.assistant(CRASHED))
    assert len(world.messages) == 2

    await world.minutes(3, world.assistant)
    await world.minutes(2, lambda: world.assistant(CRASHED))
    await world.minutes(5, world.assistant)
    assert len(world.messages) == 2, "it only looked well for a moment"
    await world.minutes(5, world.assistant)
    assert len(world.messages) == 3 and "the voice assistant works again" in world.messages[2]
    [outage] = world.outages("drago_bot")
    assert outage["parts"] == {"assistant": CRASHED} and not outage["active"] and "-fault-" in outage["id"]


@pytest.mark.anyio
async def test_parts_that_stop_working(world):
    ok = {"agent": "camera", "state": "running"}
    camera = {"agent": "camera", "state": "error", "last_error": "no camera found"}
    net = {"agent": "net", "state": "running"}

    async def works():
        world.report(HOME, ok, net, {"agent": "air", "state": "running"})

    async def one_fails():
        world.report(HOME, camera, net, {"agent": "air", "state": "error", "last_error": "unplugged"})

    async def two_fail():
        world.report(HOME, camera, {**net, "state": "stopped"})

    await world.minutes(2, works)
    await world.minutes(15, one_fails)
    [message] = world.messages
    assert "but the camera has not worked" in message and "Camera: no camera found." in message
    assert "air" not in message, "the sentinel says that itself"
    await world.minutes(12, two_fail)
    assert len(world.messages) == 2 and "the camera and the network monitor have not worked" in world.messages[1]

    await world.minutes(12)  # now the whole Pi is silent
    assert len(world.messages) == 3 and "is offline" in world.messages[2]
    await world.minutes(12, works)
    assert len(world.messages) == 4 and "is back" in world.messages[3]
    assert [bool(o["parts"]) for o in world.outages()] == [True, False] and not any(o["active"] for o in world.outages())


@pytest.mark.anyio
async def test_an_activity_of_a_pioreactor_that_crashed(world):
    text = "stirring crashed. Run pio jobs purge --job-name stirring on this Pi, then start it again on the Pioreactor's page"
    await world.minutes(12, lambda: _reports(world, {"agent": "bioreactor", "state": "error", "last_error": text}))
    [message] = world.messages
    assert f"{HOME} is on, but the Pioreactor has not worked since" in message and message.endswith(f"Pioreactor: {text}.")


async def _reports(world, *agents):
    world.report(HOME, *agents)


@pytest.mark.anyio
async def test_a_device_that_is_not_watched_or_never_reported(world):
    await world.devices.add(world.http, world.settings, "attic", ["camera"], True)
    world.report()
    world.report("hall_pi")
    await world.watch.check()
    await world.devices.change(world.http, world.settings, "hall_pi", None, False)
    await world.minutes(12)
    assert len(world.messages) == 1 and HOME in world.messages[0], "nothing to miss yet, and not asked for"
    await world.devices.remove(world.http, world.settings, HOME)
    await world.minutes(2)
    assert len(world.messages) == 1 and not world.outages()[0]["active"] and not world.watch.outages


def test_duration_text():
    assert [duration_text(s) for s in (5, 60, 3600, 5400, 90000)] == [
        "1 minute", "1 minute", "1 hour", "1 hour 30 minutes", "1 day 1 hour"]


def test_a_test_message(sentinel_app, monkeypatch):  # noqa: F811
    c, _, _ = sentinel_app
    assert c.post("/v1/admin/devices/outages/test", headers=DEVICE).status_code == 401
    assert c.post("/v1/admin/devices/outages/test", headers=ADMIN).status_code == 503
    sent = []

    async def fake_send(http, settings, text):
        sent.append(text)

    monkeypatch.setattr(pi_watch, "send_telegram", fake_send)
    monkeypatch.setattr(c.app.state.settings, "telegram_bot_token", TOKEN)
    monkeypatch.setattr(c.app.state.settings, "telegram_chat_id", "42")
    assert c.post("/v1/admin/devices/outages/test", headers=ADMIN).json() == {"sent": True} and len(sent) == 1


def test_the_outages_of_the_whole_home(world, client):  # noqa: F811
    c, state = client, client.app.state
    state.http = world.http
    state.devices = world.devices
    for name in (HOME, "attic"):
        world.report(name)
        world.cosmos[name]["o"] = {"id": "o", "type": "pi_outage", "deviceId": name, "ts": 5, "start": 5, "end": None,
                                   "active": True}
    assert c.get("/v1/admin/devices/outages").status_code == 401
    for _ in range(2):
        r = c.get("/v1/admin/devices/outages?days=30", headers=ADMIN).json()
        assert {o["deviceId"] for o in r["outages"]} == {HOME, "attic"} and r["telegram"] is True
        c.get("/v1/admin/devices", headers=ADMIN)  # the list knows them now
        world.cosmos.whole_home = False


@pytest.mark.anyio
async def test_a_part_that_is_removed_does_not_work_again(world):
    """Its outage ends without a message, and it is not missed any more."""
    broken = {"agent": "camera", "state": "error", "last_error": "no camera"}

    async def report():
        world.report(HOME, broken, {"agent": "air", "state": "running"})

    await world.minutes(15, report)
    assert len(world.messages) == 1 and "camera" in world.messages[0] and world.outages()[0]["active"]
    await world.devices.change(world.http, world.settings, HOME, ["air"], None)
    await world.minutes(20, report)
    assert len(world.messages) == 1 and not world.outages()[0]["active"] and len(world.outages()) == 1
