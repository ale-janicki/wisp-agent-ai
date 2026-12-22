import asyncio
import json
from datetime import date, datetime, timezone
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from serve_graph_fake import ME, ZONE, FakeGraph
from serve_tab_helpers import XorProtector, mock_http
from wisp.serve.features.agenda import graph_recurrence as gr
from wisp.serve.features.agenda import msgraph, oauth
from wisp.serve.features.agenda.dpapi import SecretFile
from wisp.serve.features.agenda.microsoft_source import MicrosoftSource
from wisp.serve.features.agenda.providers import Ref

CLIENT_ID = "11111111-2222-3333-4444-555555555555"
START, END = datetime(2026, 12, 1, tzinfo=timezone.utc), datetime(2027, 1, 1, tzinfo=timezone.utc)


def run(coro):
    return asyncio.run(coro)


def make(tmp_path, fake=None, expires=9e9, refresh="refresh-1"):
    fake = fake or FakeGraph()
    protector = XorProtector()
    source = MicrosoftSource(mock_http(fake), SecretFile("ms-client.bin", protector, tmp_path), protector, tmp_path, clock=lambda: 1000.0,
                             opener=lambda url: None, port=lambda: 0)
    source.save_client(msgraph.MicrosoftClient.parse(CLIENT_ID))
    source._store(msgraph.MicrosoftToken("access-1", refresh, expires, ME))
    return source, fake


def calendar(source, key="CAL1"):
    return next(c for c in run(source.calendars()) if c["id"] == key)


def events(source, key="CAL1"):
    return run(source.list_events(ME, calendar(source, key), START, END))


def ref(event_id, key="CAL1"):
    return Ref("microsoft", ME, key, event_id)


# --- recurrence mapper -------------------------------------------------------------------------------------------------

PATTERNS = [
    ({"type": "daily", "interval": 1}, {"type": "noEnd"}, "RRULE:FREQ=DAILY"),
    ({"type": "daily", "interval": 3}, {"type": "numbered", "numberOfOccurrences": 5}, "RRULE:FREQ=DAILY;INTERVAL=3;COUNT=5"),
    ({"type": "weekly", "interval": 2, "daysOfWeek": ["monday", "wednesday"], "firstDayOfWeek": "sunday"}, {"type": "endDate", "endDate": "2027-03-31"},
     "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270331"),
    ({"type": "weekly", "interval": 1, "daysOfWeek": ["friday"], "firstDayOfWeek": "monday"}, {"type": "noEnd"}, "RRULE:FREQ=WEEKLY;BYDAY=FR;WKST=MO"),
    ({"type": "absoluteMonthly", "interval": 1, "dayOfMonth": 15}, {"type": "noEnd"}, "RRULE:FREQ=MONTHLY;BYMONTHDAY=15"),
    ({"type": "relativeMonthly", "interval": 1, "daysOfWeek": ["tuesday"], "index": "second"}, {"type": "noEnd"}, "RRULE:FREQ=MONTHLY;BYDAY=2TU"),
    ({"type": "relativeMonthly", "interval": 1, "daysOfWeek": ["friday"], "index": "last"}, {"type": "noEnd"}, "RRULE:FREQ=MONTHLY;BYDAY=-1FR"),
    ({"type": "absoluteYearly", "interval": 1, "dayOfMonth": 25, "month": 12}, {"type": "noEnd"}, "RRULE:FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=25"),
    ({"type": "relativeYearly", "interval": 1, "daysOfWeek": ["thursday"], "index": "fourth", "month": 11}, {"type": "noEnd"},
     "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=4TH"),
]


@pytest.mark.parametrize("pattern,window,rule", PATTERNS)
def test_graph_recurrence_maps_to_an_rrule_and_back(pattern, window, rule):
    start = date(2026, 12, 1)
    graph = {"pattern": pattern, "range": {"startDate": "2026-12-01", "endDate": "0001-01-01", **window}}
    assert gr.to_rule(graph) == rule
    back = gr.to_graph(rule, start)
    assert gr.to_rule(back) == rule
    assert back["pattern"]["type"] == pattern["type"] and back["range"]["type"] == window["type"]


def test_a_single_event_has_no_rule_and_a_weekly_rule_without_days_uses_the_start_weekday():
    assert gr.to_rule(None) is None and gr.to_rule({"pattern": {"type": "nonsense"}, "range": {}}) is None
    made = gr.to_graph("RRULE:FREQ=WEEKLY;COUNT=3", date(2026, 12, 1))
    assert made["pattern"]["daysOfWeek"] == ["tuesday"] and made["range"]["numberOfOccurrences"] == 3
    assert gr.to_graph("RRULE:FREQ=MONTHLY", date(2026, 12, 9))["pattern"] == {"interval": 1, "type": "absoluteMonthly", "dayOfMonth": 9}
    ui_until = gr.to_graph("RRULE:FREQ=DAILY;UNTIL=20261231T235959Z", date(2026, 12, 1))
    assert ui_until["range"] == {"startDate": "2026-12-01", "type": "endDate", "endDate": "2026-12-31"}


def test_rules_graph_cannot_say_are_refused():
    for rule in ("RRULE:FREQ=YEARLY;BYWEEKNO=20", "RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15", "RRULE:FREQ=HOURLY", "RRULE:FREQ=WEEKLY;BYDAY=2MO"):
        with pytest.raises(gr.MappingError):
            gr.to_graph(rule, date(2026, 12, 1))


def test_ending_and_restarting_a_series():
    series = {"pattern": {"type": "daily", "interval": 1}, "range": {"type": "numbered", "startDate": "2026-12-01", "numberOfOccurrences": 9, "endDate": "0001-01-01"}}
    assert gr.ending_before(series, date(2026, 12, 5))["range"] == {"type": "endDate", "startDate": "2026-12-01", "endDate": "2026-12-04"}
    assert gr.starting_on(series, date(2026, 12, 5), 5)["range"]["numberOfOccurrences"] == 5
    assert gr.starting_on(series, date(2026, 12, 5))["range"]["startDate"] == "2026-12-05"


# --- login and tokens --------------------------------------------------------------------------------------------------

def test_the_login_url_asks_for_the_scopes_with_pkce_and_a_localhost_redirect():
    url = msgraph.authorization_url(CLIENT_ID, "http://localhost:50123/callback", "st", "chal")
    query = parse_qs(urlsplit(url).query)
    assert url.startswith("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?")
    assert query["scope"] == ["offline_access Calendars.ReadWrite Tasks.ReadWrite User.Read"]
    assert query["code_challenge_method"] == ["S256"] and query["redirect_uri"] == ["http://localhost:50123/callback"]
    assert query["client_id"] == [CLIENT_ID] and "client_secret" not in query


@pytest.mark.parametrize("text,reason", [("", "empty"), ("not-a-guid", "format"), ("{}", "empty"), ("{bad", "format")])
def test_the_azure_client_id_is_validated(text, reason):
    with pytest.raises(msgraph.ClientParseError) as refused:
        msgraph.MicrosoftClient.parse(text)
    assert refused.value.reason == reason
    assert msgraph.MicrosoftClient.parse(f" {CLIENT_ID.upper()} ").client_id == CLIENT_ID
    assert msgraph.MicrosoftClient.parse('{"client_id": "%s"}' % CLIENT_ID).client_id == CLIENT_ID


def test_a_stale_access_token_is_refreshed_without_a_secret_and_the_new_refresh_token_is_kept(tmp_path):
    source, fake = make(tmp_path, expires=1030.0)  # clock 1000 + 60 s skew: already stale
    run(source.calendars())
    (fields,) = fake.token_calls
    assert fields == {"client_id": [CLIENT_ID], "grant_type": ["refresh_token"], "refresh_token": ["refresh-1"],
                      "scope": ["offline_access Calendars.ReadWrite Tasks.ReadWrite User.Read"]}
    token = source.account(ME).token()
    assert (token.access_token, token.refresh_token) == ("access-2", "refresh-2")
    assert b"refresh-2" not in next(tmp_path.glob("microsoft-token*.bin")).read_bytes()


def test_a_401_forces_one_refresh_and_a_retry(tmp_path):
    source, fake = make(tmp_path)
    fake.token = "rotated-on-server"  # the stored access token is no longer accepted
    assert [c["title"] for c in run(source.calendars())] == ["Calendário", "Feriados", "Time"]
    assert len(fake.token_calls) == 1


def test_a_revoked_login_shows_reconnect_and_keeps_the_account_for_the_next_login(tmp_path):
    source, fake = make(tmp_path, expires=0.0, refresh="revoked")
    assert run(source.calendars()) == []
    state = source.accounts()
    assert state[0]["state"] == "reconnect" and "reconecte" in state[0]["message"].lower()
    assert list(source.accounts_by_email()) == [ME]


def test_sign_in_exchanges_the_code_reads_the_address_from_me_and_stores_the_token_encrypted(tmp_path):
    fake = FakeGraph()
    protector = XorProtector()
    source = MicrosoftSource(mock_http(fake), SecretFile("c.bin", protector, tmp_path), protector, tmp_path, clock=lambda: 1000.0)
    source.save_client(msgraph.MicrosoftClient.parse(CLIENT_ID))
    verifier = oauth.make_verifier()
    token = run(source._account_for("microsoft-token-new.bin").sign_in("THE-CODE", verifier, "http://localhost:5/callback"))
    assert token.email == ME
    (fields,) = fake.token_calls
    assert fields["code"] == ["THE-CODE"] and fields["code_verifier"] == [verifier] and fields["redirect_uri"] == ["http://localhost:5/callback"]
    assert "client_secret" not in fields
    assert b"refresh-1" not in (tmp_path / "microsoft-token-new.bin").read_bytes()


def test_without_dpapi_no_client_can_be_saved(tmp_path):
    source = MicrosoftSource(mock_http(FakeGraph()), SecretFile("c", None), None, tmp_path)
    assert source.storage_available is False and source.status()["storage"] is False


# --- calendars and events ----------------------------------------------------------------------------------------------

def test_calendars_carry_colour_edit_rights_and_the_default_flag(tmp_path):
    source, _ = make(tmp_path)
    assert [(c["id"], c["title"], c["color"], c["writable"], c["primary"]) for c in run(source.calendars())] == [
        ("CAL1", "Calendário", "#0F6CBD", True, True), ("CAL2", "Feriados", "#00AA55", False, False), ("CAL3", "Time", "#F4A261", True, False)]


def test_events_are_paged_in_utc_and_normalized(tmp_path):
    source, fake = make(tmp_path)
    got = events(source)
    view = [c for c in fake.calls if c[1].endswith("/calendarView")]
    assert len(view) == 2 and view[0][2]["startDateTime"] == "2026-12-01T00:00:00Z" and view[1][2]["$skip"] == "4"
    assert 'outlook.timezone="UTC"' in view[0][3]["prefer"] and view[0][3]["authorization"] == "Bearer access-1"
    assert len(got) == 8
    lunch = next(e for e in got if e["title"] == "Almoço")
    assert (lunch["start"], lunch["end"], lunch["all_day"], lunch["location"]) == ("2026-12-10T15:00:00+00:00", "2026-12-10T16:00:00+00:00", False, "Centro")
    assert lunch["busy"] is False and lunch["alarm"] is None and lunch["recurring"] is False and lunch["writable"] is True
    assert lunch["meeting"] == {"provider": "Microsoft Teams", "url": "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc"}
    assert lunch["etag"] == 'W/"s1"' and lunch["html_link"].endswith("/E1") and lunch["time_zone"] == "America/Sao_Paulo"
    weekly = [e for e in got if e["title"] in ("Semanal", "Movida")]
    assert [e["start"] for e in weekly][0] == "2026-12-01T13:00:00+00:00" and all(e["recurring"] and e["recurring_event_id"] == "M1" for e in weekly)
    assert weekly[0]["alarm"] == -900 and weekly[0]["id"] == "O1" and weekly[0]["calendar_id"] == "CAL1"


def test_an_all_day_event_keeps_its_calendar_days(tmp_path):
    source, _ = make(tmp_path)
    folga = next(e for e in events(source) if e["title"] == "Folga")
    assert (folga["all_day"], folga["start"], folga["end"], folga["time_zone"], folga["busy"]) == (True, "2026-12-24", "2026-12-25", None, True)


def test_a_guest_event_is_read_only_and_answerable_with_the_own_status(tmp_path):
    source, _ = make(tmp_path)
    invite = next(e for e in events(source) if e["title"] == "Alinhamento")
    assert invite["writable"] is False and invite["can_respond"] is True and invite["my_status"] == "needsAction"
    assert [(a["email"], a["status"], a["organizer"], a["me"]) for a in invite["attendees"]] == [
        ("chefe@empresa.com", "accepted", True, False), (ME, "needsAction", False, True)]
    own = next(e for e in events(source) if e["title"] == "Semanal")
    assert own["can_respond"] is False and own["writable"] is True


def test_reading_one_occurrence_brings_the_series_rule_along(tmp_path):
    source, _ = make(tmp_path)
    got = run(source.get_event(ref("O22")))
    assert got["recurrence"] == {"frequency": "weekly", "interval": 1, "end": {"mode": "count", "count": 6}, "detail": True, "rule_count": 1}


def test_create_posts_subject_zone_alarm_and_the_mapped_recurrence(tmp_path):
    source, fake = make(tmp_path)
    body = {"title": "Dentista", "start": "2026-12-07T09:00:00", "end": "2026-12-07T10:00:00", "all_day": False, "time_zone": "America/Sao_Paulo",
            "location": "Centro", "alarm": -600, "notes": "levar exame",
            "recurrence": {"frequency": "weekly", "interval": 2, "end": {"mode": "count", "count": 4}}}
    made = run(source.create_event(ME, "CAL1", body))
    (verb, path, _, headers, sent) = fake.writes()[0]
    assert path == "/v1.0/me/calendars/CAL1/events"
    assert sent["subject"] == "Dentista" and sent["start"] == {"dateTime": "2026-12-07T09:00:00", "timeZone": "America/Sao_Paulo"}
    assert sent["end"] == {"dateTime": "2026-12-07T10:00:00", "timeZone": "America/Sao_Paulo"} and sent["isAllDay"] is False
    assert (sent["isReminderOn"], sent["reminderMinutesBeforeStart"]) == (True, 10) and sent["location"] == {"displayName": "Centro"}
    assert sent["body"] == {"contentType": "text", "content": "levar exame"}
    assert sent["recurrence"] == {"pattern": {"interval": 2, "type": "weekly", "daysOfWeek": ["monday"], "firstDayOfWeek": "sunday"},
                                  "range": {"startDate": "2026-12-07", "type": "numbered", "numberOfOccurrences": 4, "endDate": "0001-01-01"}}
    assert made["id"] == "NEW1" and made["calendar_id"] == "CAL1" and made["recurring"] is True


def test_create_an_all_day_event_and_an_instant_without_a_zone(tmp_path):
    source, fake = make(tmp_path)
    run(source.create_event(ME, "CAL1", {"title": "Folga", "start": "2026-12-24", "end": "2026-12-26", "all_day": True}))
    run(source.create_event(ME, "CAL1", {"title": "Call", "start": "2026-12-08T13:00:00.000Z", "end": "2026-12-08T14:00:00.000Z", "all_day": False}))
    first, second = fake.writes()[0][4], fake.writes()[1][4]
    assert first["isAllDay"] is True and first["start"]["dateTime"] == "2026-12-24T00:00:00" and first["end"]["dateTime"] == "2026-12-27T00:00:00"
    assert second["start"] == {"dateTime": "2026-12-08T13:00:00", "timeZone": "UTC"} and "recurrence" not in second


def test_a_read_only_calendar_refuses_to_create(tmp_path):
    source, fake = make(tmp_path)
    with pytest.raises(msgraph.MicrosoftError) as refused:
        run(source.create_event(ME, "CAL2", {"title": "x", "start": "2026-12-05T10:00:00Z", "end": "2026-12-05T11:00:00Z"}))
    assert refused.value.code == "forbidden" and fake.writes() == []


def test_editing_only_this_occurrence_patches_the_occurrence_with_its_etag(tmp_path):
    source, fake = make(tmp_path)
    got = run(source.update_event(ref("O22"), {"title": "So hoje", "start": "2026-12-22T14:00:00-03:00", "end": "2026-12-22T15:00:00-03:00"},
                                  "thisOnly"))
    (verb, path, _, headers, sent), = fake.writes()
    assert (verb, path, headers["if-match"]) == ("PATCH", "/v1.0/me/events/O22", 'W/"o22"')
    assert sent["subject"] == "So hoje" and sent["start"] == {"dateTime": "2026-12-22T14:00:00", "timeZone": ZONE} and "recurrence" not in sent
    assert got["title"] == "So hoje"


def test_editing_every_occurrence_patches_the_master_shifted_by_what_the_chosen_one_moved(tmp_path):
    source, fake = make(tmp_path)
    run(source.update_event(ref("O22"), {"start": "2026-12-22T11:00:00-03:00", "end": "2026-12-22T12:30:00-03:00"}, "all"))
    (verb, path, _, headers, sent), = fake.writes()
    assert path == "/v1.0/me/events/M1" and headers["if-match"] == 'W/"m1etag"'
    assert sent["start"] == {"dateTime": "2026-12-01T11:00:00", "timeZone": ZONE} and sent["end"] == {"dateTime": "2026-12-01T12:30:00", "timeZone": ZONE}
    assert sent["recurrence"]["range"]["startDate"] == "2026-12-01" and sent["recurrence"]["range"]["numberOfOccurrences"] == 6


def test_changing_the_repeat_rule_keeps_the_days_of_the_same_frequency(tmp_path):
    source, fake = make(tmp_path)
    run(source.update_event(ref("O22"), {"recurrence": {"frequency": "weekly", "interval": 2, "end": {"mode": "never"}}}, "all"))
    sent = fake.writes()[0][4]
    assert sent["recurrence"]["pattern"]["interval"] == 2 and sent["recurrence"]["pattern"]["daysOfWeek"] == ["tuesday"]
    assert sent["recurrence"]["range"]["type"] == "noEnd" and sent["recurrence"]["range"]["startDate"] == "2026-12-01"


def test_this_and_following_shortens_the_old_series_first_then_creates_a_new_one_with_the_remaining_count(tmp_path):
    source, fake = make(tmp_path)
    got = run(source.update_event(ref("O22"), {"title": "Daqui pra frente"}, "thisAndFuture"))
    first, second = fake.writes()
    assert (first[0], first[1], first[3]["if-match"]) == ("PATCH", "/v1.0/me/events/M1", 'W/"m1etag"')
    assert first[4]["recurrence"]["range"] == {"type": "endDate", "startDate": "2026-12-01", "endDate": "2026-12-21", "recurrenceTimeZone": ZONE}
    assert (second[0], second[1]) == ("POST", "/v1.0/me/calendars/CAL1/events")
    fresh = second[4]
    # 6 occurrences, 3 before the 22nd (1, 8 and 15 Dec): 3 are left
    assert fresh["recurrence"]["range"]["numberOfOccurrences"] == 3 and fresh["recurrence"]["range"]["startDate"] == "2026-12-22"
    assert fresh["subject"] == "Daqui pra frente" and fresh["start"] == {"dateTime": "2026-12-22T10:00:00", "timeZone": ZONE}
    assert fresh["attendees"] == [{"emailAddress": {"name": "Ana", "address": "ana@empresa.com"}, "type": "required"}]
    assert fresh["body"] == {"contentType": "html", "content": "<p>pauta</p>"} and fresh["location"] == {"displayName": "Sala 3"}
    assert not {"id", "@odata.etag", "iCalUId", "type", "organizer", "webLink", "changeKey", "seriesMasterId"} & set(fresh)
    assert got["id"] == "NEW1" and got["recurring"] is True


def test_the_split_puts_the_old_series_back_when_the_new_one_cannot_be_created(tmp_path):
    source, fake = make(tmp_path)
    fake.fail = lambda method, path: 500 if method == "POST" and path.endswith("/events") else None
    with pytest.raises(msgraph.MicrosoftError):
        run(source.update_event(ref("O22"), {"title": "Falha"}, "thisAndFuture"))
    patches = [w for w in fake.writes() if w[0] == "PATCH"]
    assert [p[4]["recurrence"]["range"]["type"] for p in patches] == ["endDate", "numbered"]
    assert fake.events["M1"]["recurrence"]["range"]["numberOfOccurrences"] == 6


def test_the_split_of_a_series_someone_else_organized_is_refused_before_anything_is_written(tmp_path):
    source, fake = make(tmp_path)
    fake.events["M1"]["isOrganizer"] = False
    with pytest.raises(msgraph.MicrosoftError) as refused:
        run(source.update_event(ref("O22"), {"title": "X"}, "thisAndFuture"))
    assert refused.value.code == "notOrganizer" and fake.writes() == []


def test_this_and_following_on_the_first_occurrence_is_the_same_as_every_occurrence(tmp_path):
    source, fake = make(tmp_path)
    run(source.update_event(ref("O1"), {"title": "Tudo"}, "thisAndFuture"))
    (verb, path, *_), = fake.writes()
    assert (verb, path) == ("PATCH", "/v1.0/me/events/M1")


def test_moving_an_event_to_another_calendar_is_refused_not_ignored(tmp_path):
    source, fake = make(tmp_path)
    with pytest.raises(msgraph.MicrosoftError) as refused:
        run(source.update_event(ref("E1"), {"calendar_id": "CAL3"}, "thisOnly"))
    assert refused.value.code == "cannotMove" and fake.writes() == []


def test_a_change_made_elsewhere_in_the_meantime_is_a_conflict(tmp_path):
    source, fake = make(tmp_path)
    fake.events["O22"]["@odata.etag"] = 'W/"other"'
    fake.fail = lambda method, path: 412 if method == "PATCH" else None
    with pytest.raises(msgraph.MicrosoftError) as conflict:
        run(source.update_event(ref("O22"), {"title": "X"}, "thisOnly"))
    assert conflict.value.code == "changed"


def test_delete_scopes(tmp_path):
    source, fake = make(tmp_path)
    run(source.delete_event(ref("O8"), "thisOnly", None))
    assert "O8" not in fake.events and "M1" in fake.events
    run(source.delete_event(ref("O22"), "thisAndFuture", None))
    assert fake.events["M1"]["recurrence"]["range"]["endDate"] == "2026-12-21" and fake.events["M1"]["recurrence"]["range"]["type"] == "endDate"
    run(source.delete_event(ref("O15"), "all", None))
    assert "M1" not in fake.events
    run(source.delete_event(ref("E1"), "thisOnly", None))
    assert "E1" not in fake.events


def test_deleting_this_and_following_from_the_first_occurrence_removes_the_series(tmp_path):
    source, fake = make(tmp_path)
    run(source.delete_event(ref("O1"), "thisAndFuture", None))
    assert "M1" not in fake.events


def test_answering_an_invitation_uses_the_action_endpoint_and_the_organizer_cannot_answer(tmp_path):
    source, fake = make(tmp_path)
    got = run(source.respond(ref("I1"), "tentative"))
    action = [c for c in fake.calls if c[0] == "POST"][0]
    assert action[1] == "/v1.0/me/events/I1/tentativelyAccept" and action[4] == {"comment": "", "sendResponse": True}
    assert got["my_status"] == "tentative" and got["declined"] is False
    with pytest.raises(msgraph.MicrosoftError) as organizer:
        run(source.respond(ref("M1"), "accepted"))
    assert organizer.value.code == "notInvitee"


def test_reminders_are_open_to_do_tasks_due_today_or_earlier_and_complete_patches_the_status(tmp_path):
    source, fake = make(tmp_path)
    account = source.account(ME)
    got = run(account.reminders(today=date(2026, 12, 15)))
    assert got == [{"account": ME, "id": "L1~T1", "title": "Pagar boleto", "due": "2026-12-14T00:00:00Z", "list": "Tarefas"},
                   {"account": ME, "id": "L2~T4", "title": "Leite", "due": "2026-12-15T00:00:00Z", "list": "Mercado"}]
    assert any(c[2].get("$filter") == "status ne 'completed'" for c in fake.calls)
    run(source.complete_reminder(ME, "L1~T1"))
    assert fake.writes()[0][:2] == ("PATCH", "/v1.0/me/todo/lists/L1/tasks/T1") and fake.writes()[0][4] == {"status": "completed"}


def test_a_task_with_an_unreadable_due_date_is_skipped_not_a_server_error(tmp_path):
    import serve_graph_fake as served

    source, fake = make(tmp_path)
    served.TASKS["L2"]["value"].append({"id": "T9", "title": "Quebrada", "status": "notStarted", "dueDateTime": {"dateTime": "amanhã", "timeZone": "UTC"}})
    try:
        got = run(source.account(ME).reminders(today=date(2026, 12, 15)))
    finally:
        served.TASKS["L2"]["value"].pop()
    assert [r["id"] for r in got] == ["L1~T1", "L2~T4"]


def test_a_next_page_link_to_another_host_is_never_followed_with_the_token(tmp_path):
    hosts = []

    class Redirecting(FakeGraph):
        def calendar_view(self, route, query):
            page = json.loads(super().calendar_view(route, query).content)
            return httpx.Response(200, json={**page, "@odata.nextLink": "https://elsewhere.test/page2"})

        def __call__(self, request):
            hosts.append(request.url.host)
            return super().__call__(request)

    source, fake = make(tmp_path, Redirecting())
    with pytest.raises(msgraph.MicrosoftError) as refused:
        events(source)
    assert refused.value.code == "malformed" and "elsewhere.test" not in hosts
    assert msgraph.is_graph_url("https://graph.microsoft.com/v1.0/me/events?$skip=4")
    assert not msgraph.is_graph_url("http://graph.microsoft.com/v1.0/x") and not msgraph.is_graph_url("https://graph.microsoft.com.elsewhere.test/v1.0")


def test_reminders_without_the_tasks_permission_ask_to_reconnect(tmp_path):
    source, fake = make(tmp_path)
    fake.fail = lambda method, path: 403 if "/todo/" in path else None
    assert run(source.reminders()) == {"access": "denied", "items": []}


def test_http_failures_map_to_messages_that_never_carry_the_token(tmp_path):
    source, fake = make(tmp_path)
    for status, code in ((403, "forbidden"), (404, "notFound"), (429, "rateLimited"), (500, "http")):
        fake.fail = lambda method, path, s=status: s if path.endswith("/calendarView") else None
        with pytest.raises(msgraph.MicrosoftError) as failed:
            events(source)
        assert failed.value.code == code and "access-1" not in failed.value.message


@pytest.mark.parametrize("name,expected", [
    ("SA Eastern Standard Time", "America/Cayenne"), ("US Eastern Standard Time", "America/Indianapolis"),
    ("Pacific Standard Time (Mexico)", "America/Tijuana"), ("New Zealand Standard Time", "Pacific/Auckland"),
    ("Korea Standard Time", "Asia/Seoul"), ("Israel Standard Time", "Asia/Jerusalem"), ("Egypt Standard Time", "Africa/Cairo"),
    ("Romance Standard Time", "Europe/Paris"), ("Romance Standard Time ", "Europe/Paris"), ("UTC", "UTC")])
def test_every_windows_zone_graph_may_name_maps_to_a_real_iana_zone(name, expected):
    assert msgraph.iana(name) == expected and msgraph.series.zone(expected) is not None


def test_every_zone_in_the_table_exists_in_the_zone_database():
    assert [n for n, z in msgraph.WINDOWS_ZONES.items() if msgraph.series.zone(z) is None] == []


def test_an_unknown_zone_is_read_as_the_machines_own_not_utc():
    wall = {"dateTime": "2026-12-01T13:00:00.0000000", "timeZone": "Nonexistent Standard Time"}
    assert msgraph.parse_block(wall) == datetime(2026, 12, 1, 13).astimezone()
    assert msgraph.parse_block({**wall, "timeZone": "UTC"}).utcoffset().total_seconds() == 0


def test_graph_time_zone_names_are_understood_both_ways():
    assert msgraph.iana("E. South America Standard Time") == "America/Sao_Paulo" and msgraph.iana("Europe/Paris") == "Europe/Paris"
    assert msgraph.iana("Nonexistent Standard Time") is None
    assert msgraph.parse_block({"dateTime": "2026-12-01T13:00:00.0000000", "timeZone": "UTC"}).isoformat() == "2026-12-01T13:00:00+00:00"
    assert msgraph.graph_time(datetime(2026, 12, 1, 13, tzinfo=timezone.utc), None) == {"dateTime": "2026-12-01T13:00:00", "timeZone": "UTC"}
    assert msgraph.graph_time(datetime(2026, 12, 1, 13, tzinfo=timezone.utc), ZONE) == {"dateTime": "2026-12-01T10:00:00", "timeZone": ZONE}
