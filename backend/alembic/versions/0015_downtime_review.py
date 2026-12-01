"""Downtime review (ADR 0016): who entered a downtime reason.

- downtime_annotations.author: the person or device that entered the reason (the full name of a user, else
  the login, or the name of a kiosk token), set by the server; ``operator`` stays the free text of the screen;
- the view downtime_annotations_resolved is created again: ``a.*`` of a view is fixed when it is created.

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-01
"""

from __future__ import annotations

from alembic import op

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | None = None
depends_on: str | None = None

RESOLVED = """
CREATE VIEW downtime_annotations_resolved AS
SELECT a.*,
       COALESCE(a.end_ts, (
           SELECT min(i.start_ts) FROM state_intervals i
           WHERE i.machine_id = a.machine_id AND i.state = 'RUN' AND i.start_ts > a.start_ts
       )) AS effective_end_ts
FROM downtime_annotations a
"""


def upgrade() -> None:
    op.execute("DROP VIEW downtime_annotations_resolved")
    op.execute("ALTER TABLE downtime_annotations ADD COLUMN author text")
    op.execute(RESOLVED)


def downgrade() -> None:
    op.execute("DROP VIEW downtime_annotations_resolved")
    op.execute("ALTER TABLE downtime_annotations DROP COLUMN author")
    op.execute(RESOLVED)
