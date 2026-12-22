import asyncio
import os
import queue
import struct
import threading
import zlib

import pytest

from serve_tab_helpers import client, host_of
from wisp.serve.features import clipboard as clipboard_tab
from wisp.serve.features.clipboard import images
from wisp.serve.features.clipboard import service as service_module
from wisp.serve.features.clipboard.service import Clipboard, ClipboardBusy
from wisp.serve.features.clipboard.store import (CAPACITY, ClipboardStore, ClipItem, History, REFERENCE_EPOCH, fingerprint,
                                                 kind_of, should_capture)


def item(text, at=1_000_000.0, pinned=False, kind="text"):
    made = ClipItem.new(kind, text, None, fingerprint(text.encode()), at)
    made.pinned = pinned
    return made


class FakeSource:
    def __init__(self):
        self.seq, self.types, self.text, self.image, self.written = 1, ["Text"], None, None, []
        self.flags, self.busy = {}, 0

    def copy(self, text=None, image=None, types=("Text",)):
        self.seq += 1
        self.text, self.image, self.types = text, image, list(types)

    def sequence(self):
        return self.seq

    def formats(self):
        if self.busy:
            self.busy -= 1
            raise ClipboardBusy("em uso")
        return self.types

    def read_flag(self, name):
        return self.flags.get(name)

    def read_text(self):
        return self.text

    def read_image(self):
        return self.image

    def write_text(self, text):
        self.written.append(("text", text))
        self.seq += 1

    def write_image(self, png):
        self.written.append(("image", png))
        self.seq += 1


def dib(width, height, pixel=(10, 20, 30), bits=24, top_down=False):
    pixel_bytes = bytes(reversed(pixel)) + (b"\x00" if bits == 32 else b"")
    stride = (width * bits + 31) // 32 * 4
    row = (pixel_bytes * width).ljust(stride, b"\x00")
    header = struct.pack("<IiiHHIIiiII", 40, width, -height if top_down else height, 1, bits, 0, len(row) * height, 0, 0, 0, 0)
    return header + row * height


def make(tmp_path, source=None, now=lambda: 2_000_000.0):
    return Clipboard(ClipboardStore(tmp_path / "clip"), source, clock=now)


def test_copying_the_same_text_again_moves_it_up_keeping_its_pin():
    history = History([item("b"), item("a", pinned=True)])
    history.insert(item("a", at=5.0))
    assert [i.text for i in history.items] == ["a", "b"] and history.items[0].pinned and history.items[0].copied_at == 5.0


def test_eviction_never_drops_a_pinned_item():
    history = History([item(f"n{n}") for n in range(CAPACITY)])
    history.items[-1].pinned = True
    evicted = history.insert(item("new"))
    assert len(history.items) == CAPACITY and [e.text for e in evicted] == [f"n{CAPACITY - 2}"]
    assert history.items[-1].pinned


def test_expire_keeps_pinned_and_recent_items():
    history = History([item("old", at=0), item("pinned old", at=0, pinned=True), item("fresh", at=90_000)])
    removed = history.expire(now=100_000)
    assert [r.text for r in removed] == ["old"] and [i.text for i in history.items] == ["pinned old", "fresh"]


def test_search_ignores_case_and_accents_and_lists_pinned_first():
    history = History([item("Reunião de HOJE"), item("outra coisa"), item("reuniao antiga", pinned=True)])
    assert [i.text for i in history.visible("reuniao")] == ["reuniao antiga", "Reunião de HOJE"]
    assert len(history.visible("  ")) == 3


def test_kind_detects_a_single_http_link_only():
    assert kind_of("https://exemplo.com/a b") == "text"
    assert kind_of(" https://exemplo.com/a ") == "url"
    assert kind_of("ftp://x.com") == "text" and kind_of("exemplo.com") == "text"


def test_concealed_and_password_manager_formats_are_never_captured():
    assert should_capture(["Text"]) and not should_capture([])
    assert not should_capture(["Text", "ExcludeClipboardContentFromMonitorProcessing"])
    assert not should_capture(["org.nspasteboard.ConcealedType"])


def test_history_file_is_the_macs_encoding(tmp_path):
    store = ClipboardStore(tmp_path)
    one = ClipItem("0A1B2C3D-0000-4000-8000-000000000001", "url", "https://a.com/x", None, "ff", REFERENCE_EPOCH + 12.5, True)
    two = ClipItem("0A1B2C3D-0000-4000-8000-000000000002", "image", None, "X.png", "ee", REFERENCE_EPOCH + 3)
    store.save(History([one, two]))
    assert store.file.read_text("utf-8") == (
        '{"items":[{"copiedAt":12.5,"fingerprint":"ff","id":"0A1B2C3D-0000-4000-8000-000000000001","kind":"url",'
        '"pinned":true,"text":"https:\\/\\/a.com\\/x"},{"copiedAt":3,"fingerprint":"ee",'
        '"id":"0A1B2C3D-0000-4000-8000-000000000002","image":"X.png","kind":"image","pinned":false}]}')
    assert store.load().items == [one, two]


def test_a_history_written_by_the_mac_loads(tmp_path):
    (tmp_path / "history.json").write_text('{"items":[{"copiedAt":770000000.25,"fingerprint":"ab","id":"AB","kind":"text","pinned":false,"text":"oi"}]}')
    loaded = ClipboardStore(tmp_path).load().items[0]
    assert loaded.text == "oi" and loaded.copied_at == 770000000.25 + REFERENCE_EPOCH


def test_a_corrupt_history_is_set_aside_and_reported(tmp_path):
    store = ClipboardStore(tmp_path)
    (tmp_path / "history.json").write_text("{not json")
    assert store.load().items == [] and (tmp_path / "history.json.bad").exists() and not store.file.exists()
    assert "corrompido" in store.last_recovery_note


def test_image_files_are_found_by_plain_name_only(tmp_path):
    store = ClipboardStore(tmp_path)
    assert store.path_of("../x.png") is None and store.path_of(".history") is None and store.path_of("A.png") == tmp_path / "A.png"


def png_size(data):
    assert data.startswith(b"\x89PNG\r\n\x1a\n")
    return struct.unpack(">II", data[16:24])


def test_a_dib_becomes_a_valid_png_and_a_small_thumbnail():
    png, thumb = images.encode(dib(400, 200, (255, 0, 0)))
    assert png_size(png) == (400, 200) and png_size(thumb) == (160, 80)
    idat = png[png.index(b"IDAT") + 4:png.index(b"IEND") - 8]
    raw = zlib.decompress(idat)
    assert raw[:4] == b"\x00\xff\x00\x00"


def test_dib_orientation_and_32_bit_pixels_read_back():
    for bits in (24, 32):
        for top_down in (False, True):
            rows = images.decode_dib(dib(2, 2, (1, 2, 3), bits, top_down))[2]
            assert rows == [b"\x01\x02\x03" * 2] * 2
    assert images.decode_dib(b"short") is None and images.encode(b"not an image at all, not even close!!!!!!!!!!") is None


def _bitmap(width, height, bits, pixels, size=40, compression=0, masks=None, palette=b"", clr_used=0):
    stride = (width * bits + 31) // 32 * 4
    body = b"".join(row.ljust(stride, b"\x00") for row in pixels)
    header = struct.pack("<IiiHHIIiiII", size, width, height, 1, bits, compression, len(body), 0, 0, clr_used, 0)
    extra = b"".join(struct.pack("<I", m) for m in masks) if masks else b""
    if size > 40:  # V4/V5: the masks sit inside the header, which is padded out to its size
        header = (header + extra).ljust(size, b"\x00")
        extra = b""
    return header + extra + palette + body


def test_an_8_bit_dib_reads_its_colors_from_the_palette():
    palette = bytes([0, 0, 255, 0, 0, 255, 0, 0])  # entry 0 red (BGRX), entry 1 green
    data = _bitmap(2, 1, 8, [bytes([0, 1])], palette=palette, clr_used=2)
    assert images.decode_dib(data)[2] == [b"\xff\x00\x00" + b"\x00\xff\x00"]
    assert images.decode_dib(_bitmap(2, 1, 8, [bytes([0, 1])], palette=palette[:4], clr_used=2)) is None


def test_a_16_bit_dib_reads_555_by_default_and_565_from_its_masks():
    red555 = struct.pack("<H", 0x7C00) + struct.pack("<H", 0x001F)
    assert images.decode_dib(_bitmap(2, 1, 16, [red555]))[2] == [b"\xff\x00\x00" + b"\x00\x00\xff"]
    red565 = struct.pack("<H", 0xF800) + struct.pack("<H", 0x07E0)
    rows = images.decode_dib(_bitmap(2, 1, 16, [red565], compression=3, masks=(0xF800, 0x07E0, 0x001F)))[2]
    assert rows == [b"\xff\x00\x00" + b"\x00\xff\x00"]


@pytest.mark.parametrize("masks", [(0xFFFFFFFF, 0xFF00, 0xFF), (0x80000001, 0x07E0, 0x001F), (0x0F0F, 0x07E0, 0x001F),
                                   (0xF800, 0x07E0, 0x1_0000), (0xF800, 0xFFFF0000, 0x001F)])
def test_a_16_bit_dib_with_hostile_masks_is_refused_fast(masks):
    import time
    started = time.monotonic()
    assert images.decode_dib(_bitmap(2, 2, 16, [b"\x00\x00\x00\x00"] * 2, compression=3, masks=masks)) is None
    assert time.monotonic() - started < 1.0


def test_a_16_bit_dib_with_a_zero_mask_channel_still_decodes():
    rows = images.decode_dib(_bitmap(1, 1, 16, [struct.pack("<H", 0xF800)], compression=3, masks=(0xF800, 0, 0x001F)))[2]
    assert rows == [b"\xff\x00\x00"]


def test_a_dibv5_block_decodes_like_a_dib_and_the_clipboard_falls_back_to_it():
    v5 = _bitmap(1, 1, 32, [b"\x03\x02\x01\x00"], size=124, compression=3, masks=(0xFF0000, 0xFF00, 0xFF))
    assert images.decode_dib(v5)[2] == [b"\x01\x02\x03"]
    assert images.encode(v5) is not None


def test_a_png_on_the_clipboard_is_kept_as_is():
    png = images.encode_png(1, 1, [b"\x01\x02\x03"])
    assert images.encode(png) == (png, png)


def test_a_copied_text_is_stored_and_the_same_text_is_not_duplicated(tmp_path):
    source = FakeSource()
    board = make(tmp_path, source)
    assert board.tick() is False
    source.copy("olá mundo")
    assert board.tick() is True and board.tick() is False
    source.copy("olá mundo")
    board.tick()
    assert [i.text for i in board.items()] == ["olá mundo"]
    assert ClipboardStore(tmp_path / "clip").load().items[0].kind == "text"


def test_a_copied_link_is_a_url_item(tmp_path):
    source = FakeSource()
    board = make(tmp_path, source)
    source.copy("https://wisp.example/a")
    board.tick()
    assert board.items()[0].kind == "url"


def test_private_copies_and_oversized_text_are_skipped(tmp_path):
    source = FakeSource()
    board = make(tmp_path, source)
    source.copy("senha", types=["Text", "ExcludeClipboardContentFromMonitorProcessing"])
    board.tick()
    source.copy("x" * 1_000_001)
    board.tick()
    source.copy("   ")
    board.tick()
    assert board.items() == []


def test_capture_can_be_turned_off(tmp_path):
    source = FakeSource()
    board = make(tmp_path, source)
    assert board.capture_enabled
    board.set_capture(False)
    source.copy("não guardar")
    board.tick()
    assert board.items() == [] and not make(tmp_path, source).capture_enabled


def test_a_copied_image_writes_the_png_and_its_thumbnail(tmp_path):
    source = FakeSource()
    board = make(tmp_path, source)
    source.copy(image=dib(300, 300), types=["CF_DIB"])
    board.tick()
    found = board.items()[0]
    assert found.kind == "image" and found.text is None
    assert png_size((tmp_path / "clip" / found.image).read_bytes()) == (300, 300)
    assert png_size((tmp_path / "clip" / found.image.replace(".png", "-thumb.png")).read_bytes()) == (160, 160)
    board.remove(found.id)
    assert not (tmp_path / "clip" / found.image).exists()


def test_copy_back_writes_the_clipboard_and_moves_the_item_to_the_top(tmp_path):
    source = FakeSource()
    now = [100.0]
    board = make(tmp_path, source, now=lambda: now[0])
    source.copy("primeiro")
    board.tick()
    now[0] = 200.0
    source.copy("segundo")
    board.tick()
    now[0] = 300.0
    first = board.items()[1]
    assert board.copy(first) is True
    assert source.written == [("text", "primeiro")]
    assert [i.text for i in board.items()] == ["primeiro", "segundo"] and board.items()[0].copied_at == 300.0
    assert board.tick() is False


def test_pin_remove_and_clear_keep_pinned_items(tmp_path):
    source = FakeSource()
    board = make(tmp_path, source)
    for text in ("a", "b", "c"):
        source.copy(text)
        board.tick()
    board.toggle_pin(board.find(board.items()[2].id).id)
    board.clear_unpinned()
    assert [i.text for i in board.items()] == ["a"] and board.items()[0].pinned


def test_a_sweep_drops_what_is_older_than_a_day(tmp_path):
    now = [0.0]
    source = FakeSource()
    board = make(tmp_path, source, now=lambda: now[0])
    source.copy("velho")
    board.tick()
    now[0] = 90_000.0
    board.tick()
    assert board.items() == []


@pytest.fixture
def served(tmp_path, monkeypatch):
    source = FakeSource()
    board = make(tmp_path, source)
    monkeypatch.setattr(clipboard_tab, "_clipboard", board)
    return board, source


def test_items_route_lists_searches_and_explains_empty_states(served):
    board, source = served
    c = client()
    assert c.get("/api/clipboard/items").json()["empty"] == "Nada copiado ainda"
    source.copy("Reunião")
    board.tick()
    got = c.get("/api/clipboard/items", params={"q": "reuniao"}).json()
    assert [i["text"] for i in got["items"]] == ["Reunião"] and got["empty"] is None and got["capture"] is True
    assert c.get("/api/clipboard/items", params={"q": "zzz"}).json()["empty"] == "Nada encontrado"


def test_actions_over_http_and_the_changed_event(served):
    board, source = served
    c = client()
    source.copy("um")
    board.tick()
    ident = c.get("/api/clipboard/items").json()["items"][0]["id"]
    queue = host_of(c).hub.subscribe()
    assert c.post(f"/api/clipboard/items/{ident}/pin").json() == {"ok": True}
    assert queue.get_nowait() == {"feature": "clipboard", "type": "changed"}
    assert c.get("/api/clipboard/items").json()["items"][0]["pinned"] is True
    assert c.post(f"/api/clipboard/items/{ident}/copy").json() == {"ok": True} and source.written == [("text", "um")]
    assert c.put("/api/clipboard/capture", json={"enabled": False}).json() == {"capture": False}
    assert c.put("/api/clipboard/capture", json={"enabled": "no"}).status_code == 400
    assert c.post("/api/clipboard/clear").json() == {"ok": True} and board.total() == 1
    assert c.delete(f"/api/clipboard/items/{ident}").json() == {"ok": True}
    assert c.delete(f"/api/clipboard/items/{ident}").status_code == 404
    assert c.post("/api/clipboard/items/NOPE/copy").status_code == 404


def test_thumbnail_route_serves_the_png_as_a_data_url(served):
    import base64
    board, source = served
    source.copy(image=dib(200, 100), types=["CF_DIB"])
    board.tick()
    found = board.items()[0]
    got = client().get(f"/api/clipboard/items/{found.id}/thumbnail")
    assert got.status_code == 200
    assert png_size(base64.b64decode(got.json()["data_url"].removeprefix("data:image/png;base64,"))) == (160, 80)
    assert client().get("/api/clipboard/items/NOPE/thumbnail").status_code == 404


def test_the_poller_thread_can_wake_the_event_stream():
    import asyncio
    import threading

    from wisp.serve.app import Hub

    class Host:
        hub = Hub()

        def publish_feature(self, feature, type_):
            self.hub.publish({"feature": feature, "type": type_})

    async def scenario():
        host = Host()
        queue = host.hub.subscribe()
        notify = clipboard_tab.notifier(host, asyncio.get_running_loop())
        threading.Thread(target=notify).start()
        return await asyncio.wait_for(queue.get(), 2)

    assert asyncio.run(scenario()) == {"feature": "clipboard", "type": "changed"}


@pytest.mark.parametrize("flag", ["CanIncludeInClipboardHistory", "CanUploadToCloudClipboard"])
def test_a_zero_windows_privacy_flag_keeps_the_copy_out_of_the_history(tmp_path, flag):
    source = FakeSource()
    board = make(tmp_path, source)
    source.copy("senha do banco", types=["Text", flag])
    source.flags[flag] = 0
    board.tick()
    assert board.items() == [] and not board.store.file.exists()
    source.copy("copia normal", types=["Text", flag])
    source.flags[flag] = 1
    board.tick()
    assert [i.text for i in board.items()] == ["copia normal"]


def test_a_flag_that_is_absent_or_unreadable_does_not_block_a_copy(tmp_path):
    source = FakeSource()
    board = make(tmp_path, source)
    source.copy("oi", types=["Text", "CanIncludeInClipboardHistory"])
    board.tick()
    assert [i.text for i in board.items()] == ["oi"]


def test_a_busy_clipboard_is_retried_on_the_next_tick(tmp_path):
    source = FakeSource()
    board = make(tmp_path, source)
    source.copy("não perder")
    source.busy = 2
    assert board.tick() is False and board.items() == []
    assert board.tick() is False and board.items() == []
    assert board.tick() is True and [i.text for i in board.items()] == ["não perder"]
    assert board.tick() is False


def test_a_skipped_copy_is_not_read_again(tmp_path):
    source = FakeSource()
    board = make(tmp_path, source)
    source.copy("x", types=["ExcludeClipboardContentFromMonitorProcessing"])
    board.tick()
    source.types = ["Text"]
    assert board.tick() is False and board.items() == []


def test_the_poller_starts_from_the_startup_hook_not_from_import(monkeypatch, tmp_path):
    started = []
    monkeypatch.setattr(clipboard_tab, "_clipboard", None)
    monkeypatch.setattr(clipboard_tab, "_source", lambda: FakeSource())
    monkeypatch.setattr(clipboard_tab, "ClipboardStore", lambda: ClipboardStore(tmp_path / "clip"))
    monkeypatch.setenv("WISP_CLIPBOARD_POLL", "1")
    monkeypatch.setattr(clipboard_tab, "_start_thread", lambda board, stop: started.append(board))
    assert clipboard_tab._clipboard is None
    stop = clipboard_tab.startup(object())
    assert len(started) == 1 and callable(stop)
    stop()


def test_tests_can_switch_the_poller_off_explicitly(monkeypatch):
    monkeypatch.setattr(clipboard_tab, "_clipboard", None)
    monkeypatch.setenv("WISP_CLIPBOARD_POLL", "0")
    monkeypatch.setattr(clipboard_tab, "_start_thread", lambda *a: pytest.fail("poller started"))
    assert clipboard_tab.startup(object()) is None


def test_the_app_calls_every_feature_startup_and_stops_it_on_shutdown(monkeypatch):
    calls = []
    monkeypatch.setattr(clipboard_tab, "startup", lambda host: (calls.append("up"), lambda: calls.append("down"))[1])
    with client():
        assert calls == ["up"]
    assert calls == ["up", "down"]


windows_only = pytest.mark.skipif(__import__("sys").platform != "win32", reason="the system image decoder is Windows-only")


@windows_only
def test_the_system_decoder_makes_a_real_thumbnail_far_smaller_than_the_image():
    big = images.encode(dib(1200, 600, (10, 200, 30)))[0]
    thumb = images.png_thumbnail(big)
    assert png_size(thumb) == (160, 80) and len(thumb) < len(big) / 10


def test_a_png_source_keeps_its_own_bytes_at_capture_and_never_decodes_there(monkeypatch):
    big = images.encode(dib(400, 400))[0]
    monkeypatch.setattr(images, "_decoder", None)  # any decode attempt on this path would blow up
    assert images.encode(big) == (big, big)


def test_a_header_promising_a_huge_picture_is_refused_before_any_decoding(monkeypatch):
    class Boom:
        def run(self, *args):
            raise AssertionError("decoded")

    monkeypatch.setattr(images, "_decoder", Boom())
    header = images.encode_png(1, 1, [b""])
    huge = header[:16] + struct.pack(">II", 60000, 60000) + header[24:]
    assert images.png_size(huge) == (60000, 60000) and images.png_thumbnail(huge) is None


def test_a_decoder_failure_is_logged_and_leaves_no_thumbnail(monkeypatch, caplog):
    class Failing:
        def run(self, *args):
            raise RuntimeError("codec")

    monkeypatch.setattr(images, "_decoder", Failing())
    big = images.encode(dib(400, 400))[0]
    with caplog.at_level("WARNING"):
        assert images.png_thumbnail(big) is None
    assert "could not make a thumbnail" in caplog.text


def test_png_size_reads_the_header_only_and_refuses_anything_else():
    assert images.png_size(images.encode_png(3, 2, [b"\0" * 9] * 2)) == (3, 2)
    assert images.png_size(b"") is None and images.png_size(b"\x89PNG\r\n\x1a\n" + b"\0" * 20) is None
    assert images.png_thumbnail(b"not a png") is None


WAIT = 10  # seconds a test waits on an Event before declaring a hang; never part of the logic under test
BIG = images.encode(dib(400, 400))[0]
SMALL = images.encode(dib(400, 400))[1]


def legacy_item(board, name="A1"):
    """An image saved before real thumbnails existed: its thumbnail is the full-size PNG."""
    stored = board.store.write_image(BIG, BIG, name)
    saved = ClipItem.new("image", None, stored, fingerprint(name.encode()), 2_000_000.0, name)
    board._add(saved)
    return saved


def thumb_path(board, saved):
    return board.store.directory / saved.image.replace(".png", "-thumb.png")


def leftovers(board):
    return [n.name for n in board.store.directory.iterdir() if n.name.endswith(".tmp")]


class DecodeGate:
    """A fake images.png_thumbnail that counts calls and holds each one until released."""

    def __init__(self, result=SMALL):
        self.result, self.calls, self.entered, self.release = result, 0, threading.Event(), threading.Event()
        self.threads = []

    def __call__(self, raw, limit=160):
        self.calls += 1
        self.threads.append(threading.current_thread().name)
        self.entered.set()
        assert self.release.wait(WAIT)
        return self.result


def test_replace_thumbnail_swaps_the_file_atomically_and_leaves_no_temp_file(tmp_path):
    board = make(tmp_path)
    saved = legacy_item(board)
    assert board.store.replace_thumbnail(saved.image, SMALL, len(BIG)) is True
    assert thumb_path(board, saved).read_bytes() == SMALL and leftovers(board) == []
    assert (board.store.directory / saved.image).read_bytes() == BIG


def test_replace_thumbnail_refuses_when_the_thumbnail_is_gone(tmp_path):
    board = make(tmp_path)
    saved = legacy_item(board)
    thumb_path(board, saved).unlink()
    assert board.store.replace_thumbnail(saved.image, SMALL, len(BIG)) is False
    assert not thumb_path(board, saved).exists() and leftovers(board) == []


def test_replace_thumbnail_refuses_when_the_thumbnail_size_changed(tmp_path):
    board = make(tmp_path)
    saved = legacy_item(board)
    assert board.store.replace_thumbnail(saved.image, SMALL, len(BIG) + 1) is False
    assert thumb_path(board, saved).read_bytes() == BIG and leftovers(board) == []


def test_replace_thumbnail_removes_its_temp_file_when_the_swap_fails(tmp_path, monkeypatch):
    board = make(tmp_path)
    saved = legacy_item(board)

    def broken(*args):
        raise OSError("disk")

    monkeypatch.setattr(os, "replace", broken)
    with pytest.raises(OSError):
        board.store.replace_thumbnail(saved.image, SMALL, len(BIG))
    assert thumb_path(board, saved).read_bytes() == BIG and leftovers(board) == []


def test_two_concurrent_slims_of_one_id_decode_once_and_a_reader_never_sees_a_partial_png(tmp_path, monkeypatch):
    board = make(tmp_path)
    saved = legacy_item(board)
    gate = DecodeGate()
    monkeypatch.setattr(images, "png_thumbnail", gate)
    path, seen, stop = thumb_path(board, saved), [], threading.Event()

    def poll():
        while not stop.is_set():
            try:
                seen.append(path.read_bytes())
            except OSError:
                continue

    first = threading.Thread(target=board.slim_thumbnail, args=(saved,))
    second = threading.Thread(target=board.slim_thumbnail, args=(saved,))
    reader = threading.Thread(target=poll)
    first.start()
    assert gate.entered.wait(WAIT)
    reader.start()
    second.start()
    gate.release.set()
    first.join(WAIT)
    second.join(WAIT)
    stop.set()
    reader.join(WAIT)
    assert gate.calls == 1 and path.read_bytes() == SMALL and seen
    assert all(data in (BIG, SMALL) for data in seen) and leftovers(board) == []


def test_an_item_deleted_mid_decode_leaves_no_thumbnail_and_no_temp_file(tmp_path, monkeypatch):
    board = make(tmp_path)
    saved = legacy_item(board)
    gate = DecodeGate()
    monkeypatch.setattr(images, "png_thumbnail", gate)
    worker = threading.Thread(target=board.slim_thumbnail, args=(saved,))
    worker.start()
    assert gate.entered.wait(WAIT)
    assert board.remove(saved.id)
    gate.release.set()
    worker.join(WAIT)
    assert not worker.is_alive() and gate.calls == 1
    assert not thumb_path(board, saved).exists() and not (board.store.directory / saved.image).exists()
    assert leftovers(board) == []


def test_capture_never_decodes_and_the_worker_thread_makes_the_real_thumbnail(tmp_path, monkeypatch):
    source = FakeSource()
    board = make(tmp_path, source)
    gate, swapped = DecodeGate(), threading.Event()
    monkeypatch.setattr(images, "png_thumbnail", gate)
    replace = board.store.replace_thumbnail
    monkeypatch.setattr(board.store, "replace_thumbnail", lambda *args: (replace(*args), swapped.set())[0])
    source.copy(image=BIG, types=["CF_DIB"])
    assert board.tick() is True  # returns while the decode is still held: capture does not wait for it
    assert gate.entered.wait(WAIT) and not gate.release.is_set()
    saved = board.items()[0]
    assert thumb_path(board, saved).read_bytes() == BIG
    gate.release.set()
    assert swapped.wait(WAIT) and thumb_path(board, saved).read_bytes() == SMALL
    assert gate.threads == ["wisp-clipboard-thumbs"]


class GatedQueue(queue.Queue):
    """Its second get() times out only when the test says so, after the test has had its chance to enqueue."""

    def __init__(self):
        super().__init__()
        self.gets, self.timing_out, self.proceed = 0, threading.Event(), threading.Event()

    def get(self, block=True, timeout=None):
        self.gets += 1
        if self.gets == 2:
            self.timing_out.set()
            assert self.proceed.wait(WAIT)
            raise queue.Empty
        return super().get(block, timeout)


def test_the_slim_worker_starts_on_the_first_job_and_exits_when_idle(tmp_path, monkeypatch):
    board = make(tmp_path)
    monkeypatch.setattr(service_module, "SLIM_IDLE_SECONDS", 0.05)
    done = []
    monkeypatch.setattr(board, "slim_thumbnail", lambda job: done.append((job.id, threading.current_thread().name)))
    assert board._slim_worker is None
    board._slim_later(legacy_item(board, "B1"))
    worker = board._slim_worker
    assert worker is not None and worker.name == "wisp-clipboard-thumbs"
    worker.join(WAIT)
    assert not worker.is_alive() and board._slim_worker is None and done == [("B1", "wisp-clipboard-thumbs")]
    board._slim_later(legacy_item(board, "B2"))
    second = board._slim_worker
    assert second is not worker
    second.join(WAIT)
    assert [d[0] for d in done] == ["B1", "B2"] and board._slim_worker is None


def test_a_job_enqueued_exactly_as_the_worker_times_out_is_still_processed(tmp_path, monkeypatch):
    board = make(tmp_path)
    board._slim_jobs = GatedQueue()
    monkeypatch.setattr(service_module, "SLIM_IDLE_SECONDS", 0.05)
    done = {"B1": threading.Event(), "B2": threading.Event()}
    names = []
    monkeypatch.setattr(board, "slim_thumbnail", lambda job: (names.append(threading.current_thread()), done[job.id].set()))
    board._slim_later(legacy_item(board, "B1"))
    worker = board._slim_worker
    assert done["B1"].wait(WAIT) and board._slim_jobs.timing_out.wait(WAIT)  # the worker is inside its timing-out get()
    board._slim_later(legacy_item(board, "B2"))
    board._slim_jobs.proceed.set()
    assert done["B2"].wait(WAIT)
    assert names == [worker, worker] and board._slim_worker is worker
    worker.join(WAIT)
    assert board._slim_worker is None


def test_a_legacy_full_size_thumbnail_is_shrunk_once(tmp_path, monkeypatch):
    board = make(tmp_path)
    saved = legacy_item(board)
    gate = DecodeGate()
    gate.release.set()
    monkeypatch.setattr(images, "png_thumbnail", gate)
    board.slim_thumbnail(saved)
    board.slim_thumbnail(saved)
    assert gate.calls == 1 and png_size(thumb_path(board, saved).read_bytes()) == (160, 160)
    assert len(thumb_path(board, saved).read_bytes()) < len(BIG) and leftovers(board) == []


def test_a_failed_decode_keeps_the_full_thumbnail_and_is_not_retried(tmp_path, monkeypatch):
    board = make(tmp_path)
    saved = legacy_item(board)
    gate = DecodeGate(result=None)
    gate.release.set()
    monkeypatch.setattr(images, "png_thumbnail", gate)
    board.slim_thumbnail(saved)
    board.slim_thumbnail(saved)
    assert gate.calls == 1 and thumb_path(board, saved).read_bytes() == BIG


def test_the_slimmed_ids_are_bounded(tmp_path, monkeypatch):
    board = make(tmp_path)
    monkeypatch.setattr(service_module, "SLIMMED_REMEMBERED", 3)
    for n in range(10):
        board._remember_slimmed(f"X{n}")
    assert list(board._slimmed) == ["X7", "X8", "X9"]


def test_a_decoder_timeout_cancels_the_coroutine():
    loop, started, cancelled = images._DecoderLoop(), threading.Event(), threading.Event()

    async def hang():
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise

    with pytest.raises(TimeoutError):
        loop.run(hang, 0.2)
    assert started.is_set() and cancelled.wait(WAIT)


def test_decodes_that_ignore_cancellation_get_a_fresh_decoder_thread():
    loop, release = images._DecoderLoop(), threading.Event()

    async def stubborn():
        release.wait(WAIT)  # holds the decoder thread: cancellation cannot land

    async def fine():
        return "ok"

    try:
        assert loop.run(fine, WAIT) == "ok"
        old = loop._loop
        for _ in range(images._DecoderLoop.MAX_STUCK + 1):
            with pytest.raises(TimeoutError):
                loop.run(stubborn, 0.1)
        assert loop._loop is None
        assert loop.run(fine, WAIT) == "ok" and loop._loop is not old
    finally:
        release.set()
