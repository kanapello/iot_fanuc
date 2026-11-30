"""Recording and replay of FOCAS calls (ADR 0014): the real FanucFocasDriver over a recording."""

from __future__ import annotations

import importlib.util
import json
import re
import sys
import threading
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from conftest import HERE

from collector.config import CollectorConfig, ReplayMachine
from collector.drivers.base import DriverConnectionError
from collector.drivers.fanuc_focas import FanucFocasDriver
from collector.drivers.focas_record import EW_FUNC, Recorder, ReplayClock, ReplayLibrary, load_recording
from collector.main import build_driver, replay_clock_for, run_replay
from collector.messages import MessageFactory, OutgoingMessage
from collector.poller import MachinePoller

RECORDINGS = HERE / "recordings"
SYNTHETIC = RECORDINGS / "synthetic-0i-md.jsonl"
SIGNALS = ("status", "program", "part_count", "alarms")
IPV4 = re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])")


def replay_driver(
    path: Path, signals: tuple[str, ...] = SIGNALS, **kwargs: Any
) -> tuple[FanucFocasDriver, ReplayClock]:
    recording = load_recording(path)
    clock = ReplayClock(recording.started)
    library = ReplayLibrary(recording, clock)
    return FanucFocasDriver("", "replay", signals=signals, library=library, **kwargs), clock


def test_the_synthetic_recording_is_what_the_recorder_writes(tmp_path: Path) -> None:
    """Regenerated through the real recording path, the committed file is the same byte for byte."""
    spec = importlib.util.spec_from_file_location("synthetic_recording", RECORDINGS / "synthetic.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules["synthetic_recording"] = module
    spec.loader.exec_module(module)
    module.generate(tmp_path / "again.jsonl")
    assert (tmp_path / "again.jsonl").read_bytes() == SYNTHETIC.read_bytes()


def test_the_driver_decodes_the_recorded_structures() -> None:
    driver, clock = replay_driver(SYNTHETIC)
    driver.connect()

    clock.advance_to(30)  # running, first cycle
    snap = driver.read_snapshot()
    assert (snap.mode, snap.run, snap.motion, snap.alarm) == ("MEM", "START", True, False)
    assert (snap.program, snap.program_name, snap.part_count) == ("O1234", "O1234", 100)

    clock.advance_to(160)  # feed hold
    assert driver.read_snapshot().run == "HOLD"

    clock.advance_to(215)  # alarm: the status word and the alarm list
    snap = driver.read_snapshot()
    assert (snap.alarm, snap.alarm_code, snap.run, snap.part_count) == (True, 1, "STOP", 102)
    assert [(a.code, a.message, a.category) for a in driver.read_alarms()] == [("SV0401", "V-READY OFF", "SV")]

    clock.advance_to(330)  # the control does not answer
    with pytest.raises(DriverConnectionError):
        driver.read_snapshot()
    with pytest.raises(DriverConnectionError):
        driver.connect()
    clock.advance_to(381)
    driver.connect()
    assert driver.read_snapshot().part_count == 103


def test_a_function_never_recorded_answers_as_unsupported() -> None:
    """Spindle load was not recorded: the driver sees EW_FUNC and disables the signal, as on a real control."""
    driver, clock = replay_driver(SYNTHETIC, signals=(*SIGNALS, "spindle_load"))
    library = driver._lib
    driver.connect()
    clock.advance_to(30)
    assert driver.read_snapshot().spindle_load is None
    assert library.answer("cnc_rdspmeter", (0,)) == EW_FUNC
    driver.read_snapshot()
    assert library.calls.count("cnc_rdspmeter") == 2  # once by the driver, once above: then disabled


def _poll(driver: FanucFocasDriver, clock: ReplayClock, seconds: int) -> list[dict[str, Any]]:
    published: list[OutgoingMessage] = []
    poller = MachinePoller(
        "m07",
        driver,
        MessageFactory("demo", "plant1", "edge-1", "m07"),
        type("P", (), {"publish": staticmethod(published.append)})(),
        signals=SIGNALS,
        now=clock.now,
        monotonic=clock.monotonic,
    )
    for second in range(seconds + 1):
        clock.advance_to(float(second))
        poller.poll_once()
    return [json.loads(m.payload) | {"topic": m.topic} for m in published]


def test_the_collector_over_a_replay_sends_what_happened() -> None:
    driver, clock = replay_driver(SYNTHETIC)
    messages = _poll(driver, clock, 420)
    events = [(m["data"]["type"], m["ts"]) for m in messages if m["schema"] == "event.v1"]
    assert events == [
        ("alarm_raised", "2026-12-01T08:03:30.000Z"),
        ("alarm_cleared", "2026-12-01T08:04:00.000Z"),
        ("connection_lost", "2026-12-01T08:05:20.000Z"),
        ("connection_restored", "2026-12-01T08:06:21.000Z"),
    ]
    counts = [m["data"]["part_count"] for m in messages if m["data"].get("part_count") is not None]
    assert (counts[0], counts[-1]) == (100, 103)


def test_recordings_carry_no_network_address(fake_lib: Any, tmp_path: Path) -> None:
    """Neither the collector nor the probe writes the address of the control; nor does any committed file."""
    path = tmp_path / "collector.jsonl"
    recorder = Recorder(path, "collector", {"machine": "m07"})
    driver = FanucFocasDriver(fake_lib.path, "10.0.0.2", signals=SIGNALS, recorder=recorder)
    driver.connect()
    driver.read_snapshot()
    driver.read_alarms()
    driver.disconnect()
    recorder.close()
    text = path.read_text()
    assert "cnc_statinfo" in text and "cnc_rdalmmsg2" in text
    probe_path = tmp_path / "probe.jsonl"
    assert (
        _probe().main(["--ip", "10.0.0.1", "--lib", fake_lib.path, "--log", "/dev/null", "--record", str(probe_path)])
        == 0
    )
    for file in [path, probe_path, *RECORDINGS.glob("*.jsonl")]:
        content = file.read_text()
        assert not IPV4.search(content), f"{file.name}: an IPv4 address"
        assert "8193" not in content and "host" not in content.lower(), file.name


def _probe() -> ModuleType:
    spec = importlib.util.spec_from_file_location("focas_probe_record", HERE.parent / "tools" / "focas_probe.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules["focas_probe_record"] = module
    spec.loader.exec_module(module)
    return module


def test_a_probe_recording_replays_through_the_collector_driver(fake_lib: Any, tmp_path: Path) -> None:
    """The probe keeps its own copy of the recorder: its file must replay through FanucFocasDriver."""
    path = tmp_path / "probe.jsonl"
    assert _probe().main(["--ip", "10.0.0.1", "--lib", fake_lib.path, "--log", "/dev/null", "--record", str(path)]) == 0
    recording = load_recording(path)
    assert recording.header["source"] == "probe"
    assert {"cnc_sysinfo", "cnc_statinfo", "cnc_rdmacro", "cnc_rdparam"} <= {c["fn"] for c in recording.calls}

    from collector.config import PartCounterConfig

    for counter in (PartCounterConfig(), PartCounterConfig(source="param", address=6711)):
        driver, clock = replay_driver(path, part_counter=counter)
        clock.advance_to(recording.duration_s)
        driver.connect()
        snap = driver.read_snapshot()
        assert (snap.mode, snap.run, snap.program, snap.program_name, snap.part_count) == (
            "MEM", "START", "O1234", "O1234", 15873,
        )  # fmt: skip


def test_the_collector_records_through_its_config(fake_lib: Any, tmp_path: Path) -> None:
    config = CollectorConfig.model_validate(
        {
            "org": "demo",
            "site": "plant1",
            "collector_id": "edge-1",
            "mqtt": {"host": "localhost", "tls": False},
            "focas": {"library_path": fake_lib.path},
            "machines": [
                {"id": "m07", "driver": "fanuc_focas", "ip": "10.0.0.1", "record": str(tmp_path / "m07.jsonl")}
            ],
        }
    )
    driver = build_driver(config, config.machines[0], None)  # type: ignore[arg-type]
    driver.connect()
    driver.read_snapshot()
    header = load_recording(tmp_path / "m07.jsonl").header
    assert (header["source"], header["machine"], header["signals"]) == ("collector", "m07", list(SIGNALS))


def test_replay_config_and_timing(tmp_path: Path) -> None:
    machine = ReplayMachine.model_validate({"id": "m07", "driver": "replay", "recording": str(SYNTHETIC)})
    now = datetime(2026, 12, 5, 12, 0, tzinfo=UTC)
    clock, duration = replay_clock_for(machine, now)
    assert duration == 420 and clock.base == now - timedelta(seconds=420)  # as fast as possible: ends now
    clock, _ = replay_clock_for(machine.model_copy(update={"speed": 1.0}), now)
    assert clock.base == now  # with the pauses: starts now
    clock, _ = replay_clock_for(machine.model_copy(update={"keep_time": True}), now)
    assert clock.base == datetime(2026, 12, 1, 8, 0, tzinfo=UTC)
    with pytest.raises(ValueError):
        ReplayMachine.model_validate({"id": "m07", "driver": "replay", "recording": "x.jsonl", "speed": -1})

    # with the pauses of the recording, scaled: 20 s of recording at speed 200 take about 0.1 s
    short = tmp_path / "short.jsonl"
    lines = SYNTHETIC.read_text().splitlines()
    short.write_text(
        "\n".join(line for line in lines if not line.startswith('{"t"') or json.loads(line)["t"] <= 20) + "\n"
    )
    driver, replay_clock = replay_driver(short)
    published: list[OutgoingMessage] = []
    poller = MachinePoller(
        "m07", driver, MessageFactory("demo", "plant1", "edge-1", "m07"),
        type("P", (), {"publish": staticmethod(published.append)})(),
        signals=SIGNALS, now=replay_clock.now, monotonic=replay_clock.monotonic,
    )  # fmt: skip
    started = time.monotonic()
    run_replay(poller, replay_clock, 20.0, 1.0, 200.0, threading.Event())
    assert 0.09 <= time.monotonic() - started < 2
    assert published and replay_clock.t == 20.0
