"""Settings the dashboard can change while the gateway runs.

Defaults come from environment variables. Changes are written to a small
JSON file; on a free Render instance (no disk) that file is lost on every
deploy or restart, and the environment defaults apply again. Set the
BOT_HOME_* variables in Render for values that must stick.
"""

from __future__ import annotations

import json
import logging
import os
from typing import Any

from app.config import Settings

log = logging.getLogger("gateway.runtime")

FIELDS = ("home_location", "home_stop")


class RuntimeSettings:
    def __init__(self, settings: Settings) -> None:
        self.path = settings.runtime_settings_path
        self.values: dict[str, str] = {
            "home_location": settings.bot_home_location,
            "home_stop": settings.bot_home_stop,
        }
        try:
            with open(self.path) as fh:
                saved = json.load(fh)
            self.values.update({k: str(v) for k, v in saved.items() if k in FIELDS})
        except (OSError, ValueError):
            pass

    @property
    def home_location(self) -> str:
        return self.values["home_location"]

    @property
    def home_stop(self) -> str:
        return self.values["home_stop"]

    def update(self, changes: dict[str, Any]) -> dict[str, str]:
        for key, value in changes.items():
            if key in FIELDS and value is not None:
                self.values[key] = str(value).strip()
        try:
            os.makedirs(os.path.dirname(self.path) or ".", exist_ok=True)
            with open(self.path, "w") as fh:
                json.dump(self.values, fh)
        except OSError:
            log.warning("could not save runtime settings to %s", self.path)
        return dict(self.values)
