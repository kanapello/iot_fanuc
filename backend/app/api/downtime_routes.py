"""Downtime review API (ADR 0016): the stops that need a reason, and their reasons given after the fact.

Reading works inside the analytics scope of the caller. Giving reasons after the fact needs
``downtime.review`` on every machine of the batch (master, engineer, administrator, the service); the
operator screen keeps giving the reason of the current stop only (``POST /annotations``).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field

from app.admin import journal
from app.admin import service as admin
from app.api.deps import (
    NOT_FOUND,
    AnalyticsMachines,
    CurrentScope,
    Session,
    SettingsDep,
    as_utc,
    require_machine,
    time_range,
    who,
)
from app.core.access import ANALYTICS_VIEW, DOWNTIME_REVIEW
from app.reports import downtime as downtime_review
from app.reports import overview as overview_report

router = APIRouter(prefix="/api/v1")
CLOCK_SKEW = timedelta(minutes=5)  # a moment "now" from a client may be slightly ahead of the server
BATCH_LIMIT = 500


def _bad_input(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, message)


@router.get("/downtime/episodes", tags=["downtime"])
async def list_episodes(
    scope: CurrentScope,
    session: Session,
    settings: SettingsDep,
    machines: AnalyticsMachines,
    start: Annotated[datetime | None, Query(alias="from")] = None,
    end: Annotated[datetime | None, Query(alias="to")] = None,
    period: Annotated[str | None, Query(pattern="^(shift|today|yesterday|7d|30d)$")] = None,
    site_id: int | None = None,
    unexplained_only: bool = False,
    min_minutes: Annotated[float | None, Query(ge=0, le=24 * 60)] = None,
) -> dict[str, Any]:
    """Stops that need a reason (STOP with the IDLE it grew from, ALARM apart) overlapping the period, newest
    first, with the reason given, who gave it and when; the summary counts the stops without a reason as the
    overview does.

    The period: ``from``/``to``, or ``period`` — the boundaries of the overview in the time zone of the site
    (``site_id``, else the site of the first machine). ``min_minutes``: shorter stops are left out (the default:
    ``MM_DOWNTIME_MIN_MINUTES``); ``unexplained_only``: only the stops still missing a reason, fully or partly.
    """
    now = datetime.now(UTC)
    named: dict[str, Any] | None = None
    if period is not None:
        if site_id is None:
            site_id = machines[0]["site_id"] if machines else None
        if site_id is None or site_id not in scope.visible_site_ids:
            raise NOT_FOUND
        site = next(s for s in (await admin.hierarchy(session))["sites"] if s["id"] == site_id)
        node = {"org_id": site["org_id"], "site_id": site_id, "timezone": site["timezone"]}
        resolved = await overview_report.resolve_period(session, node, period, now)
        machines = [m for m in machines if m["site_id"] == site_id]
        named = {"key": period, "step": resolved.step, "shift_name": resolved.shift_name, "timezone": site["timezone"]}
        start, end = resolved.start, resolved.end
        if end <= start:  # no shift has started yet
            machines, end = [], start + timedelta(seconds=1)
    if start is None:
        raise _bad_input("'from' or 'period' is required")
    start, end, now = time_range(start, end)
    minutes = settings.downtime_min_minutes if min_minutes is None else min_minutes
    result = await downtime_review.review(session, machines, start, min(end, now), now, minutes * 60, unexplained_only)
    return {**result, "to": end, "period": named}


class EpisodeIn(BaseModel):
    machine_id: int
    start_ts: datetime
    end_ts: datetime | None = None  # none: the stop still goes on, the reason lasts until the machine runs


class BatchIn(BaseModel):
    episodes: list[EpisodeIn] = Field(min_length=1, max_length=BATCH_LIMIT)
    reason_id: int
    comment: str | None = Field(default=None, max_length=500)


@router.post("/downtime/annotations", tags=["downtime"], status_code=status.HTTP_201_CREATED)
async def annotate_episodes(body: BatchIn, scope: CurrentScope, session: Session) -> dict[str, Any]:
    """One reason for many stops in one transaction: every stop gets it, or none does. The reason replaces
    whatever covered a stop before (open and closed reasons are cut at its borders, ADR 0016)."""
    now = datetime.now(UTC)
    spans = []
    for item in body.episodes:
        require_machine(scope, item.machine_id, DOWNTIME_REVIEW)
        start = as_utc(item.start_ts)
        end = as_utc(item.end_ts) if item.end_ts else None
        if start > now + CLOCK_SKEW:
            raise _bad_input("a stop cannot start in the future")
        if end is not None and end <= start:
            raise _bad_input("'end_ts' must be after 'start_ts'")
        spans.append(journal.Span(item.machine_id, start, end))
    comment = (body.comment or "").strip() or None
    try:
        ids = await journal.add_annotations(session, spans, body.reason_id, comment, await who(scope, session))
    except journal.ForeignReasonError as exc:
        raise _bad_input("unknown reason") from exc
    return {"ids": ids, "count": len(ids)}


@router.get("/downtime/episode", tags=["downtime"])
async def get_episode(
    machine_id: int,
    at: datetime,
    scope: CurrentScope,
    session: Session,
) -> dict[str, Any]:
    """The episode a moment of a timeline belongs to (a tapped segment): any state but RUN, grouped as
    everywhere (STOP with the IDLE it grew from); its reason, who gave it and when. 404 while the machine ran."""
    require_machine(scope, machine_id, ANALYTICS_VIEW)
    (machine,) = await admin.list_machines(session, [machine_id], active_only=False)
    found = await downtime_review.episode_at(session, machine, as_utc(at), datetime.now(UTC))
    if found is None:
        raise NOT_FOUND
    return found


@router.delete("/downtime/annotations", tags=["downtime"], status_code=status.HTTP_204_NO_CONTENT)
async def clear_episode(
    machine_id: int,
    scope: CurrentScope,
    session: Session,
    start: Annotated[datetime, Query(alias="from")],
    end: Annotated[datetime | None, Query(alias="to")] = None,
) -> None:
    """Take the reason off a span of a machine («Снять» on a stop): reasons covering it are cut at its borders,
    what lies outside keeps its reason. Without ``to``: until the machine runs again, as an open reason."""
    require_machine(scope, machine_id, DOWNTIME_REVIEW)
    begin, finish = as_utc(start), as_utc(end) if end else None
    if finish is not None and finish <= begin:
        raise _bad_input("'to' must be after 'from'")
    await journal.clear_span(session, journal.Span(machine_id, begin, finish))
