"""Collector entry point: ``python -m collector.main --config config.yaml``."""

from __future__ import annotations

import argparse
import json
import logging
import signal
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path

from collector.buffer import Buffer
from collector.config import (
    CollectorConfig,
    FanucFocasMachine,
    MachineConfig,
    ReplayMachine,
    SimulatorMachine,
    load_config,
)
from collector.drivers.base import MachineDriver
from collector.drivers.focas_record import Recorder, ReplayClock, ReplayLibrary, load_recording
from collector.drivers.simulator import SimulatorDriver, load_scenario
from collector.health import run_heartbeat
from collector.messages import MessageFactory
from collector.poller import MachinePoller
from collector.publisher import MqttPublisher

log = logging.getLogger("collector")


class LaggedClock:
    """Clock that runs ``lag_s`` behind real time; the simulator uses it to replay history."""

    def __init__(self, lag_s: float = 0.0) -> None:
        self.lag_s = lag_s

    def monotonic(self) -> float:
        return time.monotonic() - self.lag_s

    def wall(self) -> float:
        return time.time() - self.lag_s

    def now(self) -> datetime:
        return datetime.now(UTC) - timedelta(seconds=self.lag_s)


def build_driver(
    config: CollectorConfig,
    machine: MachineConfig,
    clock: LaggedClock,
    recent_since: float | None = None,
    replay_clock: ReplayClock | None = None,
) -> MachineDriver:
    if isinstance(machine, FanucFocasMachine):
        if config.focas is None:
            raise ValueError("config section 'focas.library_path' is required for fanuc_focas machines")
        from collector.drivers.fanuc_focas import FanucFocasDriver

        recorder = None
        if machine.record:
            meta = {
                "machine": machine.id,
                "signals": list(machine.signals),
                "part_counter": machine.part_counter.model_dump(),
                "poll_interval_s": machine.poll_interval_ms / 1000,
            }
            recorder = Recorder(machine.record, "collector", meta)
            log.info("%s: recording FOCAS calls to %s", machine.id, machine.record)
        return FanucFocasDriver(
            config.focas.library_path,
            machine.ip,
            machine.port,
            machine.part_counter,
            signals=machine.signals,
            recorder=recorder,
        )
    if isinstance(machine, ReplayMachine):
        from collector.drivers.fanuc_focas import FanucFocasDriver

        if replay_clock is None:
            raise ValueError("a replay machine needs its replay clock")
        library = ReplayLibrary(load_recording(machine.recording), replay_clock)
        return FanucFocasDriver(
            "", f"replay:{machine.id}", part_counter=machine.part_counter, signals=machine.signals, library=library
        )
    scenario = load_scenario(machine.profile, config.scenarios_dir)
    recent = load_scenario(machine.recent_profile, config.scenarios_dir) if machine.recent_profile else None
    return SimulatorDriver(
        scenario,
        offset_s=machine.offset_s,
        time_scale=machine.time_scale,
        clock=clock.wall,
        anchor=0.0,
        recent=recent,
        recent_since=recent_since,
    )


def recent_profile_since(config: CollectorConfig, now: float) -> dict[str, float]:
    """When each simulated machine with a ``recent_profile`` switched to it (Unix time).

    Fixed on the first start (``recent_hours`` before it) and kept next to the buffer: the moment must
    not move on a restart, or the part counter of the machine would jump.
    """
    marker = Path(config.buffer.path).with_name("recent-profile.json")
    try:
        known = {str(k): float(v) for k, v in json.loads(marker.read_text(encoding="utf-8")).items()}
    except (OSError, ValueError, AttributeError):
        known = {}
    result = {}
    for m in config.machines:
        if isinstance(m, SimulatorMachine) and m.recent_profile:
            result[m.id] = known.get(m.id, now - m.recent_hours * 3600)
    if result and result != known:
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(json.dumps({**known, **result}), encoding="utf-8")
    return result


def history_to_replay(config: CollectorConfig, buffer: Buffer) -> set[str]:
    """Simulated machines that replay their history on this start.

    Only on the very first start of a machine. The fact is kept in a file next to
    the buffer, not in the buffer itself: a lost buffer must look like a real
    collector that lost its buffer (new epoch, seq from 1), not like a new
    installation that sends the same hours of history a second time.
    """
    marker = Path(config.buffer.path).with_name("history-replayed.json")
    try:
        done = set(json.loads(marker.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        done = set()
    wanted = {
        m.id
        for m in config.machines
        if isinstance(m, SimulatorMachine) and m.backfill_hours > 0 and m.id not in done and not buffer.has_seq(m.id)
    }
    if wanted:
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(json.dumps(sorted(done | wanted)), encoding="utf-8")
    return wanted


def replay_clock_for(machine: ReplayMachine, now: datetime) -> tuple[ReplayClock, float]:
    """The clock of a replay and the length of the recording: the moments of the recording as they were
    (``keep_time``), else moved to end now (as fast as possible) or to start now (with pauses)."""
    recording = load_recording(machine.recording)
    duration = recording.duration_s
    moved = now - timedelta(seconds=duration) if machine.speed == 0 else now
    return ReplayClock(recording.started if machine.keep_time else moved), duration


def run_replay(
    poller: MachinePoller,
    clock: ReplayClock,
    duration_s: float,
    interval_s: float,
    speed: float,
    stop: threading.Event,
) -> None:
    """Poll through the recording, one poll interval of its time at a time; then the machine stops."""
    log.info("%s: replaying %.0f s of FOCAS calls (speed %s)", poller.machine_id, duration_s, speed or "max")
    t = 0.0
    while t <= duration_s and not stop.is_set():
        clock.advance_to(t)
        poller.poll_once()
        if speed > 0:
            stop.wait(interval_s / speed)
        t += interval_s
    log.info("%s: replay finished", poller.machine_id)


def run_machine(
    poller: MachinePoller, clock: LaggedClock, step: Callable[[float], float], stop: threading.Event
) -> None:
    """Replay the simulated past in fast-forward (if any), then poll in real time.

    ``step(lag_s)``: how far the replayed clock moves after a poll made ``lag_s`` seconds in the past.
    """
    if clock.lag_s > 0:
        log.info("%s: replaying %.1f h of simulated history", poller.machine_id, clock.lag_s / 3600)
        while clock.lag_s > 0 and not stop.is_set():
            poller.poll_once()
            clock.lag_s = max(0.0, clock.lag_s - step(clock.lag_s))
        log.info("%s: history replayed, switching to real time", poller.machine_id)
    poller.run(stop)


def run(config: CollectorConfig, stop: threading.Event) -> None:
    buffer = Buffer(config.buffer.path, config.buffer.max_age_days)
    publisher = MqttPublisher(config.mqtt, client_id=config.collector_id, buffer=buffer)
    replay = history_to_replay(config, buffer)
    switched = recent_profile_since(config, time.time())
    pollers: list[MachinePoller] = []
    threads: list[threading.Thread] = []
    for machine in config.machines:
        clock = LaggedClock()
        step: Callable[[float], float] = lambda _lag: 1.0  # noqa: E731
        if isinstance(machine, SimulatorMachine) and machine.id in replay:
            clock.lag_s, step = machine.backfill_hours * 3600, machine.backfill_step
        replay_clock, duration_s = (
            replay_clock_for(machine, datetime.now(UTC)) if isinstance(machine, ReplayMachine) else (None, 0.0)
        )
        timing: LaggedClock | ReplayClock = replay_clock or clock
        poller = MachinePoller(
            machine.id,
            build_driver(config, machine, clock, switched.get(machine.id), replay_clock),
            MessageFactory(
                config.org, config.site, config.collector_id, machine.id, partial(buffer.next_seq, machine.id)
            ),
            publisher,
            poll_interval_s=machine.poll_interval_ms / 1000,
            keyframe_interval_s=config.keyframe_interval_s,
            signals=machine.signals,
            now=timing.now,
            monotonic=timing.monotonic,
        )
        pollers.append(poller)
        if isinstance(machine, ReplayMachine) and replay_clock is not None:
            target: Callable[..., None] = run_replay
            interval_s = machine.poll_interval_ms / 1000
            args: tuple[object, ...] = (poller, replay_clock, duration_s, interval_s, machine.speed, stop)
        else:
            target, args = run_machine, (poller, clock, step, stop)
        threads.append(threading.Thread(target=target, args=args, name=f"poller-{machine.id}"))
    publisher.start()
    threads.append(
        threading.Thread(
            target=run_heartbeat,
            args=(
                config.org,
                config.site,
                config.collector_id,
                publisher,
                buffer,
                lambda: {p.machine_id: p.connected for p in pollers},
                stop,
            ),
            name="heartbeat",
        )
    )
    for thread in threads:
        thread.start()
    log.info("collector %s started with %d machine(s)", config.collector_id, len(pollers))
    stop.wait()
    for thread in threads:
        thread.join(timeout=5)
    publisher.stop()
    buffer.close()
    log.info("collector stopped")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Machine monitor edge collector")
    parser.add_argument("--config", default="config.yaml")
    parser.add_argument("--log-level", default="INFO")
    args = parser.parse_args(argv)
    logging.basicConfig(level=args.log_level, format="%(asctime)s %(levelname)s %(name)s %(threadName)s %(message)s")

    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    run(load_config(args.config), stop)


if __name__ == "__main__":
    main()
