"""add season card pool weekly intake

Revision ID: 20260706_0023
Revises: 20260706_0022
Create Date: 2026-07-06 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260706_0023"
down_revision: str | None = "20260706_0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

card_finish = postgresql.ENUM(
    "nonfoil",
    "foil",
    "etched",
    name="card_finish",
    create_type=False,
)


def upgrade() -> None:
    op.create_table(
        "season_card_pool_weekly_intake_entries",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("week_number", sa.Integer(), nullable=False),
        sa.Column("card_printing_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "finish",
            card_finish,
            server_default="nonfoil",
            nullable=False,
        ),
        sa.Column("quantity_delta", sa.Integer(), nullable=False),
        sa.Column("entry_type", sa.String(length=32), nullable=False),
        sa.Column("created_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "week_number >= 1",
            name="season_card_pool_weekly_intake_entries_week_ck",
        ),
        sa.CheckConstraint(
            "quantity_delta <> 0",
            name="season_card_pool_weekly_intake_entries_quantity_delta_ck",
        ),
        sa.CheckConstraint(
            "entry_type in ('player_add', 'commissioner_adjustment')",
            name="season_card_pool_weekly_intake_entries_type_ck",
        ),
        sa.ForeignKeyConstraint(["card_printing_id"], ["card_printings.id"]),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["season_id"], ["seasons.id"]),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "season_card_pool_weekly_intake_entries_card_printing_id_idx",
        "season_card_pool_weekly_intake_entries",
        ["card_printing_id"],
    )
    op.create_index(
        "season_card_pool_weekly_intake_entries_season_user_week_idx",
        "season_card_pool_weekly_intake_entries",
        ["season_id", "user_id", "week_number"],
    )


def downgrade() -> None:
    op.drop_index(
        "season_card_pool_weekly_intake_entries_season_user_week_idx",
        table_name="season_card_pool_weekly_intake_entries",
    )
    op.drop_index(
        "season_card_pool_weekly_intake_entries_card_printing_id_idx",
        table_name="season_card_pool_weekly_intake_entries",
    )
    op.drop_table("season_card_pool_weekly_intake_entries")
