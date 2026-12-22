import json
import time

import pytest

from serve_tab_helpers import client, host_of
from wisp.paths import WispPaths
from wisp.serve.features import home


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("WISP_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(home, "_usage_index", None)


def write_profile(fake_home, body):
    path = WispPaths.current().config / "profile.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(body))


def test_profile_names_the_user_from_the_wisp_profile(fake_home):
    write_profile(fake_home, {"persona": {"name": "Pip", "user": "Maria da Silva", "language": "pt-BR"}})
    got = client().get("/api/home/profile").json()
    assert got == {"user": "Maria da Silva", "first_name": "Maria", "persona": "Pip", "language": "pt-BR"}


def test_profile_falls_back_to_the_config_name_then_the_account(fake_home, monkeypatch):
    config = fake_home / ".config/wisp/wisp.json"
    config.parent.mkdir(parents=True)
    config.write_text(json.dumps({"user_name": "Joana Prado"}))
    assert home.profile_info()["first_name"] == "Joana"
    config.write_text("{}")
    monkeypatch.setattr("getpass.getuser", lambda: "conta")
    info = home.profile_info()
    assert info["first_name"] == "conta" and info["persona"] == "Wisp"


def test_profile_needs_the_token():
    from starlette.testclient import TestClient
    from wisp.serve.app import create_app
    assert TestClient(create_app("x")).get("/api/home/profile").status_code == 401


def test_usage_rows_follow_the_mac_rules():
    now = 1_000_000.0
    rows = home.usage_rows({"five_hour": {"used_percentage": 80.4, "resets_at": now + 600},
                            "seven_day": {"used_percentage": 95, "resets_at": now - 1}}, now)
    assert rows == [{"kind": "session", "state": "used", "percent": 80, "resets_at": now + 600, "severity": "warning"},
                    {"kind": "week", "state": "renewed"}]
    assert home.usage_rows({"seven_day": {"used_percentage": 10}}, now)[0] == {
        "kind": "session", "state": "used", "percent": 0, "resets_at": None, "severity": "normal"}


def test_usage_reads_the_file_the_profile_names(fake_home, tmp_path):
    limits = tmp_path / "limits.json"
    limits.write_text(json.dumps({"captured_at": time.time(), "five_hour": {"used_percentage": 92, "resets_at": time.time() + 99}}))
    write_profile(fake_home, {"blocks": {"usage": {"limits": str(limits)}}})
    got = client().get("/api/home/usage").json()["limits"]
    assert got["rows"][0]["severity"] == "critical" and got["rows"][0]["percent"] == 92


def test_usage_is_null_without_a_readable_file(fake_home):
    assert client().get("/api/home/usage").json()["limits"] is None
    write_profile(fake_home, {"blocks": {"usage": {"limits": "/nope/limits.json"}}})
    assert client().get("/api/home/usage").json()["limits"] is None


def test_usage_carries_the_token_totals_from_claude_transcripts(fake_home, monkeypatch):
    monkeypatch.setattr(home, "_usage_index", None)
    assert client().get("/api/home/usage").json()["tokens"] == {"today": 0, "week": 0}


def test_conversations_are_the_newest_five_with_their_count():
    c = client()
    for n in range(7):
        c.post("/conversations", json={"title": f"Conversa {n}"})
    got = c.get("/api/home/conversations").json()
    assert got["total"] == 7 and len(got["items"]) == 5
    assert {"id", "title", "updated_at", "preview", "telegram"} <= set(got["items"][0])


@pytest.mark.parametrize("url", [
    "https://meet.google.com/abc", "http://exemplo.com", "zoommtg://zoom.us/join?confno=1",
    "msteams://teams.microsoft.com/l/meetup-join/x", "HTTPS://Exemplo.com/a?b=1#c"])
def test_open_hands_the_normalized_link_to_the_system_browser(monkeypatch, url):
    from urllib.parse import urlsplit, urlunsplit
    opened = []
    monkeypatch.setattr(home, "_open_url", opened.append)
    assert client().post("/api/home/open", json={"url": url}).status_code == 200
    assert opened == [urlunsplit(urlsplit(url))]


@pytest.mark.parametrize("url", [
    "http:calc.exe", "http:///c:/windows/system32/calc.exe", "http:/calc.exe", "https:calc.exe", "http:\\\\evil.com",
    "zoommtg:calc", "msteams:foo", "file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "calc.exe", "https://", "",
    "ht\ttp://a.com", " https://a.com", "https://a.com ", "https://a.com/\n", "https://a .com", "https://a.com/\x00",
    "https://a.com/\u2028x", "https://a.com\\x", "\x1bhttps://a.com", "https://\ta.com", "http://\x7fa.com"])
def test_open_refuses_every_link_the_parser_and_the_shell_could_read_differently(monkeypatch, url):
    opened = []
    monkeypatch.setattr(home, "_open_url", opened.append)
    assert client().post("/api/home/open", json={"url": url}).status_code == 400
    assert opened == []


def test_open_accepts_only_the_obsidian_open_note_link(monkeypatch):
    opened = []
    monkeypatch.setattr(home, "_open_url", opened.append)
    url = "obsidian://open?vault=Meu%20C%C3%A9rebro&file=2026-12-22%20reuni%C3%A3o"
    assert client().post("/api/home/open", json={"url": url}).status_code == 200
    assert opened == [url]


@pytest.mark.parametrize("url", [
    "obsidian://advanced-uri?vault=v&commandname=x", "obsidian://new?vault=v&file=f", "obsidian://open?vault=v&file=f&x=1",
    "obsidian://open?vault=v&file=f&file=g", "obsidian://open?file=f&vault=v", "obsidian://open?vault=v", "obsidian://open?vault=&file=f",
    "obsidian://open?vault=v&file=%0Af", "obsidian://open?vault=v&file", "obsidian://open", "obsidian://open/x?vault=v&file=f",
    "obsidian://open?vault=v&file=f#h", "obsidian://open:1?vault=v&file=f", "obsidian://u@open?vault=v&file=f",
    "obsidian:open?vault=v&file=f", "obsidian:///open?vault=v&file=f", "obsidian://Open?vault=v&file=f", "obsidian://open?vault=v&file=f&"])
def test_open_refuses_every_other_obsidian_link(monkeypatch, url):
    opened = []
    monkeypatch.setattr(home, "_open_url", opened.append)
    assert client().post("/api/home/open", json={"url": url}).status_code == 400
    assert opened == []


def test_links_the_parser_rejects_are_refused_not_a_crash():
    from wisp.serve.features.home import safe_link
    for bad in ("http://[::1", "http://＃h/", "http://a℀b/"):
        assert safe_link(bad) is None


def own(utilization, resets=None):
    return {"utilization": utilization, "resets_at": resets}


def test_usage_uses_the_limits_the_apps_own_sessions_reported_when_there_is_no_file():
    c = client()
    host = host_of(c)
    host.rate_limit = {"five_hour": own(0.42, time.time() + 600), "seven_day": None}
    host.rate_limit_at = time.time() - 120
    got = c.get("/api/home/usage").json()["limits"]
    assert got["rows"][0] == {"kind": "session", "state": "used", "percent": 42, "resets_at": host.rate_limit["five_hour"]["resets_at"], "severity": "normal"}
    assert got["rows"][1]["percent"] == 0
    assert abs(got["captured_at"] - host.rate_limit_at) < 1e-6


def test_usage_keeps_the_newest_reading_and_fills_its_missing_window_from_the_older(fake_home, tmp_path):
    c = client()
    host = host_of(c)
    limits = tmp_path / "limits.json"
    limits.write_text(json.dumps({"captured_at": 1000, "five_hour": {"used_percentage": 10, "resets_at": time.time() + 99},
                                  "seven_day": {"used_percentage": 60, "resets_at": time.time() + 999}}))
    write_profile(fake_home, {"blocks": {"usage": {"limits": str(limits)}}})
    host.rate_limit, host.rate_limit_at = {"five_hour": own(0.9, time.time() + 50), "seven_day": None}, 2000.0
    rows = c.get("/api/home/usage").json()["limits"]["rows"]
    assert (rows[0]["percent"], rows[0]["severity"]) == (90, "critical")
    assert rows[1]["percent"] == 60
    host.rate_limit_at = 500.0
    assert c.get("/api/home/usage").json()["limits"]["rows"][0]["percent"] == 10


def test_usage_ignores_an_own_reading_with_no_window():
    c = client()
    host_of(c).rate_limit = {"five_hour": None, "seven_day": None}
    assert c.get("/api/home/usage").json()["limits"] is None


def test_card_order_is_the_macs_default_until_saved_and_never_loses_a_card(fake_home, monkeypatch):
    monkeypatch.setenv("WISP_DATA_DIR", str(fake_home / "data"))
    c = client()
    assert c.get("/api/home/order").json()["order"] == ["music", "usage", "alerts", "conversation"]
    saved = c.put("/api/home/order", json={"order": ["conversation", "bogus", "music", "conversation"]}).json()["order"]
    assert saved == ["conversation", "music", "usage", "alerts"]
    assert c.get("/api/home/order").json()["order"] == saved
    assert c.put("/api/home/order", json={"order": None}).json()["order"] == ["music", "usage", "alerts", "conversation"]
    assert c.put("/api/home/order", json={"order": "x"}).status_code == 400
