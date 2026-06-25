"""add season secondary set pack settings

Revision ID: 20260625_0020
Revises: 20260625_0019
Create Date: 2026-06-25 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260625_0020"
down_revision: str | None = "20260625_0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "seasons",
        sa.Column(
            "secondary_selected_set_id",
            postgresql.UUID(as_uuid=True),
            nullable=True,
        ),
    )
    op.add_column(
        "seasons",
        sa.Column(
            "secondary_season_pack_count",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.create_foreign_key(
        op.f("fk_seasons_secondary_selected_set_id_scryfall_sets"),
        "seasons",
        "scryfall_sets",
        ["secondary_selected_set_id"],
        ["id"],
    )
    op.create_check_constraint(
        "seasons_secondary_season_pack_count_ck",
        "seasons",
        "secondary_season_pack_count >= 0",
    )
    op.create_check_constraint(
        "seasons_secondary_pack_requires_set_ck",
        "seasons",
        "secondary_selected_set_id IS NOT NULL OR secondary_season_pack_count = 0",
    )
    op.create_index(
        "seasons_secondary_selected_set_id_idx",
        "seasons",
        ["secondary_selected_set_id"],
    )


def downgrade() -> None:
    op.drop_index("seasons_secondary_selected_set_id_idx", table_name="seasons")
    op.drop_constraint("seasons_secondary_pack_requires_set_ck", "seasons", type_="check")
    op.drop_constraint("seasons_secondary_season_pack_count_ck", "seasons", type_="check")
    op.drop_constraint(
        op.f("fk_seasons_secondary_selected_set_id_scryfall_sets"),
        "seasons",
        type_="foreignkey",
    )
    op.drop_column("seasons", "secondary_season_pack_count")
    op.drop_column("seasons", "secondary_selected_set_id")
