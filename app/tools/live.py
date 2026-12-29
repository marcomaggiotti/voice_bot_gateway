"""The live view: the last frame of each camera, in memory only."""

from __future__ import annotations

import time
from typing import Callable

MAX_CAMERAS = 16
NO_FRAME = {"seq": 0, "ts": 0.0, "received": 0.0, "data": b"", "motion": None}


class LiveFrames:
    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self._frames: dict[str, dict] = {}
        self._asked: dict[str, float] = {}  # until when the live view of each camera is on
        self._named: set[str] = set()  # the cameras that say their name with a frame

    def ask(self, device: str, until: float) -> None:
        self._asked[device] = until

    def sender(self, name: str | None, configured: str) -> str | None:
        """Whose frame it is. A Pi with an older sentinel does not say its name: it is then the one camera
        that can be meant. None when that is not clear: a picture must never show under another name."""
        if name:
            self._named.add(name)
            return name
        on = [d for d, until in self._asked.items() if until > self.clock()] or [configured]
        unnamed = [d for d in on if d not in self._named]
        return unnamed[0] if len(unnamed) == 1 else None

    def put(self, device: str, data: bytes, taken: float, motion: tuple[float, float] | None = None) -> int:
        """`motion`: how much of the picture moved, and how much is needed for an alert, in %."""
        seq = self.get(device)["seq"] + 1
        self._frames[device] = {"seq": seq, "ts": taken, "received": self.clock(), "data": data, "motion": motion}
        if len(self._frames) > MAX_CAMERAS:
            del self._frames[min(self._frames, key=lambda d: self._frames[d]["received"])]
        return seq

    def get(self, device: str) -> dict:
        return self._frames.get(device, NO_FRAME)

    def meta(self, device: str) -> dict:
        frame = self.get(device)
        return {"seq": frame["seq"], "taken": frame["ts"] or None, "received": frame["received"] or None}
