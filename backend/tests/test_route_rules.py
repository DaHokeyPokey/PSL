"""Season write rules, checked on every write route of the app (#949).

Each rule has one hand-written table that names every write route (POST, PUT, PATCH, DELETE)
of the app the tests run, `create_app()` with the sandbox off, and its expected answer. The
walk test fails with "route not classified" for a route a table leaves out, so a new route is
classified once per rule before it can land. Expected answers are written by hand; none is
worked out with the app's own helpers.

- PERMISSION_KEYS: the account check each route runs, read from its dependencies.
- SIGNED_OUT and the same-origin test: every write route answers 401 signed out, but for the
  sign-in routes (D-284), and 403 `csrf_origin_forbidden` cross-origin with a session cookie,
  every route, with no exemptions. These rules hold for each walked route, so they need no row
  per route, only the written exceptions.
- SEASON_ARCHIVED: an archived season refuses every season write, 422 `season_archived`, or the
  route's own refusal (D-280), but for the written allow list (D-286). A refusal commits
  nothing, but for a written Audited row's FAILED audit row (AID-957).
- SEASON_ENDED: a completed or archived season refuses every Season Pool and Weekly Add write,
  during catch-up too, commissioner tools included (D-283); the same request saves while the
  season is active.
- SEASON_ROLE: no route opens on the season role alone (D-282). A season commissioner whose
  account lost the Commissioner role, and a player whose account lost the route's key, get 403.
  COMMISSIONER_READS holds the reads only a commissioner may make, and COMMISSIONER_STILL_READS
  what the season's commissioner with the Commissioner keys still reads of them (#902);
  EXPORT_KEYS checks each key a season deck export needs.
- PUBLISHED_FIELDS: a settings save can't empty a field publishing needs (AID-930).
- STALE_SAVES: a page saves from what it loaded after another save landed: 409, nothing written
  (#909, #951). VERSIONED_SAVES names each route whose body or query carries a version, as the
  walk finds them; the saves of shared data with no version yet are marked rows.

A row that fails on today's code is a strict expected failure naming its issue and the wrong
answer it gives today (`fails(..., today=...)`). Its xfail takes only that answer
(KnownDeviation): any other answer, or a refusal that saved something, fails for real, and the
fix that makes it pass fails the suite until it removes the mark.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import uuid
from collections.abc import Callable, Generator, Iterator, Mapping
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import Depends, FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core import security
from app.core.config import get_settings
from app.db.session import get_db_session
from app.main import app, create_app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth import rbac
from app.modules.auth.dependencies import (
    get_auth_rate_limiter,
    get_email_sender,
    require_admin_user,
    require_permission,
    require_verified_user,
)
from app.modules.auth.email import LocalEmailPreviewSender
from app.modules.auth.models import ModulePermission, Role, RolePermission, UserRole
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonParticipantRole,
    SeasonPlayoffBracket,
    SeasonPlayoffBracketStatus,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonResultSubmissionKind,
    SeasonRulesVersion,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.shared import season_invite_token_hash
from app.modules.vault.models import SeasonWeeklyAddReopening
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
    _season,
    _season_deck,
    _set_record,
    _user,
    _verified_context,
)
from tests.test_card_pool_api import (
    _POOL_WORLD_MODELS,
    _card_record,
    _participant,
    _pool_entry,
    _StoringSQLiteSession,
)

_WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

# --- Answers and failing rows -------------------------------------------------------------


@dataclass(frozen=True)
class Answer:
    status: int
    code: str | None = None  # the error code; None for an answer that isn't an error


_SAVED = Answer(200)
_CREATED = Answer(201)
_DELETED = Answer(204)


class KnownDeviation(Exception):
    """A marked row saw the wrong answer its issue documents: the only failure its xfail takes.
    Any other answer, or a refusal that saved something, fails the test for real."""


@dataclass(frozen=True)
class Fails:
    """A row that fails on today's code: the issue that fixes it, its expected value, and the
    wrong value it shows today."""

    reason: str
    expected: Any
    today: Any


def fails(reason: str, expected: Any, *, today: Any) -> Fails:
    return Fails(reason=reason, expected=expected, today=today)


@dataclass(frozen=True)
class Audited:
    """A refusal that commits one FAILED audit row of this action and nothing else."""

    answer: Answer
    action: str


@dataclass(frozen=True)
class Expires:
    """A refusal that stores the leftover invite as expired, its only commit (AID-965)."""

    answer: Answer


def _param(row_id: str, *values: object) -> Any:
    """A table row as a pytest param; a Fails value runs as a strict xfail naming its issue,
    taking only KnownDeviation, so the fix fails the suite until it removes the mark."""
    marks = [
        pytest.mark.xfail(strict=True, raises=KnownDeviation, reason=value.reason)
        for value in values
        if isinstance(value, Fails)
    ]
    return pytest.param(row_id, *values, id=row_id, marks=marks)


def _expected(row: object, seen: object) -> Any:
    """The row's expected value. A marked row that sees its documented wrong value raises
    KnownDeviation instead."""
    if isinstance(row, Fails):
        if seen == row.today:
            raise KnownDeviation(f"{row.reason}: {seen!r}")
        return row.expected
    return row


def _rows(table: Mapping[str, object]) -> list[Any]:
    return [_param(name, value) for name, value in table.items()]


# --- The walk ------------------------------------------------------------------------------


def _write_routes(app: FastAPI) -> dict[str, APIRoute]:
    routes = [
        route
        for route in app.routes
        if isinstance(route, APIRoute) and route.methods & _WRITE_METHODS
    ]
    by_name = {route.name: route for route in routes}
    assert len(by_name) == len(routes), "two write routes share a name"
    return by_name


def _method(route: APIRoute) -> str:
    [method] = route.methods & _WRITE_METHODS
    return method


def _dependency_calls(dependant: Dependant) -> Iterator[Callable[..., Any]]:
    for dependency in dependant.dependencies:
        if dependency.call is not None:
            yield dependency.call
        yield from _dependency_calls(dependency)


# The account check a route runs: its permission keys, or one of these.
ADMIN = "admin only"
VERIFIED = "a verified user, no permission key"
NO_CHECK = "no account check"
AccountCheck = tuple[str, ...] | str


def _account_check(route: APIRoute) -> AccountCheck:
    """What the route checks, read from its dependencies (require_permission's key)."""
    calls = list(_dependency_calls(route.dependant))
    keys = {
        inspect.getclosurevars(call).nonlocals["permission_key"]
        for call in calls
        if getattr(call, "__name__", None) == "_require_permission"
    }
    if keys:
        return tuple(sorted(keys))
    if require_admin_user in calls:
        return ADMIN
    if require_verified_user in calls:
        return VERIFIED
    return NO_CHECK


# --- The routes outside a season -------------------------------------------------------------

# Writes that act on no season: no season rule applies to them.
NOT_SEASON_WRITES = frozenset(
    {
        # Admin
        "create_rbac_role", "delete_rbac_role", "grant_rbac_role_permission",
        "revoke_rbac_role_permission", "grant_rbac_user_role", "revoke_rbac_user_role",
        "create_admin_account_invite", "delete_admin_account_invite",
        "grant_admin_member_role", "revoke_admin_member_role", "trigger_scryfall_sync",
        # Auth
        "register", "verify_email", "request_password_reset", "confirm_password_reset",
        "change_password", "login", "logout",
        # Profile decks, imports, Vault and profile
        "create_profile_deck", "reorder_profile_decks", "check_profile_deck_ownership",
        "copy_profile_deck", "save_profile_deck_cards", "update_profile_deck",
        "delete_profile_deck", "preview_text_import", "preview_file_import",
        "commit_profile_vault_import", "commit_profile_deck_import", "save_profile_vault",
        "update_profile", "upload_avatar", "remove_avatar",
        # A new season is a draft; it has no season rule to break yet.
        "create_season",
    }
)  # fmt: skip

# --- Rule: each route checks its permission key ----------------------------------------------

PERMISSION_KEYS: dict[str, AccountCheck | Fails] = {
    # Admin
    "create_rbac_role": ADMIN,
    "delete_rbac_role": ADMIN,
    "grant_rbac_role_permission": ADMIN,
    "revoke_rbac_role_permission": ADMIN,
    "grant_rbac_user_role": ADMIN,
    "revoke_rbac_user_role": ADMIN,
    "create_admin_account_invite": ADMIN,
    "delete_admin_account_invite": ADMIN,
    "grant_admin_member_role": ADMIN,
    "revoke_admin_member_role": ADMIN,
    "trigger_scryfall_sync": ADMIN,
    # Auth
    "register": NO_CHECK,
    "verify_email": NO_CHECK,
    "request_password_reset": NO_CHECK,
    "confirm_password_reset": NO_CHECK,
    "change_password": VERIFIED,
    "login": NO_CHECK,
    "logout": NO_CHECK,
    # Profile decks
    "create_profile_deck": ("profile_decks.write",),
    "reorder_profile_decks": ("profile_decks.write",),
    "check_profile_deck_ownership": ("profile_decks.write",),
    "copy_profile_deck": ("profile_decks.write",),
    "save_profile_deck_cards": ("profile_decks.write",),
    "update_profile_deck": ("profile_decks.write",),
    "delete_profile_deck": ("profile_decks.write",),
    # Imports
    "preview_text_import": VERIFIED,
    "preview_file_import": VERIFIED,
    "commit_profile_vault_import": ("profile_vault.write",),
    "commit_profile_deck_import": ("profile_decks.write",),
    # Vault and profile
    "save_profile_vault": ("profile_vault.write",),
    "update_profile": VERIFIED,
    "upload_avatar": VERIFIED,
    "remove_avatar": VERIFIED,
    # Seasons
    "create_season": ("season_settings.write",),
    "delete_draft_season": ("season_settings.write",),
    "lookup_season_invite": VERIFIED,
    "accept_season_invite": VERIFIED,
    "decline_season_invite": VERIFIED,
    "accept_current_user_season_invite": VERIFIED,
    "decline_current_user_season_invite": VERIFIED,
    "mark_notification_read": VERIFIED,
    "archive_notification": VERIFIED,
    # Season decks
    "create_season_deck": ("season_decks.write",),
    "reorder_season_decks": ("season_decks.write",),
    "check_season_deck_ownership": ("season_decks.write",),
    "save_season_deck_cards": ("season_decks.write",),
    "update_season_deck": ("season_decks.write",),
    "copy_season_deck": ("season_decks.write",),
    "export_season_deck": fails(
        "#931: creates a Profile Deck with only season_decks.write",
        ("profile_decks.write", "season_decks.write"),
        today=("season_decks.write",),
    ),
    "delete_season_deck": ("season_decks.write",),
    # Schedule
    "replace_draft_schedule": ("schedule.write",),
    "generate_draft_schedule": ("schedule.write",),
    "shuffle_draft_schedule": ("schedule.write",),
    "publish_schedule": ("schedule.write",),
    "edit_published_match": ("schedule.write",),
    "set_main_table_match": ("schedule.write",),
    # On purpose (AID-929): the match's two players set it, and players hold no schedule write.
    "set_agreed_match_time": ("schedule.read",),
    # Results
    "submit_match_result": ("results.write",),
    "edit_match_result": ("results.write",),
    "withdraw_match_result": ("results.write",),
    "confirm_match_result": ("results.write",),
    "dispute_match_result": ("results.write",),
    # A commissioner's: every member holds results.write (#902).
    "resolve_match_result": ("matches.write",),
    "reset_match_result": ("matches.write",),
    "forfeit_match": ("matches.write",),
    "cancel_match": ("matches.write",),
    # Playoffs
    "generate_playoff_bracket": ("playoffs.write",),
    "adjust_draft_playoff_seeds": ("playoffs.write",),
    "publish_playoff_bracket": ("playoffs.write",),
    "finalize_playoff_bracket": ("season_lifecycle.write",),
    "reopen_playoff_bracket": ("season_lifecycle.write",),
    # Settings and lifecycle
    "update_season_settings": ("season_settings.write",),
    "update_season_rules": ("season_settings.write",),
    "publish_season": ("season_lifecycle.write",),
    "archive_season": ("season_lifecycle.write",),
    "finish_catch_up": ("season_lifecycle.write",),
    "cancel_upcoming_season": ("season_lifecycle.write",),
    # Members
    "remove_season_participant": ("season_invites.write",),
    "send_season_invite": ("season_invites.write",),
    "cancel_season_invite": ("season_invites.write",),
    # Season Pool and Weekly Add
    "change_card_pool_finish": ("season_vault.write",),
    "upsert_weekly_submission": ("season_vault.write",),
    # A commissioner's tools: every player holds season_vault.write (D-291, #902).
    "update_card_pool_entry": ("season_settings.write",),
    "record_commissioner_weekly_adjustment": ("season_settings.write",),
    "reopen_weekly_add_week": ("season_settings.write",),
    "close_weekly_add_week": ("season_settings.write",),
}

# --- Rule: signed in and same origin (D-284) -------------------------------------------------

_SIGN_IN_REQUIRED = Answer(401, "unauthenticated")
# The written exceptions; every other write route answers _SIGN_IN_REQUIRED signed out. The
# sign-in routes answer the empty body itself: they asked for no session.
SIGNED_OUT: dict[str, Answer] = {
    "register": Answer(422, "validation_error"),
    "verify_email": Answer(422, "validation_error"),
    "request_password_reset": Answer(422, "validation_error"),
    "confirm_password_reset": Answer(422, "validation_error"),
    "login": Answer(422, "validation_error"),
    "logout": Answer(204),
}

# --- Rule: an archived season refuses season writes -------------------------------------------

_ARCHIVED = Answer(422, "season_archived")
_PLAYOFFS_ARCHIVED = Answer(422, "season_already_archived")  # the playoff routes' own (D-280)
_JOINING_CLOSED = Answer(409, "participation_window_closed")
# What an expired invite answers; a leftover invite expires once joining closes (#953).
_INVITE_EXPIRED = Answer(400, "invalid_or_expired_invite")

SEASON_ARCHIVED: dict[str, Answer | Fails | Audited | Expires] = {
    # Season decks (D-281: refused, #914); the allow list keeps the read-only ownership check
    # and the export, how a player keeps a deck after the season (D-286).
    "create_season_deck": _ARCHIVED,
    "reorder_season_decks": _ARCHIVED,
    "check_season_deck_ownership": Answer(200),
    # A refused card save keeps its FAILED deck.save audit row, its only commit (AID-957).
    "save_season_deck_cards": Audited(_ARCHIVED, "deck.save"),
    "update_season_deck": _ARCHIVED,
    "copy_season_deck": _ARCHIVED,
    "export_season_deck": Answer(201),
    "delete_season_deck": _ARCHIVED,
    # Schedule (D-281 for the draft schedule writes)
    "replace_draft_schedule": _ARCHIVED,
    "generate_draft_schedule": _ARCHIVED,
    "shuffle_draft_schedule": _ARCHIVED,
    "publish_schedule": _ARCHIVED,
    # Its own refusal (D-280): an archived season's rounds are all past.
    "edit_published_match": Answer(422, "published_match_edit_blocked"),
    "set_main_table_match": _ARCHIVED,
    "set_agreed_match_time": _ARCHIVED,
    # Results
    "submit_match_result": _ARCHIVED,
    "edit_match_result": _ARCHIVED,
    "withdraw_match_result": _ARCHIVED,
    "confirm_match_result": _ARCHIVED,
    "dispute_match_result": _ARCHIVED,
    "resolve_match_result": _ARCHIVED,
    "reset_match_result": _ARCHIVED,
    "forfeit_match": _ARCHIVED,
    "cancel_match": _ARCHIVED,
    # Playoffs
    "generate_playoff_bracket": _PLAYOFFS_ARCHIVED,
    "adjust_draft_playoff_seeds": _PLAYOFFS_ARCHIVED,
    "publish_playoff_bracket": _PLAYOFFS_ARCHIVED,
    "finalize_playoff_bracket": _PLAYOFFS_ARCHIVED,
    "reopen_playoff_bracket": _PLAYOFFS_ARCHIVED,
    # Settings and lifecycle: the lifecycle routes' own refusals (D-280)
    "update_season_settings": _ARCHIVED,
    "update_season_rules": _ARCHIVED,
    "publish_season": Answer(422, "season_already_published"),
    "archive_season": Answer(422, "season_archive_not_allowed"),
    "finish_catch_up": Answer(409, "season_not_in_catch_up"),
    "cancel_upcoming_season": Answer(422, "season_cancel_not_allowed"),
    "delete_draft_season": Answer(422, "season_draft_delete_not_allowed"),
    # Members
    "remove_season_participant": Answer(409, "participant_removal_window_closed"),
    "send_season_invite": _JOINING_CLOSED,
    # Invites end when joining closes (D-285): cancelling a leftover invite stores it as
    # expired and answers as for an expired one (AID-965).
    "cancel_season_invite": Expires(Answer(409, "invite_not_pending")),
    # Season Pool and Weekly Add
    "update_card_pool_entry": _ARCHIVED,
    "change_card_pool_finish": _ARCHIVED,
    "upsert_weekly_submission": Answer(422, "weekly_intake_window_closed"),
    "record_commissioner_weekly_adjustment": _ARCHIVED,
    "reopen_weekly_add_week": _ARCHIVED,
    "close_weekly_add_week": _ARCHIVED,
    # Invites and notifications: looking up an invite and a player's own notifications stay
    # allowed (D-286); accepting or declining a leftover invite is refused (D-285) and stores
    # it as expired (AID-965).
    "lookup_season_invite": Answer(200),
    "accept_season_invite": Expires(_JOINING_CLOSED),
    "decline_season_invite": Expires(_INVITE_EXPIRED),
    "accept_current_user_season_invite": Expires(_JOINING_CLOSED),
    "decline_current_user_season_invite": Expires(_INVITE_EXPIRED),
    "mark_notification_read": Answer(200),
    "archive_notification": Answer(200),
}

# --- Rule: an ended season refuses Season Pool and Weekly Add writes (D-283) ------------------


@dataclass(frozen=True)
class Ended:
    """The answer on a completed or archived season, outside catch-up and during it. The same
    request saves on an active season (`_ended_rows`), so only the ended status refuses it: the
    Weekly Add goes to A's reopened week 2, which no ordinary week lock closes."""

    outside_catch_up: Answer | Fails
    during_catch_up: Answer | Fails


_POOL_ENDED = Answer(422, "season_archived")
_INTAKE_CLOSED = Answer(422, "weekly_intake_window_closed")

SEASON_ENDED: dict[str, Ended] = {
    "update_card_pool_entry": Ended(_POOL_ENDED, _POOL_ENDED),
    "change_card_pool_finish": Ended(_POOL_ENDED, _POOL_ENDED),
    "upsert_weekly_submission": Ended(
        _INTAKE_CLOSED,
        fails("#919: a Weekly Add saves during catch-up", _INTAKE_CLOSED, today=_SAVED),
    ),
    "record_commissioner_weekly_adjustment": Ended(_POOL_ENDED, _POOL_ENDED),
    "reopen_weekly_add_week": Ended(_POOL_ENDED, _POOL_ENDED),
    "close_weekly_add_week": Ended(_POOL_ENDED, _POOL_ENDED),
}
NOT_POOL_WRITES = frozenset(
    {
        "create_season_deck", "reorder_season_decks", "check_season_deck_ownership",
        "save_season_deck_cards", "update_season_deck", "copy_season_deck",
        "export_season_deck", "delete_season_deck",
        "replace_draft_schedule", "generate_draft_schedule", "shuffle_draft_schedule",
        "publish_schedule", "edit_published_match", "set_main_table_match",
        "set_agreed_match_time",
        "submit_match_result", "edit_match_result", "withdraw_match_result",
        "confirm_match_result", "dispute_match_result", "resolve_match_result",
        "reset_match_result", "forfeit_match", "cancel_match",
        "generate_playoff_bracket", "adjust_draft_playoff_seeds", "publish_playoff_bracket",
        "finalize_playoff_bracket", "reopen_playoff_bracket",
        "update_season_settings", "update_season_rules", "publish_season", "archive_season",
        "finish_catch_up", "cancel_upcoming_season", "delete_draft_season",
        "remove_season_participant", "send_season_invite", "cancel_season_invite",
        "lookup_season_invite", "accept_season_invite", "decline_season_invite",
        "accept_current_user_season_invite", "decline_current_user_season_invite",
        "mark_notification_read", "archive_notification",
    }
)  # fmt: skip

# --- Rule: a season role also needs the account permission (D-282) ----------------------------

# The season role that opens a route. COMMISSIONER: the season's commissioner, whose account
# lost the Commissioner role (they keep only the member keys), gets _ROLE_REFUSED. PLAYER: the
# match's player or the deck's owner, whose account lost the route's key, gets _ROLE_REFUSED.
COMMISSIONER = "the season's commissioner"
PLAYER = "a player of the season"
_ROLE_REFUSED = Answer(403, "permission_required")

SEASON_ROLE: dict[str, str | Fails] = {
    # Season decks: each player's own.
    "create_season_deck": PLAYER,
    "reorder_season_decks": PLAYER,
    "check_season_deck_ownership": PLAYER,
    "save_season_deck_cards": PLAYER,
    "update_season_deck": PLAYER,
    "copy_season_deck": PLAYER,
    "export_season_deck": PLAYER,
    "delete_season_deck": PLAYER,
    # Schedule
    "replace_draft_schedule": COMMISSIONER,
    "generate_draft_schedule": COMMISSIONER,
    "shuffle_draft_schedule": COMMISSIONER,
    "publish_schedule": COMMISSIONER,
    "edit_published_match": COMMISSIONER,
    "set_main_table_match": COMMISSIONER,
    "set_agreed_match_time": PLAYER,
    # Results
    "submit_match_result": PLAYER,
    "edit_match_result": PLAYER,
    "withdraw_match_result": PLAYER,
    "confirm_match_result": PLAYER,
    "dispute_match_result": PLAYER,
    "resolve_match_result": COMMISSIONER,
    "reset_match_result": COMMISSIONER,
    "forfeit_match": COMMISSIONER,
    "cancel_match": COMMISSIONER,
    # Playoffs
    "generate_playoff_bracket": COMMISSIONER,
    "adjust_draft_playoff_seeds": COMMISSIONER,
    "publish_playoff_bracket": COMMISSIONER,
    "finalize_playoff_bracket": COMMISSIONER,
    "reopen_playoff_bracket": COMMISSIONER,
    # Settings and lifecycle
    "update_season_settings": COMMISSIONER,
    "update_season_rules": COMMISSIONER,
    "publish_season": COMMISSIONER,
    "archive_season": COMMISSIONER,
    "finish_catch_up": COMMISSIONER,
    "cancel_upcoming_season": COMMISSIONER,
    "delete_draft_season": COMMISSIONER,
    # Members
    "remove_season_participant": COMMISSIONER,
    "send_season_invite": COMMISSIONER,
    "cancel_season_invite": COMMISSIONER,
    # Season Pool and Weekly Add: a player's own pool, or a commissioner's tools
    "update_card_pool_entry": COMMISSIONER,
    "change_card_pool_finish": PLAYER,
    "upsert_weekly_submission": PLAYER,
    "record_commissioner_weekly_adjustment": COMMISSIONER,
    "reopen_weekly_add_week": COMMISSIONER,
    "close_weekly_add_week": COMMISSIONER,
}
# Opened by the invite or the notification itself, not by a season role.
NO_SEASON_ROLE = frozenset(
    {
        "lookup_season_invite", "accept_season_invite", "decline_season_invite",
        "accept_current_user_season_invite", "decline_current_user_season_invite",
        "mark_notification_read", "archive_notification",
    }
)  # fmt: skip


def _answer(response: httpx.Response) -> Answer:
    body = response.json() if response.content else None
    error = body.get("error") if isinstance(body, dict) else None
    return Answer(response.status_code, error["code"] if isinstance(error, dict) else None)


def _shows(summary: Callable[[Any], object]) -> Callable[[httpx.Response], object]:
    """For a 200 the part of its data the row compares; any other answer's Answer (AID-940)."""
    return lambda response: (
        summary(response.json()) if response.status_code == 200 else _answer(response)
    )


@dataclass(frozen=True)
class Read:
    """A read only a commissioner may make. A season commissioner whose account lost the
    Commissioner role gets `expected`, what a player of the season gets."""

    path: Callable[[SimpleNamespace], str]
    expected: object
    see: Callable[[httpx.Response], object] = _answer  # the part of the answer compared
    query: Mapping[str, str] | None = None
    # ACTIVE: mid-season. SCHEDULED or DRAFT: before the season, its schedule not published.
    status: SeasonStatus = SeasonStatus.ACTIVE
    published_bracket: bool = False


def _season_path(rest: str) -> Callable[[SimpleNamespace], str]:
    return lambda world: f"/seasons/{world.season.id}{rest}"


def _bracket_path(world: SimpleNamespace) -> str:
    return f"/seasons/{world.season.id}/playoffs/{world.bracket.id}"


def _season_name(season: Any) -> object:
    return season and season["name"]


_SEASON = "Season One"  # the _world season's name
_DECK = "Season Deck"  # A's season deck
_NO_DECK = Answer(404, "season_deck_not_found")
_NOT_A_COMMISSIONER = Answer(403, "season_permission_denied")
_RESULT_ACTIVITY = _shows(lambda body: body["playoff_bracket"]["result_activity_started"])

COMMISSIONER_READS: dict[str, Read] = {
    # Behind a commissioner key already.
    "get_create_season_defaults": Read(lambda world: "/seasons/defaults/create", _ROLE_REFUSED),
    "list_commissioner_draft_seasons": Read(lambda world: "/seasons/drafts", _ROLE_REFUSED),
    "search_season_invite_candidates": Read(
        _season_path("/invites/search"), _ROLE_REFUSED, query={"q": "stranger"}
    ),
    "validate_draft_schedule": Read(_season_path("/schedule/draft/validation"), _ROLE_REFUSED),
    "get_catch_up_status": Read(_season_path("/catch-up"), _ROLE_REFUSED),
    # Behind the season seat and the key of its area (D-292, #902).
    "list_weekly_add_reopenings": Read(
        _season_path("/card-pool/weekly-reopenings"),
        _ROLE_REFUSED,
        _shows(
            lambda body: [
                (row["owner"]["username"], row["week_number"])
                for row in body["weekly_reopenings"]["reopenings"]
            ]
        ),
    ),
    "get_commissioner_season_focus": Read(
        lambda world: "/seasons/commissioner-focus",
        ("none", None),
        _shows(lambda body: (body["focus"], _season_name(body["season"]))),
    ),
    "get_commissioner_dashboard": Read(
        lambda world: "/seasons/commissioner/dashboard",
        ("none", None, None, [], []),
        _shows(
            lambda body: (
                body["focus"],
                _season_name(body["season"]),
                body["current_week_label"],
                [member["user"]["username"] for member in body["members"]],
                body["seasons_needing_action"],
            )
        ),
    ),
    "list_commissioner_upcoming_seasons": Read(
        lambda world: "/seasons/commissioner/upcoming",
        [],
        _shows(lambda body: [item["name"] for item in body["items"]]),
        status=SeasonStatus.SCHEDULED,
    ),
    "list_season_participants (management)": Read(
        _season_path("/participants"),
        ({"can_invite_users": False, "can_remove_participants": False}, [], [[], [], []]),
        _shows(
            lambda body: (
                body["capabilities"],
                [invite["invitee"]["username"] for invite in body["pending_invites"]],
                [row["available_actions"] for row in body["items"]],
            )
        ),
        status=SeasonStatus.SCHEDULED,
    ),
    "list_season_decks (another player's)": Read(
        lambda world: f"/seasons/{world.season.id}/decks/{world.users['a'].id}",
        _NO_DECK,
        _shows(lambda body: [deck["name"] for deck in body["decks"]]),
    ),
    "get_season_deck (another player's)": Read(
        lambda world: f"/seasons/{world.season.id}/decks/{world.users['a'].id}/{world.deck.id}",
        _NO_DECK,
        _shows(lambda body: body["deck"]["name"]),
    ),
    "get_schedule (draft view)": Read(
        _season_path("/schedule"),
        Answer(403, "schedule_permission_denied"),
        _shows(
            lambda body: (
                body["schedule"]["status"],
                [round_["round_number"] for round_ in body["schedule"]["rounds"]],
            )
        ),
        query={"view": "draft"},
    ),
    "get_playoff_bracket_by_id (draft)": Read(
        _bracket_path,
        Answer(404, "playoff_not_published"),
        _shows(lambda body: (body["playoff_bracket"]["status"], body["playoff_bracket"]["size"])),
    ),
    "get_playoff_bracket (result_activity_started)": Read(
        _season_path("/playoffs"), None, _RESULT_ACTIVITY, published_bracket=True
    ),
    "get_playoff_bracket_by_id (result_activity_started)": Read(
        _bracket_path, None, _RESULT_ACTIVITY, published_bracket=True
    ),
    "list_season_rules_versions": Read(
        _season_path("/rules/versions"),
        _NOT_A_COMMISSIONER,
        _shows(lambda body: [item["created_by_name"] for item in body["items"]]),
    ),
    "get_season_rules_version": Read(
        lambda world: f"/seasons/{world.season.id}/rules/versions/{world.rules_version.id}",
        _NOT_A_COMMISSIONER,
        _shows(lambda body: body["rules_text"]),
    ),
    "list_season_rules_copy_sources": Read(
        lambda world: "/seasons/rules/copy-sources",
        [],
        _shows(lambda body: [item["name"] for item in body["items"]]),
    ),
    "get_season (draft)": Read(
        lambda world: f"/seasons/{world.season.id}",
        Answer(404, "season_not_found"),
        _shows(lambda body: (body["season"]["name"], body["season"]["status"])),
        status=SeasonStatus.DRAFT,
    ),
    # The players' time zones on a match the commissioner isn't playing: like the other manager
    # fields of the result read, they need matches.write (AID-950). test_results_services.py
    # checks the pending entries and the dispute decks, which SQLite's naive times can't reach.
    "get_match_result (the players' time zones)": Read(
        lambda world: f"/seasons/{world.season.id}/matches/{world.match.id}/result",
        None,
        _shows(lambda body: body["player_one"]["time_zone"]),
    ),
}
# The control for the rows #902 gated: what the season's commissioner, with the Commissioner
# keys, still reads.
COMMISSIONER_STILL_READS: dict[str, object] = {
    "list_weekly_add_reopenings": [("a", 2)],
    "get_commissioner_season_focus": ("current", _SEASON),
    "get_commissioner_dashboard": ("current", _SEASON, "Week 1", ["a", "b"], []),
    "list_commissioner_upcoming_seasons": [_SEASON],
    "list_season_participants (management)": (
        {"can_invite_users": True, "can_remove_participants": True},
        ["x"],
        [["remove"], ["remove"], []],
    ),
    "list_season_decks (another player's)": [_DECK],
    "get_season_deck (another player's)": _DECK,
    "get_schedule (draft view)": ("draft", [1]),
    "get_playoff_bracket_by_id (draft)": ("draft", 2),
    "get_playoff_bracket (result_activity_started)": False,
    "get_playoff_bracket_by_id (result_activity_started)": False,
    "list_season_rules_versions": ["Player"],
    "get_season_rules_version": "Bring sleeves.",
    "list_season_rules_copy_sources": [_SEASON],
    "get_season (draft)": (_SEASON, "draft"),
    "get_match_result (the players' time zones)": "America/Chicago",
}

# --- Rule: a published season keeps the fields publishing needs (AID-930) --------------------

_DATE_REQUIRED = Answer(422, "season_date_required")
PUBLISHED_FIELD_WRITES = frozenset({"update_season_settings"})
# Each field publishing needs, with the change that would empty it (pack counts: break it).
PUBLISHED_FIELDS: dict[str, tuple[dict[str, object], Answer | Fails]] = {
    "name": ({"name": ""}, Answer(422, "validation_error")),
    "selected set": ({"selected_set_id": None}, Answer(422, "selected_set_locked")),
    "season start date": (
        {"season_start_date": None},
        fails("#911: a settings save empties the season start date", _DATE_REQUIRED, today=_SAVED),
    ),
    "regular season end date": (
        {"season_end_date": None},
        fails(
            "#911: a settings save empties the regular season end date",
            _DATE_REQUIRED,
            today=_SAVED,
        ),
    ),
    "playoff start date": (
        {"playoff_start_date": None},
        fails("#911: a settings save empties the playoff start date", _DATE_REQUIRED, today=_SAVED),
    ),
    "playoff end date": (
        {"playoff_end_date": None},
        fails("#911: a settings save empties the playoff end date", _DATE_REQUIRED, today=_SAVED),
    ),
    "playoff slots": ({"playoff_slots": 0}, Answer(422, "invalid_playoff_slots")),
    "more initial packs than season packs": (
        {"initial_pack_count": 16},
        Answer(422, "validation_error"),
    ),
    "secondary packs without a secondary set": (
        {"secondary_season_pack_count": 1},
        Answer(422, "validation_error"),
    ),
}
SAVES_NO_PUBLISH_FIELD = frozenset(
    {
        "create_season_deck", "reorder_season_decks", "check_season_deck_ownership",
        "save_season_deck_cards", "update_season_deck", "copy_season_deck",
        "export_season_deck", "delete_season_deck",
        "replace_draft_schedule", "generate_draft_schedule", "shuffle_draft_schedule",
        "publish_schedule", "edit_published_match", "set_main_table_match",
        "set_agreed_match_time",
        "submit_match_result", "edit_match_result", "withdraw_match_result",
        "confirm_match_result", "dispute_match_result", "resolve_match_result",
        "reset_match_result", "forfeit_match", "cancel_match",
        "generate_playoff_bracket", "adjust_draft_playoff_seeds", "publish_playoff_bracket",
        "finalize_playoff_bracket", "reopen_playoff_bracket",
        "update_season_rules", "publish_season", "archive_season", "finish_catch_up",
        "cancel_upcoming_season", "delete_draft_season",
        "remove_season_participant", "send_season_invite", "cancel_season_invite",
        "update_card_pool_entry", "change_card_pool_finish", "upsert_weekly_submission",
        "record_commissioner_weekly_adjustment", "reopen_weekly_add_week",
        "close_weekly_add_week",
        "lookup_season_invite", "accept_season_invite", "decline_season_invite",
        "accept_current_user_season_invite", "decline_current_user_season_invite",
        "mark_notification_read", "archive_notification",
    }
)  # fmt: skip

# --- Classification ------------------------------------------------------------------------


def _classifications() -> dict[str, list[frozenset[str]]]:
    """Each rule's table, with the hand-written groups it leaves to no row."""
    return {
        "PERMISSION_KEYS": [frozenset(PERMISSION_KEYS)],
        "SEASON_ARCHIVED": [frozenset(SEASON_ARCHIVED), NOT_SEASON_WRITES],
        "SEASON_ENDED": [frozenset(SEASON_ENDED), NOT_POOL_WRITES, NOT_SEASON_WRITES],
        "SEASON_ROLE": [frozenset(SEASON_ROLE), NO_SEASON_ROLE, NOT_SEASON_WRITES],
        "PUBLISHED_FIELDS": [PUBLISHED_FIELD_WRITES, SAVES_NO_PUBLISH_FIELD, NOT_SEASON_WRITES],
    }


def _table_problems(app: FastAPI) -> dict[str, dict[str, list[str]]]:
    walked = set(_write_routes(app))
    problems: dict[str, dict[str, list[str]]] = {}
    for table, groups in _classifications().items():
        named = [name for group in groups for name in group]
        found = {
            "route not classified": sorted(walked - set(named)),
            "route classified twice": sorted({name for name in named if named.count(name) > 1}),
            "no such write route": sorted(set(named) - walked),
        }
        if any(found.values()):
            problems[table] = {kind: names for kind, names in found.items() if names}
    return problems


def _assert_every_write_route_is_classified(app: FastAPI) -> None:
    problems = _table_problems(app)
    assert not problems, f"{problems}"


# --- The season the season rules run on -----------------------------------------------------

_T0 = datetime(2026, 5, 25, 12, 0, tzinfo=UTC)
_TOKEN = "season-invite-token-949"
_ENTRY_VERSION = _T0.isoformat()  # the entered result's updated_at
# The season runs Jun 1 - Aug 31 and its playoffs Sep 7 - 14 (`_season`).
_BEFORE_THE_SEASON = datetime(2026, 5, 20, 16, 0, tzinfo=UTC)
_MID_SEASON = datetime(2026, 6, 20, 16, 0, tzinfo=UTC)  # A's Pre-Week 1 is locked
_IN_WEEK_ONE = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)  # A's entry is still open to answers
_AFTER_THE_SEASON = datetime(2026, 10, 1, 16, 0, tzinfo=UTC)  # a season archives after this
# The RBAC tables: a manager notice reads each commissioner seat holder's keys (#902).
_MODELS = (
    *_POOL_WORLD_MODELS,
    SeasonResultSubmissionDeckCard,
    Role,
    UserRole,
    ModulePermission,
    RolePermission,
)

_MEMBER_KEYS = frozenset(rbac.MEMBER_BASELINE_PERMISSIONS)
_COMMISSIONER_KEYS = _MEMBER_KEYS | rbac.COMMISSIONER_BASELINE_PERMISSIONS


def _world(
    status: SeasonStatus,
    *,
    catch_up: bool = False,
    schedule_published: bool = True,
) -> SimpleNamespace:
    """Boss runs the season without playing, A and B play, X holds a pending invite, and
    Stranger is not in it. A saved a time zone, and owns a season deck, a Season Pool card, a
    notification and a reopened week 2.

    The published regular schedule has two round 1 matches between A and B: `match`, agreed for
    Jun 2 with no result, and `entered`, whose result A entered for B to answer. A draft
    schedule and a draft playoff bracket of A and B wait beside it. With schedule_published
    False the season never published one: its regular schedule is a draft holding `match` alone,
    as for a season whose invites are still pending.
    """
    set_record = _set_record()
    # The SQLite test tables store Numeric as TEXT, which can't read a Decimal back.
    card = _card_record(set_record.id, cmc=None)
    users = {
        name: _user(username=name, email=f"{name}@example.com")
        for name in ("boss", "a", "b", "x", "stranger")
    }
    users["a"].timezone = "America/Chicago"
    season = _season(
        set_record.id,
        users["boss"].id,
        status=status,
        catch_up=catch_up,
        include_commissioner_as_member=False,
    )
    participants = {
        "boss": _participant(
            season_id=season.id,
            user_id=users["boss"].id,
            role=SeasonParticipantRole.COMMISSIONER,
        ),
        "a": _participant(season_id=season.id, user_id=users["a"].id),
        "b": _participant(season_id=season.id, user_id=users["b"].id),
    }

    def schedule(kind: SeasonScheduleKind, published: bool) -> SeasonSchedule:
        return SeasonSchedule(
            id=uuid.uuid4(),
            season_id=season.id,
            kind=kind,
            status=SeasonScheduleStatus.PUBLISHED if published else SeasonScheduleStatus.DRAFT,
        )

    def round_one(of: SeasonSchedule) -> SeasonScheduleRound:
        return SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=of.id,
            round_number=1,
            label="Week 1",
            round_start_date=season.season_start_date,
        )

    def a_meets_b(of: SeasonScheduleRound, *, agreed_on: date | None = None) -> SeasonMatch:
        return SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=of.schedule_id,
            round_id=of.id,
            is_bye=False,
            player_one_user_id=users["a"].id,
            player_two_user_id=users["b"].id,
            agreed_match_date=agreed_on,
        )

    regular = schedule(SeasonScheduleKind.REGULAR_SEASON, schedule_published)
    regular_round = round_one(regular)
    match = a_meets_b(regular_round, agreed_on=date(2026, 6, 2))
    schedules, rounds, matches, rows = [regular], [regular_round], [match], []
    entered = None
    if schedule_published:
        draft = schedule(SeasonScheduleKind.REGULAR_SEASON, False)
        draft_round = round_one(draft)
        entered = a_meets_b(regular_round)
        schedules.append(draft)
        rounds.append(draft_round)
        matches += [entered, a_meets_b(draft_round)]
        rows += [
            SeasonMatchResult(
                season_id=season.id,
                schedule_id=regular.id,
                match_id=entered.id,
                status=SeasonMatchResultStatus.PENDING,
                attempt_number=1,
                resolved_at=_T0,
                updated_at=_T0,
            ),
            SeasonResultSubmission(
                season_id=season.id,
                schedule_id=regular.id,
                match_id=entered.id,
                user_id=users["a"].id,
                attempt_number=1,
                kind=SeasonResultSubmissionKind.ENTRY,
                winner_user_id=users["a"].id,
                player_one_game_wins=2,
                player_two_game_wins=1,
                submitted_at=_T0,
                updated_at=_T0,
            ),
        ]
    playoff = schedule(SeasonScheduleKind.PLAYOFF, False)
    bracket = SeasonPlayoffBracket(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=playoff.id,
        status=SeasonPlayoffBracketStatus.DRAFT,
        size=2,
        generated_at=_T0,
        generated_by_user_id=users["boss"].id,
        metadata_json={},
        created_at=_T0,
        updated_at=_T0,
    )
    seeds = [
        SeasonPlayoffSeed(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            seed_number=seed_number,
            season_participant_id=participants[name].id,
            user_id=users[name].id,
            created_at=_T0,
            updated_at=_T0,
        )
        for seed_number, name in ((1, "a"), (2, "b"))
    ]
    schedule_players = [
        SeasonScheduleParticipant(
            id=uuid.uuid4(),
            schedule_id=of.id,
            season_participant_id=participants[name].id,
            user_id=users[name].id,
            display_order=order,
            created_at=_T0,
        )
        for of in schedules
        for order, name in ((1, "a"), (2, "b"))
    ]
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=users["x"].id,
        invited_by_user_id=users["boss"].id,
        token_hash=season_invite_token_hash(_TOKEN),
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2027, 6, 1, tzinfo=UTC),
        sent_at=_T0,
        created_at=_T0,
        updated_at=_T0,
    )
    notification = Notification(
        id=uuid.uuid4(),
        user_id=users["a"].id,
        season_id=season.id,
        type=NotificationType.SYSTEM,
        status=NotificationStatus.UNREAD,
        title="Season note",
        metadata_json={},
        created_at=_T0,
    )
    deck = _season_deck(season_id=season.id, user_id=users["a"].id)
    reopened_week = SeasonWeeklyAddReopening(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=users["a"].id,
        week_number=2,
        reopened_by_user_id=users["boss"].id,
        reopened_at=_T0,
    )
    rules_version = SeasonRulesVersion(
        id=uuid.uuid4(),
        season_id=season.id,
        rules_text="Bring sleeves.",
        created_by_user_id=users["boss"].id,
        created_at=_T0,
    )
    # Kept loaded after commits: SQLite reads timestamps back without their time zone.
    session = Session(_cancel_cleanup_engine(), expire_on_commit=False)
    _create_cancel_cleanup_sqlite_tables(session, models=_MODELS)
    # The models declare no relationship(), so each layer is flushed before rows that use it.
    layers: list[list[object]] = [
        [*users.values(), set_record],
        [season, card],
        [*participants.values(), *schedules, playoff],
        [*rounds, bracket, invite, notification, deck, reopened_week, *schedule_players],
        [rules_version],
        [*matches, *seeds],
        [_pool_entry(season_id=season.id, user_id=users["a"].id, card_printing_id=card.id)],
        [*rows],
    ]
    for layer in layers:
        session.add_all(layer)
        session.flush()
    session.commit()
    return SimpleNamespace(
        db=SQLiteSeasonSession(session),
        season=season,
        users=users,
        ids={name: str(user.id) for name, user in users.items()},
        card_id=str(card.id),
        match=match,
        entered=entered,
        # Held, so later reads find them loaded: SQLite reads their times back naive (#951).
        entered_rows=rows,
        bracket=bracket,
        invite=invite,
        notification=notification,
        deck=deck,
        rules_version=rules_version,
    )


# --- How each season write is sent ---------------------------------------------------------


@dataclass(frozen=True)
class SeasonRequest:
    """How a season write is sent to the _world: the user who sends it (a commissioner
    request comes from Boss), its body and query, and its path's match and week."""

    actor: str
    body: Callable[[SimpleNamespace], object] | None = None
    query: Callable[[SimpleNamespace], dict[str, str]] | None = None
    match: str = "match"  # or "entered", the match with A's entered result
    week_number: int = 1
    schedule_published: bool = True  # False: the _world that never published a schedule


def _a_wins(world: SimpleNamespace) -> dict[str, object]:
    return {"winner_user_id": world.ids["a"], "player_one_game_wins": 2, "player_two_game_wins": 0}


def _settings(world: SimpleNamespace, **changes: object) -> dict[str, object]:
    """The season's whole settings form, as the settings page saves it, with the changes."""
    season = world.season
    return {
        "name": season.name,
        "selected_set_id": str(season.selected_set_id),
        "secondary_selected_set_id": None,
        "additional_selected_set_ids": [],
        "season_start_date": season.season_start_date.isoformat(),
        "week_start_day": season.week_start_day.value,
        "business_timezone": season.business_timezone,
        "season_end_date": season.season_end_date.isoformat(),
        "playoff_start_date": season.playoff_start_date.isoformat(),
        "playoff_end_date": season.playoff_end_date.isoformat(),
        "playoff_slots": season.playoff_slots,
        "participant_limit": season.participant_limit,
        "include_commissioner_as_member": season.include_commissioner_as_member,
        "deck_minimum_size": season.deck_minimum_size,
        "initial_pack_count": season.initial_pack_count,
        "season_pack_count": season.season_pack_count,
        "secondary_season_pack_count": 0,
        "max_copies_per_card": None,
        # The version the page loaded the season at (#909).
        "settings_version": season.updated_at.isoformat(),
        **changes,
    }


def _a_card(world: SimpleNamespace) -> dict[str, object]:
    return {"owner_user_id": world.ids["a"], "card_printing_id": world.card_id}


def _the_token(world: SimpleNamespace) -> dict[str, object]:
    return {"token": _TOKEN}


REQUESTS: dict[str, SeasonRequest] = {
    # Season decks: A's own.
    "create_season_deck": SeasonRequest("a", lambda world: {"name": "New deck"}),
    "reorder_season_decks": SeasonRequest("a", lambda world: {"deck_ids": [str(world.deck.id)]}),
    "check_season_deck_ownership": SeasonRequest("a", lambda world: {"cards": []}),
    "save_season_deck_cards": SeasonRequest("a", lambda world: {"cards": []}),
    "update_season_deck": SeasonRequest("a", lambda world: {"name": "Renamed deck"}),
    "copy_season_deck": SeasonRequest("a"),
    "export_season_deck": SeasonRequest("a"),
    "delete_season_deck": SeasonRequest("a"),
    # Schedule
    "replace_draft_schedule": SeasonRequest(
        "boss",
        lambda world: {
            "replace_existing": True,
            "matches": [
                {
                    "round_number": 1,
                    "player_one_user_id": world.ids["a"],
                    "player_two_user_id": world.ids["b"],
                }
            ],
            "byes": [],
        },
    ),
    "generate_draft_schedule": SeasonRequest("boss", lambda world: {"replace_existing": True}),
    "shuffle_draft_schedule": SeasonRequest("boss", lambda world: {"replace_existing": True}),
    "publish_schedule": SeasonRequest("boss", schedule_published=False),
    "edit_published_match": SeasonRequest(
        "boss",
        lambda world: {
            "round_number": 1,
            "player_one_user_id": world.ids["b"],
            "player_two_user_id": world.ids["a"],
        },
    ),
    "set_main_table_match": SeasonRequest("boss", lambda world: {"is_main_table": True}),
    "set_agreed_match_time": SeasonRequest(
        "a", lambda world: {"agreed_match_date": "2026-06-04", "agreed_match_time_at": None}
    ),
    # Results
    "submit_match_result": SeasonRequest("a", _a_wins),
    "edit_match_result": SeasonRequest(
        "a",
        lambda world: {**_a_wins(world), "entry_version": _ENTRY_VERSION},
        match="entered",
    ),
    "withdraw_match_result": SeasonRequest(
        "a",
        query=lambda world: {"entry_version": _ENTRY_VERSION},
        match="entered",
    ),
    "confirm_match_result": SeasonRequest(
        "b", lambda world: {"entry_version": _ENTRY_VERSION}, match="entered"
    ),
    "dispute_match_result": SeasonRequest(
        "b", lambda world: {"entry_version": _ENTRY_VERSION}, match="entered"
    ),
    "resolve_match_result": SeasonRequest("boss", _a_wins, match="entered"),
    "reset_match_result": SeasonRequest("boss", match="entered"),
    "forfeit_match": SeasonRequest("boss", lambda world: {"winner_user_id": world.ids["a"]}),
    "cancel_match": SeasonRequest("boss"),
    # Playoffs
    "generate_playoff_bracket": SeasonRequest("boss", lambda world: {}),
    "adjust_draft_playoff_seeds": SeasonRequest(
        "boss", lambda world: {"seed_user_ids": [world.ids["b"], world.ids["a"]]}
    ),
    "publish_playoff_bracket": SeasonRequest("boss"),
    "finalize_playoff_bracket": SeasonRequest("boss"),
    "reopen_playoff_bracket": SeasonRequest("boss"),
    # Settings and lifecycle
    "update_season_settings": SeasonRequest(
        "boss", lambda world: _settings(world, name="Renamed season")
    ),
    "update_season_rules": SeasonRequest("boss", lambda world: {"rules_text": "New rules"}),
    "publish_season": SeasonRequest("boss"),
    "archive_season": SeasonRequest("boss"),
    "finish_catch_up": SeasonRequest("boss"),
    "cancel_upcoming_season": SeasonRequest("boss"),
    "delete_draft_season": SeasonRequest("boss"),
    # Members: the participant removed is A.
    "remove_season_participant": SeasonRequest("boss"),
    "send_season_invite": SeasonRequest(
        "boss", lambda world: {"invitee_user_id": world.ids["stranger"]}
    ),
    "cancel_season_invite": SeasonRequest("boss", schedule_published=False),
    # Season Pool and Weekly Add: A's.
    "update_card_pool_entry": SeasonRequest(
        "boss", lambda world: {**_a_card(world), "finish": "nonfoil", "quantity": 3}
    ),
    "change_card_pool_finish": SeasonRequest(
        "a",
        lambda world: {
            "card_printing_id": world.card_id,
            "from_finish": "nonfoil",
            "to_finish": "foil",
            "quantity": 1,
        },
    ),
    # A's reopened week 2: no ordinary week lock closes it at any clock (#871).
    "upsert_weekly_submission": SeasonRequest("a", lambda world: {"items": [], "week_number": 2}),
    "record_commissioner_weekly_adjustment": SeasonRequest(
        "boss",
        lambda world: {
            **_a_card(world),
            "week_number": 1,
            "finish": "nonfoil",
            "quantity_delta": 1,
        },
    ),
    "reopen_weekly_add_week": SeasonRequest(
        "boss", lambda world: {"owner_user_id": world.ids["a"], "week_number": 1}
    ),
    "close_weekly_add_week": SeasonRequest("boss", week_number=2),
    # Invites: X's leftover invite, from a season that never published a schedule (D-285).
    "lookup_season_invite": SeasonRequest("x", _the_token, schedule_published=False),
    "accept_season_invite": SeasonRequest("x", _the_token, schedule_published=False),
    "decline_season_invite": SeasonRequest("x", _the_token, schedule_published=False),
    "accept_current_user_season_invite": SeasonRequest("x", schedule_published=False),
    "decline_current_user_season_invite": SeasonRequest("x", schedule_published=False),
    # Notifications: A's own.
    "mark_notification_read": SeasonRequest("a"),
    "archive_notification": SeasonRequest("a"),
}

_ROUTES = _write_routes(app)
_API = get_settings().api_v1_prefix


def _season_url(world: SimpleNamespace, name: str) -> str:
    request = REQUESTS[name]
    match = world.entered if request.match == "entered" else world.match
    return _ROUTES[name].path.format(
        season_id=world.season.id,
        match_id=match.id,
        deck_id=world.deck.id,
        invite_id=world.invite.id,
        notification_id=world.notification.id,
        participant_user_id=world.users["a"].id,
        owner_user_id=world.users["a"].id,
        week_number=request.week_number,
    )


def _send_as(
    world: SimpleNamespace,
    actor: str,
    permissions: frozenset[str],
    method: str,
    url: str,
    *,
    body: object = None,
    query: Mapping[str, str] | None = None,
) -> httpx.Response:
    context = _verified_context(user=world.users[actor], permissions=tuple(sorted(permissions)))
    app.dependency_overrides[get_db_session] = lambda: world.db
    app.dependency_overrides[require_verified_user] = lambda: context
    # The app's sender follows the settings, which other tests change.
    app.dependency_overrides[get_email_sender] = LocalEmailPreviewSender

    async def send() -> httpx.Response:
        # SQLite stays in one thread, so no TestClient, which runs the app in another.
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            return await client.request(method, url, json=body, params=query)

    return asyncio.run(send())


def _send(
    world: SimpleNamespace,
    name: str,
    *,
    actor: str | None = None,
    permissions: frozenset[str] | None = None,
    body: object = None,
) -> httpx.Response:
    """Sends REQUESTS[name], by its actor with their keys unless told otherwise."""
    request = REQUESTS[name]
    sender = actor or request.actor
    keys = _COMMISSIONER_KEYS if sender == "boss" else _MEMBER_KEYS
    return _send_as(
        world,
        sender,
        keys if permissions is None else permissions,
        _method(_ROUTES[name]),
        _season_url(world, name),
        body=body if body is not None else (request.body(world) if request.body else None),
        query=request.query(world) if request.query else None,
    )


def _assert_answer(
    world: SimpleNamespace,
    response: httpx.Response,
    expected: Answer | Fails | Audited | Expires,
) -> None:
    answer = _answer(response)
    if isinstance(expected, Expires):
        assert answer == expected.answer, response.text
        assert world.db.added == [], world.db.added
        assert world.db.commit_count == 1, "a refused write saved more than the invite's expiry"
        assert world.invite.status is SeasonInviteStatus.EXPIRED
        return
    if isinstance(expected, Audited):
        assert answer == expected.answer, response.text
        written = [
            (type(row), getattr(row, "action", None), getattr(row, "outcome", None))
            for row in world.db.added
        ]
        assert written == [(AuditLog, expected.action, AuditOutcome.FAILED)], written
        assert world.db.commit_count == 1, "a refused write saved more than its audit row"
        return
    assert answer == _expected(expected, answer), response.text
    if answer.status >= 400:
        assert world.db.commit_count == 0, "a refused write saved something"


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


def _freeze_clock(monkeypatch: pytest.MonkeyPatch, now: datetime) -> None:
    monkeypatch.setattr(security, "real_utc_now", lambda: now)


# --- The walk's tests ----------------------------------------------------------------------


def test_every_write_route_is_classified_in_every_table() -> None:
    _assert_every_write_route_is_classified(app)
    # Every season write has a request to send.
    assert set(REQUESTS) == set(SEASON_ARCHIVED)


def test_a_new_write_route_fails_the_walk_as_not_classified() -> None:
    copy = create_app()

    async def write_season_notes(season_id: uuid.UUID) -> None:
        del season_id

    copy.add_api_route(
        "/api/v1/seasons/{season_id}/notes",
        write_season_notes,
        methods=["POST"],
        dependencies=[Depends(require_permission("results.write"))],
    )

    rule_tables = (
        "PERMISSION_KEYS",
        "SEASON_ARCHIVED",
        "SEASON_ENDED",
        "SEASON_ROLE",
        "PUBLISHED_FIELDS",
    )
    assert _table_problems(copy) == {
        table: {"route not classified": ["write_season_notes"]} for table in rule_tables
    }
    with pytest.raises(AssertionError, match="route not classified"):
        _assert_every_write_route_is_classified(copy)


def test_a_marked_row_takes_only_its_documented_wrong_answer() -> None:
    row = fails("#914: creates a season deck", _ARCHIVED, today=_CREATED)
    [mark] = _param("row", row).marks
    assert mark.kwargs == {"strict": True, "raises": KnownDeviation, "reason": row.reason}
    assert not issubclass(KnownDeviation, AssertionError)

    def check(status: int, code: str | None, *, commits: int) -> None:
        world = SimpleNamespace(db=SimpleNamespace(commit_count=commits))
        body = {"error": {"code": code}} if code else {"deck": {}}
        _assert_answer(world, httpx.Response(status, json=body), row)

    # Today's wrong answer: the only failure the row's xfail takes.
    with pytest.raises(KnownDeviation):
        check(201, None, commits=1)
    # The fixed answer passes, so the strict mark fails the suite until the fix removes it.
    check(422, "season_archived", commits=0)
    # A refusal that saved something, or any other answer, fails the test for real.
    with pytest.raises(AssertionError, match="a refused write saved something"):
        check(422, "season_archived", commits=1)
    with pytest.raises(AssertionError):
        check(422, "validation_error", commits=0)


def test_the_tested_app_mounts_no_sandbox_write_route() -> None:
    # The sandbox is a local tool, so its routes are in no table (AID-928).
    assert [route.path for route in _ROUTES.values() if "/sandbox" in route.path] == []


# --- Rule: each route checks its permission key ----------------------------------------------


@pytest.mark.parametrize(("name", "expected"), _rows(PERMISSION_KEYS))
def test_each_write_route_checks_its_permission_key(
    name: str, expected: AccountCheck | Fails
) -> None:
    account_check = _account_check(_ROUTES[name])

    assert account_check == _expected(expected, account_check)


# Exporting a season deck makes a Profile Deck, so it needs both keys (#931): each one missing.
EXPORT_KEYS: dict[str, Answer | Fails] = {
    "season_decks.write": _ROLE_REFUSED,
    "profile_decks.write": fails(
        "#931: creates a Profile Deck without profile_decks.write", _ROLE_REFUSED, today=_CREATED
    ),
}


@pytest.mark.parametrize(("missing_key", "expected"), _rows(EXPORT_KEYS))
def test_exporting_a_season_deck_needs_each_of_its_keys(
    missing_key: str, expected: Answer | Fails, monkeypatch: pytest.MonkeyPatch
) -> None:
    _freeze_clock(monkeypatch, _MID_SEASON)
    world = _world(SeasonStatus.ACTIVE)
    assert missing_key in _MEMBER_KEYS

    response = _send(world, "export_season_deck", permissions=_MEMBER_KEYS - {missing_key})

    _assert_answer(world, response, expected)


# --- Rule: signed in and same origin -------------------------------------------------------


class _NoDb:
    """A database nothing may reach: these refusals come before any read."""


class _OpenRateLimiter:
    async def enforce(self, request: object, *, settings: object) -> None:
        return None

    async def enforce_login_identifier(self, identifier: str, *, settings: object) -> None:
        return None

    async def enforce_trusted_browser_login(self, nonce: str, *, settings: object) -> None:
        return None

    async def allow_password_reset_email(self, email: str, *, settings: object) -> bool:
        return True


def _placeholder_url(route: APIRoute) -> str:
    placeholders: dict[str, object] = {
        "week_number": 1,
        "role_slug": "member",
        "permission_key": "season_decks.write",
    }
    return route.path.format(
        **{
            param.name: placeholders.get(param.name, uuid.UUID(int=949))
            for param in route.dependant.path_params
        }
    )


def _send_unsigned(route: APIRoute, *, cookie: bool, headers: dict[str, str]) -> httpx.Response:
    app.dependency_overrides[get_db_session] = _NoDb
    app.dependency_overrides[get_auth_rate_limiter] = _OpenRateLimiter
    app.dependency_overrides[get_email_sender] = LocalEmailPreviewSender

    async def send() -> httpx.Response:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            if cookie:
                client.cookies.set(get_settings().session_cookie_name, "raw-session-token")
            return await client.request(_method(route), _placeholder_url(route), headers=headers)

    return asyncio.run(send())


@pytest.mark.parametrize("name", sorted(_ROUTES))
def test_every_write_route_asks_for_a_session(name: str) -> None:
    response = _send_unsigned(_ROUTES[name], cookie=False, headers={})

    assert _answer(response) == SIGNED_OUT.get(name, _SIGN_IN_REQUIRED)


@pytest.mark.parametrize("name", sorted(_ROUTES))
def test_every_write_route_refuses_a_cross_origin_call_with_a_session_cookie(name: str) -> None:
    response = _send_unsigned(
        _ROUTES[name], cookie=True, headers={"Origin": "https://attacker.example.test"}
    )

    assert _answer(response) == Answer(403, "csrf_origin_forbidden")


# --- Rule: an archived season refuses season writes -------------------------------------------


@pytest.mark.parametrize(("name", "expected"), _rows(SEASON_ARCHIVED))
def test_an_archived_season_refuses_its_writes(
    name: str, expected: Answer | Fails, monkeypatch: pytest.MonkeyPatch
) -> None:
    _freeze_clock(monkeypatch, _AFTER_THE_SEASON)
    world = _world(SeasonStatus.ARCHIVED, schedule_published=REQUESTS[name].schedule_published)

    _assert_answer(world, _send(world, name), expected)


# --- Rule: an ended season refuses Season Pool and Weekly Add writes ---------------------------


def _ended_rows() -> list[Any]:
    rows = []
    for name, ended in SEASON_ENDED.items():
        # The same request on an active season saves: the control for the rows after it.
        rows.append(_param(f"{name}, active", name, SeasonStatus.ACTIVE, False, _SAVED))
        rows += [
            _param(f"{name}, {status.value}, {when}", name, status, during_catch_up, expected)
            for status in (SeasonStatus.COMPLETED, SeasonStatus.ARCHIVED)
            for when, during_catch_up, expected in (
                ("outside catch-up", False, ended.outside_catch_up),
                ("during catch-up", True, ended.during_catch_up),
            )
        ]
    return rows


@pytest.mark.parametrize(("row", "name", "status", "during_catch_up", "expected"), _ended_rows())
def test_an_ended_season_refuses_its_pool_and_weekly_add_writes(
    row: str,
    name: str,
    status: SeasonStatus,
    during_catch_up: bool,
    expected: Answer | Fails,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _freeze_clock(monkeypatch, _AFTER_THE_SEASON)
    world = _world(status, catch_up=during_catch_up)

    _assert_answer(world, _send(world, name), expected)
    if status is SeasonStatus.ACTIVE:
        assert world.db.commit_count == 1, "the write saved nothing on an active season"


# --- Rule: a season role also needs the account permission -----------------------------------


@pytest.mark.parametrize(("name", "season_role"), _rows(SEASON_ROLE))
def test_a_season_role_also_needs_the_account_permission(
    name: str, season_role: str | Fails, monkeypatch: pytest.MonkeyPatch
) -> None:
    _freeze_clock(monkeypatch, _MID_SEASON)
    world = _world(SeasonStatus.ACTIVE, schedule_published=REQUESTS[name].schedule_published)
    # A marked row holds the role, and the answer it gives today instead of _ROLE_REFUSED.
    role = season_role.expected if isinstance(season_role, Fails) else season_role
    if role == COMMISSIONER:
        # Their Commissioner role was removed: they keep only the member keys.
        response = _send(world, name, actor="boss", permissions=_MEMBER_KEYS)
    else:
        route_keys = _account_check(_ROUTES[name])
        assert isinstance(route_keys, tuple), route_keys
        response = _send(world, name, permissions=_MEMBER_KEYS - set(route_keys))

    expected: Answer | Fails = _ROLE_REFUSED
    if isinstance(season_role, Fails):
        expected = replace(season_role, expected=_ROLE_REFUSED)
    _assert_answer(world, response, expected)


def _world_for(read: Read, monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    if read.status is SeasonStatus.ACTIVE:
        _freeze_clock(monkeypatch, _MID_SEASON)
        return _world(SeasonStatus.ACTIVE)
    _freeze_clock(monkeypatch, _BEFORE_THE_SEASON)
    return _world(read.status, schedule_published=False)


def _boss_reads(
    read: Read, keys: frozenset[str], monkeypatch: pytest.MonkeyPatch
) -> tuple[object, str]:
    """What the season's commissioner, holding `keys`, sees of the read, and the answer's text."""
    world = _world_for(read, monkeypatch)
    if read.published_bracket:
        world.bracket.status = SeasonPlayoffBracketStatus.PUBLISHED
        world.db.session.commit()

    response = _send_as(world, "boss", keys, "GET", f"{_API}{read.path(world)}", query=read.query)
    return read.see(response), response.text


@pytest.mark.parametrize(
    ("label", "read", "expected"),
    [_param(label, read, read.expected) for label, read in COMMISSIONER_READS.items()],
)
def test_a_season_commissioner_without_the_role_reads_as_a_player(
    label: str, read: Read, expected: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen, text = _boss_reads(read, _MEMBER_KEYS, monkeypatch)

    assert seen == _expected(expected, seen), text


@pytest.mark.parametrize(("label", "expected"), _rows(COMMISSIONER_STILL_READS))
def test_the_seasons_commissioner_still_reads_what_they_run(
    label: str, expected: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen, text = _boss_reads(COMMISSIONER_READS[label], _COMMISSIONER_KEYS, monkeypatch)

    assert seen == expected, text


# --- Rule: a published season keeps the fields publishing needs ------------------------------


@pytest.mark.parametrize(
    ("field", "change", "expected"),
    [_param(field, change, expected) for field, (change, expected) in PUBLISHED_FIELDS.items()],
)
def test_a_settings_save_keeps_every_field_a_published_season_needs(
    field: str,
    change: dict[str, object],
    expected: Answer | Fails,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Published, and its schedule not yet: the dates are not locked by a schedule.
    _freeze_clock(monkeypatch, _BEFORE_THE_SEASON)
    world = _world(SeasonStatus.SCHEDULED, schedule_published=False)

    response = _send(world, "update_season_settings", body=_settings(world, **change))

    _assert_answer(world, response, expected)


# --- Rule: a settings save from an old copy puts nothing back (#909) -------------------------


def test_a_settings_save_from_an_old_copy_is_refused_and_changes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _freeze_clock(monkeypatch, _BEFORE_THE_SEASON)
    world = _world(SeasonStatus.SCHEDULED, schedule_published=False)
    # A page opened now, before another device saves.
    old_copy = _settings(world, max_copies_per_card=4)

    first = _send(world, "update_season_settings", body=_settings(world, deck_minimum_size=60))
    assert first.status_code == 200, first.text
    stale = _send(world, "update_season_settings", body=old_copy)

    assert stale.status_code == 409, stale.text
    error = stale.json()["error"]
    assert (error["code"], error["message"]) == (
        "season_settings_stale",
        "These settings changed since you opened them. Check them and save again.",
    )
    assert (world.season.deck_minimum_size, world.season.max_copies_per_card) == (60, None)
    assert world.db.commit_count == 1, "the old copy saved something"


def test_a_settings_save_sends_back_the_version_the_api_gave(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The version round-trips exactly as the API writes it: microseconds and time zone.
    _freeze_clock(monkeypatch, _BEFORE_THE_SEASON)
    world = _world(SeasonStatus.SCHEDULED, schedule_published=False)

    def read(path: str) -> Any:
        response = _send_as(world, "boss", _COMMISSIONER_KEYS, "GET", f"{_API}/seasons{path}")
        assert response.status_code == 200, response.text
        return response.json()

    loaded = read(f"/{world.season.id}")["season"]["settings_version"]
    # Upcoming Seasons edits from its list, which carries the same version.
    assert [item["settings_version"] for item in read("/commissioner/upcoming")["items"]] == [loaded]

    def save(version: str, **changes: object) -> Any:
        body = {**_settings(world, **changes), "settings_version": version}
        response = _send(world, "update_season_settings", body=body)
        assert response.status_code == 200, response.text
        return response.json()["season"]["settings_version"]

    saved = save(loaded, deck_minimum_size=41)
    assert saved != loaded
    # The page keeps the version its save answered, so its next save goes through.
    save(saved, deck_minimum_size=42)
    assert world.season.deck_minimum_size == 42


# --- Rule: a save from an old copy writes nothing (#951) -------------------------------------

# Each write route whose body or query carries the version of the copy it saves, and that field.
VERSIONED_SAVES: dict[str, list[str]] = {
    "save_profile_vault": ["vault_version"],
    "save_profile_deck_cards": ["version"],
    "save_season_deck_cards": ["version"],
    "upsert_weekly_submission": ["version"],
    "edit_match_result": ["entry_version"],
    "withdraw_match_result": ["entry_version"],
    "confirm_match_result": ["entry_version"],
    "dispute_match_result": ["entry_version"],
    "update_season_settings": ["settings_version"],
}
_NOTHING_WRITTEN = "nothing written"
_WRITTEN = "written over the newer save"
_CHANGED = "changed something else"


def _version_fields(route: APIRoute) -> list[str]:
    names = [param.name for param in route.dependant.query_params]
    for param in route.dependant.body_params:
        names += list(getattr(param.field_info.annotation, "model_fields", {}))
    return sorted(name for name in names if "version" in name)


@dataclass(frozen=True)
class StaleSave:
    """A page loads a copy (`load` returns what it keeps), another tab, device or player saves
    first (`other`), then the page saves from what it loaded (`old`). `refusal` is the old
    copy's 409 code, or a marked row for a save with no version yet. `audited` is the action of
    the FAILED audit row the refusal records, its only write. A marked row's `saved_old_copy`
    says whether the store now holds the old copy's value: only then is a write its issue's."""

    load: Callable[[SimpleNamespace], Any]
    other: Callable[[SimpleNamespace, Any], httpx.Response]
    old: Callable[[SimpleNamespace, Any], httpx.Response]
    refusal: str | Fails
    audited: str | None = None
    status: SeasonStatus = SeasonStatus.ACTIVE
    now: datetime = _IN_WEEK_ONE
    schedule_published: bool = True
    saved_old_copy: Callable[[SimpleNamespace], bool] | None = None


def _keys(actor: str) -> frozenset[str]:
    return _COMMISSIONER_KEYS if actor == "boss" else _MEMBER_KEYS


def _read(world: SimpleNamespace, actor: str, path: str, **query: str) -> Any:
    response = _send_as(world, actor, _keys(actor), "GET", f"{_API}{path}", query=query or None)
    assert response.status_code == 200, response.text
    return response.json()


def _write(
    world: SimpleNamespace,
    actor: str,
    method: str,
    path: str,
    body: object = None,
    query: Mapping[str, str] | None = None,
) -> httpx.Response:
    return _send_as(world, actor, _keys(actor), method, f"{_API}{path}", body=body, query=query)


def _save(
    world: SimpleNamespace,
    name: str,
    body: object = None,
    query: Mapping[str, str] | None = None,
) -> httpx.Response:
    """Sends the season write REQUESTS[name] names, by its actor, with this body or query."""
    request = REQUESTS[name]
    url = _season_url(world, name)
    return _send_as(
        world,
        request.actor,
        _keys(request.actor),
        _method(_ROUTES[name]),
        url,
        body=body,
        query=query,
    )


def _vault_save(world: SimpleNamespace, version: str, copies: int) -> httpx.Response:
    item = {"card_printing_id": world.card_id, "personal_quantity": copies}
    return _write(
        world, "a", "PUT", "/profile/me/vault", {"items": [item], "vault_version": version}
    )


def _profile_deck(world: SimpleNamespace) -> tuple[str, str]:
    """A's new profile deck, as its page loads it: its id and version."""
    created = _write(
        world,
        "a",
        "POST",
        "/profile/me/decks",
        {"name": "Profile Deck", "minimum_legal_card_count": 40},
    )
    assert created.status_code == 201, created.text
    deck_id = created.json()["deck"]["id"]
    return deck_id, _read(world, "a", f"/profile/me/decks/{deck_id}")["deck"]["version"]


def _profile_deck_save(
    world: SimpleNamespace, loaded: tuple[str, str], copies: int
) -> httpx.Response:
    deck_id, version = loaded
    body = {"cards": [{"card_printing_id": world.card_id}] * copies, "version": version}
    return _write(world, "a", "PUT", f"/profile/me/decks/{deck_id}/cards", body)


def _season_deck_version(world: SimpleNamespace) -> str:
    path = f"/seasons/{world.season.id}/decks/{world.users['a'].id}/{world.deck.id}"
    return str(_read(world, "a", path)["deck"]["version"])


def _season_deck_save(world: SimpleNamespace, version: str, copies: int) -> httpx.Response:
    body = {"cards": [{"card_printing_id": world.card_id}] * copies, "version": version}
    return _save(world, "save_season_deck_cards", body)


def _weekly_add_version(world: SimpleNamespace) -> str:
    path = f"/seasons/{world.season.id}/card-pool/weekly-submission"
    return str(_read(world, "a", path, week_number="2")["submission"]["version"])


def _weekly_add_save(world: SimpleNamespace, version: str, copies: int) -> httpx.Response:
    item = {"card_printing_id": world.card_id, "quantity": copies}
    return _save(
        world, "upsert_weekly_submission", {"items": [item], "week_number": 2, "version": version}
    )


def _loaded_entry(actor: str) -> Callable[[SimpleNamespace], dict[str, Any]]:
    """A's entry as the match page shows it to `actor`: its id and its version, `updated_at`."""

    def load(world: SimpleNamespace) -> dict[str, Any]:
        path = f"/seasons/{world.season.id}/matches/{world.entered.id}/result"
        [entry] = _read(world, actor, path)["result"]["submissions"]
        assert (entry["player_one_game_wins"], entry["player_two_game_wins"]) == (2, 1)
        return dict(entry)

    return load


def _a_edits(world: SimpleNamespace, entry: dict[str, Any]) -> httpx.Response:
    """A's other tab changes the entry from 2-1 to 2-0."""
    return _save(
        world, "edit_match_result", {**_a_wins(world), "entry_version": entry["updated_at"]}
    )


def _settings_page(world: SimpleNamespace) -> dict[str, object]:
    """The settings form as the page holds it: the version it loaded, one field changed."""
    version = _read(world, "boss", f"/seasons/{world.season.id}")["season"]["settings_version"]
    return {**_settings(world, max_copies_per_card=4), "settings_version": version}


def _pool_save(world: SimpleNamespace, copies: int) -> httpx.Response:
    return _save(
        world, "update_card_pool_entry", {**_a_card(world), "finish": "nonfoil", "quantity": copies}
    )


def _nothing_to_load(world: SimpleNamespace) -> None:
    return None


def _settled_with_as_edit(world: SimpleNamespace) -> bool:
    """#916's write: the pick settled the match with A's new 2-0, not the 2-1 it was shown."""
    path = f"/seasons/{world.season.id}/matches/{world.entered.id}/result"
    result = _read(world, "boss", path)["result"]
    settled = (result["status"], result["player_one_game_wins"], result["player_two_game_wins"])
    return settled == ("confirmed", 2, 0)


def _stored_rules(world: SimpleNamespace) -> str:
    return str(_read(world, "boss", f"/seasons/{world.season.id}")["season"]["rules_text"])


def _pool_copies(world: SimpleNamespace) -> int:
    path = f"/seasons/{world.season.id}/card-pools/{world.ids['a']}"
    items = _read(world, "boss", path)["pool"]["items"]
    [copies] = [item["quantity"] for item in items if item["card"]["id"] == str(world.card_id)]
    return int(copies)


STALE_SAVES: dict[str, StaleSave] = {
    "save_profile_vault": StaleSave(
        lambda world: _read(world, "a", "/profile/me/vault")["vault"]["vault_version"],
        lambda world, version: _vault_save(world, version, copies=1),
        lambda world, version: _vault_save(world, version, copies=4),
        "profile_vault_stale",
        audited="user.profile_vault_save",
    ),
    "save_profile_deck_cards": StaleSave(
        _profile_deck,
        lambda world, loaded: _profile_deck_save(world, loaded, copies=1),
        lambda world, loaded: _profile_deck_save(world, loaded, copies=2),
        "profile_deck_stale",
        audited="deck.save",
    ),
    "save_season_deck_cards": StaleSave(
        _season_deck_version,
        lambda world, version: _season_deck_save(world, version, copies=1),
        lambda world, version: _season_deck_save(world, version, copies=2),
        "season_deck_stale",
        audited="deck.save",
    ),
    # A's reopened week 2.
    "upsert_weekly_submission": StaleSave(
        _weekly_add_version,
        lambda world, version: _weekly_add_save(world, version, copies=1),
        lambda world, version: _weekly_add_save(world, version, copies=2),
        "weekly_submission_stale",
    ),
    # The entry's other answers: A's older tab edits or withdraws it, B confirms or disputes it.
    "edit_match_result": StaleSave(
        _loaded_entry("a"),
        _a_edits,
        lambda world, entry: _save(
            world,
            "edit_match_result",
            {
                "winner_user_id": world.ids["b"],
                "player_one_game_wins": 1,
                "player_two_game_wins": 2,
                "entry_version": entry["updated_at"],
            },
        ),
        "result_entry_changed",
    ),
    "withdraw_match_result": StaleSave(
        _loaded_entry("a"),
        _a_edits,
        lambda world, entry: _save(
            world, "withdraw_match_result", query={"entry_version": entry["updated_at"]}
        ),
        "result_entry_changed",
    ),
    "confirm_match_result": StaleSave(
        _loaded_entry("b"),
        _a_edits,
        lambda world, entry: _save(
            world, "confirm_match_result", {"entry_version": entry["updated_at"]}
        ),
        "result_entry_changed",
    ),
    "dispute_match_result": StaleSave(
        _loaded_entry("b"),
        _a_edits,
        lambda world, entry: _save(
            world, "dispute_match_result", {"entry_version": entry["updated_at"]}
        ),
        "result_entry_changed",
    ),
    # The commissioner picks the entry as they loaded it, 2-1.
    "resolve_match_result": StaleSave(
        _loaded_entry("boss"),
        _a_edits,
        lambda world, entry: _save(world, "resolve_match_result", {"submission_id": entry["id"]}),
        fails(
            "#916: the pick carries no entry version, so it settles the entry A just changed",
            (409, _NOTHING_WRITTEN),
            today=(200, _WRITTEN),
        ),
        saved_old_copy=_settled_with_as_edit,
    ),
    # Before the season, so its dates and sets are not locked yet.
    "update_season_settings": StaleSave(
        _settings_page,
        lambda world, page: _save(
            world,
            "update_season_settings",
            {
                **_settings(world, deck_minimum_size=60),
                "settings_version": page["settings_version"],
            },
        ),
        lambda world, page: _save(world, "update_season_settings", page),
        "season_settings_stale",
        status=SeasonStatus.SCHEDULED,
        now=_BEFORE_THE_SEASON,
        schedule_published=False,
    ),
    "update_season_rules": StaleSave(
        _nothing_to_load,
        lambda world, _: _save(world, "update_season_rules", {"rules_text": "Bring dice."}),
        lambda world, _: _save(world, "update_season_rules", {"rules_text": "Bring a playmat."}),
        fails(
            "#969: the rules save takes no version",
            (409, _NOTHING_WRITTEN),
            today=(200, _WRITTEN),
        ),
        saved_old_copy=lambda world: _stored_rules(world) == "Bring a playmat.",
    ),
    # The commissioner's page loaded A's 2 copies; another tab sets 3, then the page takes one out.
    "update_card_pool_entry": StaleSave(
        _nothing_to_load,
        lambda world, _: _pool_save(world, copies=3),
        lambda world, _: _pool_save(world, copies=1),
        fails(
            "#970: the pool entry quantity save takes no version",
            (409, _NOTHING_WRITTEN),
            today=(200, _WRITTEN),
        ),
        saved_old_copy=lambda world: _pool_copies(world) == 1,
    ),
}


def _stored_rows(world: SimpleNamespace) -> dict[str, list[str]]:
    """Every stored row but the audit log's, by table: the saved copy and its notices."""
    tables = (model.__table__.name for model in _MODELS if model is not AuditLog)
    return {
        table: sorted(
            repr(tuple(row)) for row in world.db.session.execute(text(f'SELECT * FROM "{table}"'))
        )
        for table in tables
    }


def _audit_rows(world: SimpleNamespace) -> list[tuple[str, str, object]]:
    rows = world.db.session.execute(text("SELECT action, outcome, metadata_json FROM audit_logs"))
    return sorted(
        (action, outcome, json.loads(meta).get("reason")) for action, outcome, meta in rows
    )


def test_every_save_that_sends_a_version_has_a_stale_save_row() -> None:
    walked = {name: fields for name, route in _ROUTES.items() if (fields := _version_fields(route))}

    assert walked == VERSIONED_SAVES
    marked = {name for name, row in STALE_SAVES.items() if isinstance(row.refusal, Fails)}
    assert set(STALE_SAVES) - marked == set(VERSIONED_SAVES)
    assert marked == {"resolve_match_result", "update_season_rules", "update_card_pool_entry"}


@pytest.mark.parametrize(
    ("name", "row", "refusal"),
    [_param(name, row, row.refusal) for name, row in STALE_SAVES.items()],
)
def test_a_save_from_an_old_copy_is_refused_and_writes_nothing(
    name: str, row: StaleSave, refusal: str | Fails, monkeypatch: pytest.MonkeyPatch
) -> None:
    _freeze_clock(monkeypatch, row.now)
    world = _world(row.status, schedule_published=row.schedule_published)
    # Stores what the services add, so a later save reads it and the tables show every write.
    world.db = _StoringSQLiteSession(world.db.session)
    loaded = row.load(world)
    other = row.other(world, loaded)
    assert other.is_success, other.text
    stored, audits = _stored_rows(world), _audit_rows(world)

    stale = row.old(world, loaded)

    if _stored_rows(world) == stored:
        written = _NOTHING_WRITTEN
    else:
        # Read once the tables are compared, so the read's own writes count for nothing.
        written = _WRITTEN if row.saved_old_copy and row.saved_old_copy(world) else _CHANGED
    seen = (stale.status_code, written)
    if isinstance(refusal, Fails):
        assert seen == _expected(refusal, seen), stale.text
        return
    assert (_answer(stale), seen[1]) == (Answer(409, refusal), _NOTHING_WRITTEN), stale.text
    refused = [(row.audited, "failed", refusal)] if row.audited else []
    assert _audit_rows(world) == sorted([*audits, *refused])
