"""The agents that talk to each other: alerts agent -> air agent -> weather agent. The agents are the real ones;
OpenAI, the weather service and Cosmos DB are stand-ins."""

import json
import math
import time

import httpx
import pytest

from app.tools import outdoors
from app.tools.outdoors import NoWeather, Outdoors, by_hour, compared
from tests.test_alerts import OpenAI, doc
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, COSMOS_KEY

NOW = int(time.time())
H = 3600
START = NOW // H * H - 24 * H
ALERTS, AIR = "/v1/admin/alerts", "/v1/admin/air/ask"
local = lambda ts: time.strftime("%Y-%m-%dT%H:%M", time.gmtime(ts))  # noqa: E731
DAY = {"start": local(START), "end": local(NOW)}
outside_pm = lambda ts: 10 + 5 * math.sin(ts / H / 3)  # noqa: E731


class World:
    """Cosmos DB with two Pis, of which one has an air sensor, and Open-Meteo."""

    def __init__(self):
        air = [{"agent": "air", "state": "running"}, {"agent": "camera", "state": "running"}]
        self.docs = [doc("attic", "pi_status", "status", 5, agents=air), doc("hall", "pi_status", "status", 5, agents=air[1:]),
                     doc("attic", "pm_alarm", "p", 7200, alert_id="pm-pm25-1", metric="pm25", start=NOW - 7200, end=NOW - 5400, active=False,
                         peak=71, threshold=60)]
        self.weather, self.refuse = [], {}  # requests; by host, the status it answers with

    def handler(self, request):
        host = request.url.host
        if "open-meteo" not in host:
            return self.cosmos(request)
        self.weather.append(request)
        if host in self.refuse:
            return httpx.Response(self.refuse[host], json={"error": True, "reason": "x"})
        asked = dict(request.url.params)
        if host.startswith("geocoding"):
            return httpx.Response(200, json={"results": [{"latitude": 47.4, "longitude": 8.5, "name": asked["name"]}]
                                             if asked["name"] != "Nowhere" else []})
        assert asked["timeformat"] == "unixtime" and asked["timezone"] == "GMT" and asked["latitude"] == "47.4"
        first, last = (time.mktime(time.strptime(asked[k], "%Y-%m-%d")) - time.timezone for k in ("start_date", "end_date"))
        hours = [int(first) + i * H for i in range(int(last - first) // H + 24)]
        value = {"pm2_5": outside_pm, "pm10": lambda ts: None, "temperature_2m": lambda ts: -outside_pm(ts), "precipitation": lambda ts: 0.5}
        return httpx.Response(200, json={"hourly": {"time": hours, **{
            name: [value.get(name, lambda ts: 7)(ts) for ts in hours] for name in asked["hourly"].split(",")}}})

    def cosmos(self, request):
        if request.method == "GET":
            return httpx.Response(404)
        body = json.loads(request.content)
        if request.headers.get("x-ms-documentdb-is-upsert"):
            return httpx.Response(201, json=body)
        given = {p["name"]: p["value"] for p in body["parameters"]}
        part = json.loads(request.headers.get("x-ms-documentdb-partitionkey", "[null]"))[0]
        if "c.type = 'air'" in body["query"]:
            rows = [{"ts": t, "pm25": round(outside_pm(t // H * H) / 2, 1), "pm10": None} for t in range(given["@since"], given["@until"], 600)
                    if part == "attic" and t >= START]
        elif "'motion_alert'" in body["query"]:
            rows = [d for d in self.docs if d["type"] == "pm_alarm" and part in (None, d["deviceId"])]
        else:
            rows = [{**d, "_ts": NOW} for d in self.docs if d["type"] == "pi_status"]
        return httpx.Response(200, json={"Documents": rows})


class Models:
    """OpenAI, asked by three agents: each is known by its tools and has a script of its own."""

    TOOLS = {"find_alerts": "alerts", "indoor_air": "air", "outdoor_weather": "weather"}

    def __init__(self, **scripts):
        self.agents, self.n = {name: OpenAI(calls, answer) for name, (calls, answer) in scripts.items()}, 0

    def handler(self, request):
        body = json.loads(request.content)
        agent = next(self.TOOLS[t["name"]] for t in body["tools"] if t["name"] in self.TOOLS)
        self.n += 1
        return httpx.Response(200, json={**self.agents[agent].handler(request).json(), "id": f"r{self.n}"})  # as OpenAI's, one of a kind

    def results(self, agent):
        return self.agents[agent].results()


@pytest.fixture
def world(client, monkeypatch):  # noqa: F811
    state = client.app.state
    for name, value in (("cosmos_endpoint", "https://acct.documents.azure.com:443/"), ("cosmos_key", COSMOS_KEY)):
        monkeypatch.setattr(state.settings, name, value)
    monkeypatch.setitem(state.runtime.values, "home_location", "Zurich")
    there, real = World(), state.http
    state.http = httpx.AsyncClient(transport=httpx.MockTransport(there.handler))

    def ai(**scripts):
        models = Models(**scripts)
        state.home_model.http = httpx.AsyncClient(transport=httpx.MockTransport(models.handler))
        return models
    yield client, there, ai
    state.http = real


def ask(c, text, url=AIR, status=200, **params):
    r = c.post(url, json={"text": text}, headers=ADMIN, params=params)
    assert r.status_code == status, r.text
    return r.json()


COMPARE = [("indoor_air", DAY), ("ask_weather_agent", {"question": "How was the weather?"}), ("compare_with_outdoors", {})]


def test_three_agents_talk_about_an_air_alarm(world):
    c, there, ai = world
    models = ai(alerts=([("find_alerts", {}), ("ask_air_agent", {"question": "What caused the alarm in the attic?"})], "It came from outside."),
                air=([("air_alarms", {}), *COMPARE], "It follows the dust outside."),
                weather=([("outdoor_weather", DAY)], "Cold and still."))
    answer = ask(c, "Why was there an air alarm?", f"{ALERTS}/ask")
    assert answer["answer"] == "It came from outside."
    assert answer["talk"] == [
        {"from": "Alerts agent", "to": "Air agent", "question": "What caused the alarm in the attic?", "answer": "It follows the dust outside.", "error": None},
        {"from": "Air agent", "to": "Weather agent", "question": "How was the weather?", "answer": "Cold and still.", "error": None}]

    alarms, inside, told, result = models.results("air")
    assert [a["id"] for a in alarms] == ["attic/pm-pm25-1"] and alarms[0]["title"] == "PM2.5 alarm"
    assert inside["device"] == "attic" and inside["average"]["pm10"] is None and inside["highest"]["pm25"]["value"] <= 7.5
    assert told == {"answer": "Cold and still.", "hours_attached": 25}
    assert result["hours_compared"] >= 24 and result["indoor_divided_by_outdoor"] == {"pm25": 0.5, "pm10": None}
    of = result["correlation_of_indoor_pm25_with_outdoor"]
    assert of["pm25"] > 0.99 and of["temperature"] < -0.99 and of["pm10"] is None and of["wind"] is None, "null when it never changed"
    assert len(result["highest_indoor_hours"]) == 5 and result["highest_indoor_hours"][0]["outdoor"]["pm25"] > 14
    assert models.results("alerts")[-1] == {"answer": "It follows the dust outside."}

    tools = {name: {t["name"] for t in fake.asked[0]["tools"]} for name, fake in models.agents.items()}
    assert tools["weather"] == {"outdoor_weather"}, "only it reads the weather, and nothing at home"
    assert tools["air"] == {"indoor_air", "air_alarms", "ask_weather_agent", "compare_with_outdoors"}
    assert "Zurich" not in json.dumps([fake.asked for fake in models.agents.values()]), "the town stays between the gateway and the weather service"
    trace = c.app.state.activity.list()[-1]
    assert trace["agent"] == "alerts" and trace["tokens"]["output"] == 100, "of all three"
    assert {"outdoor_weather", "ask_weather_agent", "ask_air_agent"} <= {t["name"] for t in trace["tools"]}


def test_the_report_has_what_the_agents_said(world):
    c, _, ai = world
    report = {"headline": "One air alarm", "level": "medium", "summary": "It ended.", "findings": [], "advice": []}
    ai(alerts=([("ask_air_agent", {"question": "Why?"})], report), air=([], "Cooking, I think."))
    written = c.post(f"{ALERTS}/report", json={"days": 7}, headers=ADMIN).json()["report"]
    assert written["headline"] == "One air alarm" and written["talk"][0]["answer"] == "Cooking, I think."
    assert c.get(ALERTS, params={"days": 7}, headers=ADMIN).json()["report"]["talk"] == written["talk"], "also when the page is opened later"


def test_the_air_agent_can_be_asked_directly(world):
    c, there, ai = world
    models = ai(air=(COMPARE, "Half of what is outside."), weather=([("outdoor_weather", DAY)], "Still air."))
    answer = ask(c, "Does it come from outside?", device="attic")
    assert answer["answer"] == "Half of what is outside." and [m["to"] for m in answer["talk"]] == ["Weather agent"]
    assert "device attic" in json.dumps(models.agents["air"].asked[0]["input"])
    requests = len(there.weather)
    models = ai(air=(COMPARE, "The same."), weather=([("outdoor_weather", DAY)], "Still air."))
    ask(c, "And now?", device="attic")
    assert "Does it come from outside?" in json.dumps(models.agents["air"].asked[0]["input"]) and len(there.weather) == requests, "from memory"
    assert c.app.state.activity.list()[-1]["agent"] == "air"
    assert c.post(AIR, json={"text": "x"}).status_code == 401


def test_what_the_air_agent_is_told_when_something_is_missing(world, monkeypatch):
    c, there, ai = world
    errors = lambda models: [r.get("error", "") for r in models.results("air")]  # noqa: E731
    monkeypatch.setitem(c.app.state.runtime.values, "home_location", " ")
    models = ai(air=(COMPARE, "From the readings alone."))
    answer = ask(c, "Why?", device="attic")
    assert answer["talk"][0]["answer"] is None and "Settings" in answer["talk"][0]["error"]
    assert errors(models)[0] == "" and "Settings" in errors(models)[1] and "first read" in errors(models)[2] and not there.weather

    models = ai(air=([("indoor_air", {**DAY, "device": "hall"}), ("indoor_air", {"start": "yesterday", "end": "now"}),
                      ("indoor_air", {"start": DAY["end"], "end": DAY["start"]}), ("indoor_air", {"start": "2020-01-01", "end": "2020-01-02"})], "?"))
    ask(c, "Why?", device="attic")
    assert [bool(e) for e in errors(models)] == [True] * 4
    assert "attic" in errors(models)[0] and "2026-12-27T08:00" in errors(models)[1] and "no readings" in errors(models)[3]

    models = ai(air=([("ask_weather_agent", {"question": str(i)}) for i in range(9)], "Enough."), weather=([], "Still air."))
    monkeypatch.setitem(c.app.state.runtime.values, "home_location", "Zurich")
    assert len(ask(c, "Why?", device="attic")["talk"]) == 8 and "enough" in errors(models)[-1], "they do not talk without end"


@pytest.mark.anyio
async def test_the_weather_service():
    there, town = World(), ["Zurich"]
    http = httpx.AsyncClient(transport=httpx.MockTransport(there.handler))
    weather = Outdoors(lambda: town[0], lambda: http, lambda: NOW)

    async def fails(start=NOW - 10 * H, end=NOW):
        with pytest.raises(NoWeather) as why:
            await weather.hours(start, end)
        return str(why.value)

    hours = await weather.hours(NOW - 5 * H, NOW)
    assert len(hours) == 6 and set(next(iter(hours.values()))) == set(outdoors.UNITS) and max(hours) == NOW // H * H
    assert "91 days" in await fails(NOW - 200 * 86400, NOW - 150 * 86400)
    assert min(await weather.hours(NOW - 200 * 86400, NOW)) >= NOW - 91 * 86400 - H
    assert max(await weather.hours(NOW, NOW + 30 * 86400)) <= NOW + 6 * 86400

    weather._cache.clear()
    there.refuse = {"air-quality-api.open-meteo.com": 500}
    assert "pm25" not in next(iter((await weather.hours(NOW - 5 * H, NOW)).values())), "the weather without the dust"
    there.refuse = {"api.open-meteo.com": 429}
    assert "refuses more requests" in await fails()
    there.refuse = {"api.open-meteo.com": 400}
    assert "(400)" in await fails()
    town[0] = "Nowhere"
    assert "does not know" in await fails()


def test_a_comparison_needs_enough_hours():
    when = lambda ts: time.strftime("%H:%M", time.gmtime(ts))  # noqa: E731
    readings = [{"ts": i * 600, "pm25": 5 + i % 7, "pm10": 9} for i in range(30)]
    inside = by_hour(readings)
    assert len(inside) == 5 and inside[0]["pm10"] == 9
    outside = {h * H: dict.fromkeys(outdoors.UNITS, h) for h in range(48)}
    result = compared(inside, outside, when)
    assert set(result["correlation_of_indoor_pm25_with_outdoor"].values()) == {None} and "at least 12 hours" in result["about_the_correlations"]
    assert "no hour in common" in compared(inside, {99 * H: outside[0]}, when)["error"]
