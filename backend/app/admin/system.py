"""The state of the installation itself (ADR 0015): collectors, delivery of data, the worker, backups.

One snapshot serves both the block "Состояние системы" of the service page and the notifications about
the system, so what is shown and what is announced are the same numbers.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin import backups
from app.admin.service import list_collectors_system
from app.core.config import Settings
from app.ingest.health import collector_delivery
from app.timeline.service import dirty_backlog

WORKER = "worker"


async def record_worker_tick(session: AsyncSession, at: datetime, tick_s: float, machines: int) -> None:
    """The last tick of the worker: when it ran, how long it took, for how many machines."""
    data = {"tick_s": round(tick_s, 3), "machines": machines}
    await session.execute(
        text(
            "INSERT INTO system_status (name, updated_at, data) VALUES (:n, :at, CAST(:d AS jsonb)) "
            "ON CONFLICT (name) DO UPDATE SET updated_at = :at, data = CAST(:d AS jsonb)"
        ),
        {"n": WORKER, "at": at, "d": json.dumps(data)},
    )


async def worker_status(session: AsyncSession) -> dict[str, Any] | None:
    row = (
        await session.execute(text("SELECT updated_at, data FROM system_status WHERE name = :n"), {"n": WORKER})
    ).first()
    if row is None:
        return None
    return {"last_tick_at": row.updated_at, "tick_s": row.data.get("tick_s"), "machines": row.data.get("machines")}


def version_key(version: str | None) -> tuple[int, ...] | None:
    """ "0.4.0" -> (0, 4, 0); "1.2.3-rc1" -> (1, 2, 3); not a version -> None (then it is not judged)."""
    match = re.match(r"\s*v?(\d+(?:\.\d+)*)", version or "")
    return tuple(int(part) for part in match.group(1).split(".")) if match else None


def outdated(version: str | None, minimum: str) -> bool:
    have, need = version_key(version), version_key(minimum)
    if have is None or need is None:
        return False
    width = max(len(have), len(need))
    return have + (0,) * (width - len(have)) < need + (0,) * (width - len(need))


async def snapshot(session: AsyncSession, settings: Settings, now: datetime) -> dict[str, Any]:
    """Everything the service looks at, with the conditions of the notifications already judged."""
    delivery = await collector_delivery(session, now)
    alive_within = timedelta(seconds=settings.collector_offline_after_s)  # as on the page of collectors
    collectors = []
    for c in await list_collectors_system(session):
        heartbeat = c["last_heartbeat"]
        seen = delivery.get(c["id"], {})
        lag = seen.get("lag_s")
        online = heartbeat is not None and now - heartbeat <= alive_within
        collectors.append(
            {
                "id": c["id"],
                "name": c["name"],
                "org_name": c["org_name"],
                "site_name": c["site_name"],
                "version": c["version"],
                "outdated": outdated(c["version"], settings.collector_min_version),
                "last_heartbeat": heartbeat,
                "online": online,
                "buffer_size": c["buffer_size"],
                "machines": int(c["machines"]),
                "last_data_at": seen.get("last_received_at"),
                "lag_s": lag,
                # what the notifications judge (only for a collector that is on line: one that is not
                # is the subject of "collector_offline")
                "late": online and c["machines"] > 0 and (lag is None or lag > settings.monitor_ingest_lag_s),
                "buffer_high": online and (c["buffer_size"] or 0) > settings.monitor_buffer_messages,
            }
        )
    lags = [c["lag_s"] for c in collectors if c["online"] and c["lag_s"] is not None]
    worker = await worker_status(session)
    backlog = await dirty_backlog(session)
    oldest = backlog["oldest_at"]
    runs = await backups.latest(session)
    return {
        "now": now,
        "collectors": collectors,
        "ingest": {
            "lag_s": max(lags) if lags else None,
            "last_data_at": max((c["last_data_at"] for c in collectors if c["last_data_at"]), default=None),
        },
        "worker": {
            "last_tick_at": worker and worker["last_tick_at"],
            "tick_s": worker and worker["tick_s"],
            "machines": worker and worker["machines"],
            "queue_machines": backlog["machines"],
            "queue_oldest_at": oldest,
            "queue_wait_s": None if oldest is None else max(0.0, (now - oldest).total_seconds()),
            "slow": worker is not None and (worker["tick_s"] or 0) > settings.monitor_worker_tick_s,
            "queue_late": oldest is not None and now - oldest > timedelta(minutes=settings.monitor_dirty_minutes),
        },
        "backups": {
            "backup": runs["backup"],
            "restore_check": runs["restore_check"],
            "last_good_backup": runs["last_good_backup"],
        },
        "thresholds": {
            "ingest_lag_s": settings.monitor_ingest_lag_s,
            "ingest_minutes": settings.monitor_ingest_minutes,
            "buffer_messages": settings.monitor_buffer_messages,
            "buffer_minutes": settings.monitor_buffer_minutes,
            "worker_tick_s": settings.monitor_worker_tick_s,
            "worker_minutes": settings.monitor_worker_minutes,
            "dirty_minutes": settings.monitor_dirty_minutes,
            "collector_min_version": settings.collector_min_version,
            "backup_stale_hours": settings.backup_stale_hours,
        },
    }
