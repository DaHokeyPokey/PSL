from app.db.base import Base
from app.modules.leagues.models import (
    LeagueInviteStatus,
    LeagueMembershipRole,
    LeagueMembershipStatus,
    LeagueStatus,
    LeagueVisibility,
    NotificationStatus,
    NotificationType,
    WeekDay,
)


def _constraint_names(table_name: str) -> set[str]:
    names: set[str] = set()
    for constraint in Base.metadata.tables[table_name].constraints:
        if isinstance(constraint.name, str):
            names.add(constraint.name)
    return names


def test_league_tables_are_registered() -> None:
    assert {
        "league_invites",
        "league_memberships",
        "leagues",
        "notifications",
    }.issubset(Base.metadata.tables)


def test_league_enums_match_approved_beta_states() -> None:
    assert {day.value for day in WeekDay} == {
        "sunday",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
    }
    assert {status.value for status in LeagueStatus} == {
        "draft",
        "active",
        "completed",
        "archived",
    }
    assert {visibility.value for visibility in LeagueVisibility} == {
        "public",
        "unlisted",
        "private",
    }
    assert {role.value for role in LeagueMembershipRole} == {"member", "commissioner"}
    assert {status.value for status in LeagueMembershipStatus} == {
        "active",
        "removed",
        "banned",
    }
    assert {status.value for status in LeagueInviteStatus} == {
        "pending",
        "accepted",
        "declined",
        "canceled",
        "expired",
    }
    assert {kind.value for kind in NotificationType} == {
        "league_invite",
        "invite_declined",
        "invite_capacity_failed",
        "match_dispute",
        "result_reminder",
        "system",
    }
    assert {status.value for status in NotificationStatus} == {"unread", "read", "archived"}


def test_leagues_include_settings_finalization_fields_and_integrity_checks() -> None:
    leagues = Base.metadata.tables["leagues"]

    assert "leagues_slug_uq" in _constraint_names("leagues")
    assert leagues.c.created_by_user_id.nullable is False
    assert leagues.c.selected_set_id.nullable is False
    assert leagues.c.season_start_date.nullable is False
    assert leagues.c.week_start_day.nullable is False
    assert leagues.c.season_end_date.nullable is False
    assert leagues.c.playoff_slots.nullable is False
    assert leagues.c.league_size_limit.nullable is False
    assert leagues.c.deck_minimum_size.nullable is False
    assert leagues.c.max_copies_per_card.nullable is True
    assert leagues.c.regular_season_finalized_by_user_id.nullable is True

    assert {
        "leagues_season_dates_ck",
        "leagues_playoff_dates_ck",
        "leagues_playoff_slots_ck",
        "leagues_league_size_limit_ck",
        "leagues_deck_minimum_size_ck",
        "leagues_max_copies_per_card_ck",
    }.issubset(_constraint_names("leagues"))

    index_names = {index.name for index in leagues.indexes}
    assert {
        "leagues_name_idx",
        "leagues_status_idx",
        "leagues_visibility_idx",
        "leagues_created_by_user_id_idx",
        "leagues_selected_set_id_idx",
        "leagues_season_start_date_idx",
    }.issubset(index_names)


def test_memberships_capture_league_scoped_roles_and_statuses() -> None:
    memberships = Base.metadata.tables["league_memberships"]

    assert "league_memberships_league_user_uq" in _constraint_names("league_memberships")
    assert memberships.c.league_id.nullable is False
    assert memberships.c.user_id.nullable is False
    assert memberships.c.role.nullable is False
    assert memberships.c.status.nullable is False
    assert memberships.c.joined_at.nullable is False
    assert memberships.c.removed_by_user_id.nullable is True

    index_names = {index.name for index in memberships.indexes}
    assert {
        "league_memberships_league_id_idx",
        "league_memberships_user_id_idx",
        "league_memberships_role_status_idx",
    }.issubset(index_names)


def test_invites_store_hash_only_tokens_and_pending_capacity_index() -> None:
    invites = Base.metadata.tables["league_invites"]

    assert "token_hash" in invites.c
    assert "token" not in invites.c
    assert "invite_url" not in invites.c
    assert "public_invite_code" not in invites.c
    assert "league_invites_token_hash_uq" in _constraint_names("league_invites")
    assert invites.c.league_id.nullable is False
    assert invites.c.invitee_user_id.nullable is False
    assert invites.c.invited_by_user_id.nullable is False
    assert invites.c.expires_at.nullable is False
    assert invites.c.status.nullable is False

    index_names = {index.name for index in invites.indexes}
    assert {
        "league_invites_league_status_idx",
        "league_invites_invitee_status_idx",
        "league_invites_expires_at_idx",
        "league_invites_pending_league_invitee_uq",
    }.issubset(index_names)


def test_notifications_use_safe_metadata_and_resource_links() -> None:
    notifications = Base.metadata.tables["notifications"]

    assert notifications.c.user_id.nullable is False
    assert notifications.c.league_id.nullable is True
    assert notifications.c.actor_user_id.nullable is True
    assert notifications.c.type.nullable is False
    assert notifications.c.status.nullable is False
    assert notifications.c.title.nullable is False
    assert notifications.c.metadata_json.nullable is False
    assert "raw_token" not in notifications.c
    assert "secret" not in notifications.c
    assert "cookie" not in notifications.c

    index_names = {index.name for index in notifications.indexes}
    assert {
        "notifications_user_status_created_idx",
        "notifications_league_id_idx",
        "notifications_actor_user_id_idx",
        "notifications_resource_idx",
    }.issubset(index_names)


def test_deferred_join_request_schema_is_not_added() -> None:
    assert "league_join_requests" not in Base.metadata.tables
    assert "public_league_invites" not in Base.metadata.tables
