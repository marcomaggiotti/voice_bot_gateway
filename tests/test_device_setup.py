"""The steps that set up a new Pi: for the dashboard, and as text for the Pi's own terminal."""

import shlex

import pytest

from app.tools.registry import FEATURES
from tests.test_devices import NOW, add, home, pi, report  # noqa: F401 (fixture)
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN

GATEWAY = "https://gw.example"
RENDER = {"host": "gw.example", "x-forwarded-proto": "https"}


def programs(c, name):
    r = c.get(f"/v1/admin/devices/{name}/setup", headers={**ADMIN, **RENDER})
    assert r.status_code == 200, r.text
    return {p["software"]: p for p in r.json()["programs"]}


def commands(blocks):
    for b in blocks:
        yield from [b["command"]] if "command" in b else ()
        for choice in b.get("choices", ()):
            yield from commands(choice["blocks"])


def installs(program):
    return [cmd for s in program["steps"] if s["id"] == "install" for cmd in commands(s["blocks"])]


def on_the_pi(c, address, status=200):
    assert address.startswith(GATEWAY)
    r = c.get(address.removeprefix(GATEWAY), headers=RENDER)
    assert r.status_code == status and r.headers["content-type"] == "text/plain; charset=utf-8"
    return r.text


def test_the_steps_of_each_program(home):  # noqa: F811
    c, backend, now = home
    assert c.get("/v1/admin/devices/attic/setup").status_code == 401
    assert c.get("/v1/admin/devices/attic/setup", headers=ADMIN).status_code == 404

    add(c, "attic", "camera", "temperature", "network")
    sentinel = programs(c, "attic")["sentinel"]
    assert sentinel["missing"] and [s["id"] for s in sentinel["steps"]] == [
        "prepare", "key", "download", "install", "temperature", "network"]
    assert installs(sentinel) == [
        "cd ~/sentinel_sensor_gear && sudo ./deploy/install.sh --name attic --with camera,temperature,network "
        f"--gateway {GATEWAY} --cosmos https://acct.documents.azure.com:443/"]
    assert sentinel["address"] == f"{GATEWAY}/setup/attic/camera,temperature,network"

    backend.docs["h"] = pi("hall", NOW, {"agent": "camera", "state": "running"})
    assert not programs(c, "hall")["sentinel"]["missing"]
    c.put("/v1/admin/devices/hall", json={"features": ["camera", "ledstrip"]}, headers=ADMIN)
    both = programs(c, "hall")
    assert not both["sentinel"]["missing"] and both["assistant"]["missing"]
    assert installs(both["assistant"]) == [
        f"sudo PORT=8090 ~/drago_bot/deploy/install.sh --name hall --with ledstrip --gateway {GATEWAY}"]
    assert both["assistant"]["address"] == f"{GATEWAY}/setup/hall/ledstrip/second"

    report(c, "study")
    assert installs(programs(c, "study")["assistant"]) == [
        f"sudo ~/drago_bot/deploy/install.sh --name study --with microphones,ledstrip --gateway {GATEWAY}"]


@pytest.mark.parametrize("features", [["camera", "air", "temperature", "network"], ["bioreactor"], ["microphones", "ledstrip"]])
def test_a_pi_reads_the_same_steps(home, features):  # noqa: F811
    c, *_ = home
    add(c, "attic", *features)
    (program,) = programs(c, "attic").values()
    text = on_the_pi(c, program["address"])
    lines = [line.strip() for line in text.splitlines()]
    for s in program["steps"]:
        assert any(line.endswith(f". {s['title']}") for line in lines)
        for cmd in commands(s["blocks"]):
            assert cmd.split(" --cosmos ")[0] in lines, "each in one line, to copy"
    assert program["log"] in lines
    assert "acct.documents" not in text, "nothing that needs the key"
    assert not {"`", "**", "]("} & set(text) and "**" not in text and "](" not in text


def test_the_text_for_a_pi_needs_no_key_and_tells_nothing(home):  # noqa: F811
    c, backend, _ = home
    add(c, "attic", "camera")
    seen = len(backend.requests)
    assert on_the_pi(c, f"{GATEWAY}/setup/attic/air") == on_the_pi(c, f"{GATEWAY}/setup/annex/air").replace("annex", "attic")
    help_text = on_the_pi(c, f"{GATEWAY}/setup")
    assert all(f in help_text for f in FEATURES) and f"curl {GATEWAY}/setup/attic_pi/camera,air" in help_text
    assert f"curl {GATEWAY}/setup/attic/camera,air" in on_the_pi(c, f"{GATEWAY}/setup/attic")
    assert "no option called toaster" in on_the_pi(c, f"{GATEWAY}/setup/attic/air,toaster", 404)
    assert "no option" in on_the_pi(c, f"{GATEWAY}/setup/attic/,", 404)
    assert len(backend.requests) == seen, "it looks nothing up"

    both = on_the_pi(c, f"{GATEWAY}/setup/attic/LEDstrip,camera")
    assert both.index("Set up the sentinel on attic") < both.index("Set up the voice assistant on attic")
    assert "sudo PORT=8090 ~/drago_bot" in both
    alone = on_the_pi(c, f"{GATEWAY}/setup/attic/ledstrip")
    assert "sudo ~/drago_bot" in alone and "write PORT=8090 after sudo" in alone


def test_nothing_from_the_address_gets_into_a_command(home):  # noqa: F811
    c, *_ = home
    for name in ("a;reboot", "$(reboot)", "a b", "-x`id`"):
        assert c.get(f"/setup/{name}/air").status_code == 422
    assert c.get("/setup/attic/air/third").status_code == 422
    assert c.get("/setup/attic/air", headers={"host": "x;reboot"}).status_code == 400
    odd = c.get("/setup/attic/air", headers={"host": "gw.example", "x-forwarded-proto": "https;reboot"}).text
    assert "reboot" not in odd and "http://gw.example" in odd
    line = next(line for line in odd.splitlines() if "install.sh" in line)
    assert shlex.split(line)[-6:] == ["--name", "attic", "--with", "air", "--gateway", "http://gw.example"]
