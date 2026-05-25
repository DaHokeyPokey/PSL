"""create league membership invite notification schema

Revision ID: 20260525_0003
Revises: 20260524_0002
Create Date: 2026-05-25 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260525_0003"
down_revision: str | None = "20260524_0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


week_day = postgresql.ENUM(
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    name="week_day",
    create_type=False,
)
league_status = postgresql.ENUM(
    "draft",
    "active",
    "completed",
    "archived",
    name="league_status",
    create_type=False,
)
league_visibility = postgresql.ENUM(
    "public",
    "unlisted",
    "private",
    name="league_visibility",
    create_type=False,
)
league_membership_role = postgresql.ENUM(
    "member",
    "commissioner",
    name="league_membership_role",
    create_type=False,
)
league_membership_status = postgresql.ENUM(
    "active",
    "removed",
    "banned",
    name="league_membership_status",
    create_type=False,
)
league_invite_status = postgresql.ENUM(
    "pending",
    "accepted",
    "declined",
    "canceled",
    "expired",
    name="league_invite_status",
    create_type=False,
)
notification_type = postgresql.ENUM(
    "league_invite",
    "invite_declined",
    "invite_capacity_failed",
    "match_dispute",
    "result_reminder",
    "system",
    name="notification_type",
    create_type=False,
)
notification_status = postgresql.ENUM(
    "unread",
    "read",
    "archived",
    name="notification_status",
    create_type=False,
)


def upgrade() -> None:
    bind = op.get_bind()
    week_day.create(bind, checkfirst=True)
    league_status.create(bind, checkfirst=True)
    league_visibility.create(bind, checkfirst=True)
    league_membership_role.create(bind, checkfirst=True)
    league_membership_status.create(bind, checkfirst=True)
    league_invite_status.create(bind, checkfirst=True)
    notification_type.create(bind, checkfirst=True)
    notification_status.create(bind, checkfirst=True)

    op.create_table(
        "leagues",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("slug", sa.String(length=180), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("status", league_status, server_default="draft", nullable=False),
        sa.Column("visibility", league_visibility, server_default="private", nullable=False),
        sa.Column("created_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("selected_set_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_start_date", sa.Date(), nullable=False),
        sa.Column("week_start_day", week_day, server_default="saturday", nullable=False),
        sa.Column("season_end_date", sa.Date(), nullable=False),
        sa.Column("playoff_start_date", sa.Date(), nullable=True),
        sa.Column("playoff_end_date", sa.Date(), nullable=True),
        sa.Column("playoff_slots", sa.Integer(), server_default=sa.text("4"), nullable=False),
        sa.Column("league_size_limit", sa.Integer(), nullable=False),
        sa.Column("deck_minimum_size", sa.Integer(), server_default=sa.text("40"), nullable=False),
        sa.Column("max_copies_per_card", sa.Integer(), nullable=True),
        sa.Column("regular_season_finalized_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "regular_season_finalized_by_user_id",
            postgresql.UUID(as_uuid=True),
            nullable=True,
        ),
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
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "season_end_date >= season_start_date",
            name="leagues_season_dates_ck",
        ),
        sa.CheckConstraint(
            "playoff_start_date IS NULL OR playoff_end_date IS NULL "
            "OR playoff_end_date >= playoff_start_date",
            name="leagues_playoff_dates_ck",
        ),
        sa.CheckConstraint("playoff_slots IN (2, 4, 8, 16)", name="leagues_playoff_slots_ck"),
        sa.CheckConstraint("league_size_limit > 0", name="leagues_league_size_limit_ck"),
        sa.CheckConstraint("deck_minimum_size > 0", name="leagues_deck_minimum_size_ck"),
        sa.CheckConstraint(
            "max_copies_per_card IS NULL OR max_copies_per_card > 0",
            name="leagues_max_copies_per_card_ck",
        ),
        sa.ForeignKeyConstraint(
            ["created_by_user_id"],
            ["users.id"],
            name=op.f("fk_leagues_created_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["regular_season_finalized_by_user_id"],
            ["users.id"],
            name=op.f("fk_leagues_regular_season_finalized_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["selected_set_id"],
            ["scryfall_sets.id"],
            name=op.f("fk_leagues_selected_set_id_scryfall_sets"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_leagues")),
        sa.UniqueConstraint("slug", name="leagues_slug_uq"),
    )
    op.create_index("leagues_name_idx", "leagues", ["name"])
    op.create_index("leagues_status_idx", "leagues", ["status"])
    op.create_index("leagues_visibility_idx", "leagues", ["visibility"])
    op.create_index("leagues_created_by_user_id_idx", "leagues", ["created_by_user_id"])
    op.create_index("leagues_selected_set_id_idx", "leagues", ["selected_set_id"])
    op.create_index("leagues_season_start_date_idx", "leagues", ["season_start_date"])

    op.create_foreign_key(
        op.f("fk_audit_logs_league_id_leagues"),
        "audit_logs",
        "leagues",
        ["league_id"],
        ["id"],
    )

    op.create_table(
        "league_memberships",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("league_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("role", league_membership_role, server_default="member", nullable=False),
        sa.Column("status", league_membership_status, server_default="active", nullable=False),
        sa.Column(
            "joined_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("removed_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["league_id"],
            ["leagues.id"],
            name=op.f("fk_league_memberships_league_id_leagues"),
        ),
        sa.ForeignKeyConstraint(
            ["removed_by_user_id"],
            ["users.id"],
            name=op.f("fk_league_memberships_removed_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_league_memberships_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_league_memberships")),
        sa.UniqueConstraint("league_id", "user_id", name="league_memberships_league_user_uq"),
    )
    op.create_index("league_memberships_league_id_idx", "league_memberships", ["league_id"])
    op.create_index("league_memberships_user_id_idx", "league_memberships", ["user_id"])
    op.create_index(
        "league_memberships_role_status_idx",
        "league_memberships",
        ["league_id", "role", "status"],
    )

    op.create_table(
        "league_invites",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("league_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("invitee_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("invited_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False),
        sa.Column("status", league_invite_status, server_default="pending", nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "sent_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("resent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("declined_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("canceled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("canceled_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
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
            ["canceled_by_user_id"],
            ["users.id"],
            name=op.f("fk_league_invites_canceled_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["invited_by_user_id"],
            ["users.id"],
            name=op.f("fk_league_invites_invited_by_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["invitee_user_id"],
            ["users.id"],
            name=op.f("fk_league_invites_invitee_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["league_id"],
            ["leagues.id"],
            name=op.f("fk_league_invites_league_id_leagues"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_league_invites")),
        sa.UniqueConstraint("token_hash", name="league_invites_token_hash_uq"),
    )
    op.create_index("league_invites_league_status_idx", "league_invites", ["league_id", "status"])
    op.create_index(
        "league_invites_invitee_status_idx",
        "league_invites",
        ["invitee_user_id", "status"],
    )
    op.create_index("league_invites_expires_at_idx", "league_invites", ["expires_at"])
    op.create_index(
        "league_invites_pending_league_invitee_uq",
        "league_invites",
        ["league_id", "invitee_user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
    )

    op.create_table(
        "notifications",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("league_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("type", notification_type, nullable=False),
        sa.Column("status", notification_status, server_default="unread", nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("body", sa.Text(), nullable=True),
        sa.Column("resource_type", sa.String(length=120), nullable=True),
        sa.Column("resource_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["actor_user_id"],
            ["users.id"],
            name=op.f("fk_notifications_actor_user_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["league_id"],
            ["leagues.id"],
            name=op.f("fk_notifications_league_id_leagues"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_notifications_user_id_users"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_notifications")),
    )
    op.create_index(
        "notifications_user_status_created_idx",
        "notifications",
        ["user_id", "status", "created_at"],
    )
    op.create_index("notifications_league_id_idx", "notifications", ["league_id"])
    op.create_index("notifications_actor_user_id_idx", "notifications", ["actor_user_id"])
    op.create_index("notifications_resource_idx", "notifications", ["resource_type", "resource_id"])


def downgrade() -> None:
    op.drop_index("notifications_resource_idx", table_name="notifications")
    op.drop_index("notifications_actor_user_id_idx", table_name="notifications")
    op.drop_index("notifications_league_id_idx", table_name="notifications")
    op.drop_index("notifications_user_status_created_idx", table_name="notifications")
    op.drop_table("notifications")

    op.drop_index("league_invites_pending_league_invitee_uq", table_name="league_invites")
    op.drop_index("league_invites_expires_at_idx", table_name="league_invites")
    op.drop_index("league_invites_invitee_status_idx", table_name="league_invites")
    op.drop_index("league_invites_league_status_idx", table_name="league_invites")
    op.drop_table("league_invites")

    op.drop_index("league_memberships_role_status_idx", table_name="league_memberships")
    op.drop_index("league_memberships_user_id_idx", table_name="league_memberships")
    op.drop_index("league_memberships_league_id_idx", table_name="league_memberships")
    op.drop_table("league_memberships")

    op.drop_constraint(op.f("fk_audit_logs_league_id_leagues"), "audit_logs", type_="foreignkey")

    op.drop_index("leagues_season_start_date_idx", table_name="leagues")
    op.drop_index("leagues_selected_set_id_idx", table_name="leagues")
    op.drop_index("leagues_created_by_user_id_idx", table_name="leagues")
    op.drop_index("leagues_visibility_idx", table_name="leagues")
    op.drop_index("leagues_status_idx", table_name="leagues")
    op.drop_index("leagues_name_idx", table_name="leagues")
    op.drop_table("leagues")

    bind = op.get_bind()
    notification_status.drop(bind, checkfirst=True)
    notification_type.drop(bind, checkfirst=True)
    league_invite_status.drop(bind, checkfirst=True)
    league_membership_status.drop(bind, checkfirst=True)
    league_membership_role.drop(bind, checkfirst=True)
    league_visibility.drop(bind, checkfirst=True)
    league_status.drop(bind, checkfirst=True)
    week_day.drop(bind, checkfirst=True)
