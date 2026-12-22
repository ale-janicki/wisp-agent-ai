from __future__ import annotations

import array
import asyncio
import concurrent.futures
import logging
import struct
import sys
import threading
import zlib

THUMBNAIL_PIXELS = 160
MAX_DECODE_PIXELS = 64_000_000  # a PNG header may promise far more than the 25 MB it ships in
DECODE_TIMEOUT = 30.0
log = logging.getLogger(__name__)
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def encode_png(width: int, height: int, rows: list[bytes]) -> bytes:
    raw = b"".join(b"\x00" + row for row in rows)
    return (PNG_SIGNATURE + _chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b""))


RGB555 = (0x7C00, 0x03E0, 0x001F)


def _channel(mask: int) -> tuple[int, list[int]] | None:
    """(shift, table) for one 16-bit channel mask, the table mapping each value the mask can hold to 0-255. A zero mask is an
    empty channel (always 0). None when the mask is not one run of bits inside the 16-bit pixel: the header is untrusted,
    and a wide mask would make a table of billions of entries."""
    if mask == 0:
        return 0, [0]
    if mask > 0xFFFF:
        return None
    shift = (mask & -mask).bit_length() - 1
    top = mask >> shift
    if top & (top + 1):  # not contiguous
        return None
    return shift, [round(value * 255 / top) for value in range(top + 1)]


def _row_16(line: bytes, width: int, channels: list[tuple[int, list[int]]], masks: tuple[int, int, int]) -> bytes:
    out = bytearray(width * 3)
    for x, value in enumerate(array.array("H", line[:width * 2])):
        for channel, (shift, table) in enumerate(channels):
            out[x * 3 + channel] = table[(value & masks[channel]) >> shift]
    return bytes(out)


def decode_dib(data: bytes) -> tuple[int, int, list[bytes]] | None:
    """The pixels of a CF_DIB or CF_DIBV5 block as RGB rows: 8-bit palette, 16-bit (555 or the header's masks), 24 and 32-bit."""
    if len(data) < 40:
        return None
    size, width, height, planes, bits, compression = struct.unpack_from("<IiiHHI", data, 0)
    if size < 40 or planes != 1 or bits not in (8, 16, 24, 32) or compression not in (0, 3) or width <= 0 or height == 0:
        return None
    if bits == 8 and compression != 0:
        return None
    top_down = height < 0
    height = abs(height)
    if width * height > 100_000_000:
        return None
    offset = size + (12 if compression == 3 and size == 40 else 0)
    masks = RGB555
    if bits == 16 and compression == 3:
        if len(data) < 52:
            return None
        masks = struct.unpack_from("<III", data, 40)  # in the 40-byte header they follow it, in V4/V5 they are inside it
    channels = [_channel(m) for m in masks] if bits == 16 else []
    if bits == 16 and None in channels:
        return None
    palette: list[tuple[int, int, int]] = []
    if bits == 8:
        used = struct.unpack_from("<I", data, 32)[0] or 256
        used = min(used, 256)
        if len(data) < offset + used * 4:
            return None
        palette = [(data[offset + i * 4 + 2], data[offset + i * 4 + 1], data[offset + i * 4]) for i in range(used)]
        offset += used * 4
    pixel = bits // 8
    stride = (width * bits + 31) // 32 * 4
    if len(data) < offset + stride * height:
        return None
    palette += [(0, 0, 0)] * (256 - len(palette))
    tables = [bytes(color[channel] for color in palette) for channel in range(3)]
    rows = []
    for y in range(height):
        start = offset + stride * (y if top_down else height - 1 - y)
        line = data[start:start + width * pixel]
        if bits == 8:
            out = bytearray(width * 3)
            out[0::3], out[1::3], out[2::3] = (line.translate(table) for table in tables)
            rows.append(bytes(out))
        elif bits == 16:
            rows.append(_row_16(line, width, channels, masks))
        else:
            out = bytearray(width * 3)
            out[0::3], out[1::3], out[2::3] = line[2::pixel], line[1::pixel], line[0::pixel]
            rows.append(bytes(out))
    return width, height, rows


def thumbnail_rows(width: int, height: int, rows: list[bytes], limit: int = THUMBNAIL_PIXELS) -> tuple[int, int, list[bytes]]:
    scale = min(1.0, limit / max(width, height))
    new_w, new_h = max(1, int(width * scale)), max(1, int(height * scale))
    columns = [min(width - 1, int(x / scale)) for x in range(new_w)]
    out = []
    for y in range(new_h):
        row = rows[min(height - 1, int(y / scale))]
        out.append(b"".join(row[c * 3:c * 3 + 3] for c in columns))
    return new_w, new_h, out


def png_size(raw: bytes) -> tuple[int, int] | None:
    """Width and height from the IHDR chunk, without decoding the image."""
    if len(raw) < 24 or not raw.startswith(PNG_SIGNATURE) or raw[12:16] != b"IHDR":
        return None
    width, height = struct.unpack_from(">II", raw, 16)
    return (width, height) if width > 0 and height > 0 else None


async def _winrt_thumbnail(raw: bytes, limit: int) -> bytes | None:
    from winrt.windows.graphics.imaging import (BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapPixelFormat,
                                                BitmapTransform, ColorManagementMode, ExifOrientationMode)
    from winrt.windows.storage.streams import Buffer, DataReader, DataWriter, InMemoryRandomAccessStream, InputStreamOptions

    source = InMemoryRandomAccessStream()
    writer = DataWriter(source)
    writer.write_bytes(raw)
    await writer.store_async()
    await writer.flush_async()
    source.seek(0)
    decoder = await BitmapDecoder.create_async(source)
    scale = min(1.0, limit / max(decoder.pixel_width, decoder.pixel_height))
    transform = BitmapTransform()
    transform.scaled_width = max(1, int(decoder.pixel_width * scale))
    transform.scaled_height = max(1, int(decoder.pixel_height * scale))
    bitmap = await decoder.get_software_bitmap_async(
        BitmapPixelFormat.BGRA8, BitmapAlphaMode.PREMULTIPLIED, transform,
        ExifOrientationMode.IGNORE_EXIF_ORIENTATION, ColorManagementMode.DO_NOT_COLOR_MANAGE)
    target = InMemoryRandomAccessStream()
    encoder = await BitmapEncoder.create_async(BitmapEncoder.png_encoder_id, target)
    encoder.set_software_bitmap(bitmap)
    await encoder.flush_async()
    size = int(target.size)
    target.seek(0)
    buffer = Buffer(size)
    await target.read_async(buffer, size, InputStreamOptions.NONE)
    reader = DataReader.from_buffer(buffer)
    data = bytearray(reader.unconsumed_buffer_length)
    reader.read_bytes(data)
    return bytes(data) or None


class _DecoderLoop:
    """One thread that owns the event loop the system decoder runs on, so any thread can ask for a thumbnail.
    A timed-out job is cancelled; if cancelled jobs keep refusing to unwind (a hung codec), the loop and its thread are
    abandoned and a fresh pair serves the next call."""

    MAX_STUCK = 3

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stuck: set[object] = set()

    def _current_loop(self) -> asyncio.AbstractEventLoop:
        with self._lock:
            if self._loop is None:
                loop = asyncio.new_event_loop()
                threading.Thread(target=loop.run_forever, name="wisp-image-decoder", daemon=True).start()
                self._loop = loop
            return self._loop

    def _retire(self, loop: asyncio.AbstractEventLoop) -> None:
        with self._lock:
            if self._loop is loop:
                self._loop = None
                self._stuck = set()

        async def wind_down():
            others = asyncio.all_tasks() - {asyncio.current_task()}
            for task in others:
                task.cancel()
            await asyncio.gather(*others, return_exceptions=True)
            loop.stop()

        asyncio.run_coroutine_threadsafe(wind_down(), loop)

    def run(self, coro_factory, timeout: float):
        loop = self._current_loop()
        token, ended, stuck = object(), threading.Event(), self._stuck

        async def job():
            try:
                return await coro_factory()
            finally:
                ended.set()
                stuck.discard(token)  # the cancelled job really ended

        future = asyncio.run_coroutine_threadsafe(job(), loop)
        try:
            return future.result(timeout)
        except concurrent.futures.TimeoutError:
            stuck.add(token)
            if ended.is_set():  # it ended between the timeout and here
                stuck.discard(token)
            future.cancel()
            if len(stuck) > self.MAX_STUCK:
                log.warning("%d cancelled image decodes did not end: restarting the decoder thread", len(stuck))
                self._retire(loop)
            raise


_decoder = _DecoderLoop()


def png_thumbnail(raw: bytes, limit: int = THUMBNAIL_PIXELS) -> bytes | None:
    """A PNG shrunk to at most `limit` pixels a side by the system decoder; None when it cannot or should not be decoded.
    The declared size is checked before any decoding: a header promising more than MAX_DECODE_PIXELS is refused.
    Blocking (a few ms to seconds): never call it from the event loop or from the clipboard capture thread."""
    size = png_size(raw)
    if sys.platform != "win32" or size is None or size[0] * size[1] > MAX_DECODE_PIXELS:
        return None
    try:
        return _decoder.run(lambda: _winrt_thumbnail(raw, limit), DECODE_TIMEOUT)
    except Exception:  # noqa: BLE001 - a codec or WinRT failure leaves the full image as the thumbnail
        log.warning("could not make a thumbnail of a %dx%d PNG", size[0], size[1], exc_info=True)
        return None


def encode(raw: bytes) -> tuple[bytes, bytes] | None:
    if raw.startswith(PNG_SIGNATURE):
        # A PNG source keeps its own bytes as the first thumbnail; the real one is made in the background (Clipboard.slim_thumbnail).
        return raw, raw
    decoded = decode_dib(raw)
    if decoded is None:
        return None
    width, height, rows = decoded
    t_w, t_h, t_rows = thumbnail_rows(width, height, rows)
    return encode_png(width, height, rows), encode_png(t_w, t_h, t_rows)
