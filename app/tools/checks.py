"""Whether a movement has to be checked by the user, and what the user said.

Who or what moved is known from two places: the detection program on the user's PC, if the photo was processed there (alert_details.py), and
the camera's Pi, which looks for persons and pets while something moves (`seen` in its document). The first is the better one.

  a person                            to check: perhaps an intrusion
  not known: nobody looked            to check
  nothing recognised, at night        to check: in the dark much is missed
  only a pet, or nothing by day       no check needed

What the user said is a document of its own, as the Pi writes its document of the movement again:
  {"id": "<device>-check-<alert id>", "type": "alert_check", "alert_id": ..., "ts": <time of the movement>, "verdict": "intrusion" | "fine", "at": ...}
"""

from __future__ import annotations

import time
from typing import Awaitable, Callable, Literal

import httpx

from app.tools.air import query, read_doc, upsert_doc

Verdict = Literal["intrusion", "fine"]
PETS = {"cat", "dog", "bird"}
RECENT = 24 * 3600
MOST = 100
LOOK_AGAIN = 600  # for a photo that the PC had not processed
KEPT = 500


def who(result: dict | None, seen: list[str] | None) -> str:
    """"person", "pet", "nothing" or "unknown"."""
    kinds = {d["category"] for d in (result or {}).get("detections", [])}
    if not kinds:
        if seen is None:
            return "unknown"
        kinds = {"person" if name == "person" else "pet" if name in PETS else "other" for name in seen}
    return "person" if "person" in kinds else "pet" if "pet" in kinds else "nothing"


def names(result: dict | None, seen: list[str] | None) -> list[str]:
    return sorted({d["label"] for d in (result or {}).get("detections", [])} or set(seen or []))


def check(movement: dict, result: dict | None, verdict: str | None) -> dict:
    what = who(result, movement.get("seen"))
    needed = what in ("person", "unknown") or (what == "nothing" and movement.get("mode") == "night")
    return {"alert_id": movement["alert_id"], "ts": movement["ts"], "who": what, "names": names(result, movement.get("seen")),
            "verdict": verdict, "needed": needed and verdict is None}


class Results:
    """What the PC found in a photo, asked for once: it seldom changes, and the overview looks every minute."""

    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self._kept: dict[tuple[str, str], tuple[float, dict | None]] = {}

    async def get(self, device: str, alert_id: str, read: Callable[[], Awaitable[dict | None]]) -> dict | None:
        key, now = (device, alert_id), self.clock()
        if key not in self._kept or now - self._kept[key][0] > LOOK_AGAIN:
            self._kept.pop(key, None)
            self._kept[key] = now, await read()
            while len(self._kept) > KEPT:
                del self._kept[next(iter(self._kept))]
        return self._kept[key][1]


async def recent(http: httpx.AsyncClient, settings, now: float) -> tuple[list[dict], dict[str, str]]:
    """The movements of the last day, newest first, or the last one before; and what the user said about them."""
    async def docs(sql: str, *parameters: dict) -> list[dict]:
        return await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database, settings.cosmos_container,
                           settings.air_device_id, sql, list(parameters))

    def limit(n: int) -> list[dict]:
        return [{"name": "@offset", "value": 0}, {"name": "@limit", "value": n}]
    since = {"name": "@since", "value": int(now) - RECENT}
    page = "ORDER BY c.ts DESC OFFSET @offset LIMIT @limit"
    movements = await docs(f"SELECT * FROM c WHERE c.type = 'motion_alert' AND c.ts >= @since {page}", since, *limit(MOST))
    if not movements:
        movements = await docs(f"SELECT * FROM c WHERE c.type = 'motion_alert' {page}", *limit(1))
    if not movements:
        return [], {}
    said = await docs("SELECT * FROM c WHERE c.type = 'alert_check' AND c.ts >= @since", {"name": "@since", "value": movements[-1]["ts"]})
    return movements, {d["alert_id"]: d["verdict"] for d in said if d.get("verdict")}


def _id(settings, alert_id: str) -> str:
    return f"{settings.air_device_id}-check-{alert_id}"


async def verdict(http: httpx.AsyncClient, settings, alert_id: str) -> str | None:
    return (await read_doc(http, settings, _id(settings, alert_id)) or {}).get("verdict")


async def store(http: httpx.AsyncClient, settings, movement: dict, said: Verdict | None, now: float) -> None:
    await upsert_doc(http, settings, {"id": _id(settings, movement["alert_id"]), "type": "alert_check", "alert_id": movement["alert_id"],
                                      "ts": movement["ts"], "verdict": said, "at": int(now)})
