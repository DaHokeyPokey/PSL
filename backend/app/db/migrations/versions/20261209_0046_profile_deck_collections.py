"""Collections: profile decks filled from the Vault by set

Revision ID: 20261209_0046
Revises: 20261208_0045
Create Date: 2026-12-09 12:00:00.000000

A Collection (#283, D-168) is a profile deck whose cards are the owner's Vault cards from the sets
chosen at creation. profile_decks gets is_collection (false for every existing deck), and
minimum_legal_card_count turns nullable: a Collection has no size, and a deck still needs one
above 0. profile_deck_collection_sets links a Collection to its sets and goes with its deck.
No existing row changes.

The downgrade restores the size rule and drops the flag and the links. It deletes nothing (D-146):
while any Collection exists, it refuses; restore a backup taken before this revision instead.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261209_0046"
down_revision: str | None = "20261208_0045"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SIZE_CHECK = "profile_decks_minimum_legal_card_count_ck"
_LINKS = "profile_deck_collection_sets"


def upgrade() -> None:
    op.add_column(
        "profile_decks",
        sa.Column("is_collection", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.alter_column("profile_decks", "minimum_legal_card_count", nullable=True)
    op.drop_constraint(_SIZE_CHECK, "profile_decks", type_="check")
    # IS NOT NULL, because a check whose answer is NULL passes.
    op.create_check_constraint(
        _SIZE_CHECK,
        "profile_decks",
        "(is_collection AND minimum_legal_card_count IS NULL) "
        "OR (NOT is_collection AND minimum_legal_card_count IS NOT NULL "
        "AND minimum_legal_card_count > 0)",
    )
    op.create_table(
        _LINKS,
        sa.Column("profile_deck_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("set_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.ForeignKeyConstraint(["profile_deck_id"], ["profile_decks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["set_id"], ["scryfall_sets.id"]),
        sa.PrimaryKeyConstraint("profile_deck_id", "set_id"),
    )


def downgrade() -> None:
    # Held until commit, so no Collection can be made between the check and the drops.
    op.execute("LOCK TABLE profile_decks IN ACCESS EXCLUSIVE MODE")
    collections = op.get_bind().scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM profile_decks WHERE is_collection)")
    )
    if collections:
        raise RuntimeError(
            "Refusing to drop Collections: players have Collections, and the downgrade would "
            "lose them (D-146). Restore a database backup taken before 20261209_0046 instead."
        )
    op.drop_table(_LINKS)
    op.drop_constraint(_SIZE_CHECK, "profile_decks", type_="check")
    op.create_check_constraint(_SIZE_CHECK, "profile_decks", "minimum_legal_card_count > 0")
    op.alter_column("profile_decks", "minimum_legal_card_count", nullable=False)
    op.drop_column("profile_decks", "is_collection")
