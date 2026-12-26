"""Alarm lights: on a movement, the LED strips that check in with the gateway flash white and red.

The gateway alone decides. The sentinel Pi (repo sentinel_sensor_gear) has no access to the
lights: it only reports a movement, by uploading its photo, and `movement` below turns that into
an alarm according to the lights settings, which the gateway keeps. The dashboard can test or
stop the alarm. The gateway cannot reach a strip behind a home router, so the strip's player
(drago_bot) asks instead, with long polling:

    GET /v1/lights?after=<seq>&wait=25&strip=drago

answers at once when the alarm changed since `seq`, otherwise when it changes or after
`wait` seconds, whichever comes first. The answer is the alarm as it stands:

    {"seq": 1765667283112,
     "alarm": {"colors": [[255, 255, 255], [255, 0, 0]], "flash": 0.5, "seconds_left": 179.6,
               "until": "...", "started": "...", "alert_id": "motion-20261213-231503",
               "source": "sentinel"} | null,
     "last": {...the last alarm, also once it ended...} | null,
     "strips": [{"name": "drago", "seen": "...", "away": false}]}

A strip shows the colours one after the other, `flash` seconds each, until `seconds_left`
runs out. The state lives in memory: a restart of the gateway forgets a running alarm, and
the sequence number starts from the clock, so a strip never mistakes a new count for an old.
"""

from __future__ import annotations

import asyncio
import time
from collections import deque
from typing import Callable

COLORS = ((255, 255, 255), (255, 0, 0))  # white, red
FLASH_SECONDS = 0.5
MAX_SECONDS = 2 * 3600
MAX_WAIT = 30.0          # longest a strip's request is held open
STRIP_AWAY_SECONDS = 90  # a strip that has not asked for this long is shown as away
MAX_STRIPS = 20
TOO_LATE_SECONDS = 120   # a movement reported later than this no longer starts the alarm
DEFAULTS = {"lights_on_motion": True, "lights_seconds": 180, "lights_only_at_night": False}


def _iso(ts: float | None) -> str | None:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts)) if ts else None


def strip_view(name: str, seen: float, now: float) -> dict:
    return {"name": name, "seen": _iso(seen), "away": now - seen > STRIP_AWAY_SECONDS}


class AlarmLights:
    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self.seq = int(clock() * 1000)
        self.until = 0.0
        self.started: float | None = None
        self.alert_id: str | None = None
        self.source: str | None = None
        self.last: dict | None = None
        self.strips: dict[str, float] = {}
        self._reported: deque[str] = deque(maxlen=50)  # movements already acted on
        self._changed = asyncio.Event()

    @property
    def active(self) -> bool:
        return self.until > self.clock()

    def _bump(self) -> None:
        self.seq += 1
        changed, self._changed = self._changed, asyncio.Event()
        changed.set()  # wakes every strip waiting for the old state

    def trigger(self, seconds: float, alert_id: str | None = None, source: str = "sentinel") -> dict:
        """Start the alarm, or keep it going for at least `seconds` more."""
        now = self.clock()
        seconds = max(1.0, min(float(seconds), MAX_SECONDS))
        if not self.active:
            self.started = now
        self.until = max(self.until, now + seconds)
        self.alert_id = alert_id
        self.source = source
        self.last = {"started": _iso(self.started), "until": _iso(self.until), "ended": None,
                     "alert_id": self.alert_id, "source": source}
        self._bump()
        return self.view()

    def movement(self, alert_id: str, seen_at: float, mode: str | None, settings: dict) -> str:
        """The Pi reported a movement: start the alarm if the settings say so. Returns what was
        decided. A repeated upload of the same movement never restarts an alarm."""
        if alert_id in self._reported:
            return "already handled"
        self._reported.append(alert_id)
        if not settings["lights_on_motion"]:
            return "turned off in the settings"
        if self.clock() - seen_at > TOO_LATE_SECONDS:
            return "too late"
        if settings["lights_only_at_night"] and mode != "night":
            return "daytime"
        self.trigger(settings["lights_seconds"], alert_id, "sentinel")
        return "on"

    def stop(self, source: str = "dashboard") -> dict:
        if self.active and self.last:
            self.last.update(ended=_iso(self.clock()), stopped_by=source)
        self.until, self.started = 0.0, None
        self._bump()
        return self.view()

    def check_in(self, strip: str) -> None:
        self.strips[strip] = self.clock()
        if len(self.strips) > MAX_STRIPS:
            del self.strips[min(self.strips, key=self.strips.get)]

    def alarm_view(self) -> dict | None:
        now = self.clock()
        if self.until <= now:
            return None
        return {"colors": [list(c) for c in COLORS], "flash": FLASH_SECONDS,
                "seconds_left": round(self.until - now, 1), "until": _iso(self.until),
                "started": _iso(self.started), "alert_id": self.alert_id, "source": self.source}

    def view(self) -> dict:
        now = self.clock()
        last = dict(self.last) if self.last else None
        if last and not last.get("ended") and self.until <= now:
            last["ended"] = _iso(self.until)
        return {"seq": self.seq, "alarm": self.alarm_view(), "last": last,
                "strips": [strip_view(name, seen, now)
                           for name, seen in sorted(self.strips.items(), key=lambda kv: -kv[1])]}

    async def wait(self, after: int | None, timeout: float) -> dict:
        """The state once it differs from `after`, or after `timeout` seconds."""
        if after is not None and after == self.seq and timeout > 0:
            changed = self._changed
            try:
                await asyncio.wait_for(changed.wait(), min(timeout, MAX_WAIT))
            except asyncio.TimeoutError:
                pass
        return self.view()
