"""What the psutil probe cannot read on Windows: thermal zones, through the performance counters, and the battery's
cycle count and wear, through WMI (one PowerShell call, cached). A sensor the PC does not expose reads as None, never a number."""
from __future__ import annotations

import ctypes
import json
import subprocess
import sys
import threading
import time
from ctypes import wintypes
from typing import Callable

from wisp.compat import kill_process_tree, new_session_kwargs

PDH_MORE_DATA = 0x800007D2
PDH_FMT_DOUBLE = 0x00000200
THERMAL_COUNTERS = (
    # tenths of a kelvin first (finer), whole kelvin otherwise
    (r"\Thermal Zone Information(*)\High Precision Temperature", 10.0),
    (r"\Thermal Zone Information(*)\Temperature", 1.0),
)
KELVIN = 273.15
PLAUSIBLE = (0.0, 130.0)
RETRY_SECONDS = 60.0
HEALTH_TTL = 1800.0
HEALTH_TIMEOUT = 20.0
HEALTH_SCRIPT = (
    "$ErrorActionPreference='SilentlyContinue';"
    "$o=@{cycles=(Get-CimInstance -Namespace root/wmi -ClassName BatteryCycleCount|Select-Object -First 1).CycleCount;"
    "design=(Get-CimInstance -Namespace root/wmi -ClassName BatteryStaticData|Select-Object -First 1).DesignedCapacity;"
    "full=(Get-CimInstance -Namespace root/wmi -ClassName BatteryFullChargedCapacity|Select-Object -First 1).FullChargedCapacity};"
    "$o|ConvertTo-Json -Compress"
)


class _Value(ctypes.Structure):
    _fields_ = [("status", wintypes.DWORD), ("value", ctypes.c_double)]


class PdhCounters:
    """The instances of one wildcard counter path ("\\Object(*)\\Counter") and their current values."""

    def __init__(self, wildcard: str) -> None:
        if sys.platform != "win32":
            raise OSError("performance counters exist only on Windows")
        self.pdh = pdh = ctypes.WinDLL("pdh")
        handle, status, text = wintypes.HANDLE, ctypes.c_ulong, wintypes.LPCWSTR
        for name, argtypes in (
            ("PdhOpenQueryW", [text, ctypes.c_size_t, ctypes.POINTER(handle)]),
            ("PdhExpandWildCardPathW", [text, text, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD), wintypes.DWORD]),
            ("PdhAddEnglishCounterW", [handle, text, ctypes.c_size_t, ctypes.POINTER(handle)]),
            ("PdhCollectQueryData", [handle]),
            ("PdhGetFormattedCounterValue", [handle, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(_Value)]),
            ("PdhCloseQuery", [handle]),
        ):
            function = getattr(pdh, name)
            function.argtypes, function.restype = argtypes, status
        self.wildcard = wildcard
        self.query = wintypes.HANDLE()
        self.counters: list[tuple[str, wintypes.HANDLE]] = []
        if self.pdh.PdhOpenQueryW(None, 0, ctypes.byref(self.query)) != 0:
            raise OSError("PdhOpenQuery failed")
        try:
            self._expand_and_add()
        except Exception:
            self.close()
            raise
        self.pdh.PdhCollectQueryData(self.query)

    def _expand_and_add(self) -> None:
        size = wintypes.DWORD(0)
        status = self.pdh.PdhExpandWildCardPathW(None, self.wildcard, None, ctypes.byref(size), 0) & 0xFFFFFFFF
        if status != PDH_MORE_DATA or size.value == 0:
            return  # no such object or no instance: the PC has nothing behind this path
        buffer = ctypes.create_unicode_buffer(size.value)
        if self.pdh.PdhExpandWildCardPathW(None, self.wildcard, buffer, ctypes.byref(size), 0) != 0:
            return
        for path in buffer[:size.value].split("\x00"):
            if not path:
                continue
            handle = wintypes.HANDLE()
            if self.pdh.PdhAddEnglishCounterW(self.query, path, 0, ctypes.byref(handle)) == 0:
                self.counters.append((path, handle))

    def read(self) -> list[tuple[str, float]]:
        if not self.counters or self.pdh.PdhCollectQueryData(self.query) != 0:
            return []
        found = []
        for path, handle in self.counters:
            value = _Value()
            if self.pdh.PdhGetFormattedCounterValue(handle, PDH_FMT_DOUBLE, None, ctypes.byref(value)) == 0 and value.status == 0:
                found.append((path, value.value))
        return found

    def close(self) -> None:
        if self.query:
            self.pdh.PdhCloseQuery(self.query)
            self.query = wintypes.HANDLE()


def celsius_readings(raw: list[float], per_kelvin: float) -> list[float]:
    """Counter values (kelvin, or tenths of one) as plausible degrees Celsius; zeros and garbage are dropped."""
    degrees = [value / per_kelvin - KELVIN for value in raw if value > 0]
    return [d for d in degrees if PLAUSIBLE[0] < d < PLAUSIBLE[1]]


class ThermalZones:
    """ACPI thermal zones through the "Thermal Zone Information" counters; None when this PC exposes none."""

    def __init__(self, open_counters: Callable[[str], PdhCounters] = PdhCounters, clock: Callable[[], float] = time.monotonic) -> None:
        self._open, self._clock = open_counters, clock
        self._sources: list[tuple[PdhCounters, float]] | None = None
        self._tried = -RETRY_SECONDS

    def _connect(self) -> list[tuple[PdhCounters, float]]:
        sources = []
        for wildcard, per_kelvin in THERMAL_COUNTERS:
            try:
                counters = self._open(wildcard)
            except OSError:
                continue
            if counters.counters:
                sources.append((counters, per_kelvin))
            else:
                counters.close()
        return sources

    def read(self) -> dict | None:
        now = self._clock()
        if not self._sources:
            if now - self._tried < RETRY_SECONDS:
                return None
            self._tried = now
            self._sources = self._connect()
        for counters, per_kelvin in self._sources:
            readings = celsius_readings([v for _, v in counters.read()], per_kelvin)
            if readings:
                return {"average": sum(readings) / len(readings), "max": max(readings)}
        return None


def parse_battery_health(text: str | None) -> dict | None:
    """{"cycles", "health"} from the script's JSON; None when WMI had neither (the tile then shows neither, like the Mac)."""
    try:
        raw = json.loads(text or "")
    except ValueError:
        return None
    if not isinstance(raw, dict):
        return None

    def count(value) -> int | None:
        return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else None

    cycles, design, full = count(raw.get("cycles")), count(raw.get("design")), count(raw.get("full"))
    health = max(0, min(100, round(full * 100 / design))) if design and full else None
    return None if cycles is None and health is None else {"cycles": cycles, "health": health}


def run_powershell(script: str, timeout: float = HEALTH_TIMEOUT) -> str | None:
    flags = new_session_kwargs().get("creationflags", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.Popen(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=flags)
    except OSError:
        return None
    try:
        out, _ = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        try:
            kill_process_tree(proc.pid)
        except OSError:
            pass
        proc.communicate()
        return None
    return out.decode("utf-8", "replace") if proc.returncode == 0 else None


class BatteryHealth:
    """Cycle count and wear, read off the sampling path: the first answer is None while WMI is asked."""

    def __init__(self, run: Callable[[str], str | None] = run_powershell, clock: Callable[[], float] = time.monotonic) -> None:
        self._run, self._clock = run, clock
        self._value: dict | None = None
        self._asked: float | None = None
        self._thread: threading.Thread | None = None

    def read(self) -> dict | None:
        now = self._clock()
        busy = self._thread is not None and self._thread.is_alive()
        if not busy and (self._asked is None or now - self._asked >= HEALTH_TTL):
            self._asked = now
            self._thread = threading.Thread(target=self._fetch, name="wisp-battery-health", daemon=True)
            self._thread.start()
        return self._value

    def _fetch(self) -> None:
        text = self._run(HEALTH_SCRIPT)
        if text is None:  # timeout or non-zero exit: keep what the last good read said
            return
        self._value = parse_battery_health(text)
