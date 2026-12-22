import json
import os
import stat
import subprocess
import sys
import time

import pytest
from serve_tab_helpers import host_of
from starlette.testclient import TestClient

from wisp.paths import WispPaths
from wisp.runner import FakeRunner, RunResult
from wisp.serve.app import create_app
from wisp.jobs import JobState
from wisp.report import Detail
from wisp.serve.features.settings import automations, store, wisp_cli

TOKEN = "t0ken-for-tests"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
WISP = [sys.executable, "-m", "wisp"]


class Recorder(FakeRunner):
    def __init__(self, script=None):
        super().__init__(script)
        self.stdins: list[bytes | None] = []

    def run(self, argv, *, stdin=None, timeout=60, env=None, cwd=None):
        self.stdins.append(stdin)
        return super().run(argv, stdin=stdin, timeout=timeout, env=env, cwd=cwd)


def ok(argv=(), out="", exit=0):
    return RunResult(list(argv), exit, out, "")


def report(name, status="done", summary="feito", **data):
    return json.dumps({"step": name, "status": status, "summary": summary, "details": [], "data": data})


@pytest.fixture
def env(fake_home, monkeypatch):
    monkeypatch.setenv("WISP_DATA_DIR", str(fake_home / "data"))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(fake_home / "claude-config"))
    config = WispPaths.current().config
    config.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("WISP_CONFIG", str(config / "wisp.json"))

    monkeypatch.setattr(automations, "WINDOWS", False)  # no test touches the real Task Scheduler

    def use(script=None):
        runner = Recorder(script)
        monkeypatch.setattr(wisp_cli, "runner_factory", lambda: runner)
        return runner

    return fake_home, config, use


@pytest.fixture
def client(env):
    return TestClient(create_app(TOKEN))


def get(client, path, **params):
    return client.get(f"/api/settings{path}", headers=AUTH, params=params)


def post(client, path, **body):
    return client.post(f"/api/settings{path}", headers=AUTH, json=body)


def test_every_route_needs_the_token(client):
    assert client.get("/api/settings/state").status_code == 401
    assert client.post("/api/settings/engine", json={"engine": "codex"}).status_code == 401


def test_state_reads_config_profile_and_defaults(client, env):
    home, config, _ = env
    (config / "wisp.json").write_text(json.dumps({"wisp_dir": str(home / "Wisp"), "brain": str(home / "nope"), "brain_learn": False}))
    (config / "profile.json").write_text(json.dumps({"persona": {"name": "Lia", "user": "Bia", "language": "pt-BR"}, "blocks": {"hooks": {"list": "x"}}}))
    state = get(client, "/state").json()
    assert state["engine"] == "claude"
    assert state["paths"] == {"wisp_dir": str(home / "Wisp"), "has_wisp_dir": True, "brain": str(home / "nope"),
                              "brain_default": str(home / "Wisp") + "/brain", "brain_missing": True, "brain_learn": False}
    assert state["profile"] == {"name": "Lia", "user": "Bia", "avatar": None}
    assert state["blocks"] == {"routines": False, "hooks": True, "commands": False}
    assert state["permission"]["source"] == "standard" and state["permission"]["choice"] == "default"
    assert state["notices"]["reply"] is True and state["notices"]["doNotDisturb"] is False


def test_engine_runs_config_set_exactly_like_the_mac(client, env):
    _, _, use = env
    runner = use({(*WISP, "config", "set", "engine", "codex", "--json"): ok(out=report("config", summary="motor salvo"))})
    answer = post(client, "/engine", engine="codex").json()
    assert answer["status"] == "done" and answer["summary"] == "motor salvo"
    assert runner.calls == [[*WISP, "config", "set", "engine", "codex", "--json"]]


def test_engine_rejects_unknown_engine_without_running_anything(client, env):
    runner = env[2]()
    assert post(client, "/engine", engine="gpt").status_code == 400
    assert runner.calls == []


def test_a_cli_that_prints_nothing_is_reported_in_the_macs_words(client, env):
    env[2]({(*WISP, "config"): ok(out="")})
    answer = post(client, "/engine", engine="codex").json()
    assert answer["status"] == "failed" and answer["summary"] == "O wisp não respondeu."


def test_a_cli_that_times_out_says_so(client, env):
    env[2]({(*WISP, "config"): RunResult([], -9, "", "", timed_out=True)})
    assert post(client, "/engine", engine="codex").json()["summary"] == "O wisp demorou demais."


def test_a_cli_that_does_not_start_says_it_could_not_run(client, env):
    env[2]({(*WISP, "config"): RunResult([], 127, "", "no such file")})
    assert post(client, "/engine", engine="codex").json()["summary"] == "Não consegui rodar o wisp."


def test_path_change_goes_through_config_set_and_only_for_the_two_keys(client, env):
    _, _, use = env
    runner = use({(*WISP, "config", "set", "brain"): ok(out=report("config", summary="caminho salvo"))})
    assert post(client, "/path", key="brain", value="C:/wisp/brain").json()["summary"] == "caminho salvo"
    assert runner.calls[-1] == [*WISP, "config", "set", "brain", "C:/wisp/brain", "--json"]
    assert post(client, "/path", key="engine", value="x").status_code == 400
    assert post(client, "/path", key="brain", value=" ").status_code == 400


def test_permission_is_written_to_the_profile_keeping_other_keys(client, env):
    _, config, _ = env
    (config / "profile.json").write_text(json.dumps({"persona": {"name": "A", "language": "pt-BR"}, "agent": {"cwd": "~/w"}, "x": 1}))
    answer = post(client, "/permission", choice="auto").json()
    assert answer["ok"] and answer["permission"] == {"choice": "auto", "source": "profile", "claude_mode": None, "profile_is_link": False}
    saved = json.loads((config / "profile.json").read_text())
    assert saved["agent"] == {"cwd": "~/w", "permissionMode": "auto"} and saved["x"] == 1
    if sys.platform != "win32":
        assert stat.S_IMODE((config / "profile.json").stat().st_mode) == 0o600


def test_permission_with_no_profile_creates_the_minimum_the_app_needs(client, env):
    _, config, _ = env
    post(client, "/permission", choice="bypassPermissions")
    saved = json.loads((config / "profile.json").read_text())
    assert saved == {"persona": {"name": "Wisp", "language": "pt-BR"}, "agent": {"cwd": "~", "permissionMode": "bypassPermissions"}}


@pytest.mark.skipif(sys.platform == "win32", reason="creating a symlink needs developer mode on Windows")
def test_permission_on_a_linked_profile_lives_in_wisp_settings_not_the_target(client, env):
    home, config, _ = env
    target = home / "managed.json"
    target.write_text(json.dumps({"persona": {"name": "A", "language": "pt"}}))
    (config / "profile.json").symlink_to(target)
    answer = post(client, "/permission", choice="auto").json()
    assert answer["permission"] == {"choice": "auto", "source": "wisp", "claude_mode": None, "profile_is_link": True}
    assert "permissionMode" not in json.loads(target.read_text()).get("agent", {})
    assert json.loads((home / "data/settings.json").read_text())["permissionMode"] == "auto"


def test_claude_default_mode_is_shown_but_never_written(client, env):
    home, _, _ = env
    (home / "claude-config").mkdir()
    (home / "claude-config/settings.json").write_text(json.dumps({"permissions": {"defaultMode": "acceptEdits"}}))
    assert get(client, "/state").json()["permission"] == {"choice": None, "source": "claude", "claude_mode": "acceptEdits", "profile_is_link": False}


def test_permission_rejects_unknown_choice(client, env):
    assert post(client, "/permission", choice="yolo").json()["ok"] is False


def test_learn_flag_is_saved_in_wisp_json(client, env):
    _, config, _ = env
    (config / "wisp.json").write_text(json.dumps({"version": 1}))
    assert post(client, "/learn", on=False).json() == {"ok": True}
    assert json.loads((config / "wisp.json").read_text())["brain_learn"] is False
    assert post(client, "/learn", on="no").status_code == 400


def test_create_brain_runs_brain_then_profile_and_stops_on_failure(client, env):
    _, _, use = env
    runner = use({(*WISP, "setup", "brain"): ok(out=report("brain", "failed", "falta o Git", step="system"))})
    answer = post(client, "/brain/create").json()
    assert answer["ok"] is False and answer["error"] == "Falta o Git"
    assert runner.calls == [[*WISP, "setup", "brain", "--json"]]
    runner = use({(*WISP, "setup", "brain"): ok(out=report("brain")), (*WISP, "setup", "profile"): ok(out=report("profile"))})
    assert post(client, "/brain/create").json() == {"ok": True}
    assert [c[3:5] for c in runner.calls] == [["setup", "brain"], ["setup", "profile"]]


def test_lessons_list_confirm_discard_forget(client, env):
    home, config, _ = env
    brain = home / "brain"
    (brain / "wisp").mkdir(parents=True)
    (brain / "wisp/aprendizados.md").write_text("# h\n\n- responda curto · 2025-01-02 · conversa\n- sempre em pt · 2025-01-03 · colheita\n", encoding="utf-8")
    (brain / "wisp/aprendizados-pendentes.md").write_text("# p\n\n- use tabelas · 2025-02-01 · colheita\n- evite emojis · 2025-02-02 · conversa\n", encoding="utf-8")
    (config / "wisp.json").write_text(json.dumps({"brain": str(brain)}))
    listing = get(client, "/lessons").json()
    assert [(item["rule"], item["learned_alone"]) for item in listing["lessons"]] == [("responda curto", False), ("sempre em pt", True)]
    assert listing["pending"][0] == {"number": 1, "rule": "use tabelas", "date": "2025-02-01", "origin": "colheita", "learned_alone": True}
    assert post(client, "/lessons/confirm", number=1).json()["ok"]
    assert post(client, "/lessons/discard", number=1).json()["ok"]
    assert post(client, "/lessons/forget", number=1).json()["ok"]
    after = get(client, "/lessons").json()
    assert [item["rule"] for item in after["lessons"]] == ["sempre em pt", "use tabelas"] and after["pending"] == []
    assert post(client, "/lessons/forget", number=9).json()["ok"] is False
    assert post(client, "/lessons/explode", number=1).status_code == 400


def test_profile_save_passes_name_user_and_avatar(client, env):
    runner = env[2]({(*WISP, "setup", "profile"): ok(out=report("profile", summary="perfil pronto"))})
    answer = post(client, "/profile", name="Lia", user_name="Bia", avatar="C:/a.png").json()
    assert answer["summary"] == "Perfil pronto"
    assert runner.calls[0][3:] == ["setup", "profile", "--name", "Lia", "--user-name", "Bia", "--avatar", "C:/a.png", "--json"]
    assert "--language" not in runner.calls[0]
    assert post(client, "/profile", name="", user_name="Bia").status_code == 400
    assert post(client, "/profile", name="Lia", user_name=" ").status_code == 400


def test_profile_without_name_or_user_leaves_them_to_the_brain_manifest(client, env):
    runner = env[2]({(*WISP, "setup", "profile"): ok(out=report("profile", summary="perfil salvo"))})
    answer = post(client, "/profile").json()
    assert answer["summary"] == "Perfil salvo"
    assert runner.calls[0][3:] == ["setup", "profile", "--json"]


def test_telegram_connect_sends_the_token_on_stdin_never_on_the_command_line(client, env):
    checks = {"checks": [{"id": "telegram", "ok": False, "summary": "", "step": "telegram", "data": {"job": "installed"}}]}
    runner = env[2]({
        (*WISP, "setup", "telegram"): ok(out=report("telegram", "needs_user", "mande oi no grupo")),
        (*WISP, "doctor"): ok(out=json.dumps(checks)),
    })
    answer = post(client, "/telegram", action="connect", token=" 123:abc ").json()
    assert answer == {"ok": True, "message": "Mande oi no grupo", "token_stored": True, "configured": True}
    assert runner.calls[0] == [*WISP, "setup", "telegram", "--token-stdin", "--json"]
    assert runner.stdins[0] == b"123:abc"
    assert not any("123:abc" in part for call in runner.calls for part in call)
    assert runner.calls[1] == [*WISP, "doctor", "--json", "--only", "telegram"]


def test_telegram_failure_message_and_validation(client, env):
    env[2]()
    answer = post(client, "/telegram", action="discover").json()
    assert answer["ok"] is False and answer["message"] == "Não consegui falar com o Telegram. Tente de novo."
    assert post(client, "/telegram", action="connect", token=" ").status_code == 400
    assert post(client, "/telegram", action="drop").status_code == 400


def test_setup_steps_are_whitelisted_and_return_the_cli_report(client, env):
    runner = env[2]({(*WISP, "setup", "system"): ok(out=report("system", "needs_user", "termine o Git", waiting="git"))})
    answer = post(client, "/setup/system").json()
    assert answer["status"] == "needs_user" and answer["data"] == {"waiting": "git"}
    assert runner.calls == [[*WISP, "setup", "system", "--json"]]
    assert post(client, "/setup/telegram").status_code == 404
    assert post(client, "/setup/rm").status_code == 404


def test_doctor_passes_through_and_502s_when_the_cli_is_silent(client, env):
    runner = env[2]({(*WISP, "doctor"): ok(out=json.dumps({"version": 1, "checks": [{"id": "git", "ok": True}]}))})
    assert get(client, "/doctor", only="git").json()["checks"][0]["id"] == "git"
    assert runner.calls == [[*WISP, "doctor", "--json", "--only", "git"]]
    env[2]()
    assert get(client, "/doctor").status_code == 502


def test_login_opens_a_new_console_with_the_located_claude(client, env, monkeypatch):
    launched = []
    env[2]({(*WISP, "doctor"): ok(out=json.dumps({"checks": [{"id": "claude", "ok": True, "data": {"path": "C:/c/claude.exe"}}]}))})
    monkeypatch.setattr(subprocess, "Popen", lambda argv, **kw: launched.append((argv, kw)))
    assert post(client, "/setup/login").json()["ok"]
    argv, kw = launched[0]
    assert argv == ["C:/c/claude.exe", "auth", "login"]
    assert kw["creationflags"] == getattr(subprocess, "CREATE_NEW_CONSOLE", 0)


def test_login_without_the_agent_installed_says_so(client, env):
    env[2]({(*WISP, "doctor"): ok(out=json.dumps({"checks": [{"id": "claude", "ok": False, "data": {}}]}))})
    assert post(client, "/setup/login").json() == {"ok": False, "error": "O Claude não está instalado."}


def test_notices_merge_and_persist_known_keys_only(client, env):
    answer = post(client, "/notices", doNotDisturb=True, reply=False, bogus=True, update="no").json()
    assert answer["doNotDisturb"] is True and answer["reply"] is False and answer["update"] is True and "bogus" not in answer
    assert get(client, "/state").json()["notices"] == answer


def test_system_toasts_default_on_and_can_be_turned_off(client, env):
    assert get(client, "/state").json()["notices"]["systemToasts"] is True
    assert post(client, "/notices", systemToasts=False).json()["systemToasts"] is False
    assert get(client, "/state").json()["notices"]["systemToasts"] is False


def test_setup_finish_is_remembered(client, env):
    assert get(client, "/state").json()["setup_finished"] is False
    post(client, "/setup/finish")
    assert get(client, "/state").json()["setup_finished"] is True


def test_update_install_ignores_whatever_the_client_sends(client, env, monkeypatch):
    from wisp.serve.features.settings import updates

    asked = []
    release = {"tag_name": "windows-v0.2.0", "prerelease": True, "draft": False, "assets": [
        {"name": "Wisp-Setup.exe", "browser_download_url": f"https://github.com/{updates.REPOSITORY}/releases/download/windows-v0.2.0/Wisp-Setup.exe"}]}

    def fetch(url):
        asked.append(url)
        return json.dumps([release]).encode() if "/releases?" in url else b"bits"

    monkeypatch.setattr(updates, "fetch", fetch)
    monkeypatch.setattr(updates, "fetch_page", lambda url: (fetch(url), ""))
    monkeypatch.setattr(updates, "reveal_folder", lambda path: None)
    answer = post(client, "/updates/install", url="https://evil.example/a.exe", asset="calc.exe", sha256="0" * 64).json()
    assert answer["ok"] and answer["run"] is False
    assert not any("evil" in url for url in asked) and "sha256" not in answer


def test_update_check_route(client, env, monkeypatch):
    from wisp.serve.features.settings import updates

    monkeypatch.setattr(updates, "fetch_page", lambda url: (b"[]", ""))
    assert get(client, "/updates/check", current="0.1.0").json() == {"ok": True, "available": None}


def test_open_only_the_projects_own_github_pages(client, env, monkeypatch):
    import webbrowser

    from wisp.serve.features.settings import updates

    opened = []
    monkeypatch.setattr(webbrowser, "open", lambda url: opened.append(url) or True)
    assert post(client, "/open", url=f"https://github.com/{updates.REPOSITORY}/releases/tag/windows-v0.1.0").json() == {"ok": True}
    assert post(client, "/open", url="https://example.com").status_code == 400
    assert post(client, "/open", url=f"https://github.com/{updates.REPOSITORY}-evil/x").status_code == 400
    assert post(client, "/open", url="file:///C:/Windows/System32/calc.exe").status_code == 400
    assert opened == [f"https://github.com/{updates.REPOSITORY}/releases/tag/windows-v0.1.0"]


def brain_post(client, body):
    return client.post("/api/settings/setup/brain", headers=AUTH, json=body)


def test_setup_brain_passes_validated_path_and_detect_as_cli_args(client, env):
    runner = env[2]({(*WISP, "setup", "brain"): ok(out=report("brain"))})
    brain_post(client, dict(path="C:\\Users\\a\\brain"))
    brain_post(client, dict(path="/home/a/brain", detect=True))
    assert runner.calls == [
        [*WISP, "setup", "brain", "--json", "--path=C:\\Users\\a\\brain"],
        [*WISP, "setup", "brain", "--json", "--path=/home/a/brain", "--detect"],
    ]
    for bad in ({"path": "relative"}, {"detect": True}, {"path": "/a", "detect": "yes"}):
        assert brain_post(client, bad).status_code == 400
    assert len(runner.calls) == 2


def test_the_app_never_clones_a_brain(client, env):
    runner = env[2]({(*WISP, "setup", "brain"): ok(out=report("brain"))})
    for body in ({"clone": "https://x.test/b.git"}, {"path": "C:\\Users\\a\\brain", "clone": "https://x.test/b.git"}, {"clone": 3}):
        refused = brain_post(client, body)
        assert refused.status_code == 400
        assert "clona" in refused.json()["error"]
    assert runner.calls == []


def test_a_refused_brain_request_says_why_in_the_error_field(client, env):
    env[2]({})
    assert brain_post(client, {"path": "relative"}).json()["error"].startswith("use um caminho completo")


def test_state_no_longer_carries_brain_sync_and_the_route_is_gone(client, env):
    home, config, _ = env
    (config / "wisp.json").write_text(json.dumps({"version": 1, "brain": str(home / "nope")}))
    assert "brain_sync" not in get(client, "/state").json()
    assert post(client, "/brain/sync", on=True).status_code in (404, 405)


def test_pinned_conversations_keep_their_order_and_drop_junk(client, env):
    assert get(client, "/pins").json() == {"pins": []}
    answer = client.put("/api/settings/pins", headers=AUTH, json={"pins": ["b", "a", "b", 3, ""]}).json()
    assert answer == {"pins": ["b", "a"]}
    assert get(client, "/pins").json() == answer
    assert client.put("/api/settings/pins", headers=AUTH, json={"pins": "nope"}).json() == {"pins": []}


def test_pinned_conversations_are_capped(client, env):
    ids = [f"id{n}" for n in range(300)]
    answer = client.put("/api/settings/pins", headers=AUTH, json={"pins": ["x" * 201, *ids]}).json()
    assert answer["pins"] == ids[:200]
    assert get(client, "/pins").json() == answer


def test_brain_path_change_also_points_the_profile_memory_root_at_it(client, env):
    home, config, use = env
    old, new = str(home / "old"), str(home / "new")
    (config / "profile.json").write_text(json.dumps({"persona": {"name": "A", "language": "pt-BR"}, "blocks": {
        "memory": {"root": old, "extra": 1}, "tasks": {"file": str(home / "old" / "pendencias.md")}}}))
    use({(*WISP, "config", "set", "brain"): ok(out=report("config", summary="caminho salvo", path=new))})
    assert post(client, "/path", key="brain", value=new).json()["summary"] == "caminho salvo"
    saved = json.loads((config / "profile.json").read_text())
    assert saved["blocks"]["memory"] == {"root": new, "extra": 1}
    assert saved["blocks"]["tasks"]["file"] == str(home / "new" / "pendencias.md")


def test_brain_path_change_leaves_a_tasks_file_elsewhere_alone_and_a_wisp_dir_change_never_touches_the_profile(client, env):
    home, config, use = env
    elsewhere = str(home / "other" / "tarefas.md")
    (config / "profile.json").write_text(json.dumps({"blocks": {"memory": {"root": str(home / "old")}, "tasks": {"file": elsewhere}}}))
    use({(*WISP, "config", "set", "brain"): ok(out=report("config", path=str(home / "new"))),
         (*WISP, "config", "set", "wisp_dir"): ok(out=report("config", path=str(home / "w")))})
    post(client, "/path", key="brain", value=str(home / "new"))
    assert json.loads((config / "profile.json").read_text())["blocks"]["tasks"]["file"] == elsewhere
    before = (config / "profile.json").read_text()
    post(client, "/path", key="wisp_dir", value=str(home / "w"))
    assert (config / "profile.json").read_text() == before


def test_brain_path_change_with_a_profile_link_warns_and_writes_nothing(client, env):
    home, config, use = env
    target = home / "managed.json"
    target.write_text(json.dumps({"blocks": {"memory": {"root": "x"}}}))
    try:
        (config / "profile.json").symlink_to(target)
    except OSError:
        pytest.skip("symlinks need privileges on this machine")
    use({(*WISP, "config", "set", "brain"): ok(out=report("config", summary="caminho salvo", path=str(home / "new")))})
    answer = post(client, "/path", key="brain", value=str(home / "new")).json()
    assert "gerenciado fora do Wisp" in answer["summary"]
    assert json.loads(target.read_text())["blocks"]["memory"]["root"] == "x"


class FakeTasks:
    def __init__(self, create_exit=0, installed=False):
        self.calls, self.create_exit, self.installed = [], create_exit, installed

    def install(self, spec, *, load=True):
        self.calls.append(("install", spec, load))
        self.installed = self.create_exit == 0
        return [Detail("schtasks.exe /Create /TN x /XML y /F", self.create_exit, "Acesso negado" if self.create_exit else "")]

    def remove(self, label):
        self.calls.append(("remove", label))
        self.installed = False
        return [Detail("schtasks.exe /Delete /TN x /F", 1, "não existe")]

    def state(self, label):
        return JobState.INSTALLED if self.installed else JobState.NOT_INSTALLED


@pytest.fixture
def tasks(monkeypatch):
    fake = FakeTasks()
    monkeypatch.setattr(automations, "WINDOWS", True)
    monkeypatch.setattr(automations, "task_manager", lambda: fake)
    return fake


def test_learning_on_schedules_the_harvest_every_ten_minutes_and_off_removes_it(client, env, tasks):
    assert post(client, "/learn", on=True).json() == {"ok": True}
    kind, spec, load = tasks.calls[-1]
    assert kind == "install" and load is False
    assert spec.label == "ai.wisp.colher" and spec.interval_s == 600 and spec.keep_alive is False
    assert spec.program[-3:] == ["brain", "colher", "--if-due"]
    assert get(client, "/learn").json() == {"on": True, "scheduled": True}
    assert post(client, "/learn", on=False).json() == {"ok": True}
    assert tasks.calls[-1] == ("remove", "ai.wisp.colher")
    assert get(client, "/learn").json() == {"on": False, "scheduled": False}


def test_a_scheduler_that_refuses_is_said_but_the_preference_is_kept(client, env, tasks):
    _, config, _ = env
    tasks.create_exit = 1
    answer = post(client, "/learn", on=True).json()
    assert answer["ok"] is True and "Agendador de Tarefas recusou: Acesso negado" in answer["warning"]
    assert json.loads((config / "wisp.json").read_text())["brain_learn"] is True


def test_learn_status_is_unknown_where_there_is_no_task_scheduler(client, env):
    assert get(client, "/learn").json()["scheduled"] is None


def test_theme_saves_a_preset_or_validated_custom_colours_under_the_macs_keys(client, env):
    assert get(client, "/theme").json() == {"theme": "lime", "custom": None}
    assert post(client, "/theme", theme="blue").json()["theme"] == "blue"
    assert post(client, "/theme", theme="neon").json()["ok"] is False
    assert post(client, "/theme", theme="custom", custom={"accent": "#abc", "background": "#000000", "surface": "#111111"}).json()["error"] == "Use o formato #RRGGBB nas três cores."
    answer = post(client, "/theme", theme="custom", custom={"accent": "ff8800", "background": "#101010", "surface": "#1a1a1a"}).json()
    assert answer["ok"] and answer["custom"] == {"accent": "#FF8800", "background": "#101010", "surface": "#1A1A1A"}
    saved = store.read_settings()
    assert saved["theme"] == "custom" and saved["custom"]["accent"] == "#FF8800"
    assert get(client, "/state").json()["theme"]["theme"] == "custom"
    assert post(client, "/theme", reset=True).json() == {"ok": True, "theme": "lime", "custom": None}
    assert "custom" not in store.read_settings()


def test_a_preset_chosen_after_custom_keeps_the_custom_colours_for_later(client, env):
    post(client, "/theme", theme="custom", custom={"accent": "#FF8800", "background": "#101010", "surface": "#1A1A1A"})
    assert post(client, "/theme", theme="teal").json() == {"ok": True, "error": None, "theme": "teal", "custom": {"accent": "#FF8800", "background": "#101010", "surface": "#1A1A1A"}}


def test_a_corrupt_settings_file_is_kept_as_bad_and_the_state_says_so(client, env, monkeypatch):
    monkeypatch.setattr(store, "_recovery_note", None)
    store.settings_path().parent.mkdir(parents=True, exist_ok=True)
    store.settings_path().write_text("{ not json")
    note = get(client, "/state").json()["notice"]
    assert note.startswith("Os ajustes estavam corrompidos; guardei uma cópia em ") and note.endswith("settings.json.bad")
    assert store.settings_path().with_name("settings.json.bad").read_text() == "{ not json"
    assert not store.settings_path().exists()
    assert get(client, "/state").json()["notice"] == note


def _corrupt(text="{ not json"):
    store.settings_path().parent.mkdir(parents=True, exist_ok=True)
    store.settings_path().write_text(text)
    return store.settings_path().with_name("settings.json.bad")


def test_a_settings_file_that_cannot_be_read_is_never_renamed(client, env, monkeypatch):
    monkeypatch.setattr(store, "_recovery_note", None)
    bad = _corrupt()
    bad.write_text("earlier copy")
    real = type(bad).read_bytes

    def locked(self):
        if self.name == "settings.json":
            raise PermissionError("sharing violation")
        return real(self)

    with monkeypatch.context() as patched:
        patched.setattr(type(bad), "read_bytes", locked)
        assert get(client, "/state").json()["notice"] is None
    assert store.settings_path().read_text() == "{ not json"
    assert bad.read_text() == "earlier copy"


def test_a_file_that_becomes_valid_between_the_read_and_the_second_read_is_kept(client, env, monkeypatch):
    monkeypatch.setattr(store, "_recovery_note", None)
    bad = _corrupt('{"theme": "bl')  # a writer is half way through its save

    def finish_the_write(_seconds):
        store.settings_path().write_text('{"theme": "blue"}')

    monkeypatch.setattr(store.time, "sleep", finish_the_write)
    assert get(client, "/state").json()["notice"] is None
    assert json.loads(store.settings_path().read_text()) == {"theme": "blue"}
    assert not bad.exists()


def test_a_file_that_is_still_changing_is_not_renamed_either(client, env, monkeypatch):
    monkeypatch.setattr(store, "_recovery_note", None)
    bad = _corrupt('{"a":')
    monkeypatch.setattr(store.time, "sleep", lambda _s: store.settings_path().write_text('{"a": 1,'))
    assert get(client, "/state").json()["notice"] is None
    assert store.settings_path().exists() and not bad.exists()


def test_an_earlier_bad_copy_is_never_overwritten(client, env, monkeypatch):
    monkeypatch.setattr(store, "_recovery_note", None)
    monkeypatch.setattr(store.time, "sleep", lambda _s: None)
    bad = _corrupt("second corrupt file")
    bad.write_text("first corrupt file")
    note = get(client, "/state").json()["notice"]
    assert bad.read_text() == "first corrupt file"
    kept = [p for p in bad.parent.glob("settings.json.bad-*") if p.read_text() == "second corrupt file"]
    assert len(kept) == 1 and str(kept[0]) in note
    assert not store.settings_path().exists()


def test_a_binary_file_that_is_not_utf8_counts_as_corrupt(client, env, monkeypatch):
    monkeypatch.setattr(store, "_recovery_note", None)
    monkeypatch.setattr(store.time, "sleep", lambda _s: None)
    store.settings_path().parent.mkdir(parents=True, exist_ok=True)
    store.settings_path().write_bytes(b"\xff\xfe\x00bad")
    assert get(client, "/state").json()["notice"].startswith("Os ajustes estavam corrompidos")
    assert store.settings_path().with_name("settings.json.bad").read_bytes() == b"\xff\xfe\x00bad"


def test_an_empty_settings_file_is_not_corrupt(client, env, monkeypatch):
    monkeypatch.setattr(store, "_recovery_note", None)
    store.settings_path().parent.mkdir(parents=True, exist_ok=True)
    store.settings_path().write_text("")
    assert get(client, "/state").json()["notice"] is None
    assert store.settings_path().exists()


def test_a_settings_file_created_here_always_carries_the_theme_the_mac_requires(client, env):
    assert not store.settings_path().exists()
    store.write_settings({"pinnedConversations": ["a"]})
    assert json.loads(store.settings_path().read_text()) == {"pinnedConversations": ["a"], "theme": "lime"}
    store.settings_path().write_text("")
    store.write_settings({"notices": {"reply": False}})
    assert json.loads(store.settings_path().read_text())["theme"] == "lime"
    store.write_settings({"theme": "blue"})
    store.write_settings({"dashboardOrder": ["usage"]})
    assert json.loads(store.settings_path().read_text())["theme"] == "blue"


def test_a_write_is_refused_when_the_file_cannot_be_read_and_its_bytes_stay_as_they_were(client, env, monkeypatch):
    store.settings_path().parent.mkdir(parents=True, exist_ok=True)
    store.settings_path().write_text('{"theme": "blue", "pinnedConversations": ["keep"]}')
    before = store.settings_path().read_bytes()
    real = type(store.settings_path()).read_bytes

    def locked(self):
        if self.name == "settings.json":
            raise PermissionError("sharing violation")
        return real(self)

    with monkeypatch.context() as patched:
        patched.setattr(type(store.settings_path()), "read_bytes", locked)
        with pytest.raises(store.SettingsUnavailable, match="Não consegui ler o arquivo de ajustes"):
            store.write_settings({"notices": {"reply": False}})
        answer = post(client, "/notices", reply=False)
        assert answer.status_code == 409 and "Não salvei nada" in answer.json()["error"]
    assert store.settings_path().read_bytes() == before


def test_a_write_is_refused_over_a_corrupt_file_and_a_route_says_409_not_500(client, env):
    store.settings_path().parent.mkdir(parents=True, exist_ok=True)
    store.settings_path().write_bytes(b"{ not json")
    with pytest.raises(store.SettingsUnavailable, match="corrompido"):
        store.write_settings({"theme": "blue"})
    answer = post(client, "/theme", theme="blue")
    assert answer.status_code == 409 and "corrompido" in answer.json()["error"]
    store.settings_path().write_bytes(b"[1, 2]")
    with pytest.raises(store.SettingsUnavailable):
        store.write_settings({"theme": "blue"})
    assert store.settings_path().read_bytes() == b"[1, 2]"


def test_an_absent_or_empty_settings_file_is_seeded_with_the_theme_on_write(client, env):
    assert not store.settings_path().exists()
    assert post(client, "/notices", reply=False).status_code == 200
    assert json.loads(store.settings_path().read_text())["theme"] == "lime"
    store.settings_path().write_text("  \n")
    store.write_settings({"pinnedConversations": ["a"]})
    assert json.loads(store.settings_path().read_text()) == {"pinnedConversations": ["a"], "theme": "lime"}


def test_a_learn_path_the_scheduler_cannot_take_comes_back_as_a_warning_not_a_500(client, env, monkeypatch):
    from wisp.jobs import JobSpec
    from wisp.jobs.taskscheduler import TaskSchedulerJobs
    from wisp.paths import WispPaths as Paths

    _, config, _ = env
    spec = JobSpec(label="ai.wisp.colher", program=["C:\\100%\\wisp.exe", "brain"], env={}, log_path=config / "colher.log", keep_alive=False, interval_s=600)
    monkeypatch.setattr(automations, "WINDOWS", True)
    monkeypatch.setattr(automations, "colher_spec", lambda: spec)
    monkeypatch.setattr(automations, "task_manager", lambda: TaskSchedulerJobs(Paths.current(), Recorder(), user="u"))
    response = post(client, "/learn", on=True)
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True and "não consegui agendar a colheita" in body["warning"] and "%" in body["warning"]
    assert json.loads((config / "wisp.json").read_text())["brain_learn"] is True


def test_a_healthy_or_missing_settings_file_gives_no_notice(client, env, monkeypatch):
    monkeypatch.setattr(store, "_recovery_note", None)
    assert get(client, "/state").json()["notice"] is None
    store.write_settings({"theme": "blue"})
    assert get(client, "/state").json()["notice"] is None


def test_avatar_preview_follows_the_macs_rules(client, env, tmp_path):
    png = tmp_path / "a.png"
    png.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 10)
    ok = client.get("/api/settings/avatar-preview", headers=AUTH, params={"path": str(png)}).json()
    assert ok["ok"] and ok["data_url"].startswith("data:image/png;base64,")
    (tmp_path / "a.txt").write_text("x")
    assert client.get("/api/settings/avatar-preview", headers=AUTH, params={"path": str(tmp_path / "a.txt")}).json() == {"ok": False, "error": "Use uma imagem PNG, JPEG, GIF ou WebP."}
    assert client.get("/api/settings/avatar-preview", headers=AUTH, params={"path": str(tmp_path / "none.png")}).json()["error"] == "Não achei esse arquivo."
    big = tmp_path / "big.webp"
    big.write_bytes(b"0" * (5 * 1024 * 1024 + 1))
    assert client.get("/api/settings/avatar-preview", headers=AUTH, params={"path": str(big)}).json()["error"] == "A imagem passa de 5 MB."
    assert client.get("/api/settings/avatar-preview", headers=AUTH, params={"path": "relativo.png"}).json()["ok"] is False


def test_codex_gate_reads_wisp_codex_check(client, env):
    use = env[2]
    use({(*WISP, "codex", "check"): ok(out=json.dumps({"ready": False, "problem": "falta a trava", "project": None, "owned": []}), exit=1)})
    assert get(client, "/codex/gate").json() == {"ready": False, "problem": "falta a trava"}
    use({(*WISP, "codex", "check"): ok(out=json.dumps({"ready": True, "problem": None}))})
    assert get(client, "/codex/gate").json() == {"ready": True, "problem": None}
    use({(*WISP, "codex", "check"): ok(out="")})
    assert get(client, "/codex/gate").json() == {"ready": None, "problem": None}


def test_state_tells_when_a_session_that_asked_for_auto_was_refused(client, env):
    assert get(client, "/state").json()["auto_unavailable"] is False
    host_of(client).auto_unavailable = True
    assert get(client, "/state").json()["auto_unavailable"] is True


def test_topic_order_read_is_cheap_and_ignores_junk(client, env):
    assert get(client, "/topic-order").json() == {"order": []}
    store.write_settings({"telegramOrder": [3, True, "x", 9]})
    assert get(client, "/topic-order").json() == {"order": [3, 9]}


def test_hardware_gives_the_numbers_the_setup_shows(client, env):
    answer = get(client, "/hardware").json()
    assert isinstance(answer["chip"], str) and answer["chip"]
    assert isinstance(answer["free_disk"], int) and answer["free_disk"] > 0
    assert answer["memory"] is None or answer["memory"] > 0


def test_folder_route_gives_the_expanded_wisp_folder_for_show_in_explorer(client, env):
    home, config, _ = env
    (config / "wisp.json").write_text(json.dumps({"wisp_dir": str(home / "Wisp")}))
    assert get(client, "/folder").json() == {"path": str(home / "Wisp")}


def test_a_session_that_asked_for_auto_marks_the_host_when_the_cli_answers_another_mode():
    from types import SimpleNamespace

    from wisp.serve.claude_session import ConversationSession as ClaudeSession

    said = []
    session = SimpleNamespace(_session_mode="auto", host=SimpleNamespace(auto_unavailable=False), _publish=lambda *a, **k: said.append(k))
    ClaudeSession._reported_mode(session, "default")
    assert session.host.auto_unavailable is True and said
    ClaudeSession._reported_mode(session, "auto")
    assert session.host.auto_unavailable is False
    other = SimpleNamespace(_session_mode="default", host=SimpleNamespace(auto_unavailable=True), _publish=lambda *a, **k: said.append(k))
    ClaudeSession._reported_mode(other, "default")
    assert other.host.auto_unavailable is True


def _old_meeting(home, name="2026-01-01 daily", text="audio"):
    folder = home / "Wisp" / "reunioes" / name
    folder.mkdir(parents=True, exist_ok=True)
    file = folder / "notas.md"
    file.write_text(text)
    old = time.time() - 3600
    for path in (file, folder):
        os.utime(path, (old, old))
    return folder


def test_state_counts_the_meetings_left_in_the_old_folder(client, env):
    home, config, _ = env
    (config / "wisp.json").write_text(json.dumps({"wisp_dir": str(home / "Novo")}))
    assert get(client, "/state").json()["pending_meetings"] == 0
    _old_meeting(home)
    assert get(client, "/state").json()["pending_meetings"] == 1
    (config / "wisp.json").write_text(json.dumps({"wisp_dir": str(home / "Wisp")}))
    assert get(client, "/state").json()["pending_meetings"] == 0


def test_meetings_move_runs_the_cli_step_and_answers_with_what_is_left(client, env):
    home, config, use = env
    (config / "wisp.json").write_text(json.dumps({"wisp_dir": str(home / "Novo")}))
    _old_meeting(home)
    use({(*WISP, "folder", "migrate", "--reunioes", "--json"): ok(out=report("folder-migrate", summary="1 itens movidos"))})
    assert post(client, "/meetings/move").json() == {"ok": True, "summary": "1 itens movidos", "pending": 1}


def test_meetings_move_failure_is_a_sentence_not_a_crash(client, env):
    _, _, use = env
    use({(*WISP, "folder", "migrate", "--reunioes", "--json"): ok(out=report("folder-migrate", status="failed", summary="há uma reunião sendo gravada; espere terminar e tente de novo"))})
    answer = post(client, "/meetings/move").json()
    assert answer["ok"] is False and answer["summary"].startswith("Há uma reunião sendo gravada")


def test_meetings_move_for_real_moves_without_overwriting(client, env):
    home, config, _ = env
    (config / "wisp.json").write_text(json.dumps({"wisp_dir": str(home / "Novo")}))
    _old_meeting(home, "um", "velho")
    _old_meeting(home, "dois", "fica")
    taken = home / "Novo" / "reunioes" / "dois"
    taken.mkdir(parents=True)
    (taken / "notas.md").write_text("do destino")
    answer = post(client, "/meetings/move").json()
    assert answer["ok"] is True, answer
    assert (home / "Novo" / "reunioes" / "um" / "notas.md").read_text() == "velho"
    assert (taken / "notas.md").read_text() == "do destino"
    assert (home / "Wisp" / "reunioes" / "dois" / "notas.md").read_text() == "fica"
