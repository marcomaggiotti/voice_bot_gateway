"""The agents as the user defines them on the Agents page: changed, added, stored, and at work."""

import json

import httpx
import pytest

from app.agent_sources import SOURCES
from app.main import _make_home_agents
from tests.test_air_agents import ALERTS, DAY, NOW, World, ask, world  # noqa: F401 (fixture)
from tests.test_alerts import OpenAI, doc
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN

URL = "/v1/admin/agents"
PLANTS = {"title": "Plants agent", "about": "What the plants need.", "role": "You look after the plants.", "data": ["temperature"],
          "services": ["weather", "transit"], "asks": ["air"]}


class Store(World):
    """Keeps the document of the agents, and has a temperature sensor."""

    stored, up = None, True

    def cosmos(self, request):
        if not self.up:
            return httpx.Response(503)
        if request.method == "GET" and request.url.path.endswith("/docs/agents"):
            return httpx.Response(200, json=self.stored) if self.stored else httpx.Response(404)
        if request.headers.get("x-ms-documentdb-is-upsert") and json.loads(request.content)["id"] == "agents":
            self.stored = json.loads(request.content)
            return httpx.Response(201, json=self.stored)
        if request.method == "POST" and "c.type = 'temperature'" in json.loads(request.content).get("query", ""):
            return httpx.Response(200, json={"Documents": [
                {"ts": NOW - 300 * i, "temperature": 20 + i, "temperature_min": 19 + i, "temperature_max": 21 + i, "humidity": 40} for i in range(6)]})
        return super().cosmos(request)


@pytest.fixture
def home(world):  # noqa: F811
    c, _, _ = world
    there = Store()
    there.docs.append(doc("attic", "pi_status", "status", 5, agents=[{"agent": a, "state": "running"} for a in ("air", "camera", "temperature")]))
    there.docs.pop(0)
    c.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(there.handler))
    yield c, there


def send(c, method, path="", body=None, status=200):
    r = c.request(method, URL + path, json=body, headers=ADMIN)
    assert r.status_code == status, r.text
    return r.json()


def agent(listing, key):
    return next(a for a in listing["agents"] if a["key"] == key)


def fields(a, **more):
    return {**{f: a[f] for f in ("title", "about", "role", "report", "data", "services", "asks")}, **more}


def model(c, calls=(), answer="Fine."):
    fake = OpenAI(calls, answer)
    c.app.state.home_model.http = httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    return fake


def test_the_role_can_be_changed_and_had_back(home):
    c, there = home
    listing = send(c, "GET")
    assert [a["key"] for a in listing["agents"]] == ["alerts", "air", "weather"] and not any(a["changed"] for a in listing["agents"])
    assert all(line == "" or line.startswith("- ") for a in listing["agents"] for line in a["role"].split("\n")[1:]), "no line breaks within a sentence"
    air, original = agent(listing, "air"), agent(listing, "air")["role"]
    changed = agent(send(c, "PUT", "/air", fields(air, title="Dust expert", role="Answer in Italian. {now}")), "air")
    assert changed["changed"] and changed["role"] == "Answer in Italian. {now}"
    assert there.stored["changed"] == {"air": {"title": "Dust expert", "role": "Answer in Italian. {now}"}}, "only what differs"
    assert there.stored["deviceId"] == ".gateway" and there.stored["added"] == {}

    _make_home_agents(c.app)  # the gateway restarts
    fake = model(c)
    ask(c, "How is the air?", device="attic")
    assert "Answer in Italian. {now}" in json.dumps(fake.asked[0]) and "WHO" not in json.dumps(fake.asked[0]), "used at once"
    fake = model(c)
    ask(c, "And?", f"{ALERTS}/ask")
    [tool] = [t for t in fake.asked[0]["tools"] if t["name"] == "ask_air_agent"]
    assert "Dust expert" in tool["description"]

    back = agent(send(c, "DELETE", "/air"), "air")
    assert back["role"] == original and not back["changed"] and there.stored["changed"] == {}


def test_an_agent_of_ones_own(home):
    c, there = home
    listing = send(c, "POST", body=PLANTS)
    assert listing["added"] == "plants" and there.stored["added"]["plants"]["services"] == ["weather", "transit"]
    _make_home_agents(c.app)
    fake = model(c, [("room_temperature", {"hours": 1}), ("outdoor_weather", DAY), ("departures", {})], "Water them.")
    assert ask(c, "What do the plants need?", f"{URL}/plants/ask")["answer"] == "Water them."
    assert {t["name"] for t in fake.asked[0]["tools"]} == {
        "room_temperature", "outdoor_weather", "departures", "connections", "disruptions", "ask_air_agent"}, "only what it was given"
    room, outside, stop = fake.results()
    assert room["device"] == "attic" and room["average"] == {"temperature": 22.5, "humidity": 40, "pressure": None}
    assert room["highest"]["value"] == 26 and room["lowest"]["value"] == 19 and room["latest"]["temperature"] == 20
    assert outside["average"]["pm25"] and "Settings" in stop["error"]
    assert c.app.state.activity.list()[-1]["agent"] == "plants"

    air = agent(listing, "alerts")
    send(c, "PUT", "/alerts", fields(air, asks=["air", "plants"]))
    fake = model(c)
    ask(c, "And?", f"{ALERTS}/ask")
    assert {"ask_air_agent", "ask_plants_agent"} <= {t["name"] for t in fake.asked[0]["tools"]}
    gone = send(c, "DELETE", "/plants")
    assert agent(gone, "alerts")["asks"] == ["air"] and len(gone["agents"]) == 3 and not agent(gone, "alerts")["changed"]
    ask(c, "Hello?", f"{URL}/plants/ask", status=404)


def test_air_and_weather_in_one_agent_are_compared(home):
    c, _ = home
    send(c, "POST", body={**PLANTS, "title": "Größe & Luft", "data": ["air"], "services": ["weather", "web"], "asks": []})
    fake = model(c, [("indoor_air", DAY), ("outdoor_weather", DAY), ("compare_with_outdoors", {})])
    ask(c, "Compare", f"{URL}/groe_luft/ask")
    assert fake.results()[2]["indoor_divided_by_outdoor"]["pm25"] == 0.5
    assert {"type": "web_search"} in [{"type": t["type"]} for t in fake.asked[0]["tools"]]


def test_what_cannot_be(home):
    c, there = home
    listing = send(c, "POST", body=PLANTS)
    no = lambda *a: send(c, *a, status=409)["detail"]  # noqa: E731
    assert "already an agent" in no("POST", "", {**PLANTS, "title": "plants AGENT"})
    assert "at least one" in no("POST", "", {**PLANTS, "title": "Empty", "data": [], "services": [], "asks": []})
    assert "no agent" in no("POST", "", {**PLANTS, "title": "Lost", "asks": ["nobody"]})
    assert "circle" in no("PUT", "/weather", fields(agent(listing, "weather"), asks=["plants"])), "plants -> air -> weather"
    assert "circle" in no("PUT", "/air", fields(agent(listing, "air"), asks=["air"]))
    assert "Air readings" in no("PUT", "/air", fields(agent(listing, "air"), data=[]))
    assert "report" in no("PUT", "/alerts", fields(agent(listing, "alerts"), report=""))
    send(c, "PUT", "/nobody", PLANTS, 404)
    send(c, "DELETE", "/nobody", None, 404)
    send(c, "POST", "", {**PLANTS, "title": "X", "data": ["passwords"]}, 422)
    send(c, "POST", "", {**PLANTS, "title": " "}, 422)
    assert c.get(URL).status_code == 401
    for i in range(11):
        send(c, "POST", "", {**PLANTS, "title": f"Agent {i}"})
    assert "12 agents" in no("POST", "", {**PLANTS, "title": "One more"})
    assert len(there.stored["added"]) == 12


def test_a_change_that_cannot_be_stored_is_none(home):
    c, there = home
    there.stored = {"added": {"plants": {**PLANTS, "data": ["temperature", "gone"], "asks": ["gone"]}}, "changed": {}}
    there.up = False
    send(c, "GET", status=502)
    send(c, "POST", body={**PLANTS, "title": "Other"}, status=502)
    there.up = True
    plants = agent(send(c, "GET"), "plants")
    assert plants["data"] == ["temperature"] and plants["asks"] == [], "without what there is no longer"
    there.up = False
    send(c, "PUT", "/plants", fields(plants, role="New"), 502)
    there.up = True
    assert agent(send(c, "GET"), "plants")["role"] == PLANTS["role"]


def test_a_changed_agent_writes_a_new_report(home):
    c, _ = home
    report = {"headline": "Calm", "level": "good", "summary": "All calm.", "findings": [], "advice": []}
    write = lambda: c.post(f"{ALERTS}/report", json={"days": 7}, headers=ADMIN)  # noqa: E731
    fake = model(c, answer=report)
    write(), write()
    assert len(fake.asked) == 1
    alerts = agent(send(c, "GET"), "alerts")
    send(c, "PUT", "/alerts", fields(alerts, report="Two sentences {days}."))
    write()
    assert len(fake.asked) == 2 and "Report on the last 7 days. Two sentences {days}." in json.dumps(fake.asked[1]["input"])


def test_the_catalogue_names_the_tools_that_there_are(home):
    c, _ = home
    listing = send(c, "GET")
    assert {s["key"] for s in listing["sources"]} == set(SOURCES)
    for s in listing["sources"]:
        run = type("Run", (), {"home": c.app.state.team.home, "talk": type("T", (), {"when": str, "zone": None})(), "reply": None})()
        names = [t["type"] if isinstance(t, dict) else t.__name__ for t in SOURCES[s["key"]].tools(run)]
        assert names == s["tools"], s["key"]
