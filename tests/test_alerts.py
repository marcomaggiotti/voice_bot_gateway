"""The Alerts page: one list for the whole home, and the LangChain agent that reports on it. The agent is the
real one; only OpenAI's API and Cosmos DB are stand-ins."""

import json
import time

import httpx
import pytest

from app.tools.alerts import code_of
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, COSMOS_KEY

NOW = int(time.time())
URL = "/v1/admin/alerts"


def doc(device, type_, id_, ago, **more):
    return {"id": f"{device}-{id_}", "deviceId": device, "type": type_, "ts": NOW - ago, **more}


DOCS = [  # the gateway knows of the two from their status
    doc("attic", "pi_status", "status", 5), doc("hall", "pi_status", "status", 5),
    doc("attic", "motion_alert", "m1", 600, alert_id="motion-20261227-081502", score=3.2, mode="day"),
    doc("hall", "motion_alert", "m1", 600, alert_id="motion-20261227-081502", score=12, mode="night"),
    doc("attic", "pm_alarm", "p1", 20 * 86400, alert_id="pm-pm25-1", metric="pm25", start=NOW - 20 * 86400, active=True, peak=81, threshold=60,
        image=True),
    doc("attic", "pm_alarm", "p2", 7200, alert_id="pm-pm10-2", metric="pm10", start=NOW - 7200, end=NOW - 5400, active=False, peak=70.5, threshold=60),
    doc("attic", "sensor_alert", "s1", 9000, alert_id="sensor-disconnected-3", label="unplugged", start=NOW - 9000, end=NOW - 8000, active=False),
    doc("hall", "pi_outage", "o1", 80000, start=NOW - 80000, end=NOW - 70000, active=False, cause="restarted", home="silent"),
    doc("hall", "pi_outage", "o2", 500, start=NOW - 500, active=True, parts={"camera": "no answer from 192.168.1.40 (aa:bb:cc:dd:ee:01)"}),
    doc("hall", "net_event", "n1", 300, severity="high", kind="port_scan", message="Anna's phone (192.168.1.77) scans the network", ip="192.168.1.77"),
    doc("hall", "net_event", "n2", 200, severity="info", kind="new_device", message="a new device"),
    doc("attic", "motion_alert", "m0", 40 * 86400, alert_id="motion-20261117-081502", score=1),
]


class Home:
    """Cosmos DB with two Pis."""

    def __init__(self):
        self.docs, self.up, self.queries = [dict(d) for d in DOCS], True, 0

    def handler(self, request):
        if not self.up:
            raise httpx.ConnectError("down")
        if request.method == "GET":
            return httpx.Response(404)
        body = json.loads(request.content)
        if request.headers.get("x-ms-documentdb-is-upsert"):
            return httpx.Response(201, json=body)
        self.queries += 1
        given = {p["name"]: p["value"] for p in body["parameters"]}
        rows = self.docs
        if part := request.headers.get("x-ms-documentdb-partitionkey"):
            rows = [d for d in rows if d["deviceId"] == json.loads(part)[0]]
        if "'motion_alert'" in body["query"]:
            assert "IN ('medium', 'high', 'critical')" in body["query"]
            rows = [d for d in rows if d["type"] in ("motion_alert", "pm_alarm", "sensor_alert", "pi_outage") or d.get("severity") in ("medium", "high")]
        elif "'net_summary'" in body["query"] or "'net_event'" in body["query"]:
            rows = [d for d in rows if d["type"] in ("net_summary", "net_event") and f"'{d['type']}'" in body["query"]]
        elif "c.type = 'air'" in body["query"]:
            rows = [{"ts": t, "pm25": 80, "pm10": None if t // 300 % 3 else 90} for t in range(given["@since"], given["@until"], 300)]
        else:
            rows = [{**d, "_ts": NOW} for d in rows if d["type"] == "pi_status"]
        return httpx.Response(200, json={"Documents": [d for d in rows if (d["ts"] >= given.get("@since", 0) and d["ts"] < given["@until"] if "@until" in given else d["ts"] >= given.get("@since", 0) or d.get("active"))]})


class OpenAI:
    """OpenAI's Responses API: calls the tools given, one after the other, then answers."""

    def __init__(self, calls=(), answer="All is calm.", status=200):
        self.calls, self.answer, self.status, self.asked = list(calls), answer, status, []

    def handler(self, request):
        assert request.url.path == "/v1/responses"
        body = json.loads(request.content)
        self.asked.append(body)
        if self.status != 200:
            return httpx.Response(self.status, json={"error": {"message": "secret detail", "type": "x"}})
        done = sum(i.get("type") == "function_call_output" for i in body["input"])
        if done < len(self.calls):
            name, arguments = self.calls[done]
            item = {"type": "function_call", "id": f"fc_{done}", "call_id": f"c{done}", "name": name, "arguments": json.dumps(arguments), "status": "completed"}
        else:
            text = self.answer if isinstance(self.answer, str) else json.dumps(self.answer)
            item = {"type": "message", "id": "m", "role": "assistant", "status": "completed",
                    "content": [{"type": "output_text", "text": text, "annotations": []}]}
        return httpx.Response(200, json={
            "id": f"r{len(self.asked)}", "object": "response", "created_at": NOW, "model": body["model"], "status": "completed", "output": [item],
            "parallel_tool_calls": True, "tool_choice": "auto", "tools": [], "error": None, "incomplete_details": None, "instructions": None,
            "metadata": {}, "usage": {"input_tokens": 100, "output_tokens": 10, "total_tokens": 110,
                                      "input_tokens_details": {"cached_tokens": 0}, "output_tokens_details": {"reasoning_tokens": 0}}})

    def results(self):
        return [json.loads(i["output"]) for i in self.asked[-1]["input"] if i.get("type") == "function_call_output"]


@pytest.fixture
def home(client, monkeypatch):  # noqa: F811
    state = client.app.state
    for name, value in (("cosmos_endpoint", "https://acct.documents.azure.com:443/"), ("cosmos_key", COSMOS_KEY)):
        monkeypatch.setattr(state.settings, name, value)
    backend, real = Home(), state.http
    state.http = httpx.AsyncClient(transport=httpx.MockTransport(backend.handler))
    state.alerts.clock = lambda: NOW
    yield client, backend
    state.http = real


def ai(c, *args, **kwargs):
    fake = OpenAI(*args, **kwargs)
    c.app.state.home_model.http = httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    return fake


def alerts(c, **params):
    r = c.get(URL, params=params, headers=ADMIN)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.parametrize("doc, code", [
    ({"type": "motion_alert"}, "MOVE0"), ({"type": "motion_alert", "score": 4.9, "mode": "day"}, "MOVE1"),
    ({"type": "motion_alert", "score": 5, "mode": "day"}, "MOVE2"), ({"type": "motion_alert", "score": 14.7}, "MOVE2"),
    ({"type": "motion_alert", "score": 20, "mode": "day"}, "MOVE3"), ({"type": "motion_alert", "score": 0, "mode": "night"}, "MOVE4"),
    ({"type": "motion_alert", "score": 45, "mode": "night"}, "MOVE6"),
    ({"type": "pm_peak", "metric": "pm10"}, "PM100"), ({"type": "pm_alarm", "metric": "pm25"}, "PM025"), ({"type": "pm_alarm", "metric": "pm1"}, "PM010"),
    ({"type": "sensor_alert", "problem": "identity"}, "SENS2"), ({"type": "sensor_alert", "problem": "new"}, "SENS0"),
    ({"type": "pi_outage"}, "DEVI1"), ({"type": "pi_outage", "parts": {"air": "silent"}}, "DEVI2"), ({"type": "net_event"}, "NETW0"),
])
def test_the_type_in_the_name_of_an_alert(doc, code):
    """Names are in files that the user saved, so a code never changes its meaning."""
    assert code_of(doc) == code and len(code) == 5


def test_one_list_of_all_alerts(home):
    c, backend = home
    page = alerts(c)
    assert page["counts"] == {"movement": 2, "combined": 0, "air": 2, "sensor": 1, "device": 2, "network": 1}
    assert page["total"] == 8 and page["active"] == 2 and page["report"] is None
    assert [a["ts"] for a in page["alerts"]] == sorted((a["ts"] for a in page["alerts"]), reverse=True)
    by_id = {a["id"]: a for a in page["alerts"]}
    assert len(by_id) == 8, "two cameras in the same second are two alerts"
    assert by_id["hall/motion-20261227-081502"]["detail"] == "12% of the picture moved, night"
    assert "device=hall" in by_id["hall/motion-20261227-081502"]["thumb_url"]
    old = by_id["attic/pm-pm25-1"]
    assert old["active"] and old["level"] == "high" and old["image_url"], "still going on, so it is listed"
    assert "image_url" not in by_id["attic/pm-pm10-2"] and by_id["attic/pm-pm10-2"]["level"] == "medium"
    assert by_id["hall/hall-o1"]["detail"] == "the Pi had restarted, the other devices were silent too"
    assert by_id["hall/hall-o2"]["title"] == "Part not working"
    assert {a["id"]: a["code"] for a in page["alerts"] if a["kind"] == "air"} == {"attic/pm-pm25-1": "PM025", "attic/pm-pm10-2": "PM100"}
    assert by_id["hall/motion-20261227-081502"]["code"] == "MOVE5", "medium, at night"

    before = backend.queries
    assert [a["kind"] for a in alerts(c, kind="air", limit=1, offset=1)["alerts"]] == ["air"] and backend.queries == before, "from memory"
    assert c.get(URL).status_code == 401
    assert c.get(URL, params={"tz": "Mars/Olympus"}, headers=ADMIN).status_code == 422
    assert c.get(URL, params={"kind": "x"}, headers=ADMIN).status_code == 422
    backend.up = False
    assert c.get(URL, params={"days": 30}, headers=ADMIN).status_code == 502


def test_between_two_moments(home):
    c, _ = home
    page = alerts(c, start=NOW - 7200, end=NOW - 600)
    assert [a["id"] for a in page["alerts"]] == ["attic/pm-pm10-2"], "the first moment counts, the last does not, nor an old alarm that goes on"
    assert page["total"] == 1 and page["counts"]["air"] == 1 and page["report"] is None
    assert alerts(c, start=NOW - 41 * 86400, end=NOW - 39 * 86400)["total"] == 1, "longer ago than the periods"
    assert alerts(c)["total"] == 8
    for wrong in ({"start": 5}, {"end": 5}, {"start": 9, "end": 9}, {"start": 0, "end": NOW}):
        assert c.get(URL, params=wrong, headers=ADMIN).status_code == 422


def test_at_a_time_of_the_day(home):
    c, _ = home
    from zoneinfo import ZoneInfo
    from datetime import datetime
    from app.tools.alerts import at_time
    zone = ZoneInfo("Europe/Zurich")
    rows = [{"ts": int(datetime(2026, 12, day, *at, 30, tzinfo=zone).timestamp()), "n": n} for n, (day, at) in enumerate([(27, (23, 10)), (28, (5, 59)), (28, (6, 0)), (28, (12, 0))])]
    found = lambda *times: [r["n"] for r in at_time(rows, *times, zone)]  # noqa: E731
    assert found("22:00", "06:00") == [0, 1, 2], "over midnight, on each day; the last minute counts"
    assert found("06:00", "12:00") == [2, 3] and found("12:01", None) == [0] and found(None, "05:59") == [1] and found(None, None) == [0, 1, 2, 3]
    assert [a["ts"] for a in at_time(rows, "11:00", "11:00", ZoneInfo("UTC"))] == [rows[3]["ts"]], "in the user's time zone"

    minute = datetime.fromtimestamp(NOW - 7200, zone).strftime("%H:%M")
    page = alerts(c, after=minute, before=minute, tz="Europe/Zurich")
    assert "attic/pm-pm10-2" in [a["id"] for a in page["alerts"]] and page["counts"]["movement"] == 0 and page["total"] < 8
    for wrong in ("24:00", "7:00", "x"):
        assert c.get(URL, params={"after": wrong}, headers=ADMIN).status_code == 422


REPORT = {"headline": "Fine dust is high in the attic", "level": "high", "summary": "An alarm goes on.", "advice": ["Open a window."],
          "findings": [{"title": "Air", "text": "Since 20 days.", "level": "high", "alerts": ["attic/pm-pm25-1", "made/up"]}]}


def test_the_agent_reports(home):
    c, backend = home
    fake = ai(c, [("find_alerts", {}), ("count_alerts", {"by": "kind"}), ("devices_now", {}), ("find_alerts", {"kind": "network"})], REPORT)

    def write(**more):
        return c.post(f"{URL}/report", json={"days": 7, "tz": "Europe/Zurich", **more}, headers=ADMIN)
    report = write().json()["report"]
    assert report["headline"] == REPORT["headline"] and report["advice"] == ["Open a window."] and not report["stale"]
    [shown] = report["findings"][0]["alerts"]
    assert shown["id"] == "attic/pm-pm25-1" and shown["thumb_url"], "an invented id is left out"

    first = fake.asked[0]
    assert first["model"] == c.app.state.settings.agent_model and first["reasoning"]["effort"] == "low"
    assert {t["name"] for t in first["tools"]} == {"find_alerts", "count_alerts", "ask_air_agent", "devices_now"}, "none that changes anything"
    assert first["text"]["format"]["type"] == "json_schema" and "Europe/Zurich" in json.dumps(first["input"])
    listed, counts, _, network = fake.results()
    assert listed["total"] == 8 and counts["counts"]["movement"] == 2
    assert network["alerts"][0]["title"] == "Port scan" and "detail" not in network["alerts"][0]
    sent = json.dumps(fake.asked)
    for private in ("192.168", "aa:bb:cc", "Anna", "image?", COSMOS_KEY):
        assert private not in sent, private
    assert "no answer from [address]" in sent

    asked = len(fake.asked)
    write()
    assert len(fake.asked) == asked, "nothing new: the same report"
    assert alerts(c, tz="Europe/Zurich")["report"]["headline"] == REPORT["headline"]
    write(again=True)
    assert len(fake.asked) > asked
    backend.docs.append(doc("hall", "motion_alert", "m9", 5, alert_id="motion-20261227-091502", score=5))
    c.app.state.alerts.clock = lambda: NOW + 60
    assert alerts(c, tz="Europe/Zurich")["report"]["stale"]

    trace = c.app.state.activity.list()[-1]
    assert trace["agent"] == "alerts" and trace["tokens"] == {"input": 500, "output": 50}
    assert [t["name"] for t in trace["tools"]][:2] == ["find_alerts", "count_alerts"] and "Fine dust" in trace["answer"]


def test_questions_about_the_alerts(home):
    c, backend = home
    fake = ai(c, [("count_alerts", {"by": "hour", "kind": "movement"})], "Two movements.")
    ask = lambda text: c.post(f"{URL}/ask", json={"text": text}, headers=ADMIN)  # noqa: E731
    assert ask("How many movements?").json() == {"answer": "Two movements.", "talk": []}
    assert sum(fake.results()[0]["counts"].values()) == 2
    fake = ai(c, answer="Yes.")
    ask("And yesterday?")
    assert "How many movements?" in json.dumps(fake.asked[0]["input"]), "it remembers the conversation"
    assert ask("").status_code == 422 and c.post(f"{URL}/ask", json={"text": "x"}).status_code == 401

    backend.up = False
    c.app.state.alerts._cache.clear()
    fake = ai(c, [("find_alerts", {})], "I could not read the alerts.")
    assert ask("What happened?").json()["answer"] == "I could not read the alerts."
    assert "could not be read" in fake.results()[0]["error"]


def test_when_the_agent_cannot_work(home, monkeypatch):
    c, _ = home
    ask = lambda: c.post(f"{URL}/ask", json={"text": "What happened?"}, headers=ADMIN)  # noqa: E731
    ai(c, status=400)
    r = ask()
    assert r.status_code == 503 and "RequestError" in r.json()["detail"] and "secret" not in r.text
    ai(c, [("find_alerts", {})] * 50)
    assert ask().status_code == 503 and "more specific" in ask().json()["detail"]
    monkeypatch.setattr(c.app.state.settings, "openai_api_key", "")
    assert ask().json()["detail"] == "OPENAI_API_KEY is not set on the gateway" and alerts(c)["agent"] is False
