"""Whose device a network alert is about. It must never make the alert milder, nor take an impostor for the device."""

import time

import pytest

from app.tools import net_source
from tests.test_alerts import URL, doc, home  # noqa: F401 (fixture)
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN

NOW = int(time.time())
PI, PHONE, THIEF = "aa:aa:aa:aa:aa:01", "aa:aa:aa:aa:aa:02", "ee:ee:ee:ee:ee:09"


def device(name="attic", ip="192.168.1.50", **more):
    return {"name": name, "ts": NOW, "online": True, "retired": False, "features": ["camera"], "login": None,
            "health": {"ip": ip, "hostname": f"{name}-pi", "model": "Raspberry Pi 4"}, **more}


def row(ip, mac, seen=NOW, **more):
    return {"ip": ip, "mac": mac, "last_seen": seen, "hostname": None, "ports": [{"port": 22}], **more}


def network(*rows, id="home", ts=NOW):
    return {"ts": ts, "network": {"id": id}, "devices": list(rows)}


def event(ip="192.168.1.50", mac=PI, kind="port_scan", ts=NOW, id="home"):
    return {"ip": ip, "mac": mac, "kind": kind, "ts": ts, "network_id": id}


HOME = [network(row("192.168.1.50", PI), row("192.168.1.77", PHONE, hostname="phone"))]


def test_a_device_of_the_user():
    s = net_source.source(event(), HOME, [device()])
    assert (s["device"]["name"], s["by"], s["device"]["hostname"], s["network"]["ports"]) == ("attic", "hardware", "attic-pi", [22])
    assert net_source.source(event(ip="192.168.1.12"), HOME, [device()])["device"]["name"] == "attic", "it had another address then"
    assert net_source.source(event(mac=None), HOME, [device()])["by"] == "address"
    entered = device(health=None, login={"address": "192.168.1.50", "user": "pi", "port": 22})
    assert net_source.source(event(), HOME, [entered])["device"]["login"] == "ssh pi@192.168.1.50"
    assert net_source.source(event(), HOME, [device(features=["network"])])["device"]["scans"]


def test_another_device():
    s = net_source.source(event("192.168.1.77", PHONE), HOME, [device()])
    assert s["device"] is None and s["address_of"] is None and s["network"]["hostname"] == "phone"
    assert net_source.source(event("192.168.1.9", None), HOME, [device()])["network"] is None
    assert net_source.source(event(None, None), HOME, [device()]) is None


@pytest.mark.parametrize("kind", ["ip_conflict", "arp_conflict", "gateway_mac_changed", "port_scan"])
def test_who_takes_the_address_of_a_device_is_not_that_device(kind):
    s = net_source.source(event(mac=THIEF, kind=kind), HOME, [device()])
    assert s["device"] is None and s["address_of"] == "attic"
    both = [network(row("192.168.1.50", PI, NOW), row("192.168.1.50", THIEF, NOW - 60))]
    s = net_source.source(event(mac=THIEF, kind=kind), both, [device()])
    assert s["device"] is None and s["address_of"] == "attic", "also when the monitor has seen it"


def test_the_same_address_elsewhere_or_long_ago():
    friend = network(row("192.168.1.50", PHONE), id="friend", ts=NOW - 86400)
    assert net_source.source(event(mac=PHONE, id="friend"), [*HOME, friend], [device()])["device"] is None
    assert net_source.source(event(), HOME, [device(ts=NOW - 3 * 86400)])["device"] is None
    assert net_source.source(event(), HOME, [device(retired=True)])["device"] is None


def test_the_rows_of_the_network():
    networks = [network(row("192.168.1.50", PI), row("192.168.1.50", PHONE, NOW - 9999), row("192.168.1.77", THIEF))]
    net_source.name_rows(networks, [device()])
    assert [r["device"] for r in networks[0]["devices"]] == ["attic", None, None]


def test_the_alert_stays_and_says_whose_it_is(home, monkeypatch):  # noqa: F811
    c, cosmos, *_ = home
    cosmos.docs += [doc("hall", "net_event", "n9", 100, severity="high", kind="port_scan", message="192.168.1.50 tried 12 ports", ip="192.168.1.50", mac=PI, network_id="home")]
    for d in cosmos.docs:
        if d["id"] == "attic-status":
            d["health"] = {"ip": "192.168.1.50", "hostname": "attic-pi"}

    async def overview(http, settings, now=None):
        return {"device_id": settings.air_device_id, "status": None, "networks": HOME, "events": [{**event(), "severity": "high", "message": "x"}]}
    monkeypatch.setattr("app.main.sentinel.overview", overview)
    rows = c.get(URL, params={"kind": "network"}, headers=ADMIN).json()["alerts"]
    assert rows[0]["level"] == "high" and rows[0]["source"]["device"]["name"] == "attic" and "net" not in rows[0]
    assert rows[1]["source"]["device"] is None, "somebody's phone"
    assert all("source" not in a for a in c.get(URL, headers=ADMIN).json()["alerts"] if a["kind"] != "network")
    page = c.get("/v1/admin/sentinel", params={"device": "hall"}, headers=ADMIN).json()
    assert page["events"][0]["severity"] == "high" and page["events"][0]["source"]["device"]["name"] == "attic"
    assert page["networks"][0]["devices"][0]["device"] == "attic"
