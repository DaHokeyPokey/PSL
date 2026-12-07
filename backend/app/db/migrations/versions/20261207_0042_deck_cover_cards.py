"""a deck's chosen cover card

Revision ID: 20261207_0042
Revises: 20261205_0041
Create Date: 2026-12-07 12:00:00.000000

Players choose a deck's cover from its cards (#467, D-147): profile and season decks get a nullable
cover_card_printing_id. Null keeps the default cover, the deck's top key card. A chosen card that
leaves the deck shows the default again; the link turns null if the printing itself is removed.

The downgrade drops the columns. It loses no choice (D-146, AID-417): while any deck has a chosen
cover, it refuses; restore a backup taken before this revision instead.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261207_0042"
down_revision: str | None = "20261205_0041"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_DECK_TABLES = ("profile_decks", "season_decks")
_COLUMN = "cover_card_printing_id"


def upgrade() -> None:
    for table in _DECK_TABLES:
        op.add_column(table, sa.Column(_COLUMN, postgresql.UUID(as_uuid=True), nullable=True))
        op.create_foreign_key(
            f"{table}_{_COLUMN}_fkey",
            table,
            "card_printings",
            [_COLUMN],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    # Held until commit, so no cover write can slip in between the check and the drops (AID-431).
    op.execute("LOCK TABLE profile_decks, season_decks IN ACCESS EXCLUSIVE MODE")
    chosen_cover = op.get_bind().scalar(
        sa.text(
            f"SELECT EXISTS (SELECT 1 FROM profile_decks WHERE {_COLUMN} IS NOT NULL) "
            f"OR EXISTS (SELECT 1 FROM season_decks WHERE {_COLUMN} IS NOT NULL)"
        )
    )
    if chosen_cover:
        raise RuntimeError(
            "Refusing to drop the deck cover columns: decks have chosen covers, and the downgrade "
            "would lose those choices (D-146). "
            "Restore a database backup taken before 20261207_0042 instead."
        )
    for table in _DECK_TABLES:
        op.drop_constraint(f"{table}_{_COLUMN}_fkey", table, type_="foreignkey")
        op.drop_column(table, _COLUMN)
