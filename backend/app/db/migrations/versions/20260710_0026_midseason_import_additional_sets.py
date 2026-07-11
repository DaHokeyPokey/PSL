"""add midseason import and additional sets

Revision ID: 20260710_0026
Revises: 20260706_0025
Create Date: 2026-07-10 00:00:00.000000
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260710_0026"
down_revision: str | None = "20260706_0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "season_additional_sets",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("set_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.CheckConstraint("position >= 0", name="season_additional_sets_position_ck"),
        sa.ForeignKeyConstraint(["season_id"], ["seasons.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["set_id"], ["scryfall_sets.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "season_id",
            "position",
            name="season_additional_sets_season_position_uq",
        ),
        sa.UniqueConstraint(
            "season_id",
            "set_id",
            name="season_additional_sets_season_set_uq",
        ),
    )
    op.create_index(
        "season_additional_sets_season_id_idx",
        "season_additional_sets",
        ["season_id"],
    )

    bind = op.get_bind()
    legacy_rows = bind.execute(
        sa.text(
            """
            SELECT id, secondary_selected_set_id
            FROM seasons
            WHERE secondary_selected_set_id IS NOT NULL
            """
        )
    ).mappings()
    for row in legacy_rows:
        bind.execute(
            sa.text(
                """
                INSERT INTO season_additional_sets (id, season_id, set_id, position)
                VALUES (:id, :season_id, :set_id, 0)
                ON CONFLICT (season_id, set_id) DO NOTHING
                """
            ),
            {
                "id": uuid.uuid4(),
                "season_id": row["id"],
                "set_id": row["secondary_selected_set_id"],
            },
        )


def downgrade() -> None:
    op.drop_index("season_additional_sets_season_id_idx", table_name="season_additional_sets")
    op.drop_table("season_additional_sets")
