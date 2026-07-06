"""add season result deck snapshots

Revision ID: 20260706_0022
Revises: 20260625_0021
Create Date: 2026-07-06 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260706_0022"
down_revision: str | None = "20260625_0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "season_result_submissions",
        sa.Column("season_deck_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "season_result_submissions",
        sa.Column("season_deck_name", sa.String(length=120), nullable=True),
    )
    op.create_foreign_key(
        "season_result_submissions_season_deck_id_fkey",
        "season_result_submissions",
        "season_decks",
        ["season_deck_id"],
        ["id"],
    )
    op.create_table(
        "season_result_submission_deck_cards",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schedule_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("match_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("submission_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_deck_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("card_printing_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("card_name", sa.String(length=255), nullable=False),
        sa.Column("set_code", sa.String(length=16), nullable=False),
        sa.Column("collector_number", sa.String(length=32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["card_printing_id"], ["card_printings.id"]),
        sa.ForeignKeyConstraint(["match_id"], ["season_matches.id"]),
        sa.ForeignKeyConstraint(["schedule_id"], ["season_schedules.id"]),
        sa.ForeignKeyConstraint(["season_deck_id"], ["season_decks.id"]),
        sa.ForeignKeyConstraint(["season_id"], ["seasons.id"]),
        sa.ForeignKeyConstraint(
            ["submission_id"],
            ["season_result_submissions.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "season_result_submission_deck_cards_card_idx",
        "season_result_submission_deck_cards",
        ["card_printing_id"],
    )
    op.create_index(
        "season_result_submission_deck_cards_deck_idx",
        "season_result_submission_deck_cards",
        ["season_deck_id"],
    )
    op.create_index(
        "season_result_submission_deck_cards_match_idx",
        "season_result_submission_deck_cards",
        ["match_id"],
    )
    op.create_index(
        "season_result_submission_deck_cards_submission_idx",
        "season_result_submission_deck_cards",
        ["submission_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "season_result_submission_deck_cards_submission_idx",
        table_name="season_result_submission_deck_cards",
    )
    op.drop_index(
        "season_result_submission_deck_cards_match_idx",
        table_name="season_result_submission_deck_cards",
    )
    op.drop_index(
        "season_result_submission_deck_cards_deck_idx",
        table_name="season_result_submission_deck_cards",
    )
    op.drop_index(
        "season_result_submission_deck_cards_card_idx",
        table_name="season_result_submission_deck_cards",
    )
    op.drop_table("season_result_submission_deck_cards")
    op.drop_constraint(
        "season_result_submissions_season_deck_id_fkey",
        "season_result_submissions",
        type_="foreignkey",
    )
    op.drop_column("season_result_submissions", "season_deck_name")
    op.drop_column("season_result_submissions", "season_deck_id")
