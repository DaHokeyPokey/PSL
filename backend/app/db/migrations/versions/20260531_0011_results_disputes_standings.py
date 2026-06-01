"""add results disputes standings schema

Revision ID: 20260531_0011
Revises: 20260531_0010
Create Date: 2026-05-31 00:11:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260531_0011"
down_revision: str | None = "20260531_0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

season_match_result_status = postgresql.ENUM(
    "pending",
    "disputed",
    "confirmed",
    "forfeit",
    "cancelled",
    name="season_match_result_status",
    create_type=False,
)


def upgrade() -> None:
    season_match_result_status.create(op.get_bind(), checkfirst=True)

    op.create_table(
        "season_result_submissions",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("match_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("attempt_number", sa.Integer(), server_default="1", nullable=False),
        sa.Column("winner_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("player_one_game_wins", sa.Integer(), nullable=False),
        sa.Column("player_two_game_wins", sa.Integer(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column(
            "submitted_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "attempt_number > 0",
            name="season_result_submissions_attempt_ck",
        ),
        sa.CheckConstraint(
            "player_one_game_wins IN (0, 1, 2) "
            "AND player_two_game_wins IN (0, 1, 2) "
            "AND player_one_game_wins + player_two_game_wins IN (2, 3)",
            name="season_result_submissions_score_ck",
        ),
        sa.ForeignKeyConstraint(
            ["match_id"],
            ["season_matches.id"],
            name=op.f("fk_season_result_submissions_match_id_season_matches"),
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"],
            ["season_schedules.id"],
            name=op.f("fk_season_result_submissions_schedule_id_season_schedules"),
        ),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_result_submissions_season_id_seasons"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_season_result_submissions_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["winner_user_id"],
            ["users.id"],
            name=op.f("fk_season_result_submissions_winner_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_result_submissions")),
        sa.UniqueConstraint(
            "match_id",
            "user_id",
            "attempt_number",
            name="season_result_submissions_match_user_attempt_uq",
        ),
    )
    op.create_index(
        "season_result_submissions_match_attempt_idx",
        "season_result_submissions",
        ["match_id", "attempt_number"],
    )
    op.create_index(
        "season_result_submissions_user_idx",
        "season_result_submissions",
        ["user_id"],
    )

    op.create_table(
        "season_match_results",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("match_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "status",
            season_match_result_status,
            server_default="pending",
            nullable=False,
        ),
        sa.Column("attempt_number", sa.Integer(), server_default="1", nullable=False),
        sa.Column("winner_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("player_one_game_wins", sa.Integer(), nullable=True),
        sa.Column("player_two_game_wins", sa.Integer(), nullable=True),
        sa.Column("resolved_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolution_source", sa.String(length=80), nullable=True),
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
        sa.CheckConstraint("attempt_number > 0", name="season_match_results_attempt_ck"),
        sa.CheckConstraint(
            "("
            "status IN ('pending', 'disputed', 'cancelled') "
            "AND winner_user_id IS NULL "
            "AND player_one_game_wins IS NULL "
            "AND player_two_game_wins IS NULL"
            ") OR ("
            "status IN ('confirmed', 'forfeit') "
            "AND winner_user_id IS NOT NULL "
            "AND player_one_game_wins IS NOT NULL "
            "AND player_two_game_wins IS NOT NULL"
            ")",
            name="season_match_results_resolution_ck",
        ),
        sa.ForeignKeyConstraint(
            ["match_id"],
            ["season_matches.id"],
            name=op.f("fk_season_match_results_match_id_season_matches"),
        ),
        sa.ForeignKeyConstraint(
            ["resolved_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_match_results_resolved_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"],
            ["season_schedules.id"],
            name=op.f("fk_season_match_results_schedule_id_season_schedules"),
        ),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_match_results_season_id_seasons"),
        ),
        sa.ForeignKeyConstraint(
            ["winner_user_id"],
            ["users.id"],
            name=op.f("fk_season_match_results_winner_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_match_results")),
        sa.UniqueConstraint("match_id", name="season_match_results_match_uq"),
    )
    op.create_index(
        "season_match_results_season_status_idx",
        "season_match_results",
        ["season_id", "status"],
    )
    op.create_index("season_match_results_match_idx", "season_match_results", ["match_id"])


def downgrade() -> None:
    op.drop_index("season_match_results_match_idx", table_name="season_match_results")
    op.drop_index("season_match_results_season_status_idx", table_name="season_match_results")
    op.drop_table("season_match_results")

    op.drop_index(
        "season_result_submissions_user_idx",
        table_name="season_result_submissions",
    )
    op.drop_index(
        "season_result_submissions_match_attempt_idx",
        table_name="season_result_submissions",
    )
    op.drop_table("season_result_submissions")

    season_match_result_status.drop(op.get_bind(), checkfirst=True)
