"""a match's agreed date, with an optional time

Revision ID: 20261207_0043
Revises: 20261207_0042
Create Date: 2026-12-07 18:00:00.000000

Players agree a match date and only sometimes a time (#527, D-155): season_matches gets a nullable
agreed_match_date, the league's New York date. agreed_match_time_at stays, set only with a time,
on that date. The upgrade fills the date from every agreed time already saved.

The downgrade drops the column. It loses no agreement (D-146): while any match has a date without
a time, it refuses; restore a backup taken before this revision instead.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261207_0043"
down_revision: str | None = "20261207_0042"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("season_matches", sa.Column("agreed_match_date", sa.Date(), nullable=True))
    op.execute(
        "UPDATE season_matches "
        "SET agreed_match_date = (agreed_match_time_at AT TIME ZONE 'America/New_York')::date "
        "WHERE agreed_match_time_at IS NOT NULL"
    )


def downgrade() -> None:
    # Held until commit, so no agreed date can slip in between the check and the drop (AID-431).
    op.execute("LOCK TABLE season_matches IN ACCESS EXCLUSIVE MODE")
    date_only = op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM season_matches "
            "WHERE agreed_match_date IS NOT NULL AND agreed_match_time_at IS NULL)"
        )
    )
    if date_only:
        raise RuntimeError(
            "Refusing to drop season_matches.agreed_match_date: matches have an agreed date "
            "without a time, and the downgrade would lose those dates (D-146). "
            "Restore a database backup taken before 20261207_0043 instead."
        )
    op.drop_column("season_matches", "agreed_match_date")
