"""What the bot was asked and how it answered, for the dashboard.

Each request gets a `Trace` (held in a context variable so agents and tools
can add to it without threading it through every call). Finished traces go
into an in-memory ring buffer: the newest `capacity` requests survive until
the next restart or deploy.
"""

from __future__ import annotations

import contextvars
import itertools
import time
from collections import Counter, deque
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any

_current: contextvars.ContextVar["Trace | None"] = contextvars.ContextVar("trace", default=None)
_ids = itertools.count(1)


def _clip(value: Any, limit: int = 4000) -> Any:
    text = value if isinstance(value, str) else repr(value)
    return text if len(text) <= limit else text[:limit] + "…"


@dataclass
class ToolCall:
    name: str
    arguments: dict[str, Any]
    result: str = ""
    error: str | None = None
    ms: int = 0


@dataclass
class Trace:
    endpoint: str
    session_id: str
    id: int = field(default_factory=lambda: next(_ids))
    at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    question: str = ""
    agent: str | None = None
    answer: str = ""
    error: str | None = None
    status: int = 200
    tools: list[ToolCall] = field(default_factory=list)
    web_searches: list[str] = field(default_factory=list)
    timings_ms: dict[str, int] = field(default_factory=dict)
    tokens: dict[str, int] = field(default_factory=lambda: {"input": 0, "output": 0})
    _started: float = field(default_factory=time.perf_counter, repr=False)

    def mark(self, stage: str, since: float) -> None:
        self.timings_ms[stage] = self.timings_ms.get(stage, 0) + int((time.perf_counter() - since) * 1000)

    def add_usage(self, usage: Any) -> None:
        if usage is None:
            return
        self.tokens["input"] += int(getattr(usage, "input_tokens", 0) or 0)
        self.tokens["output"] += int(getattr(usage, "output_tokens", 0) or 0)

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data.pop("_started", None)
        for tool in data["tools"]:
            tool["result"] = _clip(tool["result"])
        return data


def current() -> Trace | None:
    return _current.get()


def begin(endpoint: str, session_id: str) -> tuple[Trace, contextvars.Token]:
    trace = Trace(endpoint=endpoint, session_id=session_id)
    return trace, _current.set(trace)


class ActivityLog:
    def __init__(self, capacity: int = 500) -> None:
        self._items: deque[Trace] = deque(maxlen=capacity)
        self.started_at = datetime.now(timezone.utc).isoformat()

    def finish(self, trace: Trace, token: contextvars.Token) -> None:
        trace.timings_ms["total"] = int((time.perf_counter() - trace._started) * 1000)
        self._items.append(trace)
        _current.reset(token)

    def list(self, limit: int = 100, after_id: int = 0) -> list[dict[str, Any]]:
        items = [t for t in self._items if t.id > after_id]
        return [t.to_dict() for t in reversed(items[-limit:])]

    def get(self, trace_id: int) -> dict[str, Any] | None:
        for trace in self._items:
            if trace.id == trace_id:
                return trace.to_dict()
        return None

    def stats(self) -> dict[str, Any]:
        items = list(self._items)
        totals = sorted(t.timings_ms.get("total", 0) for t in items)
        return {
            "since": self.started_at,
            "requests": len(items),
            "errors": sum(1 for t in items if t.error),
            "by_agent": dict(Counter(t.agent or "none" for t in items)),
            "by_endpoint": dict(Counter(t.endpoint for t in items)),
            "tools": dict(Counter(c.name for t in items for c in t.tools)),
            "latency_ms": {
                "median": totals[len(totals) // 2] if totals else 0,
                "p90": totals[int(len(totals) * 0.9)] if totals else 0,
            },
            "tokens": {
                "input": sum(t.tokens["input"] for t in items),
                "output": sum(t.tokens["output"] for t in items),
            },
        }
