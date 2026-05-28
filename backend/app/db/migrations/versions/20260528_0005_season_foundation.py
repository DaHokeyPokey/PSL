"""rename league foundation to season foundation

Revision ID: 20260528_0005
Revises: 20260525_0004
Create Date: 2026-05-28 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20260528_0005"
down_revision: str | None = "20260525_0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


season_join_request_status = postgresql.ENUM(
    "pending",
    "approved",
    "declined",
    "canceled",
    name="season_join_request_status",
    create_type=False,
)


def _rename_type(old_name: str, new_name: str) -> None:
    op.execute(sa.text(f"ALTER TYPE {old_name} RENAME TO {new_name}"))


def _rename_index(old_name: str, new_name: str) -> None:
    op.execute(sa.text(f"ALTER INDEX {old_name} RENAME TO {new_name}"))


def _rename_constraint(table_name: str, old_name: str, new_name: str) -> None:
    op.execute(sa.text(f"ALTER TABLE {table_name} RENAME CONSTRAINT {old_name} TO {new_name}"))


def upgrade() -> None:
    _rename_type("league_status", "season_status")
    _rename_type("league_visibility", "season_visibility")
    _rename_type("league_membership_role", "season_participant_role")
    _rename_type("league_membership_status", "season_participant_status")
    _rename_type("league_invite_status", "season_invite_status")

    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'season_invite'")
        op.execute("ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'season_join_request'")
        op.execute("ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'join_request_approved'")
        op.execute("ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'join_request_declined'")

    season_join_request_status.create(op.get_bind(), checkfirst=True)

    op.rename_table("leagues", "seasons")
    op.rename_table("league_memberships", "season_participants")
    op.rename_table("league_invites", "season_invites")
    op.rename_table("league_card_pool_entries", "season_card_pool_entries")

    _rename_constraint("seasons", "leagues_slug_uq", "seasons_slug_uq")
    _rename_constraint(
        "season_participants",
        "league_memberships_league_user_uq",
        "season_participants_season_user_uq",
    )
    _rename_constraint(
        "season_invites",
        "league_invites_token_hash_uq",
        "season_invites_token_hash_uq",
    )
    _rename_constraint(
        "season_card_pool_entries",
        "league_card_pool_entries_scope_card_finish_uq",
        "season_card_pool_entries_scope_card_finish_uq",
    )

    op.alter_column("seasons", "league_size_limit", new_column_name="participant_limit")
    op.add_column(
        "seasons",
        sa.Column(
            "business_timezone",
            sa.String(length=64),
            server_default="America/New_York",
            nullable=False,
        ),
    )

    op.alter_column("season_participants", "league_id", new_column_name="season_id")
    op.add_column(
        "season_participants",
        sa.Column(
            "joined_via",
            sa.String(length=40),
            server_default="commissioner_action",
            nullable=False,
        ),
    )

    op.alter_column("season_invites", "league_id", new_column_name="season_id")
    op.alter_column("notifications", "league_id", new_column_name="season_id")
    op.alter_column("audit_logs", "league_id", new_column_name="season_id")
    op.alter_column("season_card_pool_entries", "league_id", new_column_name="season_id")

    op.execute("UPDATE notifications SET type = 'season_invite' WHERE type = 'league_invite'")

    _rename_index("leagues_name_idx", "seasons_name_idx")
    _rename_index("leagues_status_idx", "seasons_status_idx")
    _rename_index("leagues_visibility_idx", "seasons_visibility_idx")
    _rename_index("leagues_created_by_user_id_idx", "seasons_created_by_user_id_idx")
    _rename_index("leagues_selected_set_id_idx", "seasons_selected_set_id_idx")
    _rename_index("leagues_season_start_date_idx", "seasons_season_start_date_idx")
    _rename_index("league_memberships_league_id_idx", "season_participants_season_id_idx")
    _rename_index("league_memberships_user_id_idx", "season_participants_user_id_idx")
    _rename_index("league_memberships_role_status_idx", "season_participants_role_status_idx")
    _rename_index("league_invites_league_status_idx", "season_invites_season_status_idx")
    _rename_index("league_invites_invitee_status_idx", "season_invites_invitee_status_idx")
    _rename_index("league_invites_expires_at_idx", "season_invites_expires_at_idx")
    _rename_index(
        "league_invites_pending_league_invitee_uq",
        "season_invites_pending_season_invitee_uq",
    )
    _rename_index("notifications_league_id_idx", "notifications_season_id_idx")
    _rename_index("audit_logs_league_id_idx", "audit_logs_season_id_idx")
    _rename_index(
        "league_card_pool_entries_league_user_idx",
        "season_card_pool_entries_season_user_idx",
    )
    _rename_index(
        "league_card_pool_entries_card_printing_id_idx",
        "season_card_pool_entries_card_printing_id_idx",
    )

    op.create_table(
        "season_join_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("season_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("requester_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("status", season_join_request_status, server_default="pending", nullable=False),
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


def downgrade() -> None:
    op.drop_index("season_join_requests_decider_idx", table_name="season_join_requests")
    op.drop_index("season_join_requests_requester_idx", table_name="season_join_requests")
    op.drop_index("season_join_requests_season_status_idx", table_name="season_join_requests")
    op.drop_index("season_join_requests_user_status_idx", table_name="season_join_requests")
    op.drop_table("season_join_requests")

    _rename_index(
        "season_card_pool_entries_card_printing_id_idx",
        "league_card_pool_entries_card_printing_id_idx",
    )
    _rename_index(
        "season_card_pool_entries_season_user_idx",
        "league_card_pool_entries_league_user_idx",
    )
    _rename_index("audit_logs_season_id_idx", "audit_logs_league_id_idx")
    _rename_index("notifications_season_id_idx", "notifications_league_id_idx")
    _rename_index(
        "season_invites_pending_season_invitee_uq",
        "league_invites_pending_league_invitee_uq",
    )
    _rename_index("season_invites_expires_at_idx", "league_invites_expires_at_idx")
    _rename_index("season_invites_invitee_status_idx", "league_invites_invitee_status_idx")
    _rename_index("season_invites_season_status_idx", "league_invites_league_status_idx")
    _rename_index("season_participants_role_status_idx", "league_memberships_role_status_idx")
    _rename_index("season_participants_user_id_idx", "league_memberships_user_id_idx")
    _rename_index("season_participants_season_id_idx", "league_memberships_league_id_idx")
    _rename_index("seasons_season_start_date_idx", "leagues_season_start_date_idx")
    _rename_index("seasons_selected_set_id_idx", "leagues_selected_set_id_idx")
    _rename_index("seasons_created_by_user_id_idx", "leagues_created_by_user_id_idx")
    _rename_index("seasons_visibility_idx", "leagues_visibility_idx")
    _rename_index("seasons_status_idx", "leagues_status_idx")
    _rename_index("seasons_name_idx", "leagues_name_idx")

    op.execute("UPDATE notifications SET type = 'league_invite' WHERE type = 'season_invite'")

    op.alter_column("season_card_pool_entries", "season_id", new_column_name="league_id")
    op.alter_column("audit_logs", "season_id", new_column_name="league_id")
    op.alter_column("notifications", "season_id", new_column_name="league_id")
    op.alter_column("season_invites", "season_id", new_column_name="league_id")
    op.drop_column("season_participants", "joined_via")
    op.alter_column("season_participants", "season_id", new_column_name="league_id")
    op.drop_column("seasons", "business_timezone")
    op.alter_column("seasons", "participant_limit", new_column_name="league_size_limit")

    _rename_constraint(
        "season_card_pool_entries",
        "season_card_pool_entries_scope_card_finish_uq",
        "league_card_pool_entries_scope_card_finish_uq",
    )
    _rename_constraint(
        "season_invites",
        "season_invites_token_hash_uq",
        "league_invites_token_hash_uq",
    )
    _rename_constraint(
        "season_participants",
        "season_participants_season_user_uq",
        "league_memberships_league_user_uq",
    )
    _rename_constraint("seasons", "seasons_slug_uq", "leagues_slug_uq")

    op.rename_table("season_card_pool_entries", "league_card_pool_entries")
    op.rename_table("season_invites", "league_invites")
    op.rename_table("season_participants", "league_memberships")
    op.rename_table("seasons", "leagues")

    season_join_request_status.drop(op.get_bind(), checkfirst=True)

    _rename_type("season_invite_status", "league_invite_status")
    _rename_type("season_participant_status", "league_membership_status")
    _rename_type("season_participant_role", "league_membership_role")
    _rename_type("season_visibility", "league_visibility")
    _rename_type("season_status", "league_status")
