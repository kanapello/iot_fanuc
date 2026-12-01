"""Downtime episodes: one stop as people see it, from the intervals of the timeline (ADR 0016).

The one definition for the whole server: the live screen's ``downtime_since`` (the operator gives the reason
of the stretch from its start), the page «Простои» and the overview's "N stops without a reason" all group
intervals with :func:`group_episodes`.

* STOP together with the IDLE it grew from — the first ``idle_to_stop_s`` of every stop are IDLE
  (ARCHITECTURE.md 5.4): one episode from the start of that IDLE;
* ALARM is an episode of its own; so are SETUP, OFFLINE and an IDLE that never became STOP;
* RUN ends an episode; neighbouring intervals of one state (with no gap) are one episode.

Nothing here touches the database.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime

from app.timeline.builder import ALARM, IDLE, RUN, STOP

# The operator screen asks for a reason on these: the stops that need one (page «Простои», overview).
REASON_STATES = (STOP, ALARM)

Part = tuple[str, datetime, datetime | None]  # an interval inside an episode: state, start, end (None: open)


@dataclass(frozen=True, slots=True)
class Episode:
    machine_id: int
    state: str  # STOP for IDLE+STOP, otherwise the state of its intervals
    start: datetime
    end: datetime | None  # None: still going
    parts: tuple[Part, ...]

    def duration_s(self, now: datetime) -> float:
        return max(((self.end or now) - self.start).total_seconds(), 0.0)


def _joins(current: list[Part], state: str, start: datetime) -> bool:
    """Whether an interval starting at ``start`` continues the episode being built."""
    last_state, _, last_end = current[-1]
    if last_end is None or last_end != start:
        return False  # a gap: something else (RUN, or an interval not read) lies between
    if state == last_state:
        return True
    # a stop grows from its IDLE: IDLE (only IDLE so far) followed by STOP
    return state == STOP and all(part[0] == IDLE for part in current)


def group_episodes(machine_id: int, intervals: Iterable[Part]) -> list[Episode]:
    """Episodes of one machine from its intervals sorted by start (any subset: gaps split episodes)."""
    episodes: list[Episode] = []
    current: list[Part] = []

    def flush() -> None:
        if current:
            state = STOP if any(part[0] == STOP for part in current) else current[0][0]
            episodes.append(Episode(machine_id, state, current[0][1], current[-1][2], tuple(current)))
            current.clear()

    for state, start, end in intervals:
        if state == RUN:
            flush()
            continue
        if current and not _joins(current, state, start):
            flush()
        current.append((state, start, end))
    flush()
    return episodes
