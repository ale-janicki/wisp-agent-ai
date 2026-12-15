from __future__ import annotations

from datetime import date, datetime, timedelta, timezone, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

FREQUENCIES = {"DAILY": "daily", "WEEKLY": "weekly", "MONTHLY": "monthly", "YEARLY": "yearly"}
BY_NAME = {name: key for key, name in FREQUENCIES.items()}
DETAIL_PARTS = ("BYDAY", "BYMONTHDAY", "BYMONTH", "BYWEEKNO", "BYYEARDAY", "BYSETPOS")


def _rrules(rules: list[str]) -> list[str]:
    return [r for r in rules if r.upper().startswith("RRULE:")]


def _parts(rule: str) -> dict[str, str]:
    body = rule.split(":", 1)[1] if ":" in rule else rule
    out: dict[str, str] = {}
    for piece in body.split(";"):
        key, _, value = piece.partition("=")
        if key:
            out[key.upper()] = value
    return out


def _join(parts: dict[str, str]) -> str:
    order = ["FREQ", "INTERVAL", *DETAIL_PARTS, "WKST", "COUNT", "UNTIL"]
    keys = [k for k in order if k in parts] + [k for k in parts if k not in order]
    return "RRULE:" + ";".join(f"{k}={parts[k]}" for k in keys)


def _until_date(value: str) -> str | None:
    digits = value[:8]
    if len(digits) == 8 and digits.isdigit():
        return f"{digits[:4]}-{digits[4:6]}-{digits[6:8]}"
    return None


def parse(rules: list[str] | None) -> dict | None:
    """The first RRULE as the Mac's CalRecurrence (frequency, interval, end), plus how many rules the event has."""
    found = _rrules(rules or [])
    if not found:
        return None
    parts = _parts(found[0])
    frequency = FREQUENCIES.get(parts.get("FREQ", "").upper())
    if frequency is None:
        return None
    try:
        interval = max(1, int(parts.get("INTERVAL", "1")))
    except ValueError:
        interval = 1
    end: dict = {"mode": "never"}
    if "COUNT" in parts and parts["COUNT"].isdigit():
        end = {"mode": "count", "count": max(1, int(parts["COUNT"]))}
    elif "UNTIL" in parts and _until_date(parts["UNTIL"]):
        end = {"mode": "until", "until": _until_date(parts["UNTIL"])}
    return {"frequency": frequency, "interval": interval, "end": end,
            "detail": any(k in parts for k in DETAIL_PARTS), "rule_count": len(found)}


def _until_value(day: str, all_day: bool) -> str:
    compact = day[:10].replace("-", "")
    return compact if all_day else f"{compact}T235959Z"


def build(change: dict, previous: list[str] | None, all_day: bool) -> list[str]:
    """New rule list for a recurrence change. The same frequency keeps the old rule's details (days of the week...)."""
    others = [r for r in (previous or []) if not r.upper().startswith("RRULE:")]
    frequency = BY_NAME.get(str(change.get("frequency", "")).lower())
    if frequency is None:
        return others
    old = _rrules(previous or [])
    base = _parts(old[0]) if old and _parts(old[0]).get("FREQ") == frequency else {"FREQ": frequency}
    parts = dict(base)
    parts.pop("COUNT", None)
    parts.pop("UNTIL", None)
    interval = max(1, int(change.get("interval") or 1))
    if interval > 1:
        parts["INTERVAL"] = str(interval)
    else:
        parts.pop("INTERVAL", None)
    end = change.get("end") if isinstance(change.get("end"), dict) else {}
    if end.get("mode") == "count":
        parts["COUNT"] = str(max(1, int(end.get("count") or 1)))
    elif end.get("mode") == "until" and isinstance(end.get("until"), str):
        parts["UNTIL"] = _until_value(end["until"], all_day)
    return [_join(parts), *others]


def truncate_before(rules: list[str], instance_start: datetime | date, all_day: bool) -> list[str]:
    """The series ends right before this occurrence (Google's own way to split a series)."""
    out: list[str] = []
    for rule in rules:
        if not rule.upper().startswith("RRULE:"):
            out.append(rule)
            continue
        parts = _parts(rule)
        parts.pop("COUNT", None)
        if all_day:
            day = instance_start.date() if isinstance(instance_start, datetime) else instance_start
            parts["UNTIL"] = (day - timedelta(days=1)).strftime("%Y%m%d")
        else:
            moment = instance_start.astimezone(timezone.utc) - timedelta(seconds=1)
            parts["UNTIL"] = moment.strftime("%Y%m%dT%H%M%SZ")
        out.append(_join(parts))
    return out


def with_remaining_count(rules: list[str], before: int) -> list[str]:
    """For the new half of a split series: a COUNT rule only has what is left after the occurrences already gone."""
    out = []
    for rule in rules:
        if rule.upper().startswith("RRULE:"):
            parts = _parts(rule)
            parts.pop("UNTIL", None) if "COUNT" in parts else None
            if parts.get("COUNT", "").isdigit():
                parts["COUNT"] = str(max(1, int(parts["COUNT"]) - before))
            out.append(_join(parts))
        else:
            out.append(rule)
    return out


def count_of(rules: list[str]) -> int | None:
    found = _rrules(rules)
    value = _parts(found[0]).get("COUNT") if found else None
    return int(value) if value and value.isdigit() else None


def exdates(rules: list[str], fallback: tzinfo | None = None) -> list[datetime]:
    """Every EXDATE of the rule list as an aware datetime (a date means local midnight), so it can be compared with a cut point."""
    found: list[datetime] = []
    for rule in rules:
        head, _, values = rule.partition(":")
        if not head.upper().startswith("EXDATE"):
            continue
        zone = fallback
        for param in head.split(";")[1:]:
            key, _, value = param.partition("=")
            if key.upper() == "TZID":
                try:
                    zone = ZoneInfo(value)
                except (ZoneInfoNotFoundError, ValueError):
                    pass
        for value in values.split(","):
            value = value.strip()
            try:
                if len(value) == 8:
                    moment = datetime.strptime(value, "%Y%m%d").astimezone()
                elif value.endswith("Z"):
                    moment = datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
                else:
                    moment = datetime.strptime(value, "%Y%m%dT%H%M%S").replace(tzinfo=zone).astimezone()
            except ValueError:
                continue
            found.append(moment)
    return found
