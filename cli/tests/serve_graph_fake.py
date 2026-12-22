"""A recorded-shape Microsoft Graph for the tests: the JSON Graph answers with (UTC times, `@odata.etag`, `@odata.nextLink`,
seriesMaster / occurrence / exception) and an in-memory event store that honours If-Match. It feeds the real client code."""

import json
from copy import deepcopy
from urllib.parse import parse_qs

import httpx

GRAPH = "https://graph.microsoft.com"
ZONE = "E. South America Standard Time"  # Windows' name for America/Sao_Paulo, what Outlook stores
ME = "eu@outlook.com"


def when(text):
    return {"dateTime": f"{text}.0000000", "timeZone": "UTC"}


CALENDARS = {"value": [
    {"id": "CAL1", "name": "Calendário", "color": "auto", "hexColor": "", "isDefaultCalendar": True, "canEdit": True, "canShare": True,
     "owner": {"name": "Eu", "address": ME}},
    {"id": "CAL2", "name": "Feriados", "color": "lightGreen", "hexColor": "#00AA55", "isDefaultCalendar": False, "canEdit": False},
    {"id": "CAL3", "name": "Time", "color": "lightOrange", "hexColor": "", "isDefaultCalendar": False, "canEdit": True}]}

GUEST = {"emailAddress": {"name": "Ana", "address": "ana@empresa.com"}, "type": "required", "status": {"response": "accepted", "time": "0001-01-01T00:00:00Z"}}
ORGANIZER = {"emailAddress": {"name": "Eu", "address": ME}}

MASTER = {
    "@odata.etag": 'W/"m1etag"', "id": "M1", "type": "seriesMaster", "subject": "Semanal", "isAllDay": False, "isCancelled": False,
    "start": when("2026-12-01T13:00:00"), "end": when("2026-12-01T14:00:00"), "originalStartTimeZone": ZONE, "originalEndTimeZone": ZONE,
    "isOrganizer": True, "organizer": ORGANIZER, "attendees": [GUEST], "responseStatus": {"response": "organizer"},
    "body": {"contentType": "html", "content": "<p>pauta</p>"}, "bodyPreview": "pauta", "location": {"displayName": "Sala 3"},
    "showAs": "busy", "importance": "normal", "sensitivity": "normal", "isReminderOn": True, "reminderMinutesBeforeStart": 15,
    "isOnlineMeeting": False, "responseRequested": True, "categories": [], "webLink": "https://outlook.office.com/calendar/item/M1",
    "iCalUId": "040000008200E00074C5B7101A82E008", "changeKey": "ck1", "createdDateTime": "2026-11-01T10:00:00Z",
    "recurrence": {"pattern": {"type": "weekly", "interval": 1, "daysOfWeek": ["tuesday"], "firstDayOfWeek": "sunday", "index": "first",
                               "month": 0, "dayOfMonth": 0},
                   "range": {"type": "numbered", "startDate": "2026-12-01", "endDate": "0001-01-01", "numberOfOccurrences": 6,
                             "recurrenceTimeZone": ZONE}}}


def occurrence(day, hour, title="Semanal", kind="occurrence", original=None):
    return {**{k: v for k, v in MASTER.items() if k not in ("recurrence", "@odata.etag")}, "@odata.etag": f'W/"o{day}"', "id": f"O{day}",
            "type": kind, "subject": title, "seriesMasterId": "M1", "start": when(f"2026-12-{day:02d}T{hour:02d}:00:00"),
            "end": when(f"2026-12-{day:02d}T{hour + 1:02d}:00:00"), "originalStart": original or f"2026-12-{day:02d}T13:00:00Z", "recurrence": None}


SINGLE = {"@odata.etag": 'W/"s1"', "id": "E1", "type": "singleInstance", "subject": "Almoço", "isAllDay": False, "isCancelled": False,
          "start": when("2026-12-10T15:00:00"), "end": when("2026-12-10T16:00:00"), "originalStartTimeZone": ZONE, "isOrganizer": True,
          "organizer": ORGANIZER, "attendees": [], "responseStatus": {"response": "organizer"}, "location": {"displayName": "Centro"},
          "body": {"contentType": "text", "content": "Reunião no Teams"}, "showAs": "free", "isReminderOn": False,
          "reminderMinutesBeforeStart": 15, "onlineMeeting": {"joinUrl": "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc"},
          "webLink": "https://outlook.office.com/calendar/item/E1", "recurrence": None}

INVITE = {**SINGLE, "@odata.etag": 'W/"i1"', "id": "I1", "subject": "Alinhamento", "isOrganizer": False, "showAs": "busy",
          "organizer": {"emailAddress": {"name": "Chefe", "address": "chefe@empresa.com"}}, "onlineMeeting": None,
          "responseStatus": {"response": "notResponded"}, "start": when("2026-12-11T17:00:00"), "end": when("2026-12-11T18:00:00"),
          "attendees": [{"emailAddress": {"name": "Chefe", "address": "chefe@empresa.com"}, "type": "required", "status": {"response": "organizer"}},
                        {"emailAddress": {"name": "Eu", "address": ME}, "type": "required", "status": {"response": "none"}}]}

ALL_DAY = {**SINGLE, "@odata.etag": 'W/"ad"', "id": "AD1", "subject": "Folga", "isAllDay": True, "start": when("2026-12-24T00:00:00"),
           "end": when("2026-12-26T00:00:00"), "body": {"contentType": "text", "content": ""}, "onlineMeeting": None, "showAs": "oof"}

LISTS = {"value": [{"id": "L1", "displayName": "Tarefas", "isOwner": True}, {"id": "L2", "displayName": "Mercado"}]}
TASKS = {
    "L1": {"value": [{"id": "T1", "title": "Pagar boleto", "status": "notStarted", "dueDateTime": {"dateTime": "2026-12-14T00:00:00.0000000", "timeZone": "UTC"}},
                     {"id": "T2", "title": "Viajar", "status": "notStarted", "dueDateTime": {"dateTime": "2027-01-01T00:00:00.0000000", "timeZone": "UTC"}},
                     {"id": "T3", "title": "Sem data", "status": "notStarted"}]},
    "L2": {"value": [{"id": "T4", "title": "Leite", "status": "inProgress", "dueDateTime": {"dateTime": "2026-12-15T00:00:00.0000000", "timeZone": "UTC"}}]}}


class FakeGraph:
    """Handler for httpx.MockTransport. Records every call as (method, path, query, headers, json)."""

    def __init__(self, token="access-1"):
        self.token = token
        self.events = {e["id"]: deepcopy(e) for e in (MASTER, SINGLE, INVITE, ALL_DAY)}
        for day, hour, title, kind, original in ((1, 13, "Semanal", "occurrence", None), (8, 13, "Semanal", "occurrence", None),
                                                 (15, 17, "Movida", "exception", "2026-12-15T13:00:00Z"), (22, 13, "Semanal", "occurrence", None),
                                                 (29, 13, "Semanal", "occurrence", None)):
            self.events[f"O{day}"] = occurrence(day, hour, title, kind, original)
        self.calls = []
        self.fail = None
        self.created = 0
        self.token_calls = []

    def writes(self):
        return [c for c in self.calls if c[0] in ("PATCH", "POST", "DELETE")]

    def __call__(self, request):
        path, method = request.url.path, request.method
        query = {k: v[0] for k, v in parse_qs(request.url.query.decode(), keep_blank_values=True).items()}
        body = json.loads(request.content) if request.content and request.headers.get("content-type", "").startswith("application/json") else None
        headers = {k.lower(): v for k, v in request.headers.items()}
        if request.url.host == "login.microsoftonline.com":
            self.token_calls.append(parse_qs(request.content.decode()))
            return self.token_endpoint(parse_qs(request.content.decode()))
        self.calls.append((method, path, query, headers, body))
        if headers.get("authorization") != f"Bearer {self.token}":
            return httpx.Response(401, json={"error": {"code": "InvalidAuthenticationToken"}})
        if self.fail and (status := self.fail(method, path)):
            return httpx.Response(status, json={"error": {"code": "ErrorInternal", "message": "boom"}})
        route = path.removeprefix("/v1.0")
        if route == "/me" and method == "GET":
            return httpx.Response(200, json={"mail": ME, "userPrincipalName": ME})
        if route == "/me/calendars":
            return httpx.Response(200, json=CALENDARS)
        if route.startswith("/me/calendars/") and route.endswith("/calendarView"):
            return self.calendar_view(route, query)
        if route.startswith("/me/calendars/") and route.endswith("/events") and method == "POST":
            self.created += 1
            made = {**deepcopy(MASTER), **body, "@odata.etag": f'W/"c{self.created}"', "id": f"NEW{self.created}",
                    "type": "seriesMaster" if body.get("recurrence") else "singleInstance", "seriesMasterId": None}
            self.events[made["id"]] = made
            return httpx.Response(201, json=made)
        if route.startswith("/me/events/"):
            rest = route.removeprefix("/me/events/")
            event_id, _, action = rest.partition("/")
            event = self.events.get(event_id)
            if event is None:
                return httpx.Response(404, json={"error": {"code": "ErrorItemNotFound"}})
            if method == "GET":
                return httpx.Response(200, json=event)
            if method == "DELETE":
                del self.events[event_id]
                return httpx.Response(204)
            if method == "PATCH":
                if headers.get("if-match") and headers["if-match"] != event["@odata.etag"]:
                    return httpx.Response(412, json={"error": {"code": "ErrorIrresolvableConflict"}})
                event.update(body)
                event["@odata.etag"] = event["@odata.etag"][:-1] + 'x"'
                return httpx.Response(200, json=event)
            if method == "POST" and action in ("accept", "tentativelyAccept", "decline"):
                event["responseStatus"] = {"response": {"accept": "accepted", "tentativelyAccept": "tentativelyAccepted", "decline": "declined"}[action]}
                for guest in event["attendees"]:
                    if guest["emailAddress"]["address"] == ME:
                        guest["status"] = event["responseStatus"]
                return httpx.Response(202)
        if route == "/me/todo/lists":
            return httpx.Response(200, json=LISTS)
        if route.startswith("/me/todo/lists/"):
            parts = route.split("/")
            if method == "GET" and parts[-1] == "tasks":
                return httpx.Response(200, json=TASKS[parts[-2]])
            if method == "PATCH":
                return httpx.Response(200, json={"id": parts[-1], "status": body["status"]})
        return httpx.Response(404, json={"error": {"code": "ErrorItemNotFound"}})

    def calendar_view(self, route, query):
        items = [e for e in self.events.values() if e["type"] != "seriesMaster"]
        items.sort(key=lambda e: e["start"]["dateTime"])
        skip = int(query.get("$skip", "0"))
        page, rest = items[skip:skip + 4], items[skip + 4:]
        out = {"value": deepcopy(page)}
        if rest:
            out["@odata.nextLink"] = f"{GRAPH}/v1.0{route}?$skip={skip + 4}&startDateTime={query['startDateTime']}&endDateTime={query['endDateTime']}"
        return httpx.Response(200, json=out)

    def token_endpoint(self, fields):
        if fields.get("grant_type") == ["refresh_token"]:
            if fields["refresh_token"] == ["revoked"]:
                return httpx.Response(400, json={"error": "invalid_grant", "error_description": "AADSTS70008: expired"})
            self.token = "access-2"
            return httpx.Response(200, json={"access_token": "access-2", "refresh_token": "refresh-2", "expires_in": 3600, "token_type": "Bearer"})
        self.token = "access-1"
        return httpx.Response(200, json={"access_token": "access-1", "refresh_token": "refresh-1", "expires_in": 3600, "token_type": "Bearer"})
