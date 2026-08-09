"""add shared authentication rate-limit counters

Revision ID: 20260808_0028
Revises: 20260710_0027
Create Date: 2026-08-08 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20260808_0028"
down_revision: str | None = "20260710_0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "auth_rate_limit_counters",
        sa.Column("scope", sa.String(length=64), nullable=False),
        sa.Column("client_key_hash", sa.String(length=128), nullable=False),
        sa.Column("attempt_count", sa.Integer(), nullable=False),
        sa.Column("window_started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "attempt_count > 0",
            name="auth_rate_limit_counters_attempt_count_ck",
        ),
        sa.PrimaryKeyConstraint(
            "scope",
            "client_key_hash",
            name="auth_rate_limit_counters_pk",
        ),
    )
    op.create_index(
        "auth_rate_limit_counters_expires_at_idx",
        "auth_rate_limit_counters",
        ["expires_at"],
    )


def downgrade() -> None:
    op.drop_index(
        "auth_rate_limit_counters_expires_at_idx",
        table_name="auth_rate_limit_counters",
    )
    op.drop_table("auth_rate_limit_counters")
