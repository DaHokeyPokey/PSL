"""add season decks

Revision ID: 20260605_0017
Revises: 20260605_0016
Create Date: 2026-06-05 15:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260605_0017"
down_revision: str | None = "20260605_0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "season_decks",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("sort_order", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint("sort_order >= 0", name="season_decks_sort_order_ck"),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_decks_season_id_seasons"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_season_decks_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_decks")),
        sa.UniqueConstraint(
            "season_id",
            "user_id",
            "name",
            name="season_decks_scope_name_uq",
        ),
    )
    op.create_index("season_decks_season_id_idx", "season_decks", ["season_id"])
    op.create_index("season_decks_user_id_idx", "season_decks", ["user_id"])
    op.create_index(
        "season_decks_season_user_sort_order_idx",
        "season_decks",
        ["season_id", "user_id", "sort_order"],
    )

    op.create_table(
        "season_deck_cards",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_deck_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("card_printing_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["card_printing_id"],
            ["card_printings.id"],
            name=op.f("fk_season_deck_cards_card_printing_id_card_printings"),
        ),
        sa.ForeignKeyConstraint(
            ["season_deck_id"],
            ["season_decks.id"],
            name=op.f("fk_season_deck_cards_season_deck_id_season_decks"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_deck_cards")),
    )
    op.create_index("season_deck_cards_deck_id_idx", "season_deck_cards", ["season_deck_id"])
    op.create_index(
        "season_deck_cards_card_printing_id_idx",
        "season_deck_cards",
        ["card_printing_id"],
    )


def downgrade() -> None:
    op.drop_index("season_deck_cards_card_printing_id_idx", table_name="season_deck_cards")
    op.drop_index("season_deck_cards_deck_id_idx", table_name="season_deck_cards")
    op.drop_table("season_deck_cards")

    op.drop_index("season_decks_season_user_sort_order_idx", table_name="season_decks")
    op.drop_index("season_decks_user_id_idx", table_name="season_decks")
    op.drop_index("season_decks_season_id_idx", table_name="season_decks")
    op.drop_table("season_decks")
