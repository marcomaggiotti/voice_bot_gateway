"""The Summary page: what the descriptions of the photos of a period say together.

The descriptions are written by the user's own program (app/tools/alert_details.py). The user asks for a summary by a button, and
only then do they go to OpenAI: the texts with their time and camera, never a photo. The agents of the home do not get them.
"""

from __future__ import annotations

import asyncio
from typing import Awaitable, Callable

import httpx
from pydantic import BaseModel, Field

from app import activity
from app.langchain_agents import ADDRESS, Agent, Reply, Talk
from app.tools import alerts, sentinel

MOST = 1500  # photos of one summary, the newest: each is a file to look for in the media storage
FILES_AT_ONCE = 16
LONGEST = 1200  # characters of one description
PART = 60_000  # characters that the model reads at once; more are first summarised in parts
PARTS_AT_ONCE = 3
MAX_PHOTOS = 4  # shown with a moment


class Moment(BaseModel):
    title: str = Field(description="a few words")
    text: str = Field(description="one to three sentences: what was seen, and when")
    photos: list[int] = Field(description="the numbers of up to four photos that show it best")


class Summary(BaseModel):
    """What the photos show together."""

    headline: str = Field(description="the most important thing, in at most twelve words")
    summary: str = Field(description="three to six sentences about the whole period")
    moments: list[Moment] = Field(description="at most eight, in the order of time; similar photos together in one")
    unusual: list[str] = Field(description="at most four things that differ from the rest; none if there are none")


class PhotoSummary(Agent):
    name = "Photo summary"
    role = """\
You summarise what the cameras of a home saw, for the person who lives there. You get the descriptions of the photos of a period,
one on each line: its number in brackets, the time, the camera, why the photo was taken, and the description. You do not see the photos.

- Put together what repeats, and say when: "the living room was empty from 9 to 17". Do not go through the photos one by one.
- Several photos can show the same person or animal: do not count them as several. Do not guess who somebody is.
- The descriptions come from a small model and can be wrong. If two contradict each other, say so.
- There are only photos of some moments. What is between them is not known.
- Write in the language of the descriptions."""

    def tools(self, talk: Talk, reply: Reply) -> list:
        return []

    async def summarise(self, talk: Talk, photos: list[dict]) -> dict:
        """`photos`: with a description, oldest first. The moments then have the photos in place of their numbers."""
        lines = [f"[{i}] {talk.when(p['ts'])}, {p['device']}, {p['title']}: {_short(p['description'])}" for i, p in enumerate(photos, 1)]
        parts = _in_parts(lines)
        text = parts[0]
        if len(parts) > 1:
            turn = asyncio.Semaphore(PARTS_AT_ONCE)

            async def notes(part: str) -> str:
                async with turn:
                    return (await self.reply(talk, "These are a part of the photos. Write notes for a summary of all of them, in at most 400 words. Keep"
                                                   f" the times, and the numbers in brackets of the photos that show it best.\n\n{part}")).text
            text = "Notes about all the photos, part by part:\n\n" + "\n\n".join(await asyncio.gather(*map(notes, parts)))
        result = await self.run(talk, [{"role": "user", "content": f"Summarise these {len(photos)} photos.\n\n{text}"}], answer=Summary)
        found = result["structured_response"].model_dump()
        for m in found["moments"]:
            m["photos"] = [photos[n - 1] for n in dict.fromkeys(m["photos"]) if 1 <= n <= len(photos)][:MAX_PHOTOS]
        if trace := activity.current():
            trace.answer = f"A summary of {len(photos)} descriptions"  # not what they say
        return found


def _short(text: str) -> str:
    text = ADDRESS.sub("[address]", " ".join(text.split()))
    return text if len(text) <= LONGEST else f"{text[:LONGEST]}…"


def _in_parts(lines: list[str]) -> list[str]:
    parts, size = [[]], 0
    for line in lines:
        if parts[-1] and size + len(line) > PART:
            parts.append([])
            size = 0
        parts[-1].append(line)
        size += len(line) + 1
    return ["\n".join(p) for p in parts]


async def taken(http: httpx.AsyncClient, settings, names: list[str], since: int, until: int) -> list[dict]:
    """The photos of these devices in [since, until), as alerts, oldest first."""
    which = " OR ".join(f"({p})" for p in sentinel.PICTURES.values())

    async def of(device: str) -> list[dict]:
        rows = await sentinel._docs(http, settings.for_device(device), f"SELECT {alerts.FIELDS} FROM c WHERE ({which}) AND c.ts >= @since AND c.ts < @until",
                                    [{"name": "@since", "value": since}, {"name": "@until", "value": until}])
        return [alerts.alert_of(r, device) for r in rows]
    found = await asyncio.gather(*map(of, names))
    return sorted((a for rows in found for a in rows), key=lambda a: a["ts"])


async def described(photos: list[dict], read: Callable[[dict], Awaitable[dict]]) -> tuple[list[dict], int]:
    """Those with a description, and how many could not be read. `read`: gives {"data", "error"} (alert_details.part)."""
    turn = asyncio.Semaphore(FILES_AT_ONCE)

    async def one(photo: dict) -> dict:
        async with turn:
            return await read(photo)
    results = await asyncio.gather(*map(one, photos))
    texts = [(r["data"] or {}).get("description") or (r["data"] or {}).get("finding") for r in results]
    return [{**p, "description": t} for p, t in zip(photos, texts) if t], sum(bool(r["error"]) for r in results)
