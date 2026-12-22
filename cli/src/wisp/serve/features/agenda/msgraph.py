"""Microsoft 365 / Outlook.com calendars and To Do over Microsoft Graph (OAuth 2.0 authorization code + PKCE, public client)."""

from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable
from urllib.parse import quote, urlsplit
from zoneinfo import ZoneInfo

import httpx
from icalendar.timezone.windows_to_olson import WINDOWS_TO_OLSON

from . import graph_recurrence, oauth, recurrence, series
from .dpapi import SecretFile
from .google import RSVP_CHOICES, detect_meeting
from .providers import SourceError

AUTHORIZE = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
TOKEN = "https://login.microsoftonline.com/common/oauth2/v2.0/token"
GRAPH = "https://graph.microsoft.com/v1.0"
SCOPES = ["offline_access", "Calendars.ReadWrite", "Tasks.ReadWrite", "User.Read"]
REDIRECT_PATH = "/callback"
REDIRECT_HOST = "localhost"
EXPIRY_SKEW = 60.0
DEFAULT_COLOR = "#0F6CBD"
PREFER = 'outlook.timezone="UTC", outlook.body-content-type="text"'
PAGES = 20
GUID = re.compile(r"^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
COLORS = {"auto": "#0F6CBD", "lightBlue": "#69AFE5", "lightGreen": "#7BC96F", "lightOrange": "#F4A261", "lightGray": "#A0A0A0",
          "lightYellow": "#F2C94C", "lightTeal": "#4DB6AC", "lightPink": "#F48FB1", "lightBrown": "#A1887F",
          "lightRed": "#E57373", "maxColor": "#9B59B6"}
# Graph names a time zone the Windows way unless asked otherwise: icalendar (already a dependency) ships the full CLDR windowsZones mapping.
WINDOWS_ZONES = {**WINDOWS_TO_OLSON, "UTC": "UTC"}
FROM_RESPONSE = {"accepted": "accepted", "organizer": "accepted", "tentativelyAccepted": "tentative", "declined": "declined"}
RESPONSE_ACTIONS = {"accepted": "accept", "tentative": "tentativelyAccept", "declined": "decline"}


class MicrosoftError(SourceError):
    MESSAGES = {
        "notConnected": "Conecte o Microsoft na aba Agenda para usar este calendário.",
        "unauthorized": "O Microsoft recusou o acesso; reconecte a conta na aba Agenda.",
        "forbidden": "O Microsoft não deixou fazer isso com esta conta.",
        "notFound": "Não achei este evento na agenda do Microsoft desta conta.",
        "notInvitee": "Esta conta do Microsoft não é convidada deste evento (quem organiza não responde ao próprio convite).",
        "changed": "O evento mudou no Microsoft enquanto você editava; tente de novo.",
        "rateLimited": "O Microsoft pediu uma pausa; tente de novo em instantes.",
        "network": "Sem conexão com o Microsoft; confira a internet.",
        "malformed": "Não entendi a resposta do Microsoft.",
        "notOrganizer": "Você não é o organizador deste evento; peça a quem organizou para mudar a série.",
        "needsReconnect": "Reconecte esta conta do Microsoft para ver os lembretes (o app do Azure precisa da permissão Tasks.ReadWrite).",
        "cannotMove": "O Microsoft não deixa mover um evento para outro calendário; crie-o de novo no calendário desejado.",
        "unsupportedRule": "Essa repetição não existe no Outlook; escolha uma frequência mais simples.",
    }
    STATUS = {401: "unauthorized", 403: "forbidden", 404: "notFound", 412: "changed", 429: "rateLimited"}

    @property
    def message(self) -> str:
        if self.code == "http":
            return f"O Microsoft respondeu erro {self.status}; tente de novo."
        return self.MESSAGES.get(self.code, self.code)


class MicrosoftAuthError(Exception):
    def __init__(self, reason: str, detail: str = "") -> None:
        super().__init__(reason)
        self.reason, self.detail = reason, detail


CLIENT_MESSAGES = {
    "empty": "Cole o ID do aplicativo (cliente) que o Azure mostra na página do registro.",
    "format": "Esse ID não parece certo: ele tem 36 caracteres, como 00000000-0000-0000-0000-000000000000.",
}


class ClientParseError(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class MicrosoftClient:
    """An Azure app registration (public client): its id is all the login needs, no secret."""

    client_id: str

    @staticmethod
    def parse(text: str | bytes) -> "MicrosoftClient":
        raw = (text.decode() if isinstance(text, bytes) else text).strip()
        if raw.startswith("{"):
            try:
                raw = str(json.loads(raw).get("client_id") or "").strip()
            except (ValueError, AttributeError):
                raise ClientParseError("format") from None
        if not raw:
            raise ClientParseError("empty")
        if not GUID.match(raw):
            raise ClientParseError("format")
        return MicrosoftClient(raw.lower())

    def serialized(self) -> bytes:
        return json.dumps({"client_id": self.client_id}).encode()


@dataclass
class MicrosoftToken:
    access_token: str
    refresh_token: str
    expires_at: float
    email: str

    def needs_refresh(self, now: float, skew: float = EXPIRY_SKEW) -> bool:
        return now + skew >= self.expires_at


def authorization_url(client_id: str, redirect: str, state: str, code_challenge: str) -> str:
    return AUTHORIZE + "?" + oauth.query([
        ("client_id", client_id), ("response_type", "code"), ("redirect_uri", redirect), ("response_mode", "query"),
        ("scope", " ".join(SCOPES)), ("state", state), ("code_challenge_method", "S256"), ("code_challenge", code_challenge),
        ("prompt", "select_account"),
    ])


def token_from_response(data: Any, now: float, previous: MicrosoftToken | None, email: str | None = None) -> MicrosoftToken:
    if not isinstance(data, dict):
        raise MicrosoftAuthError("malformed")
    if isinstance(data.get("error"), str):
        raise MicrosoftAuthError("rejected", data.get("error_description") or data["error"])
    access, expires = data.get("access_token"), data.get("expires_in")
    if not isinstance(access, str) or not isinstance(expires, (int, float)):
        raise MicrosoftAuthError("malformed")
    refresh = data.get("refresh_token") or (previous.refresh_token if previous else None)
    if not refresh:
        raise MicrosoftAuthError("missingRefreshToken")
    who = email or (previous.email if previous else None)
    if not who:
        raise MicrosoftAuthError("missingEmail")
    return MicrosoftToken(access, refresh, now + float(expires), who.lower())


# --- shapes --------------------------------------------------------------------------------------------------------------

def iana(name: str | None) -> str | None:
    """An IANA zone name for what Graph calls a zone (a Windows name, or IANA already)."""
    if not name:
        return None
    if series.zone(name) is not None:
        return name
    return WINDOWS_ZONES.get(name.strip())


def parse_block(block: dict | None) -> datetime | None:
    """A Graph dateTimeTimeZone as an aware datetime. Asked for UTC it is UTC; any other zone is honoured when it is known."""
    if not isinstance(block, dict) or not block.get("dateTime"):
        return None
    text = re.sub(r"(\.\d{6})\d+", r"\1", str(block["dateTime"]).replace("Z", ""))
    try:
        naive = datetime.fromisoformat(text)
    except ValueError:
        return None
    named = block.get("timeZone")
    # A zone nobody knows is read as the machine's own, not as UTC: a wall time shifted by hours moves a whole series.
    zone = series.zone(iana(named)) or (timezone.utc if not named or named == "UTC" else datetime.now().astimezone().tzinfo)
    return naive.replace(tzinfo=zone) if naive.tzinfo is None else naive


def all_day_date(block: dict | None, original_zone: str | None) -> date | None:
    """An all-day event's calendar day: the date Graph returned, read in the zone the event was made in."""
    moment = parse_block(block)
    if moment is None:
        return None
    zone = series.zone(iana(original_zone))
    return (moment.astimezone(zone) if zone and (moment.hour or moment.minute) else moment).date()


def calendar_info(item: dict, account: str) -> dict:
    return {"account": account, "id": item["id"], "title": item.get("name") or item["id"],
            "color": item.get("hexColor") or COLORS.get(item.get("color") or "", DEFAULT_COLOR),
            "writable": item.get("canEdit") is True, "primary": item.get("isDefaultCalendar") is True, "selected": True}


def _alarm(item: dict) -> int | None:
    minutes = item.get("reminderMinutesBeforeStart")
    return -int(minutes) * 60 if item.get("isReminderOn") is True and isinstance(minutes, (int, float)) else None


def can_modify(item: dict) -> bool:
    return item.get("isOrganizer") is not False or not item.get("attendees")


def _notes(item: dict) -> str | None:
    content = (item.get("body") or {}).get("content")
    if not isinstance(content, str) or not content.strip():
        return None
    return content.strip() if (item.get("body") or {}).get("contentType") != "html" else (item.get("bodyPreview") or None)


def normalize_event(item: dict, account: str, calendar: dict | None = None) -> dict:
    calendar = calendar or {}
    all_day = item.get("isAllDay") is True
    original = item.get("originalStartTimeZone")
    if all_day:
        first_day = all_day_date(item.get("start"), original)
        end_day = all_day_date(item.get("end"), item.get("originalEndTimeZone") or original)
        first = first_day.isoformat() if first_day else ""
        last = max(first_day, end_day - timedelta(days=1)).isoformat() if first_day and end_day else first
    else:
        start, end = parse_block(item.get("start")), parse_block(item.get("end"))
        first, last = (start.isoformat() if start else ""), (end.isoformat() if end else "")
    wanted = account.lower()
    organizer = ((item.get("organizer") or {}).get("emailAddress") or {}).get("address", "").lower()
    attendees = []
    for raw in item.get("attendees") or []:
        address = (raw.get("emailAddress") or {}).get("address") or ""
        response = (raw.get("status") or {}).get("response")
        attendees.append({"name": (raw.get("emailAddress") or {}).get("name") or address, "email": address or None,
                          "status": FROM_RESPONSE.get(response, "needsAction"),
                          "organizer": bool(address) and address.lower() == organizer, "me": bool(wanted) and address.lower() == wanted})
    mine = (item.get("responseStatus") or {}).get("response")
    my_status = None
    if attendees:
        found = next((a for a in attendees if a["me"]), None)
        my_status = found["status"] if found else FROM_RESPONSE.get(mine, "needsAction")
    joined = (item.get("onlineMeeting") or {}).get("joinUrl") or item.get("onlineMeetingUrl")
    location = (item.get("location") or {}).get("displayName") or None
    notes = _notes(item)
    master_id = item.get("seriesMasterId")
    rule = graph_recurrence.to_rule(item.get("recurrence"))
    return {
        "id": item.get("id", ""), "title": item.get("subject") or "", "start": first, "end": last, "all_day": all_day,
        "time_zone": iana(original) if not all_day else None, "location": location, "notes": notes,
        "html_link": item.get("webLink"), "meeting": detect_meeting(joined, location, notes), "attendees": attendees,
        "my_status": my_status, "declined": my_status == "declined",
        "can_respond": bool(attendees) and item.get("isOrganizer") is False, "recurring": item.get("type", "singleInstance") != "singleInstance",
        "busy": item.get("showAs") not in ("free",), "cancelled": item.get("isCancelled") is True,
        "account": wanted or None, "calendar_id": calendar.get("id", ""),
        "writable": bool(calendar.get("writable", True)) and can_modify(item), "etag": item.get("@odata.etag"), "url": None,
        "alarm": _alarm(item), "recurrence": recurrence.parse([rule]) if rule else None, "recurring_event_id": master_id,
    }


def graph_time(moment: datetime, zone_label: str | None) -> dict:
    """A moment as Graph's dateTimeTimeZone: the wall time in the named zone, or UTC."""
    label = zone_label if zone_label and iana(zone_label) else None
    if label is None:
        return {"dateTime": moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S"), "timeZone": "UTC"}
    local = moment.astimezone(ZoneInfo(iana(label)))  # type: ignore[arg-type]
    return {"dateTime": local.strftime("%Y-%m-%dT%H:%M:%S"), "timeZone": label}


@dataclass
class Times:
    start: datetime | date
    end: datetime | date  # exclusive for a date
    all_day: bool
    zone: str | None


def resolve_times(body: dict, item: dict | None) -> Times | None:
    """The times a body asks for; what it leaves out is the current event's (an instance keeps its own zone)."""
    if not any(k in body for k in ("start", "end", "all_day", "time_zone")):
        return None
    was_all_day = item is not None and item.get("isAllDay") is True
    all_day = body["all_day"] is True if "all_day" in body else was_all_day
    original = item.get("originalStartTimeZone") if item else None
    if all_day:
        old_first = all_day_date(item.get("start"), original) if item and was_all_day else None
        old_end = all_day_date(item.get("end"), original) if item and was_all_day else None
        first = date.fromisoformat(str(body["start"])[:10]) if "start" in body else (old_first or parse_block(item.get("start")).date())  # type: ignore[union-attr]
        last = date.fromisoformat(str(body["end"])[:10]) if "end" in body else (series.day_before(old_end) if old_end else first)
        return Times(first, max(first, last) + timedelta(days=1), True, None)
    zone_label = (body.get("time_zone") or None) if "time_zone" in body else (_zone_label(item) if item else None)
    values = []
    for key in ("start", "end"):
        if key in body:
            values.append(series.moment(body[key], iana(zone_label)))
        else:
            current = parse_block(item.get(key)) if item and not was_all_day else None
            if current is None:
                raise MicrosoftError("malformed")
            values.append(current)
    return Times(values[0], values[1], False, zone_label)


def times_patch(times: Times) -> dict:
    if times.all_day:
        block = lambda day: {"dateTime": f"{day.isoformat()}T00:00:00", "timeZone": "UTC"}  # noqa: E731
        return {"isAllDay": True, "start": block(times.start), "end": block(times.end)}
    return {"isAllDay": False, "start": graph_time(times.start, times.zone), "end": graph_time(times.end, times.zone)}  # type: ignore[arg-type]


def fields_patch(body: dict) -> dict:
    out: dict[str, Any] = {}
    if "title" in body:
        title = body["title"]
        out["subject"] = title if isinstance(title, str) and title.strip() else "Sem título"
    if "location" in body:
        out["location"] = {"displayName": body["location"].strip() if isinstance(body["location"], str) else ""}
    if "notes" in body:
        out["body"] = {"contentType": "text", "content": body["notes"] if isinstance(body["notes"], str) else ""}
    if "alarm" in body:
        alarm = body["alarm"]
        if isinstance(alarm, (int, float)) and not isinstance(alarm, bool):
            out.update(isReminderOn=True, reminderMinutesBeforeStart=round(abs(alarm) / 60))
        else:
            out["isReminderOn"] = False
    return out


def _local(item: dict, block: dict | None) -> datetime | date | None:
    """A start block of an item where its series lives: the calendar day for an all-day one, else the moment in the zone it was made in."""
    if item.get("isAllDay") is True:
        return all_day_date(block, item.get("originalStartTimeZone"))
    moment = parse_block(block)
    zone = series.zone(iana(item.get("originalStartTimeZone")))
    return moment.astimezone(zone) if moment and zone else moment


def _local_start(item: dict) -> datetime | date | None:
    return _local(item, item.get("start"))


def first_day(item: dict) -> date | None:
    found = _local_start(item)
    return found.date() if isinstance(found, datetime) else found


def _cut_start(item: dict) -> datetime | date:
    """Where an occurrence sits in the series' own timetable: its originalStart (it may have been moved), else its start."""
    block = {"dateTime": item["originalStart"], "timeZone": "UTC"} if item.get("originalStart") else item.get("start")
    found = _local(item, block)
    if found is None:
        raise MicrosoftError("malformed")
    return found


def _is_first(item: dict, master: dict) -> bool:
    return _cut_start(item) == _local_start(master)


def _zone_label(item: dict) -> str | None:
    original = item.get("originalStartTimeZone")
    return original if original and iana(original) else None


# --- the account ---------------------------------------------------------------------------------------------------------

class MicrosoftAccount:
    def __init__(self, http: httpx.AsyncClient, client_file: SecretFile, token_file: SecretFile,
                 clock: Callable[[], float] = time.time) -> None:
        self.http, self.client_file, self.token_file, self.clock = http, client_file, token_file, clock
        self._refresh_lock = asyncio.Lock()

    def client(self) -> MicrosoftClient | None:
        raw = self.client_file.read()
        try:
            return MicrosoftClient.parse(raw) if raw else None
        except ClientParseError:
            return None

    def token(self) -> MicrosoftToken | None:
        raw = self.token_file.read()
        try:
            return MicrosoftToken(**json.loads(raw)) if raw else None
        except (ValueError, TypeError):
            return None

    def save_token(self, token: MicrosoftToken) -> None:
        self.token_file.write(json.dumps(asdict(token)).encode())

    @property
    def email(self) -> str:
        token = self.token()
        return token.email if token else ""

    async def _token_call(self, fields: list[tuple[str, str]]) -> Any:
        try:
            response = await self.http.post(TOKEN, content=oauth.query(fields), headers={"Content-Type": "application/x-www-form-urlencoded"})
            return response.json()
        except httpx.HTTPError:
            raise MicrosoftError("network") from None
        except ValueError:
            raise MicrosoftAuthError("malformed") from None

    async def sign_in(self, code: str, verifier: str, redirect: str) -> MicrosoftToken:
        """Exchanges the login code; the account's e-mail comes from /me, and only then is the token kept."""
        client = self.client()
        if client is None:
            raise MicrosoftError("notConnected")
        data = await self._token_call([
            ("client_id", client.client_id), ("grant_type", "authorization_code"), ("code", code), ("redirect_uri", redirect),
            ("code_verifier", verifier), ("scope", " ".join(SCOPES))])
        draft = token_from_response(data, self.clock(), None, email="pending@wisp")
        try:
            response = await self.http.get(f"{GRAPH}/me", params={"$select": "mail,userPrincipalName"},
                                           headers={"Authorization": f"Bearer {draft.access_token}"})
            me = response.json()
        except (httpx.HTTPError, ValueError):
            raise MicrosoftError("network") from None
        address = me.get("mail") or me.get("userPrincipalName") if isinstance(me, dict) else None
        if not isinstance(address, str) or "@" not in address:
            raise MicrosoftAuthError("missingEmail")
        token = MicrosoftToken(draft.access_token, draft.refresh_token, draft.expires_at, address.lower())
        self.save_token(token)
        return token

    async def access_token(self, force_refresh: bool = False) -> str:
        token, client = self.token(), self.client()
        if token is None or client is None:
            raise MicrosoftError("notConnected")
        if not force_refresh and not token.needs_refresh(self.clock()):
            return token.access_token
        async with self._refresh_lock:
            latest = self.token()
            if latest is None:
                raise MicrosoftError("notConnected")
            if latest.access_token != token.access_token or (not force_refresh and not latest.needs_refresh(self.clock())):
                return latest.access_token
            try:
                data = await self._token_call([
                    ("client_id", client.client_id), ("grant_type", "refresh_token"), ("refresh_token", latest.refresh_token),
                    ("scope", " ".join(SCOPES))])
                refreshed = token_from_response(data, self.clock(), latest)
            except MicrosoftAuthError as error:
                # The sign-in stays on disk: the account shows "reconnect" and the next login replaces it.
                raise MicrosoftError("unauthorized" if error.reason == "rejected" else "malformed") from None
            self.save_token(refreshed)
            return refreshed.access_token

    async def sign_out(self) -> None:
        self.token_file.delete()

    async def call(self, method: str, url: str, *, params: dict | None = None, body: dict | None = None,
                   etag: str | None = None, prefer: str | None = None) -> Any:
        force = False
        while True:
            headers = {"Authorization": f"Bearer {await self.access_token(force)}", "Accept": "application/json"}
            if etag:
                headers["If-Match"] = etag
            if prefer:
                headers["Prefer"] = prefer
            try:
                response = await self.http.request(method, url, params=params, json=body, headers=headers)
            except httpx.HTTPError:
                raise MicrosoftError("network") from None
            status = response.status_code
            if 200 <= status < 300:
                if not response.content:
                    return None
                try:
                    return response.json()
                except ValueError:
                    raise MicrosoftError("malformed") from None
            if status == 401 and not force:
                force = True
                continue
            raise MicrosoftError(MicrosoftError.STATUS.get(status, "http"), status)

    async def _pages(self, url: str, params: dict | None = None, prefer: str | None = None) -> list[dict]:
        found: list[dict] = []
        for _ in range(PAGES):
            page = await self.call("GET", url, params=params, prefer=prefer)
            if not isinstance(page, dict):
                raise MicrosoftError("malformed")
            found += [i for i in page.get("value") or [] if isinstance(i, dict)]
            url, params = page.get("@odata.nextLink"), None
            if not url:
                break
            if not is_graph_url(url):  # the next page is fetched with the bearer token: never to a host Graph did not name itself
                raise MicrosoftError("malformed")
        return found

    # calendars and events ------------------------------------------------------------------------------------------------

    async def calendars(self) -> list[dict]:
        return [calendar_info(c, self.email) for c in await self._pages(f"{GRAPH}/me/calendars", {"$top": "100"}) if c.get("id")]

    async def list_events(self, start: datetime, end: datetime, calendar: dict) -> list[dict]:
        params = {"startDateTime": _utc(start), "endDateTime": _utc(end), "$top": "100", "$orderby": "start/dateTime"}
        items = await self._pages(f"{GRAPH}/me/calendars/{quote(calendar['id'], safe='')}/calendarView", params, PREFER)
        return [normalize_event(i, self.email, calendar) for i in items if i.get("isCancelled") is not True]

    async def raw_event(self, event_id: str, plain: bool = True) -> dict:
        item = await self.call("GET", f"{GRAPH}/me/events/{quote(event_id, safe='')}", prefer=PREFER if plain else 'outlook.timezone="UTC"')
        if not isinstance(item, dict):
            raise MicrosoftError("malformed")
        return item

    async def get_event(self, event_id: str, calendar: dict) -> dict:
        item = await self.raw_event(event_id)
        shown = normalize_event(item, self.email, calendar)
        if item.get("seriesMasterId") and not item.get("recurrence"):
            try:
                master = await self.raw_event(item["seriesMasterId"])
                rule = graph_recurrence.to_rule(master.get("recurrence"))
                shown["recurrence"] = recurrence.parse([rule]) if rule else None
            except MicrosoftError:
                pass
        return shown

    async def create_event(self, body: dict, calendar: dict) -> dict:
        times = resolve_times(body, None)
        if times is None:
            raise MicrosoftError("malformed")
        resource = {"subject": "Sem título", **fields_patch(body), **times_patch(times)}
        if isinstance(body.get("recurrence"), dict):
            resource["recurrence"] = self._recurrence(body["recurrence"], [], times)
        item = await self.call("POST", f"{GRAPH}/me/calendars/{quote(calendar['id'], safe='')}/events", body=resource, prefer=PREFER)
        return normalize_event(item, self.email, calendar)

    def _recurrence(self, change: dict, previous: list[str], times: Times) -> dict:
        """The Agenda's frequency/interval/end as Graph's recurrence; the same frequency keeps the old rule's details."""
        rules = recurrence.build(change, previous, times.all_day)
        rule = next((r for r in rules if r.upper().startswith("RRULE:")), None)
        if rule is None:
            raise MicrosoftError("unsupportedRule")
        day = times.start if isinstance(times.start, date) and not isinstance(times.start, datetime) else _wall_date(times)
        try:
            return graph_recurrence.to_graph(rule, day)
        except graph_recurrence.MappingError:
            raise MicrosoftError("unsupportedRule") from None

    async def update_event(self, event_id: str, body: dict, scope: str, calendar: dict) -> dict:
        item = await self.raw_event(event_id)
        master_id = item.get("seriesMasterId")
        wanted = body.get("calendar_id")
        if isinstance(wanted, str) and wanted != calendar["id"]:
            raise MicrosoftError("cannotMove")
        times = resolve_times(body, item)
        patch = fields_patch(body)
        target = item
        if master_id and scope != "thisOnly":
            master = await self.raw_event(master_id)
            if scope == "thisAndFuture" and not _is_first(item, master):
                return await self._split(calendar, item, master, patch, times, body)
            target = master
            if times is not None:
                times = _shifted(times, item, master)
        if times is not None:
            patch.update(times_patch(times))
        if "recurrence" in body and (target.get("type") in ("seriesMaster", "singleInstance")):
            if isinstance(body["recurrence"], dict):
                anchor = times or resolve_times({"start": _start_text(target), "end": _end_text(target)}, target)
                previous = graph_recurrence.to_rule(target.get("recurrence"))
                patch["recurrence"] = self._recurrence(body["recurrence"], [previous] if previous else [], anchor)  # type: ignore[arg-type]
            else:
                patch["recurrence"] = None
        elif times is not None and target.get("type") == "seriesMaster" and target.get("recurrence"):
            patch["recurrence"] = _restarted(target["recurrence"], times)
        if not patch:
            return normalize_event(target, self.email, calendar)
        updated = await self.call("PATCH", f"{GRAPH}/me/events/{quote(target['id'], safe='')}", body=patch,
                                  etag=target.get("@odata.etag"), prefer=PREFER)
        return normalize_event(updated if isinstance(updated, dict) else target, self.email, calendar)

    async def _split(self, calendar: dict, item: dict, master: dict, patch: dict, times: Times | None, body: dict) -> dict:
        """This and the following: the old series ends the day before this occurrence and a new one starts here."""
        if not can_modify(master):
            raise MicrosoftError("notOrganizer")
        old = master.get("recurrence")
        rule = graph_recurrence.to_rule(old)
        cut = _cut_start(item)
        cut_day = cut.date() if isinstance(cut, datetime) else cut
        start_day = first_day(master)
        if rule is None or start_day is None:
            raise MicrosoftError("malformed")
        zone_start = _local_start(master)
        before = series.occurrences_before(rule, zone_start, cut) if old["range"].get("type") == "numbered" and zone_start else 0
        remaining = (int(old["range"].get("numberOfOccurrences") or 0) - before) if before else None
        fresh = _series_copy(await self.raw_event(master["id"], plain=False))
        start, end = _bounds(item)
        current = Times(start, end, item.get("isAllDay") is True, None if item.get("isAllDay") is True else _zone_label(item))
        shown = times or current
        fresh.update(patch)
        fresh.update(times_patch(shown))
        new_day = shown.start if isinstance(shown.start, date) and not isinstance(shown.start, datetime) else _wall_date(shown)
        carried = graph_recurrence.starting_on(old, new_day, remaining)
        if "recurrence" in body:
            if isinstance(body["recurrence"], dict):
                carried = self._recurrence(body["recurrence"], [graph_recurrence.to_rule(carried) or ""], shown)
            else:
                carried = None  # type: ignore[assignment]
        if carried is not None:
            fresh["recurrence"] = carried
        master_url = f"{GRAPH}/me/events/{quote(master['id'], safe='')}"
        # The old series is shortened first: if that fails nothing was created; if the new one fails the old rule is put back.
        shortened = await self.call("PATCH", master_url, body={"recurrence": graph_recurrence.ending_before(old, cut_day)},
                                    etag=master.get("@odata.etag"), prefer=PREFER)
        try:
            created = await self.call("POST", f"{GRAPH}/me/calendars/{quote(calendar['id'], safe='')}/events", body=fresh, prefer=PREFER)
        except MicrosoftError:
            try:
                await self.call("PATCH", master_url, body={"recurrence": old},
                                etag=shortened.get("@odata.etag") if isinstance(shortened, dict) else None)
            except MicrosoftError:
                pass
            raise
        return normalize_event(created, self.email, calendar)

    async def delete_event(self, event_id: str, scope: str) -> None:
        url = f"{GRAPH}/me/events/{quote(event_id, safe='')}"
        if scope == "thisOnly":
            return await self.call("DELETE", url)
        item = await self.raw_event(event_id)
        master_id = item.get("seriesMasterId")
        if not master_id:
            return await self.call("DELETE", url)
        master_url = f"{GRAPH}/me/events/{quote(master_id, safe='')}"
        if scope == "all":
            return await self.call("DELETE", master_url)
        master = await self.raw_event(master_id)
        if _is_first(item, master) or not master.get("recurrence"):
            return await self.call("DELETE", master_url)
        cut = _cut_start(item)
        await self.call("PATCH", master_url, body={"recurrence": graph_recurrence.ending_before(master["recurrence"], cut.date() if isinstance(cut, datetime) else cut)},
                        etag=master.get("@odata.etag"))

    async def respond(self, event_id: str, choice: str, calendar: dict) -> dict:
        if choice not in RSVP_CHOICES:
            raise MicrosoftError("malformed")
        item = await self.raw_event(event_id)
        if item.get("isOrganizer") is True or not item.get("attendees"):
            raise MicrosoftError("notInvitee")
        await self.call("POST", f"{GRAPH}/me/events/{quote(event_id, safe='')}/{RESPONSE_ACTIONS[choice]}", body={"comment": "", "sendResponse": True})
        return normalize_event(await self.raw_event(event_id), self.email, calendar)

    # To Do ---------------------------------------------------------------------------------------------------------------

    async def reminders(self, today: date | None = None) -> list[dict]:
        """Open To Do tasks due today or earlier."""
        limit = today or datetime.now().astimezone().date()
        items: list[dict] = []
        try:
            for task_list in await self._pages(f"{GRAPH}/me/todo/lists", {"$top": "50"}):
                tasks = await self._pages(f"{GRAPH}/me/todo/lists/{quote(task_list['id'], safe='')}/tasks",
                                          {"$filter": "status ne 'completed'", "$top": "100"})
                for task in tasks:
                    due = (task.get("dueDateTime") or {}).get("dateTime")
                    if task.get("status") == "completed" or not task.get("title") or not due:
                        continue
                    try:
                        day = date.fromisoformat(str(due)[:10])
                    except ValueError:
                        continue  # one task with a due date nobody can read does not hide the others
                    if day > limit:
                        continue
                    items.append({"account": self.email, "id": f"{task_list['id']}~{task['id']}", "title": task["title"],
                                  "due": f"{day.isoformat()}T00:00:00Z", "list": task_list.get("displayName")})
        except MicrosoftError as error:
            if error.code in ("forbidden", "unauthorized"):
                raise MicrosoftError("needsReconnect") from None
            raise
        return items

    async def complete_reminder(self, reminder_id: str) -> None:
        task_list, _, task = reminder_id.partition("~")
        await self.call("PATCH", f"{GRAPH}/me/todo/lists/{quote(task_list, safe='')}/tasks/{quote(task, safe='')}", body={"status": "completed"})


# --- helpers -------------------------------------------------------------------------------------------------------------

def is_graph_url(url: Any) -> bool:
    if not isinstance(url, str):
        return False
    parts = urlsplit(url)
    return parts.scheme == "https" and parts.hostname == "graph.microsoft.com" and parts.port in (None, 443)


def _utc(moment: datetime) -> str:
    if moment.tzinfo is None:
        moment = moment.astimezone()
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _wall_date(times: Times) -> date:
    start = times.start
    zone = series.zone(iana(times.zone))
    return (start.astimezone(zone) if zone else start).date()  # type: ignore[union-attr]


def _start_text(item: dict) -> str:
    moment = _local_start(item)
    return moment.isoformat() if moment else ""


def _end_text(item: dict) -> str:
    moment = parse_block(item.get("end"))
    zone = series.zone(iana(item.get("originalStartTimeZone")))
    if item.get("isAllDay") is True:
        day = all_day_date(item.get("end"), item.get("originalStartTimeZone"))
        return series.day_before(day).isoformat() if day else ""
    return (moment.astimezone(zone) if moment and zone else moment).isoformat() if moment else ""  # type: ignore[union-attr]


def _shifted(times: Times, instance: dict, master: dict) -> Times:
    """An edit of every occurrence moves the series' first one by the amount the chosen occurrence moved."""
    was_instance, was_master = _bounds(instance), _bounds(master)
    if times.all_day != (instance.get("isAllDay") is True) or times.all_day != (master.get("isAllDay") is True):
        return times
    start = was_master[0] + (times.start - was_instance[0])  # type: ignore[operator]
    end = was_master[1] + (times.end - was_instance[1])  # type: ignore[operator]
    return Times(start, end, times.all_day, times.zone or _zone_label(master))


def _bounds(item: dict) -> tuple[Any, Any]:
    if item.get("isAllDay") is True:
        return all_day_date(item.get("start"), item.get("originalStartTimeZone")), all_day_date(item.get("end"), item.get("originalStartTimeZone"))
    return parse_block(item.get("start")), parse_block(item.get("end"))


def _restarted(recurrence_: dict, times: Times) -> dict:
    """A series whose first occurrence moved keeps its rule but starts on the new day."""
    day = times.start if not isinstance(times.start, datetime) else _wall_date(times)
    return graph_recurrence.starting_on(recurrence_, day)  # type: ignore[arg-type]


SERIES_SERVER_FIELDS = ("id", "iCalUId", "@odata.etag", "@odata.context", "changeKey", "createdDateTime", "lastModifiedDateTime", "webLink",
                        "seriesMasterId", "type", "originalStart", "originalStartTimeZone", "originalEndTimeZone", "organizer", "isOrganizer",
                        "responseStatus", "isCancelled", "isDraft", "hasAttachments", "onlineMeeting", "onlineMeetingUrl", "bodyPreview",
                        "transactionId", "uid", "calendar@odata.associationLink", "calendar@odata.navigationLink", "start", "end",
                        "recurrence", "attendees", "locations", "instances", "extensions", "attachments", "singleValueExtendedProperties")


def _series_copy(master: dict) -> dict:
    """A new series starts as a copy of the old one (subject, body, place, reminder, guests, Teams) minus what Graph owns."""
    fresh = {k: v for k, v in master.items() if k not in SERIES_SERVER_FIELDS and v is not None}
    if master.get("attendees"):
        fresh["attendees"] = [{"emailAddress": a.get("emailAddress"), "type": a.get("type", "required")} for a in master["attendees"]]
    if not master.get("isOnlineMeeting"):
        fresh.pop("onlineMeetingProvider", None)
    return fresh
