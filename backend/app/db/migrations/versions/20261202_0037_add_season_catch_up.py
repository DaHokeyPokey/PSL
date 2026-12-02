"""add season catch-up

Revision ID: 20261202_0037
Revises: 20261202_0036
Create Date: 2026-12-02 00:00:00.000000

A season published with a start date before today opens in catch-up (#292): past rounds, results
and Weekly Adds stay open until the commissioner finishes it. seasons.catch_up is set at publish;
seasons.catch_up_finished_at records the finish. Every existing season gets false and null, so it
behaves as before. No backfill.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261202_0037"
down_revision: str | None = "20261202_0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "seasons",
        sa.Column("catch_up", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "seasons",
        sa.Column("catch_up_finished_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("seasons", "catch_up_finished_at")
    op.drop_column("seasons", "catch_up")
