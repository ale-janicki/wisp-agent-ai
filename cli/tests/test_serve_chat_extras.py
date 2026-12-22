import json
import time

from starlette.testclient import TestClient

from test_serve_app import AUTH, TOKEN, LiveServer, Sse, data, fake_claude, guards, send  # noqa: F401
from wisp.serve import readiness, telegram
from wisp.serve.app import create_app
from wisp.serve.engines import codex, local


def topic(thread, session="s1", **extra):
    return {"thread": thread, "name": f"t{thread}", "session_id": session, "cwd": "~", "turns": 1, "last_used": None,
            "host": None, "fixed": False, "conversation": None, **extra}


def test_a_stopped_session_cancels_the_card_it_was_waiting_on(data, fake_claude, monkeypatch):
    monkeypatch.delenv("FAKE_CLAUDE_NO_PERMISSION", raising=False)
    with LiveServer(create_app(TOKEN)) as live:
        sse = Sse(live)
        cid = live.http.post("/conversations", json={}).json()["id"]
        send(live, cid, "oi")
        ask = sse.until("permission_request", conversation_id=cid)
        assert live.http.post(f"/conversations/{cid}/stop").status_code == 200
        gone = sse.until("permission_cancelled", conversation_id=cid)
        assert gone["request_id"] == ask["request_id"]
        assert live.http.post(f"/permissions/{ask['request_id']}", json={"allow": True}).status_code == 404


class FakeProc:
    alive = True

    def __init__(self):
        self.killed = False

    def kill(self):
        self.killed = True


def test_a_new_permission_mode_restarts_an_idle_process_and_waits_for_a_busy_one(data):
    host = create_app(TOKEN).app.app.state.host
    events = []
    host.hub.publish = events.append
    idle = host.session("idle")
    idle._proc = FakeProc()
    proc = idle._proc
    idle.permission_mode_changed()
    assert proc.killed and idle._proc is None
    busy = host.session("busy")
    busy._proc = FakeProc()
    busy.ledger.submit("1", "oi")
    busy.permission_mode_changed()
    busy.permission_mode_changed()
    notes = [e["text"] for e in events if e["type"] == "system"]
    assert notes == ["o novo modo de permissão vale depois desta resposta"] and not busy._proc.killed
    assert busy._restart_after_turn is True
    nothing = host.session("none")
    nothing.permission_mode_changed()
    assert nothing._proc is None


def test_a_conversation_without_preview_gets_it_from_its_transcript(data, tmp_path, monkeypatch):
    app = create_app(TOKEN)
    client = TestClient(app, headers=AUTH)
    cid = client.post("/conversations", json={"title": "x"}).json()["id"]
    host = app.app.app.state.host
    key = cid
    host.transcripts.append_user(key, None, "pergunta", "app")
    host.transcripts.append_assistant(key, None, "a resposta final", "app", "claude", None)
    host.store.update(cid, lambda r: r.update(sessionId="s-1"))
    item = client.get("/conversations").json()["items"][0]
    assert item["preview"] == "a resposta final" and item["has_session"] is True and item["away"] is False


def test_a_system_note_is_kept_in_the_conversation_where_it_was_said_and_the_mac_reader_skips_it(data):
    app = create_app(TOKEN)
    client = TestClient(app, headers=AUTH)
    cid = client.post("/conversations", json={"title": "x"}).json()["id"]
    host = app.app.app.state.host
    host.transcripts.append_user(cid, None, "pergunta", "app")
    host.transcripts.append_assistant(cid, None, "resposta", "app", "claude", None)
    host.session(cid)._publish("system", text="o modo mudou")
    host.transcripts.append_user(cid, None, "outra", "app")
    texts = [(m["role"], m["blocks"][0]["text"]) for m in client.get(f"/conversations/{cid}").json()["messages"]]
    assert texts == [("user", "pergunta"), ("assistant", "resposta"), ("system", "o modo mudou"), ("user", "outra")]
    # Each reload gives the same order, and what the preview and Telegram read never sees the note.
    again = [m["role"] for m in client.get(f"/conversations/{cid}").json()["messages"]]
    assert again == ["user", "assistant", "system", "user"]
    assert [m["role"] for m in host.history(host.store.get(cid))] == ["user", "assistant", "user"]
    lines = (host.transcripts.folder / f"{cid}.jsonl").read_text(encoding="utf-8").splitlines()
    assert '"kind":"system"' in lines[2] and '"after":2' in lines[2]
    assert [m["role"] for m in host.transcripts.messages(cid)] == ["user", "assistant", "user"]


def test_persona_and_file_info_routes(data, guards, tmp_path):
    folder = tmp_path / "config" / "wisp"
    folder.mkdir(parents=True)
    avatar = tmp_path / "me.png"
    avatar.write_bytes(b"\x89PNG-bytes")
    (folder / "profile.json").write_text(json.dumps({"persona": {"name": "Lia", "user": "Ale", "avatar": str(avatar)}}),
                                          encoding="utf-8")
    client = TestClient(create_app(TOKEN), headers=AUTH)
    got = client.get("/persona").json()
    assert got["name"] == "Lia" and got["user"] == "Ale" and got["avatar"].startswith("data:image/png;base64,")
    plain = tmp_path / "a.txt"
    plain.write_text("hello", encoding="utf-8")
    assert client.get("/files/info", params={"path": str(plain)}).json() == {
        "exists": True, "name": "a.txt", "size": 5, "image": False}
    assert client.get("/files/info", params={"path": str(tmp_path / "nope.txt")}).json()["exists"] is False
    assert client.get("/files/info", params={"path": "relative.txt"}).json()["exists"] is False
    secret = tmp_path / ".env"
    secret.write_text("K=1", encoding="utf-8")
    assert client.get("/files/info", params={"path": str(secret), "scope": "reply"}).json()["exists"] is False
    assert client.get("/files/image", params={"path": str(plain)}).status_code == 404


def test_the_attachment_block_names_the_persona_user(data, tmp_path):
    from wisp.serve.claude_session import compose_attachments
    file = tmp_path / "f.txt"
    file.write_text("x", encoding="utf-8")
    assert compose_attachments([str(file)], "oi", user="Ale").startswith("[o Ale enviou 1 arquivo(s)")


def test_telegram_is_off_without_the_profile_block(data):
    client = TestClient(create_app(TOKEN), headers=AUTH)
    assert client.get("/telegram").json() == {"enabled": False, "status": {"state": "off", "detail": None},
                                              "topics": None, "error": None}
    assert telegram.is_enabled({"status": "a", "list": "b", "close": "c"}) is True
    assert telegram.is_enabled({"status": "a", "list": "b"}) is False
    assert telegram.is_enabled(None) is False


def test_topics_are_linked_ordered_and_matched_like_the_mac():
    topics = telegram.parse_topics(json.dumps([
        {"thread": 5, "name": "Geral", "session_id": "", "fixed": True},
        {"thread": 9, "name": "novo", "session_id": "s9", "conversation": "ABC", "last_used": 20},
        {"thread": 7, "name": "velho", "session_id": "s7", "last_used": 10}]).encode())
    assert [t["thread"] for t in telegram.ordered(topics, [])] == [5, 9, 7]
    assert [t["thread"] for t in telegram.ordered(topics, [7, 5])] == [9, 7, 5]
    records = [{"id": "abc", "sessionId": None, "updatedAt": "1"}, {"id": "zzz", "sessionId": "s7", "updatedAt": "2"}]
    assert telegram.link_topics(records, topics) == {9: "abc", 7: "zzz"}
    assert telegram.topic_for(topics, "s7")["thread"] == 7
    assert telegram.topic_for(topics, None, "abc")["thread"] == 9 and telegram.topic_for(None, "s7") is None


def test_phone_handoff_message_and_last_reply():
    messages = [{"role": "user", "blocks": [{"type": "text", "text": "q1"}]},
                {"role": "assistant", "blocks": [{"type": "text", "text": "r1"}]},
                {"role": "user", "blocks": [{"type": "text", "text": "q2"}]}]
    assert telegram.last_reply(messages, running=False) == "r1"
    assert telegram.last_reply(messages, running=True) == "r1"
    text = telegram.phone_message("r1", True, None)
    assert text == f"{telegram.OPENING}\n\nMinha última resposta:\n\nr1\n\n{telegram.STILL_ANSWERING}"
    assert "Isso só dá para responder no PC" in telegram.phone_message(None, False, "rodar ls")
    assert len(telegram.phone_message("palavra " * 400, False, None)) < 900


def test_telegram_html_becomes_markdown_and_code_is_left_alone():
    assert telegram.html_to_markdown("<b>oi</b> &amp; <a href=\"http://x\">link</a><br>fim") == "**oi** & [link](http://x)\nfim"
    assert telegram.html_to_markdown("`<b>x</b>` <i>y</i>") == "`<b>x</b>` *y*"


def test_the_agents_own_topic_enviar_files_are_not_mirrored_twice(tmp_path):
    file = tmp_path / "r.pdf"
    file.write_bytes(b"x")
    command = f'$WISP_BIN topic enviar --thread 4 "{file}" && echo ok'
    assert telegram.enviar_files("Bash", {"command": command}) == [str(file)]
    assert telegram.enviar_files("Read", {"command": command}) == []
    assert telegram.unsent([str(file), str(tmp_path / "other")], {str(file)}) == [str(tmp_path / "other")]


def test_onboarding_gate_decisions():
    ok = codex.Readiness(True, True)
    assert readiness.decide("claude", None, True, True, False, None, None)["state"] == "ready"
    assert readiness.decide("claude", None, False, None, False, None, None)["state"] == "claudeMissing"
    assert readiness.decide("claude", None, True, False, False, None, None)["state"] == "claudeLoggedOut"
    assert readiness.decide("claude", None, True, None, True, None, None)["state"] == "claudeLoggedOut"
    assert readiness.decide("claude", None, True, None, False, None, None)["blocks"] is False
    assert readiness.decide("codex", None, True, True, False, codex.Readiness(False, False), None)["state"] == "codexMissing"
    assert readiness.decide("codex", None, True, True, False, codex.Readiness(True, False), None)["state"] == "codexLoggedOut"
    assert readiness.decide("codex", None, True, True, False, ok, None)["state"] == "ready"
    assert readiness.decide("local", None, True, True, False, None, local.Readiness(False, "sem modelo"))["state"] \
        == "localRuntimeInstalling"
    assert readiness.decide("claude", "quebrado", True, True, False, None, None)["state"] == "profileInvalid"
    assert readiness.profile_problem("{nope") and readiness.profile_problem("{}") is None
    assert readiness.is_auth_error("Please run /login") and not readiness.is_auth_error("rate limited")


def test_the_readiness_route_flags_a_missing_claude(data, monkeypatch):
    monkeypatch.setenv("WISP_CLAUDE_BIN", "C:/definitely/not/here/claude.exe")
    client = TestClient(create_app(TOKEN), headers=AUTH)
    got = client.get("/readiness").json()
    assert got["state"] == "claudeMissing" and got["blocks"] is True and got["action"] == "settings"


def test_only_the_four_latest_idle_processes_stay_warm_and_the_current_one_is_kept(data):
    app = create_app(TOKEN)
    host = app.app.app.state.host

    class Fake:
        def __init__(self, id, used):
            self.id, self.last_used, self.has_process, self.busy, self.stopped = id, used, True, False, False

        def stop_idle_process(self):
            self.stopped = True

    host.sessions = {str(i): Fake(str(i), 1000.0 - i) for i in range(7)}
    host.current_id = "6"
    assert host.sweep_idle(now=1000.0) == ["4", "5"]
    host.sessions = {"a": Fake("a", 0.0), "b": Fake("b", 995.0)}
    host.current_id = None
    assert host.sweep_idle(now=1000.0 + 1) == ["a"]
    time.sleep(0)
