"""A recorded-shape iCloud for the tests: the real CalDAV XML iCloud answers with, and an in-memory calendar store that
honours If-Match / If-None-Match the way a CalDAV server does. It feeds the real client code, nothing is stubbed in it."""

import httpx

HOST = "https://caldav.icloud.com"
HOME_HOST = "https://p42-caldav.icloud.com"
HOME = "/1234567890/calendars/"
CAL = f"{HOME}6B1E-HOME/"
WORK = f"{HOME}7C2F-WORK/"
TASKS = f"{HOME}8D30-TASKS/"

PRINCIPAL = """<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop><current-user-principal><href>/1234567890/principal/</href></current-user-principal></prop>
<status>HTTP/1.1 200 OK</status></propstat></response></multistatus>"""

HOME_SET = f"""<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><response><href>/1234567890/principal/</href><propstat><prop>
<C:calendar-home-set><href>{HOME_HOST}:443{HOME}</href></C:calendar-home-set>
<C:calendar-user-address-set><href>mailto:Eu@me.com</href><href>mailto:eu@icloud.com</href><href>/1234567890/principal/</href></C:calendar-user-address-set>
</prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>"""


def _calendar(href, name, color, comps, privileges, extra_type=""):
    comp_xml = "".join(f'<C:comp name="{c}"/>' for c in comps)
    colour = f"<A:calendar-color>{color}</A:calendar-color>" if color else ""
    return f"""<response><href>{href}</href><propstat><prop><displayname>{name}</displayname>
<resourcetype><collection/><C:calendar/>{extra_type}</resourcetype>{colour}
<C:supported-calendar-component-set>{comp_xml}</C:supported-calendar-component-set>
<current-user-privilege-set>{"".join(f"<privilege><{p}/></privilege>" for p in privileges)}</current-user-privilege-set>
</prop><status>HTTP/1.1 200 OK</status></propstat></response>"""


CALENDARS = ("""<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:A="http://apple.com/ns/ical/">
<response><href>/1234567890/calendars/</href><propstat><prop><displayname/><resourcetype><collection/></resourcetype></prop>
<status>HTTP/1.1 200 OK</status></propstat></response>"""
             + _calendar(CAL, "Casa", "#1BADF8FF", ["VEVENT"], ["read", "write", "write-content", "bind", "unbind"])
             + _calendar(WORK, "Trabalho", "#FF2968FF", ["VEVENT"], ["read"])
             + _calendar(TASKS, "Lembretes", "#63DA38FF", ["VTODO"], ["read", "write"])
             + """<response><href>/1234567890/calendars/inbox/</href><propstat><prop><displayname>Entrada</displayname>
<resourcetype><collection/><C:schedule-inbox/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
</multistatus>""")

WEEKLY = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Apple Inc.//iCloud Web Calendar 2026//EN
BEGIN:VEVENT
UID:WEEKLY-1
DTSTAMP:20261201T000000Z
SEQUENCE:0
DTSTART;TZID=America/Sao_Paulo:20261201T100000
DTEND;TZID=America/Sao_Paulo:20261201T110000
RRULE:FREQ=WEEKLY;COUNT=6
EXDATE;TZID=America/Sao_Paulo:20261208T100000
SUMMARY:Semanal
LOCATION:Sala 3
DESCRIPTION:Entre em https://meet.google.com/abc-defg-hij
BEGIN:VALARM
TRIGGER:-PT15M
ACTION:DISPLAY
DESCRIPTION:Lembrete
END:VALARM
END:VEVENT
BEGIN:VEVENT
UID:WEEKLY-1
DTSTAMP:20261201T000000Z
RECURRENCE-ID;TZID=America/Sao_Paulo:20261215T100000
DTSTART;TZID=America/Sao_Paulo:20261215T140000
DTEND;TZID=America/Sao_Paulo:20261215T150000
SUMMARY:Movida
END:VEVENT
END:VCALENDAR
"""

HOLIDAY = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Apple Inc.//iCloud Web Calendar 2026//EN
BEGIN:VEVENT
UID:HOLIDAY-1
DTSTAMP:20261201T000000Z
DTSTART;VALUE=DATE:20261225
DTEND;VALUE=DATE:20261226
SUMMARY:Natal
TRANSP:TRANSPARENT
END:VEVENT
END:VCALENDAR
"""

INVITE = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Apple Inc.//iCloud Web Calendar 2026//EN
BEGIN:VEVENT
UID:INVITE-1
DTSTAMP:20261201T000000Z
DTSTART:20261210T170000Z
DTEND:20261210T180000Z
SUMMARY:Alinhamento
ORGANIZER;CN=Chefe:mailto:chefe@empresa.com
ATTENDEE;CN=Chefe;PARTSTAT=ACCEPTED;ROLE=CHAIR:mailto:chefe@empresa.com
ATTENDEE;CN=Eu;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:eu@icloud.com
END:VEVENT
END:VCALENDAR
"""

TODO_DUE = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Apple Inc.//iCloud Reminders//EN
BEGIN:VTODO
UID:TODO-1
DTSTAMP:20261201T000000Z
SUMMARY:Pagar boleto
DUE;VALUE=DATE:20261214
END:VTODO
END:VCALENDAR
"""
TODO_FUTURE = TODO_DUE.replace("TODO-1", "TODO-2").replace("Pagar boleto", "Viajar").replace("20261214", "20270101")
TODO_DONE = TODO_DUE.replace("TODO-1", "TODO-3").replace("Pagar boleto", "Feito").replace("END:VTODO", "STATUS:COMPLETED\nEND:VTODO")


class FakeICloud:
    """Handler for httpx.MockTransport. `store` maps a path to (ics text, etag); `calls` records (method, path, headers, body)."""

    def __init__(self, password="abcd-efgh-ijkl-mnop", email="eu@icloud.com"):
        self.password, self.email = password, email
        self.store: dict[str, tuple[str, str]] = {
            f"{CAL}WEEKLY-1.ics": (WEEKLY, '"w1"'), f"{CAL}HOLIDAY-1.ics": (HOLIDAY, '"h1"'), f"{CAL}INVITE-1.ics": (INVITE, '"i1"'),
            f"{TASKS}TODO-1.ics": (TODO_DUE, '"t1"'), f"{TASKS}TODO-2.ics": (TODO_FUTURE, '"t2"'), f"{TASKS}TODO-3.ics": (TODO_DONE, '"t3"')}
        self.calls: list[tuple[str, str, dict, str]] = []
        self.fail = None  # fail(method, path) -> status to answer instead
        self.counter = 0

    def puts(self):
        return [c for c in self.calls if c[0] == "PUT"]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path, method = request.url.path, request.method
        body = request.content.decode() if request.content else ""
        headers = {k.lower(): v for k, v in request.headers.items()}
        self.calls.append((method, path, headers, body))
        import base64
        expected = "Basic " + base64.b64encode(f"{self.email}:{self.password}".encode()).decode()
        if headers.get("authorization") != expected:
            return httpx.Response(401)
        if self.fail and (status := self.fail(method, path)):
            return httpx.Response(status)
        if method == "PROPFIND":
            if path == "/":
                return httpx.Response(207, content=PRINCIPAL)
            if path == "/1234567890/principal/":
                return httpx.Response(207, content=HOME_SET)
            if path == HOME:
                return httpx.Response(207, content=CALENDARS)
        if method == "REPORT":
            wanted = "VTODO" if 'name="VTODO"' in body else "VEVENT"
            inside = [(p, v) for p, v in self.store.items() if p.startswith(path)]
            parts = "".join(
                f"<response><href>{p}</href><propstat><prop><getetag>{e}</getetag>"
                f"<C:calendar-data>{t.replace('&', '&amp;')}</C:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>"
                for p, (t, e) in inside if f"BEGIN:{wanted}" in t)
            return httpx.Response(207, content=f'<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">{parts}</multistatus>')
        if method == "GET" and path in self.store:
            text, etag = self.store[path]
            return httpx.Response(200, content=text, headers={"ETag": etag})
        if method == "GET":
            return httpx.Response(404)
        if method == "PUT":
            existing = self.store.get(path)
            if headers.get("if-none-match") == "*" and existing:
                return httpx.Response(412)
            if headers.get("if-match") and (existing is None or existing[1] != headers["if-match"]):
                return httpx.Response(412)
            self.counter += 1
            etag = f'"n{self.counter}"'
            self.store[path] = (body.replace("\r\n", "\n"), etag)
            return httpx.Response(201 if existing is None else 204, headers={"ETag": etag})
        if method == "DELETE":
            if path not in self.store:
                return httpx.Response(404)
            if headers.get("if-match") and self.store[path][1] != headers["if-match"]:
                return httpx.Response(412)
            del self.store[path]
            return httpx.Response(204)
        return httpx.Response(404)
