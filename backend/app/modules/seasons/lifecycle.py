"""Lifecycle operations extracted from the season service facade."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from typing import cast

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.orm import aliased

from app.core.clock import real_utc_now
from app.core.security import utc_now
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
from app.modules.auth.rbac import has_permission
from app.modules.decks.models import SeasonDeck, SeasonDeckCard
from app.modules.seasons.models import (
    Notification,
    NotificationType,
    Season,
    SeasonAdditionalSet,
    SeasonFinalSnapshot,
    SeasonHistoryEvent,
    SeasonInvite,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonRulesVersion,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    SeasonWeeklySnapshot,
    WeekDay,
)
from app.modules.users.models import User
from app.modules.vault.models import (
    ProfileVaultEntry,
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
    SeasonWeeklyAddReopening,
)
from app.modules.vault.profile_vault import _lock_profile_vault_entries
from app.modules.vault.services import (
    _sync_profile_vault_floor,
    _weekly_intake_allowance_for_owner,
    move_ended_season_cards_to_profile_vaults,
)

from .schedules import _load_time_fixed_match_ids
from .shared import (
    ARCHIVE_GRACE_PERIOD,
    ENDED_SEASON_STATUSES,
    PUBLISHED_LIFECYCLE_STATUSES,
    RESERVED_LIFECYCLE_STATUSES,
    CommissionerSeasonAction,
    CommissionerSeasonFocusKind,
    CommissionerSeasonNeedingActionResult,
    CreatedSeasonResult,
    PlayoffEndBeforeBracketError,
    SeasonCapacityError,
    SeasonCatchUpMissingResult,
    SeasonCatchUpMissingWeeklyAdd,
    SeasonCatchUpResult,
    SeasonConflictError,
    SeasonCreateDefaultsResult,
    SeasonDbSession,
    SeasonDetailResult,
    SeasonDraftPage,
    SeasonForbiddenError,
    SeasonInCatchUpError,
    SeasonListPage,
    SeasonNotFoundError,
    SeasonNotInCatchUpError,
    SeasonRulesCopySourceResult,
    SeasonRulesStaleError,
    SeasonRulesState,
    SeasonRulesVersionResult,
    SeasonServiceError,
    SeasonSettingsStaleError,
    SeasonValidationError,
    SelectedSetNotFoundError,
    _build_detail_result,
    _business_today,
    _cancel_refusal,
    _catch_up_current_week,
    _clear_agreement_outside_round,
    _commissioner_with_key,
    _count_active_members,
    _date_on_or_after_week_day,
    _expire_pending_invites,
    _has_published_regular_schedule,
    _initial_pack_count_locked,
    _lifecycle_state,
    _load_active_participants,
    _load_additional_sets,
    _load_allowed_set,
    _load_current_rules,
    _load_included_basic_land_fallback_set,
    _load_largest_pack_totals,
    _load_latest_rules_version,
    _load_live_invites,
    _load_season,
    _load_season_additional_sets,
    _load_season_for_update,
    _notify_user,
    _pack_count_floor,
    _participant_counts_as_member,
    _publish_blocked_message,
    _publish_blockers,
    _require_commissioner_or_admin,
    _require_season_viewer,
    _round_last_day,
    _rules_state,
    _schedule_rounds_to_redate,
    _season_joining_open,
    _season_lifecycle_window,
    _season_participation_window_open,
    _user_name,
    _validate_new_sets_keep_pool_cards,
    _validate_season_starts_on_week_start_day,
    _validate_settings,
    _validate_settings_mutability,
    _validate_unique_season_name,
    _windows_overlap,
    derive_playoff_end_date,
)

# The pack settings, as players see them on the season page.
_PACK_SETTING_LABELS = {
    "initial_pack_count": "Initial packs",
    "season_pack_count": "Season packs",
    "secondary_season_pack_count": "Additional season packs",
}
# Serializes the season date checks until commit or rollback (#814); distinct from the Scryfall
# and sandbox clock keys.
SEASON_WINDOW_LOCK_KEY = 20_261_220
_SEASON_WINDOW_LOCK = text("SELECT pg_advisory_xact_lock(CAST(:lock_key AS bigint))").bindparams(
    lock_key=SEASON_WINDOW_LOCK_KEY
)


async def create_season(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    name: str,
    selected_set_id: uuid.UUID | None,
    secondary_selected_set_id: uuid.UUID | None,
    additional_selected_set_ids: list[uuid.UUID] | None = None,
    season_start_date: date | None,
    season_end_date: date | None,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
    participant_limit: int,
    deck_minimum_size: int,
    initial_pack_count: int,
    season_pack_count: int,
    secondary_season_pack_count: int,
    max_copies_per_card: int | None,
    week_start_day: WeekDay,
    business_timezone: str,
    include_commissioner_as_member: bool = True,
    rules_text: str | None = None,
    request_id: str | None = None,
) -> CreatedSeasonResult:
    try:
        additional_selected_set_ids = list(
            additional_selected_set_ids
            if additional_selected_set_ids is not None
            else ([secondary_selected_set_id] if secondary_selected_set_id is not None else [])
        )
        _validate_settings(
            season_start_date=season_start_date,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_selected_set_id=secondary_selected_set_id,
            secondary_season_pack_count=secondary_season_pack_count,
            max_copies_per_card=max_copies_per_card,
            business_timezone=business_timezone,
        )
        _validate_season_starts_on_week_start_day(season_start_date, week_start_day)
        await _validate_unique_season_name(db, name=name)
        conflict_probe = Season(
            id=uuid.uuid4(),
            name=name,
            status=SeasonStatus.DRAFT,
            created_by_user_id=actor_user_id,
            selected_set_id=selected_set_id,
            secondary_selected_set_id=secondary_selected_set_id,
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            business_timezone=business_timezone,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            include_commissioner_as_member=include_commissioner_as_member,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_season_pack_count=secondary_season_pack_count,
            max_copies_per_card=max_copies_per_card,
        )
        await _validate_lifecycle_window_available(db, season=conflict_probe)
        selected_set = (
            await _load_allowed_set(db, set_id=selected_set_id)
            if selected_set_id is not None
            else None
        )
        if selected_set_id is not None and selected_set is None:
            raise SelectedSetNotFoundError()
        additional_selected_sets = await _load_additional_sets(
            db,
            selected_set_id=selected_set_id,
            additional_selected_set_ids=additional_selected_set_ids,
        )
        secondary_selected_set = (
            additional_selected_sets[0] if additional_selected_sets else None
        )
        if secondary_selected_set_id != (
            secondary_selected_set.id if secondary_selected_set is not None else None
        ):
            raise SeasonValidationError(
                code="secondary_set_order_mismatch",
                message="The additional sets are out of order. Refresh the page and save again.",
            )

        season = Season(
            id=uuid.uuid4(),
            name=name,
            status=SeasonStatus.DRAFT,
            created_by_user_id=actor_user_id,
            selected_set_id=selected_set.id if selected_set is not None else None,
            secondary_selected_set_id=(
                secondary_selected_set.id if secondary_selected_set is not None else None
            ),
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            business_timezone=business_timezone,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            include_commissioner_as_member=include_commissioner_as_member,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_season_pack_count=(
                secondary_season_pack_count if secondary_selected_set is not None else 0
            ),
            max_copies_per_card=max_copies_per_card,
        )
        db.add(season)
        await db.flush()
        for position, set_record in enumerate(additional_selected_sets):
            db.add(
                SeasonAdditionalSet(
                    id=uuid.uuid4(),
                    season_id=season.id,
                    set_id=set_record.id,
                    position=position,
                )
            )
        await db.flush()

        participant = SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=actor_user_id,
            role=SeasonParticipantRole.COMMISSIONER,
            status=SeasonParticipantStatus.ACTIVE,
            joined_via="commissioner_action",
        )
        db.add(participant)
        await db.flush()

        await write_audit_event(
            db,
            action="season.create",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "selected_set_code": selected_set.code if selected_set is not None else None,
                "include_commissioner_as_member": include_commissioner_as_member,
            },
        )
        # The first rules version goes in with the season; nobody else plays yet, so no notice.
        rules = (
            await _add_rules_version(
                db,
                season=season,
                actor_user_id=actor_user_id,
                rules_text=rules_text,
                request_id=request_id,
            )
            if rules_text
            else None
        )
        included_basic_land_fallback_set = await _load_included_basic_land_fallback_set(
            db, selected_set=selected_set, additional_selected_sets=additional_selected_sets
        )
        lifecycle = _lifecycle_state(season)
        can_cancel = await _cancel_refusal(db, season=season, lifecycle=lifecycle) is None
        await db.commit()
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=selected_set,
                secondary_selected_set=secondary_selected_set,
                additional_selected_sets=additional_selected_sets,
                active_participant_count=(1 if include_commissioner_as_member else 0),
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=lifecycle,
                included_basic_land_fallback_set=included_basic_land_fallback_set,
                rules=rules,
                can_cancel=can_cancel,
            )
        )
    except Exception:
        await db.rollback()
        raise

def _season_completion_date(season: Season) -> date:
    if season.playoff_end_date is not None:
        return season.playoff_end_date
    if season.playoff_start_date is not None:
        return derive_playoff_end_date(
            playoff_start_date=season.playoff_start_date,
            player_count=season.participant_limit,
        )
    return season.season_end_date or season.season_start_date or date.min

def _season_in_dashboard_completed_buffer(
    season: Season,
    *,
    now: datetime | None = None,
) -> bool:
    return _business_today(now) <= _season_completion_date(season) + ARCHIVE_GRACE_PERIOD

def _choose_commissioner_focus(
    seasons: list[Season],
    *,
    now: datetime | None = None,
) -> tuple[CommissionerSeasonFocusKind, Season] | None:
    current: list[Season] = []
    upcoming: list[Season] = []
    completed: list[Season] = []

    for season in seasons:
        lifecycle = _lifecycle_state(season, now=now)
        # A season in catch-up stays current until it is finished, even once every date has passed.
        if lifecycle.status is SeasonStatus.ACTIVE or season.in_catch_up:
            current.append(season)
        elif lifecycle.status is SeasonStatus.SCHEDULED:
            upcoming.append(season)
        # Nothing archives a season on its own, so an ended season stays until it is archived;
        # only an archived one leaves after the buffer (#628).
        elif lifecycle.status is SeasonStatus.COMPLETED or (
            lifecycle.status is SeasonStatus.ARCHIVED
            and _season_in_dashboard_completed_buffer(season, now=now)
        ):
            completed.append(season)

    if current:
        return "current", max(current, key=lambda season: season.season_start_date or date.min)
    if completed:
        return "latest_completed", max(completed, key=_season_completion_date)
    if upcoming:
        return "upcoming", min(upcoming, key=lambda season: season.season_start_date or date.max)
    return None

def _commissioner_seasons_needing_action(
    seasons: list[Season],
    *,
    focus_season: Season | None,
) -> tuple[CommissionerSeasonNeedingActionResult, ...]:
    needing_action: list[CommissionerSeasonNeedingActionResult] = []
    for season in sorted(seasons, key=_season_completion_date):
        action: CommissionerSeasonAction
        if season is focus_season:
            continue
        if season.in_catch_up:
            action = "finish_catch_up"
        # Ended by its dates and not archived: Archive works now. A season finalized before its
        # playoff end date reads completed, but Archive waits for that date (#640).
        elif _lifecycle_state(season).can_archive:
            action = "archive"
        else:
            continue
        needing_action.append(CommissionerSeasonNeedingActionResult(season=season, action=action))
    return tuple(needing_action)

async def list_commissioner_upcoming_seasons(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool = False,
    actor_permissions: tuple[str, ...] = (),
    limit: int,
    offset: int,
) -> SeasonListPage:
    if not actor_is_admin and not has_permission(actor_permissions, "season_overview.write"):
        # No seat counts without the key: a removed commissioner is a player (#902).
        return SeasonListPage(results=[], limit=limit, offset=offset, has_more=False)
    season_query = select(Season).where(Season.status.in_(PUBLISHED_LIFECYCLE_STATUSES))
    if not actor_is_admin:
        season_query = season_query.join(
            SeasonParticipant,
            (SeasonParticipant.season_id == Season.id)
            & (SeasonParticipant.user_id == actor_user_id)
            & (SeasonParticipant.role == SeasonParticipantRole.COMMISSIONER)
            & (SeasonParticipant.status == SeasonParticipantStatus.ACTIVE),
        )
    result = await db.execute(season_query)
    seasons = [
        season
        for season in cast(list[Season], result.scalars().all())
        if _lifecycle_state(season).status is SeasonStatus.SCHEDULED
    ]
    # The query has no order, so the id keeps a page's tied seasons the same on every read.
    seasons.sort(key=lambda season: (season.season_start_date or date.max, season.name, season.id))
    page_seasons = seasons[offset : offset + limit]
    details: list[SeasonDetailResult] = []
    for season in page_seasons:
        selected_set = (
            await _load_allowed_set(db, set_id=season.selected_set_id, held=True)
            if season.selected_set_id is not None
            else None
        )
        if season.selected_set_id is not None and selected_set is None:
            raise SelectedSetNotFoundError()
        details.append(
            await _build_detail_result(
                db,
                season=season,
                selected_set=selected_set,
                actor_user_id=actor_user_id,
            )
        )
    return SeasonListPage(
        results=details,
        limit=limit,
        offset=offset,
        has_more=len(seasons) > offset + limit,
    )

async def get_create_season_defaults(
    db: SeasonDbSession,
    *,
    week_start_day: WeekDay = WeekDay.SATURDAY,
) -> SeasonCreateDefaultsResult:
    candidate_start = _date_on_or_after_week_day(_business_today(), week_start_day)
    result = await db.execute(select(Season).where(Season.status.in_(RESERVED_LIFECYCLE_STATUSES)))
    windows = sorted(
        (
            window
            for season in cast(list[Season], result.scalars().all())
            if (window := _season_lifecycle_window(season)) is not None
        ),
        key=lambda window: (window[0], window[1]),
    )
    for window_start, window_end in windows:
        if candidate_start < window_start:
            break
        if candidate_start <= window_end:
            candidate_start = _date_on_or_after_week_day(
                window_end + timedelta(days=1),
                week_start_day,
            )
    return SeasonCreateDefaultsResult(
        season_start_date=candidate_start,
        week_start_day=week_start_day,
    )

async def get_season_detail(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    actor_permissions: tuple[str, ...] = (),
) -> SeasonDetailResult:
    season = await _require_season_viewer(
        db,
        season_id=season_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
        actor_permissions=actor_permissions,
    )
    selected_set = (
        await _load_allowed_set(db, set_id=season.selected_set_id, held=True)
        if season.selected_set_id is not None
        else None
    )
    if season.selected_set_id is not None and selected_set is None:
        raise SelectedSetNotFoundError()
    return await _build_detail_result(
        db,
        season=season,
        selected_set=selected_set,
        actor_user_id=actor_user_id,
    )

async def list_commissioner_draft_seasons(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool = False,
    limit: int,
    offset: int,
) -> SeasonDraftPage:
    fetch_limit = limit + 1
    statement = select(Season).where(Season.status == SeasonStatus.DRAFT)
    if not actor_is_admin:
        statement = statement.join(
            SeasonParticipant,
            (SeasonParticipant.season_id == Season.id)
            & (SeasonParticipant.user_id == actor_user_id)
            & (SeasonParticipant.role == SeasonParticipantRole.COMMISSIONER)
            & (SeasonParticipant.status == SeasonParticipantStatus.ACTIVE),
        )
    statement = (
        statement.order_by(
            Season.updated_at.desc(), Season.created_at.desc(), Season.name.asc(), Season.id.asc()
        )
        .limit(fetch_limit)
        .offset(offset)
    )
    result = await db.execute(statement)
    seasons = cast(list[Season], result.scalars().all())
    page_seasons = seasons[:limit]
    details: list[SeasonDetailResult] = []
    for season in page_seasons:
        selected_set = (
            await _load_allowed_set(db, set_id=season.selected_set_id, held=True)
            if season.selected_set_id is not None
            else None
        )
        if season.selected_set_id is not None and selected_set is None:
            raise SelectedSetNotFoundError()
        details.append(
            await _build_detail_result(
                db,
                season=season,
                selected_set=selected_set,
                actor_user_id=actor_user_id,
            )
        )
    return SeasonDraftPage(
        results=details,
        limit=limit,
        offset=offset,
        has_more=len(seasons) > limit,
    )

async def delete_draft_season(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
) -> None:
    try:
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if season.status is not SeasonStatus.DRAFT:
            raise SeasonValidationError(
                code="season_draft_delete_not_allowed",
                message="Only draft seasons can be deleted.",
            )

        await write_audit_event(
            db,
            action="season.delete_draft",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=None,
            request_id=request_id,
            metadata={"season_name": season.name},
        )
        await db.execute(
            update(AuditLog).where(AuditLog.season_id == season.id).values(season_id=None)
        )
        # A draft can own decks, schedules and pool rows too; this also deletes the season.
        await _delete_published_season_owned_rows(db, season_id=season.id, timestamp=utc_now())
        await db.commit()
    except Exception:
        await db.rollback()
        raise

async def _delete_published_season_owned_rows(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    timestamp: datetime,
) -> None:
    season_schedule_ids = (
        select(SeasonSchedule.id).where(SeasonSchedule.season_id == season_id).scalar_subquery()
    )
    season_bracket_ids = (
        select(SeasonPlayoffBracket.id)
        .where(SeasonPlayoffBracket.season_id == season_id)
        .scalar_subquery()
    )
    season_deck_ids = (
        select(SeasonDeck.id).where(SeasonDeck.season_id == season_id).scalar_subquery()
    )

    await db.execute(
        delete(SeasonPlayoffMatch).where(SeasonPlayoffMatch.bracket_id.in_(season_bracket_ids))
    )
    await db.execute(
        delete(SeasonPlayoffSeed).where(SeasonPlayoffSeed.bracket_id.in_(season_bracket_ids))
    )
    await db.execute(
        delete(SeasonPlayoffBracket).where(SeasonPlayoffBracket.season_id == season_id)
    )
    await db.execute(
        delete(SeasonResultSubmission).where(SeasonResultSubmission.season_id == season_id)
    )
    await db.execute(delete(SeasonMatchResult).where(SeasonMatchResult.season_id == season_id))
    await db.execute(delete(SeasonMatch).where(SeasonMatch.season_id == season_id))
    await db.execute(
        delete(SeasonScheduleParticipant).where(
            SeasonScheduleParticipant.schedule_id.in_(season_schedule_ids)
        )
    )
    await db.execute(
        delete(SeasonScheduleRound).where(SeasonScheduleRound.schedule_id.in_(season_schedule_ids))
    )
    await db.execute(delete(SeasonSchedule).where(SeasonSchedule.season_id == season_id))
    await db.execute(
        delete(SeasonDeckCard).where(SeasonDeckCard.season_deck_id.in_(season_deck_ids))
    )
    await db.execute(delete(SeasonDeck).where(SeasonDeck.season_id == season_id))
    await db.execute(
        delete(SeasonCardPoolWeeklyIntakeEntry).where(
            SeasonCardPoolWeeklyIntakeEntry.season_id == season_id
        )
    )
    await db.execute(
        delete(SeasonWeeklyAddReopening).where(SeasonWeeklyAddReopening.season_id == season_id)
    )
    # Per finish: the Vault holds season copies in their pool finish (#577).
    held_vault_cards = (
        await db.execute(
            select(
                SeasonCardPoolEntry.user_id,
                SeasonCardPoolEntry.card_printing_id,
                SeasonCardPoolEntry.finish,
            )
            .where(SeasonCardPoolEntry.season_id == season_id)
            .distinct()
        )
    ).all()
    await db.execute(delete(SeasonCardPoolEntry).where(SeasonCardPoolEntry.season_id == season_id))
    if len(held_vault_cards) > 1:
        # These players' rows for these cards: a superset of the held keys, in two short lists.
        await _lock_profile_vault_entries(
            db,
            ProfileVaultEntry.user_id.in_({user_id for user_id, _, _ in held_vault_cards}),
            ProfileVaultEntry.card_printing_id.in_({card_id for _, card_id, _ in held_vault_cards}),
        )
    # Release this season's copies from each player's Vault; other seasons' copies stay.
    # shortcut: ~2 queries per (player, card, finish); switch to set-based SQL like migration 0032 if cancel gets slow.
    for owner_user_id, card_printing_id, finish in held_vault_cards:
        await _sync_profile_vault_floor(
            db,
            owner_user_id=owner_user_id,
            card_printing_id=card_printing_id,
            finish=finish,
            timestamp=timestamp,
        )
    await db.execute(delete(SeasonFinalSnapshot).where(SeasonFinalSnapshot.season_id == season_id))
    await db.execute(
        delete(SeasonWeeklySnapshot).where(SeasonWeeklySnapshot.season_id == season_id)
    )
    await db.execute(delete(SeasonHistoryEvent).where(SeasonHistoryEvent.season_id == season_id))
    await db.execute(delete(Notification).where(Notification.season_id == season_id))
    await db.execute(delete(SeasonInvite).where(SeasonInvite.season_id == season_id))
    await db.execute(delete(SeasonParticipant).where(SeasonParticipant.season_id == season_id))
    await db.execute(
        delete(SeasonRulesVersion).where(SeasonRulesVersion.season_id == season_id)
    )
    await db.execute(delete(Season).where(Season.id == season_id))

async def cancel_upcoming_season(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
) -> None:
    try:
        timestamp = utc_now()
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        lifecycle = _lifecycle_state(season, now=timestamp)
        # Before anything is written or deleted.
        refusal = await _cancel_refusal(db, season=season, lifecycle=lifecycle)
        if refusal is not None:
            raise refusal

        await write_audit_event(
            db,
            action="season.cancel",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=None,
            request_id=request_id,
            metadata={
                "season_name": season.name,
                "previous_status": season.status.value,
                "previous_phase": lifecycle.phase,
            },
        )
        await db.execute(
            update(AuditLog).where(AuditLog.season_id == season.id).values(season_id=None)
        )
        await _delete_published_season_owned_rows(db, season_id=season.id, timestamp=timestamp)
        await db.commit()
    except Exception:
        await db.rollback()
        raise

async def _load_playoff_bracket_end_date(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> date | None:
    # Like derive_playoff_end_date: the last day of the generated bracket's last round.
    result = await db.execute(
        select(func.max(SeasonScheduleRound.round_start_date))
        .join(
            SeasonPlayoffBracket,
            SeasonPlayoffBracket.schedule_id == SeasonScheduleRound.schedule_id,
        )
        .where(SeasonPlayoffBracket.season_id == season_id)
    )
    last_round_date = cast(date | None, result.scalars().first())
    return _round_last_day(last_round_date) if last_round_date is not None else None


async def _load_published_schedule_last_round(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> int | None:
    result = await db.execute(
        select(func.max(SeasonScheduleRound.round_number))
        .join(SeasonSchedule, SeasonSchedule.id == SeasonScheduleRound.schedule_id)
        .where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
        )
    )
    return cast(int | None, result.scalars().first())


async def _clear_agreements_outside_rounds(
    db: SeasonDbSession,
    *,
    rounds: list[SeasonScheduleRound],
) -> int:
    """Clears the agreed times these moved rounds no longer hold (#813), and counts them. A time
    set_agreed_match_time would refuse to change stays."""
    if not rounds:
        return 0
    first_days = {round_record.id: round_record.round_start_date for round_record in rounds}
    result = await db.execute(select(SeasonMatch).where(SeasonMatch.round_id.in_(first_days)))
    matches = cast(list[SeasonMatch], result.scalars().all())
    fixed = await _load_time_fixed_match_ids(db, match_ids={match.id for match in matches})
    return sum(
        _clear_agreement_outside_round(match, first_day=first_days[match.round_id])
        for match in matches
        if match.id not in fixed
    )


async def update_season_settings(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    settings_version: datetime | None,
    selected_set_id: uuid.UUID | None,
    secondary_selected_set_id: uuid.UUID | None,
    additional_selected_set_ids: list[uuid.UUID] | None = None,
    name: str | None,
    season_start_date: date | None,
    week_start_day: WeekDay,
    business_timezone: str,
    season_end_date: date | None,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
    participant_limit: int,
    deck_minimum_size: int,
    initial_pack_count: int,
    season_pack_count: int,
    secondary_season_pack_count: int,
    max_copies_per_card: int | None,
    include_commissioner_as_member: bool = True,
    request_id: str | None = None,
) -> SeasonDetailResult:
    try:
        additional_selected_set_ids = list(
            additional_selected_set_ids
            if additional_selected_set_ids is not None
            else ([secondary_selected_set_id] if secondary_selected_set_id is not None else [])
        )
        _validate_settings(
            season_start_date=season_start_date,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_selected_set_id=secondary_selected_set_id,
            secondary_season_pack_count=secondary_season_pack_count,
            max_copies_per_card=max_copies_per_card,
            business_timezone=business_timezone,
        )
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        actor_participant = await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        # The form saves every setting, so a copy older than the locked row, or one that sends
        # no version, would put back what changed since it loaded (#909).
        if settings_version is None or settings_version != season.updated_at:
            raise SeasonSettingsStaleError()
        if season.in_catch_up and (
            season_start_date is None or season_start_date >= _business_today()
        ):
            # A season in catch-up has started, so its start never moves ahead or goes blank.
            raise SeasonValidationError(
                code="catch_up_start_date_not_past",
                message="A season in catch-up must start before today.",
            )
        # The season's own sets stay usable after a sync takes them out of play; a newly
        # picked set must be in play (D-118).
        selected_set = (
            await _load_allowed_set(
                db, set_id=selected_set_id, held=selected_set_id == season.selected_set_id
            )
            if selected_set_id is not None
            else None
        )
        if selected_set_id is not None and selected_set is None:
            raise SelectedSetNotFoundError()
        current_additional_selected_sets = await _load_season_additional_sets(
            db,
            season_id=season.id,
        )
        if not current_additional_selected_sets and season.secondary_selected_set_id is not None:
            legacy_set = await _load_allowed_set(
                db, set_id=season.secondary_selected_set_id, held=True
            )
            if legacy_set is None:
                raise SelectedSetNotFoundError()
            current_additional_selected_sets = (legacy_set,)
        additional_selected_sets = await _load_additional_sets(
            db,
            selected_set_id=selected_set_id,
            additional_selected_set_ids=additional_selected_set_ids,
            held_set_ids={set_record.id for set_record in current_additional_selected_sets},
        )
        secondary_selected_set = additional_selected_sets[0] if additional_selected_sets else None
        if secondary_selected_set_id != (
            secondary_selected_set.id if secondary_selected_set is not None else None
        ):
            raise SeasonValidationError(
                code="secondary_set_order_mismatch",
                message="The additional sets are out of order. Refresh the page and save again.",
            )
        largest_pool, largest_pre_week_one = await _load_largest_pack_totals(
            db, season_id=season.id
        )
        _validate_settings_mutability(
            season,
            selected_set_id=selected_set_id,
            secondary_selected_set_id=secondary_selected_set_id,
            additional_selected_set_ids=additional_selected_set_ids,
            current_additional_selected_set_ids=tuple(
                set_record.id for set_record in current_additional_selected_sets
            ),
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            include_commissioner_as_member=include_commissioner_as_member,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            largest_pool_cards=largest_pool,
            largest_pre_week_one_cards=largest_pre_week_one,
        )
        regular_rounds_to_redate, playoff_rounds_to_redate = await _schedule_rounds_to_redate(
            db,
            season=season,
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            playoff_start_date=playoff_start_date,
        )
        # Only a changed pair is checked, so a season stored off its week start day still saves.
        if (season_start_date, week_start_day) != (season.season_start_date, season.week_start_day):
            _validate_season_starts_on_week_start_day(season_start_date, week_start_day)
        # playoffs imports this module, so it can't be imported at the top.
        from app.modules.seasons import playoffs, schedules

        # A stale form or an edit must not end the playoffs before a generated bracket does.
        bracket_end_date: date | None = None
        if playoff_rounds_to_redate:
            # The bracket moves with the new playoff start date.
            last_round_start = playoffs._round_start_date(
                Season(playoff_start_date=playoff_start_date),
                max(round_record.round_number for round_record in playoff_rounds_to_redate),
            )
            if last_round_start is not None:
                bracket_end_date = _round_last_day(last_round_start)
        elif playoff_end_date != season.playoff_end_date:
            # Any new end, earlier or later, is checked; an unchanged one saves as stored (D-287).
            bracket_end_date = await _load_playoff_bracket_end_date(db, season_id=season.id)
        if bracket_end_date is not None and (
            playoff_end_date is None or playoff_end_date < bracket_end_date
        ):
            raise PlayoffEndBeforeBracketError(bracket_end_date)
        # A published season keeps its set dates, so it still archives on time and holds its
        # window; one that already lacks a date still saves its other settings (#911).
        if season.status is not SeasonStatus.DRAFT:
            for date_name, stored_date, sent_date in (
                ("Season start date", season.season_start_date, season_start_date),
                ("Regular season end date", season.season_end_date, season_end_date),
                ("Playoff start date", season.playoff_start_date, playoff_start_date),
                ("Playoff end date", season.playoff_end_date, playoff_end_date),
            ):
                if stored_date is not None and sent_date is None:
                    raise SeasonValidationError(
                        code="season_date_required",
                        message=f"{date_name} can't be removed once the season is published.",
                    )
        # As at publish (#314), the regular season can't end before a published schedule's last
        # round starts; that round is dated from the start date this save keeps (#587).
        if (
            season_start_date is not None
            and season_end_date is not None
            and (
                season_start_date != season.season_start_date
                or season_end_date != season.season_end_date
            )
        ):
            last_round_number = await _load_published_schedule_last_round(db, season_id=season.id)
            last_regular_round_start = (
                schedules._round_start_date(
                    Season(season_start_date=season_start_date), last_round_number
                )
                if last_round_number is not None
                else None
            )
            if last_regular_round_start is not None and season_end_date < last_regular_round_start:
                raise SeasonValidationError(
                    code="schedule_exceeds_regular_season",
                    message="The schedule's last week starts after the regular season ends.",
                )
        if (
            include_commissioner_as_member != season.include_commissioner_as_member
            and await _has_published_regular_schedule(db, season_id=season.id)
        ):
            raise SeasonValidationError(
                code="commissioner_member_count_locked",
                message="Commissioner member counting cannot be changed once a schedule is published.",
            )
        active_participants = await _load_active_participants(db, season_id=season.id)
        pending_invites = await _load_live_invites(db, season=season, now=utc_now())
        # Invites can't be accepted once joining closes, so they stop holding slots (#637).
        slots_held_by_invites = (
            len(pending_invites)
            if pending_invites and await _season_joining_open(db, season=season)
            else 0
        )
        if (
            participant_limit
            < _count_active_members(
                season,
                active_participants,
                include_commissioner_as_member=include_commissioner_as_member,
            )
            + slots_held_by_invites
        ):
            raise SeasonCapacityError()
        if name is not None:
            await _validate_unique_season_name(
                db,
                name=name,
                exclude_season_id=season.id,
            )
        conflict_probe = Season(
            id=season.id,
            name=name if name is not None else season.name,
            status=season.status,
            created_by_user_id=season.created_by_user_id,
            selected_set_id=selected_set_id,
            secondary_selected_set_id=secondary_selected_set_id,
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            business_timezone=business_timezone,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            include_commissioner_as_member=include_commissioner_as_member,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_season_pack_count=(
                secondary_season_pack_count if secondary_selected_set is not None else 0
            ),
            max_copies_per_card=max_copies_per_card,
        )
        await _validate_lifecycle_window_available(db, season=conflict_probe)

        changes = [
            (field_name, old_value, new_value)
            for field_name, old_value, new_value in (
                ("name", season.name, name if name is not None else season.name),
                ("selected_set_id", season.selected_set_id, selected_set_id),
                (
                    "secondary_selected_set_id",
                    season.secondary_selected_set_id,
                    secondary_selected_set_id,
                ),
                (
                    "additional_selected_set_ids",
                    tuple(set_record.id for set_record in current_additional_selected_sets),
                    tuple(additional_selected_set_ids),
                ),
                ("season_start_date", season.season_start_date, season_start_date),
                ("week_start_day", season.week_start_day, week_start_day),
                ("business_timezone", season.business_timezone, business_timezone),
                ("season_end_date", season.season_end_date, season_end_date),
                ("playoff_start_date", season.playoff_start_date, playoff_start_date),
                ("playoff_end_date", season.playoff_end_date, playoff_end_date),
                ("playoff_slots", season.playoff_slots, playoff_slots),
                ("participant_limit", season.participant_limit, participant_limit),
                (
                    "include_commissioner_as_member",
                    season.include_commissioner_as_member,
                    include_commissioner_as_member,
                ),
                ("deck_minimum_size", season.deck_minimum_size, deck_minimum_size),
                ("initial_pack_count", season.initial_pack_count, initial_pack_count),
                ("season_pack_count", season.season_pack_count, season_pack_count),
                (
                    "secondary_season_pack_count",
                    season.secondary_season_pack_count,
                    secondary_season_pack_count if secondary_selected_set is not None else 0,
                ),
                ("max_copies_per_card", season.max_copies_per_card, max_copies_per_card),
            )
            if old_value != new_value
        ]
        changed_fields = [field_name for field_name, _, _ in changes]
        # Published seasons lock their sets above, so only a draft gets here.
        if {"selected_set_id", "additional_selected_set_ids"} & set(changed_fields):
            await _validate_new_sets_keep_pool_cards(
                db,
                season_id=season.id,
                set_ids=[
                    set_id
                    for set_id in (selected_set_id, *additional_selected_set_ids)
                    if set_id is not None
                ],
            )
        pack_changes = {
            field_name: {"old": old_value, "new": new_value}
            for field_name, old_value, new_value in changes
            if field_name in _PACK_SETTING_LABELS
        }

        if name is not None:
            season.name = name
        season.selected_set_id = selected_set_id
        season.secondary_selected_set_id = (
            secondary_selected_set.id if secondary_selected_set is not None else None
        )
        # As at publish, a start moved before today opens catch-up; a passed start is locked above.
        if (
            season.status is not SeasonStatus.DRAFT
            and not season.catch_up
            and season_start_date != season.season_start_date
            and season_start_date is not None
            and season_start_date < _business_today()
        ):
            season.catch_up = True
            changed_fields.append("catch_up")
        season.season_start_date = season_start_date
        season.week_start_day = week_start_day
        season.business_timezone = business_timezone
        season.season_end_date = season_end_date
        season.playoff_start_date = playoff_start_date
        season.playoff_end_date = playoff_end_date
        season.playoff_slots = playoff_slots
        season.participant_limit = participant_limit
        season.include_commissioner_as_member = include_commissioner_as_member
        season.deck_minimum_size = deck_minimum_size
        season.initial_pack_count = initial_pack_count
        season.season_pack_count = season_pack_count
        season.secondary_season_pack_count = (
            secondary_season_pack_count if secondary_selected_set is not None else 0
        )
        season.max_copies_per_card = max_copies_per_card
        if changed_fields:
            # The next version, set here so the answer carries it; also for a change that is only
            # to the additional sets, which leaves the season row alone. Real time, like the
            # column's own default, not the sandbox clock.
            season.updated_at = real_utc_now()
        # These rounds get the dates their generator would give them now.
        for round_record in regular_rounds_to_redate:
            round_record.round_start_date = schedules._round_start_date(
                season, round_record.round_number
            )
        for round_record in playoff_rounds_to_redate:
            round_record.round_start_date = playoffs._round_start_date(
                season, round_record.round_number
            )
        cleared_agreed_times = await _clear_agreements_outside_rounds(
            db, rounds=[*regular_rounds_to_redate, *playoff_rounds_to_redate]
        )
        await db.execute(
            delete(SeasonAdditionalSet).where(SeasonAdditionalSet.season_id == season.id)
        )
        for position, set_record in enumerate(additional_selected_sets):
            db.add(
                SeasonAdditionalSet(
                    id=uuid.uuid4(),
                    season_id=season.id,
                    set_id=set_record.id,
                    position=position,
                )
            )
        await db.flush()

        await write_audit_event(
            db,
            action="season.update_settings",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"changed_fields": changed_fields}
            | ({"pack_changes": pack_changes} if pack_changes else {})
            | ({"cleared_agreed_times": cleared_agreed_times} if cleared_agreed_times else {}),
        )
        # A draft has no players yet; everyone in a published season hears of new pack totals.
        if pack_changes and season.status is not SeasonStatus.DRAFT:
            body = " ".join(
                f"{_PACK_SETTING_LABELS[field_name]} changed from {change['old']} "
                f"to {change['new']}."
                for field_name, change in pack_changes.items()
            )
            for participant in active_participants:
                await _notify_user(
                    db,
                    user_id=participant.user_id,
                    season_id=season.id,
                    actor_user_id=actor_user_id,
                    notification_type=NotificationType.SEASON_SETTINGS_UPDATED,
                    title="Pack totals changed",
                    body=body,
                    resource_type="season",
                    resource_id=season.id,
                    metadata={"season_name": season.name, "pack_changes": pack_changes},
                )
        included_basic_land_fallback_set = await _load_included_basic_land_fallback_set(
            db, selected_set=selected_set, additional_selected_sets=additional_selected_sets
        )
        rules = await _load_current_rules(db, season_id=season.id)
        lifecycle = _lifecycle_state(season)
        can_cancel = await _cancel_refusal(db, season=season, lifecycle=lifecycle) is None
        await db.commit()
        return SeasonDetailResult(
            season=season,
            selected_set=selected_set,
            secondary_selected_set=secondary_selected_set,
            additional_selected_sets=additional_selected_sets,
            active_participant_count=_count_active_members(season, active_participants),
            pending_invite_count=len(pending_invites),
            current_user_role=actor_participant.role if actor_participant else None,
            user_is_participant=actor_participant is not None,
            user_has_pending_invite=any(
                invite.invitee_user_id == actor_user_id for invite in pending_invites
            ),
            lifecycle=lifecycle,
            included_basic_land_fallback_set=included_basic_land_fallback_set,
            rules=rules,
            min_season_pack_count=_pack_count_floor(largest_pool, season.season_pack_count),
            min_initial_pack_count=_pack_count_floor(
                largest_pre_week_one, season.initial_pack_count
            ),
            initial_pack_count_locked=_initial_pack_count_locked(season, _business_today()),
            can_cancel=can_cancel,
        )
    except Exception:
        await db.rollback()
        raise

async def _load_season_lifecycle_conflict(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    lifecycle_window: tuple[date, date],
) -> Season | None:
    # Saves of an existing season lock its row before this; create holds no season row yet. So
    # nothing that waits here holds a row the lock's holder needs.
    await db.execute(_SEASON_WINDOW_LOCK)
    # Relies on READ COMMITTED (PostgreSQL's default): this read's snapshot is taken after the
    # lock. populate_existing refreshes seasons this session already loaded, but would not renew
    # a REPEATABLE READ snapshot.
    result = await db.execute(
        select(Season)
        .where(
            Season.id != season_id,
            Season.status.in_(RESERVED_LIFECYCLE_STATUSES),
        )
        .execution_options(populate_existing=True)
    )
    candidates = cast(list[Season], result.scalars().all())
    for candidate in candidates:
        candidate_window = _season_lifecycle_window(candidate)
        if candidate_window is not None and _windows_overlap(lifecycle_window, candidate_window):
            return candidate
    return None

async def _validate_lifecycle_window_available(
    db: SeasonDbSession,
    *,
    season: Season,
) -> None:
    lifecycle_window = _season_lifecycle_window(season)
    if lifecycle_window is None:
        return
    conflict = await _load_season_lifecycle_conflict(
        db,
        season_id=season.id,
        lifecycle_window=lifecycle_window,
    )
    if conflict is not None:
        raise SeasonConflictError()

async def publish_season(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
    commit: bool = True,
) -> SeasonDetailResult:
    try:
        timestamp = utc_now()
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if season.status is not SeasonStatus.DRAFT:
            raise SeasonValidationError(
                code="season_already_published",
                message="Only draft seasons can be published.",
            )

        blockers = _publish_blockers(season)
        if blockers:
            raise SeasonValidationError(
                code="season_publish_blocked",
                message=_publish_blocked_message(blockers),
            )
        if season.selected_set_id is None:
            raise SelectedSetNotFoundError()
        selected_set = await _load_allowed_set(db, set_id=season.selected_set_id)
        if selected_set is None:
            raise SelectedSetNotFoundError()
        # Every additional set must still be in play, not only the secondary one (D-118);
        # a legacy secondary set, with no additional-set rows, is checked below.
        additional_sets = await _load_season_additional_sets(db, season_id=season.id)
        if any(not set_record.is_allowed_for_beta for set_record in additional_sets):
            raise SelectedSetNotFoundError()
        secondary_selected_set = (
            await _load_allowed_set(db, set_id=season.secondary_selected_set_id)
            if season.secondary_selected_set_id is not None
            else None
        )
        if season.secondary_selected_set_id is not None and secondary_selected_set is None:
            raise SelectedSetNotFoundError()

        if season.playoff_start_date is not None and season.playoff_end_date is None:
            season.playoff_end_date = derive_playoff_end_date(
                playoff_start_date=season.playoff_start_date,
                player_count=season.participant_limit,
            )
        _validate_settings(
            season_start_date=season.season_start_date,
            season_end_date=season.season_end_date,
            playoff_start_date=season.playoff_start_date,
            playoff_end_date=season.playoff_end_date,
            playoff_slots=season.playoff_slots,
            participant_limit=season.participant_limit,
            deck_minimum_size=season.deck_minimum_size,
            initial_pack_count=season.initial_pack_count,
            season_pack_count=season.season_pack_count,
            secondary_selected_set_id=season.secondary_selected_set_id,
            secondary_season_pack_count=season.secondary_season_pack_count,
            max_copies_per_card=season.max_copies_per_card,
            business_timezone=season.business_timezone,
        )

        lifecycle_window = _season_lifecycle_window(season)
        if lifecycle_window is None:
            raise SeasonValidationError(
                code="season_publish_blocked",
                message="Set the season and playoff dates before publishing.",
            )
        conflict = await _load_season_lifecycle_conflict(
            db,
            season_id=season.id,
            lifecycle_window=lifecycle_window,
        )
        if conflict is not None:
            raise SeasonConflictError()

        if (
            season.season_start_date is not None
            and _business_today(timestamp) < season.season_start_date
        ):
            season.status = SeasonStatus.SCHEDULED
        else:
            season.status = SeasonStatus.ACTIVE
        # A season that started before today opens in catch-up, so its past rounds can be entered.
        season.catch_up = (
            season.season_start_date is not None
            and season.season_start_date < _business_today(timestamp)
        )
        season.published_at = timestamp
        season.published_by_user_id = actor_user_id
        # Set here, not left to the column's onupdate, so the answer's settings version is loaded.
        season.updated_at = real_utc_now()
        await db.flush()

        await write_audit_event(
            db,
            action="season.publish",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "status": season.status.value,
                "selected_set_code": selected_set.code,
                "secondary_selected_set_code": (
                    secondary_selected_set.code if secondary_selected_set is not None else None
                ),
                "playoff_end_date": (
                    season.playoff_end_date.isoformat()
                    if season.playoff_end_date is not None
                    else None
                ),
            },
        )
        if commit:
            await db.commit()
        return await _build_detail_result(
            db,
            season=season,
            selected_set=selected_set,
            actor_user_id=actor_user_id,
        )
    except Exception:
        await db.rollback()
        raise

async def archive_season(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
) -> SeasonDetailResult:
    try:
        timestamp = utc_now()
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if season.in_catch_up:
            raise SeasonInCatchUpError()
        lifecycle = _lifecycle_state(season, now=timestamp)
        if not lifecycle.can_archive:
            raise SeasonValidationError(
                code="season_archive_not_allowed",
                message="Season cannot be archived until after playoff end date.",
            )
        selected_set = (
            await _load_allowed_set(db, set_id=season.selected_set_id, held=True)
            if season.selected_set_id is not None
            else None
        )
        if selected_set is None:
            raise SelectedSetNotFoundError()

        if season.regular_season_finalized_at is None:
            season.regular_season_finalized_at = timestamp
            season.regular_season_finalized_by_user_id = actor_user_id
        # Finalizing the playoffs already moved a completed season's cards into the Vaults.
        season_already_ended = season.status in ENDED_SEASON_STATUSES
        season.status = SeasonStatus.ARCHIVED
        season.archived_at = timestamp
        season.archived_by_user_id = actor_user_id
        # Set here, not left to the column's onupdate, so the answer's settings version is loaded.
        season.updated_at = real_utc_now()
        await _expire_pending_invites(db, season_id=season.id)
        await db.flush()
        if not season_already_ended:
            await move_ended_season_cards_to_profile_vaults(
                db, season_id=season.id, timestamp=timestamp
            )

        await write_audit_event(
            db,
            action="season.archive",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "snapshot_hooks": ["regular_season", "playoffs"],
                "previous_phase": lifecycle.phase,
            },
        )
        await db.commit()
        return await _build_detail_result(
            db,
            season=season,
            selected_set=selected_set,
            actor_user_id=actor_user_id,
        )
    except Exception:
        await db.rollback()
        raise


async def finish_catch_up(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
) -> SeasonDetailResult:
    """End catch-up for good: from now on dates lock settings, rounds and Weekly Adds again."""
    try:
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if not season.in_catch_up:
            raise SeasonNotInCatchUpError()
        selected_set = (
            await _load_allowed_set(db, set_id=season.selected_set_id, held=True)
            if season.selected_set_id is not None
            else None
        )

        season.catch_up_finished_at = utc_now()
        # Set here, not left to the column's onupdate, so the answer's settings version is loaded.
        season.updated_at = real_utc_now()
        # Catch-up held joining open; past the first week's cutoff it now closes (#953).
        if not _season_participation_window_open(season):
            await _expire_pending_invites(db, season_id=season.id)
        await db.flush()
        await write_audit_event(
            db,
            action="season.catch_up_finish",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=season.id,
            request_id=request_id,
        )
        await db.commit()
        return await _build_detail_result(
            db,
            season=season,
            selected_set=selected_set,
            actor_user_id=actor_user_id,
        )
    except Exception:
        await db.rollback()
        raise


async def get_catch_up_status(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
) -> SeasonCatchUpResult:
    """List what is still unentered for the weeks that have ended, for the finish dialog."""
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonNotFoundError()
    await _require_commissioner_or_admin(
        db,
        season_id=season.id,
        actor_user_id=actor_user_id,
        actor_is_admin=actor_is_admin,
    )
    if not season.in_catch_up:
        raise SeasonNotInCatchUpError()

    today = _business_today()
    start = season.season_start_date
    # A past week has ended, the day its Weekly Add would close outside catch-up.
    past_weeks = (
        tuple(
            week
            for week in range(1, _catch_up_current_week(season, today) + 1)
            if start + timedelta(weeks=week) <= today
        )
        if start is not None
        else ()
    )

    player_one, player_two = aliased(User), aliased(User)
    match_rows = (
        await db.execute(
            select(
                SeasonMatch.id,
                SeasonScheduleRound.round_number,
                player_one.username,
                player_one.display_name,
                player_two.username,
                player_two.display_name,
            )
            .join(SeasonScheduleRound, SeasonMatch.round_id == SeasonScheduleRound.id)
            .join(SeasonSchedule, SeasonMatch.schedule_id == SeasonSchedule.id)
            .join(player_one, SeasonMatch.player_one_user_id == player_one.id)
            .join(player_two, SeasonMatch.player_two_user_id == player_two.id)
            .where(
                SeasonSchedule.season_id == season.id,
                SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
                SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
                SeasonScheduleRound.round_number <= len(past_weeks),
                SeasonMatch.is_bye.is_(False),
                # A confirmed or forfeit result completes the match; a cancelled one needs none.
                SeasonMatch.status == SeasonMatchStatus.SCHEDULED,
            )
            .order_by(SeasonScheduleRound.round_number, player_one.username, player_two.username)
        )
    ).all()
    participant_rows = (
        await db.execute(
            select(SeasonParticipant, User)
            .join(User, User.id == SeasonParticipant.user_id)
            .where(
                SeasonParticipant.season_id == season.id,
                SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
            )
            .order_by(User.username)
        )
    ).all()
    saved_weeks = {
        (user_id, week_number)
        for user_id, week_number in (
            await db.execute(
                select(
                    SeasonCardPoolWeeklyIntakeEntry.user_id,
                    SeasonCardPoolWeeklyIntakeEntry.week_number,
                )
                .where(SeasonCardPoolWeeklyIntakeEntry.season_id == season.id)
                .distinct()
            )
        ).all()
    }

    missing_weekly_adds: list[SeasonCatchUpMissingWeeklyAdd] = []
    for participant, user in participant_rows:
        if not _participant_counts_as_member(season, participant):
            continue
        # A week with no allowance left (no pack earned, or the pool is full) cannot be
        # saved, so it is not missing (#422).
        # shortcut: up to four queries per unsaved week and player, batch them if that grows.
        missing_weeks = [
            week
            for week in past_weeks
            if (user.id, week) not in saved_weeks
            and (
                await _weekly_intake_allowance_for_owner(
                    db,
                    season=season,
                    owner_user_id=user.id,
                    week_number=week,
                )
            ).eligible
        ]
        if missing_weeks:
            missing_weekly_adds.append(
                SeasonCatchUpMissingWeeklyAdd(
                    user_id=user.id,
                    display_name=_user_name(user.display_name, user.username),
                    week_numbers=tuple(missing_weeks),
                )
            )
    return SeasonCatchUpResult(
        missing_results=tuple(
            SeasonCatchUpMissingResult(
                match_id=match_id,
                round_number=round_number,
                player_one_name=_user_name(one_display_name, one_username),
                player_two_name=_user_name(two_display_name, two_username),
            )
            for (
                match_id,
                round_number,
                one_username,
                one_display_name,
                two_username,
                two_display_name,
            ) in match_rows
        ),
        missing_weekly_adds=tuple(missing_weekly_adds),
    )

async def _add_rules_version(
    db: SeasonDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    rules_text: str,
    request_id: str | None,
) -> SeasonRulesState:
    version = SeasonRulesVersion(
        id=uuid.uuid4(),
        season_id=season.id,
        rules_text=rules_text,
        created_by_user_id=actor_user_id,
        # Real time, not the sandbox clock: the newest version must stay the current rules.
        created_at=real_utc_now(),
    )
    db.add(version)
    await db.flush()
    await write_audit_event(
        db,
        action="season.rules_update",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=actor_user_id,
        resource_type="season",
        resource_id=season.id,
        season_id=season.id,
        request_id=request_id,
        metadata={"rules_version_id": str(version.id), "rules_length": len(rules_text)},
    )
    return await _rules_state(db, version)

async def save_season_rules(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    rules_text: str,
    rules_version: str | None,
    request_id: str | None = None,
) -> SeasonRulesState | None:
    try:
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        # Unlike settings, rules have no date locks: only an archived season is closed.
        if season.status is SeasonStatus.ARCHIVED:
            raise SeasonValidationError(
                code="season_archived",
                message="Archived season rules cannot be changed.",
            )
        latest = await _load_latest_rules_version(db, season_id=season.id)
        # An editor opened before another save, or one that sends no version, would put older
        # rules back and notify every player again (#969). "" is the version before any rules.
        if rules_version is None or rules_version != (str(latest.id) if latest else ""):
            raise SeasonRulesStaleError()
        if rules_text == (latest.rules_text if latest is not None else ""):
            return await _rules_state(db, latest) if latest is not None else None

        rules = await _add_rules_version(
            db,
            season=season,
            actor_user_id=actor_user_id,
            rules_text=rules_text,
            request_id=request_id,
        )
        for participant in await _load_active_participants(db, season_id=season.id):
            if participant.user_id == actor_user_id:
                continue
            await _notify_user(
                db,
                user_id=participant.user_id,
                season_id=season.id,
                actor_user_id=actor_user_id,
                notification_type=NotificationType.SEASON_RULES_UPDATED,
                title="Season rules updated",
                body=f"{rules.updated_by_name} updated the rules for {season.name}.",
                resource_type="season",
                resource_id=season.id,
                metadata={
                    "season_name": season.name,
                    "updated_by_display_name": rules.updated_by_name,
                },
            )
        await db.commit()
        return rules
    except Exception:
        await db.rollback()
        raise

async def _load_rules_season(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    actor_permissions: tuple[str, ...],
) -> Season:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonNotFoundError()
    actor_participant = await _require_commissioner_or_admin(
        db,
        season_id=season.id,
        actor_user_id=actor_user_id,
        actor_is_admin=actor_is_admin,
    )
    if not actor_is_admin and not _commissioner_with_key(
        actor_participant, actor_permissions, "season_settings.write"
    ):
        raise SeasonForbiddenError()
    return season

async def list_season_rules_versions(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    actor_permissions: tuple[str, ...] = (),
) -> list[SeasonRulesVersionResult]:
    season = await _load_rules_season(
        db,
        season_id=season_id,
        actor_user_id=actor_user_id,
        actor_is_admin=actor_is_admin,
        actor_permissions=actor_permissions,
    )
    # shortcut: unpaged, fine for the few dozen saves a season gets; page it if that grows.
    result = await db.execute(
        select(
            SeasonRulesVersion.id,
            SeasonRulesVersion.created_at,
            User.display_name,
            User.username,
        )
        .join(User, User.id == SeasonRulesVersion.created_by_user_id)
        .where(SeasonRulesVersion.season_id == season.id)
        .order_by(SeasonRulesVersion.created_at.desc(), SeasonRulesVersion.id.desc())
    )
    return [
        SeasonRulesVersionResult(
            id=version_id,
            created_at=created_at,
            created_by_name=_user_name(display_name, username),
        )
        for version_id, created_at, display_name, username in result.all()
    ]

async def get_season_rules_version(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    version_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    actor_permissions: tuple[str, ...] = (),
) -> SeasonRulesVersionResult:
    season = await _load_rules_season(
        db,
        season_id=season_id,
        actor_user_id=actor_user_id,
        actor_is_admin=actor_is_admin,
        actor_permissions=actor_permissions,
    )
    result = await db.execute(
        select(SeasonRulesVersion, User.display_name, User.username)
        .join(User, User.id == SeasonRulesVersion.created_by_user_id)
        .where(SeasonRulesVersion.id == version_id, SeasonRulesVersion.season_id == season.id)
    )
    row = next(iter(result.all()), None)
    if row is None:
        raise SeasonServiceError(
            status_code=404,
            code="season_rules_version_not_found",
            message="Season rules version not found.",
        )
    version, display_name, username = row
    return SeasonRulesVersionResult(
        id=version.id,
        created_at=version.created_at,
        created_by_name=_user_name(display_name, username),
        rules_text=version.rules_text,
    )

async def list_season_rules_copy_sources(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    actor_permissions: tuple[str, ...] = (),
    exclude_season_id: uuid.UUID | None = None,
) -> list[SeasonRulesCopySourceResult]:
    """Seasons the actor manages whose current rules are not blank, newest rules first."""
    if not actor_is_admin and not has_permission(actor_permissions, "season_settings.write"):
        return []  # no seat counts without the key: a removed commissioner is a player (#902)
    other_versions = aliased(SeasonRulesVersion)
    latest_created_at = (
        select(func.max(other_versions.created_at))
        .where(other_versions.season_id == SeasonRulesVersion.season_id)
        .scalar_subquery()
    )
    statement = (
        select(Season.id, Season.name, SeasonRulesVersion.created_at)
        .join(SeasonRulesVersion, SeasonRulesVersion.season_id == Season.id)
        .where(
            SeasonRulesVersion.created_at == latest_created_at,
            SeasonRulesVersion.rules_text.regexp_match(r"\S"),
        )
        .order_by(SeasonRulesVersion.created_at.desc(), Season.name.asc())
    )
    if not actor_is_admin:
        statement = statement.join(
            SeasonParticipant,
            (SeasonParticipant.season_id == Season.id)
            & (SeasonParticipant.user_id == actor_user_id)
            & (SeasonParticipant.role == SeasonParticipantRole.COMMISSIONER)
            & (SeasonParticipant.status == SeasonParticipantStatus.ACTIVE),
        )
    if exclude_season_id is not None:
        statement = statement.where(Season.id != exclude_season_id)
    result = await db.execute(statement)
    return [
        SeasonRulesCopySourceResult(
            season_id=season_id, season_name=season_name, rules_updated_at=updated_at
        )
        for season_id, season_name, updated_at in result.all()
    ]

__all__ = [
    "archive_season",
    "cancel_upcoming_season",
    "create_season",
    "delete_draft_season",
    "finish_catch_up",
    "get_catch_up_status",
    "get_create_season_defaults",
    "get_season_detail",
    "get_season_rules_version",
    "list_commissioner_draft_seasons",
    "list_commissioner_upcoming_seasons",
    "list_season_rules_copy_sources",
    "list_season_rules_versions",
    "publish_season",
    "save_season_rules",
    "update_season_settings",
]
