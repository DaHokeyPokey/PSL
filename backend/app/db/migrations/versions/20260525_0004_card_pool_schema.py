"""create league card pool schema

Revision ID: 20260525_0004
Revises: 20260525_0003
Create Date: 2026-05-25 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260525_0004"
down_revision: str | None = "20260525_0003"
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
    bind = op.get_bind()
    card_finish.create(bind, checkfirst=True)

    op.create_table(
        "league_card_pool_entries",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("league_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("card_printing_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("finish", card_finish, server_default="nonfoil", nullable=False),
        sa.Column("quantity", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("quantity >= 0", name="league_card_pool_entries_quantity_ck"),
        sa.ForeignKeyConstraint(
            ["card_printing_id"],
            ["card_printings.id"],
            name=op.f("fk_league_card_pool_entries_card_printing_id_card_printings"),
        ),
        sa.ForeignKeyConstraint(
            ["league_id"],
            ["leagues.id"],
            name=op.f("fk_league_card_pool_entries_league_id_leagues"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_league_card_pool_entries_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_league_card_pool_entries")),
        sa.UniqueConstraint(
            "league_id",
            "user_id",
            "card_printing_id",
            "finish",
            name="league_card_pool_entries_scope_card_finish_uq",
        ),
    )
    op.create_index(
        "league_card_pool_entries_league_user_idx",
        "league_card_pool_entries",
        ["league_id", "user_id"],
    )
    op.create_index(
        "league_card_pool_entries_card_printing_id_idx",
        "league_card_pool_entries",
        ["card_printing_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "league_card_pool_entries_card_printing_id_idx",
        table_name="league_card_pool_entries",
    )
    op.drop_index(
        "league_card_pool_entries_league_user_idx",
        table_name="league_card_pool_entries",
    )
    op.drop_table("league_card_pool_entries")

    bind = op.get_bind()
    card_finish.drop(bind, checkfirst=True)
