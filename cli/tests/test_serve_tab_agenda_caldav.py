import asyncio
from datetime import date, datetime, timezone

import httpx
import icalendar
import pytest

from serve_caldav_fake import CAL, HOME, TASKS, WORK, WEEKLY, FakeICloud
from serve_tab_helpers import XorProtector, mock_http
from wisp.serve.features.agenda import caldav, series
from wisp.serve.features.agenda.icloud_source import ICloudSource
from wisp.serve.features.agenda.providers import Ref

START, END = datetime(2026, 12, 1, tzinfo=timezone.utc), datetime(2027, 1, 1, tzinfo=timezone.utc)
EMAIL = "eu@icloud.com"
WEEKLY_URL = f"{CAL}WEEKLY-1.ics"


def run(coro):
    return asyncio.run(coro)


def make(tmp_path, fake=None):
    fake = fake or FakeICloud()
    source = ICloudSource(mock_http(fake), XorProtector(), tmp_path, clock=lambda: 1000.0)
    run(source.sign_in("EU@iCloud.com", fake.password))
    return source, fake


def home_calendar(source):
    return next(c for c in run(source.calendars()) if c["id"] == "6B1E-HOME")


def events(source, calendar="6B1E-HOME"):
    cal = next(c for c in run(source.calendars()) if c["id"] == calendar)
    return run(source.list_events(EMAIL, cal, START, END))


def by_title(items):
    return {e["title"]: e for e in items}


def ref(event_id, calendar="6B1E-HOME"):
    return Ref("icloud", EMAIL, calendar, event_id)


def stored(fake, url):
    return icalendar.Calendar.from_ical(fake.store[url][0])


def components(fake, url):
    return [c for c in stored(fake, url).subcomponents if c.name == "VEVENT"]


def test_sign_in_discovers_principal_and_home_and_keeps_the_password_only_encrypted(tmp_path):
    source, fake = make(tmp_path)
    files = list(tmp_path.glob("icloud-account*.bin"))
    assert len(files) == 1
    assert fake.password.encode() not in files[0].read_bytes() and b"eu@icloud.com" not in files[0].read_bytes()
    account = source.account(EMAIL)
    data = account.data()
    assert data["home"] == f"https://p42-caldav.icloud.com:443{HOME}" and data["addresses"] == ["eu@icloud.com", "eu@me.com"]
    assert source.status() == {"storage": True, "connected": True, "email": EMAIL, "connecting": False, "error": None}
    assert source.accounts() == [{"id": EMAIL, "email": EMAIL, "provider": "icloud", "state": "ok", "message": None}]


def test_a_wrong_app_password_is_refused_and_nothing_is_saved(tmp_path):
    fake = FakeICloud()
    source = ICloudSource(mock_http(fake), XorProtector(), tmp_path)
    with pytest.raises(caldav.CaldavError) as refused:
        run(source.sign_in("eu@icloud.com", "senha-errada"))
    assert refused.value.code == "unauthorized" and "senha de app" in refused.value.message
    assert list(tmp_path.glob("icloud-account*.bin")) == [] and source.accounts() == []


@pytest.mark.parametrize("answer", ["principal", "home"])
def test_the_password_is_never_sent_to_a_host_the_server_names_outside_icloud(tmp_path, answer):
    import serve_caldav_fake as served

    fake, hosts = FakeICloud(), []

    def handler(request):
        hosts.append(request.url.host)
        if request.method == "PROPFIND" and answer == "principal" and request.url.path == "/":
            return httpx.Response(207, content=served.PRINCIPAL.replace("/1234567890/principal/", "https://elsewhere.test/p/"))
        if request.method == "PROPFIND" and answer == "home" and request.url.path == "/1234567890/principal/":
            return httpx.Response(207, content=served.HOME_SET.replace(served.HOME_HOST, "https://elsewhere.test"))
        return fake(request)

    source = ICloudSource(mock_http(handler), XorProtector(), tmp_path, clock=lambda: 1000.0)
    with pytest.raises(caldav.CaldavError):
        run(source.sign_in(EMAIL, fake.password))
    assert "elsewhere.test" not in hosts
    assert list(tmp_path.glob("icloud-account*.bin")) == []


def test_only_https_icloud_hosts_are_trusted_with_the_default_base():
    assert caldav.is_icloud_url("https://p42-caldav.icloud.com:443/1/calendars/") and caldav.is_icloud_url("https://caldav.icloud.com/")
    assert not caldav.is_icloud_url("https://icloud.com.elsewhere.test/") and not caldav.is_icloud_url("http://caldav.icloud.com/")
    assert not caldav.is_icloud_url("https://fakeicloud.com/") and not caldav.is_icloud_url("https://caldav.icloud.com:8443/")


def test_without_dpapi_nothing_can_be_stored(tmp_path):
    fake = FakeICloud()
    source = ICloudSource(mock_http(fake), None, tmp_path)
    with pytest.raises(caldav.CaldavError) as refused:
        run(source.sign_in("eu@icloud.com", fake.password))
    assert refused.value.code == "notConnected" and fake.calls == []


def test_the_password_never_appears_in_an_error_message(tmp_path):
    source, fake = make(tmp_path)
    fake.fail = lambda method, path: 500 if method == "REPORT" else None
    with pytest.raises(caldav.CaldavError) as failed:
        events(source)
    assert fake.password not in failed.value.message and failed.value.code == "http"


def test_calendars_come_with_colour_write_access_and_only_event_calendars(tmp_path):
    source, _ = make(tmp_path)
    found = run(source.calendars())
    assert [(c["id"], c["title"], c["color"], c["writable"], c["primary"]) for c in found] == [
        ("6B1E-HOME", "Casa", "#1BADF8", True, True), ("7C2F-WORK", "Trabalho", "#FF2968", False, False)]
    assert all(c["account"] == EMAIL and "components" not in c for c in found)


def test_events_expand_the_series_honouring_exdate_and_the_moved_occurrence(tmp_path):
    source, _ = make(tmp_path)
    items = [e for e in events(source) if e["recurring"]]
    assert [(e["title"], e["start"], e["end"]) for e in items] == [
        ("Semanal", "2026-12-01T10:00:00-03:00", "2026-12-01T11:00:00-03:00"),
        ("Movida", "2026-12-15T14:00:00-03:00", "2026-12-15T15:00:00-03:00"),
        ("Semanal", "2026-12-22T10:00:00-03:00", "2026-12-22T11:00:00-03:00"),
        ("Semanal", "2026-12-29T10:00:00-03:00", "2026-12-29T11:00:00-03:00")]
    first = next(e for e in items if e["start"].startswith("2026-12-01"))
    assert first["id"] == "WEEKLY-1.ics~20261201T130000Z" and first["recurring_event_id"] == "WEEKLY-1.ics"
    assert first["time_zone"] == "America/Sao_Paulo" and first["alarm"] == -900 and first["location"] == "Sala 3"
    assert first["meeting"] == {"provider": "Google Meet", "url": "https://meet.google.com/abc-defg-hij"}
    assert first["recurrence"] == {"frequency": "weekly", "interval": 1, "end": {"mode": "count", "count": 6}, "detail": False, "rule_count": 1}
    assert first["writable"] is True and first["etag"] == '"w1"' and first["account"] == EMAIL and first["calendar_id"] == "6B1E-HOME"


def test_all_day_and_guest_events_carry_the_invitee_flags(tmp_path):
    source, _ = make(tmp_path)
    got = by_title(events(source))
    assert (got["Natal"]["all_day"], got["Natal"]["start"], got["Natal"]["end"], got["Natal"]["busy"]) == (True, "2026-12-25", "2026-12-25", False)
    invite = got["Alinhamento"]
    assert invite["my_status"] == "needsAction" and invite["can_respond"] is True and invite["writable"] is False
    assert [(a["email"], a["status"], a["organizer"], a["me"]) for a in invite["attendees"]] == [
        ("chefe@empresa.com", "accepted", True, False), ("eu@icloud.com", "needsAction", False, True)]


def test_a_read_only_calendar_makes_its_events_read_only(tmp_path):
    source, fake = make(tmp_path)
    fake.store[f"{WORK}A.ics"] = (stored_ics("A", "Leitura"), '"a"')
    got = events(source, "7C2F-WORK")
    assert [(e["title"], e["writable"]) for e in got] == [("Leitura", False)]
    with pytest.raises(caldav.CaldavError) as refused:
        run(source.create_event(EMAIL, "7C2F-WORK", {"title": "x", "start": "2026-12-05T10:00:00Z", "end": "2026-12-05T11:00:00Z"}))
    assert refused.value.code == "forbidden"


def stored_ics(uid, title, start="20261203T130000Z", end="20261203T140000Z"):
    return (f"BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\nUID:{uid}\nDTSTAMP:20261201T000000Z\nDTSTART:{start}\nDTEND:{end}\n"
            f"SUMMARY:{title}\nEND:VEVENT\nEND:VCALENDAR\n")


def test_creating_an_event_puts_a_new_uid_with_zone_alarm_and_rule(tmp_path):
    source, fake = make(tmp_path)
    body = {"title": "Dentista", "start": "2026-12-07T09:00:00", "end": "2026-12-07T10:00:00", "all_day": False, "time_zone": "America/Sao_Paulo",
            "location": "Centro", "alarm": -600, "recurrence": {"frequency": "weekly", "interval": 2, "end": {"mode": "count", "count": 4}}}
    made = run(source.create_event(EMAIL, "6B1E-HOME", body))
    (verb, path, headers, text), = fake.puts()
    assert path.startswith(CAL) and path.endswith(".ics") and headers["if-none-match"] == "*" and "if-match" not in headers
    assert "DTSTART;TZID=America/Sao_Paulo:20261207T090000" in text and "BEGIN:VTIMEZONE" in text
    (written,) = [c for c in icalendar.Calendar.from_ical(text).subcomponents if c.name == "VEVENT"]
    assert written["RRULE"].to_ical() == b"FREQ=WEEKLY;COUNT=4;INTERVAL=2"
    assert "TRIGGER:-PT10M" in text and "LOCATION:Centro" in text and "SUMMARY:Dentista" in text
    assert made["title"] == "Dentista" and made["start"] == "2026-12-07T09:00:00-03:00" and made["recurring"] is True
    assert made["id"] == f"{path.rsplit('/', 1)[-1]}~20261207T120000Z"
    assert made["etag"] == fake.store[path][1]


def test_creating_an_all_day_event_uses_dates_with_an_exclusive_end(tmp_path):
    source, fake = make(tmp_path)
    made = run(source.create_event(EMAIL, "6B1E-HOME", {"title": "Folga", "start": "2026-12-24", "end": "2026-12-26", "all_day": True}))
    text = fake.puts()[0][3]
    assert "DTSTART;VALUE=DATE:20261224" in text and "DTEND;VALUE=DATE:20261227" in text
    assert (made["all_day"], made["start"], made["end"]) == (True, "2026-12-24", "2026-12-26")


def test_editing_only_this_occurrence_writes_a_recurrence_id_override_and_leaves_the_series(tmp_path):
    source, fake = make(tmp_path)
    got = run(source.update_event(ref("WEEKLY-1.ics~20261222T130000Z"), {"title": "So hoje", "start": "2026-12-22T14:00:00-03:00",
                                                                           "end": "2026-12-22T15:00:00-03:00"}, "thisOnly"))
    assert fake.puts()[0][2]["if-match"] == '"w1"'
    parts = components(fake, WEEKLY_URL)
    master = next(c for c in parts if "RECURRENCE-ID" not in c)
    override = next(c for c in parts if "RECURRENCE-ID" in c and c["SUMMARY"] == "So hoje")
    assert master["SUMMARY"] == "Semanal" and "RRULE" in master and len(parts) == 3
    assert override["RECURRENCE-ID"].dt == datetime(2026, 12, 22, 10, tzinfo=series.zone("America/Sao_Paulo"))
    assert override["DTSTART"].dt.hour == 14 and "RRULE" not in override
    assert got["title"] == "So hoje" and got["id"] == "WEEKLY-1.ics~20261222T130000Z" and got["start"] == "2026-12-22T14:00:00-03:00"


def test_editing_every_occurrence_moves_the_master_by_what_the_chosen_one_moved(tmp_path):
    source, fake = make(tmp_path)
    run(source.update_event(ref("WEEKLY-1.ics~20261222T130000Z"), {"title": "Novo", "start": "2026-12-22T11:00:00-03:00",
                                                                     "end": "2026-12-22T12:30:00-03:00", "recurrence": {
                                                                         "frequency": "weekly", "interval": 1, "end": {"mode": "count", "count": 8}}}, "all"))
    master = next(c for c in components(fake, WEEKLY_URL) if "RECURRENCE-ID" not in c)
    assert master["SUMMARY"] == "Novo" and master["DTSTART"].dt == datetime(2026, 12, 1, 11, tzinfo=series.zone("America/Sao_Paulo"))
    assert master["DTEND"].dt.hour == 12 and master["DTEND"].dt.minute == 30
    assert master["RRULE"].to_ical() == b"FREQ=WEEKLY;COUNT=8" and int(master["SEQUENCE"]) == 1


def test_this_and_following_shortens_the_old_series_first_and_starts_a_new_uid_with_the_remaining_count(tmp_path):
    source, fake = make(tmp_path)
    got = run(source.update_event(ref("WEEKLY-1.ics~20261222T130000Z"), {"title": "Daqui pra frente"}, "thisAndFuture"))
    puts = fake.puts()
    assert [p[1] for p in puts][0] == WEEKLY_URL and puts[1][1] != WEEKLY_URL and puts[1][2]["if-none-match"] == "*"
    assert puts[0][2]["if-match"] == '"w1"'
    old = next(c for c in components(fake, WEEKLY_URL) if "RECURRENCE-ID" not in c)
    assert old["RRULE"].to_ical() == b"FREQ=WEEKLY;UNTIL=20261222T125959Z"
    assert old["SUMMARY"] == "Semanal"
    fresh_url = puts[1][1]
    (new,) = components(fake, fresh_url)
    # COUNT=6 counts the excluded 8 Dec too: Dec 1, 8 and 15 came before the cut, so 3 are left (22, 29 and 5 Jan)
    assert new["RRULE"].to_ical() == b"FREQ=WEEKLY;COUNT=3" and new["SUMMARY"] == "Daqui pra frente"
    assert str(new["UID"]) != "WEEKLY-1" and new["DTSTART"].dt == datetime(2026, 12, 22, 10, tzinfo=series.zone("America/Sao_Paulo"))
    assert "RECURRENCE-ID" not in new and got["title"] == "Daqui pra frente" and got["id"].startswith(fresh_url.rsplit("/", 1)[-1])


def test_the_split_moves_overrides_and_exclusions_after_the_cut_to_the_new_series(tmp_path):
    source, fake = make(tmp_path)
    text = WEEKLY.replace("COUNT=6", "COUNT=10").replace("EXDATE;TZID=America/Sao_Paulo:20261208T100000",
                                                        "EXDATE;TZID=America/Sao_Paulo:20261208T100000,20261229T100000")
    fake.store[WEEKLY_URL] = (text, '"w1"')
    run(source.update_event(ref("WEEKLY-1.ics~20261215T130000Z"), {"title": "Meio"}, "thisAndFuture"))
    old = stored(fake, WEEKLY_URL)
    assert [c["SUMMARY"] for c in old.subcomponents if c.name == "VEVENT"] == ["Semanal"]  # the moved 15 Dec override left with the cut
    master = next(c for c in old.subcomponents if c.name == "VEVENT")
    assert [d.dt.day for prop in ([master["EXDATE"]] if not isinstance(master["EXDATE"], list) else master["EXDATE"]) for d in prop.dts] == [8]
    new = stored(fake, fake.puts()[1][1])
    (head,) = [c for c in new.subcomponents if c.name == "VEVENT"]
    # COUNT=10, and 1 and 8 Dec (the second one excluded) came before the cut at 15 Dec: 8 are left
    assert head["SUMMARY"] == "Meio" and head["RRULE"].to_ical() == b"FREQ=WEEKLY;COUNT=8"
    assert head["DTSTART"].dt.hour == 14  # the moved 15 Dec occurrence is where the new series starts
    assert [d.dt.day for d in head["EXDATE"].dts] == [29]


def test_the_split_puts_the_old_series_back_when_the_new_one_cannot_be_created(tmp_path):
    source, fake = make(tmp_path)
    before = fake.store[WEEKLY_URL][0]
    fake.fail = lambda method, path: 500 if method == "PUT" and path != WEEKLY_URL else None
    with pytest.raises(caldav.CaldavError):
        run(source.update_event(ref("WEEKLY-1.ics~20261222T130000Z"), {"title": "Falha"}, "thisAndFuture"))
    puts = fake.puts()
    assert [p[1] for p in puts].count(WEEKLY_URL) == 2  # shortened, then restored
    assert "UNTIL" not in fake.store[WEEKLY_URL][0] and "COUNT=6" in fake.store[WEEKLY_URL][0]
    assert components(fake, WEEKLY_URL)[0]["SUMMARY"] == icalendar.Calendar.from_ical(before).subcomponents[0]["SUMMARY"]


def test_the_split_of_a_series_someone_else_organized_is_refused_before_anything_is_written(tmp_path):
    source, fake = make(tmp_path)
    guest = WEEKLY.replace("SUMMARY:Semanal", "SUMMARY:Semanal\nORGANIZER:mailto:chefe@empresa.com\nATTENDEE;PARTSTAT=ACCEPTED:mailto:eu@icloud.com")
    fake.store[WEEKLY_URL] = (guest, '"w1"')
    with pytest.raises(caldav.CaldavError) as refused:
        run(source.update_event(ref("WEEKLY-1.ics~20261222T130000Z"), {"title": "X"}, "thisAndFuture"))
    assert refused.value.code == "notOrganizer" and fake.puts() == []


def test_a_change_made_elsewhere_in_the_meantime_is_a_conflict(tmp_path):
    source, fake = make(tmp_path)
    fake.fail = lambda method, path: 412 if method == "PUT" else None
    with pytest.raises(caldav.CaldavError) as conflict:
        run(source.update_event(ref("WEEKLY-1.ics~20261222T130000Z"), {"title": "X"}, "thisOnly"))
    assert conflict.value.code == "changed"


def test_deleting_one_occurrence_excludes_it_and_drops_its_override(tmp_path):
    source, fake = make(tmp_path)
    run(source.delete_event(ref("WEEKLY-1.ics~20261215T130000Z"), "thisOnly", None))
    parts = components(fake, WEEKLY_URL)
    assert len(parts) == 1 and sorted(d.dt.day for prop in parts[0]["EXDATE"] for d in prop.dts) == [8, 15]


def test_deleting_this_and_following_ends_the_series_before_it_and_the_first_one_deletes_it_all(tmp_path):
    source, fake = make(tmp_path)
    run(source.delete_event(ref("WEEKLY-1.ics~20261222T130000Z"), "thisAndFuture", None))
    master = components(fake, WEEKLY_URL)[0]
    assert master["RRULE"].to_ical() == b"FREQ=WEEKLY;UNTIL=20261222T125959Z"
    run(source.delete_event(ref("WEEKLY-1.ics~20261201T130000Z"), "thisAndFuture", None))
    assert WEEKLY_URL not in fake.store


def test_deleting_every_occurrence_or_a_plain_event_deletes_the_resource(tmp_path):
    source, fake = make(tmp_path)
    run(source.delete_event(ref("WEEKLY-1.ics~20261222T130000Z"), "all", None))
    run(source.delete_event(ref("HOLIDAY-1.ics"), "thisOnly", None))
    assert WEEKLY_URL not in fake.store and f"{CAL}HOLIDAY-1.ics" not in fake.store


def test_answering_an_invitation_sets_the_own_partstat_and_a_stranger_cannot_answer(tmp_path):
    source, fake = make(tmp_path)
    got = run(source.respond(ref("INVITE-1.ics"), "tentative"))
    text = fake.store[f"{CAL}INVITE-1.ics"][0]
    mine = [a for a in components(fake, f"{CAL}INVITE-1.ics")[0]["ATTENDEE"] if str(a).endswith("eu@icloud.com")]
    assert [a.params["PARTSTAT"] for a in mine] == ["TENTATIVE"] and text.count("PARTSTAT=ACCEPTED") == 1
    assert got["my_status"] == "tentative" and got["can_respond"] is True
    with pytest.raises(caldav.CaldavError) as stranger:
        run(source.respond(ref("HOLIDAY-1.ics"), "accepted"))
    assert stranger.value.code == "notInvitee"


def test_reminders_are_open_vtodos_due_today_or_earlier_and_complete_sets_status_completed(tmp_path):
    source, fake = make(tmp_path)
    account = source.account(EMAIL)
    got = run(account.reminders(today=date(2026, 12, 15)))
    assert got == [{"account": EMAIL, "id": "8D30-TASKS~TODO-1.ics", "title": "Pagar boleto", "due": "2026-12-14T00:00:00Z", "list": "Lembretes"}]
    run(source.complete_reminder(EMAIL, "8D30-TASKS~TODO-1.ics"))
    text = fake.store[f"{TASKS}TODO-1.ics"][0]
    assert "STATUS:COMPLETED" in text and "PERCENT-COMPLETE:100" in text and "COMPLETED:2" in text
    assert fake.puts()[0][2]["if-match"] == '"t1"'
    assert run(account.reminders(today=date(2026, 12, 15))) == []


def test_reminders_are_empty_but_granted_without_accounts_and_denied_when_the_password_is_revoked(tmp_path):
    source, fake = make(tmp_path)
    fake.password = "revogada"
    assert run(source.reminders()) == {"access": "denied", "items": []}
    assert source.accounts()[0]["state"] == "reconnect"


def test_a_revoked_password_shows_reconnect_without_breaking_the_calendar_list(tmp_path):
    source, fake = make(tmp_path)
    fake.password = "revogada"
    source._calendars = None
    assert run(source.calendars()) == []
    assert source.accounts()[0]["state"] == "reconnect" and "senha de app" in source.accounts()[0]["message"]


def test_signing_out_removes_only_that_account_file(tmp_path):
    source, fake = make(tmp_path)
    other = FakeICloud(email="outro@icloud.com")
    second = ICloudSource(mock_http(other), XorProtector(), tmp_path)
    run(second.sign_in("outro@icloud.com", other.password))
    assert sorted(source.accounts_by_email()) == [EMAIL, "outro@icloud.com"]
    run(source.sign_out("outro@icloud.com"))
    assert list(source.accounts_by_email()) == [EMAIL]


def test_event_ids_survive_names_with_awkward_characters():
    name = "a b~c|d.ics"
    assert caldav.split_id(caldav.join_id(name, "20261222T130000Z")) == (name, "20261222T130000Z")
    assert caldav.split_id(caldav.join_id(name)) == (name, None)
    with pytest.raises(caldav.CaldavError):
        caldav.split_id("x~notadate")


def test_counting_a_series_before_a_cut_includes_the_excluded_occurrences():
    zone = series.zone("America/Sao_Paulo")
    first = datetime(2026, 12, 1, 10, tzinfo=zone)
    assert series.occurrences_before("RRULE:FREQ=WEEKLY;COUNT=6", first, datetime(2026, 12, 22, 10, tzinfo=zone)) == 3
    assert series.occurrences_before("FREQ=DAILY;COUNT=2", date(2026, 12, 1), date(2026, 12, 20)) == 2
    assert series.occurrences_before("FREQ=WEEKLY;UNTIL=20261208T130000Z", first, datetime(2026, 12, 29, 10, tzinfo=zone)) == 2
