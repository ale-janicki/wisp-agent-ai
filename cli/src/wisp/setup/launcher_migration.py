import json
import os
import re
import sys
from pathlib import Path

from wisp.config import WispConfig, load_config
from wisp.fsops import atomic_write
from wisp.paths import WispPaths, launcher
from wisp.serve.guards import hook_program, quote_command
from wisp.setup.codex import sync_codex
from wisp.setup.harness import runtime_wisp

MCP_SERVERS = (("wisp-brain", "brain"), ("wisp-email", "email"))


def _same_path(a: object, b: str) -> bool:
    return isinstance(a, str) and a.replace("\\", "/").lower() == b.replace("\\", "/").lower()


def _mode(path: Path) -> int:
    return os.stat(path).st_mode & 0o777


def _read_json(path: Path) -> tuple[dict, str] | None:
    try:
        text = path.read_text("utf-8")
        data = json.loads(text)
    except (OSError, ValueError):
        return None
    return (data, text) if isinstance(data, dict) else None


def _save(path: Path, data: dict, original: str) -> None:
    text = json.dumps(data, indent=2, ensure_ascii=False) + ("\n" if original.endswith("\n") else "")
    atomic_write(path, text.encode(), mode=_mode(path))


def migrate_claude_json(path: Path, old: str, new: list[str]) -> bool:
    """Registered MCP servers that Wisp wrote with the old launcher start the new one."""
    loaded = _read_json(path)
    servers = loaded[0].get("mcpServers") if loaded else None
    if not isinstance(servers, dict):
        return False
    changed = False
    for name, server in MCP_SERVERS:
        entry = servers.get(name)
        if isinstance(entry, dict) and _same_path(entry.get("command"), old) and entry.get("args") == ["mcp", server]:
            entry["command"], entry["args"] = new[0], [*new[1:], "mcp", server]
            changed = True
    if changed:
        _save(path, loaded[0], loaded[1])
    return changed


def _swap(value: object, old: re.Pattern[str], new: str) -> str | None:
    match = old.match(value) if isinstance(value, str) else None
    return new + value[match.end():] if match else None


def migrate_settings(path: Path, old: str, new: list[str]) -> bool:
    """Hook commands and Bash rules Wisp wrote with the old launcher use the new one."""
    loaded = _read_json(path)
    if not loaded:
        return False
    data = loaded[0]
    program = hook_program(old, "win32")
    hook_old = re.compile(re.escape(quote_command(old, "win32")) + r"(?= hook )", re.IGNORECASE)
    rule_old = re.compile(r"Bash\(" + re.escape(quote_command(old, "win32")) + r"(?= )", re.IGNORECASE)
    changed = False
    hooks = data.get("hooks")
    for groups in hooks.values() if isinstance(hooks, dict) else ():
        for group in groups if isinstance(groups, list) else ():
            inner = group.get("hooks") if isinstance(group, dict) else None
            for hook in inner if isinstance(inner, list) else ():
                swapped = _swap(hook.get("command") if isinstance(hook, dict) else None, hook_old, program)
                if swapped is not None:
                    hook["command"] = swapped
                    changed = True
    permissions = data.get("permissions")
    for key in ("allow", "ask") if isinstance(permissions, dict) else ():
        rules = permissions.get(key)
        for index, rule in enumerate(rules if isinstance(rules, list) else ()):
            swapped = _swap(rule, rule_old, f"Bash({program}")
            if swapped is not None:
                rules[index] = swapped
                changed = True
    if changed:
        _save(path, data, loaded[1])
    return changed


def migrate_codex(paths: WispPaths, cfg: WispConfig, old: str) -> bool:
    """The managed block of the Codex config is rendered again, which respects a block the user edited."""
    config = paths.home / ".codex" / "config.toml"
    try:
        text = config.read_text("utf-8")
    except (OSError, UnicodeDecodeError):
        return False
    if old.replace("\\", "/").lower() not in text.replace("\\\\", "/").replace("\\", "/").lower():
        return False
    return sync_codex(paths, cfg, dry_run=False).state == "updated"


def migrate_launchers(paths: WispPaths, cfg: WispConfig | None = None) -> list[str]:
    """Windows only: names of the files moved from Scripts\\wisp.exe, which uv cannot replace while it runs, to python -m wisp."""
    if sys.platform != "win32":
        return []
    old = runtime_wisp(paths)
    new = launcher(old, "win32")
    done = []
    if migrate_claude_json(paths.home / ".claude.json", old, new):
        done.append(".claude.json")
    if migrate_settings(paths.home / ".claude" / "settings.json", old, new):
        done.append("settings.json")
    if cfg is None:
        try:
            cfg = load_config()
        except (ValueError, TypeError, OSError):
            cfg = WispConfig()
    if migrate_codex(paths, cfg, old):
        done.append("codex config.toml")
    return done
