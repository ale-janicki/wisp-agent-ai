from __future__ import annotations

import json
import logging
import queue
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Callable, Protocol

from . import images
from .store import (MAX_TEXT_BYTES, ClipboardStore, ClipItem, fingerprint, kind_of, opted_out, should_capture,
                    thumbnail_name)

log = logging.getLogger(__name__)
POLL_SECONDS = 0.5
EXPIRY_SECONDS = 600.0
MAX_IMAGE_BYTES = 25_000_000
SLIM_IDLE_SECONDS = 30.0
SLIMMED_REMEMBERED = 256


class ClipboardBusy(OSError):
    pass


class ClipboardSource(Protocol):
    def sequence(self) -> int: ...
    def formats(self) -> list[str]: ...
    def read_flag(self, name: str) -> int | None: ...
    def read_text(self) -> str | None: ...
    def read_image(self) -> bytes | None: ...
    def write_text(self, text: str) -> None: ...
    def write_image(self, png: bytes) -> None: ...


class Clipboard:
    def __init__(self, store: ClipboardStore, source: ClipboardSource | None, clock: Callable[[], float] = time.time) -> None:
        self.store, self.source, self.clock = store, source, clock
        self.history = store.load()
        self.notice: str | None = store.last_recovery_note
        self.notify: Callable[[], None] = lambda: None
        self._lock = threading.RLock()
        self._last = source.sequence() if source else 0
        self._swept = clock()
        self._slimmed: OrderedDict[str, None] = OrderedDict()  # ids whose attempt ended, newest last, bounded
        self._slim_lock = threading.Lock()  # one decode at a time (never held across plain file reads)
        self._slim_guard = threading.Lock()  # a job put and the worker's exit never interleave
        self._slim_jobs: queue.Queue[ClipItem] = queue.Queue()
        self._slim_worker: threading.Thread | None = None
        self.expire_old()

    @property
    def _setting_file(self) -> Path:
        return self.store.directory / "capture.json"

    @property
    def capture_enabled(self) -> bool:
        try:
            return json.loads(self._setting_file.read_text("utf-8")).get("enabled", True) is not False
        except (OSError, ValueError, AttributeError):
            return True

    def set_capture(self, enabled: bool) -> None:
        self.store.directory.mkdir(parents=True, exist_ok=True)
        self._setting_file.write_text(json.dumps({"enabled": bool(enabled)}), "utf-8")

    def tick(self) -> bool:
        if self.source is None:
            return False
        now = self.clock()
        if now - self._swept >= EXPIRY_SECONDS:
            self._swept = now
            self.expire_old()
        sequence = self.source.sequence()
        if sequence == self._last:
            return False
        try:
            changed = self._capture()
        except ClipboardBusy:
            return False
        self._last = sequence
        return changed

    def _capture(self) -> bool:
        assert self.source is not None
        if not self.capture_enabled:
            return False
        formats = self.source.formats()
        if not should_capture(formats) or opted_out(formats, self.source.read_flag):
            return False
        text = self.source.read_text()
        if text is not None and text.strip():
            data = text.encode("utf-8")
            if len(data) > MAX_TEXT_BYTES:
                return False
            self._add(ClipItem.new(kind_of(text), text, None, fingerprint(data), self.clock()))
            return True
        raw = self.source.read_image()
        if raw and len(raw) <= MAX_IMAGE_BYTES:
            return self._capture_image(raw)
        return False

    def _capture_image(self, raw: bytes) -> bool:
        fp = fingerprint(raw)
        with self._lock:
            known = self.history.contains(fp)
        if known:
            self._add(ClipItem.new("image", None, None, fp, self.clock()))
            return True
        encoded = images.encode(raw)
        if encoded is None:
            return False
        item_id = ClipItem.new("image", None, None, fp, 0).id
        try:
            name = self.store.write_image(encoded[0], encoded[1], item_id)
        except OSError as error:
            self.notice = f"Não consegui salvar os copiados: {error}"
            return False
        saved = ClipItem.new("image", None, name, fp, self.clock(), item_id)
        self._add(saved)
        size = images.png_size(raw)
        if size is not None and max(size) > images.THUMBNAIL_PIXELS:
            self._slim_later(saved)  # the real thumbnail is made off the capture thread
        return True

    def _slim_later(self, item: ClipItem) -> None:
        with self._slim_guard:
            self._slim_jobs.put(item)
            if self._slim_worker is None:
                self._slim_worker = threading.Thread(target=self._slim_loop, name="wisp-clipboard-thumbs", daemon=True)
                self._slim_worker.start()

    def _slim_loop(self) -> None:
        while True:
            try:
                job = self._slim_jobs.get(timeout=SLIM_IDLE_SECONDS)
            except queue.Empty:
                with self._slim_guard:
                    if self._slim_jobs.empty():  # nothing slipped in while the timeout fired
                        self._slim_worker = None
                        return
                continue
            try:
                self.slim_thumbnail(job)
            except Exception:  # noqa: BLE001
                log.warning("thumbnail job failed", exc_info=True)

    def slim_thumbnail(self, item: ClipItem) -> None:
        """An image saved before real thumbnails existed has the full PNG as its thumbnail: shrink it once, in place.
        Blocking (decodes the image): runs on the background worker or, for the route, off the event loop. Decodes run one
        at a time; an id counts as done only once its attempt ended, so a second request waits and then finds it done. The
        swap is atomic and refused if the item was deleted meanwhile (no orphan thumbnail), and a failed decode is not retried."""
        if not item.image or self._was_slimmed(item.id):
            return
        raw = self._slim_input(item)
        if raw is None:
            return
        with self._slim_lock:
            if self._was_slimmed(item.id):
                return
            try:
                small = images.png_thumbnail(raw)
                if small is not None:
                    self.store.replace_thumbnail(item.image, small, len(raw))
            except OSError:
                log.warning("could not swap the thumbnail of %s", item.id, exc_info=True)
            finally:
                self._remember_slimmed(item.id)

    def _was_slimmed(self, item_id: str) -> bool:
        with self._lock:
            return item_id in self._slimmed

    def _remember_slimmed(self, item_id: str) -> None:
        with self._lock:
            self._slimmed[item_id] = None
            while len(self._slimmed) > SLIMMED_REMEMBERED:
                self._slimmed.popitem(last=False)

    def _slim_input(self, item: ClipItem) -> bytes | None:
        """The image bytes when its thumbnail is still the full-size copy and the picture is bigger than a thumbnail."""
        image, thumb = self.store.path_of(item.image or ""), self.store.path_of(thumbnail_name(item.image or ""))
        try:
            if image is None or thumb is None or thumb.stat().st_size != image.stat().st_size:
                return None
            raw = image.read_bytes()
        except OSError:
            return None
        size = images.png_size(raw)
        return raw if size is not None and max(size) > images.THUMBNAIL_PIXELS else None

    def _add(self, item: ClipItem) -> None:
        with self._lock:
            self.store.delete_files(self.history.insert(item))
            self.store.delete_files(self.history.expire(self.clock()))
            self._save()
        self.notify()

    def expire_old(self) -> None:
        with self._lock:
            expired = self.history.expire(self.clock())
            if expired:
                self.store.delete_files(expired)
                self._save()

    def _save(self) -> None:
        try:
            self.store.save(self.history)
            self.notice = None
        except OSError as error:
            self.notice = f"Não consegui salvar os copiados: {error}"

    def items(self, query: str = "") -> list[ClipItem]:
        with self._lock:
            return list(self.history.visible(query))

    def total(self) -> int:
        with self._lock:
            return len(self.history.items)

    def find(self, item_id: str) -> ClipItem | None:
        with self._lock:
            return next((i for i in self.history.items if i.id == item_id.upper()), None)

    def copy(self, item: ClipItem) -> bool:
        if self.source is None:
            return False
        if item.kind == "image":
            path = self.store.path_of(item.image or "")
            if path is None or not path.exists():
                return False
            self.source.write_image(path.read_bytes())
        else:
            self.source.write_text(item.text or "")
        self._last = self.source.sequence()
        with self._lock:
            self.history.insert(ClipItem(item.id, item.kind, item.text, item.image, item.fingerprint, self.clock(), item.pinned))
            self._save()
        self.notify()
        return True

    def toggle_pin(self, item_id: str) -> None:
        with self._lock:
            self.history.toggle_pin(item_id.upper())
            self._save()
        self.notify()

    def remove(self, item_id: str) -> bool:
        with self._lock:
            removed = self.history.remove(item_id.upper())
            if removed is None:
                return False
            self.store.delete_files([removed])
            self._save()
        self.notify()
        return True

    def clear_unpinned(self) -> None:
        with self._lock:
            self.store.delete_files(self.history.clear_unpinned())
            self._save()
        self.notify()

    def run(self, stop: threading.Event) -> None:
        while not stop.wait(POLL_SECONDS):
            try:
                self.tick()
            except Exception:  # noqa: BLE001
                continue
