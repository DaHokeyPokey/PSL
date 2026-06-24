"""add season pack settings

Revision ID: 20260624_0018
Revises: 20260605_0017
Create Date: 2026-06-24 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20260624_0018"
down_revision: str | None = "20260605_0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "seasons",
        sa.Column(
            "initial_pack_count",
            sa.Integer(),
            server_default=sa.text("6"),
            nullable=False,
        ),
    )
    op.add_column(
        "seasons",
        sa.Column(
            "season_pack_count",
            sa.Integer(),
            server_default=sa.text("15"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "seasons_initial_pack_count_ck",
        "seasons",
        "initial_pack_count >= 0",
    )
    op.create_check_constraint(
        "seasons_season_pack_count_ck",
        "seasons",
        "season_pack_count >= 0",
    )
    op.create_check_constraint(
        "seasons_pack_counts_ck",
        "seasons",
        "initial_pack_count <= season_pack_count",
    )


def downgrade() -> None:
    op.drop_constraint("seasons_pack_counts_ck", "seasons", type_="check")
    op.drop_constraint("seasons_season_pack_count_ck", "seasons", type_="check")
    op.drop_constraint("seasons_initial_pack_count_ck", "seasons", type_="check")
    op.drop_column("seasons", "season_pack_count")
    op.drop_column("seasons", "initial_pack_count")
