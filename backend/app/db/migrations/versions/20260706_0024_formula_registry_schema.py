"""add formula registry schema

Revision ID: 20260706_0024
Revises: 20260706_0023
Create Date: 2026-07-06 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260706_0024"
down_revision: str | None = "20260706_0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

season_formula_key = postgresql.ENUM(
    "total_points",
    "card_compliance",
    "packs",
    name="season_formula_key",
    create_type=False,
)


def upgrade() -> None:
    season_formula_key.create(op.get_bind(), checkfirst=True)

    op.create_table(
        "season_metric_formulas",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("formula_key", season_formula_key, nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column(
            "definition_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "is_active",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint("version > 0", name="season_metric_formulas_version_ck"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "formula_key",
            "version",
            name="season_metric_formulas_key_version_uq",
        ),
    )
    op.create_index(
        "season_metric_formulas_key_active_idx",
        "season_metric_formulas",
        ["formula_key", "is_active"],
    )

    for table_name in ("season_weekly_snapshots", "season_final_snapshots"):
        op.add_column(
            table_name,
            sa.Column("total_points_formula_id", postgresql.UUID(as_uuid=True), nullable=True),
        )
        op.add_column(
            table_name,
            sa.Column("card_compliance_formula_id", postgresql.UUID(as_uuid=True), nullable=True),
        )
        op.add_column(
            table_name,
            sa.Column("packs_formula_id", postgresql.UUID(as_uuid=True), nullable=True),
        )
        op.create_foreign_key(
            f"{table_name}_total_points_formula_id_fkey",
            table_name,
            "season_metric_formulas",
            ["total_points_formula_id"],
            ["id"],
        )
        op.create_foreign_key(
            f"{table_name}_card_compliance_formula_id_fkey",
            table_name,
            "season_metric_formulas",
            ["card_compliance_formula_id"],
            ["id"],
        )
        op.create_foreign_key(
            f"{table_name}_packs_formula_id_fkey",
            table_name,
            "season_metric_formulas",
            ["packs_formula_id"],
            ["id"],
        )


def downgrade() -> None:
    for table_name in ("season_final_snapshots", "season_weekly_snapshots"):
        op.drop_constraint(
            f"{table_name}_packs_formula_id_fkey",
            table_name,
            type_="foreignkey",
        )
        op.drop_constraint(
            f"{table_name}_card_compliance_formula_id_fkey",
            table_name,
            type_="foreignkey",
        )
        op.drop_constraint(
            f"{table_name}_total_points_formula_id_fkey",
            table_name,
            type_="foreignkey",
        )
        op.drop_column(table_name, "packs_formula_id")
        op.drop_column(table_name, "card_compliance_formula_id")
        op.drop_column(table_name, "total_points_formula_id")

    op.drop_index(
        "season_metric_formulas_key_active_idx",
        table_name="season_metric_formulas",
    )
    op.drop_table("season_metric_formulas")
    season_formula_key.drop(op.get_bind(), checkfirst=True)
