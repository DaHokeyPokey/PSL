"""a deleted season deck's results keep the deck they stored

Revision ID: 20261205_0041
Revises: 20261204_0040
Create Date: 2026-12-05 12:00:00.000000

Deleting a season deck used in a match result failed (#511, D-144): both result tables linked to
the live deck with no ON DELETE rule. Each result already stores the deck's name
(season_result_submissions.season_deck_name) and its cards (season_result_submission_deck_cards),
so both links now turn null when the deck is deleted, and the snapshot cards' link becomes
nullable. Each result also keeps a copy of its deck's id with no link to clear
(season_result_submissions.recorded_season_deck_id, filled in from the link here), so a deleted
deck's results still group as one deck, whatever names they stored (D-149).

The downgrade restores links that block a delete, makes the snapshot cards' link required again
and drops the recorded ids. It loses no history (D-146): once a deck that results used has been
deleted, its snapshot cards and results have no link to restore, so the downgrade refuses;
restore a backup taken before this revision instead.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261205_0041"
down_revision: str | None = "20261204_0040"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_RESULTS_TABLE = "season_result_submissions"
_SNAPSHOT_TABLE = "season_result_submission_deck_cards"
_DECK_LINKS = (
    (_RESULTS_TABLE, "season_result_submissions_season_deck_id_fkey"),
    (_SNAPSHOT_TABLE, "season_result_submission_deck_cards_season_deck_id_fkey"),
)


def _relink(ondelete: str | None) -> None:
    for table, name in _DECK_LINKS:
        op.drop_constraint(name, table, type_="foreignkey")
        op.create_foreign_key(
            name, table, "season_decks", ["season_deck_id"], ["id"], ondelete=ondelete
        )


def upgrade() -> None:
    op.add_column(
        _RESULTS_TABLE,
        sa.Column("recorded_season_deck_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.execute(
        f"UPDATE {_RESULTS_TABLE} SET recorded_season_deck_id = season_deck_id "
        "WHERE season_deck_id IS NOT NULL"
    )
    op.alter_column(
        _SNAPSHOT_TABLE,
        "season_deck_id",
        existing_type=postgresql.UUID(as_uuid=True),
        nullable=True,
    )
    _relink("SET NULL")


def downgrade() -> None:
    # Held until commit, so no deck delete can slip in between the check and the drops (#526,
    # AID-431). season_decks first, the order a deck delete takes them in.
    op.execute(
        f"LOCK TABLE season_decks, {_RESULTS_TABLE}, {_SNAPSHOT_TABLE} IN ACCESS EXCLUSIVE MODE"
    )
    # A deleted deck's snapshot cards have no deck to link, and its results' recorded ids would go
    # with the column. Otherwise every recorded id equals a live link, so dropping it loses nothing.
    deleted_deck_history = op.get_bind().scalar(
        sa.text(
            f"SELECT EXISTS (SELECT 1 FROM {_SNAPSHOT_TABLE} WHERE season_deck_id IS NULL) "
            f"OR EXISTS (SELECT 1 FROM {_RESULTS_TABLE} "
            "WHERE recorded_season_deck_id IS NOT NULL AND season_deck_id IS NULL)"
        )
    )
    if deleted_deck_history:
        raise RuntimeError(
            "Refusing to undo the season deck delete links: results of deleted decks have no "
            "deck to link, and the downgrade would lose that history (D-146). "
            "Restore a database backup taken before 20261205_0041 instead."
        )
    _relink(None)
    op.alter_column(
        _SNAPSHOT_TABLE,
        "season_deck_id",
        existing_type=postgresql.UUID(as_uuid=True),
        nullable=False,
    )
    op.drop_column(_RESULTS_TABLE, "recorded_season_deck_id")
