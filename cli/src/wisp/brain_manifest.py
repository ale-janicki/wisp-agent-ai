"""The brain describes itself in <brain>/wisp/brain.json: persona, user, language and where its own key notes live."""
import json
import unicodedata
from pathlib import Path, PurePosixPath, PureWindowsPath

MANIFEST_REL = Path("wisp") / "brain.json"
TEXT_FIELDS = ("persona", "user", "language")
PATH_FIELDS = ("soul", "index", "tasks")
FIELDS = TEXT_FIELDS + PATH_FIELDS
FORBIDDEN_IN_TEXT = ("<!--", "-->", "{{", "}}")
DEFAULT_INDEX = "index.md"
DEFAULT_TASKS = "pendencias.md"


def manifest_path(brain: Path) -> Path:
    return Path(brain) / MANIFEST_REL


def _clean(key: str, value: object) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if any(unicodedata.category(ch) in ("Cc", "Cf", "Zl", "Zp") for ch in text):
        return None
    if key in PATH_FIELDS:
        win, posix = PureWindowsPath(text), PurePosixPath(text)
        parts = {part.lower() for part in (*win.parts, *posix.parts)}
        if win.is_absolute() or win.drive or win.root or posix.is_absolute() or ".." in parts or ".git" in parts:
            return None
    elif any(token in text for token in FORBIDDEN_IN_TEXT):
        return None
    return text


def _raw(brain: Path) -> dict | None:
    try:
        data = json.loads(manifest_path(brain).read_text("utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def read_manifest(brain: Path) -> dict | None:
    data = _raw(brain)
    if data is None:
        return None
    return {key: text for key in FIELDS if (text := _clean(key, data.get(key))) is not None}


def write_manifest(brain: Path, data: dict) -> dict:
    """Merges `data` into the brain's manifest (fields not passed stay as they are) and returns what is on disk."""
    current = _raw(brain) or {}
    for key in FIELDS:
        if data.get(key) is None:
            continue
        text = _clean(key, data[key])
        if text is None:
            raise ValueError(f"valor inválido para {key} no manifesto do cérebro")
        current[key] = text
    path = manifest_path(brain)
    text = json.dumps(current, indent=2, ensure_ascii=False) + "\n"
    if _raw(brain) != current or not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")
    return current


def resolve_brain_files(brain: Path, manifest: dict | None) -> tuple[Path, Path, Path | None]:
    """(index, tasks, soul or None); the index and tasks default to index.md and pendencias.md."""
    declared = {key: _clean(key, (manifest or {}).get(key)) for key in PATH_FIELDS}
    brain = Path(brain)
    soul = brain / declared["soul"] if declared["soul"] else None
    return brain / (declared["index"] or DEFAULT_INDEX), brain / (declared["tasks"] or DEFAULT_TASKS), soul
