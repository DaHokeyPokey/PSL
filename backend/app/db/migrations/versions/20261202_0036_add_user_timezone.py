"""add user timezone

Revision ID: 20261202_0036
Revises: 20261201_0035
Create Date: 2026-12-02 00:00:00.000000

A player can pick the timezone their times show in (#331). users.timezone holds an IANA zone name
the API checks against zoneinfo; null, every row after this migration, means the browser's own
zone. Emails use it too, falling back to the league's Eastern time. No backfill.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261202_0036"
down_revision: str | None = "20261201_0035"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("timezone", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "timezone")
