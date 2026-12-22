import json
import sys

import pytest

from wisp.paths import launcher
from wisp.serve.guards import guard_settings, hook_program
from wisp.harness_merge import block_digest
from wisp.setup.codex import CONFIG_KEY, render_config_block
from wisp.setup.harness import _is_ours
from wisp.setup.launcher_migration import migrate_claude_json, migrate_codex, migrate_settings
from wisp.paths import WispPaths

OLD = "C:\\Users\\rita\\AppData\\Local\\wisp\\runtime\\venv\\Scripts\\wisp.exe"
NEW = ["C:\\Users\\rita\\AppData\\Local\\wisp\\runtime\\venv\\Scripts\\python.exe", "-m", "wisp"]
OLD_HOOK = '"C:/Users/rita/AppData/Local/Wisp/runtime/venv/Scripts/wisp.exe" hook guard-secrets'
NEW_HOOK = '"C:/Users/rita/AppData/Local/wisp/runtime/venv/Scripts/python.exe" -m wisp hook guard-secrets'


def test_windows_runs_the_venv_interpreter_with_the_module_instead_of_the_launcher_exe():
    assert launcher(OLD, "win32") == NEW
    assert launcher("/opt/wisp/venv/bin/wisp", "darwin") == ["/opt/wisp/venv/bin/wisp"]
    assert launcher("/opt/wisp/venv/bin/wisp", "linux") == ["/opt/wisp/venv/bin/wisp"]


def test_hook_commands_follow_the_launcher_on_windows_and_stay_on_the_mac():
    assert hook_program(OLD, "win32") == '"C:/Users/rita/AppData/Local/wisp/runtime/venv/Scripts/python.exe" -m wisp'
    commands = [h["command"] for g in guard_settings(OLD, "win32")["hooks"]["PreToolUse"] for h in g["hooks"]]
    assert commands[0] == NEW_HOOK
    mac = guard_settings("/opt/me/.local/bin/wisp", "darwin")["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
    assert mac == "'/opt/me/.local/bin/wisp' hook guard-secrets"


def test_the_registered_server_is_recognised_in_both_forms():
    old_out = f"wisp-brain:\n  Command: {OLD}\n  Args: mcp brain\n"
    new_out = f"wisp-brain:\n  Command: {NEW[0]}\n  Args: -m wisp mcp brain\n"
    assert _is_ours(old_out, OLD, "brain") and _is_ours(new_out, OLD, "brain") if sys.platform == "win32" else True
    assert not _is_ours(new_out, OLD, "email") if sys.platform == "win32" else True


def _claude_json(fake_home, extra=None):
    servers = {
        "wisp-email": {"type": "stdio", "command": OLD, "args": ["mcp", "email"], "env": {}},
        "wisp-brain": {"type": "stdio", "command": OLD.replace("\\wisp\\", "\\Wisp\\"), "args": ["mcp", "brain"], "env": {}},
        "other": {"type": "stdio", "command": OLD, "args": ["mcp", "email", "--x"]},
        **(extra or {}),
    }
    path = fake_home / ".claude.json"
    path.write_text(json.dumps({"numStartups": 3, "mcpServers": servers, "z": {"é": [1, 2]}}, indent=2, ensure_ascii=False) + "\n", "utf-8")
    return path


def test_claude_json_entries_wisp_wrote_move_and_everything_else_is_kept(fake_home):
    path = _claude_json(fake_home)
    before = json.loads(path.read_text("utf-8"))
    assert migrate_claude_json(path, OLD, NEW) is True
    after = json.loads(path.read_text("utf-8"))
    assert after["mcpServers"]["wisp-email"] == {"type": "stdio", "command": NEW[0], "args": ["-m", "wisp", "mcp", "email"], "env": {}}
    assert after["mcpServers"]["wisp-brain"]["args"] == ["-m", "wisp", "mcp", "brain"]
    assert after["mcpServers"]["other"] == before["mcpServers"]["other"]
    assert {k: v for k, v in after.items() if k != "mcpServers"} == {k: v for k, v in before.items() if k != "mcpServers"}
    assert list(after) == list(before) and list(after["mcpServers"]) == list(before["mcpServers"])
    assert path.read_text("utf-8").endswith("\n") and "é" in path.read_text("utf-8")


def test_claude_json_migration_is_idempotent_and_ignores_servers_it_does_not_own(fake_home):
    path = _claude_json(fake_home)
    assert migrate_claude_json(path, OLD, NEW) is True
    done = path.read_bytes()
    assert migrate_claude_json(path, OLD, NEW) is False
    assert path.read_bytes() == done
    foreign = fake_home / "f.json"
    foreign.write_text(json.dumps({"mcpServers": {"wisp-brain": {"command": "mine.exe", "args": ["mcp", "brain"]}}}))
    assert migrate_claude_json(foreign, OLD, NEW) is False
    assert migrate_claude_json(fake_home / "missing.json", OLD, NEW) is False
    broken = fake_home / "b.json"
    broken.write_text("{nope")
    assert migrate_claude_json(broken, OLD, NEW) is False and broken.read_text() == "{nope"


def _settings(fake_home):
    settings = {
        "model": "opus",
        "permissions": {
            "allow": ['Bash("C:/Users/rita/AppData/Local/Wisp/runtime/venv/Scripts/wisp.exe" topic:*)', "Bash(git status:*)"],
            "ask": ["Bash(wisp agenda criar-evento:*)"],
        },
        "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [
            {"type": "command", "command": OLD_HOOK},
            {"type": "command", "command": '"C:/tools/mine.exe" hook guard-secrets'},
            {"type": "command", "command": "echo hi"},
        ]}], "UserPromptSubmit": [{"hooks": [{"type": "command", "command": OLD_HOOK.replace("guard-secrets", "recall"), "timeout": 5}]}]},
    }
    path = fake_home / "settings.json"
    path.write_text(json.dumps(settings, indent=2) + "\n", "utf-8")
    return path, settings


def test_settings_hooks_and_rules_wisp_wrote_move_and_the_users_own_stay(fake_home):
    path, before = _settings(fake_home)
    assert migrate_settings(path, OLD, NEW) is True
    after = json.loads(path.read_text("utf-8"))
    hooks = after["hooks"]["PreToolUse"][0]["hooks"]
    assert hooks[0] == {"type": "command", "command": NEW_HOOK}
    assert hooks[1:] == before["hooks"]["PreToolUse"][0]["hooks"][1:]
    assert after["hooks"]["UserPromptSubmit"][0]["hooks"][0] == {
        "type": "command", "command": NEW_HOOK.replace("guard-secrets", "recall"), "timeout": 5}
    assert after["permissions"]["allow"] == [
        'Bash("C:/Users/rita/AppData/Local/wisp/runtime/venv/Scripts/python.exe" -m wisp topic:*)', "Bash(git status:*)"]
    assert after["permissions"]["ask"] == before["permissions"]["ask"] and after["model"] == "opus"


def test_settings_migration_is_idempotent(fake_home):
    path, _ = _settings(fake_home)
    assert migrate_settings(path, OLD, NEW) is True
    done = path.read_bytes()
    assert migrate_settings(path, OLD, NEW) is False
    assert path.read_bytes() == done


@pytest.mark.skipif(sys.platform != "win32", reason="the launcher only changes on Windows")
def test_codex_block_wisp_rendered_is_rendered_again_with_the_module(fake_home):
    codex = fake_home / ".codex"
    codex.mkdir()
    paths = WispPaths.for_os("Windows", fake_home, {})
    old = str(paths.runtime / "venv" / "Scripts" / "wisp.exe")
    stale = render_config_block(old).replace(json.dumps(launcher(old)[0]), json.dumps(old)).replace('"-m", "wisp", ', "")
    assert "wisp.exe" in stale and '["mcp", "brain"]' in stale
    (codex / "config.toml").write_text('model = "gpt"\n\n' + stale, "utf-8")
    paths.config.mkdir(parents=True)
    (paths.config / "harness-installed.json").write_text(json.dumps({"version": 1, "files": {CONFIG_KEY: block_digest(stale)}}))
    from wisp.config import WispConfig
    brain = fake_home / "brain"
    brain.mkdir()
    assert migrate_codex(paths, WispConfig(brain=str(brain)), old) is True
    text = (codex / "config.toml").read_text("utf-8")
    assert 'model = "gpt"' in text and "python.exe" in text and '"-m", "wisp", "mcp", "brain"' in text and "wisp.exe" not in text
    assert migrate_codex(paths, WispConfig(brain=str(brain)), old) is False
