"""Short per-device conversation memory so follow-ups ("and tomorrow?") work.

In-process only: fine for the single instance this blueprint runs. It is lost
on every deploy/restart, which for a kitchen voice bot is a feature.
"""

from __future__ import annotations

import time
from collections import deque


class ConversationMemory:
    def __init__(self, max_turns: int = 6, ttl_seconds: int = 900) -> None:
        self.max_turns = max_turns
        self.ttl = ttl_seconds
        self._turns: dict[str, deque[tuple[str, str, str]]] = {}
        self._seen: dict[str, float] = {}

    def history(self, session_id: str) -> list[dict[str, str]]:
        self._expire()
        messages: list[dict[str, str]] = []
        for user, assistant, _agent in self._turns.get(session_id, ()):
            messages.append({"role": "user", "content": user})
            messages.append({"role": "assistant", "content": assistant})
        return messages

    def last_agent(self, session_id: str) -> str | None:
        turns = self._turns.get(session_id)
        return turns[-1][2] if turns else None

    def add(self, session_id: str, user: str, assistant: str, agent: str) -> None:
        turns = self._turns.setdefault(session_id, deque(maxlen=self.max_turns))
        turns.append((user, assistant, agent))
        self._seen[session_id] = time.monotonic()

    def clear(self, session_id: str) -> None:
        self._turns.pop(session_id, None)
        self._seen.pop(session_id, None)

    def _expire(self) -> None:
        cutoff = time.monotonic() - self.ttl
        for sid in [s for s, t in self._seen.items() if t < cutoff]:
            self.clear(sid)
