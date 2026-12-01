"""Downtime review (ADR 0016): one definition of a stop, reasons by time, partial ones apart, a reason that
replaces the overlapping ones, batches in one transaction, and the overview counting what the page lists."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.admin import identity, journal
from app.api.main import app
from app.core.config import Settings
from app.reports import downtime as review
from app.reports.service import downtime_pareto
from app.timeline import service as timeline
from app.timeline.builder import ALARM, IDLE, OFFLINE, RUN, SETUP, STOP
from app.timeline.episodes import group_episodes
from app.worker.__main__ import Worker
from tests.conftest import Seed, put_samples, seed_reference

Factory = async_sessionmaker[AsyncSession]
SETTINGS = Settings()
MIN = 300.0  # the default filter of the page: 5 minutes
H = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)


def t(seconds: float, base: datetime = H) -> datetime:
    return base + timedelta(seconds=seconds)


# ---------------------------------------------------------------- the definition, without a database


def test_a_stop_is_stop_with_the_idle_it_grew_from_and_an_alarm_is_apart() -> None:
    parts = [
        (RUN, t(0), t(600)),
        (IDLE, t(600), t(720)),  # the first 2 minutes of a stop
        (STOP, t(720), t(1500)),
        (ALARM, t(1500), t(1600)),  # right after the stop: an episode of its own
        (IDLE, t(1600), t(1720)),
        (STOP, t(1720), t(1800)),
        (RUN, t(1800), t(1900)),
        (IDLE, t(1900), t(1950)),  # a pause that never became a stop
        (SETUP, t(1950), t(2000)),
        (SETUP, t(2000), t(2100)),  # one state twice in a row (a rebuilt border): one episode
        (OFFLINE, t(2100), None),
    ]
    found = [(e.state, e.start, e.end) for e in group_episodes(7, parts)]
    assert found == [
        (STOP, t(600), t(1500)),
        (ALARM, t(1500), t(1600)),
        (STOP, t(1600), t(1800)),
        (IDLE, t(1900), t(1950)),
        (SETUP, t(1950), t(2100)),
        (OFFLINE, t(2100), None),
    ]
    # a gap between intervals (one not read, or RUN) splits; a STOP never swallows a following IDLE
    assert [(e.state, e.start) for e in group_episodes(7, [(IDLE, t(0), t(100)), (STOP, t(200), None)])] == [
        (IDLE, t(0)),
        (STOP, t(200)),
    ]
    assert [e.state for e in group_episodes(7, [(STOP, t(0), t(100)), (IDLE, t(100), t(150))])] == [STOP, IDLE]


def test_a_little_reason_or_a_little_without_one_is_rounding_of_borders() -> None:
    assert review.status_of(3600, 0) == "none"
    assert review.status_of(3600, 20) == "none"  # 20 s of an hour: a border moved by a rebuild
    assert review.status_of(3600, 3580) == "full"
    assert review.status_of(3600, 1800) == "partial"
    assert review.status_of(40, 15) == "partial"  # a short stop: a tenth of it, not 30 s
    assert review.status_of(40, 2) == "none" and review.status_of(40, 38) == "full"


# ---------------------------------------------------------------- one machine through its day


@dataclass
class Line:
    seed: Seed
    machine: dict[str, Any]
    t0: datetime
    now: datetime

    def at(self, seconds: float) -> datetime:
        return self.t0 + timedelta(seconds=seconds)


def scenario(t0: datetime, end_s: int) -> list[dict[str, Any]]:
    """A sample every 10 s: RUN, a stop of 15 min, RUN, an alarm of 6 min, RUN, a pause of 100 s, RUN, a stop
    of 200 s (shorter than the filter), RUN, and a stop going on until the end."""
    plan = [
        (0, 600, {"run": "START"}),
        (600, 1500, {}),
        (1500, 2100, {"run": "START"}),
        (2100, 2460, {"run": "START", "alarm": True}),
        (2460, 3000, {"run": "START"}),
        (3000, 3100, {}),
        (3100, 3700, {"run": "START"}),
        (3700, 3900, {}),
        (3900, 4500, {"run": "START"}),
        (4500, end_s, {}),
    ]
    return [{"ts": t0 + timedelta(seconds=s), **signals} for a, b, signals in plan for s in range(a, b, 10)]


async def build(factory: Factory, machine: dict[str, Any], t0: datetime, now: datetime) -> None:
    await put_samples(factory, machine["id"], scenario(t0, int((now - t0).total_seconds()) - 5), collector="c1")
    worker = Worker(SETTINGS, factory)
    for _ in range(10):
        await worker.rebuild_timeline(machine, now)
        await worker.update_oee(machine, now)


@pytest.fixture
async def line(session_factory: Factory) -> Line:
    seed = await seed_reference(session_factory)
    now = datetime.now(UTC).replace(microsecond=0)
    t0 = now - timedelta(seconds=7200)
    await build(session_factory, seed.machine, t0, now)
    return Line(seed, seed.machine, t0, now)


async def test_one_function_gives_the_stops_and_the_start_on_the_operator_screen(
    line: Line, session_factory: Factory
) -> None:
    m, at = line.machine["id"], line.at
    async with session_factory() as session:
        found = await timeline.downtime_episodes(session, [m], at(0), line.now, line.now)
        assert [(e.state, e.start, e.end) for e in found] == [
            (STOP, at(600), at(1500)),  # with its first 2 minutes of IDLE
            (ALARM, at(2100), at(2460)),
            (STOP, at(3700), at(3900)),
            (STOP, at(4500), None),  # still going on; the pause of 100 s is no stop
        ]
        # the live screen gives the start of the same episode: the reason is entered from there
        state = await timeline.current_state(session, m)
        assert state is not None and (state["state"], state["downtime_since"]) == (STOP, at(4500))
        assert await timeline.latest_downtime_start(session, m) == at(4500)
        # a period touching only the IDLE part of a stop still finds the whole stop
        touching = await timeline.downtime_episodes(session, [m], at(650), at(700), line.now)
        assert [(e.start, e.end) for e in touching] == [(at(600), at(1500))]
        assert await timeline.downtime_episodes(session, [m], at(1500), at(2100), line.now) == []
        # every kind of episode, when asked: the pause is one of its own
        every = await timeline.downtime_episodes(session, [m], at(0), line.now, line.now, (IDLE, STOP, ALARM))
        assert (IDLE, at(3000), at(3100)) in [(e.state, e.start, e.end) for e in every]


async def test_reasons_attach_by_time_and_a_partial_stop_is_apart(line: Line, session_factory: Factory) -> None:
    m, at, seed = line.machine["id"], line.at, line.seed
    async with session_factory() as session, session.begin():
        # the operator gave the first stop a reason from its start: it lasts until the machine ran again
        await journal.add_annotation(session, m, at(600), None, seed.unplanned_reason_id, None, None, "kiosk 1")
        # half of the alarm got a reason afterwards
        await journal.add_annotation(session, m, at(2100), at(2280), seed.planned_reason_id, "half", None, "Petrov")

    async with session_factory() as session:
        rows = {r["start_ts"]: r for r in await review.describe(session, [line.machine], at(0), line.now, line.now)}
        result = await review.review(session, [line.machine], at(0), line.now, line.now, MIN, False)
        only = await review.review(session, [line.machine], at(0), line.now, line.now, MIN, True)
        every = await review.review(session, [line.machine], at(0), line.now, line.now, 0, False)
    first, alarm, short, current = rows[at(600)], rows[at(2100)], rows[at(3700)], rows[at(4500)]
    assert (first["status"], first["reason"]["name"], first["annotated_by"]) == ("full", "torg no material", "kiosk 1")
    assert (alarm["status"], alarm["unexplained_s"], alarm["annotated_by"]) == ("partial", 180.0, "Petrov")
    assert alarm["reason"]["name"] == "torg changeover" and alarm["comment"] == "half"
    assert (short["status"], short["duration_s"]) == ("none", 200.0)
    assert (current["status"], current["open"], current["end_ts"]) == ("none", True, None)

    # newest first; the stop of 200 s is shorter than the filter
    assert [r["start_ts"] for r in result["episodes"]] == [at(4500), at(2100), at(600)]
    summary = result["summary"]
    assert summary["min_duration_s"] == MIN
    assert (summary["unexplained"]["count"], summary["unexplained"]["duration_s"]) == (1, current["duration_s"])
    assert summary["unexplained"]["by_state"][STOP] == {"count": 1, "duration_s": current["duration_s"]}
    assert summary["partial"] == {"count": 1, "unexplained_s": 180.0}  # never "without a reason" as a whole
    assert summary["annotated"] == {"count": 1}
    # only those still missing a reason: no reason at all, or a part of it
    assert [r["start_ts"] for r in only["episodes"]] == [at(4500), at(2100)]
    assert every["summary"]["unexplained"]["count"] == 2  # with the short one


async def test_a_new_reason_replaces_the_reasons_it_overlaps(line: Line, session_factory: Factory) -> None:
    m, at, seed = line.machine["id"], line.at, line.seed
    x, y = seed.unplanned_reason_id, seed.planned_reason_id

    async def put(start: float, end: float | None, reason: int, author: str) -> None:
        async with session_factory() as session, session.begin():
            await journal.add_annotation(
                session, m, at(start), None if end is None else at(end), reason, None, None, author
            )

    async def stored() -> list[tuple[Any, ...]]:
        async with session_factory() as session:
            found = await session.execute(
                text(
                    "SELECT start_ts, end_ts, reason_id, author FROM downtime_annotations "
                    "WHERE machine_id = :m ORDER BY start_ts"
                ),
                {"m": m},
            )
            return [tuple(r) for r in found]

    await put(500, 1600, x, "old")  # a closed reason around the first stop
    await put(2000, None, x, "operator")  # an open one: lasts until the RUN after the alarm (2460)
    await put(3800, 4000, x, "old")
    await put(4400, 4600, x, "old")
    await put(4500, None, x, "operator")  # the current stop

    await put(600, 1500, y, "master")  # inside the old one: it is split around
    await put(2100, 2460, y, "master")  # the open one is cut before the alarm
    await put(3700, 3900, y, "master")  # the old one keeps the part after
    await put(4500, None, y, "master")  # the current stop again: the operator's reason is replaced
    assert await stored() == [
        (at(500), at(600), x, "old"),
        (at(600), at(1500), y, "master"),
        (at(1500), at(1600), x, "old"),
        (at(2000), at(2100), x, "operator"),
        (at(2100), at(2460), y, "master"),
        (at(3700), at(3900), y, "master"),
        (at(3900), at(4000), x, "old"),
        (at(4400), at(4500), x, "old"),
        (at(4500), None, y, "master"),
    ]
    # one reason per moment: the resolved spans never overlap
    async with session_factory() as session:
        overlapping = await session.execute(
            text(
                "SELECT count(*) FROM downtime_annotations_resolved a JOIN downtime_annotations_resolved b "
                "ON a.machine_id = b.machine_id AND a.id < b.id AND a.start_ts < COALESCE(b.effective_end_ts, now()) "
                "AND b.start_ts < COALESCE(a.effective_end_ts, now())"
            )
        )
        assert overlapping.scalar_one() == 0
    # an open reason split in two: the part after the span stays open and ends at the same RUN
    await put(4510, 4520, x, "master")
    async with session_factory() as session:
        tail = [
            a for a in await journal.list_annotations(session, [m], at(4520), line.now) if a["start_ts"] == at(4520)
        ]
    assert [(a["reason_id"], a["open_ended"], a["end_ts"]) for a in tail] == [(y, True, None)]


# ---------------------------------------------------------------- through the API


@pytest.fixture
async def client(session_factory: Factory) -> AsyncIterator[httpx.AsyncClient]:
    """HTTP client of the API, signed in as the superadmin."""
    app.state.settings = SETTINGS
    app.state.session_factory = session_factory
    app.state.redis = None
    async with session_factory() as session, session.begin():
        await identity.bootstrap(session, SETTINGS)
        token = await identity.login(session, SETTINGS, SETTINGS.admin_username, SETTINGS.admin_password)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://test/api/v1", headers={"Authorization": f"Bearer {token}"}
    ) as http:
        yield http


async def second_machine(factory: Factory, seed: Seed, now: datetime) -> dict[str, Any]:
    """Another machine of the site, in an area of its own, with the same day."""
    from app.admin import service as admin

    async with factory() as session, session.begin():
        area = (
            await session.execute(
                text("INSERT INTO areas (site_id, name) VALUES (:s, 'second area') RETURNING id"), {"s": seed.site_id}
            )
        ).scalar_one()
        machine_id = (
            await session.execute(
                text(
                    "INSERT INTO machines (site_id, area_id, code, name, collector_id) "
                    "VALUES (:s, :a, 'm2', 'torg m2', 'c1') RETURNING id"
                ),
                {"s": seed.site_id, "a": area},
            )
        ).scalar_one()
    async with factory() as session:
        (machine,) = await admin.list_machines(session, [machine_id])
    await build(factory, machine, now - timedelta(seconds=7200), now)
    return machine


def unexplained_s(pareto: list[dict[str, Any]]) -> float:
    return sum(r["duration_s"] for r in pareto if r["reason_id"] is None)


async def test_the_overview_counts_the_stops_the_page_lists(
    line: Line, session_factory: Factory, client: httpx.AsyncClient
) -> None:
    other = await second_machine(session_factory, line.seed, line.now)
    site, area = line.seed.site_id, line.seed.area_id
    # half of the alarm of the first machine got a reason: partial, not "without a reason"
    half = {
        "machine_id": line.machine["id"],
        "start_ts": line.at(2100).isoformat(),
        "end_ts": line.at(2280).isoformat(),
    }
    body = {"episodes": [half], "reason_id": line.seed.unplanned_reason_id}
    assert (await client.post("/downtime/annotations", json=body)).status_code == 201

    for scope in (
        {"site_id": site},
        {"site_id": site, "area_id": area},
        {"site_id": site, "area_id": other["area_id"]},
    ):
        overview = (await client.get("/overview", params={**scope, "period": "7d"})).json()
        page = (
            await client.get("/downtime/episodes", params={**scope, "period": "7d", "unexplained_only": True})
        ).json()
        counted = overview["downtime"]["unexplained"]["episodes"]
        assert counted["min_duration_s"] == MIN == page["summary"]["min_duration_s"]  # the same threshold, written
        assert counted["unexplained"]["count"] == page["summary"]["unexplained"]["count"], scope
        assert counted["unexplained"]["count"] == sum(1 for r in page["episodes"] if r["status"] == "none"), scope
        assert counted["partial"]["count"] == page["summary"]["partial"]["count"], scope
    # the last scope, the second machine: its first stop, its alarm and its current stop
    assert counted["unexplained"]["count"] == 3
    # the whole site: the first machine adds its first and current stops (its alarm is partial)
    whole = (await client.get("/downtime/episodes", params={"site_id": site, "period": "7d"})).json()
    assert whole["summary"]["unexplained"]["count"] == 5 and whole["period"]["key"] == "7d"
    # a lower threshold shows the stops of 200 s too
    lower = (await client.get("/downtime/episodes", params={"site_id": site, "period": "7d", "min_minutes": 0})).json()
    assert lower["summary"]["unexplained"]["count"] == 7 and lower["filters"]["min_minutes"] == 0


async def test_reasons_given_on_the_page_leave_the_pareto_and_the_overview(
    line: Line, session_factory: Factory, client: httpx.AsyncClient
) -> None:
    """The e2e of the page in short: two stops get a reason — the time without a reason drops by their hours."""
    m, at, site = line.machine["id"], line.at, line.seed.site_id
    period = {"from": at(0).isoformat(), "to": at(4400).isoformat(), "machine_id": m}
    before = (await client.get("/reports/pareto", params=period)).json()
    overview_before = (await client.get("/overview", params={"site_id": site, "period": "7d"})).json()
    page = (await client.get("/downtime/episodes", params={**period, "unexplained_only": True})).json()
    picked = [r for r in page["episodes"] if r["status"] == "none"]
    assert len(picked) == 2  # the first stop and the alarm
    hours = sum(r["duration_s"] for r in picked)
    body = {
        "episodes": [{"machine_id": m, "start_ts": r["start_ts"], "end_ts": r["end_ts"]} for r in picked],
        "reason_id": line.seed.unplanned_reason_id,
        "comment": "  no blanks  ",
    }
    created = await client.post("/downtime/annotations", json=body)
    assert created.status_code == 201 and created.json()["count"] == 2

    after = (await client.get("/reports/pareto", params=period)).json()
    assert unexplained_s(before) - unexplained_s(after) == pytest.approx(hours)
    overview_after = (await client.get("/overview", params={"site_id": site, "period": "7d"})).json()
    was, now = overview_before["downtime"]["unexplained"], overview_after["downtime"]["unexplained"]
    assert was["episodes"]["unexplained"]["count"] - now["episodes"]["unexplained"]["count"] == 2
    assert was["episodes"]["unexplained"]["duration_s"] - now["episodes"]["unexplained"]["duration_s"] == (
        pytest.approx(hours, abs=5)
    )
    rows = (await client.get("/downtime/episodes", params=period)).json()["episodes"]
    assert {(r["status"], r["annotated_by"], r["comment"]) for r in rows if r["start_ts"] in body_starts(body)} == {
        ("full", "Суперадминистратор", "no blanks")  # the full name of the superadmin
    }


def body_starts(body: dict[str, Any]) -> set[str]:
    return {e["start_ts"] for e in body["episodes"]}


async def test_a_batch_is_all_or_nothing(line: Line, session_factory: Factory, client: httpx.AsyncClient) -> None:
    other_org = await seed_reference(session_factory, org="other", site="o1", machine="m9", collector="c9")
    at, m = line.at, line.machine["id"]
    mine = {"machine_id": m, "start_ts": at(600).isoformat(), "end_ts": at(1500).isoformat()}
    foreign = {"machine_id": other_org.machine_id, "start_ts": at(600).isoformat(), "end_ts": at(700).isoformat()}

    async def count() -> int:
        async with session_factory() as session:
            return int((await session.execute(text("SELECT count(*) FROM downtime_annotations"))).scalar_one())

    # the reason of one organization does not exist for a machine of another: nothing at all is written
    body = {"episodes": [mine, foreign], "reason_id": line.seed.unplanned_reason_id}
    assert (await client.post("/downtime/annotations", json=body)).status_code == 422
    backwards = {**mine, "end_ts": at(500).isoformat()}
    assert (await client.post("/downtime/annotations", json={**body, "episodes": [mine, backwards]})).status_code == 422
    future = {**mine, "start_ts": (datetime.now(UTC) + timedelta(hours=1)).isoformat(), "end_ts": None}
    assert (await client.post("/downtime/annotations", json={**body, "episodes": [future]})).status_code == 422
    assert (await client.post("/downtime/annotations", json={**body, "episodes": []})).status_code == 422
    assert await count() == 0
    assert (await client.post("/downtime/annotations", json={**body, "episodes": [mine]})).status_code == 201
    assert await count() == 1


async def test_pareto_and_stops_agree_on_time_without_a_reason(line: Line, session_factory: Factory) -> None:
    """Without any reason, the stops of the page are a part of the Pareto's time without a reason: their
    seconds inside the period never exceed it, state by state."""
    m, at = line.machine["id"], line.at
    async with session_factory() as session:
        pareto = await downtime_pareto(session, [m], at(0), line.now, line.now)
        rows = await review.describe(session, [line.machine], at(0), line.now, line.now)
    by_state = {r["state"]: r["duration_s"] for r in pareto if r["reason_id"] is None}
    listed = review.unexplained_in(rows, 0, at(0), line.now)
    assert listed[STOP] == pytest.approx(by_state[STOP]) and listed[ALARM] == pytest.approx(by_state[ALARM])
    assert listed[IDLE] == pytest.approx(by_state[IDLE] - 100)  # all IDLE but the pause of 100 s


# ---------------------------------------------------------------- actions on a timeline (feat/downtime-actions)


async def test_the_card_of_a_tapped_moment_is_its_episode(line: Line, client: httpx.AsyncClient) -> None:
    """A tap on a timeline: the episode of that moment by the same grouping — the IDLE part of a stop gives the
    whole stop, a pause is an episode of its own, RUN is none."""
    m, at = line.machine["id"], line.at

    async def card(seconds: float) -> httpx.Response:
        return await client.get("/downtime/episode", params={"machine_id": m, "at": at(seconds).isoformat()})

    def span(found: dict[str, Any]) -> tuple[Any, ...]:
        end = found["end_ts"]
        return (found["state"], datetime.fromisoformat(found["start_ts"]), end and datetime.fromisoformat(end))

    stop = (await card(650)).json()  # inside the first 2 minutes of the stop
    assert (*span(stop), stop["status"]) == (STOP, at(600), at(1500), "none")
    pause = (await card(3050)).json()
    assert span(pause) == (IDLE, at(3000), at(3100))
    assert (await card(100)).status_code == 404  # running
    current = (await card((line.now - line.t0).total_seconds() - 30)).json()
    assert (current["state"], current["open"]) == (STOP, True)

    body = {
        "episodes": [{"machine_id": m, "start_ts": stop["start_ts"], "end_ts": stop["end_ts"]}],
        "reason_id": line.seed.unplanned_reason_id,
    }
    assert (await client.post("/downtime/annotations", json=body)).status_code == 201
    given = (await card(1000)).json()
    assert (given["status"], given["reason"]["name"]) == ("full", "torg no material")


async def test_a_reason_is_taken_off_one_stop_only(
    line: Line, session_factory: Factory, client: httpx.AsyncClient
) -> None:
    """«Снять»: the reason leaves the span of the stop; what the same annotation covered outside it stays."""
    m, at, seed = line.machine["id"], line.at, line.seed
    async with session_factory() as session, session.begin():
        await journal.add_annotation(session, m, at(500), at(2460), seed.unplanned_reason_id, None, None, "old")
        await journal.add_annotation(session, m, at(4500), None, seed.planned_reason_id, None, None, "kiosk")

    async def status(seconds: float) -> str:
        found = await client.get("/downtime/episode", params={"machine_id": m, "at": at(seconds).isoformat()})
        return str(found.json()["status"])

    assert (await status(1000), await status(2200), await status(4600)) == ("full", "full", "full")
    span = {"machine_id": m, "from": at(600).isoformat(), "to": at(1500).isoformat()}
    assert (await client.delete("/downtime/annotations", params=span)).status_code == 204
    assert (await status(1000), await status(2200)) == ("none", "full")  # the alarm keeps it
    # the current stop: without "to" — until the machine runs again
    assert (
        await client.delete("/downtime/annotations", params={"machine_id": m, "from": at(4500).isoformat()})
    ).status_code == 204
    assert await status(4600) == "none"
    backwards = {**span, "to": at(500).isoformat()}
    assert (await client.delete("/downtime/annotations", params=backwards)).status_code == 422
    async with session_factory() as session:
        rows = await session.execute(
            text("SELECT start_ts, end_ts FROM downtime_annotations WHERE machine_id = :m ORDER BY start_ts"), {"m": m}
        )
        assert [tuple(r) for r in rows] == [(at(500), at(600)), (at(1500), at(2460))]


async def test_the_side_panel_counts_the_stops_of_its_machine(
    line: Line, session_factory: Factory, client: httpx.AsyncClient
) -> None:
    other = await second_machine(session_factory, line.seed, line.now)
    half = {
        "machine_id": line.machine["id"],
        "start_ts": line.at(2100).isoformat(),
        "end_ts": line.at(2280).isoformat(),
    }
    body = {"episodes": [half], "reason_id": line.seed.unplanned_reason_id}
    assert (await client.post("/downtime/annotations", json=body)).status_code == 201
    overview = (await client.get("/overview", params={"site_id": line.seed.site_id, "period": "7d"})).json()
    for row in overview["machines"]:
        page = (
            await client.get(
                "/downtime/episodes",
                params={"machine_id": row["machine_id"], "period": "7d", "unexplained_only": True},
            )
        ).json()
        counted = row["stops_without_reason"]
        assert counted["count"] == page["summary"]["unexplained"]["count"], row["name"]
        assert counted["partial_count"] == page["summary"]["partial"]["count"], row["name"]
    found = {row["machine_id"]: row["stops_without_reason"] for row in overview["machines"]}
    assert (found[line.machine["id"]]["count"], found[line.machine["id"]]["partial_count"]) == (2, 1)
    assert (found[other["id"]]["count"], found[other["id"]]["partial_count"]) == (3, 0)
