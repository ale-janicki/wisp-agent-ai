from pathlib import PurePosixPath

from wisp.config import WispConfig
from wisp.doctor import is_windows, locate_claude, locate_git, run_doctor
from wisp.paths import WispPaths
from wisp.runner import FakeRunner, RunResult

VER = "\nMicrosoft Windows [Version 10.0.22631.4460]\n"


def _paths(home):
    return WispPaths.for_os("Windows", home, {"APPDATA": str(home / "AppData/Roaming"), "LOCALAPPDATA": str(home / "AppData/Local")})


def _ok(argv, out="", exit=0):
    return RunResult(list(argv), exit, out, "")


def _by_id(checks):
    return {c.id: c for c in checks}


def _runner(**scripted):
    script = {("cmd.exe", "/c", "ver"): _ok(["cmd.exe"], VER)}
    script.update({tuple(k.split("|")): v for k, v in scripted.items()})
    return FakeRunner(script)


def test_windows_paths_are_recognised_and_mac_paths_are_not(fake_home):
    assert is_windows(_paths(fake_home))
    assert not is_windows(WispPaths.for_os("Darwin", PurePosixPath(fake_home.as_posix()), {}))


def test_windows_check_list_has_no_mac_only_checks(fake_home):
    checks = run_doctor(_runner(), _paths(fake_home), WispConfig())
    assert [c.id for c in checks] == ["os", "git", "claude", "claude_login", "brain", "harness", "telegram", "profile"]
    assert [c.step for c in checks if c.step] == ["system", "system", "login", "brain", "harness", "telegram", "profile"]
    assert _by_id(checks)["os"].ok and _by_id(checks)["os"].summary == "Windows 10.0.22631"


def test_old_windows_is_refused(fake_home):
    runner = _runner(**{"cmd.exe|/c|ver": _ok([], "Microsoft Windows [Version 6.3.9600]")})
    check = _by_id(run_doctor(runner, _paths(fake_home), WispConfig()))["os"]
    assert not check.ok and check.summary == "o Wisp pede Windows 10 ou mais"


def test_git_check_runs_git_version(fake_home):
    runner = _runner(**{"git|--version": _ok([], "git version 2.47.0.windows.1\n")})
    check = _by_id(run_doctor(runner, _paths(fake_home), WispConfig(), {"git"}))["git"]
    assert check.ok and check.data["path"] == "git"
    missing = _by_id(run_doctor(_runner(), _paths(fake_home), WispConfig(), {"git"}))["git"]
    assert not missing.ok and missing.summary == "falta o Git"


def test_locate_git_finds_the_program_files_install_when_path_is_stale(fake_home, monkeypatch):
    monkeypatch.setenv("ProgramFiles", r"C:\Program Files")
    wanted = r"C:\Program Files\Git\cmd\git.exe"
    runner = FakeRunner({(wanted, "--version"): _ok([], "git version 2")})
    assert locate_git(runner) == wanted


def test_native_claude_in_local_bin_wins_over_npm(fake_home):
    paths = _paths(fake_home)
    native = str(paths.home / ".local/bin/claude.exe")
    runner = FakeRunner({(native, "--version"): _ok([], "2.1\n")})
    found = locate_claude(paths, WispConfig(), runner)
    assert str(found) == native


def test_npm_native_binary_is_found_and_flagged_npm(fake_home):
    paths = _paths(fake_home)
    npm_exe = str(paths.config.parent / "npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe")
    runner = FakeRunner({(npm_exe, "--version"): _ok([], "2.1\n")})
    checks = _by_id(run_doctor(runner, paths, WispConfig(), {"claude"}))
    assert checks["claude"].ok and checks["claude"].data == {"path": npm_exe, "kind": "npm"}


def test_cmd_shim_alone_does_not_count_as_installed_agent(fake_home):
    paths = _paths(fake_home)
    shim = str(paths.config.parent / "npm/claude.cmd")
    runner = FakeRunner({(shim, "--version"): _ok([], "2.1\n")})
    check = _by_id(run_doctor(runner, paths, WispConfig(), {"claude"}))["claude"]
    assert not check.ok
    assert check.data == {"kind": "npm-shim", "path": shim}
    assert "nativa" in check.summary


def test_claude_login_uses_the_native_binary(fake_home):
    paths = _paths(fake_home)
    native = str(paths.home / ".local/bin/claude.exe")
    runner = FakeRunner({
        (native, "--version"): _ok([], "2.1\n"),
        (native, "auth", "status", "--json"): _ok([], '{"loggedIn": true, "authMethod": "claude.ai", "subscriptionType": "pro"}'),
    })
    login = _by_id(run_doctor(runner, paths, WispConfig(), {"claude_login"}))["claude_login"]
    assert login.ok and login.data == {"authMethod": "claude.ai", "subscriptionType": "pro"}


def _harness_setup(fake_home):
    paths = _paths(fake_home)
    paths.config.mkdir(parents=True, exist_ok=True)
    (paths.config / "harness-installed.json").write_text("{}")
    native = str(paths.home / ".local/bin/claude.exe")
    ours = str(paths.runtime / "venv/Scripts/wisp.exe")
    return paths, native, ours


def _mcp(ours, server):
    return _ok([], f"wisp-{server}:\n  Command: {ours}\n  Args: mcp {server}\n")


def test_harness_needs_the_brain_and_email_servers_registered_as_ours(fake_home):
    paths, native, ours = _harness_setup(fake_home)
    both = {
        (native, "--version"): _ok([], "2.1\n"),
        (native, "mcp", "get", "wisp-brain"): _mcp(ours, "brain"),
        (native, "mcp", "get", "wisp-email"): _mcp(ours, "email"),
    }
    check = _by_id(run_doctor(FakeRunner(both), paths, WispConfig(), {"harness"}))["harness"]
    assert check.ok and check.summary == "ferramentas do Claude instaladas"
    gone = {k: v for k, v in both.items() if k[-1] != "wisp-brain"}
    check = _by_id(run_doctor(FakeRunner(gone), paths, WispConfig(), {"harness"}))["harness"]
    assert not check.ok and check.step == "harness" and check.data == {"missing": "wisp-brain"}
    foreign = {**both, (native, "mcp", "get", "wisp-email"): _ok([], "wisp-email:\n  Command: other.exe\n  Args: mcp email\n")}
    check = _by_id(run_doctor(FakeRunner(foreign), paths, WispConfig(), {"harness"}))["harness"]
    assert not check.ok and check.data == {"missing": "wisp-email"}


def test_harness_is_not_ready_without_claude_or_without_the_manifest(fake_home):
    paths, native, ours = _harness_setup(fake_home)
    check = _by_id(run_doctor(FakeRunner({}), paths, WispConfig(), {"harness"}))["harness"]
    assert not check.ok and check.summary == "as ferramentas do Claude ainda não foram instaladas"
    (paths.config / "harness-installed.json").unlink()
    runner = FakeRunner({(native, "--version"): _ok([], "2.1\n"), (native, "mcp", "get", "wisp-brain"): _mcp(ours, "brain"), (native, "mcp", "get", "wisp-email"): _mcp(ours, "email")})
    assert not _by_id(run_doctor(runner, paths, WispConfig(), {"harness"}))["harness"].ok


def test_telegram_state_comes_from_the_task_scheduler(fake_home):
    from wisp.config import TelegramConfig
    cfg = WispConfig(telegram=TelegramConfig(1, 2, "tok"))
    row = ",".join(f'"{c}"' for c in ["PC", "\\ai.wisp.bot", "N/A", "Running", "x", "x", "267009", "a", "c", "N/A", "N/A", "Enabled"])
    runner = _runner(**{"schtasks.exe|/Query": _ok([], row)})
    check = _by_id(run_doctor(runner, _paths(fake_home), cfg, {"telegram"}))["telegram"]
    assert check.ok and check.data == {"job": "running"}


def test_codex_is_optional_and_found_in_npm_folder(fake_home):
    paths = _paths(fake_home)
    shim = str(paths.config.parent / "npm/codex.cmd")
    runner = FakeRunner({(shim, "--version"): _ok([], "codex 1\n"), (shim, "login", "status"): _ok([], "ok")})
    checks = _by_id(run_doctor(runner, paths, WispConfig(), {"codex", "codex_login"}))
    assert checks["codex"].ok and checks["codex_login"].ok


def test_the_system_decides_not_the_path_type(monkeypatch):
    from pathlib import PureWindowsPath

    import wisp.paths

    monkeypatch.setattr(wisp.paths, "Path", PureWindowsPath)
    assert not is_windows(WispPaths.for_os("Darwin", PureWindowsPath("C:/Users/x"), {}))
    assert is_windows(WispPaths.for_os("Windows", PureWindowsPath("C:/Users/x"), {}))
