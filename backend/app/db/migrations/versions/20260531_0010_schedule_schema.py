"""add season schedule schema

Revision ID: 20260531_0010
Revises: 20260531_0009
Create Date: 2026-05-31 00:10:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260531_0010"
down_revision: str | None = "20260531_0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

season_schedule_status = postgresql.ENUM(
    "draft",
    "published",
    "replaced",
    name="season_schedule_status",
    create_type=False,
)
season_match_status = postgresql.ENUM(
    "scheduled",
    "completed",
    "cancelled",
    "forfeit",
    name="season_match_status",
    create_type=False,
)


def upgrade() -> None:
    season_schedule_status.create(op.get_bind(), checkfirst=True)
    season_match_status.create(op.get_bind(), checkfirst=True)

    op.create_table(
        "season_schedules",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "status",
            season_schedule_status,
            server_default="draft",
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("published_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("replaced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("replaced_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint("version > 0", name="season_schedules_version_ck"),
        sa.ForeignKeyConstraint(
            ["published_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_schedules_published_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["replaced_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_schedules_replaced_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_schedules_season_id_seasons"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_schedules")),
    )
    op.create_index(
        "season_schedules_season_status_idx",
        "season_schedules",
        ["season_id", "status"],
    )
    op.create_index(
        "season_schedules_active_draft_uq",
        "season_schedules",
        ["season_id"],
        unique=True,
        postgresql_where=sa.text("status = 'draft'"),
    )
    op.create_index(
        "season_schedules_published_uq",
        "season_schedules",
        ["season_id"],
        unique=True,
        postgresql_where=sa.text("status = 'published'"),
    )

    op.create_table(
        "season_schedule_participants",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_participant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("display_order", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "display_order > 0",
            name="season_schedule_participants_order_ck",
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"],
            ["season_schedules.id"],
            name=op.f("fk_season_schedule_participants_schedule_id_season_schedules"),
        ),
        sa.ForeignKeyConstraint(
            ["season_participant_id"],
            ["season_participants.id"],
            name=op.f(
                "fk_season_schedule_participants_season_participant_id_season_participants"
            ),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_season_schedule_participants_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_schedule_participants")),
        sa.UniqueConstraint(
            "schedule_id",
            "season_participant_id",
            name="season_schedule_participants_schedule_participant_uq",
        ),
        sa.UniqueConstraint(
            "schedule_id",
            "user_id",
            name="season_schedule_participants_schedule_user_uq",
        ),
    )
    op.create_index(
        "season_schedule_participants_schedule_idx",
        "season_schedule_participants",
        ["schedule_id"],
    )
    op.create_index(
        "season_schedule_participants_user_idx",
        "season_schedule_participants",
        ["user_id"],
    )

    op.create_table(
        "season_schedule_rounds",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("round_number", sa.Integer(), nullable=False),
        sa.Column("label", sa.String(length=80), nullable=False),
        sa.Column("round_start_date", sa.Date(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "round_number > 0",
            name="season_schedule_rounds_round_number_ck",
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"],
            ["season_schedules.id"],
            name=op.f("fk_season_schedule_rounds_schedule_id_season_schedules"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_schedule_rounds")),
        sa.UniqueConstraint(
            "schedule_id",
            "round_number",
            name="season_schedule_rounds_schedule_round_uq",
        ),
    )
    op.create_index(
        "season_schedule_rounds_schedule_idx",
        "season_schedule_rounds",
        ["schedule_id"],
    )

    op.create_table(
        "season_matches",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("round_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "status",
            season_match_status,
            server_default="scheduled",
            nullable=False,
        ),
        sa.Column("is_bye", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("player_one_participant_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("player_two_participant_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("player_one_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("player_two_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("bye_participant_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("bye_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("agreed_match_time_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("agreed_match_time_set_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("result_activity_started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "("
            "is_bye = true "
            "AND bye_participant_id IS NOT NULL "
            "AND bye_user_id IS NOT NULL "
            "AND player_one_participant_id IS NULL "
            "AND player_two_participant_id IS NULL "
            "AND player_one_user_id IS NULL "
            "AND player_two_user_id IS NULL"
            ") OR ("
            "is_bye = false "
            "AND bye_participant_id IS NULL "
            "AND bye_user_id IS NULL "
            "AND player_one_participant_id IS NOT NULL "
            "AND player_two_participant_id IS NOT NULL "
            "AND player_one_user_id IS NOT NULL "
            "AND player_two_user_id IS NOT NULL "
            "AND player_one_user_id <> player_two_user_id"
            ")",
            name="season_matches_pair_or_bye_ck",
        ),
        sa.ForeignKeyConstraint(
            ["agreed_match_time_set_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_matches_agreed_match_time_set_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["bye_participant_id"],
            ["season_participants.id"],
            name=op.f("fk_season_matches_bye_participant_id_season_participants"),
        ),
        sa.ForeignKeyConstraint(
            ["bye_user_id"],
            ["users.id"],
            name=op.f("fk_season_matches_bye_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["player_one_participant_id"],
            ["season_participants.id"],
            name=op.f("fk_season_matches_player_one_participant_id_season_participants"),
        ),
        sa.ForeignKeyConstraint(
            ["player_one_user_id"],
            ["users.id"],
            name=op.f("fk_season_matches_player_one_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["player_two_participant_id"],
            ["season_participants.id"],
            name=op.f("fk_season_matches_player_two_participant_id_season_participants"),
        ),
        sa.ForeignKeyConstraint(
            ["player_two_user_id"],
            ["users.id"],
            name=op.f("fk_season_matches_player_two_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["round_id"],
            ["season_schedule_rounds.id"],
            name=op.f("fk_season_matches_round_id_season_schedule_rounds"),
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"],
            ["season_schedules.id"],
            name=op.f("fk_season_matches_schedule_id_season_schedules"),
        ),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_matches_season_id_seasons"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_matches")),
    )
    op.create_index("season_matches_season_status_idx", "season_matches", ["season_id", "status"])
    op.create_index(
        "season_matches_schedule_round_idx",
        "season_matches",
        ["schedule_id", "round_id"],
    )
    op.create_index("season_matches_player_one_idx", "season_matches", ["player_one_user_id"])
    op.create_index("season_matches_player_two_idx", "season_matches", ["player_two_user_id"])
    op.create_index("season_matches_bye_user_idx", "season_matches", ["bye_user_id"])


def downgrade() -> None:
    op.drop_index("season_matches_bye_user_idx", table_name="season_matches")
    op.drop_index("season_matches_player_two_idx", table_name="season_matches")
    op.drop_index("season_matches_player_one_idx", table_name="season_matches")
    op.drop_index("season_matches_schedule_round_idx", table_name="season_matches")
    op.drop_index("season_matches_season_status_idx", table_name="season_matches")
    op.drop_table("season_matches")

    op.drop_index("season_schedule_rounds_schedule_idx", table_name="season_schedule_rounds")
    op.drop_table("season_schedule_rounds")

    op.drop_index(
        "season_schedule_participants_user_idx",
        table_name="season_schedule_participants",
    )
    op.drop_index(
        "season_schedule_participants_schedule_idx",
        table_name="season_schedule_participants",
    )
    op.drop_table("season_schedule_participants")

    op.drop_index("season_schedules_published_uq", table_name="season_schedules")
    op.drop_index("season_schedules_active_draft_uq", table_name="season_schedules")
    op.drop_index("season_schedules_season_status_idx", table_name="season_schedules")
    op.drop_table("season_schedules")

    season_match_status.drop(op.get_bind(), checkfirst=True)
    season_schedule_status.drop(op.get_bind(), checkfirst=True)
