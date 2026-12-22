"""Microsoft Graph's `patternedRecurrence` <-> the RRULE subset the Agenda uses (see recurrence.py, which works on rule lists)."""

from __future__ import annotations

from datetime import date, timedelta

DAYS = {"sunday": "SU", "monday": "MO", "tuesday": "TU", "wednesday": "WE", "thursday": "TH", "friday": "FR", "saturday": "SA"}
FROM_DAY = {code: name for name, code in DAYS.items()}
WEEKDAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
INDEXES = {"first": 1, "second": 2, "third": 3, "fourth": 4, "last": -1}
FROM_INDEX = {number: name for name, number in INDEXES.items()}


class MappingError(ValueError):
    """A rule Graph cannot express (BYWEEKNO, BYYEARDAY, several days of the month...)."""


def to_rule(recurrence: dict | None) -> str | None:
    """Graph's recurrence as one `RRULE:` line, None for a single event."""
    if not isinstance(recurrence, dict) or not isinstance(recurrence.get("pattern"), dict):
        return None
    pattern, window = recurrence["pattern"], recurrence.get("range") or {}
    kind = pattern.get("type")
    parts: dict[str, str] = {}
    if kind == "daily":
        parts["FREQ"] = "DAILY"
    elif kind == "weekly":
        parts["FREQ"] = "WEEKLY"
        days = [DAYS[d] for d in pattern.get("daysOfWeek") or [] if d in DAYS]
        if days:
            parts["BYDAY"] = ",".join(days)
        first = pattern.get("firstDayOfWeek")
        if first in DAYS and first != "sunday":
            parts["WKST"] = DAYS[first]
    elif kind in ("absoluteMonthly", "absoluteYearly"):
        parts["FREQ"] = "MONTHLY" if kind == "absoluteMonthly" else "YEARLY"
        if kind == "absoluteYearly" and pattern.get("month"):
            parts["BYMONTH"] = str(int(pattern["month"]))
        if pattern.get("dayOfMonth"):
            parts["BYMONTHDAY"] = str(int(pattern["dayOfMonth"]))
    elif kind in ("relativeMonthly", "relativeYearly"):
        parts["FREQ"] = "MONTHLY" if kind == "relativeMonthly" else "YEARLY"
        if kind == "relativeYearly" and pattern.get("month"):
            parts["BYMONTH"] = str(int(pattern["month"]))
        days = [DAYS[d] for d in pattern.get("daysOfWeek") or [] if d in DAYS]
        position = INDEXES.get(pattern.get("index") or "first", 1)
        if len(days) == 1:
            parts["BYDAY"] = f"{position}{days[0]}"
        elif days:
            parts["BYDAY"], parts["BYSETPOS"] = ",".join(days), str(position)
    else:
        return None
    interval = int(pattern.get("interval") or 1)
    if interval > 1:
        parts["INTERVAL"] = str(interval)
    if window.get("type") == "numbered" and window.get("numberOfOccurrences"):
        parts["COUNT"] = str(int(window["numberOfOccurrences"]))
    elif window.get("type") == "endDate" and isinstance(window.get("endDate"), str) and window["endDate"][:4].isdigit():
        parts["UNTIL"] = window["endDate"][:10].replace("-", "")
    order = ["FREQ", "INTERVAL", "BYMONTH", "BYMONTHDAY", "BYDAY", "BYSETPOS", "WKST", "COUNT", "UNTIL"]
    return "RRULE:" + ";".join(f"{k}={parts[k]}" for k in order if k in parts)


def _parts(rule: str) -> dict[str, str]:
    body = rule.split(":", 1)[1] if ":" in rule else rule
    return {k.upper(): v for k, _, v in (piece.partition("=") for piece in body.split(";")) if k}


def _day_position(token: str) -> tuple[int | None, str]:
    code = token[-2:].upper()
    prefix = token[:-2]
    if code not in FROM_DAY:
        raise MappingError(token)
    return (int(prefix) if prefix.lstrip("+-").isdigit() else None), code


def to_graph(rule: str, start: date) -> dict:
    """An RRULE (as recurrence.build leaves it) as Graph's recurrence for a series that starts on `start` (a date in its own zone)."""
    parts = _parts(rule)
    freq = parts.get("FREQ", "").upper()
    interval = max(1, int(parts.get("INTERVAL", "1") or 1))
    days = [d for d in parts.get("BYDAY", "").split(",") if d]
    pattern: dict = {"interval": interval}
    if freq == "DAILY":
        pattern["type"] = "daily"
    elif freq == "WEEKLY":
        positions = [_day_position(d) for d in days]
        if any(p is not None for p, _ in positions):
            raise MappingError("weekly ordinal")
        codes = [c for _, c in positions] or [DAYS[WEEKDAY_NAMES[start.weekday()]]]
        pattern.update(type="weekly", daysOfWeek=[FROM_DAY[c] for c in codes], firstDayOfWeek=FROM_DAY.get(parts.get("WKST", "SU").upper(), "sunday"))
    elif freq in ("MONTHLY", "YEARLY"):
        month = int(parts["BYMONTH"]) if parts.get("BYMONTH", "").isdigit() else start.month
        if freq == "YEARLY":
            pattern["month"] = month
        monthdays = [d for d in parts.get("BYMONTHDAY", "").split(",") if d]
        if len(monthdays) > 1 or any(p in parts for p in ("BYWEEKNO", "BYYEARDAY")):
            raise MappingError("several days")
        if days:
            positions = [_day_position(d) for d in days]
            ordinal = positions[0][0] if len(positions) == 1 and positions[0][0] is not None else (
                int(parts["BYSETPOS"]) if parts.get("BYSETPOS", "").lstrip("+-").isdigit() else None)
            if ordinal not in FROM_INDEX:
                raise MappingError("ordinal")
            pattern.update(type="relativeMonthly" if freq == "MONTHLY" else "relativeYearly",
                           daysOfWeek=[FROM_DAY[c] for _, c in positions], index=FROM_INDEX[ordinal])
        else:
            pattern.update(type="absoluteMonthly" if freq == "MONTHLY" else "absoluteYearly",
                           dayOfMonth=int(monthdays[0]) if monthdays and monthdays[0].isdigit() else start.day)
    else:
        raise MappingError(freq)
    window: dict = {"startDate": start.isoformat()}
    if parts.get("COUNT", "").isdigit():
        window.update(type="numbered", numberOfOccurrences=int(parts["COUNT"]), endDate="0001-01-01")
    elif parts.get("UNTIL"):
        digits = parts["UNTIL"][:8]
        window.update(type="endDate", endDate=f"{digits[:4]}-{digits[4:6]}-{digits[6:8]}")
    else:
        window.update(type="noEnd", endDate="0001-01-01")
    return {"pattern": pattern, "range": window}


def ending_before(recurrence: dict, cut: date) -> dict:
    """The same series, ending the day before `cut`."""
    window = {**recurrence["range"], "type": "endDate", "endDate": (cut - timedelta(days=1)).isoformat()}
    window.pop("numberOfOccurrences", None)
    return {"pattern": dict(recurrence["pattern"]), "range": window}


def starting_on(recurrence: dict, day: date, remaining: int | None = None) -> dict:
    """The same series starting on `day`; a numbered one keeps only the `remaining` occurrences."""
    window = {**recurrence["range"], "startDate": day.isoformat()}
    if window.get("type") == "numbered" and remaining is not None:
        window["numberOfOccurrences"] = max(1, remaining)
    return {"pattern": dict(recurrence["pattern"]), "range": window}
