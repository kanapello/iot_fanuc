"""Self-monitoring of the installation (ADR 0015).

- collectors.buffer_size: the buffer of the collector from its last heartbeat (messages not yet sent);
- timeline_dirty.marked_at: when the oldest unprocessed mark appeared (a re-mark keeps it), so a worker
  that does not keep up is seen;
- system_status: the last tick of the worker (when, how long, how many machines), one row per process
  kind, overwritten every tick; it is state of the moment, not data.

Revision ID: 0014
Revises: 0013
Create Date: 2026-11-30
"""

from __future__ import annotations

from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE collectors ADD COLUMN buffer_size integer")
    op.execute("ALTER TABLE timeline_dirty ADD COLUMN marked_at timestamptz NOT NULL DEFAULT now()")
    op.execute(
        """
        CREATE TABLE system_status (
            name text PRIMARY KEY,
            updated_at timestamptz NOT NULL,
            data jsonb NOT NULL DEFAULT '{}'
        )
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE system_status")
    op.execute("ALTER TABLE timeline_dirty DROP COLUMN marked_at")
    op.execute("ALTER TABLE collectors DROP COLUMN buffer_size")
