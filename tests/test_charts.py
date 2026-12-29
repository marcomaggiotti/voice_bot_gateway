"""The charts that the user puts on the Cat page: stored, changed, and never overwritten by an older window."""

import json
import re
from pathlib import Path
from typing import get_args

import httpx
import pytest

from app import charts
from tests.test_gateway import client  # noqa: F401 (fixture)
from tests.test_sentinel_alerts import ADMIN, sentinel_app  # noqa: F401 (fixture)

URL = "/v1/admin/charts/cat"
DONUT = {"id": "a1", "type": "donut", "by": "part", "measures": ["cat"]}


@pytest.fixture
def store(sentinel_app):  # noqa: F811
    c, _, _ = sentinel_app
    kept = {}

    def cosmos(request):
        if request.method == "GET":
            doc = kept.get(request.url.path.rsplit("/", 1)[1])
            return httpx.Response(200, json=doc) if doc else httpx.Response(404)
        doc = json.loads(request.content)
        kept[doc["id"]] = doc
        return httpx.Response(201, json=doc)
    c.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(cosmos))
    return c, kept


def put(c, items, version, status=200):
    r = c.put(URL, json={"charts": items, "version": version}, headers=ADMIN)
    assert r.status_code == status, r.text
    return r.json()


def test_add_edit_remove(store):
    c, kept = store
    assert c.get(URL, headers=ADMIN).json() == {"charts": None, "version": 0}, "nothing changed yet"
    first = put(c, [DONUT, {**DONUT, "id": "b2", "type": "isoline", "by": "weekday", "note": "In summer."}], 0)
    assert first["version"] == 1 and c.get(URL, headers=ADMIN).json() == first
    assert kept["charts-cat"]["deviceId"] == ".gateway" and kept["charts-cat"]["ttl"] == -1
    assert put(c, [], 1)["charts"] == [], "all removed is not the same as never changed"
    assert put(c, None, 2)["charts"] is None


def test_an_older_window_does_not_overwrite(store):
    c, _ = store
    put(c, [DONUT], 0)
    assert "another window" in put(c, [], 0, 409)["detail"]
    assert c.get(URL, headers=ADMIN).json()["charts"][0]["id"] == "a1"


@pytest.mark.parametrize("bad", [
    {"type": "hologram"}, {"by": "moon"}, {"measures": []}, {"measures": ["dog"]}, {"id": "A/1"}, {"title": "x" * 81}, {"script": "x"}])
def test_what_cannot_be(store, bad):
    put(store[0], [{**DONUT, **bad}], 0, 422)


def test_limits_and_key(store):
    c, _ = store
    put(c, [DONUT, DONUT], 0, 422)
    put(c, [{**DONUT, "id": f"c{i}"} for i in range(charts.MOST + 1)], 0, 422)
    assert c.get(URL).status_code == 401 and c.get("/v1/admin/charts/dog", headers=ADMIN).status_code == 422


def test_the_dashboard_has_the_same_styles():
    text = Path("web/src/charts/catalogue.ts").read_text()
    assert set(re.findall(r'\btype: "(\w+)"', text)) == set(get_args(charts.Style))
