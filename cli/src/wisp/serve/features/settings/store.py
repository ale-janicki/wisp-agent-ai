import contextlib
import json
import os
import re
import time
from pathlib import Path

from wisp.config import WispConfig, load_config, save_config
from wisp.fsops import atomic_write
from wisp.paths import WispPaths
from wisp.serve.store import data_dir

CHOICES = ("default", "auto", "bypassPermissions")
MODE_CHOICE = {"default": "default", "manual": "default", "auto": "auto", "bypassPermissions": "bypassPermissions"}
MAX_PINS = 200
MAX_PIN_LENGTH = 200
NOTICE_KINDS = ("reply", "telegram", "reminder", "update", "approval", "meeting", "invite")
NOTICE_DEFAULTS = {**dict.fromkeys(NOTICE_KINDS, True), "doNotDisturb": False, "systemToasts": True}


def config() -> WispConfig:
    try:
        return load_config()
    except (ValueError, TypeError, OSError):
        return WispConfig()


def set_brain_learn(on: bool) -> None:
    cfg = load_config()
    cfg.brain_learn = on
    save_config(cfg)


def profile_path() -> Path:
    return Path(WispPaths.current().config) / "profile.json"


def profile_is_link() -> bool:
    return profile_path().is_symlink()


def read_profile() -> dict | None:
    try:
        value = json.loads(profile_path().read_text("utf-8"))
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def blocks() -> dict:
    found = (read_profile() or {}).get("blocks")
    return found if isinstance(found, dict) else {}


def set_memory_root(root: str) -> bool | None:
    """Point `blocks.memory.root` of the profile at the new brain; the tasks file follows when it sat in the old root.
    None when the profile is a link managed elsewhere (nothing is written), False when there is no usable profile."""
    path = profile_path()
    if path.is_symlink():
        return None
    profile = read_profile()
    if profile is None:
        return False
    blocks = profile.get("blocks") if isinstance(profile.get("blocks"), dict) else {}
    memory = blocks.get("memory") if isinstance(blocks.get("memory"), dict) else {}
    old = memory.get("root")
    memory["root"] = root
    blocks["memory"] = memory
    tasks = blocks.get("tasks")
    if isinstance(old, str) and isinstance(tasks, dict) and isinstance(tasks.get("file"), str) and _same_path(tasks["file"], str(Path(old) / "pendencias.md")):
        tasks["file"] = str(Path(root) / "pendencias.md")
    profile["blocks"] = blocks
    atomic_write(path, json.dumps(profile, indent=2, ensure_ascii=False, sort_keys=True) + "\n", mode=0o600)
    return True


def _same_path(a: str, b: str) -> bool:
    return os.path.normcase(os.path.normpath(Path(a).expanduser())) == os.path.normcase(os.path.normpath(Path(b).expanduser()))


def settings_path() -> Path:
    return data_dir() / "settings.json"


def read_settings() -> dict:
    try:
        value = json.loads(settings_path().read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


class SettingsUnavailable(Exception):
    """settings.json cannot be merged into without losing what is in it; the message is the sentence for the user."""


UNREADABLE = "Não consegui ler o arquivo de ajustes (está em uso ou sem permissão). Não salvei nada para não perder o que está lá."
CORRUPT = "O arquivo de ajustes está corrompido. Não salvei nada; abra os Ajustes para o Wisp guardar uma cópia e recomeçar."


def existing_settings(path: Path | None = None) -> dict:
    """What is in settings.json for a merge: {} for an absent or empty file; an error for one that cannot be read or is not a JSON object."""
    try:
        raw = (path or settings_path()).read_bytes()
    except FileNotFoundError:
        return {}
    except OSError as error:
        raise SettingsUnavailable(UNREADABLE) from error
    if not raw.strip():
        return {}
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise SettingsUnavailable(CORRUPT) from error
    if not isinstance(value, dict):
        raise SettingsUnavailable(CORRUPT)
    return value


def write_settings(patch: dict) -> None:
    merged = {**existing_settings(), **patch}
    for key in [k for k, v in merged.items() if v is None]:
        del merged[key]
    # The Mac decodes `theme` as a required key: a file this app creates must never fail that decode.
    if not isinstance(merged.get("theme"), str):
        merged["theme"] = DEFAULT_THEME
    atomic_write(settings_path(), json.dumps(merged, indent=2, ensure_ascii=False, sort_keys=True) + "\n", mode=0o600)


def claude_default_mode() -> str | None:
    base = os.environ.get("CLAUDE_CONFIG_DIR")
    folder = Path(base).expanduser() if base else Path.home() / ".claude"
    try:
        mode = json.loads((folder / "settings.json").read_text("utf-8"))["permissions"]["defaultMode"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return mode if isinstance(mode, str) and mode else None


def permission() -> dict:
    wisp_mode = read_settings().get("permissionMode")
    profile_mode = ((read_profile() or {}).get("agent") or {}).get("permissionMode")
    claude = claude_default_mode()
    link = profile_is_link()
    for source, mode in (("wisp", wisp_mode), ("profile", profile_mode)):
        if isinstance(mode, str) and mode in MODE_CHOICE:
            return {"choice": MODE_CHOICE[mode], "source": source, "claude_mode": None, "profile_is_link": link}
    if claude:
        return {"choice": MODE_CHOICE.get(claude), "source": "claude", "claude_mode": claude, "profile_is_link": link}
    return {"choice": "default", "source": "standard", "claude_mode": None, "profile_is_link": link}


def set_permission(choice: str) -> str | None:
    if choice not in CHOICES:
        return "Escolha inválida."
    if profile_is_link():
        write_settings({"permissionMode": choice})
        return None
    path = profile_path()
    try:
        profile = json.loads(path.read_text("utf-8")) if path.exists() else {}
    except (OSError, ValueError):
        profile = None
    if not isinstance(profile, dict):
        return "Não consegui salvar no perfil: o perfil existente não tem o formato esperado"
    if not isinstance(profile.get("persona"), dict):
        profile["persona"] = {"name": "Wisp", "language": "pt-BR"}
    agent = profile.get("agent") if isinstance(profile.get("agent"), dict) else {}
    agent.setdefault("cwd", "~")
    agent["permissionMode"] = choice
    profile["agent"] = agent
    try:
        atomic_write(path, json.dumps(profile, indent=2, ensure_ascii=False, sort_keys=True) + "\n", mode=0o600)
    except OSError as error:
        return f"Não consegui salvar no perfil: {error.strerror or type(error).__name__}"
    with contextlib.suppress(OSError, SettingsUnavailable):
        write_settings({"permissionMode": None})
    return None


def notices() -> dict:
    saved = read_settings().get("notices")
    saved = saved if isinstance(saved, dict) else {}
    return {key: saved[key] if isinstance(saved.get(key), bool) else default for key, default in NOTICE_DEFAULTS.items()}


def set_notices(patch: dict) -> dict:
    current = notices()
    current.update({key: value for key, value in patch.items() if key in NOTICE_DEFAULTS and isinstance(value, bool)})
    write_settings({"notices": current})
    return current


THEME_PRESETS = ("lime", "teal", "blue", "violet", "pink", "orange", "red", "mono")
DEFAULT_THEME = "lime"
CUSTOM_THEME = "custom"
CUSTOM_COLORS = ("accent", "background", "surface")
_HEX = re.compile(r"^#?([0-9a-fA-F]{6})$")


def _custom_theme(value: object) -> dict | None:
    if not isinstance(value, dict):
        return None
    found = {}
    for name in CUSTOM_COLORS:
        match = _HEX.match(value[name].strip()) if isinstance(value.get(name), str) else None
        if match is None:
            return None
        found[name] = "#" + match.group(1).upper()
    return found


def theme() -> dict:
    """The saved colours, the Mac's `theme` and `custom` keys; a bad or unknown value falls back to the default preset."""
    saved = read_settings()
    custom = _custom_theme(saved.get("custom"))
    name = saved.get("theme")
    if name == CUSTOM_THEME and custom is not None:
        return {"theme": CUSTOM_THEME, "custom": custom}
    return {"theme": name if name in THEME_PRESETS else DEFAULT_THEME, "custom": custom}


def set_theme(name: object, custom: object = None) -> str | None:
    """Save a preset or the custom colours; the sentence of what is wrong, or None."""
    if name == CUSTOM_THEME:
        colors = _custom_theme(custom)
        if colors is None:
            return "Use o formato #RRGGBB nas três cores."
        write_settings({"theme": CUSTOM_THEME, "custom": colors})
        return None
    if name not in THEME_PRESETS:
        return "Tema desconhecido."
    write_settings({"theme": name})
    return None


def restore_theme() -> None:
    write_settings({"theme": DEFAULT_THEME, "custom": None})


RECHECK_AFTER = 0.2


def _is_settings(raw: bytes) -> bool:
    try:
        return isinstance(json.loads(raw.decode("utf-8")), dict)
    except (UnicodeDecodeError, ValueError):
        return False


def _bad_name(path: Path) -> Path:
    """settings.json.bad, or a stamped sibling when that one is taken: an earlier copy is never replaced."""
    first = path.with_name("settings.json.bad")
    if not first.exists():
        return first
    stamp = time.strftime("%Y%m%d-%H%M%S")
    for n in range(1000):
        candidate = path.with_name(f"settings.json.bad-{stamp}" + (f"-{n}" if n else ""))
        if not candidate.exists():
            return candidate
    return path.with_name(f"settings.json.bad-{stamp}-{time.time_ns()}")


def recover_settings() -> str | None:
    """A settings.json whose bytes were read and are not a JSON object is set aside as settings.json.bad and the defaults come back (the Mac's lastRecoveryNote).
    A file that cannot be read at all (locked, no permission) is left alone, and so is one that changes or becomes valid on a second read."""
    path = settings_path()
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    if not raw.strip() or _is_settings(raw):
        return None
    time.sleep(RECHECK_AFTER)  # a writer in the middle of its save looks corrupt for a moment
    try:
        again = path.read_bytes()
    except OSError:
        return None
    if again != raw or _is_settings(again):
        return None
    bad = _bad_name(path)
    try:
        os.replace(path, bad)
    except OSError:
        return "Os ajustes estão corrompidos e não consegui guardar uma cópia."
    return f"Os ajustes estavam corrompidos; guardei uma cópia em {bad}"


_recovery_note: str | None = None


def settings_notice() -> str | None:
    """The recovery note, kept for the rest of the session so the page that shows it can be reloaded."""
    global _recovery_note
    note = recover_settings()
    if note:
        _recovery_note = note
    return _recovery_note


def pinned_conversations() -> list[str]:
    saved = read_settings().get("pinnedConversations")
    return [k for k in saved if isinstance(k, str)] if isinstance(saved, list) else []


def set_pinned_conversations(keys: object) -> list[str]:
    clean: list[str] = []
    for key in keys if isinstance(keys, list) else []:
        if isinstance(key, str) and 0 < len(key) <= MAX_PIN_LENGTH and key not in clean:
            clean.append(key)
        if len(clean) >= MAX_PINS:
            break
    write_settings({"pinnedConversations": clean})
    return clean


def setup_finished() -> bool:
    return isinstance(read_settings().get("setupFinishedAt"), str)


def finish_setup(now: str) -> None:
    write_settings({"setupFinishedAt": now})
