import json
import logging
import os
import sys
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path

from wisp.brain_index import LOG_MARKERS
from wisp.fsops import atomic_write
from wisp.paths import WispPaths

log = logging.getLogger(__name__)


@dataclass
class TelegramConfig:
    chat_id: int
    user_id: int
    token_file: str
    topics_rel: str = "wisp/topicos"
    state_dir: str = "~/.local/state/wisp/bot"
    hosting: str = "solo"
    brain_sync_cmd: str | None = None
    alert_cmd: str | None = None
    pair: dict | None = None


@dataclass
class WispConfig:
    version: int = 1
    user_name: str = ""
    persona: str = "Wisp"
    language: str = "pt-BR"
    brain: str | None = None
    wisp_dir: str = "~/Wisp"
    claude_bin: str | None = None
    brain_learn: bool = True
    brain_sync: bool = field(default_factory=lambda: sys.platform == "win32")
    codex_bin: str | None = None
    recall_tokens: int = 6000
    brain_log_markers: list[str] = field(default_factory=lambda: list(LOG_MARKERS))
    telegram: TelegramConfig | None = None
    telegram_token_at: int | None = None


def _known(cls, raw: dict) -> dict:
    names = {f.name for f in fields(cls)}
    return {k: v for k, v in raw.items() if k in names}


def _checked(data: dict) -> None:
    tokens = data.get("recall_tokens")
    if "recall_tokens" in data and (not isinstance(tokens, int) or isinstance(tokens, bool) or tokens < 0):
        log.warning("recall_tokens must be an integer >= 0, got %r; using the default", tokens)
        del data["recall_tokens"]
    markers = data.get("brain_log_markers")
    if "brain_log_markers" in data and (not isinstance(markers, list) or not all(isinstance(m, str) for m in markers)):
        log.warning("brain_log_markers must be a list of strings, got %r; using the default", markers)
        del data["brain_log_markers"]


def _default_path() -> Path:
    env = os.environ.get("WISP_CONFIG")
    return Path(env) if env else WispPaths.current().config / "wisp.json"


def load_config(path: Path | None = None) -> WispConfig:
    path = path or _default_path()
    if not path.exists():
        return WispConfig()
    raw = json.loads(path.read_text())
    telegram = raw.get("telegram")
    data = _known(WispConfig, raw)
    _checked(data)
    data["telegram"] = TelegramConfig(**_known(TelegramConfig, telegram)) if telegram else None
    return WispConfig(**data)


def is_unreadable(path: Path | None = None) -> bool:
    """True when the config file exists but cannot be parsed: a step must refuse instead of saving defaults over it."""
    try:
        load_config(path)
    except (ValueError, TypeError, OSError):
        return True
    return False


def save_config(cfg: WispConfig, path: Path | None = None) -> None:
    atomic_write(path or _default_path(), json.dumps(asdict(cfg), indent=2, ensure_ascii=False) + "\n", mode=0o600)
