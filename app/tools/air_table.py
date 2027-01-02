"""The readings of the air sensor as a table: one row for each reading, or for so many minutes, each with its statistics.

  {"ts": 1767190500, "n": 15, "pm25": {"mean": 1.3, "min": 1.1, "max": 1.5, "median": 1.3, "p95": 1.5, "sd": 0.12}, "pm10": {...}}

`max` is that of the readings themselves: the Pi averages many measurements into one reading and keeps the highest.
"""

from __future__ import annotations

import statistics
from datetime import datetime
from zoneinfo import ZoneInfo

STEPS = (0, 5, 15, 60, 1440)  # minutes; 0: each reading, 1440: a day of the user's time zone
MOST = 3000  # rows
METRICS = ("pm25", "pm10")


class TooMany(ValueError):
    pass


def table(readings: list[dict], step: int, zone: ZoneInfo) -> list[dict]:
    """Sorted by time, like `readings`."""
    groups: dict[int, list[dict]] = {}
    for r in readings:
        if all(r.get(m) is not None for m in METRICS):
            groups.setdefault(_begin(int(r["ts"]), step, zone), []).append(r)
    if len(groups) > MOST:
        raise TooMany(f"that would be {len(groups)} rows, and at most {MOST} are possible: choose a shorter time or more minutes for each row")
    return [{"ts": ts, "n": len(rows), **{m: _numbers(rows, m) for m in METRICS}} for ts, rows in groups.items()]


def _begin(ts: int, step: int, zone: ZoneInfo) -> int:
    if step == 1440:
        return int(datetime.fromtimestamp(ts, zone).replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    return ts // (step * 60) * step * 60 if step else ts


def _numbers(rows: list[dict], metric: str) -> dict:
    values = sorted(r[metric] for r in rows)
    return {"mean": round(statistics.fmean(values), 2), "min": values[0], "max": max(r.get(f"{metric}_max") or r[metric] for r in rows),
            "median": round(statistics.median(values), 2), "p95": round(percentile(values, 0.95), 2),
            "sd": round(statistics.stdev(values), 2) if len(values) > 1 else None}


def percentile(values: list[float], part: float) -> float:
    """Of sorted values, between the two nearest ones."""
    at = (len(values) - 1) * part
    low = int(at)
    return values[low] + (values[min(low + 1, len(values) - 1)] - values[low]) * (at - low)
