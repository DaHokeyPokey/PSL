"""add profile decks

Revision ID: 20260604_0015
Revises: 20260604_0014
Create Date: 2026-06-04 00:15:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260604_0015"
down_revision: str | None = "20260604_0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "profile_decks",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("minimum_legal_card_count", sa.Integer(), nullable=False),
        sa.Column("sort_order", sa.Integer(), server_default=sa.text("0"), nullable=False),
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
            "minimum_legal_card_count > 0",
            name="profile_decks_minimum_legal_card_count_ck",
        ),
        sa.CheckConstraint("sort_order >= 0", name="profile_decks_sort_order_ck"),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_profile_decks_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_profile_decks")),
        sa.UniqueConstraint("user_id", "name", name="profile_decks_user_name_uq"),
    )
    op.create_index("profile_decks_user_id_idx", "profile_decks", ["user_id"])
    op.create_index(
        "profile_decks_user_sort_order_idx",
        "profile_decks",
        ["user_id", "sort_order"],
    )


def downgrade() -> None:
    op.drop_index("profile_decks_user_sort_order_idx", table_name="profile_decks")
    op.drop_index("profile_decks_user_id_idx", table_name="profile_decks")
    op.drop_table("profile_decks")
