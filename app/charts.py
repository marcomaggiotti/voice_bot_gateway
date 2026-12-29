"""The charts of a report: which ones the user put on the page, in which order, and how each is drawn.

Only that is kept here, in one document next to the agents (home_agents.py). The numbers come from the page's own data, and the dashboard
draws them (web/src/charts/). Without a document the dashboard shows the charts that it starts with.
  {"id": "charts-cat", "type": "charts", "ttl": -1, "version": 3, "charts": [{"id": "k3f9", "type": "donut", "by": "part", ...}]}
"""

from __future__ import annotations

from typing import Annotated, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from app.tools.air import read_doc, upsert_doc
from app.tools.registry import PARTITION

MOST = 40
Page = Literal["cat"]
# The same names as in web/src/charts/catalogue.ts. They are stored: do not rename them.
Style = Literal[
    "circular", "combination", "speedometer", "stacked", "curved", "triangle", "cycle", "grouped", "donut", "bar", "tornado", "pyramid",
    "bubbles", "timeline", "radial", "line", "histogram", "stepped", "pie", "spline", "isoline", "area", "fraction", "figure", "half", "columns"]
Measure = Literal["movement", "cat", "other", "unchecked"]


class Chart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z0-9]{1,20}$")
    type: Style
    title: str = Field(default="", max_length=80)
    by: Literal["day", "weekday", "hour", "part", "result", "camera"]
    measures: Annotated[list[Measure], Field(min_length=1, max_length=4)]
    average: bool = False  # per day, not the total
    colourful: bool = False
    wide: bool = False
    note: str = Field(default="", max_length=1000)


class Changed(Exception):
    """Another browser stored a change since this one read the charts."""


def _id(page: str) -> str:
    return f"charts-{page}"


async def read(http: httpx.AsyncClient, settings, page: str) -> dict:
    """`charts` is null as long as the user changed nothing."""
    doc = await read_doc(http, settings.for_device(PARTITION), _id(page)) or {}
    return {"charts": doc.get("charts"), "version": doc.get("version", 0)}


async def store(http: httpx.AsyncClient, settings, page: str, charts: list[Chart] | None, version: int, now: int) -> dict:
    if (await read(http, settings, page))["version"] != version:
        raise Changed
    after = {"charts": None if charts is None else [c.model_dump() for c in charts], "version": version + 1}
    await upsert_doc(http, settings.for_device(PARTITION), {"id": _id(page), "type": "charts", "ttl": -1, "ts": now, **after})
    return after
