"""add match of week selection

Revision ID: 20260706_0025
Revises: 20260706_0024
Create Date: 2026-07-06 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20260706_0025"
down_revision: str | None = "20260706_0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "season_matches",
        sa.Column(
            "is_main_table",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.create_index(
        "season_matches_main_table_round_uq",
        "season_matches",
        ["season_id", "schedule_id", "round_id"],
        unique=True,
        postgresql_where=sa.text("is_main_table = true"),
    )


def downgrade() -> None:
    op.drop_index("season_matches_main_table_round_uq", table_name="season_matches")
    op.drop_column("season_matches", "is_main_table")
