from __future__ import annotations

import os
import threading
from collections.abc import Callable
from pathlib import Path

from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

from .vault import Vault

Snapshot = dict[str, tuple[int, int] | None]


class VaultWatcher(FileSystemEventHandler):
    """
    Continuous watch of the vault (ReadDirectoryChangesW on Windows), the counterpart of the Mac's FSEvents stream. It only says "something moved":
    `wake` is called from the observer thread and the caller rescans, so the published paths always come from `snapshot`/`diff`, never from the
    event payload. Nothing runs while the vault is quiet. Hidden entries (.git, .obsidian, dot files) never wake it, like `snapshot`.
    """

    def __init__(self, root: Path, wake: Callable[[], None]):
        self.root = str(root)
        self.wake = wake
        self.observer = Observer()
        self.observer.schedule(self, self.root, recursive=True)
        self.observer.start()

    def on_any_event(self, event: FileSystemEvent) -> None:
        if event.event_type == "opened" or event.event_type == "closed_no_write":
            return
        paths = [event.src_path, getattr(event, "dest_path", "")]
        if any(self.visible(os.fsdecode(p)) for p in paths if p):
            self.wake()

    def visible(self, path: str) -> bool:
        try:
            rel = os.path.relpath(path, self.root)
        except ValueError:
            return False
        parts = rel.replace(os.sep, "/").split("/")
        return rel != "." and parts[0] != ".." and not any(part.startswith(".") for part in parts)

    def stop(self) -> None:
        # Observer.stop() waits for the OS emitter to wake up (~1 s on Windows); never on the event loop.
        threading.Thread(target=self.observer.stop, name="brain-watch-stop", daemon=True).start()


def snapshot(vault: Vault) -> Snapshot:
    found: Snapshot = {}
    for current, dirs, names in os.walk(vault.root):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        base = os.path.relpath(current, vault.root).replace(os.sep, "/")
        prefix = "" if base == "." else base + "/"
        for directory in dirs:
            found[prefix + directory] = None
        for name in names:
            if name.startswith("."):
                continue
            try:
                info = os.stat(os.path.join(current, name))
            except OSError:
                continue
            found[prefix + name] = (info.st_mtime_ns, info.st_size)
    return found


def diff(before: Snapshot, after: Snapshot) -> list[str]:
    changed = {rel for rel in before.keys() | after.keys() if before.get(rel, "-") != after.get(rel, "-")}
    return sorted(changed)
