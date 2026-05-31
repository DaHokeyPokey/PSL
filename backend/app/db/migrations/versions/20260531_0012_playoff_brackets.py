"""add playoff bracket schema

Revision ID: 20260531_0012
Revises: 20260531_0011
Create Date: 2026-05-31 00:12:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260531_0012"
down_revision: str | None = "20260531_0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

season_schedule_kind = postgresql.ENUM(
    "regular_season",
    "playoff",
    name="season_schedule_kind",
    create_type=False,
)
season_playoff_bracket_status = postgresql.ENUM(
    "draft",
    "published",
    "finalized",
    name="season_playoff_bracket_status",
    create_type=False,
)


def upgrade() -> None:
    bind = op.get_bind()
    season_schedule_kind.create(bind, checkfirst=True)
    season_playoff_bracket_status.create(bind, checkfirst=True)

    op.add_column(
        "seasons",
        sa.Column("playoffs_finalized_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "seasons",
        sa.Column("playoffs_finalized_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        op.f("fk_seasons_playoffs_finalized_by_user_id_users"),
        "seasons",
        "users",
        ["playoffs_finalized_by_user_id"],
        ["id"],
    )
    op.drop_constraint("seasons_playoff_slots_ck", "seasons", type_="check")
    op.create_check_constraint(
        "seasons_playoff_slots_ck",
        "seasons",
        "playoff_slots IN (2, 4, 6, 8)",
    )

    op.drop_index("season_schedules_published_uq", table_name="season_schedules")
    op.drop_index("season_schedules_active_draft_uq", table_name="season_schedules")
    op.add_column(
        "season_schedules",
        sa.Column(
            "kind",
            season_schedule_kind,
            server_default="regular_season",
            nullable=False,
        ),
    )
    op.create_index(
        "season_schedules_active_draft_uq",
        "season_schedules",
        ["season_id", "kind"],
        unique=True,
        postgresql_where=sa.text("status = 'draft'"),
    )
    op.create_index(
        "season_schedules_published_uq",
        "season_schedules",
        ["season_id", "kind"],
        unique=True,
        postgresql_where=sa.text("status = 'published'"),
    )

    op.create_table(
        "season_playoff_brackets",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "status",
            season_playoff_bracket_status,
            server_default="draft",
            nullable=False,
        ),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("generated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("generated_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("published_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("finalized_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finalized_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("reopened_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reopened_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("champion_user_id", postgresql.UUID(as_uuid=True), nullable=True),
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
        sa.CheckConstraint("size IN (2, 4, 6, 8)", name="season_playoff_brackets_size_ck"),
        sa.ForeignKeyConstraint(
            ["champion_user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_brackets_champion_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["finalized_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_brackets_finalized_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["generated_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_brackets_generated_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["published_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_brackets_published_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["reopened_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_brackets_reopened_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"],
            ["season_schedules.id"],
            name=op.f("fk_season_playoff_brackets_schedule_id_season_schedules"),
        ),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_playoff_brackets_season_id_seasons"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_playoff_brackets")),
        sa.UniqueConstraint("season_id", name="season_playoff_brackets_season_uq"),
    )
    op.create_index(
        "season_playoff_brackets_schedule_idx",
        "season_playoff_brackets",
        ["schedule_id"],
    )
    op.create_index(
        "season_playoff_brackets_season_status_idx",
        "season_playoff_brackets",
        ["season_id", "status"],
    )

    op.create_table(
        "season_playoff_seeds",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("bracket_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("seed_number", sa.Integer(), nullable=False),
        sa.Column("season_participant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("final_place", sa.Integer(), nullable=True),
        sa.Column("final_label", sa.String(length=80), nullable=True),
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
        sa.CheckConstraint("seed_number > 0", name="season_playoff_seeds_seed_number_ck"),
        sa.CheckConstraint(
            "final_place IS NULL OR final_place > 0",
            name="season_playoff_seeds_place_ck",
        ),
        sa.ForeignKeyConstraint(
            ["bracket_id"],
            ["season_playoff_brackets.id"],
            name=op.f("fk_season_playoff_seeds_bracket_id_season_playoff_brackets"),
        ),
        sa.ForeignKeyConstraint(
            ["season_participant_id"],
            ["season_participants.id"],
            name=op.f("fk_season_playoff_seeds_season_participant_id_season_participants"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_seeds_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_playoff_seeds")),
        sa.UniqueConstraint(
            "bracket_id",
            "seed_number",
            name="season_playoff_seeds_bracket_seed_uq",
        ),
        sa.UniqueConstraint("bracket_id", "user_id", name="season_playoff_seeds_bracket_user_uq"),
    )
    op.create_index("season_playoff_seeds_bracket_idx", "season_playoff_seeds", ["bracket_id"])
    op.create_index("season_playoff_seeds_user_idx", "season_playoff_seeds", ["user_id"])

    op.create_table(
        "season_playoff_matches",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("bracket_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("round_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("round_number", sa.Integer(), nullable=False),
        sa.Column("match_number", sa.Integer(), nullable=False),
        sa.Column("label", sa.String(length=80), nullable=False),
        sa.Column("bracket_stage", sa.String(length=40), nullable=False),
        sa.Column("match_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("player_one_seed_number", sa.Integer(), nullable=True),
        sa.Column("player_one_participant_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("player_one_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("player_two_seed_number", sa.Integer(), nullable=True),
        sa.Column("player_two_participant_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("player_two_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("winner_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("loser_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("winner_to_match_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("winner_to_slot", sa.String(length=20), nullable=True),
        sa.Column("loser_to_match_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("loser_to_slot", sa.String(length=20), nullable=True),
        sa.Column("winner_place", sa.Integer(), nullable=True),
        sa.Column("loser_place", sa.Integer(), nullable=True),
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
        sa.CheckConstraint("round_number > 0", name="season_playoff_matches_round_number_ck"),
        sa.CheckConstraint("match_number > 0", name="season_playoff_matches_match_number_ck"),
        sa.CheckConstraint(
            "winner_to_slot IS NULL OR winner_to_slot IN ('player_one', 'player_two')",
            name="season_playoff_matches_winner_slot_ck",
        ),
        sa.CheckConstraint(
            "loser_to_slot IS NULL OR loser_to_slot IN ('player_one', 'player_two')",
            name="season_playoff_matches_loser_slot_ck",
        ),
        sa.ForeignKeyConstraint(
            ["bracket_id"],
            ["season_playoff_brackets.id"],
            name=op.f("fk_season_playoff_matches_bracket_id_season_playoff_brackets"),
        ),
        sa.ForeignKeyConstraint(
            ["loser_to_match_id"],
            ["season_playoff_matches.id"],
            name=op.f("fk_season_playoff_matches_loser_to_match_id_season_playoff_matches"),
        ),
        sa.ForeignKeyConstraint(
            ["match_id"],
            ["season_matches.id"],
            name=op.f("fk_season_playoff_matches_match_id_season_matches"),
        ),
        sa.ForeignKeyConstraint(
            ["player_one_participant_id"],
            ["season_participants.id"],
            name=op.f("fk_season_playoff_matches_player_one_participant_id_season_participants"),
        ),
        sa.ForeignKeyConstraint(
            ["player_one_user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_matches_player_one_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["player_two_participant_id"],
            ["season_participants.id"],
            name=op.f("fk_season_playoff_matches_player_two_participant_id_season_participants"),
        ),
        sa.ForeignKeyConstraint(
            ["player_two_user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_matches_player_two_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["round_id"],
            ["season_schedule_rounds.id"],
            name=op.f("fk_season_playoff_matches_round_id_season_schedule_rounds"),
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"],
            ["season_schedules.id"],
            name=op.f("fk_season_playoff_matches_schedule_id_season_schedules"),
        ),
        sa.ForeignKeyConstraint(
            ["winner_to_match_id"],
            ["season_playoff_matches.id"],
            name=op.f("fk_season_playoff_matches_winner_to_match_id_season_playoff_matches"),
        ),
        sa.ForeignKeyConstraint(
            ["winner_user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_matches_winner_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["loser_user_id"],
            ["users.id"],
            name=op.f("fk_season_playoff_matches_loser_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_playoff_matches")),
        sa.UniqueConstraint(
            "bracket_id",
            "match_number",
            name="season_playoff_matches_bracket_match_uq",
        ),
        sa.UniqueConstraint("match_id", name="season_playoff_matches_match_uq"),
    )
    op.create_index(
        "season_playoff_matches_bracket_round_idx",
        "season_playoff_matches",
        ["bracket_id", "round_number"],
    )
    op.create_index(
        "season_playoff_matches_schedule_idx",
        "season_playoff_matches",
        ["schedule_id"],
    )


def downgrade() -> None:
    op.drop_index("season_playoff_matches_schedule_idx", table_name="season_playoff_matches")
    op.drop_index("season_playoff_matches_bracket_round_idx", table_name="season_playoff_matches")
    op.drop_table("season_playoff_matches")
    op.drop_index("season_playoff_seeds_user_idx", table_name="season_playoff_seeds")
    op.drop_index("season_playoff_seeds_bracket_idx", table_name="season_playoff_seeds")
    op.drop_table("season_playoff_seeds")
    op.drop_index("season_playoff_brackets_season_status_idx", table_name="season_playoff_brackets")
    op.drop_index("season_playoff_brackets_schedule_idx", table_name="season_playoff_brackets")
    op.drop_table("season_playoff_brackets")

    op.drop_index("season_schedules_published_uq", table_name="season_schedules")
    op.drop_index("season_schedules_active_draft_uq", table_name="season_schedules")
    op.drop_column("season_schedules", "kind")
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

    op.drop_constraint("seasons_playoff_slots_ck", "seasons", type_="check")
    op.create_check_constraint(
        "seasons_playoff_slots_ck",
        "seasons",
        "playoff_slots IN (2, 4, 8, 16)",
    )
    op.drop_constraint(
        op.f("fk_seasons_playoffs_finalized_by_user_id_users"),
        "seasons",
        type_="foreignkey",
    )
    op.drop_column("seasons", "playoffs_finalized_by_user_id")
    op.drop_column("seasons", "playoffs_finalized_at")

    season_playoff_bracket_status.drop(op.get_bind(), checkfirst=True)
    season_schedule_kind.drop(op.get_bind(), checkfirst=True)
