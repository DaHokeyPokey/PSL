from datetime import date

import pytest
from pydantic import ValidationError
from sqlalchemy import CheckConstraint, Date

from app.db.base import Base
from app.modules.seasons.models import (
    NotificationStatus,
    NotificationType,
    SeasonFormulaKey,
    SeasonInviteStatus,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracketStatus,
    SeasonResultSubmissionKind,
    SeasonScheduleKind,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.seasons.schemas import SeasonSettingsRequest


def _constraint_names(table_name: str) -> set[str]:
    names: set[str] = set()
    for constraint in Base.metadata.tables[table_name].constraints:
        if isinstance(constraint.name, str):
            names.add(constraint.name)
    return names


def test_season_tables_are_registered_without_league_tables() -> None:
    assert {
        "notifications",
        "season_invites",
        "season_participants",
        "season_metric_formulas",
        "season_final_snapshots",
        "season_history_events",
        "season_weekly_snapshots",
        "season_match_results",
        "season_matches",
        "season_playoff_brackets",
        "season_playoff_matches",
        "season_playoff_seeds",
        "season_result_submissions",
        "seasons",
        "season_schedule_participants",
        "season_schedule_rounds",
        "season_schedules",
    }.issubset(Base.metadata.tables)
    assert "leagues" not in Base.metadata.tables
    assert "league_memberships" not in Base.metadata.tables
    assert "league_invites" not in Base.metadata.tables


def test_invite_only_seasons_remove_public_join_request_schema() -> None:
    seasons = Base.metadata.tables["seasons"]

    assert "description" not in seasons.c
    assert "visibility" not in seasons.c
    assert "join_policy" not in seasons.c
    assert "season_join_requests" not in Base.metadata.tables

    index_names = {index.name for index in seasons.indexes}
    assert "seasons_visibility_idx" not in index_names


def test_season_enums_match_approved_beta_states() -> None:
    assert {day.value for day in WeekDay} == {
        "sunday",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
    }
    assert {status.value for status in SeasonStatus} == {
        "draft",
        "scheduled",
        "active",
        "completed",
        "archived",
    }
    assert {role.value for role in SeasonParticipantRole} == {"member", "commissioner"}
    assert {status.value for status in SeasonParticipantStatus} == {
        "active",
        "removed",
        "banned",
    }
    assert {status.value for status in SeasonInviteStatus} == {
        "pending",
        "accepted",
        "declined",
        "canceled",
        "expired",
    }
    assert {kind.value for kind in NotificationType} == {
        "season_invite",
        "invite_declined",
        "invite_capacity_failed",
        "match_dispute",
        "result_reminder",
        "system",
        "season_rules_updated",
        # One type per kind of event (#272).
        "match_time_updated",
        "match_result",
        "match_result_reset",
        "match_cancelled",
        "playoffs",
        "season_finalized",
        "season_settings_updated",
        # A result entered, edited or withdrawn (#498).
        "match_result_entered",
        # A Weekly Add week reopened for the player, or closed again (#871).
        "weekly_add_reopened",
    }
    assert {kind.value for kind in SeasonResultSubmissionKind} == {"entry", "confirm", "dispute"}
    assert {status.value for status in NotificationStatus} == {"unread", "read", "archived"}
    assert {status.value for status in SeasonScheduleStatus} == {
        "draft",
        "published",
        "replaced",
    }
    assert {kind.value for kind in SeasonScheduleKind} == {
        "regular_season",
        "playoff",
    }
    assert {status.value for status in SeasonMatchStatus} == {
        "scheduled",
        "completed",
        "cancelled",
        "forfeit",
    }
    assert {status.value for status in SeasonMatchResultStatus} == {
        "pending",
        "disputed",
        "confirmed",
        "forfeit",
        "cancelled",
    }
    assert {status.value for status in SeasonPlayoffBracketStatus} == {
        "draft",
        "published",
        "finalized",
    }
    assert {key.value for key in SeasonFormulaKey} == {
        "total_points",
        "card_compliance",
        "packs",
    }


def test_seasons_include_settings_and_integrity_checks() -> None:
    seasons = Base.metadata.tables["seasons"]

    assert "seasons_slug_uq" in _constraint_names("seasons")
    assert seasons.c.created_by_user_id.nullable is False
    assert seasons.c.selected_set_id.nullable is True
    assert seasons.c.secondary_selected_set_id.nullable is True
    assert seasons.c.season_start_date.nullable is True
    assert seasons.c.week_start_day.nullable is False
    assert seasons.c.business_timezone.nullable is False
    assert seasons.c.season_end_date.nullable is True
    assert seasons.c.playoff_slots.nullable is False
    assert seasons.c.participant_limit.nullable is False
    assert seasons.c.deck_minimum_size.nullable is False
    assert seasons.c.secondary_season_pack_count.nullable is False
    assert seasons.c.max_copies_per_card.nullable is True
    assert seasons.c.regular_season_finalized_by_user_id.nullable is True
    assert seasons.c.playoffs_finalized_at.nullable is True
    assert seasons.c.playoffs_finalized_by_user_id.nullable is True
    assert seasons.c.published_at.nullable is True
    assert seasons.c.published_by_user_id.nullable is True
    assert seasons.c.archived_by_user_id.nullable is True

    assert {
        "seasons_season_dates_ck",
        "seasons_playoff_dates_ck",
        "seasons_playoff_slots_ck",
        "seasons_participant_limit_ck",
        "seasons_deck_minimum_size_ck",
        "seasons_secondary_season_pack_count_ck",
        "seasons_secondary_pack_requires_set_ck",
        "seasons_max_copies_per_card_ck",
    }.issubset(_constraint_names("seasons"))

    index_names = {index.name for index in seasons.indexes}
    assert {
        "seasons_name_idx",
        "seasons_status_idx",
        "seasons_created_by_user_id_idx",
        "seasons_selected_set_id_idx",
        "seasons_secondary_selected_set_id_idx",
        "seasons_season_start_date_idx",
    }.issubset(index_names)


def test_midseason_import_schema_is_dropped() -> None:
    assert "season_imports" not in Base.metadata.tables
    assert "season_import_players" not in Base.metadata.tables
    assert "is_hidden_import" not in Base.metadata.tables["seasons"].c


def test_season_additional_sets_preserve_order_and_uniqueness() -> None:
    additional_sets = Base.metadata.tables["season_additional_sets"]

    assert additional_sets.c.season_id.nullable is False
    assert additional_sets.c.set_id.nullable is False
    assert additional_sets.c.position.nullable is False
    assert {
        "season_additional_sets_season_set_uq",
        "season_additional_sets_season_position_uq",
        "season_additional_sets_position_ck",
    }.issubset(_constraint_names("season_additional_sets"))


def test_season_settings_request_rejects_playoff_overlap_with_regular_season() -> None:
    with pytest.raises(ValidationError, match="Playoff start date must be after"):
        SeasonSettingsRequest(
            season_start_date=date(2099, 6, 1),
            season_end_date=date(2099, 8, 31),
            playoff_start_date=date(2099, 8, 31),
            playoff_end_date=date(2099, 9, 7),
        )


def test_participants_capture_season_scoped_roles_statuses_and_join_source() -> None:
    participants = Base.metadata.tables["season_participants"]

    assert "season_participants_season_user_uq" in _constraint_names("season_participants")
    assert participants.c.season_id.nullable is False
    assert participants.c.user_id.nullable is False
    assert participants.c.role.nullable is False
    assert participants.c.status.nullable is False
    assert participants.c.joined_via.nullable is False
    assert participants.c.joined_at.nullable is False
    assert participants.c.removed_by_user_id.nullable is True

    index_names = {index.name for index in participants.indexes}
    assert {
        "season_participants_role_status_idx",
        "season_participants_season_id_idx",
        "season_participants_user_id_idx",
    }.issubset(index_names)


def test_invites_store_hash_only_tokens_and_pending_capacity_index() -> None:
    invites = Base.metadata.tables["season_invites"]

    assert "token_hash" in invites.c
    assert "token" not in invites.c
    assert "invite_url" not in invites.c
    assert "public_invite_code" not in invites.c
    assert "season_invites_token_hash_uq" in _constraint_names("season_invites")
    assert invites.c.season_id.nullable is False
    assert invites.c.invitee_user_id.nullable is False
    assert invites.c.invited_by_user_id.nullable is False
    assert invites.c.expires_at.nullable is False
    assert invites.c.status.nullable is False

    index_names = {index.name for index in invites.indexes}
    assert {
        "season_invites_expires_at_idx",
        "season_invites_invitee_status_idx",
        "season_invites_pending_season_invitee_uq",
        "season_invites_season_status_idx",
    }.issubset(index_names)


def test_notifications_and_audit_logs_use_season_scope() -> None:
    notifications = Base.metadata.tables["notifications"]
    audit_logs = Base.metadata.tables["audit_logs"]

    assert notifications.c.season_id.nullable is True
    assert "league_id" not in notifications.c
    assert "notifications_season_id_idx" in {index.name for index in notifications.indexes}

    assert audit_logs.c.season_id.nullable is True
    assert "league_id" not in audit_logs.c
    assert "audit_logs_season_id_idx" in {index.name for index in audit_logs.indexes}


def test_formula_registry_tracks_named_versioned_metric_formulas() -> None:
    formulas = Base.metadata.tables["season_metric_formulas"]

    assert formulas.c.formula_key.nullable is False
    assert formulas.c.version.nullable is False
    assert formulas.c.name.nullable is False
    assert formulas.c.description.nullable is True
    assert formulas.c.definition_json.nullable is False
    assert formulas.c.is_active.nullable is False
    assert formulas.c.created_at.nullable is False
    assert "season_metric_formulas_key_version_uq" in _constraint_names(
        "season_metric_formulas"
    )
    assert "season_metric_formulas_version_ck" in _constraint_names("season_metric_formulas")
    assert "season_metric_formulas_key_active_idx" in {index.name for index in formulas.indexes}


def test_history_and_snapshot_tables_preserve_season_scope_and_safe_json() -> None:
    history_events = Base.metadata.tables["season_history_events"]
    weekly_snapshots = Base.metadata.tables["season_weekly_snapshots"]
    final_snapshots = Base.metadata.tables["season_final_snapshots"]

    assert history_events.c.season_id.nullable is False
    assert history_events.c.actor_user_id.nullable is True
    assert history_events.c.event_type.nullable is False
    assert history_events.c.summary.nullable is False
    assert history_events.c.metadata_json.nullable is False
    assert "season_history_events_season_occurred_idx" in {
        index.name for index in history_events.indexes
    }
    assert "season_history_events_type_idx" in {index.name for index in history_events.indexes}
    assert "season_history_events_actor_idx" in {index.name for index in history_events.indexes}

    assert weekly_snapshots.c.season_id.nullable is False
    assert weekly_snapshots.c.week_number.nullable is False
    assert weekly_snapshots.c.window_start_at.nullable is False
    assert weekly_snapshots.c.window_end_at.nullable is False
    assert weekly_snapshots.c.boundary_timezone.nullable is False
    assert weekly_snapshots.c.boundary_week_start_day.nullable is False
    assert weekly_snapshots.c.captured_at.nullable is False
    assert weekly_snapshots.c.captured_by_user_id.nullable is True
    assert weekly_snapshots.c.total_points_formula_id.nullable is True
    assert weekly_snapshots.c.card_compliance_formula_id.nullable is True
    assert weekly_snapshots.c.packs_formula_id.nullable is True
    assert weekly_snapshots.c.snapshot_json.nullable is False
    assert "season_weekly_snapshots_season_week_uq" in _constraint_names(
        "season_weekly_snapshots"
    )
    assert "season_weekly_snapshots_season_captured_idx" in {
        index.name for index in weekly_snapshots.indexes
    }

    assert final_snapshots.c.season_id.nullable is False
    assert final_snapshots.c.regular_season_finalized_at.nullable is True
    assert final_snapshots.c.playoffs_finalized_at.nullable is True
    assert final_snapshots.c.captured_at.nullable is False
    assert final_snapshots.c.captured_by_user_id.nullable is True
    assert final_snapshots.c.boundary_timezone.nullable is False
    assert final_snapshots.c.total_points_formula_id.nullable is True
    assert final_snapshots.c.card_compliance_formula_id.nullable is True
    assert final_snapshots.c.packs_formula_id.nullable is True
    assert final_snapshots.c.snapshot_json.nullable is False
    assert "season_final_snapshots_season_uq" in _constraint_names("season_final_snapshots")
    assert "season_final_snapshots_captured_idx" in {
        index.name for index in final_snapshots.indexes
    }


def test_schedule_tables_capture_draft_published_rounds_matches_and_byes() -> None:
    schedules = Base.metadata.tables["season_schedules"]
    schedule_participants = Base.metadata.tables["season_schedule_participants"]
    rounds = Base.metadata.tables["season_schedule_rounds"]
    matches = Base.metadata.tables["season_matches"]

    assert schedules.c.season_id.nullable is False
    assert schedules.c.kind.nullable is False
    assert schedules.c.status.nullable is False
    assert schedules.c.version.nullable is False
    assert schedules.c.published_at.nullable is True
    assert schedules.c.published_by_user_id.nullable is True
    assert schedules.c.replaced_at.nullable is True
    assert schedules.c.replaced_by_user_id.nullable is True
    assert schedules.c.metadata_json.nullable is False
    assert "season_schedules_version_ck" in _constraint_names("season_schedules")

    schedule_index_names = {index.name for index in schedules.indexes}
    assert {
        "season_schedules_season_status_idx",
        "season_schedules_active_draft_uq",
        "season_schedules_published_uq",
    }.issubset(schedule_index_names)

    assert schedule_participants.c.schedule_id.nullable is False
    assert schedule_participants.c.season_participant_id.nullable is False
    assert schedule_participants.c.user_id.nullable is False
    assert schedule_participants.c.display_order.nullable is False
    assert "season_schedule_participants_schedule_user_uq" in _constraint_names(
        "season_schedule_participants"
    )

    assert rounds.c.schedule_id.nullable is False
    assert rounds.c.round_number.nullable is False
    assert rounds.c.label.nullable is False
    assert rounds.c.round_start_date.nullable is True
    assert "season_schedule_rounds_round_number_ck" in _constraint_names(
        "season_schedule_rounds"
    )
    assert "season_schedule_rounds_schedule_round_uq" in _constraint_names(
        "season_schedule_rounds"
    )

    assert matches.c.season_id.nullable is False
    assert matches.c.schedule_id.nullable is False
    assert matches.c.round_id.nullable is False
    assert matches.c.status.nullable is False
    assert matches.c.is_bye.nullable is False
    assert matches.c.player_one_user_id.nullable is True
    assert matches.c.player_two_user_id.nullable is True
    assert matches.c.bye_user_id.nullable is True
    assert matches.c.result_activity_started_at.nullable is True
    assert matches.c.agreed_match_time_at.nullable is True
    # The agreed New York date; the time is optional (D-155).
    assert isinstance(matches.c.agreed_match_date.type, Date)
    assert matches.c.agreed_match_date.nullable is True
    assert "season_matches_pair_or_bye_ck" in _constraint_names("season_matches")

    match_index_names = {index.name for index in matches.indexes}
    assert {
        "season_matches_season_status_idx",
        "season_matches_schedule_round_idx",
        "season_matches_player_one_idx",
        "season_matches_player_two_idx",
        "season_matches_bye_user_idx",
    }.issubset(match_index_names)


def test_playoff_tables_capture_brackets_seeds_matches_and_finalization() -> None:
    brackets = Base.metadata.tables["season_playoff_brackets"]
    seeds = Base.metadata.tables["season_playoff_seeds"]
    playoff_matches = Base.metadata.tables["season_playoff_matches"]

    assert brackets.c.season_id.nullable is False
    assert brackets.c.schedule_id.nullable is False
    assert brackets.c.status.nullable is False
    assert brackets.c.size.nullable is False
    assert brackets.c.generated_at.nullable is False
    assert brackets.c.generated_by_user_id.nullable is False
    assert brackets.c.published_at.nullable is True
    assert brackets.c.finalized_at.nullable is True
    assert brackets.c.reopened_at.nullable is True
    assert brackets.c.champion_user_id.nullable is True
    assert brackets.c.metadata_json.nullable is False
    assert "season_playoff_brackets_size_ck" in _constraint_names("season_playoff_brackets")
    assert "season_playoff_brackets_season_uq" in _constraint_names("season_playoff_brackets")

    assert seeds.c.bracket_id.nullable is False
    assert seeds.c.seed_number.nullable is False
    assert seeds.c.season_participant_id.nullable is False
    assert seeds.c.user_id.nullable is False
    assert seeds.c.final_place.nullable is True
    assert seeds.c.final_label.nullable is True
    assert "season_playoff_seeds_bracket_seed_uq" in _constraint_names("season_playoff_seeds")
    assert "season_playoff_seeds_bracket_user_uq" in _constraint_names("season_playoff_seeds")

    assert playoff_matches.c.bracket_id.nullable is False
    assert playoff_matches.c.schedule_id.nullable is False
    assert playoff_matches.c.round_number.nullable is False
    assert playoff_matches.c.match_number.nullable is False
    assert playoff_matches.c.label.nullable is False
    assert playoff_matches.c.bracket_stage.nullable is False
    assert playoff_matches.c.match_id.nullable is True
    assert playoff_matches.c.player_one_user_id.nullable is True
    assert playoff_matches.c.player_two_user_id.nullable is True
    assert playoff_matches.c.winner_user_id.nullable is True
    assert playoff_matches.c.loser_user_id.nullable is True
    assert playoff_matches.c.winner_to_match_id.nullable is True
    assert playoff_matches.c.winner_to_slot.nullable is True
    assert playoff_matches.c.loser_to_match_id.nullable is True
    assert playoff_matches.c.loser_to_slot.nullable is True
    assert playoff_matches.c.winner_place.nullable is True
    assert playoff_matches.c.loser_place.nullable is True
    assert "season_playoff_matches_bracket_match_uq" in _constraint_names(
        "season_playoff_matches"
    )
    assert "season_playoff_matches_match_uq" in _constraint_names("season_playoff_matches")


def test_result_tables_capture_private_submissions_and_match_resolution() -> None:
    result_submissions = Base.metadata.tables["season_result_submissions"]
    match_results = Base.metadata.tables["season_match_results"]

    assert result_submissions.c.season_id.nullable is False
    assert result_submissions.c.schedule_id.nullable is False
    assert result_submissions.c.match_id.nullable is False
    assert result_submissions.c.user_id.nullable is False
    assert result_submissions.c.attempt_number.nullable is False
    assert result_submissions.c.kind.nullable is False
    # A dispute carries no score; the check constraint requires one on an entry or a confirm.
    assert result_submissions.c.winner_user_id.nullable is True
    assert result_submissions.c.player_one_game_wins.nullable is True
    assert result_submissions.c.player_two_game_wins.nullable is True
    assert result_submissions.c.note.nullable is True
    assert result_submissions.c.season_deck_id.nullable is True
    assert result_submissions.c.season_deck_name.nullable is True
    # A deck delete clears the link, never this copy of the deck's id (#511, D-149).
    assert result_submissions.c.recorded_season_deck_id.nullable is True
    assert not result_submissions.c.recorded_season_deck_id.foreign_keys
    assert result_submissions.c.submitted_at.nullable is False
    assert result_submissions.c.updated_at.nullable is False
    assert {
        "season_result_submissions_match_user_attempt_uq",
        "season_result_submissions_score_ck",
    }.issubset(_constraint_names("season_result_submissions"))

    submitted_deck_cards = Base.metadata.tables["season_result_submission_deck_cards"]
    assert submitted_deck_cards.c.season_id.nullable is False
    assert submitted_deck_cards.c.schedule_id.nullable is False
    assert submitted_deck_cards.c.match_id.nullable is False
    assert submitted_deck_cards.c.submission_id.nullable is False
    # Deleting a deck clears both result tables' links to it (#511).
    assert submitted_deck_cards.c.season_deck_id.nullable is True
    for deck_link in (result_submissions.c.season_deck_id, submitted_deck_cards.c.season_deck_id):
        assert [key.ondelete for key in deck_link.foreign_keys] == ["SET NULL"]
    assert submitted_deck_cards.c.card_printing_id.nullable is False
    assert submitted_deck_cards.c.card_name.nullable is False
    assert submitted_deck_cards.c.set_code.nullable is False
    assert submitted_deck_cards.c.collector_number.nullable is False

    submission_index_names = {index.name for index in result_submissions.indexes}
    assert {
        "season_result_submissions_match_attempt_idx",
        "season_result_submissions_user_idx",
    }.issubset(submission_index_names)

    assert match_results.c.season_id.nullable is False
    assert match_results.c.schedule_id.nullable is False
    assert match_results.c.match_id.nullable is False
    assert match_results.c.status.nullable is False
    assert match_results.c.attempt_number.nullable is False
    assert match_results.c.winner_user_id.nullable is True
    assert match_results.c.player_one_game_wins.nullable is True
    assert match_results.c.player_two_game_wins.nullable is True
    assert match_results.c.resolved_by_user_id.nullable is True
    assert match_results.c.resolved_at.nullable is True
    assert match_results.c.resolution_source.nullable is True
    assert "season_match_results_match_uq" in _constraint_names("season_match_results")

    result_index_names = {index.name for index in match_results.indexes}
    assert {
        "season_match_results_season_status_idx",
        "season_match_results_match_idx",
    }.issubset(result_index_names)


def test_playoff_bracket_size_check_allows_every_field_of_two_to_seventeen_players() -> None:
    size_checks = [
        constraint
        for constraint in Base.metadata.tables["season_playoff_brackets"].constraints
        if isinstance(constraint, CheckConstraint)
        and constraint.name == "season_playoff_brackets_size_ck"
    ]

    assert [str(check.sqltext) for check in size_checks] == ["size BETWEEN 2 AND 17"]
