"""add profile backend foundation

Revision ID: 20260603_0013
Revises: 20260531_0012
Create Date: 2026-06-03 00:13:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260603_0013"
down_revision: str | None = "20260531_0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "titles",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("slug", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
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
        sa.PrimaryKeyConstraint("id", name=op.f("pk_titles")),
        sa.UniqueConstraint("slug", name="titles_slug_uq"),
    )
    op.create_index("titles_name_idx", "titles", ["name"])

    op.create_table(
        "user_titles",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("title_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("granted_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "granted_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["granted_by_user_id"],
            ["users.id"],
            name=op.f("fk_user_titles_granted_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["title_id"],
            ["titles.id"],
            name=op.f("fk_user_titles_title_id_titles"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_user_titles_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_titles")),
        sa.UniqueConstraint("user_id", "title_id", name="user_titles_user_title_uq"),
    )
    op.create_index("user_titles_title_id_idx", "user_titles", ["title_id"])
    op.create_index("user_titles_user_id_idx", "user_titles", ["user_id"])

    op.add_column(
        "users",
        sa.Column("selected_title_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column("users", sa.Column("avatar_path", sa.Text(), nullable=True))
    op.create_foreign_key(
        op.f("fk_users_selected_title_id_titles"),
        "users",
        "titles",
        ["selected_title_id"],
        ["id"],
    )
    op.create_index(
        "users_username_lower_uq",
        "users",
        [sa.text("lower(username)")],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("users_username_lower_uq", table_name="users")
    op.drop_constraint(op.f("fk_users_selected_title_id_titles"), "users", type_="foreignkey")
    op.drop_column("users", "avatar_path")
    op.drop_column("users", "selected_title_id")

    op.drop_index("user_titles_user_id_idx", table_name="user_titles")
    op.drop_index("user_titles_title_id_idx", table_name="user_titles")
    op.drop_table("user_titles")

    op.drop_index("titles_name_idx", table_name="titles")
    op.drop_table("titles")
