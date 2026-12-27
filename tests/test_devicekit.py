"""The kit that draws the local pages of our devices (app/devicekit, made from web/src/kit)."""

import hashlib
import json
import re
from pathlib import Path

import pytest

from app import devicekit as kit
from app.devicekit import card, clean, menu, page, snapshot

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


# ---------------------------------------------------------------- the copy for the gateway


MENU = menu("Greenhouse", [
    {"id": "soil", "title": "Soil", "icon": "flask", "share": True}, {"id": "home", "title": "Home", "icon": "home"},
    {"id": "camera", "title": "Camera", "icon": "camera", "feature": "camera"}], about="Plants", headers={"X-Key": "1"})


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
            {"kind": "rows", "title": "Visits", "items": [{"title": "Cat", "notes": [{"text": "photo"}]}]}]},
        {"id": "camera", "title": "Camera", "icon": "camera", "feature": "camera", "cards": []}]}
    assert clean(view) == view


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
    assert known - {"share"} == {n for n in known if re.search(rf"\b{n}\??:", types)}
    assert set(kit.KINDS) == set(re.findall(r'\{ kind: "(\w+)"', types))
    assert set(kit.TONES) == set(re.findall(r'"(\w+)"', re.search(r"type Tone = (.*);", types).group(1)))
