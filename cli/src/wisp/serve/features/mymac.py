from __future__ import annotations

import asyncio
import ctypes
import platform
import socket
import sys
import threading
import time
from typing import Callable, Protocol

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from . import winsensors

PROCESS_ROWS = 5
PROCESS_EVERY = 5  # samples between process listings (the Mac: every 5th, volumes and battery every 15th)
SLOW_EVERY = 15
GENERIC_NAMES = {"", "system product name", "to be filled by o.e.m.", "default string", "system version", "none", "n/a",
                 "not applicable", "o.e.m.", "oem"}
UNAVAILABLE_PROCESSES = "Não consegui listar os processos"
ELEVATED = {"System Idle Process", "Idle"}


class Probe(Protocol):
    def machine(self) -> dict: ...
    def cpu_fraction(self) -> float | None: ...
    def memory(self) -> dict | None: ...
    def network(self) -> dict | None: ...
    def volumes(self) -> list[dict]: ...
    def battery(self) -> dict | None: ...
    def temperatures(self) -> dict | None: ...
    def load_average(self) -> list[float] | None: ...
    def processes(self) -> list[dict] | None: ...


def pressure(used_fraction: float) -> str:
    return "critical" if used_fraction >= 0.9 else "warning" if used_fraction >= 0.75 else "normal"


class Sampler:
    def __init__(self, probe: Probe, clock: Callable[[], float] = time.monotonic) -> None:
        self.probe, self.clock = probe, clock
        self._net: tuple[str, int, int, float] | None = None
        self._machine: dict | None = None
        self._count = 0
        self._slow: dict = {}
        self._lock = threading.Lock()

    def machine(self) -> dict:
        if self._machine is None:
            self._machine = self.probe.machine()
        return self._machine

    def sample(self) -> dict:
        with self._lock:
            memory = self.probe.memory()
            if memory is not None:
                total = memory["total"]
                memory = {**memory, "used_fraction": min(1.0, memory["used"] / total) if total else 0.0}
                memory["pressure"] = pressure(memory["used_fraction"])
            turn, self._count = self._count, self._count + 1
            if turn % PROCESS_EVERY == 0 or "processes" not in self._slow:
                self._slow["processes"] = self.probe.processes()
            if turn % SLOW_EVERY == 0 or "volumes" not in self._slow:
                self._slow["volumes"], self._slow["battery"] = self.probe.volumes(), self.probe.battery()
            processes = self._slow["processes"]
            return {"cpu": self._cpu(), "memory": memory, "network": self._network(),
                    "volumes": self._slow["volumes"], "temperature": self.probe.temperatures(),
                    "battery": self._slow["battery"],
                    "top_cpu": None if processes is None else sorted(
                        processes, key=lambda p: (p["cpu"], p["pid"]), reverse=True)[:PROCESS_ROWS],
                    "top_memory": None if processes is None else sorted(
                        processes, key=lambda p: (p["rss"], p["pid"]), reverse=True)[:PROCESS_ROWS]}

    def _cpu(self) -> dict | None:
        total = self.probe.cpu_fraction()
        if total is None:
            return None
        load = getattr(self.probe, "load_average", lambda: None)()
        return {"total": min(1.0, max(0.0, total)), "load": load}

    def _network(self) -> dict | None:
        info = self.probe.network()
        if info is None:
            self._net = None
            return None
        now = self.clock()
        rate = None
        if self._net and self._net[0] == info["interface"] and now > self._net[3]:
            seconds = now - self._net[3]
            rate = {"down": max(0, int((info["received"] - self._net[1]) / seconds)),
                    "up": max(0, int((info["sent"] - self._net[2]) / seconds))}
        self._net = (info["interface"], info["received"], info["sent"], now)
        return {"interface": info["interface"], "address": info.get("address"), "rate": rate}


class PsutilProbe:
    def __init__(self) -> None:
        import psutil
        self.ps = psutil
        self._procs: dict[int, "psutil.Process"] = {}
        self._zones = winsensors.ThermalZones() if sys.platform == "win32" else None
        self._health = winsensors.BatteryHealth() if sys.platform == "win32" else None
        psutil.cpu_percent(None)
        self.load_average()  # psutil starts its load sampler on the first call; the next ones have a history

    def machine(self) -> dict:
        ps = self.ps
        build = platform.version()
        major = platform.system()
        if major == "Windows":
            try:
                number = int(build.split(".")[-1])
            except ValueError:
                number = 0
            release = "11" if number >= 22000 else platform.release()
            os_label = f"Windows {release}"
        else:
            os_label, build = f"{major} {platform.release()}", ""
        host = socket.gethostname()
        model = _model_name()
        return {"name": model or host, "model": model or "", "host": host, "cpu": _cpu_name(), "os": os_label, "build": build,
                "cores": ps.cpu_count(logical=False) or ps.cpu_count(logical=True) or 0,
                "threads": ps.cpu_count(logical=True) or 0, "boot_time": ps.boot_time()}

    def cpu_fraction(self) -> float | None:
        return self.ps.cpu_percent(None) / 100.0

    def load_average(self) -> list[float] | None:
        """The 1, 5 and 15 minute load psutil keeps on Windows (from the processor queue length); None where it has none."""
        try:
            return [float(v) for v in self.ps.getloadavg()]
        except (AttributeError, OSError):
            return None

    def memory(self) -> dict | None:
        mem, swap = self.ps.virtual_memory(), self.ps.swap_memory()
        return {"total": mem.total, "used": mem.total - mem.available, "available": mem.available,
                "swap_total": swap.total, "swap_used": swap.used, "cached": _system_cache_bytes()}

    def network(self) -> dict | None:
        """The interface of the system's primary route (the one the default route leaves by), as on the Mac; None with no route."""
        ps = self.ps
        primary = _primary_address()
        if primary is None:
            return None
        stats, addresses, counters = ps.net_if_stats(), ps.net_if_addrs(), ps.net_io_counters(pernic=True)
        for name, stat in stats.items():
            ipv4 = next((a.address for a in addresses.get(name, []) if a.family == socket.AF_INET), None)
            if stat.isup and ipv4 == primary and name in counters:
                counter = counters[name]
                return {"interface": name, "address": ipv4, "received": counter.bytes_recv, "sent": counter.bytes_sent}
        return None

    def volumes(self) -> list[dict]:
        import os
        boot = os.environ.get("SystemDrive", "C:").upper() + "\\" if sys.platform == "win32" else "/"
        found = []
        for part in self.ps.disk_partitions(all=False):
            if sys.platform == "win32" and ("cdrom" in part.opts or not part.fstype):
                continue
            try:
                usage = self.ps.disk_usage(part.mountpoint)
            except OSError:
                continue
            found.append({"id": part.mountpoint, "name": _volume_name(part.mountpoint), "total": usage.total,
                          "available": usage.free, "is_boot": part.mountpoint.upper() == boot.upper()})
        return found

    def battery(self) -> dict | None:
        status = _power_status()
        if status is not None:
            health = self._health.read() if self._health else None
            return {**status, "cycles": health["cycles"] if health else None, "health": health["health"] if health else None,
                    "temperature": _safe(_battery_celsius)}
        battery = self.ps.sensors_battery()
        if battery is None:
            return None
        plugged = bool(battery.power_plugged)
        state = "charged" if plugged and battery.percent >= 100 else "charging" if plugged else "discharging"
        left = battery.secsleft if isinstance(battery.secsleft, int) and battery.secsleft > 0 else None
        return {"percent": int(round(battery.percent)), "state": state,
                "minutes_to_empty": left // 60 if left and state == "discharging" else None, "cycles": None, "health": None,
                "temperature": None}

    def temperatures(self) -> dict | None:
        if self._zones is not None:
            return self._zones.read()
        reader = getattr(self.ps, "sensors_temperatures", None)
        try:
            groups = reader() if reader else {}
        except (OSError, AttributeError):
            return None
        readings = [r.current for entries in groups.values() for r in entries if r.current and 0 < r.current < 130]
        return {"average": sum(readings) / len(readings), "max": max(readings)} if readings else None

    def processes(self) -> list[dict] | None:
        ps, rows, alive = self.ps, [], set()
        try:
            for proc in ps.process_iter():
                alive.add(proc.pid)
                cached = self._procs.setdefault(proc.pid, proc)
                try:
                    name = cached.name()
                    if name in ELEVATED:
                        continue
                    with cached.oneshot():
                        rows.append({"pid": cached.pid, "name": name, "cpu": cached.cpu_percent(None),
                                     "rss": cached.memory_info().rss})
                except (ps.NoSuchProcess, ps.AccessDenied, ps.ZombieProcess):
                    continue
        except OSError:
            return None
        for pid in set(self._procs) - alive:
            del self._procs[pid]
        return rows


def _safe(read: Callable[[], float | None]) -> float | None:
    """A sensor read that may fail in the driver: a failure is no reading."""
    try:
        return read()
    except (OSError, ctypes.ArgumentError, ValueError):
        return None


def _primary_address() -> str | None:
    """The local IPv4 the system would send from to leave the machine: the route table picks it (default route, lowest metric).
    A UDP connect only looks the route up and sends nothing; no default route raises, and there is then no primary interface."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.0.2.1", 9))  # TEST-NET-1: never answers, never needs to
        return probe.getsockname()[0]
    except OSError:
        return None
    finally:
        probe.close()


def _system_cache_bytes() -> int | None:
    """The file cache Windows keeps (standby and modified pages, GetPerformanceInfo's SystemCache); None where it cannot be read."""
    if sys.platform != "win32":
        return None
    from ctypes import wintypes

    class Info(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("CommitTotal", ctypes.c_size_t), ("CommitLimit", ctypes.c_size_t),
                    ("CommitPeak", ctypes.c_size_t), ("PhysicalTotal", ctypes.c_size_t), ("PhysicalAvailable", ctypes.c_size_t),
                    ("SystemCache", ctypes.c_size_t), ("KernelTotal", ctypes.c_size_t), ("KernelPaged", ctypes.c_size_t),
                    ("KernelNonpaged", ctypes.c_size_t), ("PageSize", ctypes.c_size_t), ("HandleCount", wintypes.DWORD),
                    ("ProcessCount", wintypes.DWORD), ("ThreadCount", wintypes.DWORD)]

    info = Info()
    info.cb = ctypes.sizeof(info)
    if not ctypes.WinDLL("psapi").GetPerformanceInfo(ctypes.byref(info), info.cb):
        return None
    return info.SystemCache * info.PageSize


IOCTL_BATTERY_QUERY_TAG = 0x294040
IOCTL_BATTERY_QUERY_INFORMATION = 0x294044
BATTERY_TEMPERATURE_LEVEL = 2  # BATTERY_QUERY_INFORMATION_LEVEL.BatteryTemperature; the answer is in tenths of a kelvin


def _battery_celsius() -> float | None:
    """The battery's own temperature. WMI (root\\wmi) has no class for it, so this asks the battery driver the way the power
    meter does (IOCTL_BATTERY_QUERY_INFORMATION). Most batteries do not answer: None, and the tile then shows no temperature."""
    if sys.platform != "win32":
        return None
    from ctypes import wintypes

    class Guid(ctypes.Structure):
        _fields_ = [("a", wintypes.DWORD), ("b", wintypes.WORD), ("c", wintypes.WORD), ("d", ctypes.c_ubyte * 8)]

    class Interface(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("guid", Guid), ("flags", wintypes.DWORD), ("reserved", ctypes.c_size_t)]

    class Query(ctypes.Structure):
        _fields_ = [("tag", wintypes.ULONG), ("level", wintypes.ULONG), ("at_rate", wintypes.LONG)]

    setup, kernel = ctypes.WinDLL("setupapi", use_last_error=True), ctypes.WinDLL("kernel32", use_last_error=True)
    pointer = ctypes.c_void_p
    setup.SetupDiGetClassDevsW.restype, setup.SetupDiGetClassDevsW.argtypes = pointer, [ctypes.POINTER(Guid), wintypes.LPCWSTR, pointer, wintypes.DWORD]
    setup.SetupDiEnumDeviceInterfaces.argtypes = [pointer, pointer, ctypes.POINTER(Guid), wintypes.DWORD, ctypes.POINTER(Interface)]
    setup.SetupDiGetDeviceInterfaceDetailW.argtypes = [pointer, ctypes.POINTER(Interface), pointer, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), pointer]
    setup.SetupDiDestroyDeviceInfoList.argtypes = [pointer]
    kernel.CreateFileW.restype = pointer
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, pointer, wintypes.DWORD, wintypes.DWORD, pointer]
    kernel.DeviceIoControl.argtypes = [pointer, wintypes.DWORD, pointer, wintypes.DWORD, pointer, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), pointer]
    kernel.CloseHandle.argtypes = [pointer]

    battery_class = Guid(0x72631E54, 0x78A4, 0x11D0, (ctypes.c_ubyte * 8)(0xBC, 0xF7, 0x00, 0xAA, 0x00, 0xB7, 0xB3, 0x2A))
    devices = setup.SetupDiGetClassDevsW(ctypes.byref(battery_class), None, None, 0x2 | 0x10)  # present | device interface
    if devices in (None, ctypes.c_void_p(-1).value):
        return None
    try:
        found = []
        for index in range(8):
            item = Interface()
            item.size = ctypes.sizeof(item)
            if not setup.SetupDiEnumDeviceInterfaces(devices, None, ctypes.byref(battery_class), index, ctypes.byref(item)):
                break
            need = wintypes.DWORD(0)
            setup.SetupDiGetDeviceInterfaceDetailW(devices, ctypes.byref(item), None, 0, ctypes.byref(need), None)
            detail = ctypes.create_string_buffer(need.value)
            ctypes.c_uint.from_buffer(detail).value = 8 if ctypes.sizeof(ctypes.c_void_p) == 8 else 6  # cbSize of the detail header
            if need.value < 8 or not setup.SetupDiGetDeviceInterfaceDetailW(devices, ctypes.byref(item), detail, need.value, None, None):
                continue
            handle = kernel.CreateFileW(ctypes.wstring_at(ctypes.addressof(detail) + 4), 0xC0000000, 3, None, 3, 0, None)
            if handle in (None, ctypes.c_void_p(-1).value):
                continue
            try:
                returned, tag, wait = wintypes.DWORD(0), wintypes.ULONG(0), wintypes.ULONG(0)
                if not kernel.DeviceIoControl(handle, IOCTL_BATTERY_QUERY_TAG, ctypes.byref(wait), 4, ctypes.byref(tag), 4, ctypes.byref(returned), None) or not tag.value:
                    continue
                query, tenths = Query(tag.value, BATTERY_TEMPERATURE_LEVEL, 0), wintypes.ULONG(0)
                if kernel.DeviceIoControl(handle, IOCTL_BATTERY_QUERY_INFORMATION, ctypes.byref(query), ctypes.sizeof(query),
                                          ctypes.byref(tenths), 4, ctypes.byref(returned), None):
                    found += winsensors.celsius_readings([float(tenths.value)], 10.0)
            finally:
                kernel.CloseHandle(handle)
        return max(found) if found else None
    finally:
        setup.SetupDiDestroyDeviceInfoList(devices)


def _cpu_name() -> str:
    if sys.platform == "win32":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
                return " ".join(str(winreg.QueryValueEx(key, "ProcessorNameString")[0]).split())
        except OSError:
            pass
    return platform.processor() or ""


def _model_name() -> str:
    """The product the BIOS reports ("ThinkPad X1", or the board on a desktop that left it blank); "" when it says nothing."""
    if sys.platform != "win32":
        return ""
    import winreg

    def value(name: str) -> str:
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\BIOS") as key:
                text = " ".join(str(winreg.QueryValueEx(key, name)[0]).split())
        except OSError:
            return ""
        return "" if text.lower() in GENERIC_NAMES else text

    maker = value("SystemManufacturer")
    product = value("SystemFamily") or value("SystemProductName") or value("BaseBoardProduct")
    if not product:
        return ""
    return product if not maker or maker.lower() in product.lower() else f"{maker} {product}"


def _volume_name(mount: str) -> str:
    """"Windows (C:)" the way Explorer names a drive; the bare drive when it has no label."""
    drive = mount.rstrip("\\")
    if sys.platform != "win32":
        return mount
    label = ctypes.create_unicode_buffer(261)
    if not ctypes.WinDLL("kernel32").GetVolumeInformationW(mount, label, 261, None, None, None, None, 0) or not label.value:
        return drive or mount
    return f"{label.value} ({drive})"


def _power_status() -> dict | None:
    if sys.platform != "win32":
        return None
    from ctypes import wintypes

    class Status(ctypes.Structure):
        _fields_ = [("ACLineStatus", ctypes.c_ubyte), ("BatteryFlag", ctypes.c_ubyte),
                    ("BatteryLifePercent", ctypes.c_ubyte), ("SystemStatusFlag", ctypes.c_ubyte),
                    ("BatteryLifeTime", wintypes.DWORD), ("BatteryFullLifeTime", wintypes.DWORD)]

    status = Status()
    if not ctypes.WinDLL("kernel32").GetSystemPowerStatus(ctypes.byref(status)) or status.BatteryFlag & 128 \
            or status.BatteryFlag == 255 or status.BatteryLifePercent > 100:
        return None
    online = status.ACLineStatus == 1
    state = ("charging" if status.BatteryFlag & 8 else "charged" if online and status.BatteryLifePercent >= 100
             else "on_ac" if online else "discharging")
    remaining = status.BatteryLifeTime
    minutes = remaining // 60 if state == "discharging" and remaining != 0xFFFFFFFF else None
    return {"percent": status.BatteryLifePercent, "state": state, "minutes_to_empty": minutes}


_sampler: Sampler | None = None


def sampler() -> Sampler | None:
    global _sampler
    if _sampler is None:
        try:
            _sampler = Sampler(PsutilProbe())
        except ImportError:
            return None
    return _sampler


async def get_machine(request: Request) -> Response:
    current = sampler()
    if current is None:
        return JSONResponse({"error": "psutil não está instalado"}, status_code=501)
    return JSONResponse(await asyncio.to_thread(current.machine))


async def get_sample(request: Request) -> Response:
    current = sampler()
    if current is None:
        return JSONResponse({"error": "psutil não está instalado"}, status_code=501)
    return JSONResponse(await asyncio.to_thread(current.sample))


routes = [Route("/machine", get_machine, methods=["GET"]), Route("/sample", get_sample, methods=["GET"])]
