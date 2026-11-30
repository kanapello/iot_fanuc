"""Health of raw data delivery: gaps in per-machine sequence numbers."""

from __future__ import annotations

from collections.abc import Collection
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

# Messages of one machine may arrive out of order (buffer resend, batching),
# so a hole counts as a gap only after it stayed open for this long.
GRACE_S = 60.0

_GAPS = """
WITH raw AS (
    SELECT machine_id, collector_id, seq, ts, received_at FROM telemetry
    WHERE ts >= :since AND machine_id = ANY(:machine_ids)
    UNION ALL
    SELECT machine_id, collector_id, seq, ts, received_at FROM machine_events
    WHERE ts >= :since AND machine_id = ANY(:machine_ids)
), current_epoch AS (
    -- after a collector lost its buffer its counters restart: older messages belong to another numbering
    SELECT r.* FROM raw r LEFT JOIN collectors c ON c.id = r.collector_id
    WHERE c.buffer_lost_at IS NULL OR r.received_at >= c.buffer_lost_at
), ordered AS (
    SELECT *, lag(seq) OVER (PARTITION BY machine_id, collector_id ORDER BY seq) AS prev_seq,
           lag(ts) OVER (PARTITION BY machine_id, collector_id ORDER BY seq) AS prev_ts
    FROM current_epoch
)
SELECT machine_id, collector_id, prev_seq AS after_seq, seq AS before_seq, seq - prev_seq - 1 AS missing,
       prev_ts AS after_ts, ts AS before_ts
FROM ordered
WHERE seq - prev_seq > 1 AND received_at < :settled
ORDER BY before_ts DESC
LIMIT 200
"""


async def find_seq_gaps(
    session: AsyncSession, machine_ids: Collection[int], now: datetime, window_hours: int = 24
) -> list[dict[str, Any]]:
    """Gaps in ``seq`` of the given machines among messages read during the last ``window_hours``.

    Computed from raw data on every call: a hole filled by late delivery
    disappears by itself, nothing has to be reset.
    """
    rows = await session.execute(
        text(_GAPS),
        {
            "since": now - timedelta(hours=window_hours),
            "settled": now - timedelta(seconds=GRACE_S),
            "machine_ids": list(machine_ids),
        },
    )
    return [
        {**m, "after_ts": m["after_ts"].isoformat(), "before_ts": m["before_ts"].isoformat()}
        for m in (dict(r._mapping) for r in rows)
    ]


# Telemetry younger than this is looked at for the delivery of each collector: data whose time is older
# than that has not arrived "fresh" whenever it arrives.
DELIVERY_HORIZON = timedelta(minutes=15)
# The delay of delivery is the smallest one among the messages received this recently: one message that
# arrived in time means the path works (a buffer that is being sent after a break is not a delay).
DELIVERY_WINDOW = timedelta(minutes=2)


async def collector_delivery(session: AsyncSession, now: datetime) -> dict[str, dict[str, Any]]:
    """For each collector with telemetry of the last ``DELIVERY_HORIZON``: ``last_received_at`` and
    ``lag_s`` - the smallest received_at - ts among messages received within ``DELIVERY_WINDOW``
    (None when nothing arrived in it). A collector without fresh telemetry is absent."""
    rows = await session.execute(
        text(
            "SELECT collector_id, max(received_at) AS last_received_at, "
            "min(extract(epoch FROM received_at - ts)) FILTER (WHERE received_at >= :window) AS lag_s "
            "FROM telemetry WHERE ts >= :since GROUP BY collector_id"
        ),
        {"since": now - DELIVERY_HORIZON, "window": now - DELIVERY_WINDOW},
    )
    return {
        r.collector_id: {
            "last_received_at": r.last_received_at,
            "lag_s": None if r.lag_s is None else max(0.0, float(r.lag_s)),
        }
        for r in rows
    }
