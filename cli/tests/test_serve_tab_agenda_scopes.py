import asyncio
import json
from datetime import datetime, timezone

import pytest

from serve_tab_helpers import XorProtector, json_response, mock_http
from wisp.serve.features.agenda import google, recurrence
from wisp.serve.features.agenda.dpapi import SecretFile

WEEKLY = ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10", "EXDATE:20261207T100000Z"]


def test_rrule_is_read_as_the_macs_recurrence_with_details_flagged():
    got = recurrence.parse(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;UNTIL=20261231T235959Z"])
    assert got == {"frequency": "weekly", "interval": 2, "end": {"mode": "until", "until": "2026-12-31"}, "detail": True, "rule_count": 1}
    assert recurrence.parse(WEEKLY)["end"] == {"mode": "count", "count": 10}
    assert recurrence.parse(["EXDATE:20261207"]) is None and recurrence.parse(None) is None


def test_a_recurrence_change_keeps_the_details_only_for_the_same_frequency():
    same = recurrence.build({"frequency": "weekly", "interval": 3, "end": {"mode": "never"}}, WEEKLY, False)
    assert same == ["RRULE:FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,WE", "EXDATE:20261207T100000Z"]
    other = recurrence.build({"frequency": "daily", "interval": 1, "end": {"mode": "count", "count": 3}}, WEEKLY, False)
    assert other == ["RRULE:FREQ=DAILY;COUNT=3", "EXDATE:20261207T100000Z"]
    until = recurrence.build({"frequency": "monthly", "interval": 1, "end": {"mode": "until", "until": "2027-01-31"}}, None, True)
    assert until == ["RRULE:FREQ=MONTHLY;UNTIL=20270131"]
    assert recurrence.build({}, WEEKLY, False) == ["EXDATE:20261207T100000Z"]


def test_truncating_a_series_ends_it_just_before_the_occurrence_and_drops_the_count():
    cut = recurrence.truncate_before(WEEKLY, datetime(2026, 12, 14, 13, 0, tzinfo=timezone.utc), False)
    assert cut == ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261214T125959Z", "EXDATE:20261207T100000Z"]
    assert recurrence.truncate_before(["RRULE:FREQ=DAILY"], datetime(2026, 12, 14), True) == ["RRULE:FREQ=DAILY;UNTIL=20261213"]
    assert recurrence.with_remaining_count(["RRULE:FREQ=DAILY;COUNT=10"], 4) == ["RRULE:FREQ=DAILY;COUNT=6"]


MASTER = {"id": "m1", "summary": "Semanal", "etag": '"m"', "recurrence": ["RRULE:FREQ=WEEKLY;COUNT=6"],
          "start": {"dateTime": "2026-12-01T10:00:00-03:00"}, "end": {"dateTime": "2026-12-01T11:00:00-03:00"},
          "description": "pauta", "attendees": [{"email": "a@x.com", "responseStatus": "accepted"}]}
THIRD = {"id": "m1_20261215T130000Z", "recurringEventId": "m1", "summary": "Semanal", "etag": '"i"',
         "originalStartTime": {"dateTime": "2026-12-15T10:00:00-03:00"},
         "start": {"dateTime": "2026-12-15T10:00:00-03:00"}, "end": {"dateTime": "2026-12-15T11:00:00-03:00"}}
FIRST = {**THIRD, "id": "m1_20261201T130000Z", "originalStartTime": MASTER["start"], "start": MASTER["start"], "end": MASTER["end"]}


def account(tmp_path, handler):
    protector = XorProtector()
    made = google.GoogleAccount(mock_http(handler), SecretFile("c.bin", protector, tmp_path), SecretFile("t.bin", protector, tmp_path),
                                clock=lambda: 1000.0)
    made.save_client(google.GoogleClient.parse(json.dumps({"installed": {"client_id": "i", "client_secret": "s"}})))
    made.save_token(google.GoogleToken("acc", "ref", 9e9, "eu@exemplo.com"))
    return made


def recorder(tmp_path, items, instances=None, fail=None):
    """Fake Google: `instances` is what the series' /instances lists (default: the first occurrence), `fail(method, key)` makes a call 500."""
    calls = []
    earlier = [{**THIRD, "id": "m1_20261201T130000Z", "originalStartTime": MASTER["start"], "start": MASTER["start"], "end": MASTER["end"]}]

    def handler(request):
        path = request.url.path
        body = json.loads(request.content) if request.content else None
        key = path.split("/events/")[-1] if "/events/" in path else path
        calls.append((request.method, key, body, dict(request.url.params), request.headers.get("if-match")))
        if fail and fail(request.method, key):
            return json_response({"error": {}}, 500)
        if request.method == "GET" and path.endswith("/instances"):
            return json_response({"items": earlier if instances is None else instances})
        if request.method == "GET":
            return json_response(items[key]) if key in items else json_response({}, 404)
        if request.method == "POST" and path.endswith("/events"):
            return json_response({"id": "n1", **body})
        return json_response({**items.get(key, {"id": "x"}), **(body or {})})

    return account(tmp_path, handler), calls


def test_editing_only_this_occurrence_patches_the_instance(tmp_path):
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": MASTER})
    asyncio.run(made.update_event(THIRD["id"], {"title": "Só hoje"}, "primary", "thisOnly"))
    patches = [c for c in calls if c[0] == "PATCH"]
    assert [c[1] for c in patches] == [THIRD["id"]] and patches[0][2]["summary"] == "Só hoje"


def test_editing_all_moves_the_master_by_the_same_amount_as_the_chosen_occurrence(tmp_path):
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": MASTER})
    asyncio.run(made.update_event(THIRD["id"], {"start": "2026-12-15T11:00:00-03:00", "end": "2026-12-15T12:30:00-03:00", "all_day": False},
                                  "primary", "all"))
    patch = next(c for c in calls if c[0] == "PATCH")
    assert patch[1] == "m1" and patch[2]["start"]["dateTime"] == "2026-12-01T11:00:00-03:00"
    assert patch[2]["end"]["dateTime"] == "2026-12-01T12:30:00-03:00"


def test_this_and_following_ends_the_old_series_and_starts_a_new_one_with_the_count_that_is_left(tmp_path):
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": MASTER})
    asyncio.run(made.update_event(THIRD["id"], {"title": "Daqui pra frente"}, "primary", "thisAndFuture"))
    created = next(c for c in calls if c[0] == "POST" and c[1].endswith("events"))
    assert created[2]["summary"] == "Daqui pra frente" and created[2]["description"] == "pauta"
    assert created[2]["start"]["dateTime"] == "2026-12-15T10:00:00-03:00"
    assert created[3] == {"sendUpdates": "none", "conferenceDataVersion": "1", "supportsAttachments": "true"}
    assert created[2]["attendees"] == [{"email": "a@x.com"}]
    assert created[2]["recurrence"] == ["RRULE:FREQ=WEEKLY;COUNT=5"]  # the mocked /instances lists one occurrence before this one
    patch = next(c for c in calls if c[0] == "PATCH")
    assert patch[1] == "m1" and patch[2]["recurrence"] == ["RRULE:FREQ=WEEKLY;UNTIL=20261215T125959Z"]


def test_this_and_following_on_the_first_occurrence_is_the_whole_series(tmp_path):
    made, calls = recorder(tmp_path, {FIRST["id"]: FIRST, "m1": MASTER})
    asyncio.run(made.update_event(FIRST["id"], {"title": "Tudo"}, "primary", "thisAndFuture"))
    assert [c[:2] for c in calls if c[0] in ("PATCH", "POST")] == [("PATCH", "m1")]


def test_delete_scopes(tmp_path):
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": MASTER, FIRST["id"]: FIRST})
    asyncio.run(made.delete_event(THIRD["id"], "primary", "thisOnly"))
    assert [c[:2] for c in calls if c[0] == "DELETE"] == [("DELETE", THIRD["id"])]
    calls.clear()
    asyncio.run(made.delete_event(THIRD["id"], "primary", "all"))
    assert [c[:2] for c in calls if c[0] == "DELETE"] == [("DELETE", "m1")]
    calls.clear()
    asyncio.run(made.delete_event(THIRD["id"], "primary", "thisAndFuture"))
    assert [c for c in calls if c[0] == "DELETE"] == [] and calls[-1][2]["recurrence"] == ["RRULE:FREQ=WEEKLY;UNTIL=20261215T125959Z"]
    calls.clear()
    asyncio.run(made.delete_event(FIRST["id"], "primary", "thisAndFuture"))
    assert [c[:2] for c in calls if c[0] == "DELETE"] == [("DELETE", "m1")]


def test_the_event_form_fields_become_google_fields_and_empty_ones_clear():
    got = google.event_resource({"title": " ", "location": "", "notes": "x", "url": "https://a.b", "alarm": -900, "start": "2026-12-15T10:00:00",
                                 "end": "2026-12-15T11:00:00", "time_zone": "America/Sao_Paulo", "all_day": False})
    assert got["summary"] == "Sem título" and got["location"] is None and got["description"] == "x"
    assert got["source"] == {"url": "https://a.b", "title": "https://a.b"}
    assert got["reminders"] == {"useDefault": False, "overrides": [{"method": "popup", "minutes": 15}]}
    assert got["start"] == {"dateTime": "2026-12-15T10:00:00", "date": None, "timeZone": "America/Sao_Paulo"}
    assert google.clean(got)["start"] == {"dateTime": "2026-12-15T10:00:00", "timeZone": "America/Sao_Paulo"}
    assert google.event_resource({"alarm": None})["reminders"]["overrides"] == []
    allday = google.event_resource({"all_day": True, "start": "2026-12-15", "end": "2026-12-16"})
    assert allday["end"]["date"] == "2026-12-17" and allday["start"]["dateTime"] is None


def test_the_event_shape_reports_alarm_recurrence_and_whether_it_is_writable():
    got = google.normalize_event({**MASTER, "reminders": {"useDefault": False, "overrides": [{"minutes": 10}]}}, "eu@x.com",
                                 {"id": "cal", "writable": False})
    assert got["alarm"] == -600 and got["recurrence"]["frequency"] == "weekly" and got["writable"] is False
    assert got["calendar_id"] == "cal" and got["account"] == "eu@x.com" and got["etag"] == '"m"'
    assert google.normalize_event({"id": "b", "eventType": "birthday"}, "", {"id": "c", "writable": True})["writable"] is False


# --- splitting "this and the following" -------------------------------------------------------------------------------------

def writes(calls):
    return [(c[0], c[1]) for c in calls if c[0] in ("PATCH", "POST", "DELETE")]


def test_split_shortens_the_old_series_before_creating_the_new_one(tmp_path):
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": MASTER})
    asyncio.run(made.update_event(THIRD["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    assert writes(calls)[0] == ("PATCH", "m1") and writes(calls)[1][0] == "POST"
    assert next(c for c in calls if c[0] == "PATCH")[4] == '"m"'


def test_split_refuses_when_the_user_is_not_the_organizer_and_guests_cannot_modify(tmp_path):
    invited = {**MASTER, "organizer": {"email": "chefe@x.com", "self": False}}
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": invited})
    with pytest.raises(google.GoogleError) as caught:
        asyncio.run(made.update_event(THIRD["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    assert caught.value.code == "notOrganizer" and "organizador" in caught.value.message and writes(calls) == []
    open_to_guests = {**invited, "guestsCanModify": True}
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": open_to_guests})
    asyncio.run(made.update_event(THIRD["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    assert [w[0] for w in writes(calls)] == ["PATCH", "POST"]


def test_writable_follows_the_organizer_and_guests_can_modify():
    cal = {"id": "c", "writable": True}
    assert google.normalize_event({"id": "a", "organizer": {"self": True}}, "", cal)["writable"] is True
    assert google.normalize_event({"id": "a", "organizer": {"self": False}}, "", cal)["writable"] is False
    assert google.normalize_event({"id": "a", "organizer": {"self": False}, "guestsCanModify": True}, "", cal)["writable"] is True
    assert google.normalize_event({"id": "a"}, "", cal)["writable"] is True


def test_split_where_the_old_series_cannot_be_shortened_creates_nothing(tmp_path):
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": MASTER}, fail=lambda m, k: m == "PATCH")
    with pytest.raises(google.GoogleError):
        asyncio.run(made.update_event(THIRD["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    assert [w for w in writes(calls) if w[0] == "POST"] == [] and len(writes(calls)) == 1


def test_split_where_the_new_series_fails_puts_the_old_recurrence_back(tmp_path):
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": MASTER}, fail=lambda m, k: m == "POST")
    with pytest.raises(google.GoogleError):
        asyncio.run(made.update_event(THIRD["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    patches = [c for c in calls if c[0] == "PATCH"]
    assert len(patches) == 2 and patches[0][2]["recurrence"] == ["RRULE:FREQ=WEEKLY;UNTIL=20261215T125959Z"]
    assert patches[1][1] == "m1" and patches[1][2] == {"recurrence": MASTER["recurrence"]} and patches[1][4] == '"m"'


def test_split_keeps_the_masters_time_zone_when_the_edit_comes_as_utc_without_one(tmp_path):
    master = {**MASTER, "start": {"dateTime": "2026-12-01T10:00:00-03:00", "timeZone": "America/Sao_Paulo"},
              "end": {"dateTime": "2026-12-01T11:00:00-03:00", "timeZone": "America/Sao_Paulo"}}
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": master})
    asyncio.run(made.update_event(THIRD["id"], {"start": "2026-12-15T14:00:00Z", "end": "2026-12-15T15:00:00Z", "all_day": False},
                                  "primary", "thisAndFuture"))
    created = next(c for c in calls if c[0] == "POST")[2]
    assert created["start"]["timeZone"] == created["end"]["timeZone"] == "America/Sao_Paulo"
    assert datetime.fromisoformat(created["start"]["dateTime"].replace("Z", "+00:00")) == datetime(2026, 12, 15, 14, 0, tzinfo=timezone.utc)
    assert datetime.fromisoformat(created["end"]["dateTime"].replace("Z", "+00:00")) == datetime(2026, 12, 15, 15, 0, tzinfo=timezone.utc)
    # the old series still ends before the occurrence's own (original) start, whatever the new time is
    assert next(c for c in calls if c[0] == "PATCH")[2]["recurrence"] == ["RRULE:FREQ=WEEKLY;UNTIL=20261215T125959Z"]


def test_split_with_a_time_zone_in_the_edit_sends_it_as_is(tmp_path):
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": MASTER})
    asyncio.run(made.update_event(THIRD["id"], {"start": "2026-12-15T09:00:00", "end": "2026-12-15T10:00:00", "all_day": False,
                                                "time_zone": "Europe/Lisbon"}, "primary", "thisAndFuture"))
    created = next(c for c in calls if c[0] == "POST")[2]
    assert created["start"] == {"dateTime": "2026-12-15T09:00:00", "timeZone": "Europe/Lisbon"}
    assert created["end"] == {"dateTime": "2026-12-15T10:00:00", "timeZone": "Europe/Lisbon"}


def test_split_copies_the_whole_series_without_the_fields_google_owns(tmp_path):
    rich = {**MASTER, "iCalUID": "u", "htmlLink": "h", "created": "c", "updated": "u", "sequence": 3, "hangoutLink": "https://meet.google.com/abc",
            "creator": {"email": "eu@x.com"}, "organizer": {"email": "eu@x.com", "self": True}, "colorId": "7",
            "conferenceData": {"conferenceId": "abc", "conferenceSolution": {"name": "Meet"},
                               "entryPoints": [{"entryPointType": "video", "uri": "https://meet.google.com/abc"}]},
            "attachments": [{"fileUrl": "https://drive/x", "title": "x"}], "extendedProperties": {"private": {"k": "v"}},
            "guestsCanInviteOthers": False, "guestsCanModify": True, "guestsCanSeeOtherGuests": False,
            "attendees": [{"email": "a@x.com", "displayName": "A", "optional": True, "responseStatus": "accepted", "self": False}]}
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": rich})
    asyncio.run(made.update_event(THIRD["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    created = next(c for c in calls if c[0] == "POST")
    body, params = created[2], created[3]
    assert params["conferenceDataVersion"] == "1" and params["supportsAttachments"] == "true"
    assert body["conferenceData"]["entryPoints"][0]["uri"] == "https://meet.google.com/abc" and "createRequest" not in body["conferenceData"]
    assert body["colorId"] == "7" and body["attachments"] == rich["attachments"] and body["extendedProperties"] == {"private": {"k": "v"}}
    assert (body["guestsCanInviteOthers"], body["guestsCanModify"], body["guestsCanSeeOtherGuests"]) == (False, True, False)
    assert body["attendees"] == [{"email": "a@x.com", "displayName": "A", "optional": True}]
    for server in ("id", "iCalUID", "etag", "htmlLink", "created", "updated", "sequence", "hangoutLink", "creator", "organizer"):
        assert server not in body
    assert body["summary"] == "Novo" and body["description"] == "pauta"


def moved(original, start, end):
    return {**THIRD, "originalStartTime": {"dateTime": original}, "start": {"dateTime": start}, "end": {"dateTime": end}}


def test_split_of_an_already_moved_instance_cuts_at_its_original_start(tmp_path):
    shifted = moved("2026-12-15T10:00:00-03:00", "2026-12-15T16:00:00-03:00", "2026-12-15T17:00:00-03:00")
    made, calls = recorder(tmp_path, {shifted["id"]: shifted, "m1": MASTER})
    asyncio.run(made.update_event(shifted["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    assert next(c for c in calls if c[0] == "PATCH")[2]["recurrence"] == ["RRULE:FREQ=WEEKLY;UNTIL=20261215T125959Z"]
    assert next(c for c in calls if c[0] == "POST")[2]["start"]["dateTime"] == "2026-12-15T16:00:00-03:00"


def test_delete_this_and_following_of_a_moved_instance_cuts_at_its_original_start(tmp_path):
    shifted = moved("2026-12-15T10:00:00-03:00", "2026-12-15T16:00:00-03:00", "2026-12-15T17:00:00-03:00")
    made, calls = recorder(tmp_path, {shifted["id"]: shifted, "m1": MASTER})
    asyncio.run(made.delete_event(shifted["id"], "primary", "thisAndFuture"))
    assert calls[-1][0] == "PATCH" and calls[-1][2]["recurrence"] == ["RRULE:FREQ=WEEKLY;UNTIL=20261215T125959Z"]


def test_count_counts_the_excluded_occurrences_before_the_cut(tmp_path):
    # weekly from Dec 1: Dec 8 is an EXDATE (Google does not list it as an instance), so before the 15th there were 2 occurrences
    master = {**MASTER, "recurrence": ["RRULE:FREQ=WEEKLY;COUNT=6", "EXDATE:20261208T130000Z"]}
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": master})
    asyncio.run(made.update_event(THIRD["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    created = next(c for c in calls if c[0] == "POST")[2]
    assert created["recurrence"][0] == "RRULE:FREQ=WEEKLY;COUNT=4"
    asked = next(c for c in calls if c[0] == "GET" and c[1].endswith("/instances"))
    assert asked[3]["showDeleted"] == "true"


def test_count_does_not_count_a_cancelled_instance_twice(tmp_path):
    master = {**MASTER, "recurrence": ["RRULE:FREQ=WEEKLY;COUNT=6", "EXDATE:20261208T130000Z"]}
    listed = [{**THIRD, "id": "m1_a", "originalStartTime": MASTER["start"], "start": MASTER["start"]},
              {**THIRD, "id": "m1_b", "status": "cancelled", "originalStartTime": {"dateTime": "2026-12-08T10:00:00-03:00"},
               "start": {"dateTime": "2026-12-08T10:00:00-03:00"}}]
    made, calls = recorder(tmp_path, {THIRD["id"]: THIRD, "m1": master}, instances=listed)
    asyncio.run(made.update_event(THIRD["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    assert next(c for c in calls if c[0] == "POST")[2]["recurrence"][0] == "RRULE:FREQ=WEEKLY;COUNT=4"


def test_split_of_an_all_day_series_stays_date_only(tmp_path):
    master = {"id": "m2", "summary": "Dia", "etag": '"m2"', "recurrence": ["RRULE:FREQ=WEEKLY;COUNT=6"],
              "start": {"date": "2026-12-01"}, "end": {"date": "2026-12-02"}}
    third = {"id": "m2_20261215", "recurringEventId": "m2", "originalStartTime": {"date": "2026-12-15"},
             "start": {"date": "2026-12-15"}, "end": {"date": "2026-12-16"}}
    listed = [{**third, "id": "m2_a", "originalStartTime": {"date": "2026-12-01"}}, {**third, "id": "m2_b", "originalStartTime": {"date": "2026-12-08"}}]
    made, calls = recorder(tmp_path, {third["id"]: third, "m2": master}, instances=listed)
    asyncio.run(made.update_event(third["id"], {"title": "Novo"}, "primary", "thisAndFuture"))
    created = next(c for c in calls if c[0] == "POST")[2]
    assert created["start"] == {"date": "2026-12-15"} and created["end"] == {"date": "2026-12-16"}
    assert created["recurrence"] == ["RRULE:FREQ=WEEKLY;COUNT=4"]
    assert next(c for c in calls if c[0] == "PATCH")[2]["recurrence"] == ["RRULE:FREQ=WEEKLY;UNTIL=20261214"]
