"""Google + iCloud + Microsoft together: the merged status, the routes that pick a provider, and events/reminders from all of them."""

import json
import sys
import threading
import time
import types
import urllib.request
from urllib.parse import parse_qs, urlsplit

import pytest

from serve_caldav_fake import CAL, FakeICloud
from serve_graph_fake import ME, FakeGraph
from serve_tab_helpers import XorProtector, client, host_of, json_response, mock_http
from wisp.serve.features import agenda
from wisp.serve.features.agenda import google, msgraph, oauth
from wisp.serve.features.agenda.dpapi import SecretFile
from wisp.serve.features.agenda.google_source import GoogleSource
from wisp.serve.features.agenda.icloud_source import ICloudSource
from wisp.serve.features.agenda.microsoft_source import MicrosoftSource
from wisp.serve.features.agenda.prefs import Prefs
from wisp.serve.features.agenda.providers import Hub

CLIENT_ID = "11111111-2222-3333-4444-555555555555"
GOOGLE = json.dumps({"installed": {"client_id": "id-123.apps", "client_secret": "sek"}})
RANGE = {"start": "2026-12-01T00:00:00Z", "end": "2027-01-01T00:00:00Z"}


def google_handler(request):
    path = request.url.path
    if path.endswith("/calendarList"):
        return json_response({"items": [{"id": "eu@gmail.com", "summary": "Gmail", "primary": True, "accessRole": "owner", "backgroundColor": "#112233"}]})
    if path.endswith("/events"):
        return json_response({"items": [{"id": "g1", "summary": "Do Google", "start": {"date": "2026-12-03"}, "end": {"date": "2026-12-04"}}]})
    if path.endswith("/users/@me/lists"):
        return json_response({"items": [{"id": "GL", "title": "Casa"}]})
    if path.endswith("/lists/GL/tasks"):
        return json_response({"items": [{"id": "gt", "title": "Do Google", "due": "2020-01-01T00:00:00.000Z"}]})
    return json_response({})


@pytest.fixture
def world(tmp_path, monkeypatch):
    """All three real sources behind one transport that routes by host to the recorded-shape fakes."""
    icloud, graph = FakeICloud(), FakeGraph()

    def route(request):
        host = request.url.host
        if host.endswith("icloud.com"):
            return icloud(request)
        if host in ("graph.microsoft.com", "login.microsoftonline.com"):
            return graph(request)
        return google_handler(request)

    http = mock_http(route)
    protector = XorProtector()
    opened = []
    built = types.SimpleNamespace(icloud=icloud, graph=graph, opened=opened, tmp=tmp_path)
    built.google = GoogleSource(http, SecretFile("g.bin", protector, tmp_path), protector, tmp_path, clock=lambda: 1000.0, opener=opened.append,
                                port=lambda: 0)
    built.microsoft = MicrosoftSource(http, SecretFile("m.bin", protector, tmp_path), protector, tmp_path, clock=lambda: 1000.0,
                                      opener=opened.append, port=lambda: 0)
    built.icloud_source = ICloudSource(http, protector, tmp_path, clock=lambda: 1000.0)
    monkeypatch.setattr(agenda, "_service", agenda.Services(Hub([built.google, built.icloud_source, built.microsoft]), built.google, Prefs(tmp_path),
                                                            built.microsoft, built.icloud_source))
    return built


def connect_all(world):
    world.google.save_client(google.GoogleClient.parse(GOOGLE))
    world.google._store(google.GoogleToken("acc", "ref", 9e9, "eu@gmail.com"))
    world.microsoft.save_client(msgraph.MicrosoftClient.parse(CLIENT_ID))
    world.microsoft._store(msgraph.MicrosoftToken("access-1", "refresh-1", 9e9, ME))
    assert client().post("/api/agenda/icloud/connect", json={"apple_id": "eu@icloud.com", "password": world.icloud.password}).status_code == 200


# --- status ------------------------------------------------------------------------------------------------------------

def test_status_flags_come_from_every_provider_not_just_the_first(world):
    assert client().post("/api/agenda/icloud/connect", json={"apple_id": "Eu@iCloud.com", "password": world.icloud.password}).status_code == 200
    got = client().get("/api/agenda/status").json()
    # Google (the first provider) has no client and no account; iCloud is connected
    assert got["connected"] is True and got["email"] == "eu@icloud.com" and got["has_client"] is False and got["storage"] is True
    assert [(p["kind"], p["connected"]) for p in got["providers"]] == [("google", False), ("icloud", True), ("microsoft", False)]
    assert [(p["kind"], p.get("has_client")) for p in got["providers"]] == [("google", False), ("icloud", None), ("microsoft", False)]
    assert got["accounts"] == [{"id": "eu@icloud.com", "email": "eu@icloud.com", "provider": "icloud", "state": "ok", "message": None}]


def test_connecting_and_errors_of_any_provider_reach_the_top_level(world):
    world.microsoft.save_client(msgraph.MicrosoftClient.parse(CLIENT_ID))
    world.microsoft.runner.task = types.SimpleNamespace(done=lambda: False)
    world.microsoft.error = "O login do Microsoft expirou; clique em Conectar Microsoft de novo."
    got = client().get("/api/agenda/status").json()
    assert got["connecting"] is True and got["error"] == world.microsoft.error and got["connected"] is False
    assert [(p["kind"], p["connecting"]) for p in got["providers"]] == [("google", False), ("icloud", False), ("microsoft", True)]


def test_without_dpapi_the_top_level_storage_flag_is_false(tmp_path, monkeypatch):
    http = mock_http(lambda r: json_response({}))
    google_source = GoogleSource(http, SecretFile("g", None), None, tmp_path)
    monkeypatch.setattr(agenda, "_service", agenda.Services(Hub([google_source, ICloudSource(http, XorProtector(), tmp_path)]), google_source,
                                                            Prefs(tmp_path)))
    assert client().get("/api/agenda/status").json()["storage"] is False


def test_a_revoked_account_is_skipped_and_marked_reconnect_while_the_others_keep_showing(world, monkeypatch):
    original = google_handler

    def by_token(request):
        if request.url.path == "/token":
            return json_response({"error": "invalid_grant", "error_description": "revoked"})
        if request.headers.get("authorization") == "Bearer old":
            return json_response({"error": {}}, 401)
        return original(request)

    monkeypatch.setattr(sys.modules[__name__], "google_handler", by_token)
    world.google.save_client(google.GoogleClient.parse(GOOGLE))
    world.google._store(google.GoogleToken("acc", "ref", 9e9, "eu@gmail.com"))
    world.google._store(google.GoogleToken("old", "ref-bad", 0.0, "ruim@gmail.com"))  # expired, and Google refuses the refresh token
    assert client().post("/api/agenda/icloud/connect", json={"apple_id": "eu@icloud.com", "password": world.icloud.password}).status_code == 200
    c = client()
    got = c.get("/api/agenda/events", params=RANGE)
    assert got.status_code == 200
    assert sorted(e["title"] for e in got.json()["items"] if e["provider"] == "google") == ["Do Google"]
    assert {e["provider"] for e in got.json()["items"]} >= {"google", "icloud"}
    accounts = c.get("/api/agenda/status").json()["accounts"]
    states = {(a["provider"], a["email"]): (a["state"], a["message"] is not None) for a in accounts}
    assert states == {("google", "eu@gmail.com"): ("ok", False), ("google", "ruim@gmail.com"): ("reconnect", True),
                      ("icloud", "eu@icloud.com"): ("ok", False)}
    assert c.get("/api/agenda/reminders").status_code == 200
    # reconnecting clears it at once: no events fetch, and it does not matter that every calendar of the account is hidden
    c.put("/api/agenda/prefs", json={"hidden_calendars": ["google|eu@gmail.com|eu@gmail.com"]})
    world.google._store(google.GoogleToken("fresh", "ref-new", 9e9, "ruim@gmail.com"))
    states = {(a["provider"], a["email"]): a["state"] for a in c.get("/api/agenda/status").json()["accounts"]}
    assert states == {("google", "eu@gmail.com"): "ok", ("google", "ruim@gmail.com"): "ok", ("icloud", "eu@icloud.com"): "ok"}
    world.google.revoke("ruim@gmail.com")
    after = c.post("/api/agenda/signout", json={"provider": "google", "account": "ruim@gmail.com"}).json()
    assert sorted((a["provider"], a["email"]) for a in after["accounts"]) == [("google", "eu@gmail.com"), ("icloud", "eu@icloud.com")]


def test_the_hub_skips_an_unauthorized_calendar_for_events_and_tells_its_source():
    class Failing:
        kind, label = "x", "X"
        bad = False

        def revoke(self, account):
            self.bad = True

        def accounts(self):
            return [{"id": "a@x", "email": "a@x", "provider": "x", "state": "reconnect" if self.bad else "ok", "message": None}]

        def status(self):
            return {}

        async def calendars(self):
            return [{"account": "a@x", "id": "c1"}, {"account": "b@x", "id": "c2"}]

        async def list_events(self, account, calendar, start, end):
            if account == "a@x":
                raise google.GoogleError("unauthorized")
            return [{"id": "e", "account": account, "calendar_id": calendar["id"]}]

    hub = Hub([Failing()])
    from datetime import datetime
    import asyncio
    items = asyncio.run(hub.list_events(datetime(2026, 12, 1), datetime(2026, 12, 2)))
    assert [i["id"] for i in items] == ["x|b@x|c2|e"]
    assert [(a["email"], a["state"]) for a in hub.status()["accounts"]] == [("a@x", "reconnect")]


def test_each_account_reports_its_own_state_and_signs_out_alone(world):
    connect_all(world)
    world.icloud.password = "revogada"  # the app-specific password was revoked on appleid.apple.com
    world.icloud_source._calendars = None
    c = client()
    assert c.get("/api/agenda/calendars").status_code == 200
    states = {(a["provider"], a["email"]): a["state"] for a in c.get("/api/agenda/status").json()["accounts"]}
    assert states == {("google", "eu@gmail.com"): "ok", ("icloud", "eu@icloud.com"): "reconnect", ("microsoft", ME): "ok"}
    after = c.post("/api/agenda/signout", json={"provider": "microsoft", "account": ME}).json()
    assert sorted((a["provider"], a["email"]) for a in after["accounts"]) == [("google", "eu@gmail.com"), ("icloud", "eu@icloud.com")]
    after = c.post("/api/agenda/signout", json={"provider": "icloud", "account": "eu@icloud.com"}).json()
    assert [a["provider"] for a in after["accounts"]] == ["google"]
    assert c.post("/api/agenda/signout", json={"provider": "yahoo"}).status_code == 400


# --- the connect routes ------------------------------------------------------------------------------------------------

def test_the_microsoft_client_id_is_saved_validated_and_removed(world, tmp_path):
    c = client()
    assert c.put("/api/agenda/microsoft/client", json={"client_id": ""}).json()["error"] == msgraph.CLIENT_MESSAGES["empty"]
    assert c.put("/api/agenda/microsoft/client", json={"client_id": "abc"}).status_code == 400
    assert c.post("/api/agenda/connect", json={"provider": "microsoft"}).status_code == 409
    saved = c.put("/api/agenda/microsoft/client", json={"client_id": CLIENT_ID}).json()
    assert [p.get("has_client") for p in saved["providers"] if p["kind"] == "microsoft"] == [True]
    assert CLIENT_ID.encode() not in (tmp_path / "m.bin").read_bytes()
    removed = c.delete("/api/agenda/microsoft/client").json()
    assert [p.get("has_client") for p in removed["providers"] if p["kind"] == "microsoft"] == [False]


def test_icloud_sign_in_route_validates_the_input_and_reports_a_wrong_password(world, tmp_path):
    c = client()
    assert c.post("/api/agenda/icloud/connect", json={"apple_id": "eu@icloud.com"}).status_code == 400
    wrong = c.post("/api/agenda/icloud/connect", json={"apple_id": "eu@icloud.com", "password": "errada"})
    assert wrong.status_code == 401 and "senha de app" in wrong.json()["error"] and wrong.json()["code"] == "unauthorized"
    assert list(tmp_path.glob("icloud-account*.bin")) == []
    assert c.post("/api/agenda/connect", json={"provider": "icloud"}).status_code == 400


def test_the_microsoft_login_runs_the_whole_pkce_flow_on_localhost_and_announces_the_result(world):
    world.microsoft.save_client(msgraph.MicrosoftClient.parse(CLIENT_ID))
    result = {}

    def browser():
        deadline = time.time() + 10
        while not world.opened and time.time() < deadline:
            time.sleep(0.01)
        query = parse_qs(urlsplit(world.opened[0]).query)
        result["query"] = query
        redirect = urlsplit(query["redirect_uri"][0])
        result["redirect_host"] = redirect.hostname
        result["status"] = urllib.request.urlopen(f"http://127.0.0.1:{redirect.port}/callback?code=THE-CODE&state={query['state'][0]}", timeout=5).status

    with client() as c:
        queue = host_of(c).hub.subscribe()
        thread = threading.Thread(target=browser)
        thread.start()
        assert c.post("/api/agenda/connect", json={"provider": "microsoft"}).status_code == 202
        thread.join(10)
        deadline = time.time() + 10
        while world.microsoft.runner.running and time.time() < deadline:
            time.sleep(0.02)
    assert world.microsoft.error is None, world.microsoft.error
    assert result["status"] == 200 and result["redirect_host"] == "localhost"
    assert list(world.microsoft.accounts_by_email()) == [ME] and not (world.tmp / "microsoft-token-new.bin").exists()
    fields = world.graph.token_calls[0]
    assert fields["code"] == ["THE-CODE"] and oauth.challenge(fields["code_verifier"][0]) == result["query"]["code_challenge"][0]
    assert queue.get_nowait() == {"feature": "agenda", "type": "auth", "state": "connected", "message": None}


def test_cancelling_a_login_targets_the_chosen_provider(world):
    world.microsoft.save_client(msgraph.MicrosoftClient.parse(CLIENT_ID))
    cancelled = []
    world.microsoft.cancel = lambda: cancelled.append("microsoft")
    world.google.cancel = lambda: cancelled.append("google")
    c = client()
    c.post("/api/agenda/cancel", json={"provider": "microsoft"})
    c.post("/api/agenda/cancel", json={})
    assert cancelled == ["microsoft", "google"]


# --- events and reminders from all providers ---------------------------------------------------------------------------

def test_calendars_and_events_of_every_provider_come_with_their_own_colour_and_qualified_ids(world):
    connect_all(world)
    c = client()
    calendars = c.get("/api/agenda/calendars").json()["items"]
    assert sorted({(x["provider"], x["account"]) for x in calendars}) == [("google", "eu@gmail.com"), ("icloud", "eu@icloud.com"), ("microsoft", ME)]
    assert {x["title"]: x["color"] for x in calendars}["Casa"] == "#1BADF8"
    assert {x["title"]: x["color"] for x in calendars}["Feriados"] == "#00AA55"
    got = c.get("/api/agenda/events", params=RANGE).json()["items"]
    by_provider = {}
    for e in got:
        by_provider.setdefault(e["provider"], []).append(e)
    assert sorted(by_provider) == ["google", "icloud", "microsoft"]
    assert {e["title"] for e in by_provider["google"]} == {"Do Google"}
    assert {"Semanal", "Movida", "Natal", "Alinhamento"} <= {e["title"] for e in by_provider["icloud"]}
    assert {"Semanal", "Movida", "Almoço", "Folga", "Alinhamento"} <= {e["title"] for e in by_provider["microsoft"]}
    ids = [e["id"] for e in got]
    assert len(ids) == len(set(ids)) and all(e["id"].startswith(f"{e['provider']}|") for e in got)
    sample = next(e for e in by_provider["icloud"] if e["title"] == "Movida")
    assert sample["id"] == "icloud|eu@icloud.com|6B1E-HOME|WEEKLY-1.ics~20261215T130000Z"
    assert sample["recurring_event_id"] == "icloud|eu@icloud.com|6B1E-HOME|WEEKLY-1.ics"
    assert sample["calendar_id"] == "icloud|eu@icloud.com|6B1E-HOME"


def test_one_failing_account_does_not_break_the_others_when_its_password_was_revoked(world):
    connect_all(world)
    world.icloud.password = "revogada"
    world.icloud_source._calendars = None
    got = client().get("/api/agenda/events", params=RANGE)
    assert got.status_code == 200 and {e["provider"] for e in got.json()["items"]} == {"google", "microsoft"}


def test_editing_and_deleting_route_to_the_provider_in_the_event_id(world):
    connect_all(world)
    c = client()
    ref = "icloud|eu@icloud.com|6B1E-HOME|WEEKLY-1.ics~20261222T130000Z"
    patched = c.patch(f"/api/agenda/events/{ref}", json={"title": "Pelo servidor", "scope": "thisOnly"})
    assert patched.status_code == 200 and patched.json()["title"] == "Pelo servidor" and patched.json()["id"] == ref
    assert "Pelo servidor" in world.icloud.store[f"{CAL}WEEKLY-1.ics"][0]
    deleted = c.delete(f"/api/agenda/events/microsoft|{ME}|CAL1|O8", params={"scope": "thisOnly"})
    assert deleted.status_code == 200 and "O8" not in world.graph.events
    world.icloud.fail = lambda method, path: 412 if method == "PUT" else None
    conflict = c.patch(f"/api/agenda/events/{ref}", json={"title": "Outra", "scope": "thisOnly"})
    assert conflict.status_code == 409 and conflict.json()["error"] == "O evento mudou no iCloud enquanto você editava; tente de novo."


def test_creating_goes_to_the_calendar_of_the_chosen_provider_and_rsvp_answers_through_it(world):
    connect_all(world)
    c = client()
    made = c.post("/api/agenda/events", json={"title": "Novo", "start": "2026-12-09T10:00:00Z", "end": "2026-12-09T11:00:00Z",
                                              "calendar_id": f"microsoft|{ME}|CAL3"})
    assert made.status_code == 201 and made.json()["id"] == f"microsoft|{ME}|CAL3|NEW1"
    assert world.graph.calls[-1][1] == "/v1.0/me/calendars/CAL3/events"
    readonly = c.post("/api/agenda/events", json={"title": "x", "start": "2026-12-09T10:00:00Z", "end": "2026-12-09T11:00:00Z",
                                                  "calendar_id": f"microsoft|{ME}|CAL2"})
    assert readonly.status_code == 403
    answered = c.post(f"/api/agenda/events/microsoft|{ME}|CAL1|I1/rsvp", json={"choice": "accepted"})
    assert answered.status_code == 200 and answered.json()["my_status"] == "accepted"
    tentative = c.post("/api/agenda/events/icloud|eu@icloud.com|6B1E-HOME|INVITE-1.ics/rsvp", json={"choice": "declined"})
    assert tentative.json()["my_status"] == "declined" and tentative.json()["declined"] is True


def test_reminders_of_every_provider_are_merged_with_qualified_ids_and_complete_through_the_right_one(world):
    connect_all(world)
    world.icloud_source.account("eu@icloud.com")
    c = client()
    got = c.get("/api/agenda/reminders").json()
    assert got["access"] == "granted"
    assert {r["title"] for r in got["items"]} >= {"Do Google", "Pagar boleto", "Leite"}
    ids = {r["id"] for r in got["items"]}
    assert "microsoft|eu@outlook.com|L2~T4" in ids and "icloud|eu@icloud.com|8D30-TASKS~TODO-1.ics" in ids
    assert c.post("/api/agenda/reminders/complete", json={"id": "microsoft|eu@outlook.com|L2~T4"}).status_code == 200
    assert world.graph.writes()[-1][:2] == ("PATCH", "/v1.0/me/todo/lists/L2/tasks/T4")
    assert c.post("/api/agenda/reminders/complete", json={"id": "icloud|eu@icloud.com|8D30-TASKS~TODO-1.ics"}).status_code == 200
    assert "STATUS:COMPLETED" in world.icloud.store[f"{CAL.replace('6B1E-HOME', '8D30-TASKS')}TODO-1.ics"][0]


def test_a_provider_without_accounts_stays_out_of_the_reminders_and_a_failing_one_does_not_hide_the_rest(world):
    c = client()
    assert c.get("/api/agenda/reminders").json() == {"access": "granted", "items": []}
    connect_all(world)
    world.icloud.fail = lambda method, path: 500 if method == "REPORT" else None
    got = c.get("/api/agenda/reminders")
    assert got.status_code == 200 and {r["title"] for r in got.json()["items"]} >= {"Do Google", "Leite"}
    world.graph.fail = lambda method, path: 500 if "/todo/" in path else None
    google_only = c.get("/api/agenda/reminders")
    assert google_only.status_code == 200 and {r["title"] for r in google_only.json()["items"]} == {"Do Google"}
