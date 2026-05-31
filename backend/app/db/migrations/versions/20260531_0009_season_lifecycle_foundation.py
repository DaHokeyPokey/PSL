"""add season lifecycle foundation

Revision ID: 20260531_0009
Revises: 20260530_0008
Create Date: 2026-05-31 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260531_0009"
down_revision: str | None = "20260530_0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SEASON_STATUS_WITHOUT_SCHEDULED = (
    "draft",
    "active",
    "completed",
    "archived",
)

season_join_policy = postgresql.ENUM(
    "invite_only",
    "request_to_join",
    "open",
    name="season_join_policy",
)


def _enum_labels(values: Sequence[str]) -> str:
    return ", ".join(f"'{value}'" for value in values)


def _replace_season_status_without_scheduled() -> None:
    op.execute("UPDATE seasons SET status = 'draft' WHERE status = 'scheduled'")
    op.execute(sa.text("ALTER TYPE season_status RENAME TO season_status_with_scheduled"))
    op.execute(
        sa.text(
            "CREATE TYPE season_status AS ENUM "
            f"({_enum_labels(SEASON_STATUS_WITHOUT_SCHEDULED)})"
        )
    )
    op.execute(
        sa.text(
            "ALTER TABLE seasons "
            "ALTER COLUMN status TYPE season_status "
            "USING status::text::season_status"
        )
    )
    op.execute(sa.text("DROP TYPE season_status_with_scheduled"))


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE season_status ADD VALUE IF NOT EXISTS 'scheduled'")

    season_join_policy.create(op.get_bind(), checkfirst=True)
    op.drop_constraint("seasons_season_dates_ck", "seasons", type_="check")
    op.create_check_constraint(
        "seasons_season_dates_ck",
        "seasons",
        "season_start_date IS NULL OR season_end_date IS NULL "
        "OR season_end_date >= season_start_date",
    )
    op.alter_column("seasons", "selected_set_id", nullable=True)
    op.alter_column("seasons", "season_start_date", nullable=True)
    op.alter_column("seasons", "season_end_date", nullable=True)
    op.add_column(
        "seasons",
        sa.Column(
            "join_policy",
            season_join_policy,
            server_default="request_to_join",
            nullable=False,
        ),
    )
    op.add_column("seasons", sa.Column("published_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "seasons",
        sa.Column("published_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "seasons",
        sa.Column("archived_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_seasons_published_by_user_id_users",
        "seasons",
        "users",
        ["published_by_user_id"],
        ["id"],
    )
    op.create_foreign_key(
        "fk_seasons_archived_by_user_id_users",
        "seasons",
        "users",
        ["archived_by_user_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint("fk_seasons_archived_by_user_id_users", "seasons", type_="foreignkey")
    op.drop_constraint("fk_seasons_published_by_user_id_users", "seasons", type_="foreignkey")
    op.drop_column("seasons", "archived_by_user_id")
    op.drop_column("seasons", "published_by_user_id")
    op.drop_column("seasons", "published_at")
    op.drop_column("seasons", "join_policy")
    season_join_policy.drop(op.get_bind(), checkfirst=True)

    op.execute(
        "DELETE FROM seasons "
        "WHERE selected_set_id IS NULL OR season_start_date IS NULL OR season_end_date IS NULL"
    )
    op.drop_constraint("seasons_season_dates_ck", "seasons", type_="check")
    op.create_check_constraint(
        "seasons_season_dates_ck",
        "seasons",
        "season_end_date >= season_start_date",
    )
    op.alter_column("seasons", "season_end_date", nullable=False)
    op.alter_column("seasons", "season_start_date", nullable=False)
    op.alter_column("seasons", "selected_set_id", nullable=False)
    _replace_season_status_without_scheduled()
