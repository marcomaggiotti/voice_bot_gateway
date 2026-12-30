"""Everything known about one alert: the air and the temperature in the room at that time, the weather outside, and
what the user's detection program saw in the photo.

That program (repo detect_image_engine_local) runs on the user's own PC. For a photo that the user lets it process,
it stores a file next to the photo in the media storage, `<device>/alerts/<alert id>.result.json`:

    {"description": "A cat sits on the sofa.", "finding": "Yes, the window is open.", "action": "save",
     "reason": "...", "detections": [{"label": "cat", "category": "pet", "confidence": 0.91,
     "box": [0.1, 0.2, 0.4, 0.6], "outline": [[0.1, 0.2], ...]}], "wish": {"objects": ["cat"], "instructions": "..."},
     "processed": "2026-12-27T23:40:00+01:00", "detector": "...", "vision": "...", "rotate": 180}

Boxes and outlines are parts (0 to 1) of the photo after it was turned clockwise by `rotate` degrees.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Annotated, Any, Awaitable, Literal

import httpx
from pydantic import AfterValidator, BaseModel, ConfigDict, ValidationError

from app import media
from app.tools import air
from app.tools.outdoors import HOUR, NoWeather, Outdoors

log = logging.getLogger("gateway.alert_details")

AROUND = 3600  # how much of the readings before and after the alert is shown
LONGEST = 24 * 3600
NEAR = 15 * 60  # a reading further away says nothing about that moment


async def find(http: httpx.AsyncClient, settings, alert_id: str) -> dict | None:
    """The document of an alert, which knows its own id only when the Pi gave it one."""
    rows = await air.query(
        http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container, settings.air_device_id,
        "SELECT * FROM c WHERE (c.alert_id = @id OR c.id = @id)"
        " AND c.type IN ('motion_alert', 'combination_alert', 'pm_alarm', 'pm_peak', 'sensor_alert', 'pi_outage', 'net_event')",
        [{"name": "@id", "value": alert_id}])
    return rows[0] if rows else None


async def part(work: Awaitable[Any]) -> dict:
    """Each part of the details can be missing without the others: {"data": ..., "error": why there is none}."""
    try:
        return {"data": await work, "error": None}
    except (NoWeather, Unreadable, media.MediaError) as exc:
        return {"data": None, "error": str(exc)}
    except httpx.HTTPError as exc:
        return {"data": None, "error": f"could not be read ({type(exc).__name__})"}


# ------------------------------------------------------------------- the air, inside and outside


async def dust(http: httpx.AsyncClient, settings, start: int, end: int, now: int) -> dict | None:
    """The fine dust from an hour before the alert to an hour after it, and at the moment when it began."""
    since, until = start - AROUND, min(end + AROUND, start + LONGEST, now)
    rows = await air.air_between(http, settings, since, until)
    points = air.downsample(rows, since, until, max_points=180)
    highest = {metric: max((r[metric] for r in rows if r.get(metric) is not None), default=None) for metric in ("pm25", "pm10")}
    return {"since": since, "until": until, "at": nearest(rows, start), "highest": highest, "points": points} if points else None


async def room(http: httpx.AsyncClient, settings, moment: int) -> dict | None:
    rows = await air.query(
        http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container, settings.air_device_id,
        "SELECT c.ts, c.temperature, c.humidity, c.pressure FROM c WHERE c.type = 'temperature' AND c.ts >= @since AND c.ts <= @until",
        [{"name": "@since", "value": moment - NEAR}, {"name": "@until", "value": moment + NEAR}])
    return nearest(rows, moment)


def nearest(rows: list[dict], moment: int) -> dict | None:
    close = [r for r in rows if abs(r["ts"] - moment) <= NEAR]
    return min(close, key=lambda r: abs(r["ts"] - moment), default=None)


async def weather(outdoors: Outdoors, moment: int) -> dict | None:
    """Outside, in the hour of the alert."""
    hour = moment // HOUR * HOUR
    row = (await outdoors.hours(hour, hour + 1)).get(hour)
    return row and {"ts": hour, "town": outdoors.home_town(), **row}


# --------------------------------------------------------------------- what is in the photo


class Unreadable(Exception):
    """The file is there, but it is not what is expected."""


def _a_time(text: str) -> str:
    datetime.fromisoformat(text)
    return text


Part = Annotated[float, AfterValidator(lambda n: round(min(max(n, 0.0), 1.0), 4))]  # short: the outlines have hundreds


class Detection(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    label: str
    category: Literal["person", "pet", "other"] = "other"
    confidence: Part
    box: tuple[Part, Part, Part, Part]
    outline: list[tuple[Part, Part]] = []


class Wish(BaseModel):
    objects: list[str] = []
    instructions: str = ""
    closely: bool = False


class PhotoResult(BaseModel):
    """The fields that the dashboard shows. Others, such as new ones, are ignored."""

    description: str = ""
    finding: str = ""
    reason: str = ""
    action: str = ""
    detections: list[Detection] = []
    wish: Wish = Wish()
    processed: Annotated[str, AfterValidator(_a_time)] | None = None
    detector: str = ""
    vision: str = ""
    rotate: Literal[0, 90, 180, 270] = 0


def photo_result(data: bytes | None) -> dict | None:
    if data is None:
        return None
    try:
        return PhotoResult.model_validate_json(data).model_dump()
    except ValidationError as exc:
        log.warning("a photo's description could not be read: %d fields are not as expected", exc.error_count())
        raise Unreadable("the description of this photo cannot be read; process the photo again") from None
