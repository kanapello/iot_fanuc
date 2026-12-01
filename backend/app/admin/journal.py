"""User input bound to time: downtime annotations and scrap records.

Only people's actions write these tables. An open annotation ends when the
machine runs again; that end is derived on read (view downtime_annotations_resolved).

One reason per moment (ADR 0016): a new annotation replaces the reason on its span — the annotations
it overlaps, open and closed, are cut at its borders; outside the span they stay as they were.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.oee.dirty import mark_oee_dirty
from app.timeline.service import mark_dirty as mark_timeline_dirty
from app.timeline.service import setup_active

_ANNOTATION_SELECT = (
    "SELECT a.id, a.machine_id, a.start_ts, a.effective_end_ts AS end_ts, a.end_ts IS NULL AS open_ended, "
    "a.reason_id, a.comment, a.operator, a.author, a.created_at, "
    "r.name AS reason_name, r.code AS reason_code, r.category, r.color, p.name AS group_name "
    "FROM downtime_annotations_resolved a JOIN downtime_reasons r ON r.id = a.reason_id "
    "LEFT JOIN downtime_reasons p ON p.id = r.parent_id "
)
# annotations of one machine are written one transaction at a time (two-key advisory lock: class, machine)
_LOCK_CLASS = 7301


@dataclass(frozen=True, slots=True)
class Span:
    """A span of time of one machine to annotate; ``end`` None: until the machine runs again."""

    machine_id: int
    start: datetime
    end: datetime | None = None


async def add_annotation(
    session: AsyncSession,
    machine_id: int,
    start_ts: datetime,
    end_ts: datetime | None,
    reason_id: int,
    comment: str | None,
    operator: str | None,
    author: str | None = None,
) -> int:
    """Attach a reason to a period of time. An open annotation lasts until the machine runs again.

    The reason replaces whatever covered the period before (one reason per moment)."""
    await _check_reason(session, "downtime_reasons", reason_id, machine_id)
    new_id = await _put(session, Span(machine_id, start_ts, end_ts), reason_id, comment, operator, author)
    await mark_oee_dirty(session, {machine_id: start_ts})
    return new_id


async def add_annotations(
    session: AsyncSession, spans: Sequence[Span], reason_id: int, comment: str | None, author: str | None
) -> list[int]:
    """One reason for many spans (the page «Простои»): all or nothing, in the caller's transaction."""
    for machine_id in sorted({s.machine_id for s in spans}):
        await _check_reason(session, "downtime_reasons", reason_id, machine_id)
    ids = []
    for span in sorted(spans, key=lambda s: (s.machine_id, s.start)):
        ids.append(await _put(session, span, reason_id, comment, None, author))
    earliest: dict[int, datetime] = {}
    for span in spans:
        earliest[span.machine_id] = min(earliest.get(span.machine_id, span.start), span.start)
    await mark_oee_dirty(session, earliest)
    return ids


async def _put(
    session: AsyncSession, span: Span, reason_id: int, comment: str | None, operator: str | None, author: str | None
) -> int:
    await _clear(session, span)
    new_id = (
        await session.execute(
            text(
                "INSERT INTO downtime_annotations (machine_id, start_ts, end_ts, reason_id, comment, operator, author) "
                "VALUES (:m, :start, :end, :reason, :comment, :operator, :author) RETURNING id"
            ),
            {
                "m": span.machine_id,
                "start": span.start,
                "end": span.end,
                "reason": reason_id,
                "comment": comment,
                "operator": operator,
                "author": author,
            },
        )
    ).scalar_one()
    return int(new_id)


async def _clear(session: AsyncSession, span: Span) -> None:
    """Free the span for a new annotation: overlapping annotations are deleted, cut or split at its borders.

    The span of an open annotation (and of the new one without an end) lasts until the machine runs again,
    as the view resolves it; a piece after the span keeps the old reason, its author and time of entry.
    """
    params: dict[str, Any] = {"m": span.machine_id, "start": span.start, "lock": _LOCK_CLASS}
    await session.execute(text("SELECT pg_advisory_xact_lock(:lock, :m)"), params)
    end = span.end
    if end is None:  # until the first RUN after the start, if the machine has run since
        end = (
            await session.execute(
                text(
                    "SELECT min(start_ts) FROM state_intervals WHERE machine_id = :m AND state = 'RUN' "
                    "AND start_ts > :start"
                ),
                params,
            )
        ).scalar_one_or_none()
    params["end"] = end
    rows = await session.execute(
        text(
            "SELECT id, start_ts, end_ts, effective_end_ts FROM downtime_annotations_resolved WHERE machine_id = :m "
            "AND (CAST(:end AS timestamptz) IS NULL OR start_ts < :end) "
            "AND (effective_end_ts IS NULL OR effective_end_ts > :start)"
        ),
        params,
    )
    for row in rows.all():
        old_end = row.effective_end_ts  # None: open, the machine has not run since
        before = row.start_ts < span.start  # a part of the old annotation lies before the span
        after = end is not None and (old_end is None or old_end > end)  # ... and after it
        changed = {"id": row.id, "start": span.start, "end": end}
        if before and after:
            # split: a copy keeps the part after the span (an open one stays open: it ends at the same next RUN)
            await session.execute(
                text(
                    "INSERT INTO downtime_annotations "
                    "(machine_id, start_ts, end_ts, reason_id, comment, operator, author, created_at) "
                    "SELECT machine_id, :end, end_ts, reason_id, comment, operator, author, created_at "
                    "FROM downtime_annotations WHERE id = :id"
                ),
                changed,
            )
        if before:
            await session.execute(text("UPDATE downtime_annotations SET end_ts = :start WHERE id = :id"), changed)
        elif after:
            await session.execute(text("UPDATE downtime_annotations SET start_ts = :end WHERE id = :id"), changed)
        else:
            await session.execute(text("DELETE FROM downtime_annotations WHERE id = :id"), changed)


class ForeignReasonError(ValueError):
    """The reason does not exist in the organization of the machine."""


async def _check_reason(session: AsyncSession, table: str, reason_id: int, machine_id: int) -> None:
    found = await session.execute(
        text(
            f"SELECT 1 FROM {table} r JOIN machines m ON m.id = :m JOIN sites s ON s.id = m.site_id "
            "WHERE r.id = :reason AND r.org_id = s.org_id AND (r.site_id IS NULL OR r.site_id = m.site_id)"
        ),
        {"m": machine_id, "reason": reason_id},
    )
    if found.first() is None:
        raise ForeignReasonError(reason_id)


async def delete_annotation(session: AsyncSession, annotation_id: int, machine_ids: Collection[int]) -> bool:
    """Delete an annotation of one of ``machine_ids`` (the caller's access scope)."""
    row = (
        await session.execute(
            text(
                "DELETE FROM downtime_annotations WHERE id = :id AND machine_id = ANY(:ids) "
                "RETURNING machine_id, start_ts"
            ),
            {"id": annotation_id, "ids": list(machine_ids)},
        )
    ).first()
    if row is None:
        return False
    await mark_oee_dirty(session, {row.machine_id: row.start_ts})
    return True


async def annotation_machine(session: AsyncSession, annotation_id: int) -> int | None:
    result = await session.execute(
        text("SELECT machine_id FROM downtime_annotations WHERE id = :id"), {"id": annotation_id}
    )
    return result.scalar_one_or_none()


async def get_annotation(session: AsyncSession, annotation_id: int) -> dict[str, Any] | None:
    """Machine and span of an annotation (who may delete it depends on what it covers)."""
    row = (
        await session.execute(
            text("SELECT machine_id, start_ts, end_ts FROM downtime_annotations WHERE id = :id"), {"id": annotation_id}
        )
    ).first()
    return dict(row._mapping) if row else None


async def clear_span(session: AsyncSession, span: Span) -> None:
    """Take the reason off a span («Снять» on a stop): the annotations covering it are cut at its borders, split
    around it or deleted — what lies outside the span keeps its reason."""
    await _clear(session, span)
    await mark_oee_dirty(session, {span.machine_id: span.start})


async def list_annotations(
    session: AsyncSession, machine_ids: Collection[int], start: datetime, end: datetime
) -> list[dict[str, Any]]:
    rows = await session.execute(
        text(
            _ANNOTATION_SELECT + "WHERE a.machine_id = ANY(:ids) AND a.start_ts < :end "
            "AND (a.effective_end_ts IS NULL OR a.effective_end_ts > :start) ORDER BY a.machine_id, a.start_ts"
        ),
        {"ids": list(machine_ids), "start": start, "end": end},
    )
    return [dict(r._mapping) for r in rows]


async def reason_usage(session: AsyncSession, machine_id: int, since: datetime) -> dict[int, int]:
    """How many stops of the machine since ``since`` the operators gave each reason (by the start of the stop)."""
    rows = await session.execute(
        text(
            "SELECT reason_id, count(*) AS n FROM downtime_annotations "
            "WHERE machine_id = :m AND start_ts >= :since GROUP BY reason_id"
        ),
        {"m": machine_id, "since": since},
    )
    return {int(r.reason_id): int(r.n) for r in rows}


async def current_reason(
    session: AsyncSession, machine_id: int, since: datetime, now: datetime
) -> dict[str, Any] | None:
    """Reason covering the current downtime stretch, if the operator gave one."""
    row = (
        await session.execute(
            text(
                _ANNOTATION_SELECT + "WHERE a.machine_id = :m AND a.start_ts <= :now "
                "AND (a.effective_end_ts IS NULL OR a.effective_end_ts > :since) ORDER BY a.start_ts DESC LIMIT 1"
            ),
            {"m": machine_id, "since": since, "now": now},
        )
    ).first()
    if row is None:
        return None
    return {"id": row.reason_id, "name": row.reason_name, "color": row.color, "category": row.category}


async def planned_downtime(
    session: AsyncSession, machine_id: int, start: datetime, end: datetime, now: datetime
) -> list[tuple[datetime, datetime]]:
    """Periods annotated with a reason of category 'planned' (excluded from planned production time)."""
    rows = await list_annotations(session, [machine_id], start, end)
    return [(r["start_ts"], r["end_ts"] or now) for r in rows if r["category"] == "planned"]


async def add_scrap(
    session: AsyncSession,
    machine_id: int,
    ts: datetime,
    qty: int,
    reason_id: int | None,
    program: str | None,
    operator: str | None,
) -> int:
    if reason_id is not None:
        await _check_reason(session, "scrap_reasons", reason_id, machine_id)
    new_id = (
        await session.execute(
            text(
                "INSERT INTO scrap_records (machine_id, ts, program, qty, reason_id, operator) "
                "VALUES (:m, :ts, :program, :qty, :reason, :operator) RETURNING id"
            ),
            {"m": machine_id, "ts": ts, "program": program, "qty": qty, "reason": reason_id, "operator": operator},
        )
    ).scalar_one()
    await mark_oee_dirty(session, {machine_id: ts})
    return int(new_id)


async def list_scrap(
    session: AsyncSession, machine_ids: Collection[int], start: datetime, end: datetime
) -> list[dict[str, Any]]:
    rows = await session.execute(
        text(
            "SELECT s.id, s.machine_id, s.ts, s.program, s.qty, s.reason_id, r.name AS reason_name, s.operator "
            "FROM scrap_records s LEFT JOIN scrap_reasons r ON r.id = s.reason_id "
            "WHERE s.machine_id = ANY(:ids) AND s.ts >= :start AND s.ts < :end ORDER BY s.ts DESC"
        ),
        {"ids": list(machine_ids), "start": start, "end": end},
    )
    return [dict(r._mapping) for r in rows]


async def set_setup(session: AsyncSession, machine_id: int, active: bool, operator: str | None, now: datetime) -> None:
    """Operator's manual "setup" mark; a change re-derives the timeline from that moment."""
    params = {"m": machine_id, "now": now, "operator": operator}
    if await setup_active(session, machine_id) == active:
        return
    if active:
        await session.execute(
            text("INSERT INTO operator_setup_marks (machine_id, start_ts, operator) VALUES (:m, :now, :operator)"),
            params,
        )
    else:
        await session.execute(
            text("UPDATE operator_setup_marks SET end_ts = :now WHERE machine_id = :m AND end_ts IS NULL"), params
        )
    await mark_timeline_dirty(session, {machine_id: now})


async def add_collision(
    session: AsyncSession, machine_id: int, ts: datetime, comment: str | None, operator: str | None
) -> int:
    """Operator's mark "the machine had a collision": a reason for an unscheduled geometric check."""
    return int(
        (
            await session.execute(
                text(
                    "INSERT INTO collision_marks (machine_id, ts, comment, operator) "
                    "VALUES (:m, :ts, :comment, :operator) RETURNING id"
                ),
                {"m": machine_id, "ts": ts, "comment": comment, "operator": operator},
            )
        ).scalar_one()
    )


async def list_collisions(session: AsyncSession, machine_id: int, since: datetime) -> list[dict[str, Any]]:
    """Collision marks of a machine after ``since``, oldest first, voided ones included."""
    rows = await session.execute(
        text(
            "SELECT id, machine_id, ts, comment, operator, created_at, voided_at, void_reason FROM collision_marks "
            "WHERE machine_id = :m AND ts > :since ORDER BY ts, id"
        ),
        {"m": machine_id, "since": since},
    )
    return [dict(r._mapping) for r in rows]


async def get_collision(session: AsyncSession, collision_id: int) -> dict[str, Any] | None:
    row = (
        await session.execute(
            text("SELECT id, machine_id, ts, voided_at FROM collision_marks WHERE id = :id"), {"id": collision_id}
        )
    ).first()
    return dict(row._mapping) if row else None


async def void_collision(session: AsyncSession, collision_id: int, reason: str) -> None:
    """A mistaken mark is not deleted: it stays in the list with the reason and leaves the trend."""
    await session.execute(
        text("UPDATE collision_marks SET voided_at = now(), void_reason = :reason WHERE id = :id"),
        {"id": collision_id, "reason": reason.strip()},
    )
