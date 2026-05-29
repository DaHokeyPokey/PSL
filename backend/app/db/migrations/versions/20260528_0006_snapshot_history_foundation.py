"""create season snapshot history foundation

Revision ID: 20260528_0006
Revises: 20260528_0005
Create Date: 2026-05-28 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260528_0006"
down_revision: str | None = "20260528_0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


week_day = postgresql.ENUM(
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    name="week_day",
    create_type=False,
)


def upgrade() -> None:
    op.create_table(
        "season_history_events",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("event_type", sa.String(length=120), nullable=False),
        sa.Column("resource_type", sa.String(length=120), nullable=True),
        sa.Column("resource_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "occurred_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["actor_user_id"],
            ["users.id"],
            name=op.f("fk_season_history_events_actor_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_history_events_season_id_seasons"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_history_events")),
    )
    op.create_index(
        "season_history_events_actor_idx",
        "season_history_events",
        ["actor_user_id"],
    )
    op.create_index(
        "season_history_events_season_occurred_idx",
        "season_history_events",
        ["season_id", "occurred_at"],
    )
    op.create_index(
        "season_history_events_type_idx",
        "season_history_events",
        ["event_type"],
    )

    op.create_table(
        "season_weekly_snapshots",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("week_number", sa.Integer(), nullable=False),
        sa.Column("window_start_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("window_end_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "boundary_timezone",
            sa.String(length=64),
            server_default="America/New_York",
            nullable=False,
        ),
        sa.Column(
            "boundary_week_start_day",
            week_day,
            server_default="saturday",
            nullable=False,
        ),
        sa.Column(
            "captured_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("captured_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "snapshot_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["captured_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_weekly_snapshots_captured_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_weekly_snapshots_season_id_seasons"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_weekly_snapshots")),
        sa.UniqueConstraint(
            "season_id",
            "week_number",
            name="season_weekly_snapshots_season_week_uq",
        ),
    )
    op.create_index(
        "season_weekly_snapshots_season_captured_idx",
        "season_weekly_snapshots",
        ["season_id", "captured_at"],
    )

    op.create_table(
        "season_final_snapshots",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("regular_season_finalized_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("playoffs_finalized_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "captured_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("captured_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "boundary_timezone",
            sa.String(length=64),
            server_default="America/New_York",
            nullable=False,
        ),
        sa.Column(
            "snapshot_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["captured_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_final_snapshots_captured_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_final_snapshots_season_id_seasons"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_final_snapshots")),
        sa.UniqueConstraint("season_id", name="season_final_snapshots_season_uq"),
    )
    op.create_index(
        "season_final_snapshots_captured_idx",
        "season_final_snapshots",
        ["captured_at"],
    )


def downgrade() -> None:
    op.drop_index(
        "season_final_snapshots_captured_idx",
        table_name="season_final_snapshots",
    )
    op.drop_table("season_final_snapshots")

    op.drop_index(
        "season_weekly_snapshots_season_captured_idx",
        table_name="season_weekly_snapshots",
    )
    op.drop_table("season_weekly_snapshots")

    op.drop_index("season_history_events_type_idx", table_name="season_history_events")
    op.drop_index(
        "season_history_events_season_occurred_idx",
        table_name="season_history_events",
    )
    op.drop_index("season_history_events_actor_idx", table_name="season_history_events")
    op.drop_table("season_history_events")
