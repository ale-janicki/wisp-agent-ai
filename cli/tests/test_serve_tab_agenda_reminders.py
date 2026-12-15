import asyncio
import json

import pytest

from serve_tab_helpers import XorProtector, client, json_response, mock_http
from wisp.serve.features import agenda
from wisp.serve.features.agenda import google
from wisp.serve.features.agenda.dpapi import SecretFile
from wisp.serve.features.agenda.google_source import GoogleSource
from wisp.serve.features.agenda.prefs import Prefs
from wisp.serve.features.agenda.providers import Hub

CREDENTIALS = json.dumps({"installed": {"client_id": "id-123.apps", "client_secret": "sek"}})
TEAM = "time@group.calendar.google.com"


def account(handler, tmp_path):
    protector = XorProtector()
    made = google.GoogleAccount(mock_http(handler), SecretFile("c.bin", protector, tmp_path), SecretFile("t.bin", protector, tmp_path),
                                clock=lambda: 1000.0)
    made.save_client(google.GoogleClient.parse(CREDENTIALS))
    made.save_token(google.GoogleToken("acc", "ref", 9e9, "eu@exemplo.com"))
    return made


@pytest.fixture
def served(tmp_path, monkeypatch):
    def build(handler):
        protector = XorProtector()
        source = GoogleSource(mock_http(handler), SecretFile("c.bin", protector, tmp_path), protector, tmp_path,
                              clock=lambda: 1000.0, opener=lambda url: None, port=lambda: 0)
        source.save_client(google.GoogleClient.parse(CREDENTIALS))
        source._store(google.GoogleToken("acc", "ref", 9e9, "eu@exemplo.com"))
        monkeypatch.setattr(agenda, "_service", agenda.Services(Hub([source]), source, Prefs(tmp_path)))
        return source

    return build


def tasks_handler(seen, forbidden=False):
    def handler(request):
        seen.append((request.method, request.url.path, request.content, dict(request.url.params)))
        if forbidden:
            return json_response({"error": {}}, 403)
        if request.url.path.endswith("/users/@me/lists"):
            return json_response({"items": [{"id": "L1", "title": "Casa"}, {"id": "L2", "title": "Trabalho"}]})
        if request.method == "GET" and request.url.path.endswith("/lists/L1/tasks"):
            return json_response({"items": [{"id": "t1", "title": "Comprar pão", "due": "2026-12-15T00:00:00.000Z"},
                                            {"id": "t2", "title": "Sem data"},
                                            {"id": "t3", "title": "Feita", "status": "completed", "due": "2026-12-14T00:00:00.000Z"},
                                            {"id": "t4", "title": "", "due": "2026-12-14T00:00:00.000Z"}]})
        if request.method == "GET" and request.url.path.endswith("/lists/L2/tasks"):
            return json_response({"items": [{"id": "t9", "title": "Relatório", "due": "2026-12-10T00:00:00.000Z"}]})
        return json_response({})

    return handler


def test_reminders_are_open_tasks_with_a_due_date_and_ask_only_for_what_is_due_by_today(tmp_path):
    seen = []
    made = account(tasks_handler(seen), tmp_path)
    got = asyncio.run(made.reminders())
    assert got["items"] == [
        {"account": "eu@exemplo.com", "id": "L1~t1", "title": "Comprar pão", "due": "2026-12-15T00:00:00.000Z", "list": "Casa"},
        {"account": "eu@exemplo.com", "id": "L2~t9", "title": "Relatório", "due": "2026-12-10T00:00:00.000Z", "list": "Trabalho"}]
    asked = [params for _, path, _, params in seen if path.endswith("/tasks")]
    assert len(asked) == 2 and all(p["showCompleted"] == "false" and "T23:59:59" in p["dueMax"] for p in asked)


def test_reminders_without_the_tasks_scope_ask_to_reconnect(tmp_path):
    made = account(tasks_handler([], forbidden=True), tmp_path)
    with pytest.raises(google.GoogleError) as caught:
        asyncio.run(made.reminders())
    assert caught.value.code == "needsReconnect"


def test_complete_reminder_splits_the_list_and_task_ids(tmp_path):
    seen = []
    made = account(tasks_handler(seen), tmp_path)
    asyncio.run(made.complete_reminder("L1~t1"))
    method, path, content, _ = seen[-1]
    assert method == "PATCH" and path.endswith("/lists/L1/tasks/t1") and json.loads(content) == {"status": "completed"}


def test_the_reminders_routes_list_with_a_qualified_id_and_complete_it(served):
    seen = []
    served(tasks_handler(seen))
    c = client()
    got = c.get("/api/agenda/reminders").json()
    assert got["access"] == "granted"
    assert [r["id"] for r in got["items"]] == ["google|eu@exemplo.com|L1~t1", "google|eu@exemplo.com|L2~t9"]
    done = c.post("/api/agenda/reminders/complete", json={"id": "google|eu@exemplo.com|L2~t9"})
    assert done.status_code == 200 and seen[-1][0] == "PATCH" and seen[-1][1].endswith("/lists/L2/tasks/t9")
    assert c.post("/api/agenda/reminders/complete", json={}).status_code == 400
    assert c.post("/api/agenda/reminders/complete", json={"id": "L2~t9"}).status_code == 400


def test_the_reminders_route_reports_denied_access_when_the_account_needs_to_reconnect(served):
    served(tasks_handler([], forbidden=True))
    got = client().get("/api/agenda/reminders")
    assert got.status_code == 200 and got.json() == {"access": "denied", "items": []}


def test_calendars_follow_the_next_page_token(tmp_path):
    seen = []

    def handler(request):
        seen.append(dict(request.url.params))
        if "pageToken" not in request.url.params:
            return json_response({"items": [{"id": "a", "summary": "A", "accessRole": "owner", "primary": True}], "nextPageToken": "p2"})
        return json_response({"items": [{"id": "b", "summary": "B", "accessRole": "reader"}, {"id": "gone", "deleted": True}]})

    found, full = asyncio.run(account(handler, tmp_path).calendars())
    assert full is True and [(c["id"], c["writable"]) for c in found] == [("a", True), ("b", False)]
    assert seen[1]["pageToken"] == "p2"


def test_an_event_moves_to_another_calendar_after_its_fields_are_patched(tmp_path):
    calls = []
    item = {"id": "e1", "summary": "Reunião", "start": {"dateTime": "2026-12-15T10:00:00-03:00"}, "end": {"dateTime": "2026-12-15T11:00:00-03:00"}}

    def handler(request):
        calls.append((request.method, request.url.path, json.loads(request.content) if request.content else None, dict(request.url.params)))
        if request.method == "POST":
            return json_response({**item, "summary": "Novo"})
        return json_response({**item, "summary": "Novo"} if request.method == "PATCH" else item)

    made = account(handler, tmp_path)
    got = asyncio.run(made.update_event("e1", {"title": "Novo", "calendar_id": TEAM}, "primary", "thisOnly", {"id": "primary", "writable": True}))
    assert [c[0] for c in calls] == ["GET", "PATCH", "POST"]
    assert calls[1][1].endswith("/calendars/primary/events/e1") and calls[1][2]["summary"] == "Novo"
    assert calls[2][1].endswith("/calendars/primary/events/e1/move") and calls[2][3] == {"destination": TEAM}
    assert got["calendar_id"] == TEAM and got["title"] == "Novo"


def test_rsvp_on_a_secondary_calendar_patches_that_calendars_event(served):
    calls = []
    invite = {"id": "e1", "summary": "Convite", "etag": '"v1"', "organizer": {"email": "chefe@x.com"},
              "start": {"dateTime": "2026-12-15T10:00:00-03:00"}, "end": {"dateTime": "2026-12-15T11:00:00-03:00"},
              "attendees": [{"email": "eu@exemplo.com", "self": True, "responseStatus": "needsAction"}]}

    def handler(request):
        calls.append((request.method, request.url.path, json.loads(request.content) if request.content else None, dict(request.url.params),
                      request.headers.get("if-match")))
        if request.url.path.endswith("/calendarList"):
            return json_response({"items": [{"id": "eu@exemplo.com", "summary": "Eu", "primary": True, "accessRole": "owner"},
                                            {"id": TEAM, "summary": "Time", "accessRole": "writer"}]})
        if request.method == "PATCH":
            return json_response({**invite, **json.loads(request.content)})
        return json_response(invite)

    served(handler)
    got = client().post(f"/api/agenda/events/google|eu@exemplo.com|{TEAM}|e1/rsvp", json={"choice": "accepted"})
    assert got.status_code == 200 and got.json()["my_status"] == "accepted" and got.json()["calendar_id"] == f"google|eu@exemplo.com|{TEAM}"
    patch = next(c for c in calls if c[0] == "PATCH")
    assert patch[1].endswith(f"/calendars/{TEAM}/events/e1") and patch[4] == '"v1"' and patch[3] == {"sendUpdates": "all"}
    assert patch[2]["attendees"][0]["responseStatus"] == "accepted"
