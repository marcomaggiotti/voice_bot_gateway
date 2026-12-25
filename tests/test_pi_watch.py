"""The Pi's silence: noticed, recorded and announced once, whatever fails or restarts meanwhile."""

import json

import httpx
import pytest

from app.tools import pi_watch
from app.tools.pi_watch import HomeWatch, PiWatch, duration_text
from tests.test_device_choice import Partitions
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, COSMOS_KEY, DEVICE, FakeCosmos, sentinel_app  # noqa: F401 (fixture)

START = 1_766_000_000
TOKEN = "123:secret-token"


class World:
    """Cosmos DB, Telegram and the clock."""

    def __init__(self, settings):
        self.now, self.settings = START + 0.0, settings
        self.cosmos, self.messages, self.telegram_up, self.cosmos_up = FakeCosmos(), [], True, True
        self.strips: list[dict] = []
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(self.handler))

    def handler(self, request):
        if request.url.host == "api.telegram.org":
            assert request.url.path == f"/bot{TOKEN}/sendMessage"
            if not self.telegram_up:
                return httpx.Response(400, json={"ok": False, "description": "chat not found"})
            self.messages.append(json.loads(request.content)["text"])
            return httpx.Response(200, json={"ok": True})
        return self.cosmos.handler(request) if self.cosmos_up else httpx.Response(503)

    def report(self, **health):
        self.cosmos.docs["sentinel-pi-status"] = {"id": "sentinel-pi-status", "type": "pi_status", "ts": 5,
                                                  "_ts": int(self.now), "health": health}

    def watch(self):
        return PiWatch(self.settings, self.http, lambda: self.strips, clock=lambda: self.now)

    def outage(self):
        return next(d for d in self.cosmos.docs.values() if d["type"] == "pi_outage")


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
    watch = world.watch()
    await watch.check()
    assert not world.messages, "a Pi that never reported is not offline"
    world.report(boot=START - 999)
    world.now += 599
    await watch.check()
    assert not world.messages
    world.now += 60
    await watch.check()
    await watch.check()
    assert len(world.messages) == 1 and "offline" in world.messages[0]
    assert world.outage()["start"] == START and world.outage()["active"] is True

    world.now = START + 3 * 86400 + 7200
    world.report(boot=int(world.now) - 60)
    await watch.check()
    await watch.check()
    assert len(world.messages) == 2 and "back after 3 days 2 hours" in world.messages[1]
    assert "had restarted" in world.messages[1]
    assert world.outage()["cause"] == "restarted" and world.outage()["active"] is False


@pytest.mark.anyio
async def test_a_lost_connection_is_told_from_a_restart(world):
    watch = world.watch()
    world.report(boot=START - 999)
    world.now += 700
    await watch.check()
    world.report(boot=START - 999)
    await watch.check()
    assert "kept running" in world.messages[1] and world.outage()["cause"] == "connection"


@pytest.mark.anyio
async def test_a_gateway_restart_neither_repeats_nor_forgets(world):
    world.report()
    world.now += 700
    await world.watch().check()
    after_restart = world.watch()
    await after_restart.check()
    assert len(world.messages) == 1
    world.report()
    await after_restart.check()
    assert len(world.messages) == 2 and world.outage()["cause"] is None, "an older Pi reports no health"


@pytest.mark.anyio
async def test_telegram_is_retried_and_its_token_never_logged(world, caplog):
    watch = world.watch()
    world.report()
    world.now += 700
    world.telegram_up = False
    await watch.check()
    assert not world.messages and "chat not found" in caplog.text and TOKEN not in caplog.text
    world.telegram_up = True
    await watch.check()
    assert len(world.messages) == 1


@pytest.mark.anyio
async def test_cosmos_trouble_is_not_the_pis(world):
    watch = world.watch()
    world.report()
    world.now += 700
    world.cosmos_up = False
    with pytest.raises(httpx.HTTPError):  # run() logs it and goes on
        await watch.check()
    assert not world.messages
    world.cosmos_up, world.cosmos.read_only = True, True
    await watch.check()
    await watch.check()
    assert len(world.messages) == 1, "a read-only key still gets the message, once"


@pytest.mark.anyio
@pytest.mark.parametrize("away, hint", [(True, "Drago is silent too"), (False, "Drago is still connected")])
async def test_drago_tells_the_home_from_the_pi(world, away, hint):
    world.strips = [{"name": "drago", "away": away}]
    world.report()
    world.now += 700
    await world.watch().check()
    assert hint in world.messages[0]


@pytest.mark.anyio
async def test_without_telegram_the_outage_is_still_recorded(world, monkeypatch):
    monkeypatch.setattr(world.settings, "telegram_bot_token", "")
    watch = world.watch()
    world.report()
    world.now += 700
    await watch.check()
    world.report()
    await watch.check()
    assert world.outage()["active"] is False and watch.outage is None and not world.messages


@pytest.mark.anyio
async def test_every_sentinel_is_watched_whatever_air_device_id_is(world):
    names = ("sentinel-pi", "hall_pi", "attic", "put_away")
    world.cosmos = Partitions(*names)  # AIR_DEVICE_ID is sentinel-pi, which never reported

    def report(name, seen):
        world.cosmos[name][f"{name}-status"] = {"type": "pi_status", "ts": 5, "_ts": int(seen), "health": {}}

    report("hall_pi", START)
    report("put_away", START - 8 * 86400)
    watch = HomeWatch(world.settings, world.http, lambda: world.strips, clock=lambda: world.now)
    await watch.check()
    world.now += 700
    report("attic", world.now)  # a new Pi is found while the gateway runs
    await watch.check()
    assert set(watch.pis) == {"sentinel-pi", "hall_pi", "attic"}
    assert len(world.messages) == 1 and "hall_pi is offline" in world.messages[0]
    [outage] = [d for d in world.cosmos["hall_pi"].values() if d["type"] == "pi_outage"]
    assert outage["deviceId"] == "hall_pi" and outage["active"]

    world.cosmos.pis["hall_pi"].handler = lambda request: httpx.Response(503)
    world.now += 700
    await watch.check()
    assert "attic is offline" in world.messages[-1], "trouble with one Pi does not stop the others"


@pytest.mark.anyio
async def test_the_configured_pi_is_watched_when_others_cannot_be_looked_up(world):
    world.report()
    handler = world.cosmos.handler
    world.cosmos.handler = lambda r: handler(r) if "x-ms-documentdb-partitionkey" in r.headers else httpx.Response(400)
    watch = HomeWatch(world.settings, world.http, clock=lambda: world.now)
    world.now += 700
    await watch.check()
    assert len(world.messages) == 1 and "sentinel-pi is offline" in world.messages[0]


def test_duration_text():
    assert [duration_text(s) for s in (5, 60, 3600, 5400, 90000)] == [
        "1 minute", "1 minute", "1 hour", "1 hour 30 minutes", "1 day 1 hour"]


def test_outage_endpoints(sentinel_app, monkeypatch):  # noqa: F811
    c, cosmos, _ = sentinel_app
    cosmos.docs["o"] = {"id": "o", "type": "pi_outage", "ts": 5, "start": 5, "end": None, "active": True}
    assert c.get("/v1/admin/sentinel/outages", headers=DEVICE).status_code == 401
    r = c.get("/v1/admin/sentinel/outages", headers=ADMIN).json()
    assert [o["id"] for o in r["outages"]] == ["o"] and r["telegram"] is False
    assert c.post("/v1/admin/sentinel/outages/test", headers=ADMIN).status_code == 503
    sent = []

    async def fake_send(http, settings, text):
        sent.append(text)

    monkeypatch.setattr(pi_watch, "send_telegram", fake_send)
    monkeypatch.setattr(c.app.state.settings, "telegram_bot_token", TOKEN)
    monkeypatch.setattr(c.app.state.settings, "telegram_chat_id", "42")
    assert c.post("/v1/admin/sentinel/outages/test", headers=ADMIN).json() == {"sent": True} and len(sent) == 1
