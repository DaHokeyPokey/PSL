"""one player enters a match result, the other confirms or disputes it

Revision ID: 20261204_0040
Revises: 20261204_0039
Create Date: 2026-12-04 12:00:00.000000

One player enters the result; the other confirms or disputes it (#498, D-136). Each submission
gets a kind (entry, confirm or dispute) and an updated_at, the entry's version that Confirm and
Dispute send. A dispute carries no score, so winner and score become nullable: required for an
entry or a confirmation, empty for a dispute.

Existing rows are labeled: every row is an entry, except the later row of a confirmed result
that matches the earlier one, which is its confirmation. A dispute's rows, a result the
commissioner settled, forfeits and cancellations keep entries. An old row's version is when it
was submitted.

The upgrade also adds the match_result_entered notification type (AID-394) in its own committed
step, as 20261204_0039 does, and moves system notices with its titles onto it.

The downgrade deletes every dispute row, open or settled (their deck snapshot rows go with them
by the foreign key's cascade), then drops the new columns and restores the two-entry check.
Nothing else is deleted. PostgreSQL can't drop an enum value, so match_result_entered stays;
its notifications become system ones so code from before this revision can read every inbox.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261204_0040"
down_revision: str | None = "20261204_0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "season_result_submissions"
_SCORE_CHECK = "season_result_submissions_score_ck"
_OLD_SCORE_CHECK = (
    "player_one_game_wins IN (0, 1, 2) "
    "AND player_two_game_wins IN (0, 1, 2) "
    "AND player_one_game_wins + player_two_game_wins IN (2, 3)"
)
_NEW_SCORE_CHECK = (
    "("
    "kind IN ('entry', 'confirm') "
    "AND winner_user_id IS NOT NULL "
    "AND player_one_game_wins IS NOT NULL "
    "AND player_two_game_wins IS NOT NULL "
    "AND player_one_game_wins IN (0, 1, 2) "
    "AND player_two_game_wins IN (0, 1, 2) "
    "AND player_one_game_wins + player_two_game_wins IN (2, 3)"
    ") OR ("
    "kind = 'dispute' "
    "AND winner_user_id IS NULL "
    "AND player_one_game_wins IS NULL "
    "AND player_two_game_wins IS NULL"
    ")"
)
_SCORE_COLUMNS = (
    ("winner_user_id", postgresql.UUID(as_uuid=True)),
    ("player_one_game_wins", sa.Integer()),
    ("player_two_game_wins", sa.Integer()),
)
_ENTERED_TITLES = ("Match result entered", "Match result edited", "Match result withdrawn")

submission_kind = postgresql.ENUM(
    "entry",
    "confirm",
    "dispute",
    name="season_result_submission_kind",
    create_type=False,
)


def upgrade() -> None:
    # A new enum value can be used only once the transaction that added it commits.
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'match_result_entered'")
    op.get_bind().execute(
        sa.text(
            "UPDATE notifications SET type = 'match_result_entered'"
            " WHERE type = 'system' AND title IN :titles"
        ).bindparams(sa.bindparam("titles", expanding=True)),
        {"titles": list(_ENTERED_TITLES)},
    )

    submission_kind.create(op.get_bind(), checkfirst=True)
    op.add_column(
        _TABLE,
        sa.Column("kind", submission_kind, server_default="entry", nullable=False),
    )
    op.add_column(_TABLE, sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True))
    op.execute(f"UPDATE {_TABLE} SET updated_at = submitted_at")
    op.alter_column(
        _TABLE,
        "updated_at",
        existing_type=sa.DateTime(timezone=True),
        nullable=False,
        server_default=sa.func.now(),
    )
    # The later row of a confirmed result's attempt that matches the earlier one confirmed it.
    # Rows are ordered as the app reads them: by submitted_at, then id.
    op.execute(
        f"""
        UPDATE {_TABLE} AS later SET kind = 'confirm'
        FROM season_match_results AS result, {_TABLE} AS earlier
        WHERE result.status = 'confirmed'
          AND later.match_id = result.match_id
          AND later.attempt_number = result.attempt_number
          AND earlier.match_id = later.match_id
          AND earlier.attempt_number = later.attempt_number
          AND (earlier.submitted_at, earlier.id) < (later.submitted_at, later.id)
          AND earlier.winner_user_id = later.winner_user_id
          AND earlier.player_one_game_wins = later.player_one_game_wins
          AND earlier.player_two_game_wins = later.player_two_game_wins
        """
    )
    op.drop_constraint(_SCORE_CHECK, _TABLE, type_="check")
    for name, column_type in _SCORE_COLUMNS:
        op.alter_column(_TABLE, name, existing_type=column_type, nullable=True)
    op.create_check_constraint(_SCORE_CHECK, _TABLE, _NEW_SCORE_CHECK)


def downgrade() -> None:
    # Lossy for dispute rows only: the two-entry flow keeps a score on every row (D-136).
    op.execute(f"DELETE FROM {_TABLE} WHERE kind = 'dispute'")
    op.drop_constraint(_SCORE_CHECK, _TABLE, type_="check")
    for name, column_type in _SCORE_COLUMNS:
        op.alter_column(_TABLE, name, existing_type=column_type, nullable=False)
    op.create_check_constraint(_SCORE_CHECK, _TABLE, _OLD_SCORE_CHECK)
    op.drop_column(_TABLE, "updated_at")
    op.drop_column(_TABLE, "kind")
    submission_kind.drop(op.get_bind(), checkfirst=True)
    op.execute("UPDATE notifications SET type = 'system' WHERE type = 'match_result_entered'")
