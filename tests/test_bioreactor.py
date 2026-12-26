"""What a Pioreactor measured, and how it is doing."""

import time

from tests.test_device_choice import ATTIC, two_pis  # noqa: F401 (fixture)
from tests.test_devices import NOW, add, home, listing, pi  # noqa: F401 (fixture)
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN

URL = "/v1/admin/bioreactor"


def measured(ts, experiment="Yeast", **values):
    return {"id": f"b{ts}", "type": "bioreactor", "ts": ts, "experiment": experiment, **values}


def test_what_the_chosen_pioreactor_measured(two_pis):  # noqa: F811
    c, cosmos, _ = two_pis
    now = int(time.time()) // 300 * 300
    rows = [measured(now - 900, od={"2": 0.1}, angles={"2": "90"}, temperature=29.0, rpm=500),
            measured(now - 600, od={"2": 0.2}, angles={"2": "90"}, od_filtered=1.1, growth_rate=-0.01),
            measured(now - 90000, od={"2": 9})]
    cosmos[ATTIC].update({r["id"]: r for r in rows})
    assert c.get(URL).status_code == 401
    r = c.get(URL, params={"device": ATTIC, "hours": 24}, headers=ADMIN).json()
    assert r["device_id"] == ATTIC and r["latest"]["od"] == {"2": 0.2} and r["angles"] == {"2": "90"}
    assert r["experiments"] == [{"name": "Yeast", "start": now - 900, "end": now - 300}]
    assert r["points"] == [
        {"ts": now - 900, "experiment": "Yeast", "od": {"2": 0.1}, "od_filtered": None, "growth_rate": None, "temperature": 29.0, "rpm": 500.0},
        {"ts": now - 600, "experiment": "Yeast", "od": {"2": 0.2}, "od_filtered": 1.1, "growth_rate": -0.01, "temperature": None, "rpm": None}]
    other = c.get(URL, headers=ADMIN).json()
    assert (other["latest"], other["points"], other["experiments"]) == (None, [], []), "the other Pi has none"


def test_experiments_are_not_mixed(two_pis):  # noqa: F811
    c, cosmos, _ = two_pis
    day = int(time.time()) // 7200 * 7200 - 86400  # with 30 days, one point stands for two hours
    rows = [measured(day, "Old", od={"1": 4.0}), measured(day + 300, "New", od={"1": 0.01, "fused": 0.02}),
            measured(day + 600, "New", od={"1": 0.03, "fused": 0.02}), measured(day + 7200, "Old", rpm=300)]
    cosmos[ATTIC].update({r["id"]: r for r in rows})
    r = c.get(URL, params={"device": ATTIC, "hours": 720}, headers=ADMIN).json()
    assert [(p["experiment"], p["od"], p["rpm"]) for p in r["points"]] == [("New", {"1": 0.02, "fused": 0.02}, None), ("Old", {}, 300.0)]
    assert [(e["name"], e["start"] - day, e["end"] - day) for e in r["experiments"]] == [
        ("Old", 0, 7500), ("New", 300, 900)], "one that went on after another is listed once"


def test_a_pioreactor_is_a_device_of_its_own(home):  # noqa: F811
    c, backend, now = home
    added = add(c, "pioreactor", "bioreactor")["pioreactor"]
    assert added["software"] == ["sentinel"] and added["sensors"] == ["bioreactor"] and not added["ts"]
    iso = "2025-12-17T19:33:00Z"  # 20 seconds before NOW
    agent = {"agent": "bioreactor", "state": "running", "updated": iso, "experiment": "Yeast", "latest": {"rpm": 500}}
    others = [{"agent": a, "state": "off", "updated": iso} for a in ("air", "camera", "temperature", "net")]
    backend.docs["p"] = pi("pioreactor", NOW, agent, *others, features=["bioreactor"])
    found = listing(c)[1]["pioreactor"]
    assert found["online"] and found["problems"] == [] and found["features"] == ["bioreactor"]
    assert next(a for a in found["agents"] if a["agent"] == "bioreactor")["latest"] == {"rpm": 500}

    text = "stirring crashed. Run pio jobs purge --job-name stirring on this Pi, then start it again on the Pioreactor's page"
    backend.docs["p"] = pi("pioreactor", NOW, {**agent, "state": "error", "last_error": text}, *others, features=["bioreactor"])
    assert listing(c)[1]["pioreactor"]["problems"] == [{"part": "bioreactor", "text": text, "kind": "fault"}]
    now[0] = NOW + 1000
    backend.docs["p"] = pi("pioreactor", NOW + 1000, agent, *others, features=["bioreactor"])
    [problem] = listing(c)[1]["pioreactor"]["problems"]
    assert problem["part"] == "bioreactor" and "hangs" in problem["text"], "it has not looked for more than ten minutes"
