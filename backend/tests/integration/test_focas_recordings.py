"""Recordings of a Fanuc control as tests (ADR 0014): edge/tests/recordings/<name>.jsonl with <name>.expected.json.

Each recording is replayed through the real FanucFocasDriver and the collector's poller, the messages go
through ingest, the worker builds the timeline; intervals of states, the parts made and the alarms must match
the reference written from the observation (not from a run).
"""

from __future__ import annotations

import json
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from collector.config import PartCounterConfig
from collector.drivers.fanuc_focas import FanucFocasDriver
from collector.drivers.focas_record import ReplayClock, ReplayLibrary, load_recording
from collector.messages import MessageFactory, OutgoingMessage
from collector.poller import MachinePoller
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.ingest.service import IngestService
from app.timeline import service as timeline
from app.worker.__main__ import Worker
from tests.conftest import seed_reference

Factory = async_sessionmaker[AsyncSession]
RECORDINGS = Path(__file__).resolve().parents[3] / "edge" / "tests" / "recordings"
CASES = sorted(p for p in RECORDINGS.glob("*.jsonl") if (RECORDINGS / f"{p.stem}.expected.json").is_file())


class Collected:
    def __init__(self) -> None:
        self.messages: list[OutgoingMessage] = []

    def publish(self, message: OutgoingMessage) -> None:
        self.messages.append(message)


def test_there_is_at_least_the_synthetic_recording() -> None:
    assert "synthetic-0i-md" in [p.stem for p in CASES]


@pytest.mark.parametrize("path", CASES, ids=[p.stem for p in CASES])
async def test_a_recording_gives_the_expected_timeline(
    path: Path, service: IngestService, session_factory: Factory
) -> None:
    expected: dict[str, Any] = json.loads((RECORDINGS / f"{path.stem}.expected.json").read_text(encoding="utf-8"))
    recording = load_recording(path)
    header = recording.header
    signals = tuple(expected.get("signals") or header.get("signals") or ("status", "program", "part_count", "alarms"))
    counter = PartCounterConfig(**(expected.get("part_counter_config") or header.get("part_counter") or {}))
    interval = float(header.get("poll_interval_s") or 1.0)
    tolerance = float(expected.get("tolerance_s", 1))

    seed = await seed_reference(session_factory, org="demo", site="plant1", machine="m07", collector="edge-1")
    clock = ReplayClock(recording.started)
    driver = FanucFocasDriver(
        "", "replay", part_counter=counter, signals=signals, library=ReplayLibrary(recording, clock)
    )
    sink = Collected()
    poller = MachinePoller(
        "m07",
        driver,
        MessageFactory("demo", "plant1", "edge-1", "m07"),
        sink,
        poll_interval_s=interval,
        signals=signals,
        now=clock.now,
        monotonic=clock.monotonic,
    )
    t = 0.0
    while t <= recording.duration_s:
        clock.advance_to(t)
        poller.poll_once()
        t += interval

    result = await service.handle_batch([(m.topic, m.payload) for m in sink.messages])
    assert result.rejected == 0 and result.telemetry_inserted > 0

    end = recording.started + timedelta(seconds=recording.duration_s)
    worker = Worker(Settings(), session_factory)
    for _ in range(3):
        await worker.rebuild_timeline(seed.machine, end)

    def at(moment: Any) -> float:
        return round((moment - recording.started).total_seconds(), 1)

    async with session_factory() as session:
        intervals = await timeline.get_intervals(session, [seed.machine_id], recording.started, end)
        parts = (
            await session.execute(
                text("SELECT COALESCE(sum(delta), 0) FROM part_events WHERE machine_id = :m"), {"m": seed.machine_id}
            )
        ).scalar_one()
        alarms = (
            await session.execute(
                text("SELECT code, ts FROM machine_events WHERE machine_id = :m AND type = 'alarm_raised' ORDER BY ts"),
                {"m": seed.machine_id},
            )
        ).all()
        counts = (
            (
                await session.execute(
                    text(
                        "SELECT part_count FROM telemetry WHERE machine_id = :m AND part_count IS NOT NULL ORDER BY ts"
                    ),
                    {"m": seed.machine_id},
                )
            )
            .scalars()
            .all()
        )

    got = [(i["state"], at(i["start_ts"]), at(i["end_ts"] or end)) for i in intervals]
    want = [(state, float(a), float(b)) for state, a, b in expected["intervals"]]
    assert [g[0] for g in got] == [w[0] for w in want], f"states: {got}"
    for (state, a, b), (_, wa, wb) in zip(got, want, strict=True):
        assert abs(a - wa) <= tolerance and abs(b - wb) <= tolerance, f"{state} {a}-{b}, expected {wa}-{wb}: {got}"

    assert parts == expected["parts"]
    if "part_count" in expected:
        assert (counts[0], counts[-1]) == (expected["part_count"]["first"], expected["part_count"]["last"])
    if "alarms" in expected:
        assert [(code, at(ts)) for code, ts in alarms] == [(code, float(s)) for code, s in expected["alarms"]]
    if "program" in expected:
        # while the control did not answer (OFFLINE) there is no program
        assert {i["program"] for i in intervals if i["state"] != "OFFLINE"} == {expected["program"]}
