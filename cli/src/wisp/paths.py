import os
import platform
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath


@dataclass(frozen=True)
class WispPaths:
    home: Path
    config: Path
    runtime: Path
    state: Path
    bin: Path
    launch_agents: Path | None
    system: str = ""

    @staticmethod
    def for_os(system: str, home: Path, env: Mapping[str, str]) -> "WispPaths":
        if system == "Windows":
            windows_path = Path if sys.platform == "win32" else PureWindowsPath
            roaming = windows_path(env.get("APPDATA") or home / "AppData/Roaming")
            local = windows_path(env.get("LOCALAPPDATA") or home / "AppData/Local") / "wisp"
            return WispPaths(home, roaming / "wisp", local / "runtime", local / "state", local / "bin", None, system)
        config = Path(env.get("XDG_CONFIG_HOME") or home / ".config")
        state = Path(env.get("XDG_STATE_HOME") or home / ".local/state")
        data = Path(env.get("XDG_DATA_HOME") or home / ".local/share")
        launch_agents = home / "Library/LaunchAgents" if system == "Darwin" else None
        return WispPaths(home, config / "wisp", data / "wisp/runtime", state / "wisp", home / ".local/bin", launch_agents,
                         system)

    @staticmethod
    def current() -> "WispPaths":
        return WispPaths.for_os(platform.system(), Path.home(), os.environ)


def venv_bin(venv: Path) -> Path:
    return venv / ("Scripts" if sys.platform == "win32" else "bin")


def exe(name: str) -> str:
    return f"{name}.exe" if sys.platform == "win32" else name


def launcher(binary: str, platform: str | None = None) -> list[str]:
    """Command that starts the Wisp CLI. On Windows uv replaces Scripts\\wisp.exe on every update and cannot while it runs,
    so long-lived callers (MCP servers, hooks) start the venv interpreter with the module instead."""
    name = binary.replace("\\", "/").rsplit("/", 1)[-1].lower()
    if (platform or sys.platform) != "win32" or name != "wisp.exe":
        return [binary]
    return [str(PureWindowsPath(binary).with_name("python.exe")), "-m", "wisp"]


def resources_root() -> Path:
    env = os.environ.get("WISP_RESOURCES")
    return Path(env) if env else Path(__file__).resolve().parents[3]


def clean_path(s: str) -> Path:
    """What a user typed or pasted as a path: spaces and one pair of surrounding quotes dropped, ~ expanded."""
    text = s.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1].strip()
    return Path(text).expanduser()


def is_full_path(s: str) -> bool:
    text = str(s).strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1].strip()
    if text.startswith(("/", "~", "\\\\")):
        return True
    return len(text) >= 3 and text[0].isascii() and text[0].isalpha() and text[1] == ":" and text[2] in (chr(92), "/")


def full_path_hint() -> str:
    if sys.platform == "win32":
        return "use um caminho completo (por exemplo C:\\Users\\voce\\Wisp)"
    return "use um caminho completo (começando com / ou ~)"
