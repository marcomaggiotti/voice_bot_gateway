"""The live view: the last frame of each camera, in memory only."""

from __future__ import annotations

import time
from typing import Callable

MAX_CAMERAS = 8
NO_FRAME = {"seq": 0, "ts": 0.0, "received": 0.0, "data": b""}


class LiveFrames:
    def __init__(self, clock: Callable[[], float] = time.time):
        self.clock = clock
        self.asked: str | None = None  # the device whose live view was started last
        self._frames: dict[str, dict] = {}

    def put(self, device: str, data: bytes, taken: float) -> int:
        seq = self.get(device)["seq"] + 1
        self._frames[device] = {"seq": seq, "ts": taken, "received": self.clock(), "data": data}
        if len(self._frames) > MAX_CAMERAS:
            del self._frames[min(self._frames, key=lambda d: self._frames[d]["received"])]
        return seq

    def get(self, device: str) -> dict:
        return self._frames.get(device, NO_FRAME)

    def meta(self, device: str) -> dict:
        frame = self.get(device)
        return {"seq": frame["seq"], "taken": frame["ts"] or None, "received": frame["received"] or None}
