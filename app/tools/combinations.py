"""Tasks for the cameras, and combinations of them: "it is dark in the hall" and "there is a cat in the kitchen".

A camera's Pi answers its tasks (sentinel_sensor_gear, managers/camera/watch.py): it says yes, no or that it cannot tell, and since when.
The pictures stay there, apart from one small picture for each change of an answer, which is kept in memory only. Here the answers
of all cameras are combined, and when a combination comes true, it becomes an alert: with a photo of its cameras side by side, and if the
user wants that, a Telegram message and the alarm lights.

Documents, in the partition of the gateway:
  {"id": "combinations", "type": "combinations", "ttl": -1, "version": 3, "items": [Combination]}
  {"id": "combinations-fired", "type": "combinations_fired", "ttl": -1, "fired": {"<id>": <time>}}
In the partition of a camera's Pi, what it has to look out for, and the alerts (in that of the first camera of the combination):
  {"id": "<device>-cmd-watch", "type": "command", "tasks": [{"key": "cat:1:345", "see": "cat", "count": 1, "area": [3, 4, 5]}]}
  {"id": "<device>-combined-20261230-121500", "alert_id": "combined-20261230-121500", "type": "combination_alert", "ts": ..., "label": "A cat at
   night", "detail": "...", "combination": "<id>", "devices": ["hall", "kitchen"], "image": true}

"Not known" is never taken for "no": a camera that is off does not say that nobody is there. A free Render instance sleeps after 15
minutes without requests; a camera with tasks reports every minute, so it stays awake as long as one is on.
"""

from __future__ import annotations

import asyncio
import io
import logging
import time
from datetime import datetime, timezone
from typing import Annotated, Awaitable, Callable, Literal
from zoneinfo import ZoneInfo

import httpx
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.tools.air import read_doc, upsert_doc
from app.tools.registry import PARTITION, cosmos_ready

log = logging.getLogger("gateway.combinations")

MOST = 20
MOST_TASKS = 12  # of one camera, as on the Pi
CHECK_SECONDS = 2
SILENT_SECONDS = 150  # a camera with tasks reports every minute
CLOCKS_DIFFER = 10    # the same moment, reported twice, can be some seconds apart
PHOTO_HEIGHT, THUMB_WIDTH = 480, 320
# What a camera can be asked; the same names as on the Pi and in web/src/combinations.ts. They are stored: do not rename them.
See = Literal["person", "animal", "cat", "dog", "bird", "car", "bicycle", "motorcycle", "backpack", "handbag", "suitcase", "umbrella", "bottle",
              "cup", "laptop", "phone", "book", "chair", "sofa", "bed", "tv", "plant", "movement", "dark", "blocked"]
STATES = ("movement", "dark", "blocked")  # these have no number and no place
WORDS = {"animal": "cat or dog", "phone": "mobile phone", "tv": "TV", "movement": "movement", "dark": "dark", "blocked": "view blocked"}


class Condition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    device: str = Field(pattern=r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$")
    see: See
    absent: bool = False  # it is NOT there
    count: int = Field(default=1, ge=1, le=20)
    area: list[Annotated[int, Field(ge=0, le=8)]] = Field(default=[], max_length=9, description="parts of the picture, in rows; empty: all of it")
    seconds: int = Field(default=0, ge=0, le=7 * 86400, description="it has to last that long")

    @model_validator(mode="after")
    def _in_one_way(self) -> Condition:
        self.area = [] if len(set(self.area)) == 9 or self.see in STATES else sorted(set(self.area))
        if self.see in STATES:
            self.count = 1
        return self

    @property
    def key(self) -> str:
        return f"{self.see}:{self.count}:{''.join(map(str, self.area))}"

    @property
    def task(self) -> dict:
        return {"key": self.key, "see": self.see, "count": self.count, "area": self.area}


class Combination(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z0-9]{1,20}$")
    name: str = Field(min_length=1, max_length=80)
    on: bool = True
    how: Literal["all", "any", "order"] = "all"
    conditions: Annotated[list[Condition], Field(min_length=1, max_length=4)]
    within: int = Field(default=120, ge=5, le=86400, description="order: seconds from one to the next, at most")
    start: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$", description="only from this time of the day")
    end: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    zone: str = "UTC"
    pause: int = Field(default=600, ge=60, le=7 * 86400, description="seconds between two alerts, at least")
    telegram: bool = True
    lights: bool = False

    @field_validator("name")
    @classmethod
    def _named(cls, name: str) -> str:
        if not (name := " ".join(name.split())):
            raise ValueError("it needs a name")
        return name

    @field_validator("zone")
    @classmethod
    def _known_zone(cls, zone: str) -> str:
        try:
            ZoneInfo(zone)
        except (OSError, ValueError, KeyError):
            raise ValueError("no such time zone") from None
        return zone

    @model_validator(mode="after")
    def _makes_sense(self) -> Combination:
        if (self.start is None) != (self.end is None):
            raise ValueError("the hours need a beginning and an end")
        if self.how == "order" and len(self.conditions) < 2:
            raise ValueError("one after the other needs at least two tasks")
        return self

    def in_hours(self, now: float) -> bool:
        if self.start is None or self.start == self.end:
            return True
        clock = datetime.fromtimestamp(now, ZoneInfo(self.zone)).strftime("%H:%M")
        return self.start <= clock < self.end if self.start < self.end else clock >= self.start or clock < self.end


class Changed(Exception):
    """Another browser stored a change since this one read them."""


class TooMany(Exception):
    pass


def tasks_of(items: list[Combination], device: str) -> list[dict]:
    return list({c.key: c.task for item in items if item.on for c in item.conditions if c.device == device}.values())


def words(c: Condition) -> str:
    what = WORDS.get(c.see, c.see)
    if c.count > 1:
        what = f"{c.count} or more: {what}"
    if c.absent:
        what = "light" if c.see == "dark" else f"no {what}"
    return what + (" in a part of the picture" if c.area else "") + f" ({c.device})"


# ---------------------------------------------------------------- what the cameras say


class Camera:
    def __init__(self):
        self.at = 0.0
        self.error: str | None = None
        self.answers: dict[str, tuple[bool | None, float]] = {}  # the answer, and since when by our clock
        self.photo: bytes | None = None
        # The last time that an answer was yes, or no: from when to when. For things that follow each other.
        self.runs: dict[tuple[str, bool], tuple[float, float]] = {}

    def heard(self, now: float, answers: dict[str, tuple[bool | None, float]], error: str | None, photo: bytes | None) -> None:
        after = {}
        for key, (on, seconds) in answers.items():
            since, before = now - seconds, self.answers.get(key)
            if before and before[0] == on and abs(before[1] - since) < CLOCKS_DIFFER:
                since = before[1]
            after[key] = on, since
            if before and before[0] is not None and before[0] != on:
                self.runs[key, before[0]] = self.runs.get((key, before[0]), (before[1], 0))[0], max(since, before[1])
            if on is not None:
                self.runs[key, on] = since, now
        self.at, self.error, self.answers = now, error, after
        self.photo = photo or self.photo


class Watch:
    """The combinations, what the cameras say, and what comes of it."""

    def __init__(self, settings, http: Callable[[], httpx.AsyncClient], announce: Callable[[Combination, str, str, bytes | None], Awaitable[None]],
                 clock: Callable[[], float] = time.time):
        """`announce(combination, alert id, detail, photo)` stores and sends an alert."""
        self.settings, self._http, self._announce, self.clock = settings, http, announce, clock
        self.items: list[Combination] = []
        self.version = 0
        self.fired: dict[str, float] = {}
        self.cameras: dict[str, Camera] = {}
        self._loaded = False
        self._lock = asyncio.Lock()
        self._last_id = 0

    # -- stored
    @property
    def _own(self):
        return self.settings.for_device(PARTITION)

    async def load(self) -> None:
        async with self._lock:
            await self._load()

    async def _load(self) -> None:
        if self._loaded or not cosmos_ready(self.settings):
            return
        doc, fired = await asyncio.gather(read_doc(self._http(), self._own, "combinations"), read_doc(self._http(), self._own, "combinations-fired"))
        self.items = [Combination(**item) for item in (doc or {}).get("items", [])]
        self.version, self.fired = (doc or {}).get("version", 0), dict((fired or {}).get("fired", {}))
        self._loaded = True

    async def store(self, items: list[Combination], version: int) -> None:
        async with self._lock:
            await self._load()
            if version != self.version:
                raise Changed
            now = int(self.clock())
            for device in sorted({c.device for item in [*self.items, *items] for c in item.conditions}):
                tasks = tasks_of(items, device)
                if len(tasks) > MOST_TASKS:
                    raise TooMany(f"{device} would have {len(tasks)} tasks: more than {MOST_TASKS} at once are too much for its Pi")
            # First the cameras: when it is stored, all of them know.
            for device in sorted({c.device for item in [*self.items, *items] for c in item.conditions}):
                if (tasks := tasks_of(items, device)) != tasks_of(self.items, device):
                    await upsert_doc(self._http(), self.settings.for_device(device),
                                     {"id": f"{device}-cmd-watch", "type": "command", "tasks": tasks, "ts": now})
            await upsert_doc(self._http(), self._own, {"id": "combinations", "type": "combinations", "ttl": -1, "ts": now, "version": version + 1,
                                                       "items": [item.model_dump() for item in items]})
            was = {item.id: item for item in self.items}
            for item in items:  # one that asks for something else, or was switched on, starts anew
                if (old := was.get(item.id)) is None or (old.on, old.how, old.conditions) != (item.on, item.how, item.conditions):
                    self.fired.pop(item.id, None)
            self.items, self.version = items, version + 1
            asked = {c.device for item in items if item.on for c in item.conditions}
            self.cameras = {name: camera for name, camera in self.cameras.items() if name in asked}

    # -- what is so
    def heard(self, device: str, answers: dict[str, tuple[bool | None, float]], error: str | None, photo: bytes | None) -> bool:
        """Returns whether a photo is missing. A camera that was not asked is not listened to."""
        if self._loaded and not tasks_of(self.items, device):
            return False
        camera = self.cameras.setdefault(device, Camera())
        camera.heard(self.clock(), answers, error, photo)
        return camera.photo is None

    def _answer(self, c: Condition, now: float) -> tuple[bool | None, float]:
        """Whether it is so now, without its duration, and since when that is known."""
        camera = self.cameras.get(c.device)
        if camera is None or now - camera.at > SILENT_SECONDS:
            return None, now
        on, since = camera.answers.get(c.key, (None, now))
        return None if on is None else on != c.absent, since

    def holds(self, c: Condition, now: float) -> bool | None:
        so, since = self._answer(c, now)
        return so and now - since >= c.seconds if so is not None else None

    def true_since(self, item: Combination, now: float) -> float | None:
        """Since when the combination is true; None when it is not, or not known."""
        since = [self._answer(c, now)[1] + c.seconds if self.holds(c, now) else None for c in item.conditions]
        if item.how == "order":
            return since[-1] if since[-1] is not None and self._in_order(item, now) else None
        some = [s for s in since if s is not None]
        if item.how == "any":
            return min(some, default=None)
        return max(some) if len(some) == len(since) else None

    def _in_order(self, item: Combination, now: float) -> bool:
        spans = [self._last_span(c, now) for c in item.conditions]
        return all(a and b and a[0] < b[0] <= a[1] + item.within for a, b in zip(spans, spans[1:]))

    def _last_span(self, c: Condition, now: float) -> tuple[float, float] | None:
        """The last time that it was so, once it had lasted long enough."""
        camera = self.cameras.get(c.device)
        run = camera and camera.runs.get((c.key, not c.absent))
        if not run:
            return None
        end = now if self._answer(c, now)[0] else run[1]
        return (run[0] + c.seconds, end) if end - run[0] >= c.seconds else None

    def view(self) -> dict:
        now = self.clock()
        return {
            "version": self.version, "most": MOST,
            "items": [{**item.model_dump(), "fired": self.fired.get(item.id), "true": self.true_since(item, now) is not None and item.in_hours(now),
                       "holds": [self.holds(c, now) for c in item.conditions]} for item in self.items],
            "cameras": {name: {"at": camera.at, "silent": now - camera.at > SILENT_SECONDS, "error": camera.error}
                        for name, camera in self.cameras.items()}}

    # -- what follows
    async def run(self) -> None:
        while True:
            await asyncio.sleep(CHECK_SECONDS)
            try:
                await self.check()
            except Exception as exc:
                log.warning("the combinations could not be checked: %s", type(exc).__name__)
                await asyncio.sleep(10)

    async def check(self) -> None:
        async with self._lock:
            await self._load()
            now = self.clock()
            due = [item for item in self.items if item.on and self._is_due(item, now)]
            for item in due:
                self.fired[item.id] = now  # first: what cannot be stored or sent is not tried again every two seconds
            if due:
                await self._remember_fired(now)
        for item in due:
            detail = {"all": " and ", "any": " or ", "order": ", then "}[item.how].join(words(c) for c in item.conditions)
            log.info("combination %s came true", item.id)
            await self._announce(item, self._new_id(now), detail, self._photo(item, now))

    def _is_due(self, item: Combination, now: float) -> bool:
        since, last = self.true_since(item, now), self.fired.get(item.id)
        if since is None or not item.in_hours(now):
            return False
        return last is None or (since > last + CLOCKS_DIFFER and now - last >= item.pause)

    async def _remember_fired(self, now: float) -> None:
        ids = {item.id for item in self.items}
        try:
            await upsert_doc(self._http(), self._own, {"id": "combinations-fired", "type": "combinations_fired", "ttl": -1, "ts": int(now),
                                                       "fired": {k: v for k, v in self.fired.items() if k in ids}})
        except httpx.HTTPError as exc:
            log.warning("the time of an alert was not stored: %s", type(exc).__name__)

    def _new_id(self, now: float) -> str:
        """Another one each time, also for two in the same second."""
        self._last_id = max(int(now), self._last_id + 1)
        return "combined-" + datetime.fromtimestamp(self._last_id, timezone.utc).strftime("%Y%m%d-%H%M%S")

    def _photo(self, item: Combination, now: float) -> bytes | None:
        names = dict.fromkeys(c.device for c in item.conditions if item.how != "any" or self.holds(c, now))
        return side_by_side([p for name in names if name in self.cameras and (p := self.cameras[name].photo)])


# ---------------------------------------------------------------- the photo


def side_by_side(photos: list[bytes]) -> bytes | None:
    pictures = []
    for data in photos:
        try:
            picture = Image.open(io.BytesIO(data), formats=["JPEG"]).convert("RGB")
        except (OSError, ValueError, Image.DecompressionBombError):
            continue
        pictures.append(picture.resize((max(1, round(picture.width * PHOTO_HEIGHT / picture.height)), PHOTO_HEIGHT)))
    if not pictures:
        return None
    gap = 6
    whole = Image.new("RGB", (sum(p.width for p in pictures) + gap * (len(pictures) - 1), PHOTO_HEIGHT), "white")
    left = 0
    for picture in pictures:
        whole.paste(picture, (left, 0))
        left += picture.width + gap
    return _jpeg(whole)


def thumbnail(photo: bytes) -> bytes:
    picture = Image.open(io.BytesIO(photo))
    return _jpeg(picture.resize((THUMB_WIDTH, max(1, round(picture.height * THUMB_WIDTH / picture.width)))))


def _jpeg(picture: Image.Image) -> bytes:
    out = io.BytesIO()
    picture.save(out, "JPEG", quality=85)
    return out.getvalue()
