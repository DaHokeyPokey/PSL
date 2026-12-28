"""a commissioner reopens a player's locked Weekly Add week

Revision ID: 20261228_0047
Revises: 20261209_0046
Create Date: 2026-12-28 12:00:00.000000

season_weekly_add_reopenings holds one row per season, player and stored week a commissioner
opened again (#871, D-250), with who did it and when. Closing the week deletes the row, and the
audit log keeps both events.

The upgrade also adds the weekly_add_reopened notification type in its own committed step, as
20261204_0039 does. The only existing rows it changes are system notices with its two titles,
which the downgrade below leaves: upgrading again moves them back onto the type.

The downgrade drops the table. It deletes nothing (D-146): while any week is reopened, it
refuses; close those weeks first, or restore a backup taken before this revision. PostgreSQL
can't drop an enum value, so weekly_add_reopened stays; its notifications become system ones so
code from before this revision can read every inbox.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261228_0047"
down_revision: str | None = "20261209_0046"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "season_weekly_add_reopenings"


def upgrade() -> None:
    # A new enum value can be used only once the transaction that added it commits.
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'weekly_add_reopened'")
    op.execute(
        "UPDATE notifications SET type = 'weekly_add_reopened' "
        "WHERE type = 'system' AND title IN ('Weekly Add reopened', 'Weekly Add closed')"
    )
    op.create_table(
        _TABLE,
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("week_number", sa.Integer(), nullable=False),
        sa.Column("reopened_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "reopened_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("week_number >= 1", name="season_weekly_add_reopenings_week_ck"),
        sa.ForeignKeyConstraint(["season_id"], ["seasons.id"]),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"]),
        sa.ForeignKeyConstraint(["reopened_by_user_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "season_id",
            "user_id",
            "week_number",
            name="season_weekly_add_reopenings_season_user_week_uq",
        ),
    )


def downgrade() -> None:
    # Held until commit, so no week can be reopened between the check and the drop.
    op.execute(f"LOCK TABLE {_TABLE} IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text(f"SELECT EXISTS (SELECT 1 FROM {_TABLE})")):
        raise RuntimeError(
            "Refusing to drop reopened Weekly Add weeks: some are still open, and the downgrade "
            "would lose them (D-146). Close them, or restore a database backup taken before "
            "20261228_0047 instead."
        )
    op.drop_table(_TABLE)
    op.execute("UPDATE notifications SET type = 'system' WHERE type = 'weekly_add_reopened'")
