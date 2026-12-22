"""What the CalDAV and Microsoft sources share: reading the times of an API body, and counting a series' occurrences."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from itertools import islice
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dateutil import rrule

COUNT_LIMIT = 20000


def zone(name: str | None) -> ZoneInfo | None:
    if not name or not isinstance(name, str):
        return None
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return None


def zone_name(moment: datetime | date | None) -> str | None:
    """The IANA name a datetime carries, None for UTC, offsets and floating times."""
    key = getattr(getattr(moment, "tzinfo", None), "key", None)
    return key if isinstance(key, str) and key not in ("UTC", "Etc/UTC") else None


def moment(value: str, zone_name_: str | None) -> datetime:
    """A body's start or end as an aware datetime. The wall time `2026-12-15T10:00:00` belongs to `zone_name_`; an instant
    (`...Z` or `+03:00`) is shown in that zone; no zone at all keeps the instant, and a bare wall time is the machine's own."""
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    wanted = zone(zone_name_)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=wanted) if wanted else parsed.astimezone()
    return parsed.astimezone(wanted) if wanted else parsed


def day_of(value: datetime | date) -> date:
    return value.date() if isinstance(value, datetime) else value


def occurrences_before(rule: str, start: datetime | date, cut: datetime | date) -> int:
    """How many occurrences the rule generates strictly before `cut`. RFC 5545: COUNT also counts the excluded ones,
    so this ignores EXDATEs and overrides, exactly what a COUNT split needs."""
    all_day = not isinstance(start, datetime)
    first = datetime(start.year, start.month, start.day) if all_day else start
    limit = datetime(*day_of(cut).timetuple()[:3]) if all_day else cut
    if not all_day and limit.tzinfo is None and first.tzinfo is not None:
        limit = limit.astimezone()
    body = rule.split(":", 1)[1] if rule.upper().startswith("RRULE:") else rule
    try:
        generated = rrulestr(body, first)
    except (ValueError, TypeError):
        return 0
    count = 0
    for item in islice(generated, COUNT_LIMIT):
        if item >= limit:
            break
        count += 1
    return count


def rrulestr(body: str, first: datetime) -> rrule.rrule:
    parts = dict(piece.partition("=")[::2] for piece in body.split(";") if piece)
    if "UNTIL" in parts:
        digits = parts["UNTIL"].rstrip("Z")
        if len(digits) == 8:
            digits += "T235959"
        parts["UNTIL"] = digits + ("Z" if first.tzinfo is not None else "")
    return rrule.rrulestr(";".join(f"{k}={v}" for k, v in parts.items()), dtstart=first)


def utc_compact(value: datetime) -> str:
    return value.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def day_before(value: date) -> date:
    return value - timedelta(days=1)
