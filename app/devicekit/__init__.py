"""The page of a device: described here in Python, drawn by the kit (static/kit.js).

This folder is the same in every device. It is made in the repo voice_bot_gateway, `npm run kit` in web/:
change it there. It needs nothing but Python 3.7.

A device answers these requests, in whatever web server it has:

    GET /                asset("index.html")
    GET /kit/<name>      asset(name)
    GET /api/ui          menu("Greenhouse", [{"id": "soil", "title": "Soil", "icon": "flask"}])
    GET /api/ui/<page>   page([card(...), ...], every=30)      seconds between two looks

    card("tiles", items=[{"label": "Moisture", "value": 41.5, "unit": "%", "digits": 0,
                          "badge": {"text": "Dry", "tone": "warning"}}])
    card("chart", "Moisture", note="%", unit="%", span=20, series=[{"name": "Moisture"}],
         rows=[[1766000100, 41.5], [1766000400, 41.2]], since=1766000000, until=1766000600)
    card("card", "Water", text="Runs for 10 seconds.",
         actions=[{"label": "Water now", "path": "/api/water", "done": "Done."}],
         fields=[{"name": "every", "label": "Every, hours", "type": "number", "value": 12, "min": 1, "max": 48}],
         save={"path": "/api/settings"})                       gets {"every": 6} with PUT when it is changed

The kinds of cards, and what each can have, are in KINDS and COMMON below. A text that needs a colour, a link,
a picture or a moment is a PART: {"text": "Report", "href": "/report"}, {"ago": 1766000100}. Colours are
called by what they mean: TONES. `card`, `page` and `menu` refuse a name they do not know, so that a typing
error shows in the device's tests and not as something missing on its page.

An item of a "rows" card can have a card of its own, which opens with a click: `card=card("facts", ...)`.

The gateway shows a copy of the pages and cards marked `share=True`, see snapshot(). Nothing else leaves
the device, so mark only what may. In the copy settings are plain text and buttons are left out, but for those
marked `away=True`: these work there too. The device then asks the gateway for changes, and permitted() says
whether one of its own pages offers what came.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os

FOLDER = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(FOLDER, "static")
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8"}
TONES = ("good", "info", "warning", "serious", "critical", "off")
VIEW_BYTES = 24000  # a copy for the gateway is not longer than this
VIEW_MOMENTS = 120  # nor are the lines of its charts


class Unfit(ValueError):
    """Says where a description is wrong, and why."""


# ---------------------------------------------------------------- what there is
# A shape is a function that returns the value or raises; {name: shape}, with "!" after a name that must be
# there; [shape, how many at most]; or a tuple of shapes, of which one has to fit.


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("must be a number")  # not NaN either: JSON has none
    return value


def _text(limit):
    def text(value):
        if not isinstance(value, str):
            _number(value)
        return str(value)[:limit]
    return text


def _flag(value):
    if not isinstance(value, bool):
        raise ValueError("must be True or False")
    return value


def _nothing(value):
    if value is not None:
        raise ValueError("must be None")
    return None


def _json(value):
    json.dumps(value)
    return value


def _one_of(*known):
    def one_of(value):
        if value not in known:
            raise ValueError("must be one of " + ", ".join(known))
        return value
    return one_of


INSIDE = object()  # a card in an item of another one, see _fit_inside


def _link(value):
    """Another page, a file of the device or something on the web; nothing that runs in the browser."""
    if not isinstance(value, str) or not value.lower().startswith(("https://", "http://", "/", "#")) or value.startswith("//"):
        raise ValueError("must start with /, # or https://")
    return value[:500]


SHORT, LONG = _text(120), _text(2000)
SCALAR = (_nothing, _flag, _number, LONG)
PART = (_nothing, _number, LONG, {"text": LONG, "tone": _one_of(*TONES), "title": LONG, "href": _link, "image": _link,
                                  "time": _number, "ago": _number})
REQUEST = {"path!": _link, "method": _one_of("POST", "PUT", "DELETE"), "done": LONG,
           "wait": {"seconds!": _number, "busy!": SHORT, "late!": LONG}}
OPTIONS = [{"value!": SCALAR, "label!": SHORT}, 60]
FIELD = {"name!": SHORT, "label!": SHORT, "type!": _one_of("switch", "choice", "select", "number", "text"), "value!": SCALAR,
         "options": OPTIONS, "min": _number, "max": _number, "step": _number, "unit": SHORT, "empty": SHORT, "hint": LONG,
         "save": REQUEST, "away": _flag}
COMMON = {
    "title": SHORT, "note": PART, "badge": PART, "text": LONG, "commands": [LONG, 10], "links": [PART, 10],
    "actions": [dict(REQUEST, **{"label!": SHORT, "body": _json, "confirm": LONG, "main": _flag, "off": _flag, "away": _flag}), 10],
    "fields": [FIELD, 30], "save": REQUEST,
    "stamp": SCALAR,  # changes when what an action with `wait` asked for is there
    "half": _flag,    # two next to each other where there is room
    "empty": LONG,    # said when there is nothing in it
    "share": _flag,   # the gateway may show it
}
KINDS = {
    "card": {},
    "tiles": {"items!": [{"label!": SHORT, "value": PART, "unit": SHORT, "digits": _number, "badge": PART, "note": PART,
                          "percent": _number, "tone": _one_of(*TONES), "href": _link}, 24]},
    "chart": {"series!": [{"name!": SHORT, "short": SHORT, "of": _number}, 8],
              "rows!": [[(_nothing, _number), 9], 1000],  # [unix time, one value for each of the series]
              "since!": _number, "until!": _number, "unit": SHORT, "digits": _number, "span": _number, "zero": _flag,
              "marks": [{"value!": _number, "label!": SHORT}, 6]},
    "table": {"columns!": [{"title!": SHORT, "number": _flag}, 12], "rows!": [[PART, 12], 1000]},
    "rows": {"first": _number,  # so many are in sight, the others behind "Show 12 more"
             "items!": [{"title!": LONG, "tone": _one_of(*TONES), "badge": PART, "text": LONG, "notes": [PART, 12],
                         "time": _number, "image": _link, "href": _link, "card": INSIDE}, 500]},
    "facts": {"items!": [{"label!": SHORT, "value!": PART}, 60]},
    # steps that follow each other, in columns and rows from 0; `text`: what each is doing now; `rows`: a title above each row
    "flow": {"nodes!": [{"id!": SHORT, "title!": SHORT, "at!": [_number, 2], "icon": LONG, "slot": _number, "tone": _one_of(*TONES),
                         "text": PART, "href": _link}, 40],
             "wires!": [{"from!": SHORT, "to!": SHORT, "text": SHORT, "active": _flag}, 80], "rows": [SHORT, 10]},
    "log": {"lines!": [LONG, 1000], "file!": SHORT},  # the oldest line first; its name when it is saved, without ".txt"
    # `src` answers a GET with a picture that is newer than ?after=<unix time>, or with 204, and its asking keeps the camera at it.
    # Headers: X-Frame-Time (unix time), X-Frame-Note (a sentence about it). `late`: said when none arrives
    "live": {"src!": _link, "alt!": LONG, "late": LONG},
    "image": {"src!": _text(500), "alt!": LONG},  # src "" while there is none
    "gallery": {"items!": [{"image": _link, "href": _link, "title!": PART, "parts": [PART, 12]}, 200]},
}
CONTROL = {"param!": SHORT, "label!": SHORT, "value!": SCALAR, "options!": OPTIONS}
ENTRY = {"id!": SHORT, "title!": SHORT, "short": SHORT, "icon!": LONG, "group": SHORT, "about": LONG, "badge": PART,
         "quick": _flag, "custom": SHORT, "share": _flag}
MENU = {"title!": SHORT, "about": SHORT, "icon": LONG, "pages!": [ENTRY, 40], "headers": _json}


def _fit(value, shape, strict, where):
    """`value`, if it has this shape. Not strict: without the parts that do not fit, if it can do without."""
    if isinstance(shape, dict):
        return _fit_fields(value, shape, strict, where)
    if isinstance(shape, list):
        return _fit_list(value, shape[0], shape[1], strict, where)
    if isinstance(shape, tuple):
        return _fit_any(value, shape, strict, where)
    if shape is INSIDE:
        return _fit_inside(value, strict, where)
    try:
        return shape(value)
    except (TypeError, ValueError) as exc:
        raise Unfit("%s %s" % (where, exc)) from None


def _fit_fields(value, shape, strict, where):
    if not isinstance(value, dict):
        raise Unfit("%s must have named parts" % where)
    unknown = [name for name in value if name not in shape and str(name) + "!" not in shape]
    if unknown and strict:
        raise Unfit("%s has no %s" % (where, ", ".join(map(repr, unknown))))
    out = {}
    for name, part in shape.items():
        needed, name = name.endswith("!"), name.rstrip("!")
        if value.get(name) is None and not (needed and name in value):
            if needed:
                raise Unfit("%s needs %r" % (where, name))
            continue
        try:
            fitting = _fit(value[name], part, strict, "%s.%s" % (where, name))
        except Unfit:
            if strict or needed:
                raise
            continue
        if fitting != {} or needed:
            out[name] = fitting
    return out


def _fit_list(value, shape, limit, strict, where):
    if not isinstance(value, (list, tuple)):
        raise Unfit("%s must be a list" % where)
    out = []
    for i, item in enumerate(value[:limit]):
        try:
            out.append(_fit(item, shape, strict, "%s[%d]" % (where, i)))
        except Unfit:
            if strict:
                raise
            if isinstance(shape, tuple):
                out.append(None)  # a cell of a table: the others keep their places
    return out


def _fit_any(value, shapes, strict, where):
    for shape in shapes[:-1]:
        try:
            return _fit(value, shape, strict, where)
        except Unfit:
            pass
    return _fit(value, shapes[-1], strict, where)


def _fit_card(value, strict, where):
    kind = value.get("kind") if isinstance(value, dict) else None
    if kind not in KINDS:
        if strict or not isinstance(kind, str):
            raise Unfit("%s: there is no kind %r" % (where, kind))
        return dict(_fit(value, {"title": SHORT}, False, where), kind="newer")  # the page then says so
    return dict(_fit({k: v for k, v in value.items() if k != "kind"}, dict(COMMON, **KINDS[kind]), strict, where), kind=kind)


def _fit_inside(value, strict, where):
    kind = value.get("kind") if isinstance(value, dict) else None
    if kind == "rows":  # it could have cards itself, and so on
        raise Unfit("%s can't be another list" % where)
    return _fit_card(value, strict, where)


# ---------------------------------------------------------------- what a device writes


def card(kind, title=None, **parts):
    return _fit_card(dict(parts, kind=kind, title=title), True, "card %r" % (title or kind))


def page(cards, every=30, controls=()):
    """`controls`: choices about the whole page, such as the period. They come back as ?param=value."""
    return {"cards": [c for c in cards if c], "every": every, "controls": _fit(list(controls), [CONTROL, 6], True, "controls")}


def menu(title, pages, **more):
    return _fit(dict(more, title=title, pages=pages), MENU, True, "menu")


# The state of a program: its colour, its name, and what comes first in a list.
STATES = {
    "error": ("critical", "Problem"), "warning": ("warning", "Check"), "starting": ("info", "Starting"),
    "unknown": ("off", "Unknown"), "running": ("good", "Running"), "stopped": ("off", "Stopped"), "off": ("off", "Off"),
}


def agents(items, title="Agents", **parts):
    """A card with the programs of a device: {"name", "state", "detail", "last_error", "updated"} each, and `card`
    with what opens on a click."""
    order = list(STATES)

    def place(a):
        return order.index(a.get("state")) if a.get("state") in STATES else order.index("unknown")

    def row(a):
        tone, words = STATES.get(a.get("state"), STATES["unknown"])
        updated = a.get("updated")
        return {"title": a.get("name") or a.get("agent") or "?", "tone": tone, "badge": words, "text": a.get("last_error") or None,
                "notes": [n for n in (a.get("detail"), {"text": "updated", "ago": updated} if updated else None) if n],
                "card": a.get("card")}

    return card("rows", title, items=[row(a) for a in sorted(items, key=place)], **parts)


# ---------------------------------------------------------------- the copy for the gateway


def snapshot(menu, page_of, **more):
    """What the gateway shows of this device: of the pages marked `share` the cards marked `share`, as they
    are now. Pictures and links into the home stay here, and so do buttons and settings that are not marked
    `away`; such settings become plain text. `page_of(id)` returns a page."""
    pages = []
    for entry in menu["pages"]:
        cards = _shared_cards(entry, page_of) if entry.get("share") else []
        if cards:
            pages.append(dict({k: entry[k] for k in ("id", "title", "icon", "about") if k in entry}, cards=cards))
    kept = {k: menu[k] for k in ("title", "about", "icon") if k in menu}
    return _shortened(dict(kept, pages=pages, **{k: v for k, v in more.items() if v is not None}))


def _shared_cards(entry, page_of):
    try:
        cards = [_carried(c) for c in page_of(entry["id"])["cards"] if c.get("share")]
    except Exception:  # the others can still be shown
        logging.getLogger("devicekit").warning("the page %s is left out", entry["id"], exc_info=True)
        return []
    return [c for c in cards if c]


def _carried(c):
    settings = [{"label": f["label"], "value": _in_words(f)} for f in c.get("fields", ()) if not f.get("away")]
    usable = {key: [_unmarked(part) for part in c.get(key, ()) if part.get("away")] for key in ("fields", "actions")}
    if c["kind"] in ("card", "facts") and settings:
        c = dict(c, kind="facts", items=list(c.get("items", ())) + settings)
    if c["kind"] in ("image", "gallery"):
        return None
    if c["kind"] == "chart":
        c = dict(c, rows=_thinned(c["rows"], c["series"]))
    if c["kind"] == "rows":
        c = dict(c, items=[_carried_item(item) for item in c["items"]])
    left_out = ("share",) if any(usable.values()) else ("share", "save", "stamp")
    c = dict({k: v for k, v in c.items() if k not in left_out + tuple(usable)}, **{k: v for k, v in usable.items() if v})
    if "links" in c:
        c["links"] = [part for part in c["links"] if isinstance(part, dict) and _outside(part.get("href"))]
    return _without_local(c)


def _unmarked(part):
    return {k: v for k, v in part.items() if k != "away"}


def _carried_item(item):
    inside = item.get("card")
    carried = _carried(inside) if inside and inside.get("share") else None
    return dict({k: v for k, v in item.items() if k != "card"}, **({"card": carried} if carried else {}))


def _in_words(field):
    value = field["value"]
    if field["type"] == "switch":
        return "On" if value else "Off"
    for option in field.get("options", ()):
        if option["value"] == value:
            return option["label"]
    if value is None:
        return field.get("empty")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return "%s %s" % (value, field["unit"]) if field.get("unit") else value


def _outside(href):
    return isinstance(href, str) and href.lower().startswith(("https://", "http://"))


def _without_local(value):
    if isinstance(value, dict):
        return {k: _without_local(v) for k, v in value.items() if k != "image" and (k != "href" or _outside(v))}
    return [_without_local(v) for v in value] if isinstance(value, list) else value


def _thinned(rows, series):
    """At most VIEW_MOMENTS moments: averages, and of what belongs to another line (its peak) the highest."""
    size = -(-len(rows) // VIEW_MOMENTS)
    if size < 2:
        return rows

    def joined(group):
        values = []
        for k, s in enumerate(series, start=1):
            known = [row[k] for row in group if len(row) > k and row[k] is not None]
            values.append(None if not known else max(known) if s.get("of") is not None else float("%.5g" % (sum(known) / len(known))))
        return [group[0][0]] + values

    return [joined(rows[i:i + size]) for i in range(0, len(rows), size)]


def _shortened(view):
    """Without its longest cards, if it would be too long."""
    while len(json.dumps(view)) > VIEW_BYTES:
        length, longest, home = max(((len(json.dumps(c)), i, p) for p in view["pages"] for i, c in enumerate(p["cards"]) if c.get("kind") != "card"),
                                    key=lambda found: found[0], default=(0, 0, None))
        if home is None:
            return dict(view, pages=[])
        home["cards"][longest] = {"kind": "card", "title": home["cards"][longest].get("title", ""), "text": "Too long to send: open the device's own page."}
    return view


def clean(view):
    """A copy that a device sent, as the gateway may keep and show it: only what is known here, at the right
    length. Raises Unfit when it is not one at all."""
    out = _fit(view, {"title!": SHORT, "about": SHORT, "icon": LONG, "port": _number, "pages!": [_json, 40]}, False, "view")
    pages = []
    for i, sent in enumerate(out["pages"]):
        try:
            kept = _fit(sent, dict(ENTRY, cards=[_json, 40]), False, "pages[%d]" % i)
        except Unfit:
            continue
        cards = []
        for k, c in enumerate(kept.get("cards", ())):
            try:
                cards.append(_fit_card(c, False, "cards[%d]" % k))
            except Unfit:
                continue
        pages.append(dict(kept, cards=cards))
    out["pages"] = pages
    if len(json.dumps(out)) > 2 * VIEW_BYTES:
        raise Unfit("the view is too long")
    return out


# ---------------------------------------------------------------- what the gateway asks for


def permitted(menu, page_of, asked):
    """(method, path, body) of a request that came from the gateway, {"method", "path", "body"}, if one of the
    shared cards offers just that, now, with `away`. Raises Unfit otherwise, with words for the user."""
    asked = asked if isinstance(asked, dict) else {}
    body = asked.get("body")
    for c in _shared(menu, page_of):
        for a in c.get("actions", ()):
            if a.get("away") and _is(a, "POST", asked) and a.get("body") == body:
                if a.get("off"):
                    raise Unfit("“%s” is not possible right now." % a["label"])
                return a.get("method", "POST"), a["path"], body
        for f in c.get("fields", ()):
            to = f.get("save") or c.get("save")
            if f.get("away") and to and _is(to, "PUT", asked) and isinstance(body, dict) and list(body) == [f["name"]]:
                return to.get("method", "PUT"), to["path"], {f["name"]: _chosen(f, body[f["name"]])}
    raise Unfit("This device does not offer that, or no longer: open the page again.")


def _shared(menu, page_of):
    for entry in menu["pages"]:
        for c in page_of(entry["id"])["cards"] if entry.get("share") else ():
            if c.get("share"):
                yield c
                for item in c["items"] if c["kind"] == "rows" else ():
                    if item.get("card", {}).get("share"):
                        yield item["card"]


def _is(request, usual, asked):
    return request["path"] == asked.get("path") and request.get("method", usual) == asked.get("method", usual)


def _chosen(field, value):
    """The value, if it is one that the setting can have."""
    label, kind = field["label"], field["type"]
    if value is None and field.get("empty") is not None:
        return None
    if kind == "switch":
        fits, needs = isinstance(value, bool), "on or off"
    elif kind == "number":
        low, high = field.get("min", -math.inf), field.get("max", math.inf)
        fits, needs = not isinstance(value, bool) and isinstance(value, (int, float)) and low <= value <= high, "a number from %s to %s" % (low, high)
    elif kind == "text":
        fits, needs = isinstance(value, str) and 0 < len(value.strip()) <= 500, "a text"
    else:
        fits, needs = any(type(o["value"]) is type(value) and o["value"] == value for o in field.get("options", ())), "one of the choices"
    if not fits:
        raise Unfit("%s must be %s." % (label, needs))
    return value


# ---------------------------------------------------------------- the files of the page


def asset(name, known=None):
    """The answer to a request for a file of the page: its status, headers and body. `known`: the request's
    If-None-Match. A browser asks every time, so that it never mixes the files of two versions."""
    kind = TYPES.get(os.path.splitext(name)[1])
    if kind is None or name != os.path.basename(name) or not os.path.isfile(os.path.join(STATIC, name)):
        return 404, {"Content-Type": "text/plain; charset=utf-8"}, b"not found"
    with open(os.path.join(STATIC, name), "rb") as f:
        body = f.read()
    headers = {"Content-Type": kind, "Cache-Control": "no-cache", "ETag": '"%s"' % hashlib.sha256(body).hexdigest()[:20]}
    return (304, headers, b"") if known == headers["ETag"] else (200, headers, body)


# ---------------------------------------------------------------- is it whole?


def changed():
    """The files of this folder that are not as `npm run kit` made them, for a test in each repo."""
    with open(os.path.join(FOLDER, "seal.json"), encoding="utf-8") as f:
        files = json.load(f)["files"]
    return [name for name, sha in files.items() if _sha(os.path.join(FOLDER, *name.split("/"))) != sha]


def _sha(path):
    try:
        with open(path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None
