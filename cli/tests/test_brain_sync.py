import json
import os
import subprocess
import sys
import time
from dataclasses import replace

import pytest

from wisp import brain_sync
from wisp.cli import main
from wisp.config import WispConfig, save_config
from wisp.paths import WispPaths
from wisp.runner import SubprocessRunner


def git(path, *args, check=True):
    done = subprocess.run(["git", "-C", str(path), *args], capture_output=True, text=True, check=check)
    return done.stdout.strip()


@pytest.fixture(autouse=True)
def clean_git(tmp_path, monkeypatch):
    global_config = tmp_path / "gitconfig"
    global_config.write_text("[init]\n\tdefaultBranch = main\n")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(global_config))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")


@pytest.fixture
def repos(tmp_path):
    origin = tmp_path / "origin.git"
    subprocess.run(["git", "init", "--bare", "-q", "-b", "main", str(origin)], check=True)
    seed = tmp_path / "seed"
    subprocess.run(["git", "clone", "-q", str(origin), str(seed)], check=True, capture_output=True)
    git(seed, "config", "user.name", "Seed")
    git(seed, "config", "user.email", "seed@localhost")
    (seed / "pendencias.md").write_text("# Pendências\n")
    git(seed, "add", "-A")
    git(seed, "commit", "-q", "-m", "start")
    git(seed, "push", "-q", "-u", "origin", "main")
    mine, other = tmp_path / "mine", tmp_path / "other"
    for clone in (mine, other):
        subprocess.run(["git", "clone", "-q", str(origin), str(clone)], check=True, capture_output=True)
    git(other, "config", "user.name", "Other")
    git(other, "config", "user.email", "other@localhost")
    return origin, mine, other


def run_sync(fake_home, brain, mode="both", **config):
    cfg = WispConfig(brain=str(brain), user_name="Ada", **{"brain_sync": True, **config})
    return brain_sync.sync(cfg, WispPaths.current(), SubprocessRunner(), mode, 60)


def other_pushes(other, name, text):
    (other / name).write_text(text)
    git(other, "add", "-A")
    git(other, "commit", "-q", "-m", f"other: {name}")
    git(other, "push", "-q", "origin", "main")


def test_pull_brings_the_other_clones_commit(fake_home, repos):
    _, mine, other = repos
    other_pushes(other, "nota.md", "da outra máquina\n")
    result = run_sync(fake_home, mine, "pull")
    assert (result.status, result.pulled, result.pushed) == ("ok", True, False)
    assert (mine / "nota.md").read_text() == "da outra máquina\n"


def test_push_commits_local_changes_and_sends_them(fake_home, repos):
    origin, mine, _ = repos
    (mine / "local.md").write_text("escrito aqui\n")
    result = run_sync(fake_home, mine, "push")
    assert (result.status, result.pushed) == ("ok", True)
    assert git(origin, "log", "-1", "--format=%s", "main").startswith("sync: ")
    assert "local.md" in git(origin, "ls-tree", "-r", "--name-only", "main")
    assert git(mine, "status", "--porcelain") == ""


def test_both_directions_in_one_run(fake_home, repos):
    origin, mine, other = repos
    other_pushes(other, "a.md", "a\n")
    (mine / "b.md").write_text("b\n")
    result = run_sync(fake_home, mine)
    assert (result.status, result.pulled, result.pushed) == ("ok", True, True)
    files = git(origin, "ls-tree", "-r", "--name-only", "main").splitlines()
    assert {"a.md", "b.md"} <= set(files)


def test_conflict_aborts_cleanly_and_keeps_both_sides(fake_home, repos):
    origin, mine, other = repos
    other_pushes(other, "pendencias.md", "# Pendências\nlinha da outra\n")
    remote_head = git(origin, "rev-parse", "main")
    (mine / "pendencias.md").write_text("# Pendências\nlinha minha\n")
    result = run_sync(fake_home, mine)
    assert result.status == "conflict" and result.exit_code == brain_sync.EXIT_CONFLICT
    assert result.conflicts == ["pendencias.md"]
    assert not (mine / ".git" / "rebase-merge").exists() and not (mine / ".git" / "rebase-apply").exists()
    assert git(origin, "rev-parse", "main") == remote_head
    assert git(mine, "log", "-1", "--format=%s").startswith("sync: ")
    assert (mine / "pendencias.md").read_text() == "# Pendências\nlinha minha\n"
    assert git(mine, "show", "origin/main:pendencias.md") == "# Pendências\nlinha da outra"
    assert git(mine, "status", "--porcelain") == ""


def test_secret_file_is_never_committed_or_pushed(fake_home, repos):
    origin, mine, _ = repos
    (mine / "chaves.md").write_text("k " + "sk-" + "a1b2c3d4" * 4 + "\n")
    (mine / "ok.md").write_text("pode subir\n")
    result = run_sync(fake_home, mine)
    assert result.status == "ok" and result.pushed
    files = git(origin, "ls-tree", "-r", "--name-only", "main").splitlines()
    assert "ok.md" in files and "chaves.md" not in files
    assert (mine / "chaves.md").exists()
    assert "chaves.md" not in git(mine, "log", "--name-only", "--format=")


def test_a_fresh_lock_stops_a_second_run_and_a_stale_one_is_taken_over(fake_home, repos):
    _, mine, _ = repos
    paths = WispPaths.current()
    paths.state.mkdir(parents=True, exist_ok=True)
    lock = paths.state / brain_sync.LOCK_NAME
    lock.write_text(f"{os.getpid()}\n{time.time()}")
    (mine / "x.md").write_text("x\n")
    assert run_sync(fake_home, mine).status == "locked"
    assert git(mine, "status", "--porcelain") != ""
    lock.write_text(f"{os.getpid()}\n{time.time() - brain_sync.LOCK_STALE_S - 5}")
    assert run_sync(fake_home, mine).status == "ok"
    assert not lock.exists()


def test_a_lock_left_by_a_dead_process_does_not_block(fake_home, repos):
    _, mine, _ = repos
    paths = WispPaths.current()
    paths.state.mkdir(parents=True, exist_ok=True)
    dead = subprocess.Popen([sys.executable, "-c", "pass"])
    dead.wait()
    assert not brain_sync._pid_alive(dead.pid) and brain_sync._pid_alive(os.getpid())
    lock = paths.state / brain_sync.LOCK_NAME
    lock.write_text(f"{dead.pid}\n{time.time()}")
    assert run_sync(fake_home, mine).status == "ok"


def test_a_long_timeout_stretches_how_long_a_live_lock_is_respected(fake_home):
    lock = WispPaths.current().state / brain_sync.LOCK_NAME
    lock.parent.mkdir(parents=True, exist_ok=True)
    lock.write_text(f"{os.getpid()}\n{time.time() - 700}")
    assert brain_sync._lock_stale(lock, 120) is True
    assert brain_sync._lock_stale(lock, 900) is False


def test_the_lock_is_released_after_a_run(fake_home, repos):
    _, mine, _ = repos
    run_sync(fake_home, mine)
    assert not (WispPaths.current().state / brain_sync.LOCK_NAME).exists()


def test_without_origin_or_git_it_is_a_clean_no_op(fake_home, tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    assert run_sync(fake_home, plain).message == "sem remoto"
    subprocess.run(["git", "init", "-q", str(plain)], check=True)
    (plain / "a.md").write_text("a\n")
    result = run_sync(fake_home, plain)
    assert (result.status, result.exit_code, result.message) == ("no_remote", 0, "sem remoto")
    assert git(plain, "status", "--porcelain") != ""


def test_switched_off_does_nothing(fake_home, repos):
    _, mine, _ = repos
    (mine / "x.md").write_text("x\n")
    assert run_sync(fake_home, mine, brain_sync=False).status == "disabled"
    assert git(mine, "status", "--porcelain") != ""


def test_a_failed_pull_is_reported_and_loses_nothing(fake_home, repos, tmp_path):
    origin, mine, _ = repos
    git(mine, "remote", "set-url", "origin", str(tmp_path / "gone.git"))
    (mine / "x.md").write_text("x\n")
    result = run_sync(fake_home, mine)
    assert result.status == "failed" and result.exit_code == brain_sync.EXIT_FAILED
    assert git(mine, "status", "--porcelain") == ""


def test_the_state_file_records_the_last_run(fake_home, repos):
    _, mine, _ = repos
    run_sync(fake_home, mine)
    state = brain_sync.read_state(WispPaths.current())
    assert state["status"] == "ok" and state["ok_at"] == state["at"]


def test_command_prints_json_and_exits_by_result(fake_home, repos, capsys):
    _, mine, other = repos
    save_config(WispConfig(brain=str(mine), brain_sync=True))
    other_pushes(other, "n.md", "n\n")
    assert main(["brain", "sync", "--pull", "--json"]) == 0
    out = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert out["status"] == "ok" and out["pulled"] is True


def test_command_accepts_the_bare_verb_the_bot_appends(fake_home, repos, capsys):
    _, mine, _ = repos
    save_config(WispConfig(brain=str(mine), brain_sync=True))
    assert main(["brain", "sync", "push"]) == 0
    assert capsys.readouterr().out.startswith("brain sync: ")


def test_hooks_leave_an_external_sync_command_alone(fake_home, repos):
    from wisp.config import TelegramConfig

    _, mine, other = repos
    other_pushes(other, "n.md", "n\n")
    cfg = WispConfig(brain=str(mine), telegram=TelegramConfig(chat_id=1, user_id=1, token_file="t", brain_sync_cmd="sync.sh"), brain_sync=True)
    assert brain_sync.wants_hooks(cfg) is False
    assert brain_sync.hook_pull(cfg, WispPaths.current()) == 0
    assert not (mine / "n.md").exists()


def test_hook_pull_pulls_and_never_raises(fake_home, repos):
    _, mine, other = repos
    other_pushes(other, "n.md", "n\n")
    assert brain_sync.hook_pull(WispConfig(brain=str(mine), brain_sync=True), WispPaths.current()) == 0
    assert (mine / "n.md").exists()
    assert brain_sync.hook_pull(WispConfig(brain=str(mine / "missing"), brain_sync=True), WispPaths.current()) == 0


def test_hook_push_starts_a_detached_push(fake_home, repos, monkeypatch):
    _, mine, _ = repos
    started = []
    monkeypatch.setattr(brain_sync.subprocess, "Popen", lambda argv, **kw: started.append((argv, kw)))
    assert brain_sync.hook_push(WispConfig(brain=str(mine), brain_sync=True), WispPaths.current()) == 0
    argv, kw = started[0]
    assert argv[-4:] == ["brain", "sync", "--push", "--json"] and kw["stdout"] == subprocess.DEVNULL


def test_the_periodic_job_runs_every_five_minutes(fake_home):
    from xml.etree import ElementTree as ET

    from wisp.jobs.taskscheduler import describe_schedule, render_xml

    spec = brain_sync.job_spec(replace(WispPaths.current(), state=fake_home / "state"))
    xml = render_xml(spec, r"PC\ana")
    ns = {"t": "http://schemas.microsoft.com/windows/2004/02/mit/task"}
    root = ET.fromstring(xml.split("?>", 1)[1])
    assert root.find("t:Triggers/t:TimeTrigger/t:Repetition/t:Interval", ns).text == "PT5M"
    assert root.find("t:Triggers/t:LogonTrigger", ns) is None
    assert root.find("t:Settings/t:RestartOnFailure", ns) is None
    assert describe_schedule(xml)[0] == "a cada 5 min"
    assert spec.program[1:] == ["brain", "sync"]
    assert root.find("t:Actions/t:Exec/t:Command", ns).text == "conhost.exe"
    assert root.find("t:Actions/t:Exec/t:Arguments", ns).text.startswith("--headless cmd.exe /d /s /c ")


def test_files_left_unmerged_are_reported_and_never_committed_or_pushed(fake_home, repos):
    origin, mine, other = repos
    other_pushes(other, "pendencias.md", "# Pendências\nlinha da outra\n")
    (mine / "pendencias.md").write_text("# Pendências\nlinha minha\n")
    git(mine, "add", "-A")
    git(mine, "-c", "user.name=Ada", "-c", "user.email=ada@localhost", "commit", "-q", "-m", "local")
    git(mine, "fetch", "-q")
    git(mine, "-c", "user.name=Ada", "-c", "user.email=ada@localhost", "merge", "origin/main", check=False)
    assert git(mine, "diff", "--name-only", "--diff-filter=U") == "pendencias.md"
    (mine / "outro.md").write_text("novo\n")
    head, remote = git(mine, "rev-parse", "HEAD"), git(origin, "rev-parse", "main")
    result = run_sync(fake_home, mine)
    assert result.status == "conflict" and result.conflicts == ["pendencias.md"]
    assert git(mine, "rev-parse", "HEAD") == head and git(origin, "rev-parse", "main") == remote
    assert "<<<<<<<" in (mine / "pendencias.md").read_text()
    assert "outro.md" not in git(mine, "diff", "--cached", "--name-only")


def test_mac_defaults_to_no_sync_and_windows_to_sync(monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin")
    assert WispConfig().brain_sync is False
    monkeypatch.setattr(sys, "platform", "win32")
    assert WispConfig().brain_sync is True


def test_an_external_sync_command_blocks_hooks_and_the_job_but_ours_does_not():
    from wisp.config import TelegramConfig

    def cfg(command):
        return WispConfig(brain_sync=True, telegram=TelegramConfig(chat_id=1, user_id=1, token_file="t", brain_sync_cmd=command))

    assert brain_sync.wants_hooks(cfg("~/bin/brain-sync")) is False
    assert brain_sync.wants_hooks(cfg(None)) is True
    assert brain_sync.wants_hooks(cfg(r"C:\v\Scripts\wisp.exe brain sync")) is True
    assert brain_sync.wants_hooks(WispConfig(brain_sync=False)) is False


class FakeJobs:
    def __init__(self, installed):
        self.installed, self.calls = installed, []

    def state(self, label):
        from wisp.jobs import JobState

        return JobState.INSTALLED if self.installed else JobState.NOT_INSTALLED

    def install(self, spec, *, load=True):
        self.calls.append(("install", spec.label, load))
        self.installed = True
        return []

    def remove(self, label):
        self.calls.append(("remove", label))
        self.installed = False
        return []


def test_ensure_job_checks_the_real_task_and_reinstalls_when_missing(fake_home, repos, monkeypatch):
    _, mine, _ = repos
    jobs = FakeJobs(installed=False)
    monkeypatch.setattr(brain_sync, "_jobs", lambda paths, runner: jobs)
    cfg = WispConfig(brain=str(mine), brain_sync=True)
    paths = WispPaths.current()
    brain_sync._mark_job(paths, True)  # a stale note must not be trusted
    brain_sync.ensure_job(cfg, paths, SubprocessRunner())
    assert jobs.calls == [("install", brain_sync.JOB_LABEL, False)]
    brain_sync.ensure_job(cfg, paths, SubprocessRunner())
    assert len(jobs.calls) == 1


def test_ensure_job_skips_an_external_sync_and_a_brain_without_origin(fake_home, repos, tmp_path, monkeypatch):
    from wisp.config import TelegramConfig

    _, mine, _ = repos
    jobs = FakeJobs(installed=False)
    monkeypatch.setattr(brain_sync, "_jobs", lambda paths, runner: jobs)
    external = WispConfig(brain=str(mine), brain_sync=True, telegram=TelegramConfig(chat_id=1, user_id=1, token_file="t", brain_sync_cmd="sync.sh"))
    brain_sync.ensure_job(external, WispPaths.current(), SubprocessRunner())
    plain = tmp_path / "plain"
    plain.mkdir()
    subprocess.run(["git", "init", "-q", str(plain)], check=True)
    brain_sync.ensure_job(WispConfig(brain=str(plain), brain_sync=True), WispPaths.current(), SubprocessRunner())
    assert jobs.calls == []


def test_turning_it_off_removes_the_task_and_on_puts_it_back(fake_home, repos, monkeypatch):
    _, mine, _ = repos
    jobs = FakeJobs(installed=True)
    monkeypatch.setattr(brain_sync, "_jobs", lambda paths, runner: jobs)
    save_config(WispConfig(brain=str(mine), brain_sync=True))
    brain_sync.set_enabled(False, WispPaths.current(), SubprocessRunner())
    assert jobs.calls == [("remove", brain_sync.JOB_LABEL)]
    brain_sync.set_enabled(True, WispPaths.current(), SubprocessRunner())
    assert jobs.calls[-1] == ("install", brain_sync.JOB_LABEL, False)


def test_the_pull_hook_does_not_touch_the_task_scheduler(fake_home, repos, monkeypatch):
    _, mine, _ = repos
    monkeypatch.setattr(brain_sync, "_jobs", lambda paths, runner: pytest.fail("the hook must not install jobs"))
    assert brain_sync.hook_pull(WispConfig(brain=str(mine), brain_sync=True), WispPaths.current()) == 0


def test_the_detached_push_has_no_console_and_prefers_pythonw(fake_home, repos, tmp_path, monkeypatch):
    _, mine, _ = repos
    venv = tmp_path / "venv"
    venv.mkdir()
    (venv / "python.exe").write_text("")
    (venv / "pythonw.exe").write_text("")
    monkeypatch.setattr(sys, "executable", str(venv / "python.exe"))
    monkeypatch.setattr(sys, "platform", "win32")
    assert brain_sync.push_argv() == [str(venv / "pythonw.exe"), "-m", "wisp", "brain", "sync", "--push", "--json"]
    (venv / "pythonw.exe").unlink()
    assert brain_sync.push_argv()[0] == str(venv / "python.exe")
    monkeypatch.setattr(brain_sync.compat, "IS_WINDOWS", True)
    monkeypatch.setattr(subprocess, "CREATE_NO_WINDOW", 0x08000000, raising=False)
    monkeypatch.setattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200, raising=False)
    flags = brain_sync._detached()["creationflags"]
    assert flags == 0x08000000 | 0x200
    assert not flags & 0x8  # DETACHED_PROCESS


@pytest.mark.skipif(sys.platform != "win32", reason="console flags exist on Windows only")
def test_the_runner_starts_children_without_a_console(monkeypatch):
    seen = {}
    real = subprocess.Popen

    def spy(*args, **kw):
        seen.update(kw)
        return real(*args, **kw)

    monkeypatch.setattr(subprocess, "Popen", spy)
    SubprocessRunner().run([sys.executable, "-c", "pass"])
    assert seen["creationflags"] & subprocess.CREATE_NO_WINDOW and seen["creationflags"] & subprocess.CREATE_NEW_PROCESS_GROUP
