"""remove public season join request workflow

Revision ID: 20260625_0019
Revises: 20260624_0018
Create Date: 2026-06-25 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260625_0019"
down_revision: str | None = "20260624_0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

INVITE_ONLY_NOTIFICATION_TYPES = (
    "season_invite",
    "invite_declined",
    "invite_capacity_failed",
    "match_dispute",
    "result_reminder",
    "system",
)

JOIN_REQUEST_NOTIFICATION_TYPES = (
    "season_invite",
    "season_join_request",
    "join_request_approved",
    "join_request_declined",
    "invite_declined",
    "invite_capacity_failed",
    "match_dispute",
    "result_reminder",
    "system",
)

season_visibility = postgresql.ENUM(
    "public",
    "unlisted",
    "private",
    name="season_visibility",
)
season_join_policy = postgresql.ENUM(
    "invite_only",
    "request_to_join",
    "open",
    name="season_join_policy",
)
season_join_request_status = postgresql.ENUM(
    "pending",
    "approved",
    "declined",
    "canceled",
    name="season_join_request_status",
)


def _enum_labels(values: Sequence[str]) -> str:
    return ", ".join(f"'{value}'" for value in values)


def _replace_notification_type(values: Sequence[str], temporary_name: str) -> None:
    op.execute(sa.text(f"ALTER TYPE notification_type RENAME TO {temporary_name}"))
    op.execute(sa.text(f"CREATE TYPE notification_type AS ENUM ({_enum_labels(values)})"))
    op.execute(
        sa.text(
            "ALTER TABLE notifications "
            "ALTER COLUMN type TYPE notification_type "
            "USING type::text::notification_type"
        )
    )
    op.execute(sa.text(f"DROP TYPE {temporary_name}"))


def upgrade() -> None:
    op.execute(
        "DELETE FROM notifications "
        "WHERE type IN ('season_join_request', 'join_request_approved', 'join_request_declined')"
    )
    _replace_notification_type(
        INVITE_ONLY_NOTIFICATION_TYPES,
        "notification_type_with_join_requests",
    )

    op.drop_index("season_join_requests_decider_idx", table_name="season_join_requests")
    op.drop_index("season_join_requests_requester_idx", table_name="season_join_requests")
    op.drop_index("season_join_requests_season_status_idx", table_name="season_join_requests")
    op.drop_index("season_join_requests_user_status_idx", table_name="season_join_requests")
    op.drop_table("season_join_requests")
    season_join_request_status.drop(op.get_bind(), checkfirst=True)

    op.drop_index("seasons_visibility_idx", table_name="seasons")
    op.drop_column("seasons", "join_policy")
    op.drop_column("seasons", "visibility")
    op.drop_column("seasons", "description")
    season_join_policy.drop(op.get_bind(), checkfirst=True)
    season_visibility.drop(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    season_visibility.create(op.get_bind(), checkfirst=True)
    season_join_policy.create(op.get_bind(), checkfirst=True)
    season_join_request_status.create(op.get_bind(), checkfirst=True)

    op.add_column("seasons", sa.Column("description", sa.Text(), nullable=True))
    op.add_column(
        "seasons",
        sa.Column(
            "visibility",
            season_visibility,
            server_default="private",
            nullable=False,
        ),
    )
    op.add_column(
        "seasons",
        sa.Column(
            "join_policy",
            season_join_policy,
            server_default="request_to_join",
            nullable=False,
        ),
    )
    op.create_index("seasons_visibility_idx", "seasons", ["visibility"])

    op.create_table(
        "season_join_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("requester_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "status",
            season_join_request_status,
            server_default="pending",
            nullable=False,
        ),
        sa.Column("request_note", sa.Text(), nullable=True),
        sa.Column("decided_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decision_note", sa.Text(), nullable=True),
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
        sa.ForeignKeyConstraint(
            ["decided_by_user_id"],
            ["users.id"],
            name=op.f("fk_season_join_requests_decided_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["requester_user_id"],
            ["users.id"],
            name=op.f("fk_season_join_requests_requester_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["season_id"],
            ["seasons.id"],
            name=op.f("fk_season_join_requests_season_id_seasons"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_season_join_requests")),
    )
    op.create_index(
        "season_join_requests_user_status_idx",
        "season_join_requests",
        ["season_id", "requester_user_id", "status"],
    )
    op.create_index(
        "season_join_requests_season_status_idx",
        "season_join_requests",
        ["season_id", "status"],
    )
    op.create_index(
        "season_join_requests_requester_idx",
        "season_join_requests",
        ["requester_user_id"],
    )
    op.create_index(
        "season_join_requests_decider_idx",
        "season_join_requests",
        ["decided_by_user_id"],
    )

    _replace_notification_type(
        JOIN_REQUEST_NOTIFICATION_TYPES,
        "notification_type_invite_only",
    )
