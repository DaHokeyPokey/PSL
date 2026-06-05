"""add profile vault entries

Revision ID: 20260604_0014
Revises: 20260603_0013
Create Date: 2026-06-04 00:14:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260604_0014"
down_revision: str | None = "20260603_0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "profile_vault_entries",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("card_printing_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("personal_quantity", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "season_floor_quantity",
            sa.Integer(),
            server_default=sa.text("0"),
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
        sa.CheckConstraint(
            "personal_quantity >= 0",
            name="profile_vault_entries_personal_qty_ck",
        ),
        sa.CheckConstraint(
            "season_floor_quantity >= 0",
            name="profile_vault_entries_season_floor_qty_ck",
        ),
        sa.ForeignKeyConstraint(
            ["card_printing_id"],
            ["card_printings.id"],
            name=op.f("fk_profile_vault_entries_card_printing_id_card_printings"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_profile_vault_entries_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_profile_vault_entries")),
        sa.UniqueConstraint(
            "user_id",
            "card_printing_id",
            name="profile_vault_entries_user_card_printing_uq",
        ),
    )
    op.create_index("profile_vault_entries_user_idx", "profile_vault_entries", ["user_id"])
    op.create_index(
        "profile_vault_entries_card_printing_id_idx",
        "profile_vault_entries",
        ["card_printing_id"],
    )


def downgrade() -> None:
    op.drop_index("profile_vault_entries_card_printing_id_idx", table_name="profile_vault_entries")
    op.drop_index("profile_vault_entries_user_idx", table_name="profile_vault_entries")
    op.drop_table("profile_vault_entries")
