"""add season rules versions

Revision ID: 20261201_0035
Revises: 20261201_0034
Create Date: 2026-12-01 00:00:00.000000

The commissioner writes a season's rules in the app (#324). Every save is a row here and the
newest row is the current rules; a season's rows go when the season is deleted. Saves notify the
players with the new season_rules_updated notification type.

The downgrade drops the table but keeps season_rules_updated in notification_type: PostgreSQL
can't drop an enum value. Code from before this revision can't read that value, so the downgrade
first turns every season_rules_updated notification into a system one, keeping its title, body,
resource, metadata and read state. Upgrading again leaves those rows as system notifications.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261201_0035"
down_revision: str | None = "20261201_0034"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'season_rules_updated'")

    op.create_table(
        "season_rules_versions",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("rules_text", sa.String(length=20000), nullable=False),
        sa.Column("created_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["season_id"], ["seasons.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "season_rules_versions_season_created_idx",
        "season_rules_versions",
        ["season_id", "created_at"],
    )


def downgrade() -> None:
    op.execute("UPDATE notifications SET type = 'system' WHERE type = 'season_rules_updated'")
    op.drop_index(
        "season_rules_versions_season_created_idx", table_name="season_rules_versions"
    )
    op.drop_table("season_rules_versions")
