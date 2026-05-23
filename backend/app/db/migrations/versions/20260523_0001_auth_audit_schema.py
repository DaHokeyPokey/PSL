"""create auth and audit schema

Revision ID: 20260523_0001
Revises:
Create Date: 2026-05-23 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260523_0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


user_status = postgresql.ENUM(
    "active",
    "disabled",
    "pending_verification",
    name="user_status",
    create_type=False,
)
global_role = postgresql.ENUM("admin", name="global_role", create_type=False)
account_token_type = postgresql.ENUM(
    "email_verification",
    "password_reset",
    name="account_token_type",
    create_type=False,
)
audit_outcome = postgresql.ENUM(
    "succeeded",
    "failed",
    "denied",
    name="audit_outcome",
    create_type=False,
)


def upgrade() -> None:
    bind = op.get_bind()
    user_status.create(bind, checkfirst=True)
    global_role.create(bind, checkfirst=True)
    account_token_type.create(bind, checkfirst=True)
    audit_outcome.create(bind, checkfirst=True)

    op.create_table(
        "users",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("username", sa.String(length=64), nullable=False),
        sa.Column("display_name", sa.String(length=120), nullable=True),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column(
            "status",
            user_status,
            server_default="pending_verification",
            nullable=False,
        ),
        sa.Column("email_verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_users")),
        sa.UniqueConstraint("email", name="users_email_uq"),
        sa.UniqueConstraint("username", name="users_username_uq"),
    )
    op.create_index("users_status_idx", "users", ["status"])

    op.create_table(
        "user_global_roles",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("role", global_role, nullable=False),
        sa.Column("granted_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "granted_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["granted_by_user_id"],
            ["users.id"],
            name=op.f("fk_user_global_roles_granted_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_user_global_roles_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_global_roles")),
        sa.UniqueConstraint("user_id", "role", name="user_global_roles_user_role_uq"),
    )
    op.create_index("user_global_roles_role_idx", "user_global_roles", ["role"])

    op.create_table(
        "user_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("session_token_hash", sa.Text(), nullable=False),
        sa.Column("created_by_ip_hash", sa.Text(), nullable=True),
        sa.Column("user_agent_hash", sa.Text(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_user_sessions_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_sessions")),
        sa.UniqueConstraint("session_token_hash", name="user_sessions_token_hash_uq"),
    )
    op.create_index("user_sessions_user_id_idx", "user_sessions", ["user_id"])
    op.create_index("user_sessions_expires_at_idx", "user_sessions", ["expires_at"])
    op.create_index("user_sessions_revoked_at_idx", "user_sessions", ["revoked_at"])

    op.create_table(
        "account_action_tokens",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_type", account_token_type, nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False),
        sa.Column("sent_to_email", sa.String(length=320), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("replaced_by_token_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["replaced_by_token_id"],
            ["account_action_tokens.id"],
            name=op.f("fk_account_action_tokens_replaced_by_token_id_account_action_tokens"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_account_action_tokens_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_account_action_tokens")),
        sa.UniqueConstraint("token_hash", name="account_action_tokens_hash_uq"),
    )
    op.create_index(
        "account_action_tokens_user_type_expires_idx",
        "account_action_tokens",
        ["user_id", "token_type", "expires_at"],
    )
    op.create_index("account_action_tokens_expires_idx", "account_action_tokens", ["expires_at"])

    op.create_table(
        "audit_logs",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("action", sa.String(length=160), nullable=False),
        sa.Column("outcome", audit_outcome, nullable=False),
        sa.Column("resource_type", sa.String(length=120), nullable=True),
        sa.Column("resource_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("league_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("request_id", sa.String(length=120), nullable=True),
        sa.Column("ip_hash", sa.Text(), nullable=True),
        sa.Column("user_agent_hash", sa.Text(), nullable=True),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["actor_user_id"],
            ["users.id"],
            name=op.f("fk_audit_logs_actor_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_audit_logs")),
    )
    op.create_index("audit_logs_created_at_idx", "audit_logs", ["created_at"])
    op.create_index("audit_logs_actor_user_id_idx", "audit_logs", ["actor_user_id"])
    op.create_index("audit_logs_action_idx", "audit_logs", ["action"])
    op.create_index("audit_logs_resource_idx", "audit_logs", ["resource_type", "resource_id"])
    op.create_index("audit_logs_league_id_idx", "audit_logs", ["league_id"])
    op.create_index("audit_logs_request_id_idx", "audit_logs", ["request_id"])


def downgrade() -> None:
    op.drop_index("audit_logs_request_id_idx", table_name="audit_logs")
    op.drop_index("audit_logs_league_id_idx", table_name="audit_logs")
    op.drop_index("audit_logs_resource_idx", table_name="audit_logs")
    op.drop_index("audit_logs_action_idx", table_name="audit_logs")
    op.drop_index("audit_logs_actor_user_id_idx", table_name="audit_logs")
    op.drop_index("audit_logs_created_at_idx", table_name="audit_logs")
    op.drop_table("audit_logs")

    op.drop_index("account_action_tokens_expires_idx", table_name="account_action_tokens")
    op.drop_index("account_action_tokens_user_type_expires_idx", table_name="account_action_tokens")
    op.drop_table("account_action_tokens")

    op.drop_index("user_sessions_revoked_at_idx", table_name="user_sessions")
    op.drop_index("user_sessions_expires_at_idx", table_name="user_sessions")
    op.drop_index("user_sessions_user_id_idx", table_name="user_sessions")
    op.drop_table("user_sessions")

    op.drop_index("user_global_roles_role_idx", table_name="user_global_roles")
    op.drop_table("user_global_roles")

    op.drop_index("users_status_idx", table_name="users")
    op.drop_table("users")

    bind = op.get_bind()
    audit_outcome.drop(bind, checkfirst=True)
    account_token_type.drop(bind, checkfirst=True)
    global_role.drop(bind, checkfirst=True)
    user_status.drop(bind, checkfirst=True)
