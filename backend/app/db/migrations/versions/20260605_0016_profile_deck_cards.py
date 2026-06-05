"""add profile deck cards

Revision ID: 20260605_0016
Revises: 20260604_0015
Create Date: 2026-06-05 09:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260605_0016"
down_revision: str | None = "20260604_0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "profile_deck_cards",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("profile_deck_id", postgresql.UUID(as_uuid=True), nullable=False),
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
            name=op.f("fk_profile_deck_cards_card_printing_id_card_printings"),
        ),
        sa.ForeignKeyConstraint(
            ["profile_deck_id"],
            ["profile_decks.id"],
            name=op.f("fk_profile_deck_cards_profile_deck_id_profile_decks"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_profile_deck_cards")),
    )
    op.create_index(
        "profile_deck_cards_deck_id_idx",
        "profile_deck_cards",
        ["profile_deck_id"],
    )
    op.create_index(
        "profile_deck_cards_card_printing_id_idx",
        "profile_deck_cards",
        ["card_printing_id"],
    )


def downgrade() -> None:
    op.drop_index("profile_deck_cards_card_printing_id_idx", table_name="profile_deck_cards")
    op.drop_index("profile_deck_cards_deck_id_idx", table_name="profile_deck_cards")
    op.drop_table("profile_deck_cards")
