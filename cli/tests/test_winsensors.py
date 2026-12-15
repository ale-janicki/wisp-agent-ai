import sys
import threading

import pytest

from wisp.serve.features import winsensors


def test_counter_values_become_plausible_celsius_and_garbage_is_dropped():
    # 3081 tenths of a kelvin = 35 °C; 0 is an unread zone; 5000 K is nonsense
    assert winsensors.celsius_readings([3081.0, 0.0, 3231.5], 10.0) == pytest.approx([34.95, 50.0])
    assert winsensors.celsius_readings([308.15, 5000.0], 1.0) == pytest.approx([35.0])
    assert winsensors.celsius_readings([], 10.0) == []


class FakeCounters:
    def __init__(self, values):
        self.counters, self.values, self.closed = [("zone", 1)] if values is not None else [], values or [], False

    def read(self):
        return [("zone", v) for v in self.values]

    def close(self):
        self.closed = True


def zones(by_path, clock=lambda: 1000.0):
    return winsensors.ThermalZones(lambda path: by_path[path], clock)


def test_thermal_zones_average_and_max_from_the_finer_counter():
    fine = FakeCounters([3081.0, 3231.5])
    got = zones({winsensors.THERMAL_COUNTERS[0][0]: fine, winsensors.THERMAL_COUNTERS[1][0]: FakeCounters([300.0])}).read()
    assert got["max"] == pytest.approx(50.0) and got["average"] == pytest.approx(42.475)


def test_thermal_zones_fall_back_to_whole_kelvin():
    got = zones({winsensors.THERMAL_COUNTERS[0][0]: FakeCounters(None), winsensors.THERMAL_COUNTERS[1][0]: FakeCounters([318.15])}).read()
    assert got == {"average": pytest.approx(45.0), "max": pytest.approx(45.0)}


def test_a_pc_with_no_thermal_zone_reads_none_and_is_not_asked_again_for_a_minute():
    asked, now = [], [1000.0]
    empty = {p: FakeCounters(None) for p, _ in winsensors.THERMAL_COUNTERS}

    def open_counters(path):
        asked.append(path)
        return empty[path]

    sensor = winsensors.ThermalZones(open_counters, lambda: now[0])
    assert sensor.read() is None and sensor.read() is None
    assert len(asked) == 2 and all(c.closed for c in empty.values())
    now[0] += 61
    assert sensor.read() is None and len(asked) == 4


def test_a_counter_that_cannot_be_opened_is_skipped():
    def open_counters(path):
        raise OSError("no pdh")

    assert winsensors.ThermalZones(open_counters).read() is None


@pytest.mark.parametrize("text,expected", [
    ('{"cycles":312,"design":50000,"full":42000}', {"cycles": 312, "health": 84}),
    ('{"cycles":null,"design":50000,"full":51000}', {"cycles": None, "health": 100}),
    ('{"cycles":7,"design":null,"full":null}', {"cycles": 7, "health": None}),
    ('{"cycles":null,"design":null,"full":null}', None),
    ('{"cycles":0,"design":0,"full":0}', None),
    ("", None), ("not json", None), ("[1]", None),
])
def test_battery_health_is_read_from_what_wmi_returned_and_hidden_when_it_returned_nothing(text, expected):
    assert winsensors.parse_battery_health(text) == expected


def test_battery_health_is_asked_off_the_sampling_path_and_cached():
    calls, release = [], threading.Event()

    def run(script):
        calls.append(script)
        release.wait(5)
        return '{"cycles":10,"design":100,"full":90}'

    health = winsensors.BatteryHealth(run, clock=lambda: 5.0)
    assert health.read() is None  # asked, not answered yet
    release.set()
    health._thread.join(5)
    assert health.read() == {"cycles": 10, "health": 90}
    assert len(calls) == 1 and "BatteryCycleCount" in calls[0]


def test_a_failed_refresh_keeps_the_last_good_battery_health():
    now, answers = [0.0], ['{"cycles":10,"design":100,"full":90}', None]
    health = winsensors.BatteryHealth(lambda script: answers.pop(0), clock=lambda: now[0])
    health.read()
    health._thread.join(5)
    assert health.read() == {"cycles": 10, "health": 90}
    now[0] += winsensors.HEALTH_TTL + 1
    health.read()
    health._thread.join(5)
    assert answers == [] and health.read() == {"cycles": 10, "health": 90}


@pytest.mark.skipif(sys.platform != "win32", reason="performance counters exist only on Windows")
def test_the_counter_wrapper_reads_a_counter_this_pc_has_and_an_absent_one_as_nothing():
    queue = winsensors.PdhCounters(r"\System\Processor Queue Length")
    assert len(queue.read()) == 1 and queue.read()[0][1] >= 0
    queue.close()
    absent = winsensors.PdhCounters(r"\No Such Object Wisp(*)\Nothing")
    assert absent.counters == [] and absent.read() == []
