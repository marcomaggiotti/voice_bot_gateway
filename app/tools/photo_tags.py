"""What the user says about the photos, on the Tagging page: who and what is in each, what happens there, and whether that is secure.

Nothing here learns from it: another program of the user trains a model with it. So the tags of a photo are stored twice:

  <camera>/alerts/<alert id>.tags.json  next to the photo in the media storage, for that program (README, "Tags for a model")
  <device>-tags-<alert id>              in Cosmos DB, the same without the outlines: to find, count and list the photos

The user's list of what can happen is the same for all cameras: a document in the gateway's partition, and behaviours.json in the
media storage. That one is in no folder, as the program takes every folder for a camera.

The name of a person is never stored: a person is "person", or "person-1", "person-2"... Who that is, only the user's browser knows
(web/src/people.ts). Boxes and outlines are parts (0 to 1) of the photo after it was turned clockwise by `rotate` degrees, as in
alert_details.py.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from collections import Counter
from datetime import datetime, timezone
from typing import Annotated, Awaitable, Callable, Iterable, Literal, NamedTuple
from zoneinfo import ZoneInfo

import httpx
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, model_validator

from app.media import photo_key
from app.tools.air import query, read_doc, upsert_doc
from app.tools.alert_details import Part, Unreadable, photo_result
from app.tools.alerts import alert_of
from app.tools.registry import PARTITION
from app.tools.sentinel import PICTURES, Only

log = logging.getLogger("gateway.photo_tags")

FORMAT = 1  # of the files
JSON = "application/json; charset=utf-8"
LIST, LIST_FILE, MOST_BEHAVIOURS = "photo-behaviours", "behaviours.json", 40
PEOPLE = "photo-people"
OF_ONE_CAMERA = tuple(p for p in PICTURES if p != "combined")  # those are put together from several cameras
AT_ONCE, TRIES = 6, 6
SAME = .8  # so much of two boxes in common: they are around the same thing
RARE = .05  # of the photos of something: an hour with fewer, also in the hours next to it, is unusual
FOREVER = 4_000_000_000
DAY = 86400

PERSON = re.compile(r"person(-[1-9]\d{0,2})?")
WANTED = r"^(all|none|any|secure|insecure|[0-9a-f]{12})$"  # the last: key_of()
Box = tuple[Part, Part, Part, Part]
Turn = Literal[0, 90, 180, 270]
Name = Annotated[str, BeforeValidator(lambda text: " ".join(text.split()) if isinstance(text, str) else text), StringConstraints(min_length=1, max_length=60)]


class Thing(BaseModel):
    """Somebody or something in the photo: the detection program found it, or the user drew a box around it."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    name: Name
    kind: Literal["person", "pet", "other"]
    box: Box = Field(description="left, top, right, bottom")
    outline: list[tuple[Part, Part]] = Field(default=[], max_length=5000)
    drawn: bool = False

    @model_validator(mode="after")
    def _fits(self) -> Thing:
        if not has_size(self.box):
            raise ValueError("a box is left, top, right, bottom")
        if self.kind == "person" and not PERSON.fullmatch(self.name):
            raise ValueError("a person is stored as person, person-1, person-2...: who it is stays in the browser")
        return self


class Tags(BaseModel):
    """All that the user said about one photo."""

    model_config = ConfigDict(extra="forbid")
    things: list[Thing] = Field(default=[], max_length=100)
    behaviours: list[Name] = Field(default=[], max_length=MOST_BEHAVIOURS)
    secure: bool | None = Field(default=None, description="null: not said")
    note: str = Field(default="", max_length=1000)
    rotate: Turn = 0

    def any(self) -> bool:
        return bool(self.things or self.behaviours or self.note.strip()) or self.secure is not None

    def and_also(self, more: More) -> Tags:
        """What was at the place of one of the new things gets its name."""
        things = [turned(t, self.rotate - more.rotate) for t in more.things] if self.things else more.things
        kept = [t for t in self.things if all(overlap(t.box, new.box) < SAME for new in things)]
        said = self.secure is not None and (more.only_unsaid or more.secure is None)
        return Tags(things=kept + things, behaviours=_once([*self.behaviours, *more.behaviours]), secure=self.secure if said else more.secure,
                    note=self.note, rotate=self.rotate if self.things or not things else more.rotate)

    def renamed(self, to: Rename) -> Tags:
        if to.what == "behaviour":
            return self.model_copy(update={"behaviours": _once(to.new if b == to.old else b for b in self.behaviours)})
        return self.model_copy(update={"things": [t.model_copy(update={"name": to.new}) if (t.kind, t.name) == (to.what, to.old) else t for t in self.things]})


class More(BaseModel):
    """What is added to the tags of a photo, without looking at them."""

    model_config = ConfigDict(extra="forbid")
    things: list[Thing] = Field(default=[], max_length=100)
    rotate: Turn = Field(default=0, description="of the boxes of these things")
    behaviours: list[Name] = Field(default=[], max_length=MOST_BEHAVIOURS)
    secure: bool | None = Field(default=None, description="null: as it was")
    only_unsaid: bool = Field(default=False, description="`secure` only for a photo that has no such tag yet")


class Behaviour(BaseModel):
    """Something that happens in front of the cameras, in the user's words."""

    model_config = ConfigDict(extra="forbid")
    name: Name
    secure: bool = Field(default=True, description="a photo of it is secure, unless the user says otherwise")


class Rename(BaseModel):
    """Another name, or one that is there already: then both are the same. A person gets another number only."""

    model_config = ConfigDict(extra="forbid")
    what: Literal["person", "pet", "other", "behaviour"]
    old: Name
    new: Name

    @model_validator(mode="after")
    def _makes_sense(self) -> Rename:
        if self.old == self.new:
            raise ValueError("that is the same name")
        if self.what == "person" and not PERSON.fullmatch(self.new):
            raise ValueError("who a person is stays in the browser")
        return self


class Changed(Exception):
    """Another browser stored a change of the list since this one read it."""


def _once(names: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(names))


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------- places in a photo


def has_size(box: Box) -> bool:
    return box[0] < box[2] and box[1] < box[3]


def overlap(a: Box, b: Box) -> float:
    """What two boxes have in common, as a part of both together."""
    common = max(min(a[2], b[2]) - max(a[0], b[0]), 0) * max(min(a[3], b[3]) - max(a[1], b[1]), 0)
    return common / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - common) if common else 0.0


def turned_box(box: Box, degrees: int) -> Box:
    """Where a box is after the photo was turned further, clockwise."""
    left, top, right, bottom = box
    for _ in range(degrees % 360 // 90):
        left, top, right, bottom = 1 - bottom, left, 1 - top, right
    return tuple(round(n, 4) for n in (left, top, right, bottom))


def turned(thing: Thing, degrees: int) -> Thing:
    outline = thing.outline
    for _ in range(degrees % 360 // 90):
        outline = [(round(1 - y, 4), x) for x, y in outline]
    return thing.model_copy(update={"box": turned_box(thing.box, degrees), "outline": outline})


# ------------------------------------------------------------------ the tags of photos


class File(NamedTuple):
    """Something that is stored of a photo. The folder is that of the camera, by the name that it had then."""

    folder: str
    data: bytes


def _tags_in(stored: dict | bytes | None) -> Tags | None:
    """From the file or from the document, which both say more than that."""
    if stored is None:
        return None
    try:
        known = json.loads(stored) if isinstance(stored, bytes) else stored
        return Tags(**{k: known[k] for k in Tags.model_fields if k in known})
    except (ValueError, TypeError) as exc:  # a ValidationError is a ValueError
        log.warning("the tags of a photo could not be read: %s", type(exc).__name__)
        return None


async def _patiently(write: Callable[[], Awaitable[dict]]) -> dict:
    """Cosmos DB refuses what comes too fast, and says how long to wait."""
    for _ in range(TRIES - 1):
        try:
            return await write()
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code != 429:
                raise
            await asyncio.sleep(min(int(exc.response.headers.get("x-ms-retry-after-ms") or 500), 5000) / 1000)
    return await write()


class Desk:
    """Reads and writes the tags of one camera's photos. `look` finds what is stored of a photo: its "tags", "result", "thumb"..."""

    def __init__(self, http: httpx.AsyncClient, settings, store, look: Callable[[str, str], Awaitable[File | None]], now: float):
        self.http, self.settings, self.store, self.look, self.now = http, settings, store, look, int(now)
        self._turn = asyncio.Semaphore(AT_ONCE)

    async def read(self, alert_id: str) -> Tags:
        return (await self._stored(alert_id))[2]

    async def change(self, photo: dict, edit: Callable[[Tags], Tags]) -> Tags:
        """`photo`: the document of its alert, or of its tags."""
        async with self._turn:
            alert_id, settings = photo["alert_id"], self.settings
            file, before, tags = await self._stored(alert_id)
            tags = await self._with_outlines(alert_id, edit(tags))
            there = file or await self.look(alert_id, "thumb") or await self.look(alert_id, "full")
            folder = there.folder if there else settings.air_device_id
            tagged_before = photo["type"] == "photo_tags"
            about = {"format": FORMAT, "photo": photo_key(folder, alert_id, "full"), "camera": settings.air_device_id, "taken": _iso(photo["ts"]),
                     "trigger": photo["trigger"] if tagged_before else alert_of(photo, "")["kind"], "mode": photo.get("mode") or photo.get("photo_mode"),
                     "tagged": _iso(self.now)}
            # First the file: the other program must not miss what the dashboard shows.
            if tags.any():
                await self.store.put(photo_key(folder, alert_id, "tags"), json.dumps({**about, **tags.model_dump()}, ensure_ascii=False).encode(), JSON)
            elif file:
                await self.store.delete(photo_key(folder, alert_id, "tags"))
            if tags.any() or before:
                small = tags.model_dump(exclude={"things": {"__all__": {"outline"}}})
                doc = {**about, **small, "id": self._id(alert_id), "type": "photo_tags", "alert_id": alert_id, "ts": photo["ts"],
                       "first": ((before or {}).get("first") or self.now) if tags.any() else None, "changed": self.now, "ttl": -1 if tags.any() else DAY}
                await _patiently(lambda: upsert_doc(self.http, settings, doc))
            return tags

    def _id(self, alert_id: str) -> str:
        return f"{self.settings.air_device_id}-tags-{alert_id}"

    async def _stored(self, alert_id: str) -> tuple[File | None, dict | None, Tags]:
        file, doc = await asyncio.gather(self.look(alert_id, "tags"), read_doc(self.http, self.settings, self._id(alert_id)))
        return file, doc, _tags_in(file and file.data) or _tags_in(doc) or Tags()

    async def _with_outlines(self, alert_id: str, tags: Tags) -> Tags:
        """What was named in a list, without opening the photo, gets the outline that the detection program gave it."""
        bare = [t for t in tags.things if not t.outline and not t.drawn]
        file = await self.look(alert_id, "result") if bare else None
        try:
            result = photo_result(file and file.data)
        except Unreadable:
            result = None
        if result:
            by = tags.rotate - result["rotate"]
            found = [turned(Thing(name="?", kind="other", box=d["box"], outline=d["outline"]), by) for d in result["detections"] if has_size(d["box"])]
            for thing in bare:
                best = max(found, key=lambda f: overlap(f.box, thing.box), default=None)
                if best and overlap(best.box, thing.box) >= SAME:
                    thing.outline = best.outline
        return tags


# ----------------------------------------------------------------- which photos have which


async def _ask(http: httpx.AsyncClient, settings, sql: str, **values) -> list[dict]:
    return await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container,
                       settings.air_device_id, sql, [{"name": f"@{k}", "value": v} for k, v in values.items()])


async def photos(http: httpx.AsyncClient, settings, ids: list[str]) -> dict[str, dict]:
    """The documents of those of these alerts that have a photo of one camera."""
    which = " OR ".join(f"({PICTURES[p]})" for p in OF_ONE_CAMERA)
    return {d["alert_id"]: d for d in await _ask(http, settings, f"SELECT * FROM c WHERE ({which}) AND ARRAY_CONTAINS(@ids, c.alert_id)", ids=ids)}


async def docs(http: httpx.AsyncClient, settings, since: float = 0, until: float = FOREVER, emptied: bool = False) -> list[dict]:
    """What is tagged in the photos of [since, until), newest first. `emptied`: also those without any tag left."""
    rows = await _ask(http, settings, "SELECT * FROM c WHERE c.type = 'photo_tags' AND c.ts >= @since AND c.ts < @until", since=since, until=until)
    return sorted((r for r in rows if r["first"] or emptied), key=lambda r: r["ts"], reverse=True)


def key_of(what: str, name: str) -> str:
    """Stands for a name in an address, as those are in the logs of the server. `what`: a kind of thing, or "behaviour"."""
    return hashlib.sha256(f"{what}\n{name}".encode()).hexdigest()[:12]


def _names(doc: dict) -> list[tuple[str, str]]:
    return [(t["kind"], t["name"]) for t in doc["things"]] + [("behaviour", b) for b in doc["behaviours"]]


def keys_of(doc: dict) -> set[str]:
    return {key_of(*name) for name in _names(doc)}


def shown(doc: dict) -> dict | None:
    """What the gallery says below a photo."""
    return doc["first"] and {"things": [{k: t[k] for k in ("name", "kind")} for t in doc["things"]], **{k: doc[k] for k in ("behaviours", "secure", "note")}}


def chosen(docs: list[dict], wanted: str, as_of: int | None) -> Only | None:
    """The photos that the user wants to see (WANTED). With `as_of`, when they began to go through them: what they changed since then
    stays in the list, or its pages would move on below them."""
    def stays(d: dict) -> bool:
        return as_of is not None and d["changed"] > as_of
    if wanted == "all":
        return None
    if wanted == "none":
        return Only([d["alert_id"] for d in docs if d["first"] and (as_of is None or d["first"] <= as_of)], these=False)
    fits = {"any": lambda d: True, "secure": lambda d: d["secure"] is True, "insecure": lambda d: d["secure"] is False}.get(
        wanted, lambda d: wanted in keys_of(d))
    return Only([d["alert_id"] for d in docs if (d["first"] and fits(d)) or stays(d)], these=True)


async def next_person(http: httpx.AsyncClient, settings, now: float) -> str:
    """A number that nobody has in the photos of any camera, or ever had."""
    home = settings.for_device(PARTITION)
    number = (await read_doc(http, home, PEOPLE) or {}).get("last", 0) + 1
    await upsert_doc(http, home, {"id": PEOPLE, "type": "photo_people", "ttl": -1, "ts": int(now), "last": number})
    return f"person-{number}"


# --------------------------------------------------------------------- all of them


def statistics(tagged: list[dict], zone: ZoneInfo) -> dict:
    """What is tagged, the most frequent first, and at which hours of the day. A thing does not come and go by itself: no hour is rare for it."""
    examples, hours = Counter(), {}
    for doc in tagged:
        found = Counter(_names(doc))
        examples.update(found)
        for name in found:
            hours.setdefault(name, [[] for _ in range(24)])[datetime.fromtimestamp(doc["ts"], zone).hour].append({k: doc[k] for k in ("alert_id", "ts")})
    names = [{"what": what, "name": name, "key": key_of(what, name), "examples": examples[what, name], "photos": sum(map(len, seen)),
              "hours": [len(h) for h in seen], "rare": [{"hour": h, "photos": seen[h][:3]} for h in rare([len(h) for h in seen]) if what != "other"]}
             for (what, name), seen in hours.items()]
    return {"tagged": len(tagged), "secure": sum(d["secure"] is True for d in tagged), "insecure": sum(d["secure"] is False for d in tagged),
            "names": sorted(names, key=lambda n: (-n["photos"], n["name"])),
            "rotate": next((d["rotate"] for d in tagged if d["things"] or d["rotate"]), None)}  # how the camera hangs


def rare(hours: list[int]) -> list[int]:
    """The hours of the day at which it was there, but hardly ever."""
    return [h for h, n in enumerate(hours) if n and sum(hours[(h + d) % 24] for d in (-1, 0, 1)) <= RARE * sum(hours)]


def export(tagged: list[dict], behaviours: list[dict], now: float) -> dict:
    """All tags in one file, without the outlines."""
    fields = ("photo", "camera", "taken", "trigger", "mode", "tagged", *Tags.model_fields)
    return {"format": FORMAT, "exported": _iso(now), "behaviours": behaviours, "photos": [{k: d.get(k) for k in fields} for d in tagged]}


def found_in(result: dict, doc: dict | None) -> list[dict]:
    """What the detection program found in a photo, and how the user calls it, if they said so."""
    tagged = [(turned_box(t["box"], result["rotate"] - doc["rotate"]), t) for t in doc["things"]] if doc else []

    def called(box: Box) -> dict:
        thing = next((t for there, t in tagged if overlap(there, box) >= SAME), {})
        return {"name": thing.get("name"), "kind": thing.get("kind")}
    return [{**{k: d[k] for k in ("label", "category", "confidence", "box")}, **called(d["box"])} for d in result["detections"] if has_size(d["box"])]


# ------------------------------------------------------------- the list of what can happen


async def behaviours(http: httpx.AsyncClient, settings) -> dict:
    doc = await read_doc(http, settings.for_device(PARTITION), LIST) or {}
    return {"behaviours": doc.get("behaviours", []), "version": doc.get("version", 0)}


async def store_behaviours(http: httpx.AsyncClient, settings, store, some: list[Behaviour], version: int, now: float) -> dict:
    if (await behaviours(http, settings))["version"] != version:
        raise Changed
    after = [b.model_dump() for b in some]
    await store.put(LIST_FILE, json.dumps({"format": FORMAT, "changed": _iso(now), "behaviours": after}, ensure_ascii=False).encode(), JSON)
    await upsert_doc(http, settings.for_device(PARTITION), {"id": LIST, "type": "photo_behaviours", "ttl": -1, "ts": int(now), "behaviours": after, "version": version + 1})
    return {"behaviours": after, "version": version + 1}
