from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from .dpapi import local_dir

FILE = "agenda-prefs.json"
MODES = ("day", "week", "month", "schedule")
LANGUAGES = ("pt", "en")
ALERT_CHOICES_MAX = 120

DEFAULTS: dict[str, Any] = {
    "mode": "week", "hidden_calendars": [], "secondary_zones": [], "working_days": [1, 2, 3, 4, 5], "work_start": 540,
    "work_end": 1080, "availability_language": "pt", "alert_lead_minutes": 1, "early_alert_minutes": 10, "meeting_alerts": True,
    "menu_bar_next": True, "show_sidebar": False, "hide_titles_in_alerts": False,
}


def _strings(value: Any) -> list[str]:
    seen: list[str] = []
    for item in value if isinstance(value, list) else []:
        if isinstance(item, str) and item and item not in seen:
            seen.append(item)
    return seen


def _minutes(value: Any, fallback: int, low: int, high: int) -> int:
    return min(max(value, low), high) if isinstance(value, int) and not isinstance(value, bool) else fallback


def sanitize(raw: Any, base: dict[str, Any] | None = None) -> dict[str, Any]:
    """The preferences the Agenda understands, each clamped like the Mac's AgendaPreferences decoder."""
    base = dict(DEFAULTS if base is None else base)
    raw = raw if isinstance(raw, dict) else {}
    out = dict(base)
    if raw.get("mode") in MODES:
        out["mode"] = raw["mode"]
    for key in ("hidden_calendars", "secondary_zones"):
        if key in raw:
            out[key] = _strings(raw[key])
    if "working_days" in raw:
        days = sorted({d for d in raw["working_days"] if isinstance(d, int) and 0 <= d <= 6}) if isinstance(raw["working_days"], list) else []
        out["working_days"] = days
    if "work_start" in raw or "work_end" in raw:
        start = _minutes(raw.get("work_start"), out["work_start"], 0, 1439)
        out["work_start"], out["work_end"] = start, _minutes(raw.get("work_end"), out["work_end"], start + 15, 1440)
        out["work_end"] = max(out["work_end"], start + 15)
    if raw.get("availability_language") in LANGUAGES:
        out["availability_language"] = raw["availability_language"]
    for key in ("alert_lead_minutes", "early_alert_minutes"):
        if key in raw:
            out[key] = _minutes(raw[key], out[key], 0, ALERT_CHOICES_MAX)
    for key in ("meeting_alerts", "menu_bar_next", "show_sidebar", "hide_titles_in_alerts"):
        if isinstance(raw.get(key), bool):
            out[key] = raw[key]
    return out


class Prefs:
    def __init__(self, directory: Path | None = None) -> None:
        self.path = (directory or local_dir()) / FILE

    def read(self) -> dict[str, Any]:
        try:
            return sanitize(json.loads(self.path.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            return dict(DEFAULTS)

    def update(self, change: Any) -> dict[str, Any]:
        merged = sanitize(change, self.read())
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_name(self.path.name + ".tmp")
        temporary.write_text(json.dumps(merged, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(temporary, self.path)
        return merged

    def hidden(self) -> set[str]:
        return set(self.read()["hidden_calendars"])
