"""What the collector sends is contract v1 (ADR 0013): every message passes shared/schemas/*.v1.json,
carries only fields the schema describes, and every kind of message has a frozen sample in
shared/schemas/examples/v1. Sources: the simulator on every scenario, the Fanuc driver on the fake Fwlib,
the heartbeat of the collector."""

from __future__ import annotations

import json
import re
import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from conftest import SCHEMAS_DIR
from jsonschema import Draft202012Validator

from collector.buffer import Buffer
from collector.drivers.base import MachineDriver
from collector.drivers.fanuc_focas import FanucFocasDriver
from collector.drivers.simulator import DEFAULT_SCENARIOS_DIR, SimulatorDriver, load_scenario
from collector.health import run_heartbeat
from collector.messages import MessageFactory, OutgoingMessage
from collector.poller import MachinePoller

EXAMPLES_DIR = SCHEMAS_DIR / "examples" / "v1"
START = datetime(2026, 11, 16, 19, 0, 0, tzinfo=UTC)
ALL_SIGNALS = ("status", "program", "part_count", "alarms", "feed_actual", "spindle_speed", "spindle_load")
MINIMAL_SIGNALS = ("status", "program", "part_count", "alarms")
MACHINE_TOPIC = re.compile(
    r"^mm/v1/([A-Za-z0-9][A-Za-z0-9_.-]*)/([A-Za-z0-9][A-Za-z0-9_.-]*)/([^/]+)/(telemetry|event)$"
)
HEARTBEAT_TOPIC = re.compile(r"^mm/v1/[^/]+/[^/]+/collector/([^/]+)/heartbeat$")


class Recorder:
    def __init__(self) -> None:
        self.messages: list[OutgoingMessage] = []

    def publish(self, message: OutgoingMessage) -> None:
        self.messages.append(message)


def _schema(name: str) -> dict[str, Any]:
    schema: dict[str, Any] = json.loads((SCHEMAS_DIR / f"{name}.json").read_text(encoding="utf-8"))
    return schema


def poll(driver: MachineDriver, signals: tuple[str, ...], seconds: int, clock: list[float], step: float = 1.0) -> list:
    """Runs the real poller over ``seconds`` of (simulated) time; returns what it published."""
    recorder = Recorder()
    poller = MachinePoller(
        "m07",
        driver,
        MessageFactory("demo", "plant1", "edge-1", "m07"),
        recorder,
        keyframe_interval_s=10,
        signals=signals,
        now=lambda: START + timedelta(seconds=clock[0]),
        monotonic=lambda: clock[0],
    )
    t = 0.0
    while t < seconds:
        clock[0] = t
        poller.poll_once()
        t += step
    return recorder.messages


def check_v1(messages: list[OutgoingMessage], validators: dict[str, Draft202012Validator]) -> dict[str, set[str]]:
    """Each message: valid v1, topic of v1 matching the body, only fields the schema knows.

    Returns the kinds seen: {"telemetry": {...data fields}, "event": {...types}, "heartbeat": {...}}.
    """
    allowed = {
        name: set(_schema(f"{name}.v1")["properties"]["data"]["properties"])
        for name in ("telemetry", "event", "heartbeat")
    }
    envelope = set(_schema("envelope.v1")["properties"])
    seen: dict[str, set[str]] = {"telemetry": set(), "event": set(), "heartbeat": set()}
    for message in messages:
        body = json.loads(message.payload)
        kind = body["schema"].removesuffix(".v1")
        validators[body["schema"]].validate(body)
        assert set(body) <= envelope, f"unknown envelope fields {set(body) - envelope}"
        # the schema of v1 tolerates unknown data fields (for newer collectors); this collector sends none
        assert set(body["data"]) <= allowed[kind], (
            f"{kind}: fields outside the schema {set(body['data']) - allowed[kind]}"
        )
        if kind == "heartbeat":
            match = HEARTBEAT_TOPIC.match(message.topic)
            assert match and match.group(1) == body["collector_id"], message.topic
            seen[kind] |= set(body["data"])
        else:
            match = MACHINE_TOPIC.match(message.topic)
            assert match and match.group(3) == body["machine_id"] and match.group(4) == kind, message.topic
            seen[kind] |= {body["data"]["type"]} if kind == "event" else set(body["data"])
    return seen


SCENARIOS = sorted(p.stem for p in DEFAULT_SCENARIOS_DIR.glob("*.yaml"))


@pytest.mark.parametrize("signals", [ALL_SIGNALS, MINIMAL_SIGNALS], ids=["all-signals", "minimal-signals"])
@pytest.mark.parametrize("profile", SCENARIOS)
def test_simulator_messages_are_v1(
    profile: str, signals: tuple[str, ...], validators: dict[str, Draft202012Validator]
) -> None:
    clock = [0.0]
    scenario = load_scenario(profile)
    driver = SimulatorDriver(scenario, clock=lambda: clock[0], anchor=0.0)
    messages = poll(driver, signals, int(scenario.total_duration_s) + 60, clock, step=2.0)
    assert messages
    check_v1(messages, validators)


def test_fanuc_driver_messages_are_v1(fake_lib: Any, validators: dict[str, Draft202012Validator]) -> None:
    """The FOCAS driver on the fake Fwlib: a running machine, an alarmed one, an unreachable one."""
    seen: dict[str, set[str]] = {"telemetry": set(), "event": set(), "heartbeat": set()}
    for ip in ("10.0.0.1", "10.0.0.2", "10.9.9.9"):  # running / alarm SV0401 / no answer
        for signals in (ALL_SIGNALS, MINIMAL_SIGNALS):
            driver = FanucFocasDriver(fake_lib.path, ip, signals=list(signals))
            for kind, values in check_v1(poll(driver, signals, 15, [0.0]), validators).items():
                seen[kind] |= values
    assert "alarm_raised" in seen["event"]
    assert {"spindle_load", "feed_actual", "part_count", "alarm_code"} <= seen["telemetry"]


def test_heartbeat_is_v1(tmp_path: Path, validators: dict[str, Draft202012Validator]) -> None:
    buffer = Buffer(str(tmp_path / "buffer.db"))
    stop = threading.Event()
    recorder = Recorder()

    def publish_once(message: OutgoingMessage) -> None:
        recorder.publish(message)
        stop.set()

    publisher: Any = type("P", (), {"publish": staticmethod(publish_once)})()
    machines: Callable[[], dict[str, bool]] = lambda: {"m07": True, "m08": False}  # noqa: E731
    run_heartbeat("demo", "plant1", "edge-1", publisher, buffer, machines, stop)
    seen = check_v1(recorder.messages, validators)
    assert seen["heartbeat"] == {"version", "uptime_s", "buffer_size", "epoch", "machines"}
    buffer.close()


def test_every_kind_the_collector_sends_has_a_frozen_sample(validators: dict[str, Draft202012Validator]) -> None:
    """Each event type of the schema and each kind of message is among the samples, and the samples are v1."""
    samples = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in EXAMPLES_DIR.glob("*.json")}
    for name, sample in samples.items():
        validators[sample["payload"]["schema"]].validate(sample["payload"])
        assert sample["topic"].split("/")[:2] == ["mm", "v1"], name
    event_types = set(_schema("event.v1")["properties"]["data"]["properties"]["type"]["enum"])
    sampled = {s["payload"]["data"]["type"] for s in samples.values() if s["payload"]["schema"] == "event.v1"}
    assert sampled == event_types, f"event types without a sample: {event_types - sampled}"
    assert {"telemetry", "heartbeat"} <= {name.split("-")[0] for name in samples}
