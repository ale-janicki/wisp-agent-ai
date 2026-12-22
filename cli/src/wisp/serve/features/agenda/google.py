from __future__ import annotations

import asyncio
import copy
import base64
import json
import re
import time
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta
from typing import Any, Callable
from urllib.parse import quote, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from . import oauth, recurrence
from .dpapi import SecretFile
from .providers import SourceError

AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN = "https://oauth2.googleapis.com/token"
REVOKE = "https://oauth2.googleapis.com/revoke"
API = "https://www.googleapis.com/calendar/v3"
EVENTS = f"{API}/calendars/primary/events"
CALENDAR_LIST = f"{API}/users/me/calendarList"
TASKS = "https://tasks.googleapis.com/tasks/v1"
# calendar.events reads and writes the events of every calendar the account can reach; the calendar list needs its own scope,
# and the Tasks API (the Agenda's reminders) another. An older sign-in lacks them: the account then shows "reconnect".
SCOPES = ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
          "https://www.googleapis.com/auth/tasks", "openid", "email"]
DEFAULT_COLOR = "#60A5FA"
REDIRECT_PATH = "/callback"
EXPIRY_SKEW = 60.0
REVOKE_TIMEOUT = 5.0
RSVP_CHOICES = ("accepted", "tentative", "declined")


class ClientParseError(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class GoogleClient:
    client_id: str
    client_secret: str

    @staticmethod
    def parse(text: str | bytes) -> "GoogleClient":
        try:
            root = json.loads(text)
        except ValueError:
            raise ClientParseError("notJSON") from None
        if not isinstance(root, dict):
            raise ClientParseError("notJSON")
        installed = root.get("installed")
        if not isinstance(installed, dict):
            raise ClientParseError("webClient" if "web" in root else "missingFields")
        ident, secret = installed.get("client_id"), installed.get("client_secret")
        if not isinstance(ident, str) or not ident.strip() or not isinstance(secret, str) or not secret.strip():
            raise ClientParseError("missingFields")
        return GoogleClient(ident.strip(), secret.strip())

    def serialized(self) -> bytes:
        return json.dumps({"installed": {"client_id": self.client_id, "client_secret": self.client_secret}},
                          sort_keys=True).encode()


CLIENT_MESSAGES = {
    "notJSON": "Esse arquivo não é um JSON. Use o credentials.json baixado do Google Cloud.",
    "webClient": "Esse é um cliente da web. Crie um cliente do tipo \"App para computador\" no Google Cloud.",
    "missingFields": "Não achei client_id e client_secret no arquivo.",
}


@dataclass
class GoogleToken:
    access_token: str
    refresh_token: str
    expires_at: float
    email: str

    def needs_refresh(self, now: float, skew: float = EXPIRY_SKEW) -> bool:
        return now + skew >= self.expires_at


class GoogleAuthError(Exception):
    def __init__(self, reason: str, detail: str = "") -> None:
        super().__init__(reason)
        self.reason = reason
        self.detail = detail


def email_from_id_token(token: str) -> str | None:
    segments = token.split(".")
    if len(segments) != 3:
        return None
    try:
        claims = json.loads(base64.urlsafe_b64decode(segments[1] + "=" * (-len(segments[1]) % 4)))
    except ValueError:
        return None
    email = claims.get("email") if isinstance(claims, dict) else None
    return email if isinstance(email, str) and "@" in email else None


def token_from_response(data: Any, now: float, previous: GoogleToken | None) -> GoogleToken:
    if not isinstance(data, dict):
        raise GoogleAuthError("malformed")
    if isinstance(data.get("error"), str):
        raise GoogleAuthError("rejected", data.get("error_description") or data["error"])
    access, expires = data.get("access_token"), data.get("expires_in")
    if not isinstance(access, str) or not isinstance(expires, (int, float)):
        raise GoogleAuthError("malformed")
    refresh = data.get("refresh_token") or (previous.refresh_token if previous else None)
    if not refresh:
        raise GoogleAuthError("missingRefreshToken")
    email = email_from_id_token(data["id_token"]) if isinstance(data.get("id_token"), str) else None
    email = email or (previous.email if previous else None)
    if not email:
        raise GoogleAuthError("missingEmail")
    return GoogleToken(access, refresh, now + float(expires), email.lower())


def authorization_url(client_id: str, redirect: str, state: str, code_challenge: str) -> str:
    return AUTHORIZE + "?" + oauth.query([
        ("client_id", client_id), ("response_type", "code"), ("redirect_uri", redirect), ("state", state),
        ("scope", " ".join(SCOPES)), ("code_challenge_method", "S256"), ("code_challenge", code_challenge),
        ("access_type", "offline"), ("prompt", "select_account consent"),  # the chooser lets a second account sign in instead of the browser's current one
    ])


class GoogleError(SourceError):
    MESSAGES = {
        "notConnected": "Conecte o Google na aba Agenda para responder.",
        "unauthorized": "O Google recusou o acesso; desconecte e conecte a conta de novo na aba Agenda.",
        "forbidden": "O Google não deixou responder a este convite com esta conta.",
        "notFound": "Não achei este evento na agenda do Google desta conta.",
        "notInvitee": "Esta conta do Google não está entre os convidados do evento.",
        "tooManyAttendees": "Esse convite tem convidados demais para responder pelo Wisp; responda pelo Google Agenda.",
        "changed": "O evento mudou no Google enquanto você respondia; tente de novo.",
        "rateLimited": "O Google pediu uma pausa; tente de novo em instantes.",
        "network": "Sem conexão com o Google; confira a internet.",
        "malformed": "Não entendi a resposta do Google.",
        "notOrganizer": "Você não é o organizador deste evento e os convidados não podem alterá-lo; peça a quem organizou para mudar a série.",
        "needsReconnect": "Conecte esta conta do Google de novo para ver todos os calendários e os lembretes; os lembretes também pedem a API Google Tasks ligada no seu projeto.",
    }
    STATUS = {401: "unauthorized", 403: "forbidden", 404: "notFound", 412: "changed", 429: "rateLimited"}

    @property
    def message(self) -> str:
        if self.code == "http":
            return f"O Google respondeu erro {self.status}; tente de novo."
        return self.MESSAGES[self.code]


def patch_body(event: dict, choice: str, account_email: str) -> tuple[dict, str | None]:
    if event.get("attendeesOmitted") is True:
        raise GoogleError("tooManyAttendees")
    attendees = [dict(a) for a in event.get("attendees") or []]
    index = next((i for i, a in enumerate(attendees) if a.get("self") is True), None)
    if index is None:
        wanted = account_email.lower()
        index = next((i for i, a in enumerate(attendees) if str(a.get("email", "")).lower() == wanted), None)
    if index is None:
        raise GoogleError("notInvitee")
    attendees[index]["responseStatus"] = choice
    return {"attendees": attendees}, event.get("etag")


_URL = re.compile(r"""(?:https?|zoommtg|zoomus|msteams|webex|facetime)://[^\s<>"'\]\)]+""", re.IGNORECASE)
PROVIDER_NAMES = {"meet": "Google Meet", "zoom": "Zoom", "teams": "Microsoft Teams", "webex": "Webex", "slack": "Slack",
                  "facetime": "FaceTime"}


def meeting_provider(url: str) -> str | None:
    parts = urlsplit(url)
    scheme, host, path = parts.scheme.lower(), (parts.hostname or "").lower(), parts.path.lower()
    if scheme in ("zoommtg", "zoomus"):
        return "zoom"
    if scheme in ("msteams", "webex", "facetime"):
        return {"msteams": "teams"}.get(scheme, scheme)
    if scheme not in ("http", "https"):
        return None
    if host == "meet.google.com":
        return "meet" if len(path) > 1 or parts.query else None
    if host in ("zoom.us", "zoom.com") or host.endswith((".zoom.us", ".zoom.com")):
        return "zoom" if path.startswith(("/j/", "/my/", "/s/", "/w/", "/wc/", "/join")) else None
    if host in ("teams.microsoft.com", "teams.live.com"):
        return "teams" if path.startswith(("/l/meetup-join", "/meet", "/meeting")) else None
    if host == "webex.com" or host.endswith(".webex.com"):
        return "webex" if len(path) > 1 else None
    if host == "slack.com" or host.endswith(".slack.com"):
        return "slack" if "/huddle/" in path or path.startswith("/huddle") else None
    if host == "facetime.apple.com":
        return "facetime" if path.startswith("/join") else None
    return None


def _links_in(text: str) -> list[tuple[str, str]]:
    found = []
    for match in _URL.finditer(text):
        raw = match.group(0).strip(".,;:!?")
        provider = meeting_provider(raw)
        if provider:
            found.append((provider, raw))
    return found


def detect_meeting(url: str | None, location: str | None, notes: str | None) -> dict | None:
    if url:
        provider = meeting_provider(url)
        if provider:
            return {"provider": PROVIDER_NAMES[provider], "url": url}
        for marker in ("https://", "http://"):
            for part in url.split(marker)[1:]:
                links = _links_in(marker + part)
                if links:
                    return {"provider": PROVIDER_NAMES[links[0][0]], "url": links[0][1]}
    for text in (location, notes):
        links = _links_in(text) if text else []
        if links:
            return {"provider": PROVIDER_NAMES[links[0][0]], "url": links[0][1]}
    return None


def _day_before(day: str) -> str:
    return (date.fromisoformat(day) - timedelta(days=1)).isoformat()


def _alarm(item: dict) -> int | None:
    """The first popup reminder as the Mac's offset in seconds (negative = before), None when there is none."""
    reminders = item.get("reminders") or {}
    overrides = reminders.get("overrides") or []
    if reminders.get("useDefault") is True or not overrides:
        return None
    minutes = overrides[0].get("minutes")
    return -int(minutes) * 60 if isinstance(minutes, (int, float)) else None


def can_modify(item: dict) -> bool:
    """Google lets an event be changed by its organizer, or by guests when the organizer allowed it (no organizer = a plain own event)."""
    organizer = item.get("organizer")
    return not organizer or organizer.get("self") is True or item.get("guestsCanModify") is True


def normalize_event(item: dict, account_email: str = "", calendar: dict | None = None) -> dict:
    start, end = item.get("start") or {}, item.get("end") or {}
    all_day = "date" in start and "dateTime" not in start
    first = start.get("date") if all_day else start.get("dateTime")
    last = end.get("date") if all_day else end.get("dateTime")
    if all_day and last:
        last = max(first, _day_before(last))
    wanted = account_email.lower()
    attendees = []
    for raw in item.get("attendees") or []:
        email = raw.get("email")
        mine = raw.get("self") is True or (bool(wanted) and str(email or "").lower() == wanted)
        attendees.append({"name": raw.get("displayName") or email or "", "email": email,
                          "status": raw.get("responseStatus") or "needsAction",
                          "organizer": raw.get("organizer") is True, "me": mine})
    me = next((a for a in attendees if a["me"]), None)
    organizer = item.get("organizer") or {}
    conference = next((e.get("uri") for e in (item.get("conferenceData") or {}).get("entryPoints") or []
                       if e.get("entryPointType") == "video" and e.get("uri")), None)
    url = item.get("hangoutLink") or conference
    link = detect_meeting(url, item.get("location"), item.get("description"))
    return {
        "id": item.get("id", ""), "title": item.get("summary") or "", "start": first, "end": last, "all_day": all_day,
        "time_zone": start.get("timeZone"), "location": item.get("location"), "notes": item.get("description"),
        "html_link": item.get("htmlLink"), "meeting": link, "attendees": attendees,
        "my_status": me["status"] if me else None, "declined": bool(me and me["status"] == "declined"),
        "can_respond": bool(me) and not (organizer.get("self") is True) and not (me or {}).get("organizer"),
        "recurring": bool(item.get("recurringEventId")), "busy": item.get("transparency") != "transparent",
        "cancelled": item.get("status") == "cancelled",
        "account": account_email.lower() or None, "calendar_id": (calendar or {}).get("id", "primary"),
        "writable": bool((calendar or {}).get("writable", True)) and item.get("eventType", "default") == "default"
        and item.get("locked") is not True and can_modify(item),
        "etag": item.get("etag"), "url": (item.get("source") or {}).get("url"), "alarm": _alarm(item),
        "recurrence": recurrence.parse(item.get("recurrence")), "recurring_event_id": item.get("recurringEventId"),
    }


def event_resource(body: dict) -> dict:
    """Google's event fields for the keys of an API body that are present (also the PATCH body: null clears a field)."""
    event: dict[str, Any] = {}
    if "title" in body:
        title = body["title"]
        event["summary"] = title if isinstance(title, str) and title.strip() else "Sem título"
    if "start" in body or "end" in body or "all_day" in body:
        start, end = str(body.get("start") or ""), str(body.get("end") or "")
        if body.get("all_day") is True:
            event["start"] = {"date": start[:10], "dateTime": None, "timeZone": None}
            event["end"] = {"date": (date.fromisoformat(end[:10]) + timedelta(days=1)).isoformat(), "dateTime": None, "timeZone": None}
        else:
            # An absent time_zone keeps the event's own zone (a drag must not lose it); "" clears it.
            zone = body.get("time_zone") if isinstance(body.get("time_zone"), str) and body.get("time_zone") else None
            for key, value in (("start", start), ("end", end)):
                event[key] = {"dateTime": value, "date": None, **({"timeZone": zone} if "time_zone" in body else {})}
    for key, field in (("location", "location"), ("notes", "description")):
        if key in body:
            text = body[key].strip() if isinstance(body[key], str) else ""
            event[field] = text or None
    if "url" in body:
        url = body["url"].strip() if isinstance(body["url"], str) else ""
        event["source"] = {"url": url, "title": url} if url else None
    if "alarm" in body:
        alarm = body["alarm"]
        minutes = round(abs(alarm) / 60) if isinstance(alarm, (int, float)) and not isinstance(alarm, bool) else None
        event["reminders"] = {"useDefault": False, "overrides": [] if minutes is None else [{"method": "popup", "minutes": minutes}]}
    return event


def clean(resource: dict) -> dict:
    """A create body has no nulls: they only mean "clear" in a PATCH."""
    return {k: (clean(v) if isinstance(v, dict) else v) for k, v in resource.items() if v is not None}


Opener = Callable[[str], object]


class GoogleAccount:
    def __init__(self, http: httpx.AsyncClient, client_file: SecretFile, token_file: SecretFile,
                 clock: Callable[[], float] = time.time) -> None:
        self.http, self.client_file, self.token_file, self.clock = http, client_file, token_file, clock
        self._refresh_lock = asyncio.Lock()

    @property
    def storage_available(self) -> bool:
        return self.client_file.available

    def client(self) -> GoogleClient | None:
        raw = self.client_file.read()
        try:
            return GoogleClient.parse(raw) if raw else None
        except ClientParseError:
            return None

    def token(self) -> GoogleToken | None:
        raw = self.token_file.read()
        try:
            return GoogleToken(**json.loads(raw)) if raw else None
        except (ValueError, TypeError):
            return None

    def save_client(self, client: GoogleClient) -> None:
        self.client_file.write(client.serialized())

    def save_token(self, token: GoogleToken) -> None:
        self.token_file.write(json.dumps(asdict(token)).encode())

    async def _token_call(self, fields: list[tuple[str, str]], previous: GoogleToken | None) -> GoogleToken:
        try:
            response = await self.http.post(TOKEN, content=oauth.query(fields),
                                            headers={"Content-Type": "application/x-www-form-urlencoded"})
            body = response.json()
        except httpx.HTTPError:
            raise GoogleError("network") from None
        except ValueError:
            raise GoogleAuthError("malformed") from None
        return token_from_response(body, self.clock(), previous)

    async def sign_in(self, code: str, verifier: str, redirect: str) -> GoogleToken:
        client = self.client()
        if client is None:
            raise GoogleError("notConnected")
        token = await self._token_call([
            ("grant_type", "authorization_code"), ("code", code), ("redirect_uri", redirect),
            ("client_id", client.client_id), ("client_secret", client.client_secret), ("code_verifier", verifier)], None)
        self.save_token(token)
        return token

    async def access_token(self, force_refresh: bool = False) -> str:
        token, client = self.token(), self.client()
        if token is None or client is None:
            raise GoogleError("notConnected")
        if not force_refresh and not token.needs_refresh(self.clock()):
            return token.access_token
        async with self._refresh_lock:
            latest = self.token()
            if latest is None:
                raise GoogleError("notConnected")
            if latest.access_token != token.access_token or (not force_refresh and not latest.needs_refresh(self.clock())):
                return latest.access_token
            try:
                refreshed = await self._token_call([
                    ("grant_type", "refresh_token"), ("refresh_token", latest.refresh_token),
                    ("client_id", client.client_id), ("client_secret", client.client_secret)], latest)
            except GoogleAuthError as error:
                if error.reason == "rejected":
                    current = self.token()
                    if current is None or current.refresh_token == latest.refresh_token:
                        self.token_file.delete()
                    raise GoogleError("unauthorized") from None
                raise GoogleError("malformed") from None
            self.save_token(refreshed)
            return refreshed.access_token

    async def sign_out(self) -> None:
        token = self.token()
        self.token_file.delete()
        if token is None:
            return
        try:
            await self.http.post(REVOKE, content=oauth.query([("token", token.refresh_token)]), timeout=REVOKE_TIMEOUT,
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
        except httpx.HTTPError:
            pass

    async def call(self, method: str, url: str, *, params: dict | None = None, body: dict | None = None,
                   etag: str | None = None) -> Any:
        force = False
        while True:
            headers = {"Authorization": f"Bearer {await self.access_token(force)}", "Accept": "application/json"}
            if etag:
                headers["If-Match"] = etag
            try:
                response = await self.http.request(method, url, params=params, json=body, headers=headers)
            except httpx.HTTPError:
                raise GoogleError("network") from None
            status = response.status_code
            if 200 <= status < 300:
                if not response.content:
                    return None
                try:
                    return response.json()
                except ValueError:
                    raise GoogleError("malformed") from None
            if status == 401 and not force:
                force = True
                continue
            raise GoogleError(GoogleError.STATUS.get(status, "http"), status)

    @property
    def email(self) -> str:
        token = self.token()
        return token.email if token else ""

    async def calendars(self) -> tuple[list[dict], bool]:
        """Every calendar of the account, and whether the full list was readable (an old sign-in only reaches the primary)."""
        found: list[dict] = []
        params: dict[str, Any] = {"maxResults": "250", "showHidden": "false"}
        try:
            for _ in range(10):
                page = await self.call("GET", CALENDAR_LIST, params=params)
                if not isinstance(page, dict):
                    raise GoogleError("malformed")
                for item in page.get("items") or []:
                    if item.get("deleted") or not item.get("id"):
                        continue
                    found.append({"account": self.email, "id": item["id"], "title": item.get("summaryOverride") or item.get("summary") or item["id"],
                                  "color": item.get("backgroundColor") or DEFAULT_COLOR, "writable": item.get("accessRole") in ("owner", "writer"),
                                  "primary": item.get("primary") is True, "selected": item.get("selected", True) is not False})
                if not page.get("nextPageToken"):
                    break
                params = {**params, "pageToken": page["nextPageToken"]}
        except GoogleError as error:
            if error.code != "forbidden":
                raise
            return [{"account": self.email, "id": "primary", "title": self.email, "color": DEFAULT_COLOR, "writable": True, "primary": True,
                     "selected": True}], False
        return found, True

    async def list_events(self, start: datetime, end: datetime, calendar: dict | None = None) -> list[dict]:
        calendar = calendar or {"id": "primary", "writable": True}
        events: list[dict] = []
        params: dict[str, Any] = {"timeMin": _rfc3339(start), "timeMax": _rfc3339(end), "singleEvents": "true",
                                  "orderBy": "startTime", "maxResults": "250", "showDeleted": "false"}
        for _ in range(20):
            page = await self.call("GET", events_url(calendar["id"]), params=params)
            if not isinstance(page, dict):
                raise GoogleError("malformed")
            events += [normalize_event(i, self.email, calendar) for i in page.get("items") or [] if i.get("status") != "cancelled"]
            if not page.get("nextPageToken"):
                break
            params = {**params, "pageToken": page["nextPageToken"]}
        return events

    async def raw_event(self, event_id: str, calendar_id: str = "primary") -> dict:
        item = await self.call("GET", f"{events_url(calendar_id)}/{quote(event_id, safe='')}")
        if not isinstance(item, dict):
            raise GoogleError("malformed")
        return item

    async def get_event(self, event_id: str, calendar_id: str = "primary", calendar: dict | None = None) -> dict:
        item = await self.raw_event(event_id, calendar_id)
        normalized = normalize_event(item, self.email, calendar or {"id": calendar_id, "writable": True})
        if item.get("recurringEventId") and not item.get("recurrence"):
            try:
                master = await self.raw_event(item["recurringEventId"], calendar_id)
                normalized["recurrence"] = recurrence.parse(master.get("recurrence"))
            except GoogleError:
                pass
        return normalized

    async def create_event(self, body: dict, calendar_id: str = "primary", calendar: dict | None = None) -> dict:
        resource = clean(event_resource(body))
        resource.setdefault("summary", "Sem título")
        if isinstance(body.get("recurrence"), dict):
            resource["recurrence"] = recurrence.build(body["recurrence"], None, body.get("all_day") is True)
        item = await self.call("POST", events_url(calendar_id), params={"sendUpdates": "none"}, body=resource)
        return normalize_event(item, self.email, calendar or {"id": calendar_id, "writable": True})

    async def delete_event(self, event_id: str, calendar_id: str = "primary", scope: str = "thisOnly") -> None:
        url = events_url(calendar_id)
        if scope == "thisOnly":
            return await self._delete(f"{url}/{quote(event_id, safe='')}")
        item = await self.raw_event(event_id, calendar_id)
        master_id = item.get("recurringEventId")
        if not master_id:
            return await self._delete(f"{url}/{quote(event_id, safe='')}")
        if scope == "all":
            return await self._delete(f"{url}/{quote(master_id, safe='')}")
        master = await self.raw_event(master_id, calendar_id)
        if _same_moment(item.get("originalStartTime"), master.get("start")):
            return await self._delete(f"{url}/{quote(master_id, safe='')}")
        rules = recurrence.truncate_before(master.get("recurrence") or [], _cut_start(item), _cut_all_day(item))
        await self.call("PATCH", f"{url}/{quote(master_id, safe='')}", params={"sendUpdates": "all"}, body={"recurrence": rules},
                        etag=master.get("etag"))

    async def _delete(self, url: str) -> None:
        await self.call("DELETE", url, params={"sendUpdates": "all"})

    async def update_event(self, event_id: str, body: dict, calendar_id: str = "primary", scope: str = "thisOnly",
                           calendar: dict | None = None) -> dict:
        url = events_url(calendar_id)
        item = await self.raw_event(event_id, calendar_id)
        master_id = item.get("recurringEventId")
        resource = event_resource(body)
        rule_change = "recurrence" in body
        etag = body.get("etag") if isinstance(body.get("etag"), str) else None
        all_day = "date" in (item.get("start") or {}) if "all_day" not in body else body["all_day"] is True
        target_id = event_id
        if master_id and scope != "thisOnly":
            master = await self.raw_event(master_id, calendar_id)
            if scope == "thisAndFuture" and not _same_moment(item.get("originalStartTime"), master.get("start")):
                return await self._split(url, item, master, resource, body, calendar_id, calendar)
            target_id = master_id
            if "start" in resource or "end" in resource:
                resource = _shifted(resource, item, master)
            if rule_change:
                resource["recurrence"] = _rules_for(body["recurrence"], master, all_day)
            etag = master.get("etag") if etag else None
        elif rule_change and not master_id:
            resource["recurrence"] = _rules_for(body["recurrence"], item, all_day)
        if resource:
            patched = await self.call("PATCH", f"{url}/{quote(target_id, safe='')}", params={"sendUpdates": "all"}, body=resource, etag=etag)
        else:
            patched = item
        if isinstance(body.get("calendar_id"), str) and body["calendar_id"] != calendar_id:
            patched = await self.call("POST", f"{url}/{quote(target_id, safe='')}/move", params={"destination": body["calendar_id"]})
            calendar_id = body["calendar_id"]
        return normalize_event(patched, self.email, calendar if calendar and calendar.get("id") == calendar_id else {"id": calendar_id, "writable": True})

    async def _split(self, url: str, item: dict, master: dict, resource: dict, body: dict, calendar_id: str, calendar: dict | None) -> dict:
        """This and the following: the old series ends before this occurrence and a new one starts here (how Google does it)."""
        if not can_modify(master):
            raise GoogleError("notOrganizer")
        all_day = "date" in (item.get("start") or {}) if "all_day" not in body else body["all_day"] is True
        before = await self._occurrences_before(url, master, item)
        rules = master.get("recurrence") or []
        keep = recurrence.with_remaining_count(rules, before) if before else list(rules)
        if "recurrence" in body:
            keep = _rules_for(body["recurrence"], {"recurrence": keep}, all_day)
        fresh = _series_copy(master)
        fresh["start"], fresh["end"] = _clone_time(item.get("start")), _clone_time(item.get("end"))
        for key, value in resource.items():
            fresh[key] = value
        for key in ("start", "end"):
            fresh[key] = _with_zone(fresh[key], master.get(key) or item.get(key))
        if master.get("attendees"):
            fresh["attendees"] = [{k: v for k, v in a.items() if k not in ATTENDEE_SERVER_FIELDS} for a in master["attendees"]]
        fresh["recurrence"] = keep
        master_url = f"{url}/{quote(master['id'], safe='')}"
        cut = recurrence.truncate_before(rules, _cut_start(item), _cut_all_day(item))
        # The old series is shortened first: if that fails nothing was created; if the new one fails the old rules are put back.
        shortened = await self.call("PATCH", master_url, params={"sendUpdates": "all"}, body={"recurrence": cut}, etag=master.get("etag"))
        try:
            created = await self.call("POST", url, params={"sendUpdates": "none", "conferenceDataVersion": "1", "supportsAttachments": "true"},
                                      body=clean(fresh))
        except GoogleError:
            try:
                await self.call("PATCH", master_url, params={"sendUpdates": "none"}, body={"recurrence": rules},
                                etag=shortened.get("etag") if isinstance(shortened, dict) else None)
            except GoogleError:
                pass
            raise
        try:
            first = await self.call("GET", f"{url}/{quote(created['id'], safe='')}/instances", params={"maxResults": "1"})
        except GoogleError:
            first = None
        shown = (first.get("items") or [created])[0] if isinstance(first, dict) else created
        return normalize_event(shown, self.email, calendar or {"id": calendar_id, "writable": True})

    async def _occurrences_before(self, url: str, master: dict, item: dict) -> int:
        """How many occurrences the series already had before this one. RFC 5545: COUNT also counts the excluded (EXDATE or deleted) ones."""
        rules = master.get("recurrence") or []
        if recurrence.count_of(rules) is None:
            return 0
        cut = _cut_start(item)
        seen: set[datetime] = set()
        params: dict[str, Any] = {"timeMin": _rfc3339(_instance_start(master)), "timeMax": _rfc3339(cut), "maxResults": "250", "showDeleted": "true"}
        for _ in range(10):
            page = await self.call("GET", f"{url}/{quote(master['id'], safe='')}/instances", params=params)
            if not isinstance(page, dict):
                break
            for instance in page.get("items") or []:
                original = _cut_start(instance)
                if original < cut:
                    seen.add(original)
            if not page.get("nextPageToken"):
                break
            params = {**params, "pageToken": page["nextPageToken"]}
        zone = _instance_start(master).tzinfo
        skipped = {m for m in recurrence.exdates(rules, zone) if _instance_start(master) <= m < cut}
        return len(seen | skipped)

    async def respond(self, event_id: str, choice: str, calendar_id: str = "primary", calendar: dict | None = None) -> dict:
        if choice not in RSVP_CHOICES:
            raise GoogleError("malformed")
        token = self.token()
        if token is None:
            raise GoogleError("notConnected")
        url = f"{events_url(calendar_id)}/{quote(event_id, safe='')}"
        event = await self.call("GET", url)
        if not isinstance(event, dict):
            raise GoogleError("malformed")
        body, etag = patch_body(event, choice, token.email)
        patched = await self.call("PATCH", url, params={"sendUpdates": "all"}, body=body, etag=etag)
        return normalize_event(patched, token.email, calendar or {"id": calendar_id, "writable": True})

    async def reminders(self) -> dict:
        """Open Google Tasks due today or earlier (what the Mac shows from Apple Reminders)."""
        if self.token() is None:
            raise GoogleError("notConnected")
        items: list[dict] = []
        try:
            lists = await self.call("GET", f"{TASKS}/users/@me/lists", params={"maxResults": "20"})
            for task_list in (lists or {}).get("items") or []:
                page = await self.call("GET", f"{TASKS}/lists/{quote(task_list['id'], safe='')}/tasks",
                                       params={"showCompleted": "false", "showHidden": "false", "maxResults": "100", "dueMax": _end_of_today()})
                for task in (page or {}).get("items") or []:
                    if task.get("status") == "completed" or not task.get("title"):
                        continue
                    due = task.get("due")
                    if not due:
                        continue
                    items.append({"account": self.email, "id": f"{task_list['id']}~{task['id']}", "title": task["title"],
                                  "due": due, "list": task_list.get("title")})
        except GoogleError as error:
            if error.code == "forbidden":
                raise GoogleError("needsReconnect") from None
            raise
        return {"items": items}

    async def complete_reminder(self, reminder_id: str) -> None:
        task_list, _, task = reminder_id.partition("~")
        await self.call("PATCH", f"{TASKS}/lists/{quote(task_list, safe='')}/tasks/{quote(task, safe='')}", body={"status": "completed"})


def events_url(calendar_id: str = "primary") -> str:
    return f"{API}/calendars/{quote(calendar_id, safe='')}/events"


def _end_of_today() -> str:
    return datetime.now().astimezone().replace(hour=23, minute=59, second=59, microsecond=0).isoformat()


def _parse_time(block: dict | None) -> datetime | date | None:
    if not block:
        return None
    if block.get("dateTime"):
        return datetime.fromisoformat(block["dateTime"].replace("Z", "+00:00"))
    return date.fromisoformat(block["date"]) if block.get("date") else None


def _instance_start(item: dict) -> datetime:
    moment = _parse_time(item.get("start"))
    if isinstance(moment, date) and not isinstance(moment, datetime):
        return datetime(moment.year, moment.month, moment.day).astimezone()
    return moment or datetime.now().astimezone()


def _cut_block(item: dict) -> dict:
    """Where an occurrence sits in the series' own timetable: its originalStartTime (it may have been moved), else its start."""
    return item.get("originalStartTime") or item.get("start") or {}


def _cut_start(item: dict) -> datetime:
    return _instance_start({"start": _cut_block(item)})


def _cut_all_day(item: dict) -> bool:
    block = _cut_block(item)
    return "date" in block and "dateTime" not in block


SERIES_SERVER_FIELDS = ("id", "iCalUID", "etag", "htmlLink", "created", "updated", "recurringEventId", "originalStartTime", "sequence",
                        "hangoutLink", "creator", "organizer", "kind", "status", "attendeesOmitted", "privateCopy", "locked")
ATTENDEE_SERVER_FIELDS = ("responseStatus", "self", "organizer", "id")


def _series_copy(master: dict) -> dict:
    """A new series starts as a full copy of the old one (Meet link, colour, attachments, guest permissions...) minus what Google owns."""
    fresh = copy.deepcopy({k: v for k, v in master.items() if k not in SERIES_SERVER_FIELDS})
    conference = fresh.get("conferenceData")
    if isinstance(conference, dict):
        conference.pop("createRequest", None)
    return fresh


def _with_zone(block: dict, source: dict | None) -> dict:
    """A timed block without a timeZone takes the series' zone (its dateTime converted to that zone when the zone database has it)."""
    if not isinstance(block, dict) or not block.get("dateTime") or "timeZone" in block:
        return block
    zone_name = (source or {}).get("timeZone")
    if not zone_name:
        return block
    out = {**block, "timeZone": zone_name}
    try:
        moment = datetime.fromisoformat(str(block["dateTime"]).replace("Z", "+00:00"))
        if moment.tzinfo is not None:
            out["dateTime"] = moment.astimezone(ZoneInfo(zone_name)).isoformat()
    except (ValueError, ZoneInfoNotFoundError):
        pass
    return out


def _same_moment(a: dict | None, b: dict | None) -> bool:
    try:
        return _parse_time(a) == _parse_time(b)
    except ValueError:
        return False


def _clone_time(block: dict | None) -> dict:
    return {k: v for k, v in (block or {}).items() if k in ("date", "dateTime", "timeZone")}


def _shifted(resource: dict, instance: dict, master: dict) -> dict:
    """An edit of every occurrence moves the first one by the same amount the chosen occurrence moved."""
    out = dict(resource)
    for key in ("start", "end"):
        new = out.get(key)
        if not new:
            continue
        old_instance, old_master = _parse_time(instance.get(key)), _parse_time(master.get(key))
        wanted = _parse_time({k: v for k, v in new.items() if v is not None})
        if old_instance is None or old_master is None or wanted is None or isinstance(wanted, datetime) != isinstance(old_instance, datetime):
            continue
        if isinstance(wanted, datetime) and (wanted.tzinfo is None) != (old_instance.tzinfo is None):
            wanted = wanted.replace(tzinfo=old_instance.tzinfo)
        moved = old_master + (wanted - old_instance)
        out[key] = {**new, "dateTime": moved.isoformat() if isinstance(moved, datetime) else None,
                    "date": moved.isoformat() if not isinstance(moved, datetime) else None}
    return out


def _rules_for(change: Any, source: dict, all_day: bool) -> list[str]:
    previous = source.get("recurrence") or []
    if not isinstance(change, dict):
        return [r for r in previous if not r.upper().startswith("RRULE:")]
    return recurrence.build(change, previous, all_day)


def _rfc3339(moment: datetime) -> str:
    if moment.tzinfo is None:
        moment = moment.astimezone()
    return moment.isoformat(timespec="seconds")

