"""The Cat page: how often the cat moved, at what time, and its rush hours.

A camera takes a photo when something moves. The user's own program (app/tools/alert_details.py) writes down what it finds in a photo that
the user lets it process. Each movement photo with a cat in it counts once. A photo that was not processed, or in which only other things
were looked for, says nothing about the cat: it is counted as not checked, never as "no cat". Nothing goes to an AI or into a log.
"""

from __future__ import annotations

import re
from collections import Counter
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

CAT = re.compile(r"\b(cats?|kittens?)\b", re.IGNORECASE)  # the detector's labels, and the names that the user gives it, are English
IN_A_TEXT = re.compile(r"\b(cats?|kittens?|gatt[oaie]|gattin[oaie]|katzen?|kater)\b", re.IGNORECASE)  # the description can be in the user's language
RUSH_HOURS = 3  # or more, when some have the same number
ENOUGH = 5  # with fewer, the busiest hour is chance


def seen(result: dict | None) -> str:
    """What a processed photo says: "cat", "perhaps" (only the description has the word, also in "no cat"), "none", or "unknown"."""
    if result is None:
        return "unknown"
    if any(CAT.search(d["label"]) for d in result["detections"]):
        return "cat"
    if IN_A_TEXT.search(f"{result['description']} {result['finding']}"):
        return "perhaps"
    asked = result["wish"]["objects"]
    return "none" if not asked or any(CAT.search(name) for name in asked) else "unknown"


def statistics(photos: list[tuple[int, str]], start: int, end: int, zone: ZoneInfo) -> dict:
    """`photos`: the time of each movement photo in [start, end), and what `seen` says about it."""
    def local(ts: int) -> datetime:
        return datetime.fromtimestamp(ts, zone)
    cats, checked, taken = Counter(), Counter(), Counter()
    hours, hours_checked = [0] * 24, [0] * 24
    for ts, what in photos:
        moment = local(ts)
        day = moment.date()
        taken[day] += 1
        if what != "unknown":
            checked[day] += 1
            hours_checked[moment.hour] += 1
        if what == "cat":
            cats[day] += 1
            hours[moment.hour] += 1
    first, last = local(start).date(), local(end - 1).date()
    days = [first + timedelta(n) for n in range((last - first).days + 1)]
    total = sum(hours)
    busiest = max(days, key=lambda d: cats[d])
    least = max(2, sorted(hours, reverse=True)[RUSH_HOURS - 1])  # once is no rush hour
    return {
        "total": total, "photos": len(photos), "checked": sum(hours_checked),
        "days": [{"day": d.isoformat(), "cat": cats[d], "checked": checked[d], "photos": taken[d]} for d in days],
        "hours": [{"cat": c, "checked": n} for c, n in zip(hours, hours_checked)],
        # a day without a checked photo says nothing, so it does not count as a day without the cat
        "per_day": round(total / len(checked), 1) if checked else None,
        "busiest_day": {"day": busiest.isoformat(), "cat": cats[busiest]} if total else None,
        "rush_hours": sorted((h for h in range(24) if hours[h] >= least), key=lambda h: (-hours[h], h)) if total >= ENOUGH else [],
    }
