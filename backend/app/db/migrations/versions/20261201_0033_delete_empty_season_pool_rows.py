"""delete empty season pool rows

Revision ID: 20261201_0033
Revises: 20261129_0032
Create Date: 2026-12-01 00:00:00.000000

A card at 0 copies leaves the Season Pool (#335): every pool write now deletes a row it
leaves at 0 instead of keeping it. upgrade() deletes the rows at 0 that earlier writes left,
so no pool list or regular-season snapshot shows them. Season decks are not changed here:
each player's decks follow their pool on their next pool save.

Running it again deletes nothing: no rows at 0 are left, and the app makes none.

downgrade() does nothing and does not bring the rows back: a row at 0 holds no copies, the
previous revision's code reads a missing row as 0, and it creates the row again when a card
is added. The weekly intake ledger keeps the history either way.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "20261201_0033"
down_revision: str | None = "20261129_0032"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("DELETE FROM season_card_pool_entries WHERE quantity = 0")


def downgrade() -> None:
    pass
