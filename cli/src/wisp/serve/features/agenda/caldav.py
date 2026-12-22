"""iCloud Calendar over CalDAV: discovery, events (VEVENT with recurrence), invitations and reminders (VTODO).

Credentials are an Apple ID and an app-specific password; they live only in a DPAPI `SecretFile` and are sent only as the
Basic auth header of a request, never logged and never part of an error message.
"""

from __future__ import annotations

import base64
import json
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote, unquote, urljoin, urlsplit
from xml.etree import ElementTree as ET
from zoneinfo import ZoneInfo

import httpx
import icalendar
import recurring_ical_events

from . import recurrence, series
from .dpapi import SecretFile
from .google import RSVP_CHOICES, detect_meeting
from .providers import SourceError

BASE_URL = "https://caldav.icloud.com/"


def is_icloud_url(url: str) -> bool:
    parts = urlsplit(url)
    host = parts.hostname or ""
    return parts.scheme == "https" and (host == "icloud.com" or host.endswith(".icloud.com")) and parts.port in (None, 443)
DEFAULT_COLOR = "#60A5FA"
DAV, CAL, APPLE = "{DAV:}", "{urn:ietf:params:xml:ns:caldav}", "{http://apple.com/ns/ical/}"
PARTSTATS = {"accepted": "ACCEPTED", "tentative": "TENTATIVE", "declined": "DECLINED"}
FROM_PARTSTAT = {"ACCEPTED": "accepted", "TENTATIVE": "tentative", "DECLINED": "declined"}
TILDE = "%7E"


class CaldavError(SourceError):
    MESSAGES = {
        "notConnected": "Conecte o iCloud na aba Agenda para usar este calendário.",
        "unauthorized": "O iCloud recusou o acesso; confira o Apple ID e a senha de app, ou conecte a conta de novo na aba Agenda.",
        "forbidden": "O iCloud não deixou fazer isso com esta conta.",
        "notFound": "Não achei este evento na agenda do iCloud desta conta.",
        "notInvitee": "Esta conta do iCloud não está entre os convidados do evento.",
        "changed": "O evento mudou no iCloud enquanto você editava; tente de novo.",
        "rateLimited": "O iCloud pediu uma pausa; tente de novo em instantes.",
        "network": "Sem conexão com o iCloud; confira a internet.",
        "malformed": "Não entendi a resposta do iCloud.",
        "notOrganizer": "Você não é o organizador deste evento e os convidados não podem alterá-lo; peça a quem organizou para mudar a série.",
        "needsReconnect": "Conecte esta conta do iCloud de novo com uma senha de app válida.",
    }
    STATUS = {401: "unauthorized", 403: "forbidden", 404: "notFound", 412: "changed", 429: "rateLimited"}

    @property
    def message(self) -> str:
        if self.code == "http":
            return f"O iCloud respondeu erro {self.status}; tente de novo."
        return self.MESSAGES.get(self.code, self.code)


# --- ids -----------------------------------------------------------------------------------------------------------------

def token_of(value: datetime | date) -> str:
    """An occurrence's RECURRENCE-ID as text: a date, an instant in UTC, or a floating wall time."""
    if isinstance(value, datetime):
        return series.utc_compact(value) if value.tzinfo else value.strftime("%Y%m%dT%H%M%S")
    return value.strftime("%Y%m%d")


def token_value(token: str) -> date | datetime:
    if len(token) == 8:
        return datetime.strptime(token, "%Y%m%d").date()
    if token.endswith("Z"):
        return datetime.strptime(token, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    return datetime.strptime(token, "%Y%m%dT%H%M%S")


def join_id(name: str, token: str | None = None) -> str:
    safe = quote(name, safe="").replace("~", TILDE)
    return f"{safe}~{token}" if token else safe


def split_id(event_id: str) -> tuple[str, str | None]:
    name, _, token = event_id.partition("~")
    if token:
        try:
            token_value(token)
        except ValueError:
            raise CaldavError("notFound") from None
    return unquote(name), token or None


# --- WebDAV XML ----------------------------------------------------------------------------------------------------------

@dataclass
class Resp:
    href: str
    props: dict[str, ET.Element]


def multistatus(text: str) -> list[Resp]:
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        raise CaldavError("malformed") from None
    found: list[Resp] = []
    for response in root.iter(DAV + "response"):
        props: dict[str, ET.Element] = {}
        for stat in response.findall(DAV + "propstat"):
            if " 200 " not in f" {stat.findtext(DAV + 'status') or ''} ":
                continue
            prop = stat.find(DAV + "prop")
            for child in prop if prop is not None else []:
                props[child.tag] = child
        found.append(Resp(response.findtext(DAV + "href") or "", props))
    return found


PRINCIPAL = '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>'
HOME = ('<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/>'
        "<c:calendar-user-address-set/></d:prop></d:propfind>")
CALENDARS = ('<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"><d:prop>'
             "<d:displayname/><d:resourcetype/><a:calendar-color/><c:supported-calendar-component-set/>"
             "<d:current-user-privilege-set/></d:prop></d:propfind>")


def _query(component: str, window: tuple[datetime, datetime] | None) -> str:
    stamp = lambda m: m.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")  # noqa: E731
    span = f'<c:time-range start="{stamp(window[0])}" end="{stamp(window[1])}"/>' if window else ""
    return ('<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop>'
            f'<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="{component}">{span}</c:comp-filter></c:comp-filter>'
            "</c:filter></c:calendar-query>")


def _hrefs(element: ET.Element | None) -> list[str]:
    return [h.text.strip() for h in element.iter(DAV + "href") if h.text] if element is not None else []


def parse_calendars(responses: list[Resp], home: str, account: str) -> list[dict]:
    found: list[dict] = []
    for item in responses:
        kind = item.props.get(DAV + "resourcetype")
        if kind is None or kind.find(CAL + "calendar") is None:
            continue
        folder = unquote(urlsplit(urljoin(home, item.href)).path.rstrip("/").rsplit("/", 1)[-1])
        if not folder:
            continue
        supported = item.props.get(CAL + "supported-calendar-component-set")
        components = {c.get("name", "").upper() for c in supported.findall(CAL + "comp")} if supported is not None else {"VEVENT"}
        granted = item.props.get(DAV + "current-user-privilege-set")
        names = {child.tag for privilege in granted.findall(DAV + "privilege") for child in privilege} if granted is not None else {DAV + "all"}
        color = (item.props[APPLE + "calendar-color"].text or "").strip() if APPLE + "calendar-color" in item.props else ""
        title = item.props.get(DAV + "displayname")
        found.append({"account": account, "id": folder, "title": (title.text if title is not None and title.text else folder),
                      "color": color[:7].upper() if color.startswith("#") and len(color) >= 7 else DEFAULT_COLOR,
                      "writable": bool(names & {DAV + "all", DAV + "write", DAV + "write-content"}),
                      "primary": False, "selected": True, "components": sorted(components)})
    return found


# --- iCalendar -----------------------------------------------------------------------------------------------------------

def _list(value: Any) -> list:
    return [] if value is None else value if isinstance(value, list) else [value]


def vevents(cal: icalendar.Calendar) -> list[icalendar.Event]:
    return [c for c in cal.subcomponents if c.name == "VEVENT"]


def master_of(cal: icalendar.Calendar) -> icalendar.Event | None:
    return next((c for c in vevents(cal) if "RECURRENCE-ID" not in c), None)


def override_for(cal: icalendar.Calendar, token: str) -> icalendar.Event | None:
    return next((c for c in vevents(cal) if "RECURRENCE-ID" in c and token_of(c["RECURRENCE-ID"].dt) == token), None)


def start_of(comp: icalendar.Event) -> date | datetime:
    return comp["DTSTART"].dt


def end_of(comp: icalendar.Event) -> date | datetime:
    start = start_of(comp)
    if "DTEND" in comp:
        return comp["DTEND"].dt
    if "DURATION" in comp:
        return start + comp["DURATION"].dt
    return start + timedelta(days=1) if not isinstance(start, datetime) else start


def is_all_day(comp: icalendar.Event) -> bool:
    return not isinstance(start_of(comp), datetime)


def rules_of(comp: icalendar.Event) -> list[str]:
    return ["RRULE:" + rule.to_ical().decode() for rule in _list(comp.get("RRULE"))]


def instance_for(cal: icalendar.Calendar, token: str) -> icalendar.Event | None:
    found = override_for(cal, token)
    if found is not None:
        return found
    around = token_value(token)
    low, high = (around - timedelta(days=2), around + timedelta(days=2))
    for item in recurring_ical_events.of(cal).between(low, high):
        if "RECURRENCE-ID" in item and token_of(item["RECURRENCE-ID"].dt) == token:
            return item
    return None


def _address(value: Any) -> str:
    text = str(value or "").strip()
    return text[7:].lower() if text.lower().startswith("mailto:") else text.lower()


def can_modify(comp: icalendar.Event, mine: frozenset[str]) -> bool:
    """The organizer (or the owner of an event with no guests) can change an event; a guest cannot."""
    if not _list(comp.get("ATTENDEE")) or "ORGANIZER" not in comp:
        return True
    return _address(comp["ORGANIZER"]) in mine


def _iso(moment: date | datetime) -> str:
    if isinstance(moment, datetime):
        return (moment if moment.tzinfo else moment.astimezone()).isoformat()
    return moment.isoformat()


def _alarm(comp: icalendar.Event) -> int | None:
    for alarm in comp.subcomponents:
        trigger = alarm.get("TRIGGER") if alarm.name == "VALARM" else None
        if trigger is not None and isinstance(trigger.dt, timedelta):
            return int(trigger.dt.total_seconds())
    return None


@dataclass
class Ctx:
    account: str
    addresses: frozenset[str]
    calendar: dict
    name: str
    etag: str | None
    master: icalendar.Event | None


def normalize(comp: icalendar.Event, ctx: Ctx) -> dict:
    start, end = start_of(comp), end_of(comp)
    all_day = not isinstance(start, datetime)
    first = _iso(start)
    last = _iso(max(start, end - timedelta(days=1))) if all_day else _iso(end)
    organizer = _address(comp.get("ORGANIZER")) if "ORGANIZER" in comp else ""
    attendees = []
    for raw in _list(comp.get("ATTENDEE")):
        address = _address(raw)
        status = FROM_PARTSTAT.get(str(raw.params.get("PARTSTAT", "")).upper(), "needsAction")
        attendees.append({"name": str(raw.params.get("CN") or address), "email": address or None, "status": status,
                          "organizer": bool(organizer) and address == organizer, "me": address in ctx.addresses})
    me = next((a for a in attendees if a["me"]), None)
    recid = comp.get("RECURRENCE-ID")
    source = ctx.master if ctx.master is not None else comp
    rules = rules_of(source)
    # The expander stamps a RECURRENCE-ID on every occurrence, single events included: a series is what has a rule behind it.
    recurring = bool(rules) or "RDATE" in source or ctx.master is None
    notes, location = comp.get("DESCRIPTION"), comp.get("LOCATION")
    notes, location = (str(notes) if notes is not None else None), (str(location) if location is not None else None)
    link = str(comp["URL"]) if "URL" in comp else None
    return {
        "id": join_id(ctx.name, token_of(recid.dt) if recurring and recid is not None else None),
        "title": str(comp.get("SUMMARY") or ""), "start": first, "end": last, "all_day": all_day,
        "time_zone": series.zone_name(start), "location": location or None, "notes": notes or None, "html_link": None,
        "meeting": detect_meeting(link, location, notes), "attendees": attendees,
        "my_status": me["status"] if me else None, "declined": bool(me and me["status"] == "declined"),
        "can_respond": bool(me) and not me["organizer"], "recurring": recurring,
        "busy": str(comp.get("TRANSP") or "OPAQUE").upper() != "TRANSPARENT",
        "cancelled": str(comp.get("STATUS") or "").upper() == "CANCELLED",
        "account": ctx.account, "calendar_id": ctx.calendar["id"],
        "writable": bool(ctx.calendar.get("writable", True)) and can_modify(source, ctx.addresses),
        "etag": ctx.etag, "url": link, "alarm": _alarm(comp),
        "recurrence": recurrence.parse(rules), "recurring_event_id": ctx.name if recurring else None,
    }


# --- editing -------------------------------------------------------------------------------------------------------------

Times = tuple[date | datetime, date | datetime, bool]


def resolve_times(body: dict, current: icalendar.Event | None) -> Times | None:
    """The start, the (exclusive) end and the all-day flag a body asks for, falling back to the current event for what is absent."""
    if not any(k in body for k in ("start", "end", "all_day", "time_zone")):
        return None
    all_day = body["all_day"] is True if "all_day" in body else (current is not None and is_all_day(current))
    if all_day:
        old_start = start_of(current) if current is not None else None
        old_end = end_of(current) if current is not None else None
        first = date.fromisoformat(str(body["start"])[:10]) if "start" in body else (
            series.day_of(old_start) if old_start is not None else date.today())
        if "end" in body:
            last = date.fromisoformat(str(body["end"])[:10])
        else:
            last = series.day_before(series.day_of(old_end)) if old_end is not None and not isinstance(old_start, datetime) else first
        return first, max(first, last) + timedelta(days=1), True
    wanted_zone = body.get("time_zone") if "time_zone" in body else (series.zone_name(start_of(current)) if current is not None else None)
    values = []
    for key, old in (("start", start_of(current) if current is not None else None), ("end", end_of(current) if current is not None else None)):
        if key in body:
            values.append(series.moment(body[key], wanted_zone or None))
        elif isinstance(old, datetime):
            wanted = series.zone(wanted_zone)
            values.append(old.astimezone(wanted) if wanted else old if old.tzinfo else old.astimezone())
        else:
            raise CaldavError("malformed")
    return values[0], values[1], False


def _stored(moment: datetime) -> datetime:
    return moment if isinstance(moment.tzinfo, ZoneInfo) else moment.astimezone(timezone.utc)


def set_times(comp: icalendar.Event, times: Times) -> None:
    for key in ("DTSTART", "DTEND", "DURATION"):
        comp.pop(key, None)
    start, end, all_day = times
    comp.add("dtstart", start if all_day else _stored(start))
    comp.add("dtend", end if all_day else _stored(end))


def shifted(master: icalendar.Event, instance: icalendar.Event, wanted: Times) -> Times:
    """An edit of every occurrence moves the series' first one by the amount the chosen occurrence moved."""
    start, end, all_day = wanted
    if all_day != is_all_day(master) or all_day != is_all_day(instance):
        return wanted
    new_start = start_of(master) + _gap(start, start_of(instance))
    new_end = end_of(master) + _gap(end, end_of(instance))
    return new_start, new_end, all_day


def _gap(wanted: date | datetime, old: date | datetime) -> timedelta:
    if isinstance(wanted, datetime) and isinstance(old, datetime) and wanted.tzinfo and old.tzinfo:
        zone = old.tzinfo
        return wanted.astimezone(zone).replace(tzinfo=None) - old.replace(tzinfo=None) if isinstance(zone, ZoneInfo) else wanted - old
    return wanted - old  # type: ignore[operator]


def _text(comp: icalendar.Event, key: str, value: Any) -> None:
    comp.pop(key, None)
    text = value.strip() if isinstance(value, str) else ""
    if text:
        comp.add(key.lower(), text)


def apply_fields(comp: icalendar.Event, body: dict) -> None:
    if "title" in body:
        title = body["title"]
        comp.pop("SUMMARY", None)
        comp.add("summary", title.strip() if isinstance(title, str) and title.strip() else "Sem título")
    for key, field in (("location", "LOCATION"), ("notes", "DESCRIPTION"), ("url", "URL")):
        if key in body:
            _text(comp, field, body[key])
    if "alarm" in body:
        comp.subcomponents[:] = [c for c in comp.subcomponents if c.name != "VALARM"]
        alarm = body["alarm"]
        if isinstance(alarm, (int, float)) and not isinstance(alarm, bool):
            made = icalendar.Alarm()
            made.add("action", "DISPLAY")
            made.add("description", "Lembrete")
            made.add("trigger", timedelta(seconds=-abs(round(alarm))))
            comp.add_component(made)


def apply_rule(comp: icalendar.Event, change: Any, all_day: bool) -> None:
    previous = rules_of(comp)
    comp.pop("RRULE", None)
    if isinstance(change, dict):
        for rule in recurrence.build(change, previous, all_day):
            if rule.upper().startswith("RRULE:"):
                comp.add("rrule", icalendar.vRecur.from_ical(rule.split(":", 1)[1]))


def stamp(comp: icalendar.Event) -> None:
    comp.pop("DTSTAMP", None)
    comp.add("dtstamp", datetime.now(timezone.utc))
    comp["SEQUENCE"] = int(comp.get("SEQUENCE", 0) or 0) + 1


def clone(comp: Any) -> Any:
    return type(comp).from_ical(comp.to_ical())


def make_override(cal: icalendar.Calendar, instance: icalendar.Event) -> icalendar.Event:
    fresh = clone(instance)
    for key in ("RRULE", "EXDATE", "RDATE"):
        fresh.pop(key, None)
    cal.add_component(fresh)
    return fresh


def new_calendar() -> icalendar.Calendar:
    cal = icalendar.Calendar()
    cal.add("prodid", "-//Wisp//Agenda//EN")
    cal.add("version", "2.0")
    return cal


def serialize(cal: icalendar.Calendar) -> bytes:
    cal.add_missing_timezones()
    return cal.to_ical()


def drop_from(cal: icalendar.Calendar, master: icalendar.Event, cut: date | datetime) -> list[icalendar.Event]:
    """Removes the overrides and EXDATEs at or after the cut from a series and returns the removed overrides."""
    moved = [c for c in vevents(cal) if "RECURRENCE-ID" in c and _at_or_after(c["RECURRENCE-ID"].dt, cut)]
    cal.subcomponents[:] = [c for c in cal.subcomponents if not any(c is m for m in moved)]
    kept = []
    for prop in _list(master.get("EXDATE")):
        keep = [d for d in prop.dts if not _at_or_after(d.dt, cut)]
        if keep:
            kept.append(keep)
    master.pop("EXDATE", None)
    for dts in kept:
        master.add("exdate", [d.dt for d in dts])
    return moved


def exdates_from(master: icalendar.Event, cut: date | datetime) -> list[date | datetime]:
    return [d.dt for prop in _list(master.get("EXDATE")) for d in prop.dts if _at_or_after(d.dt, cut)]


def _at_or_after(value: date | datetime, cut: date | datetime) -> bool:
    if isinstance(value, datetime) and isinstance(cut, datetime):
        return value.astimezone(timezone.utc) >= cut.astimezone(timezone.utc) if value.tzinfo and cut.tzinfo else value.replace(tzinfo=None) >= cut.replace(tzinfo=None)
    return series.day_of(value) >= series.day_of(cut)


# --- the account ---------------------------------------------------------------------------------------------------------

class CaldavAccount:
    def __init__(self, http: httpx.AsyncClient, file: SecretFile, base: str = BASE_URL) -> None:
        self.http, self.file, self.base = http, file, base

    def data(self) -> dict | None:
        raw = self.file.read()
        try:
            found = json.loads(raw) if raw else None
        except ValueError:
            return None
        return found if isinstance(found, dict) and found.get("email") and found.get("password") else None

    def save(self, data: dict) -> None:
        self.file.write(json.dumps(data).encode())

    @property
    def email(self) -> str:
        data = self.data()
        return data["email"] if data else ""

    def addresses(self) -> frozenset[str]:
        data = self.data() or {}
        return frozenset({data.get("email", "").lower(), *(a.lower() for a in data.get("addresses") or [])} - {""})

    def trust(self, url: str) -> None:
        """hrefs come from the server: with the default iCloud base, the password is never sent (nor a home saved) anywhere else."""
        if self.base == BASE_URL and not is_icloud_url(url):
            raise CaldavError("malformed")

    async def request(self, method: str, url: str, *, headers: dict | None = None, content: str | bytes | None = None,
                      credentials: dict | None = None) -> httpx.Response:
        data = credentials or self.data()
        if data is None:
            raise CaldavError("notConnected")
        self.trust(url)
        token = base64.b64encode(f"{data['email']}:{data['password']}".encode()).decode()
        sent = {"Authorization": f"Basic {token}", **(headers or {})}
        try:
            response = await self.http.request(method, url, headers=sent, content=content, follow_redirects=True)
        except httpx.HTTPError:
            raise CaldavError("network") from None
        if response.status_code >= 400:
            raise CaldavError(CaldavError.STATUS.get(response.status_code, "http"), response.status_code)
        return response

    async def _propfind(self, url: str, body: str, depth: str, credentials: dict | None = None) -> list[Resp]:
        response = await self.request("PROPFIND", url, credentials=credentials, content=body,
                                      headers={"Depth": depth, "Content-Type": "application/xml; charset=utf-8"})
        return multistatus(response.text)

    async def discover(self, credentials: dict) -> dict:
        """Principal, calendar home and the addresses invitations use, for these credentials. Raises `unauthorized` on a wrong password."""
        found = await self._propfind(self.base, PRINCIPAL, "0", credentials)
        principal = next((h for r in found for h in _hrefs(r.props.get(DAV + "current-user-principal"))), None)
        if principal is None:
            raise CaldavError("malformed")
        principal_url = urljoin(self.base, principal)
        found = await self._propfind(principal_url, HOME, "0", credentials)
        homes = [h for r in found for h in _hrefs(r.props.get(CAL + "calendar-home-set"))]
        if not homes:
            raise CaldavError("malformed")
        addresses = [a[7:] if a.lower().startswith("mailto:") else a for r in found
                     for a in _hrefs(r.props.get(CAL + "calendar-user-address-set")) if a.lower().startswith("mailto:")]
        home = urljoin(principal_url, homes[0])
        self.trust(home)
        return {**credentials, "principal": principal_url, "home": home,
                "addresses": sorted({a.lower() for a in addresses})}

    async def home(self) -> str:
        data = self.data()
        if data is None:
            raise CaldavError("notConnected")
        if not data.get("home"):
            data = await self.discover(data)
            self.save(data)
        return data["home"]

    async def all_calendars(self) -> list[dict]:
        home = await self.home()
        found = parse_calendars(await self._propfind(home, CALENDARS, "1"), home, self.email)
        return found

    async def calendar_url(self, calendar_id: str) -> str:
        return urljoin(await self.home(), quote(calendar_id, safe="") + "/")

    async def _resource(self, calendar_id: str, name: str) -> str:
        return urljoin(await self.calendar_url(calendar_id), quote(name, safe=""))

    async def fetch(self, url: str) -> tuple[icalendar.Calendar, str | None, str]:
        response = await self.request("GET", url, headers={"Accept": "text/calendar"})
        try:
            return icalendar.Calendar.from_ical(response.text), response.headers.get("etag"), response.text
        except ValueError:
            raise CaldavError("malformed") from None

    async def _put(self, url: str, content: bytes | str, *, etag: str | None = None, create: bool = False) -> str | None:
        headers = {"Content-Type": "text/calendar; charset=utf-8"}
        if create:
            headers["If-None-Match"] = "*"
        elif etag:
            headers["If-Match"] = etag
        response = await self.request("PUT", url, headers=headers, content=content)
        return response.headers.get("etag") or (await self.fetch(url))[1]

    async def _delete(self, url: str, etag: str | None = None) -> None:
        await self.request("DELETE", url, headers={"If-Match": etag} if etag else None)

    def ctx(self, calendar: dict, name: str, etag: str | None, cal: icalendar.Calendar) -> Ctx:
        return Ctx(self.email, self.addresses(), calendar, name, etag, master_of(cal))

    # events -------------------------------------------------------------------------------------------------------------

    async def list_events(self, start: datetime, end: datetime, calendar: dict) -> list[dict]:
        url = await self.calendar_url(calendar["id"])
        response = await self.request("REPORT", url, content=_query("VEVENT", (start, end)),
                                      headers={"Depth": "1", "Content-Type": "application/xml; charset=utf-8"})
        events: list[dict] = []
        for item in multistatus(response.text):
            data = item.props.get(CAL + "calendar-data")
            if data is None or not data.text:
                continue
            try:
                cal = icalendar.Calendar.from_ical(data.text)
                occurrences = recurring_ical_events.of(cal).between(start, end)
            except (ValueError, KeyError, TypeError):
                continue
            tag = item.props.get(DAV + "getetag")
            ctx = self.ctx(calendar, unquote(item.href.rstrip("/").rsplit("/", 1)[-1]), tag.text if tag is not None else None, cal)
            events += [normalize(o, ctx) for o in occurrences if str(o.get("STATUS") or "").upper() != "CANCELLED"]
        return events

    async def get_event(self, calendar: dict, event_id: str) -> dict:
        name, token = split_id(event_id)
        cal, etag, _ = await self.fetch(await self._resource(calendar["id"], name))
        master = master_of(cal)
        target = instance_for(cal, token) if token else master
        if target is None:
            raise CaldavError("notFound")
        return normalize(target, self.ctx(calendar, name, etag, cal))

    async def create_event(self, body: dict, calendar: dict) -> dict:
        times = resolve_times(body, None)
        if times is None or not isinstance(body.get("start"), str) or not isinstance(body.get("end"), str):
            raise CaldavError("malformed")
        cal, comp = new_calendar(), icalendar.Event()
        uid = str(uuid.uuid4()).upper()
        comp.add("uid", uid)
        comp.add("dtstamp", datetime.now(timezone.utc))
        apply_fields(comp, {"title": body.get("title"), **{k: v for k, v in body.items() if k in ("location", "notes", "url", "alarm")}})
        set_times(comp, times)
        if isinstance(body.get("recurrence"), dict):
            apply_rule(comp, body["recurrence"], times[2])
        cal.add_component(comp)
        name = f"{uid}.ics"
        url = await self._resource(calendar["id"], name)
        etag = await self._put(url, serialize(cal), create=True)
        first = instance_for(cal, token_of(start_of(comp))) if rules_of(comp) else comp
        return normalize(first or comp, self.ctx(calendar, name, etag, cal))

    async def update_event(self, calendar: dict, event_id: str, body: dict, scope: str) -> dict:
        name, token = split_id(event_id)
        url = await self._resource(calendar["id"], name)
        cal, etag, original = await self.fetch(url)
        master = master_of(cal)
        mine = self.addresses()
        if token is None or master is None:
            target = master or (vevents(cal) or [None])[0]
            if target is None:
                raise CaldavError("notFound")
            self._edit(target, body, None)
        else:
            instance = instance_for(cal, token)
            if instance is None:
                raise CaldavError("notFound")
            if scope == "thisAndFuture" and token != token_of(start_of(master)) and rules_of(master):
                return await self._split(calendar, name, url, cal, master, instance, token, body, etag, original, mine)
            if scope == "thisOnly":
                target = override_for(cal, token) or make_override(cal, instance)
                self._edit(target, body, None)
            else:
                target = master
                self._edit(master, body, instance)
        etag = await self._put(url, serialize(cal), etag=etag)
        shown = (instance_for(cal, token) if token else None) or (
            instance_for(cal, token_of(start_of(master))) if master is not None and rules_of(master) else None) or target
        result = normalize(shown, self.ctx(calendar, name, etag, cal))
        wanted = body.get("calendar_id")
        if isinstance(wanted, str) and wanted != calendar["id"]:
            result = await self._move(calendar, wanted, name, url, cal, etag, result)
        return result

    def _edit(self, comp: icalendar.Event, body: dict, instance: icalendar.Event | None) -> None:
        """Applies a body to `comp`. For the series' master edited from one of its occurrences the times follow that occurrence."""
        times = resolve_times(body, instance if instance is not None else comp)
        apply_fields(comp, body)
        if times is not None:
            set_times(comp, shifted(comp, instance, times) if instance is not None else times)
        if "recurrence" in body and "RECURRENCE-ID" not in comp:
            apply_rule(comp, body["recurrence"], is_all_day(comp))
        stamp(comp)

    async def _move(self, calendar: dict, target_id: str, name: str, url: str, cal: icalendar.Calendar, etag: str | None, shown: dict) -> dict:
        target = next((c for c in await self.all_calendars() if c["id"] == target_id and "VEVENT" in c["components"]), None)
        if target is None:
            raise CaldavError("notFound")
        if not target["writable"]:
            raise CaldavError("forbidden")
        fresh_url = await self._resource(target_id, name)
        moved_etag = await self._put(fresh_url, serialize(cal), create=True)
        try:
            await self._delete(url, etag)
        except CaldavError:
            try:
                await self._delete(fresh_url)
            except CaldavError:
                pass
            raise
        return {**shown, "calendar_id": target_id, "etag": moved_etag}

    async def _split(self, calendar: dict, name: str, url: str, cal: icalendar.Calendar, master: icalendar.Event,
                     instance: icalendar.Event, token: str, body: dict, etag: str | None, original: str, mine: frozenset[str]) -> dict:
        """This and the following: the old series ends before this occurrence and a new one (new UID) starts here."""
        if not can_modify(master, mine):
            raise CaldavError("notOrganizer")
        cut = token_value(token)
        cut_for_rule = instance["RECURRENCE-ID"].dt if "RECURRENCE-ID" in instance else cut
        all_day = is_all_day(master)
        rules = rules_of(master)
        before = series.occurrences_before(rules[0], start_of(master), cut_for_rule)
        cut_rules = recurrence.truncate_before(rules, cut_for_rule, all_day)
        keep = recurrence.with_remaining_count(rules, before) if recurrence.count_of(rules) is not None else list(rules)
        # What the new series carries: the overrides and exclusions that fall at or after the cut leave the old one.
        moved_dates = exdates_from(master, cut_for_rule)
        moved = [clone(c) for c in drop_from(cal, master, cut_for_rule) if token_of(c["RECURRENCE-ID"].dt) != token]
        master.pop("RRULE", None)
        for rule in cut_rules:
            if rule.upper().startswith("RRULE:"):
                master.add("rrule", icalendar.vRecur.from_ical(rule.split(":", 1)[1]))
        stamp(master)
        uid = str(uuid.uuid4()).upper()
        fresh_cal, fresh = new_calendar(), clone(instance)
        for key in ("RECURRENCE-ID", "RRULE", "EXDATE", "RDATE", "UID", "DTSTAMP", "SEQUENCE"):
            fresh.pop(key, None)
        fresh.add("uid", uid)
        fresh.add("dtstamp", datetime.now(timezone.utc))
        for rule in keep:
            if rule.upper().startswith("RRULE:"):
                fresh.add("rrule", icalendar.vRecur.from_ical(rule.split(":", 1)[1]))
        if moved_dates:
            fresh.add("exdate", moved_dates)
        times = resolve_times(body, instance)
        apply_fields(fresh, body)
        if times is not None:
            set_times(fresh, times)
        if "recurrence" in body:
            apply_rule(fresh, body["recurrence"], is_all_day(fresh))
        fresh_cal.add_component(fresh)
        for extra in moved:
            extra.pop("UID", None)
            extra.add("uid", uid)
            fresh_cal.add_component(extra)
        new_name = f"{uid}.ics"
        new_url = await self._resource(calendar["id"], new_name)
        # The old series is shortened first: if that fails nothing was created; if the new one fails the old text is put back.
        shortened = await self._put(url, serialize(cal), etag=etag)
        try:
            created = await self._put(new_url, serialize(fresh_cal), create=True)
        except CaldavError:
            try:
                await self._put(url, original, etag=shortened)
            except CaldavError:
                pass
            raise
        first = instance_for(fresh_cal, token_of(start_of(fresh))) if rules_of(fresh) else fresh
        return normalize(first or fresh, self.ctx(calendar, new_name, created, fresh_cal))

    async def delete_event(self, calendar: dict, event_id: str, scope: str) -> None:
        name, token = split_id(event_id)
        url = await self._resource(calendar["id"], name)
        if token is None or scope == "all":
            return await self._delete(url)
        cal, etag, _ = await self.fetch(url)
        master = master_of(cal)
        if master is None:
            return await self._delete(url, etag)
        instance = instance_for(cal, token)
        if instance is None:
            raise CaldavError("notFound")
        recid = instance["RECURRENCE-ID"].dt if "RECURRENCE-ID" in instance else token_value(token)
        if scope == "thisAndFuture":
            if token == token_of(start_of(master)):
                return await self._delete(url, etag)
            cut_rules = recurrence.truncate_before(rules_of(master), recid, is_all_day(master))
            drop_from(cal, master, recid)
            master.pop("RRULE", None)
            for rule in cut_rules:
                if rule.upper().startswith("RRULE:"):
                    master.add("rrule", icalendar.vRecur.from_ical(rule.split(":", 1)[1]))
        else:
            cal.subcomponents[:] = [c for c in cal.subcomponents if not ("RECURRENCE-ID" in c and token_of(c["RECURRENCE-ID"].dt) == token)]
            master.add("exdate", [recid])
        stamp(master)
        await self._put(url, serialize(cal), etag=etag)

    async def respond(self, calendar: dict, event_id: str, choice: str) -> dict:
        if choice not in RSVP_CHOICES:
            raise CaldavError("malformed")
        name, token = split_id(event_id)
        url = await self._resource(calendar["id"], name)
        cal, etag, _ = await self.fetch(url)
        master = master_of(cal)
        mine = self.addresses()
        if token and master is not None:
            instance = instance_for(cal, token)
            if instance is None:
                raise CaldavError("notFound")
            target = override_for(cal, token) or make_override(cal, instance)
        else:
            target = master or (vevents(cal) or [None])[0]
        if target is None:
            raise CaldavError("notFound")
        attendee = next((a for a in _list(target.get("ATTENDEE")) if _address(a) in mine), None)
        if attendee is None:
            raise CaldavError("notInvitee")
        attendee.params["PARTSTAT"] = PARTSTATS[choice]
        stamp(target)
        etag = await self._put(url, serialize(cal), etag=etag)
        return normalize(target, self.ctx(calendar, name, etag, cal))

    # reminders ----------------------------------------------------------------------------------------------------------

    async def reminders(self, today: date | None = None) -> list[dict]:
        """Open VTODOs due today or earlier, from every calendar that holds tasks."""
        limit = today or datetime.now().astimezone().date()
        items: list[dict] = []
        for calendar in await self.all_calendars():
            if "VTODO" not in calendar["components"]:
                continue
            url = await self.calendar_url(calendar["id"])
            response = await self.request("REPORT", url, content=_query("VTODO", None),
                                          headers={"Depth": "1", "Content-Type": "application/xml; charset=utf-8"})
            for item in multistatus(response.text):
                data = item.props.get(CAL + "calendar-data")
                if data is None or not data.text:
                    continue
                try:
                    cal = icalendar.Calendar.from_ical(data.text)
                except ValueError:
                    continue
                name = unquote(item.href.rstrip("/").rsplit("/", 1)[-1])
                for todo in (c for c in cal.subcomponents if c.name == "VTODO"):
                    if str(todo.get("STATUS") or "").upper() in ("COMPLETED", "CANCELLED") or "COMPLETED" in todo or "DUE" not in todo:
                        continue
                    due = todo["DUE"].dt
                    local = due.astimezone().date() if isinstance(due, datetime) and due.tzinfo else series.day_of(due)
                    if local > limit or not todo.get("SUMMARY"):
                        continue
                    shown = (due.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if isinstance(due, datetime) and due.tzinfo
                             else f"{series.day_of(due).isoformat()}T00:00:00Z")
                    items.append({"account": self.email, "id": f"{calendar['id']}~{join_id(name)}", "title": str(todo["SUMMARY"]),
                                  "due": shown, "list": calendar["title"]})
        return items

    async def complete_reminder(self, reminder_id: str) -> None:
        folder, _, name = reminder_id.partition("~")
        url = await self._resource(folder, unquote(name))
        cal, etag, _ = await self.fetch(url)
        todo = next((c for c in cal.subcomponents if c.name == "VTODO"), None)
        if todo is None:
            raise CaldavError("notFound")
        for key in ("STATUS", "COMPLETED", "PERCENT-COMPLETE"):
            todo.pop(key, None)
        todo.add("status", "COMPLETED")
        todo.add("completed", datetime.now(timezone.utc))
        todo.add("percent-complete", 100)
        stamp(todo)
        await self._put(url, serialize(cal), etag=etag)
