"""The kit that draws the local pages of our devices (app/devicekit, made from web/src/kit)."""

import hashlib
import json
import re
from pathlib import Path

import pytest

from app import devicekit as kit
from app.devicekit import card, clean, menu, page, permitted, snapshot

SOURCE = Path(__file__).parent.parent / "web" / "src" / "kit"


# ---------------------------------------------------------------- what a device writes


def test_a_card_has_only_what_is_known():
    made = card("tiles", items=({"label": "Moisture", "value": 41.5, "note": None, "badge": {"text": "Dry", "tone": "warning", "title": None}},), text=None)
    assert made == {"kind": "tiles", "items": [{"label": "Moisture", "value": 41.5, "badge": {"text": "Dry", "tone": "warning"}}]}


@pytest.mark.parametrize("parts, why", [
    ({"kind": "tile", "items": []}, "there is no kind 'tile'"),
    ({"kind": "tiles"}, "needs 'items'"),
    ({"kind": "tiles", "items": [{"label": "A", "valeu": 1}]}, "items[0] has no 'valeu'"),
    ({"kind": "tiles", "items": [{"label": "A", "value": 1, "digits": "two"}]}, "items[0].digits must be a number"),
    ({"kind": "tiles", "items": [{"label": "A", "value": float("nan")}]}, "items[0].value"),
    ({"kind": "card", "badge": {"text": "!", "tone": "red"}}, "badge.tone must be one of good"),
    ({"kind": "card", "links": [{"text": "x", "href": "javascript:alert(1)"}]}, "links[0].href must start with"),
    ({"kind": "card", "links": [{"text": "x", "href": "//elsewhere.example"}]}, "links[0].href must start with"),
    ({"kind": "card", "fields": [{"name": "a", "label": "A", "type": "slider", "value": 1}]}, "fields[0].type must be one of switch"),
    ({"kind": "card", "fields": [{"name": "a", "label": "A", "type": "number"}]}, "fields[0] needs 'value'"),
])
def test_a_typing_error_is_found_with_its_place(parts, why):
    with pytest.raises(kit.Unfit, match=re.escape(why)):
        card(**parts)


def test_a_setting_may_have_no_value():
    field = card("card", fields=[{"name": "limit", "label": "Limit", "type": "number", "value": None, "empty": "off"}])["fields"][0]
    assert field == {"name": "limit", "label": "Limit", "type": "number", "value": None, "empty": "off"}


def test_a_log_has_lines_and_a_name():
    made = card("log", "Log", lines=["one", ""], file="air")
    assert made == {"kind": "log", "title": "Log", "lines": ["one", ""], "file": "air"}
    with pytest.raises(kit.Unfit, match="needs 'file'"):
        card("log", lines=[])


def test_a_flow_has_nodes_and_wires():
    nodes = [{"id": "a", "title": "Pump", "at": [0, 0], "tone": "good", "text": {"ago": 1766000100}}, {"id": "b", "title": "Soil", "at": (1, 0)}]
    made = card("flow", "Water", nodes=nodes, wires=[{"from": "a", "to": "b", "active": True}], rows=["Watering"])
    assert made["nodes"][1]["at"] == [1, 0] and made["wires"] == [{"from": "a", "to": "b", "active": True}] and made["rows"] == ["Watering"]
    with pytest.raises(kit.Unfit, match=re.escape("nodes[0] needs 'at'")):
        card("flow", nodes=[{"id": "a", "title": "Pump"}], wires=[])


def test_a_live_view_has_an_address():
    assert card("live", "Camera", src="/live.jpg", alt="Garden")["src"] == "/live.jpg"
    with pytest.raises(kit.Unfit, match="src must start with"):
        card("live", src="javascript:x", alt="")


def test_page_and_menu():
    made = page([card("card", "A"), None], every=5, controls=[{"param": "hours", "label": "Period", "value": 24, "options": [{"value": 24, "label": "24 h"}]}])
    assert [c["title"] for c in made["cards"]] == ["A"] and made["every"] == 5 and made["controls"][0]["param"] == "hours"
    with pytest.raises(kit.Unfit, match=re.escape("menu.pages[0] needs 'icon'")):
        menu("Greenhouse", [{"id": "soil", "title": "Soil"}])


def test_the_agents_with_a_problem_come_first():
    made = kit.agents([{"name": "Lights", "state": "off"}, {"name": "Radio", "state": "running", "detail": "Jazz", "updated": 1766000100},
                       {"agent": "camera", "state": "error", "last_error": "no camera"}, {"name": "New", "state": "dreaming"}])
    assert [(r["title"], r["tone"], r["badge"]) for r in made["items"]] == [
        ("camera", "critical", "Problem"), ("New", "off", "Unknown"), ("Radio", "good", "Running"), ("Lights", "off", "Off")]
    assert made["items"][0]["text"] == "no camera" and made["items"][2]["notes"] == ["Jazz", {"text": "updated", "ago": 1766000100}]


def test_an_item_can_open():
    made = kit.agents([{"name": "Radio", "state": "running", "card": card("facts", text="Plays music.", items=[{"label": "Station", "value": "Jazz"}])}])
    assert made["items"][0]["card"] == {"kind": "facts", "text": "Plays music.", "items": [{"label": "Station", "value": "Jazz"}]}
    with pytest.raises(kit.Unfit, match=re.escape("items[0].card can't be another list")):
        card("rows", items=[{"title": "Radio", "card": card("rows", items=[])}])
    with pytest.raises(kit.Unfit, match=re.escape("items[0].card has no 'valeu'")):
        card("rows", items=[{"title": "Radio", "card": {"kind": "card", "valeu": 1}}])


# ---------------------------------------------------------------- the copy for the gateway


MENU = menu("Greenhouse", [
    {"id": "soil", "title": "Soil", "icon": "flask", "share": True}, {"id": "home", "title": "Home", "icon": "home"},
    {"id": "camera", "title": "Camera", "icon": "camera"}], about="Plants", headers={"X-Key": "1"})


def soil(*cards):
    return lambda name: page(cards) if name == "soil" else pytest.fail(f"{name} is not shared")


def test_only_what_is_marked_leaves_the_device():
    view = snapshot(MENU, soil(
        card("card", "Water", share=True, text="Runs for 10 seconds.", save={"path": "/api/settings"}, stamp=3,
             links=[{"text": "Log", "href": "/log"}, {"text": "Guide", "href": "https://example.com"}],
             actions=[{"label": "Water now", "path": "/api/water"}],
             fields=[{"name": "every", "label": "Every", "type": "number", "value": 12.0, "unit": "hours"}, {"name": "on", "label": "On", "type": "switch", "value": True},
                     {"name": "mode", "label": "Mode", "type": "choice", "value": "a", "options": [{"value": "a", "label": "Automatic"}]},
                     {"name": "limit", "label": "Limit", "type": "number", "value": None, "empty": "none"}]),
        card("rows", "Visits", share=True, items=[{"title": "Cat", "image": "/cat.jpg", "href": "/cat", "notes": [{"text": "photo", "href": "/cat.jpg"}]}]),
        card("gallery", "Photos", share=True, items=[{"title": "Cat", "image": "/cat.jpg"}]), card("card", "Secret", text="hush")), port=8080, more=None)
    assert view == {"title": "Greenhouse", "about": "Plants", "port": 8080, "pages": [
        {"id": "soil", "title": "Soil", "icon": "flask", "cards": [
            {"kind": "facts", "title": "Water", "text": "Runs for 10 seconds.", "links": [{"text": "Guide", "href": "https://example.com"}],
             "items": [{"label": "Every", "value": "12 hours"}, {"label": "On", "value": "On"}, {"label": "Mode", "value": "Automatic"}, {"label": "Limit", "value": "none"}]},
            {"kind": "rows", "title": "Visits", "items": [{"title": "Cat", "notes": [{"text": "photo"}]}]}]}]}
    assert clean(view) == view


VOLUME = {"name": "volume", "label": "Volume", "type": "number", "value": 40, "min": 0, "max": 100, "away": True}
STATION = {"name": "station", "label": "Station", "type": "select", "value": "jazz", "options": [{"value": "jazz", "label": "Jazz"}, {"value": 1, "label": "One"}]}


def radio(**parts):
    """The programs of a device; its radio can be opened."""
    inside = dict({"items": [{"label": "Plays", "value": "Jazz"}], "share": True, "save": {"path": "/api/radio"}, "stamp": 7,
                   "fields": [VOLUME, STATION], "actions": [{"label": "Restart", "path": "/api/restart", "away": True}, {"label": "Reset", "path": "/api/reset"}]}, **parts)
    return kit.agents([{"name": "Radio", "state": "running", "card": card("facts", **inside)}], share=True)


def test_what_is_marked_works_from_the_gateway_too():
    view = snapshot(MENU, soil(radio()))
    away = {k: v for k, v in VOLUME.items() if k != "away"}
    assert view["pages"][0]["cards"][0]["items"] == [{"title": "Radio", "tone": "good", "badge": "Running", "notes": [], "card": {
        "kind": "facts", "items": [{"label": "Plays", "value": "Jazz"}, {"label": "Station", "value": "Jazz"}],
        "save": {"path": "/api/radio"}, "stamp": 7, "fields": [away], "actions": [{"label": "Restart", "path": "/api/restart"}]}}]
    assert clean(view) == view
    nothing_to_press = snapshot(MENU, soil(radio(fields=[STATION], actions=[])))["pages"][0]["cards"][0]["items"][0]["card"]
    assert set(nothing_to_press) == {"kind", "items"}
    assert "card" not in snapshot(MENU, soil(radio(share=False)))["pages"][0]["cards"][0]["items"][0]


def asks(path, body=None, method="PUT", cards=None):
    return permitted(MENU, soil(*(cards or [radio()])), {"id": 1, "method": method, "path": path, "body": body})


def test_a_device_does_what_one_of_its_pages_offers():
    assert asks("/api/radio", {"volume": 55}) == ("PUT", "/api/radio", {"volume": 55})
    assert asks("/api/restart", method="POST") == ("POST", "/api/restart", None)
    now = card("card", "Water", share=True, actions=[{"label": "Now", "path": "/api/water", "method": "PUT", "body": {"seconds": 10}, "away": True}],
               fields=[dict(VOLUME, name="limit", empty="none", save={"path": "/api/limit", "method": "POST"})])
    assert asks("/api/water", {"seconds": 10}, cards=[now]) == ("PUT", "/api/water", {"seconds": 10})
    assert asks("/api/limit", {"limit": None}, "POST", cards=[now]) == ("POST", "/api/limit", {"limit": None})


@pytest.mark.parametrize("path, body, method, why", [
    ("/api/radio", {"volume": 101}, "PUT", "Volume must be a number from 0 to 100."),
    ("/api/radio", {"volume": True}, "PUT", "Volume must be a number"), ("/api/radio", {"volume": "55"}, "PUT", "Volume must be a number"),
    ("/api/radio", {"volume": None}, "PUT", "Volume must be a number"),
    ("/api/radio", {"volume": 5, "station": "jazz"}, "PUT", "does not offer that"), ("/api/radio", {"station": "jazz"}, "PUT", "does not offer that"),
    ("/api/radio", {"volume": 5}, "DELETE", "does not offer that"), ("/api/radio", [], "PUT", "does not offer that"), ("/api/radio", None, "PUT", "does not offer that"),
    ("/api/reset", None, "POST", "does not offer that"), ("/api/restart", {"now": True}, "POST", "does not offer that"),
    ("/api/other", {"volume": 5}, "PUT", "does not offer that"), (None, None, None, "does not offer that")])
def test_anything_else_is_refused(path, body, method, why):
    with pytest.raises(kit.Unfit, match=re.escape(why)):
        asks(path, body, method)


def test_what_is_not_shared_or_not_possible_now_is_refused():
    for cards in ([radio(share=False)], [dict(radio(), share=False)]):
        with pytest.raises(kit.Unfit, match="does not offer that"):
            asks("/api/radio", {"volume": 5}, cards=cards)
    off = radio(actions=[{"label": "Restart", "path": "/api/restart", "away": True, "off": True}])
    with pytest.raises(kit.Unfit, match="“Restart” is not possible right now"):
        asks("/api/restart", method="POST", cards=[off])
    for bad in (None, 5, [], "x"):
        with pytest.raises(kit.Unfit):
            permitted(MENU, soil(radio()), bad)


@pytest.mark.parametrize("field, good, bad", [
    ({"type": "switch", "value": True}, [True, False], [1, "on", None]),
    (dict(STATION, away=True), ["jazz", 1], ["rock", True, 1.0, None, ["jazz"]]),
    ({"type": "text", "value": "a"}, ["b", "x" * 500], ["", "  ", 5, "x" * 501]),
    ({"type": "number", "value": 1, "empty": "off"}, [None, -7.5], ["7", True])])
def test_the_values_that_fit_a_setting(field, good, bad):
    cards = [card("card", share=True, save={"path": "/api/x"}, fields=[dict({"name": "it", "label": "It", "away": True}, **{**field, "name": "it"})])]
    for value in good:
        assert asks("/api/x", {"it": value}, cards=cards)[2] == {"it": value}
    for value in bad:
        with pytest.raises(kit.Unfit, match="must be"):
            asks("/api/x", {"it": value}, cards=cards)


def test_a_long_chart_is_thinned_and_keeps_its_peaks():
    rows = [[i * 60, 10.0 if i != 500 else None, 80.0 if i == 700 else 12.0] for i in range(1000)]
    chart = card("chart", "Moisture", share=True, series=[{"name": "Moisture"}, {"name": "peak", "of": 0}], rows=rows, since=0, until=60000)
    thin = snapshot(MENU, soil(chart))["pages"][0]["cards"][0]["rows"]
    assert len(thin) == 112 and thin[0] == [0, 10.0, 12.0] and max(r[2] for r in thin) == 80.0


def test_what_is_too_long_is_left_out():
    long = card("table", "Log", share=True, columns=[{"title": "Text"}], rows=[["x" * 200]] * 500)
    view = snapshot(MENU, soil(card("card", "Water", share=True), long))
    assert [c["title"] for c in view["pages"][0]["cards"]] == ["Water", "Log"] and len(json.dumps(view)) < kit.VIEW_BYTES
    assert view["pages"][0]["cards"][1]["kind"] == "card" and "Too long" in view["pages"][0]["cards"][1]["text"]
    many = [card("card", str(i), share=True, text="x" * 2000) for i in range(20)]
    assert snapshot(MENU, soil(*many))["pages"] == []


# ---------------------------------------------------------------- what the gateway lets in


def view_of(*cards, **more):
    return {"title": "Greenhouse", "pages": [{"id": "soil", "title": "Soil", "icon": "flask", "cards": list(cards)}], **more}


def test_what_does_not_fit_is_dropped_and_the_rest_stays():
    out = clean(view_of(
        {"kind": "tiles", "items": [{"label": "A", "value": 1, "new": "x"}, {"value": 2}, "bad"], "html": "<b>"},
        {"kind": "hologram", "title": "Later", "items": 3}, {"kind": "tiles"}, "bad", {"kind": 5},
        {"kind": "table", "columns": [{"title": "A"}, {"title": "B"}], "rows": [[{"text": "x", "tone": "pink"}, [1]], 7]},
        port="8080", pages_="x"))
    assert "port" not in out and "pages_" not in out
    assert out["pages"][0]["cards"] == [
        {"kind": "tiles", "items": [{"label": "A", "value": 1}]}, {"kind": "newer", "title": "Later"},
        {"kind": "table", "columns": [{"title": "A"}, {"title": "B"}], "rows": [[{"text": "x"}, None]]}]


def test_nothing_that_runs_gets_in():
    out = clean(view_of({"kind": "rows", "items": [{"title": "x", "href": "javascript:alert(1)", "image": "data:text/html,x"}]},
                        {"kind": "card", "links": [{"text": "x", "href": " javascript:alert(1)"}]}))
    assert "javascript" not in json.dumps(out) and "data:" not in json.dumps(out)


@pytest.mark.parametrize("bad", [None, 5, "x", [], {}, {"title": "x"}, {"title": "x", "pages": "y"}, view_of({"kind": "card", "text": "x" * 2000}, *[{"kind": "card", "text": "y" * 2000}] * 39)])
def test_what_is_not_a_view_is_refused(bad):
    with pytest.raises(kit.Unfit):
        clean(bad)


# ---------------------------------------------------------------- the files


def test_the_files_of_the_page():
    status, headers, body = kit.asset("kit.js")
    assert status == 200 and headers["Content-Type"].startswith("text/javascript") and headers["Cache-Control"] == "no-cache" and body
    assert kit.asset("kit.js", headers["ETag"])[::2] == (304, b"")
    for name in ("../__init__.py", "../static/kit.js", "/etc/passwd", "seal.json", "", "nothing.css"):
        assert kit.asset(name)[0] == 404


def test_the_kit_was_built_from_its_source():
    """After a change in web/src/kit or in app/devicekit: `npm run kit` in web/, also for the devices."""
    sources = hashlib.sha256()
    for file in sorted(SOURCE.iterdir(), key=lambda f: f.name):
        sources.update(file.read_bytes())
    seal = json.loads((Path(kit.FOLDER) / "seal.json").read_text())
    assert seal["source"] == sources.hexdigest() and kit.changed() == []


def test_the_page_knows_every_name_that_a_device_can_use():
    """types.ts is the other half of the schema."""
    types = (SOURCE / "types.ts").read_text()

    def names(shape):
        if isinstance(shape, dict):
            for name, part in shape.items():
                yield name.rstrip("!")
                yield from names(part)
        elif isinstance(shape, (list, tuple)):
            for part in shape:
                yield from names(part)

    known = {n for shape in (kit.COMMON, *kit.KINDS.values(), kit.CONTROL, kit.ENTRY, kit.MENU) for n in names(shape)}
    assert known - {"share", "away"} == {n for n in known if re.search(rf"\b{n}\??:", types)}
    assert set(kit.KINDS) == set(re.findall(r'\{ kind: "(\w+)"', types))
    assert set(kit.TONES) == set(re.findall(r'"(\w+)"', re.search(r"type Tone = (.*);", types).group(1)))
