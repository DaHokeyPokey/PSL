"""remove league-shaped schema remnants

Revision ID: 20260530_0008
Revises: 20260530_0007
Create Date: 2026-05-30 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20260530_0008"
down_revision: str | None = "20260530_0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SEASON_ONLY_NOTIFICATION_TYPES = (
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

LEGACY_NOTIFICATION_TYPES = (
    "league_invite",
    "invite_declined",
    "invite_capacity_failed",
    "match_dispute",
    "result_reminder",
    "system",
    "season_invite",
    "season_join_request",
    "join_request_approved",
    "join_request_declined",
)

CONSTRAINT_RENAMES = (
    ("seasons", "pk_leagues", "pk_seasons"),
    ("seasons", "leagues_season_dates_ck", "seasons_season_dates_ck"),
    ("seasons", "leagues_playoff_dates_ck", "seasons_playoff_dates_ck"),
    ("seasons", "leagues_playoff_slots_ck", "seasons_playoff_slots_ck"),
    ("seasons", "leagues_league_size_limit_ck", "seasons_participant_limit_ck"),
    ("seasons", "leagues_deck_minimum_size_ck", "seasons_deck_minimum_size_ck"),
    ("seasons", "leagues_max_copies_per_card_ck", "seasons_max_copies_per_card_ck"),
    (
        "seasons",
        "fk_leagues_created_by_user_id_users",
        "fk_seasons_created_by_user_id_users",
    ),
    (
        "seasons",
        "fk_leagues_regular_season_finalized_by_user_id_users",
        "fk_seasons_regular_season_finalized_by_user_id_users",
    ),
    (
        "seasons",
        "fk_leagues_selected_set_id_scryfall_sets",
        "fk_seasons_selected_set_id_scryfall_sets",
    ),
    ("season_participants", "pk_league_memberships", "pk_season_participants"),
    (
        "season_participants",
        "fk_league_memberships_league_id_leagues",
        "fk_season_participants_season_id_seasons",
    ),
    (
        "season_participants",
        "fk_league_memberships_user_id_users",
        "fk_season_participants_user_id_users",
    ),
    (
        "season_participants",
        "fk_league_memberships_removed_by_user_id_users",
        "fk_season_participants_removed_by_user_id_users",
    ),
    ("season_invites", "pk_league_invites", "pk_season_invites"),
    (
        "season_invites",
        "fk_league_invites_league_id_leagues",
        "fk_season_invites_season_id_seasons",
    ),
    (
        "season_invites",
        "fk_league_invites_invitee_user_id_users",
        "fk_season_invites_invitee_user_id_users",
    ),
    (
        "season_invites",
        "fk_league_invites_invited_by_user_id_users",
        "fk_season_invites_invited_by_user_id_users",
    ),
    (
        "season_invites",
        "fk_league_invites_canceled_by_user_id_users",
        "fk_season_invites_canceled_by_user_id_users",
    ),
    (
        "notifications",
        "fk_notifications_league_id_leagues",
        "fk_notifications_season_id_seasons",
    ),
    ("audit_logs", "fk_audit_logs_league_id_leagues", "fk_audit_logs_season_id_seasons"),
    ("season_card_pool_entries", "pk_league_card_pool_entries", "pk_season_card_pool_entries"),
    (
        "season_card_pool_entries",
        "league_card_pool_entries_quantity_ck",
        "season_card_pool_entries_quantity_ck",
    ),
    (
        "season_card_pool_entries",
        "fk_league_card_pool_entries_league_id_leagues",
        "fk_season_card_pool_entries_season_id_seasons",
    ),
    (
        "season_card_pool_entries",
        "fk_league_card_pool_entries_user_id_users",
        "fk_season_card_pool_entries_user_id_users",
    ),
    (
        "season_card_pool_entries",
        "fk_league_card_pool_entries_card_printing_id_card_printings",
        "fk_season_card_pool_entries_card_printing_id_card_printings",
    ),
)


def _enum_labels(values: Sequence[str]) -> str:
    return ", ".join(f"'{value}'" for value in values)


def _rename_constraint(table_name: str, old_name: str, new_name: str) -> None:
    op.execute(sa.text(f"ALTER TABLE {table_name} RENAME CONSTRAINT {old_name} TO {new_name}"))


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
    op.execute("UPDATE notifications SET type = 'season_invite' WHERE type = 'league_invite'")
    _replace_notification_type(
        SEASON_ONLY_NOTIFICATION_TYPES,
        "notification_type_with_league",
    )

    for table_name, old_name, new_name in CONSTRAINT_RENAMES:
        _rename_constraint(table_name, old_name, new_name)


def downgrade() -> None:
    for table_name, old_name, new_name in reversed(CONSTRAINT_RENAMES):
        _rename_constraint(table_name, new_name, old_name)

    _replace_notification_type(
        LEGACY_NOTIFICATION_TYPES,
        "notification_type_season_only",
    )
