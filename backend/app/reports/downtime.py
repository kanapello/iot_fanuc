"""Downtime review (ADR 0016): the stops that need a reason, with the reasons they got.

Episodes come from :func:`app.timeline.service.downtime_episodes` (the one definition of a stop: STOP with
the IDLE it grew from, ALARM apart); reasons attach to them by time, the way the Pareto attaches them
(``downtime_annotations_resolved``: an open reason lasts until the machine runs again). The page
«Простои» and the overview's "N stops without a reason" both read :func:`review`.

An episode is

* ``none`` — no reason on it;
* ``partial`` — a reason on a part of it: shown apart, never counted as "without a reason" as a whole;
* ``full`` — a reason on all of it.

What is left uncovered (or covered) for less than ``min(30 s, 10 % of the episode)`` is rounding of
borders after a rebuild of the timeline, not a missing (or given) reason.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Sequence
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.admin import journal
from app.timeline import service as timeline
from app.timeline.builder import ALARM, IDLE, OFFLINE, SETUP, STOP
from app.timeline.episodes import REASON_STATES, Episode

ROW_LIMIT = 500  # the page shows the newest; the summary always counts all
TOLERANCE_S = 30.0
# a segment of a timeline tapped: any state but RUN is an episode (a pause and setup too), by the same grouping
NOT_RUNNING = (IDLE, STOP, ALARM, SETUP, OFFLINE)


def _union(spans: list[tuple[datetime, datetime]]) -> list[tuple[datetime, datetime]]:
    merged: list[tuple[datetime, datetime]] = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _seconds(spans: list[tuple[datetime, datetime]], lo: datetime, hi: datetime) -> float:
    """Seconds of the (non-overlapping) spans inside [lo, hi)."""
    return sum(max((min(e, hi) - max(s, lo)).total_seconds(), 0.0) for s, e in spans)


def status_of(duration_s: float, covered_s: float) -> str:
    tolerance = min(TOLERANCE_S, duration_s / 10)
    if covered_s <= tolerance:
        return "none"
    if duration_s - covered_s <= tolerance:
        return "full"
    return "partial"


def _describe(
    episode: Episode, annotations: list[dict[str, Any]], machine: dict[str, Any], now: datetime
) -> dict[str, Any]:
    end = episode.end or now
    duration = episode.duration_s(now)
    covering = []
    by_reason: dict[int, float] = defaultdict(float)
    for a in annotations:
        lo, hi = max(a["start_ts"], episode.start), min(a["end_ts"] or now, end)
        if hi > lo:
            covering.append((a, lo, hi))
            by_reason[a["reason_id"]] += (hi - lo).total_seconds()
    covered = _union([(lo, hi) for _, lo, hi in covering])
    covered_s = min(_seconds(covered, episode.start, end), duration)
    status = status_of(duration, covered_s)
    reasons = []
    for reason_id, seconds in sorted(by_reason.items(), key=lambda item: -item[1]):
        a = next(a for a, _, _ in covering if a["reason_id"] == reason_id)
        reasons.append(
            {
                "id": reason_id,
                "name": a["reason_name"],
                "group_name": a["group_name"],
                "category": a["category"],
                "color": a["color"],
                "seconds": seconds,
            }
        )
    # who and when: the annotation that gave the main reason (the longest), the latest of them
    main = max(
        (item for item in covering if reasons and item[0]["reason_id"] == reasons[0]["id"]),
        key=lambda item: item[0]["created_at"],
        default=None,
    )
    return {
        "machine_id": episode.machine_id,
        "machine_name": machine["name"],
        "area_id": machine["area_id"],
        "area_name": machine["area_name"],
        "state": episode.state,
        "start_ts": episode.start,
        "end_ts": episode.end,
        "open": episode.end is None,
        "duration_s": duration,
        "status": status,
        "unexplained_s": 0.0 if status == "full" else max(duration - covered_s, 0.0),
        "reason": reasons[0] if reasons and status != "none" else None,
        "reasons": reasons if status != "none" else [],
        "annotated_by": (main[0]["author"] or main[0]["operator"]) if main and status != "none" else None,
        "annotated_at": main[0]["created_at"] if main and status != "none" else None,
        "comment": main[0]["comment"] if main and status != "none" else None,
        "_episode": episode,
        "_covered": covered,
    }


def summarize(rows: Sequence[dict[str, Any]], min_duration_s: float) -> dict[str, Any]:
    """The stops of at least ``min_duration_s``: how many have no reason and how long; the partial ones apart."""
    shown = [r for r in rows if r["duration_s"] >= min_duration_s]
    none = [r for r in shown if r["status"] == "none"]
    partial = [r for r in shown if r["status"] == "partial"]
    return {
        "min_duration_s": min_duration_s,
        "unexplained": {
            "count": len(none),
            "duration_s": sum(r["duration_s"] for r in none),
            "by_state": {
                state: {
                    "count": sum(1 for r in none if r["state"] == state),
                    "duration_s": sum(r["duration_s"] for r in none if r["state"] == state),
                }
                for state in REASON_STATES
            },
        },
        "partial": {"count": len(partial), "unexplained_s": sum(r["unexplained_s"] for r in partial)},
        "annotated": {"count": sum(1 for r in shown if r["status"] == "full")},
    }


def unexplained_in(
    rows: Sequence[dict[str, Any]], min_duration_s: float, lo: datetime, hi: datetime
) -> dict[str, float]:
    """Seconds without a reason inside [lo, hi) of the listed stops (without a reason or partial), by the
    state of their intervals: the overview subtracts them from the time without a reason of the Pareto."""
    result: dict[str, float] = defaultdict(float)
    for row in rows:
        if row["duration_s"] < min_duration_s or row["status"] == "full":
            continue
        episode: Episode = row["_episode"]
        for state, start, end in episode.parts:
            part_lo, part_hi = max(start, lo), min(end or hi, hi)
            if part_hi <= part_lo:
                continue
            seconds = (part_hi - part_lo).total_seconds() - _seconds(row["_covered"], part_lo, part_hi)
            result[state] += max(seconds, 0.0)
    return dict(result)


async def describe(
    session: AsyncSession,
    machines: Sequence[dict[str, Any]],
    start: datetime,
    end: datetime,
    now: datetime,
    states: Collection[str] = REASON_STATES,
) -> list[dict[str, Any]]:
    """Every stop that needs a reason (or, with ``states``, every episode of those states) overlapping
    [start, end), with its reasons; oldest first."""
    by_id = {m["id"]: m for m in machines}
    episodes = await timeline.downtime_episodes(session, list(by_id), start, end, now, states)
    if not episodes:
        return []
    lo = min(e.start for e in episodes)
    hi = max(e.end or now for e in episodes)
    annotations: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for a in await journal.list_annotations(session, list({e.machine_id for e in episodes}), lo, hi):
        annotations[a["machine_id"]].append(a)
    rows = [_describe(e, annotations[e.machine_id], by_id[e.machine_id], now) for e in episodes]
    rows.sort(key=lambda r: (r["start_ts"], r["machine_id"]))
    return rows


def public(row: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in row.items() if not k.startswith("_")}


async def episode_at(
    session: AsyncSession, machine: dict[str, Any], at: datetime, now: datetime
) -> dict[str, Any] | None:
    """The episode a tapped moment of a timeline belongs to (any state but RUN), with its reasons: the card of
    a segment. None when the machine was running then, or nothing is known of that moment."""
    rows = await describe(session, [machine], at, at + timedelta(microseconds=1), now, NOT_RUNNING)
    found = [r for r in rows if r["start_ts"] <= at and (r["end_ts"] is None or at < r["end_ts"])]
    return public(found[0]) if found else None


def by_machine(rows: Sequence[dict[str, Any]], min_duration_s: float) -> dict[int, dict[str, Any]]:
    """The stops of each machine still missing a reason (at least ``min_duration_s``): the side panel of the
    overview links them to the page «Простои» filtered by the machine."""
    result: dict[int, dict[str, Any]] = {}
    for machine_id in {r["machine_id"] for r in rows}:
        summary = summarize([r for r in rows if r["machine_id"] == machine_id], min_duration_s)
        result[machine_id] = {
            "count": summary["unexplained"]["count"],
            "duration_s": summary["unexplained"]["duration_s"],
            "partial_count": summary["partial"]["count"],
        }
    return result


async def review(
    session: AsyncSession,
    machines: Sequence[dict[str, Any]],
    start: datetime,
    end: datetime,
    now: datetime,
    min_duration_s: float,
    unexplained_only: bool,
) -> dict[str, Any]:
    """The page «Простои»: the stops of at least ``min_duration_s``, newest first (all of them, or only those
    still missing a reason — none or partial), and the summary over all of them."""
    rows = await describe(session, machines, start, end, now)
    listed = [
        r
        for r in reversed(rows)
        if r["duration_s"] >= min_duration_s and (not unexplained_only or r["status"] != "full")
    ]
    return {
        "from": start,
        "to": end,
        "now": now,
        "filters": {"min_minutes": min_duration_s / 60, "unexplained_only": unexplained_only},
        "summary": summarize(rows, min_duration_s),
        "episodes": [public(r) for r in listed[:ROW_LIMIT]],
        "truncated": len(listed) > ROW_LIMIT,
    }
