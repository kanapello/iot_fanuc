"""Compatibility with collectors of contract v1 (ADR 0013): collectors in the shops are not updated at once,
so the server accepts every frozen sample of shared/schemas/examples/v1 and stores what it should.

The samples are never changed or removed, only added: SHA256SUMS guards that."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ingest.contract import MessageValidator, ParsedMessage
from app.ingest.service import IngestService
from tests.conftest import SCHEMAS_DIR, seed_reference

Factory = async_sessionmaker[AsyncSession]
EXAMPLES_DIR = SCHEMAS_DIR / "examples" / "v1"
TELEMETRY_COLUMNS = (
    "connected", "mode", "run", "aut_code", "run_code", "alarm_code", "emergency_code", "motion", "emergency",
    "alarm", "program", "program_name", "feed_actual", "spindle_speed", "spindle_load", "feed_override",
    "spindle_override", "part_count",
)  # fmt: skip


def samples() -> dict[str, dict[str, Any]]:
    return {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in sorted(EXAMPLES_DIR.glob("*.json"))}


def of_kind(kind: str) -> dict[str, dict[str, Any]]:
    return {name: s for name, s in samples().items() if s["payload"]["schema"] == f"{kind}.v1"}


def encoded(sample: dict[str, Any]) -> tuple[str, bytes]:
    return sample["topic"], json.dumps(sample["payload"], ensure_ascii=False).encode()


def test_samples_are_frozen() -> None:
    """A sample is never changed or deleted; a new one is added to SHA256SUMS (sha256sum *.json > SHA256SUMS)."""
    listed = {}
    for line in (EXAMPLES_DIR / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split(maxsplit=1)
        listed[name.lstrip("*")] = digest
    present = {p.name for p in EXAMPLES_DIR.glob("*.json")}
    assert set(listed) <= present, f"frozen samples were removed: {sorted(set(listed) - present)}"
    assert present <= set(listed), f"samples not in SHA256SUMS: {sorted(present - set(listed))}"
    for name, digest in listed.items():
        actual = hashlib.sha256((EXAMPLES_DIR / name).read_bytes()).hexdigest()
        assert actual == digest, f"frozen sample {name} was changed: add a new sample instead"
    assert len(listed) >= 14


@pytest.mark.parametrize("name", sorted(samples()))
def test_every_sample_passes_the_contract(name: str, validator: MessageValidator) -> None:
    parsed = validator.parse(*encoded(samples()[name]))
    assert isinstance(parsed, ParsedMessage), getattr(parsed, "reason", parsed)


async def _rows(factory: Factory, sql: str) -> dict[str, dict[str, Any]]:
    async with factory() as session:
        return {str(r["msg_id"]): dict(r) for r in (await session.execute(text(sql))).mappings()}


async def test_every_sample_is_stored(service: IngestService, session_factory: Factory) -> None:
    """All samples in one batch (as a collector sends its buffer): nothing rejected, every row as expected."""
    await seed_reference(session_factory, org="demo", site="plant1", machine="sim01", collector="edge-sim-a")
    all_samples = samples()
    result = await service.handle_batch([encoded(s) for s in all_samples.values()])
    assert result.rejected == 0
    assert (result.telemetry_inserted, result.events_inserted, result.heartbeats) == (
        len(of_kind("telemetry")),
        len(of_kind("event")),
        len(of_kind("heartbeat")),
    )

    # telemetry: every known signal in its column, absent ones NULL, unknown ones ignored
    stored = await _rows(session_factory, "SELECT t.*, m.code FROM telemetry t JOIN machines m ON m.id = t.machine_id")
    for name, sample in of_kind("telemetry").items():
        body = sample["payload"]
        row = stored[body["msg_id"]]
        assert row["code"] == body["machine_id"] and row["collector_id"] == body["collector_id"], name
        assert row["ts"] == datetime.fromisoformat(body["ts"]) and row["seq"] == body["seq"], name
        for column in TELEMETRY_COLUMNS:
            assert row[column] == body["data"].get(column), f"{name}: {column}"

    # events: type, code, message in columns, the whole data in payload
    events = await _rows(session_factory, "SELECT e.*, m.code AS machine FROM machine_events e "
                                          "JOIN machines m ON m.id = e.machine_id")  # fmt: skip
    for name, sample in of_kind("event").items():
        body = sample["payload"]
        row = events[body["msg_id"]]
        assert row["machine"] == body["machine_id"], name
        assert (row["type"], row["code"], row["message"]) == (
            body["data"]["type"],
            body["data"].get("code"),
            body["data"].get("message"),
        ), name
        assert row["payload"] == body["data"], name

    # heartbeats: the newest one is the collector's state; a heartbeat without epoch keeps the known epoch
    heartbeats = sorted(of_kind("heartbeat").values(), key=lambda s: s["payload"]["ts"])
    epoch = next(s["payload"]["data"]["epoch"] for s in heartbeats if "epoch" in s["payload"]["data"])
    async with session_factory() as session:
        collector = (await session.execute(text("SELECT * FROM collectors WHERE id = 'edge-sim-a'"))).mappings().one()
    newest = heartbeats[-1]["payload"]
    assert collector["last_heartbeat"] == datetime.fromisoformat(newest["ts"])
    assert collector["version"] == newest["data"]["version"]
    assert collector["epoch"] == epoch and collector["buffer_lost_at"] is None


async def test_an_unknown_optional_field_in_data_is_accepted(service: IngestService, session_factory: Factory) -> None:
    """A collector of v1 with an optional field the server does not know yet: stored, the field ignored."""
    await seed_reference(session_factory, org="demo", site="plant1", machine="sim01", collector="edge-sim-a")
    sample = samples()["telemetry-unknown-field"]
    known = {"connected", *TELEMETRY_COLUMNS}
    assert set(sample["payload"]["data"]) - known, "the sample must carry a field the server does not know"
    result = await service.handle_batch([encoded(sample)])
    assert (result.telemetry_inserted, result.rejected) == (1, 0)
    row = (await _rows(session_factory, "SELECT * FROM telemetry"))[sample["payload"]["msg_id"]]
    assert row["part_count"] == sample["payload"]["data"]["part_count"]


async def test_a_heartbeat_without_epoch_from_an_older_collector(
    service: IngestService, session_factory: Factory
) -> None:
    await seed_reference(session_factory, org="demo", site="plant1", machine="sim01", collector="edge-sim-a")
    result = await service.handle_batch([encoded(samples()["heartbeat-without-epoch"])])
    assert (result.heartbeats, result.rejected) == (1, 0)
    async with session_factory() as session:
        row = (await session.execute(text("SELECT version, epoch, last_heartbeat FROM collectors"))).one()
    assert row.version == "0.4.0" and row.epoch is None and row.last_heartbeat is not None


def test_samples_directory_is_where_the_schemas_are() -> None:
    assert Path(EXAMPLES_DIR).is_dir() and (SCHEMAS_DIR / "telemetry.v1.json").is_file()
