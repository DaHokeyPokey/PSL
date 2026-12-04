from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol, cast

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole, Role, UserRole
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import CardSearchResult
from app.modules.decks.models import SeasonDeck, SeasonDeckCard
from app.modules.seasons.models import (
    NotificationType,
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.shared import MatchNotice, _load_match_notice, _notify_user
from app.modules.seasons.standings import StandingRow, build_regular_season_standings
from app.modules.users.models import User, UserStatus
from app.modules.vault.services import weekly_adds_opened_by_result


class ResultDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
        pass

    async def flush(self) -> None:
        pass

    async def commit(self) -> None:
        pass

    async def rollback(self) -> None:
        pass


@dataclass(frozen=True, kw_only=True)
class MatchResultScore:
    winner_user_id: uuid.UUID
    player_one_game_wins: int
    player_two_game_wins: int


@dataclass(frozen=True, kw_only=True)
class SubmittedDeckCardResult:
    snapshot: SeasonResultSubmissionDeckCard
    # The snapshot's printing, so the match page shows the card without a card search (#468).
    printing: CardSearchResult


@dataclass(frozen=True, kw_only=True)
class MatchResultContext:
    result: SeasonMatchResult
    all_submissions: tuple[SeasonResultSubmission, ...]
    visible_submissions: tuple[SeasonResultSubmission, ...]
    submitted_deck_cards: dict[uuid.UUID, tuple[SubmittedDeckCardResult, ...]] = field(
        default_factory=dict
    )
    # The deck's name now, for the same submissions as submitted_deck_cards; None once the deck is gone.
    current_deck_names: dict[uuid.UUID, str | None] = field(default_factory=dict)


class ResultServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class ResultNotFoundError(ResultServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=404, code="result_not_found", message="Result not found.")


class ResultForbiddenError(ResultServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=403,
            code="result_permission_denied",
            message="Result permission denied.",
        )


class ResultValidationError(ResultServiceError, ValueError):
    def __init__(
        self,
        blockers: tuple[str, ...],
        *,
        code: str = "result_validation_failed",
        message: str = "Result validation failed.",
    ) -> None:
        ResultServiceError.__init__(self, status_code=422, code=code, message=message)
        self.blockers = blockers


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


def _is_manager(
    actor_global_roles: tuple[GlobalRole, ...],
    actor_participant: SeasonParticipant | None,
) -> bool:
    return _is_admin(actor_global_roles) or (
        actor_participant is not None
        and actor_participant.role is SeasonParticipantRole.COMMISSIONER
    )


def _score_tuple(score: MatchResultScore) -> tuple[uuid.UUID, int, int]:
    return (score.winner_user_id, score.player_one_game_wins, score.player_two_game_wins)


def _submission_score(submission: SeasonResultSubmission) -> MatchResultScore:
    return MatchResultScore(
        winner_user_id=submission.winner_user_id,
        player_one_game_wins=submission.player_one_game_wins,
        player_two_game_wins=submission.player_two_game_wins,
    )


def _validate_score(*, match: SeasonMatch, score: MatchResultScore) -> None:
    if match.is_bye:
        raise ResultValidationError(("bye_not_result_eligible",))
    if match.player_one_user_id is None or match.player_two_user_id is None:
        raise ResultValidationError(("match_players_required",))
    if score.winner_user_id not in {match.player_one_user_id, match.player_two_user_id}:
        raise ResultValidationError(("winner_must_be_match_participant",))
    valid_scores = {(2, 0), (2, 1), (0, 2), (1, 2)}
    score_pair = (score.player_one_game_wins, score.player_two_game_wins)
    if score_pair not in valid_scores:
        raise ResultValidationError(("invalid_best_of_three_score",))
    if score.winner_user_id == match.player_one_user_id and score.player_one_game_wins != 2:
        raise ResultValidationError(("winner_score_mismatch",))
    if score.winner_user_id == match.player_two_user_id and score.player_two_game_wins != 2:
        raise ResultValidationError(("winner_score_mismatch",))


def _visible_submissions(
    *,
    result: SeasonMatchResult,
    submissions: tuple[SeasonResultSubmission, ...],
    actor_user_id: uuid.UUID,
    actor_is_manager: bool,
) -> tuple[SeasonResultSubmission, ...]:
    if actor_is_manager or result.status in {
        SeasonMatchResultStatus.CONFIRMED,
        SeasonMatchResultStatus.DISPUTED,
        SeasonMatchResultStatus.FORFEIT,
        SeasonMatchResultStatus.CANCELLED,
    }:
        return submissions
    return tuple(submission for submission in submissions if submission.user_id == actor_user_id)


# The decks played show once a result is confirmed; before that a player sees only their own,
# and managers also see both in a dispute (D-115).
def _deck_visible_submissions(
    *,
    result: SeasonMatchResult,
    submissions: tuple[SeasonResultSubmission, ...],
    actor_user_id: uuid.UUID,
    actor_is_manager: bool,
) -> tuple[SeasonResultSubmission, ...]:
    if result.status is SeasonMatchResultStatus.CONFIRMED or (
        actor_is_manager and result.status is SeasonMatchResultStatus.DISPUTED
    ):
        return submissions
    return tuple(submission for submission in submissions if submission.user_id == actor_user_id)


async def _load_season(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    for_update: bool = False,
) -> Season | None:
    statement = select(Season).where(Season.id == season_id)
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(Season | None, result.scalars().first())


async def _load_published_schedule(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    kind: SeasonScheduleKind = SeasonScheduleKind.REGULAR_SEASON,
) -> SeasonSchedule | None:
    result = await db.execute(
        select(SeasonSchedule).where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == kind,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
        )
    )
    return cast(SeasonSchedule | None, result.scalars().first())


async def _load_schedule(
    db: ResultDbSession,
    *,
    schedule_id: uuid.UUID,
) -> SeasonSchedule | None:
    result = await db.execute(select(SeasonSchedule).where(SeasonSchedule.id == schedule_id))
    return cast(SeasonSchedule | None, result.scalars().first())


async def _load_match(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    for_update: bool = False,
) -> SeasonMatch | None:
    statement = select(SeasonMatch).where(
        SeasonMatch.id == match_id,
        SeasonMatch.season_id == season_id,
    )
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonMatch | None, result.scalars().first())


async def _load_season_deck(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    season_deck_id: uuid.UUID,
) -> SeasonDeck | None:
    result = await db.execute(
        select(SeasonDeck).where(
            SeasonDeck.id == season_deck_id,
            SeasonDeck.season_id == season_id,
            SeasonDeck.user_id == user_id,
        )
    )
    return cast(SeasonDeck | None, result.scalars().first())


async def _load_deck_card_snapshot_rows(
    db: ResultDbSession,
    *,
    season_deck_id: uuid.UUID,
) -> tuple[Any, ...]:
    result = await db.execute(
        select(CardPrinting, ScryfallSet)
        .select_from(SeasonDeckCard)
        .join(CardPrinting, CardPrinting.id == SeasonDeckCard.card_printing_id)
        .join(ScryfallSet, ScryfallSet.id == CardPrinting.set_id)
        .where(SeasonDeckCard.season_deck_id == season_deck_id)
    )
    return tuple(result.all())


async def _load_submission_deck_cards(
    db: ResultDbSession,
    *,
    submission_ids: tuple[uuid.UUID, ...],
) -> tuple[
    dict[uuid.UUID, tuple[SubmittedDeckCardResult, ...]],
    dict[uuid.UUID, str | None],
]:
    """The snapshot cards and each deck's current name, keyed by submission, in one query."""
    if not submission_ids:
        return {}, {}
    result = await db.execute(
        select(
            SeasonResultSubmission.id,
            SeasonDeck.name,
            SeasonResultSubmissionDeckCard,
            CardPrinting,
            ScryfallSet,
        )
        .select_from(SeasonResultSubmission)
        # Outer joins keep a deck with no cards, and leave the name empty once the deck is gone.
        .outerjoin(SeasonDeck, SeasonDeck.id == SeasonResultSubmission.season_deck_id)
        .outerjoin(
            SeasonResultSubmissionDeckCard,
            SeasonResultSubmissionDeckCard.submission_id == SeasonResultSubmission.id,
        )
        .outerjoin(CardPrinting, CardPrinting.id == SeasonResultSubmissionDeckCard.card_printing_id)
        .outerjoin(ScryfallSet, ScryfallSet.id == CardPrinting.set_id)
        .where(SeasonResultSubmission.id.in_(submission_ids))
    )
    cards_by_submission: dict[uuid.UUID, list[SubmittedDeckCardResult]] = {}
    current_deck_names: dict[uuid.UUID, str | None] = {}
    for submission_id, deck_name, snapshot, card, set_record in result.all():
        current_deck_names[submission_id] = deck_name
        if snapshot is not None:
            cards_by_submission.setdefault(submission_id, []).append(
                SubmittedDeckCardResult(
                    snapshot=snapshot,
                    printing=CardSearchResult(card=card, set_record=set_record),
                )
            )
    # One entry per requested submission, so the response shows each of those decks, even one with no rows.
    return (
        {
            submission_id: tuple(cards_by_submission.get(submission_id, ()))
            for submission_id in submission_ids
        },
        {submission_id: current_deck_names.get(submission_id) for submission_id in submission_ids},
    )


async def _load_active_participant(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> SeasonParticipant | None:
    result = await db.execute(
        select(SeasonParticipant).where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
    )
    return cast(SeasonParticipant | None, result.scalars().first())


async def _load_active_participants(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
) -> tuple[SeasonParticipant, ...]:
    result = await db.execute(
        select(SeasonParticipant)
        .where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(SeasonParticipant.joined_at.asc(), SeasonParticipant.id.asc())
    )
    return tuple(cast(list[SeasonParticipant], result.scalars().all()))


async def _load_match_result(
    db: ResultDbSession,
    *,
    match_id: uuid.UUID,
    for_update: bool = False,
) -> SeasonMatchResult | None:
    statement = select(SeasonMatchResult).where(SeasonMatchResult.match_id == match_id)
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonMatchResult | None, result.scalars().first())


async def _load_user_submission(
    db: ResultDbSession,
    *,
    match_id: uuid.UUID,
    user_id: uuid.UUID,
    attempt_number: int,
) -> SeasonResultSubmission | None:
    result = await db.execute(
        select(SeasonResultSubmission).where(
            SeasonResultSubmission.match_id == match_id,
            SeasonResultSubmission.user_id == user_id,
            SeasonResultSubmission.attempt_number == attempt_number,
        )
    )
    return cast(SeasonResultSubmission | None, result.scalars().first())


async def _load_attempt_submissions(
    db: ResultDbSession,
    *,
    match_id: uuid.UUID,
    attempt_number: int,
) -> tuple[SeasonResultSubmission, ...]:
    result = await db.execute(
        select(SeasonResultSubmission)
        .where(
            SeasonResultSubmission.match_id == match_id,
            SeasonResultSubmission.attempt_number == attempt_number,
        )
        .order_by(SeasonResultSubmission.submitted_at.asc(), SeasonResultSubmission.id.asc())
    )
    return tuple(cast(list[SeasonResultSubmission], result.scalars().all()))


async def _load_submission_by_id(
    db: ResultDbSession,
    *,
    submission_id: uuid.UUID,
    match_id: uuid.UUID,
    attempt_number: int,
) -> SeasonResultSubmission | None:
    result = await db.execute(
        select(SeasonResultSubmission).where(
            SeasonResultSubmission.id == submission_id,
            SeasonResultSubmission.match_id == match_id,
            SeasonResultSubmission.attempt_number == attempt_number,
        )
    )
    return cast(SeasonResultSubmission | None, result.scalars().first())


def _require_match_participant(match: SeasonMatch, *, actor_user_id: uuid.UUID) -> None:
    if actor_user_id not in {match.player_one_user_id, match.player_two_user_id}:
        raise ResultForbiddenError()


async def _require_member_or_admin(
    db: ResultDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> SeasonParticipant | None:
    participant = await _load_active_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if participant is None and not _is_admin(actor_global_roles):
        raise ResultNotFoundError()
    return participant


async def _require_manager_or_admin(
    db: ResultDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> SeasonParticipant | None:
    participant = await _require_member_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    if _is_admin(actor_global_roles):
        return participant
    if participant is None or participant.role is not SeasonParticipantRole.COMMISSIONER:
        raise ResultForbiddenError()
    return participant


async def _load_active_manager_user_ids(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
) -> set[uuid.UUID]:
    active_participants = await _load_active_participants(db, season_id=season_id)
    manager_user_ids = {
        participant.user_id
        for participant in active_participants
        if participant.role is SeasonParticipantRole.COMMISSIONER
    }
    result = await db.execute(
        select(User)
        .join(UserRole, UserRole.user_id == User.id)
        .join(Role, Role.id == UserRole.role_id)
        .where(
            Role.is_admin_role.is_(True),
            UserRole.revoked_at.is_(None),
            User.status == UserStatus.ACTIVE,
        )
    )
    admin_users = cast(list[User], result.scalars().all())
    manager_user_ids.update(user.id for user in admin_users)
    return manager_user_ids


async def _notify_match_recipients(
    db: ResultDbSession,
    *,
    season: Season,
    schedule: SeasonSchedule,
    match: SeasonMatch,
    actor_user_id: uuid.UUID,
    notification_type: NotificationType,
    title: str,
    body: str,
    metadata: dict[str, object],
    result: SeasonMatchResult | None = None,
    final_result_at: datetime | None = None,
) -> None:
    """body: a MatchNotice.describe template; {outcome} reads the result's winner and score.
    final_result_at: when the match got a final result, which opens Weekly Adds (#451)."""
    if match.player_one_user_id is None or match.player_two_user_id is None:
        raise ResultValidationError(("match_players_required",))
    if season.in_catch_up and schedule.kind is not SeasonScheduleKind.PLAYOFF:
        # Catch-up regular-season results are silent; disputes still show on the dashboard and
        # audits are written. Playoff results notify as always.
        return
    notice = await _load_match_notice(
        db,
        match=match,
        players=(match.player_one_user_id, match.player_two_user_id),
        schedule_kind=schedule.kind,
    )
    outcome = _result_outcome(notice, result) if result is not None else ""
    recipient_user_ids = {match.player_one_user_id, match.player_two_user_id}
    recipient_user_ids.update(await _load_active_manager_user_ids(db, season_id=season.id))
    recipient_user_ids.discard(actor_user_id)
    opened_weeks = (
        await weekly_adds_opened_by_result(
            db, season=season, match=match, timestamp=final_result_at
        )
        if final_result_at is not None and schedule.kind is SeasonScheduleKind.REGULAR_SEASON
        else {}
    )
    if actor_user_id in opened_weeks:
        # A player whose own action finalizes the result still hears which Weekly Adds it
        # opened for them (AID-334).
        recipient_user_ids.add(actor_user_id)
    for user_id in sorted(recipient_user_ids, key=str):
        text = notice.describe(body, recipient_user_id=user_id, outcome=outcome)
        weeks = opened_weeks.get(user_id)
        await _notify_user(
            db,
            user_id=user_id,
            season_id=season.id,
            actor_user_id=actor_user_id,
            notification_type=notification_type,
            title=title,
            body=text if weeks is None else f"{text} {_weekly_adds_open_line(weeks)}",
            resource_type="season_match",
            resource_id=match.id,
            metadata=metadata,
        )


def _result_outcome(notice: MatchNotice, result: SeasonMatchResult) -> str:
    # "Bea won 2-1", or "Bea won by forfeit": a final result always has a winner.
    winner = notice.name(cast(uuid.UUID, result.winner_user_id))
    if result.status is SeasonMatchResultStatus.FORFEIT:
        return f"{winner} won by forfeit"
    games = sorted((result.player_one_game_wins or 0, result.player_two_game_wins or 0))
    return f"{winner} won {games[1]}-{games[0]}"


def _weekly_adds_open_line(weeks: tuple[int, ...]) -> str:
    # Stored week N + 1 is Week N.
    names = [f"Week {week - 1}" for week in weeks]
    if len(names) == 1:
        return f"Your {names[0]} Weekly Add is open."
    return f"Your {', '.join(names[:-1])} and {names[-1]} Weekly Adds are open."


def _create_pending_result(
    *,
    season: Season,
    schedule: SeasonSchedule,
    match: SeasonMatch,
) -> SeasonMatchResult:
    return SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.PENDING,
        attempt_number=1,
    )


def _apply_confirmed_score(
    *,
    result: SeasonMatchResult,
    match: SeasonMatch,
    score: MatchResultScore,
    actor_user_id: uuid.UUID | None,
    status: SeasonMatchResultStatus,
    source: str,
    timestamp: Any,
) -> None:
    result.status = status
    result.winner_user_id = score.winner_user_id
    result.player_one_game_wins = score.player_one_game_wins
    result.player_two_game_wins = score.player_two_game_wins
    result.resolved_by_user_id = actor_user_id
    result.resolved_at = timestamp
    result.resolution_source = source
    match.status = (
        SeasonMatchStatus.FORFEIT
        if status is SeasonMatchResultStatus.FORFEIT
        else SeasonMatchStatus.COMPLETED
    )


def _clear_result_resolution(result: SeasonMatchResult) -> None:
    result.winner_user_id = None
    result.player_one_game_wins = None
    result.player_two_game_wins = None
    result.resolved_by_user_id = None
    result.resolved_at = None
    result.resolution_source = None


def _playoff_locked_error(blockers: tuple[str, ...]) -> ResultValidationError:
    return ResultValidationError(
        blockers,
        code="playoff_result_locked",
        message="This playoff result can't change once a later match has started or the bracket is final.",
    )


def _refuse_locked_regular_season(*, season: Season, schedule: SeasonSchedule) -> None:
    # Publishing the bracket finalizes the regular season (snapshot, seeds); reopening unlocks it.
    if schedule.kind is SeasonScheduleKind.PLAYOFF:
        return
    if season.regular_season_finalized_at is not None or season.status is SeasonStatus.ARCHIVED:
        raise ResultValidationError(
            ("regular_season_finalized",),
            code="regular_season_result_locked",
            message=(
                "Regular-season results can't change once the playoff bracket is published "
                "or the season is archived."
            ),
        )


async def _rewind_playoff_if_needed(
    db: ResultDbSession,
    *,
    schedule: SeasonSchedule,
    match: SeasonMatch,
) -> None:
    if schedule.kind is not SeasonScheduleKind.PLAYOFF:
        return
    from app.modules.seasons.playoffs import PlayoffValidationError, rewind_playoff_match_result

    try:
        await rewind_playoff_match_result(db, match_id=match.id)
    except PlayoffValidationError as error:
        raise _playoff_locked_error(error.blockers) from error


async def _advance_playoff_if_needed(
    db: ResultDbSession,
    *,
    schedule: SeasonSchedule,
    match: SeasonMatch,
    actor_user_id: uuid.UUID | None,
    request_id: str | None,
    timestamp: datetime,
) -> None:
    if schedule.kind is not SeasonScheduleKind.PLAYOFF:
        return
    from app.modules.seasons.playoffs import PlayoffValidationError, advance_playoff_match_result

    try:
        await advance_playoff_match_result(
            db,
            match_id=match.id,
            actor_user_id=actor_user_id,
            request_id=request_id,
            now=timestamp,
            commit=False,
        )
    except PlayoffValidationError as error:
        raise _playoff_locked_error(error.blockers) from error


async def submit_match_result(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    score: MatchResultScore,
    note: str | None = None,
    season_deck_id: uuid.UUID | None = None,
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    try:
        timestamp = now or utc_now()
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise ResultNotFoundError()
        match = await _load_match(
            db,
            season_id=season.id,
            match_id=match_id,
            for_update=True,
        )
        if match is None:
            raise ResultNotFoundError()
        schedule = await _load_schedule(db, schedule_id=match.schedule_id)
        if schedule is None or schedule.status is not SeasonScheduleStatus.PUBLISHED:
            raise ResultNotFoundError()
        actor_participant = await _require_member_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _require_match_participant(match, actor_user_id=actor_user_id)
        _refuse_locked_regular_season(season=season, schedule=schedule)
        _validate_score(match=match, score=score)
        if match.status is not SeasonMatchStatus.SCHEDULED:
            raise ResultValidationError(("match_not_open_for_submission",))

        result = await _load_match_result(db, match_id=match.id, for_update=True)
        if result is None:
            result = _create_pending_result(season=season, schedule=schedule, match=match)
            db.add(result)
        if result.status is not SeasonMatchResultStatus.PENDING:
            raise ResultValidationError(("match_result_not_open_for_submission",))
        existing_submission = await _load_user_submission(
            db,
            match_id=match.id,
            user_id=actor_user_id,
            attempt_number=result.attempt_number,
        )
        if existing_submission is not None:
            raise ResultValidationError(("submitted_result_locked",))
        existing_submissions = await _load_attempt_submissions(
            db,
            match_id=match.id,
            attempt_number=result.attempt_number,
        )
        selected_deck: SeasonDeck | None = None
        deck_snapshot_rows: tuple[Any, ...] = ()
        if season_deck_id is not None:
            selected_deck = await _load_season_deck(
                db,
                season_id=season.id,
                user_id=actor_user_id,
                season_deck_id=season_deck_id,
            )
            if selected_deck is None:
                raise ResultValidationError(("season_deck_not_found",))
            deck_snapshot_rows = await _load_deck_card_snapshot_rows(
                db,
                season_deck_id=selected_deck.id,
            )

        submission = SeasonResultSubmission(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            match_id=match.id,
            user_id=actor_user_id,
            attempt_number=result.attempt_number,
            winner_user_id=score.winner_user_id,
            player_one_game_wins=score.player_one_game_wins,
            player_two_game_wins=score.player_two_game_wins,
            note=note,
            season_deck_id=selected_deck.id if selected_deck is not None else None,
            season_deck_name=selected_deck.name if selected_deck is not None else None,
            submitted_at=timestamp,
        )
        db.add(submission)
        submitted_deck_cards: list[SubmittedDeckCardResult] = []
        for card, set_record in deck_snapshot_rows:
            snapshot_card = SeasonResultSubmissionDeckCard(
                id=uuid.uuid4(),
                season_id=season.id,
                schedule_id=schedule.id,
                match_id=match.id,
                submission_id=submission.id,
                season_deck_id=selected_deck.id if selected_deck is not None else season_deck_id,
                card_printing_id=card.id,
                card_name=card.name,
                set_code=set_record.code,
                collector_number=card.collector_number,
            )
            db.add(snapshot_card)
            submitted_deck_cards.append(
                SubmittedDeckCardResult(
                    snapshot=snapshot_card,
                    printing=CardSearchResult(card=card, set_record=set_record),
                )
            )
        match.result_activity_started_at = match.result_activity_started_at or timestamp
        all_submissions = tuple((*existing_submissions, submission))
        await db.flush()
        await write_audit_event(
            db,
            action="match.result_submit",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_match",
            resource_id=match.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "match_id": str(match.id),
                "attempt_number": result.attempt_number,
            },
        )

        if len(all_submissions) >= 2:
            first_score = _score_tuple(_submission_score(all_submissions[0]))
            submitted_score = _score_tuple(score)
            if first_score == submitted_score:
                _apply_confirmed_score(
                    result=result,
                    match=match,
                    score=score,
                    actor_user_id=None,
                    status=SeasonMatchResultStatus.CONFIRMED,
                    source="auto_confirm",
                    timestamp=timestamp,
                )
                await _notify_match_recipients(
                    db,
                    season=season,
                    schedule=schedule,
                    match=match,
                    actor_user_id=actor_user_id,
                    notification_type=NotificationType.MATCH_RESULT,
                    title="Match result confirmed",
                    body="The result of {match} is confirmed: {outcome}.",
                    metadata={"match_id": str(match.id), "result_status": "confirmed"},
                    result=result,
                    final_result_at=timestamp,
                )
                await write_audit_event(
                    db,
                    action="match.result_auto_confirm",
                    outcome=AuditOutcome.SUCCEEDED,
                    actor_user_id=None,
                    resource_type="season_match",
                    resource_id=match.id,
                    season_id=season.id,
                    request_id=request_id,
                    metadata={"match_id": str(match.id), "attempt_number": result.attempt_number},
                )
                await _advance_playoff_if_needed(
                    db,
                    schedule=schedule,
                    match=match,
                    actor_user_id=None,
                    request_id=request_id,
                    timestamp=timestamp,
                )
            else:
                result.status = SeasonMatchResultStatus.DISPUTED
                _clear_result_resolution(result)
                await _notify_match_recipients(
                    db,
                    season=season,
                    schedule=schedule,
                    match=match,
                    actor_user_id=actor_user_id,
                    notification_type=NotificationType.MATCH_DISPUTE,
                    title="Match result dispute",
                    body="The results reported for {match} disagree and need review.",
                    metadata={"match_id": str(match.id), "result_status": "disputed"},
                )
                await write_audit_event(
                    db,
                    action="dispute.create",
                    outcome=AuditOutcome.SUCCEEDED,
                    actor_user_id=actor_user_id,
                    resource_type="season_match",
                    resource_id=match.id,
                    season_id=season.id,
                    request_id=request_id,
                    metadata={"match_id": str(match.id), "attempt_number": result.attempt_number},
                )

        # The same decks the match page shows this actor: a commissioner or admin who plays sees both in a dispute.
        actor_is_manager = _is_manager(actor_global_roles, actor_participant)
        other_deck_cards, other_deck_names = await _load_submission_deck_cards(
            db,
            submission_ids=tuple(
                item.id
                for item in _deck_visible_submissions(
                    result=result,
                    submissions=existing_submissions,
                    actor_user_id=actor_user_id,
                    actor_is_manager=actor_is_manager,
                )
            ),
        )
        submitted_deck_cards_by_submission = {
            submission.id: tuple(submitted_deck_cards),
            **other_deck_cards,
        }
        current_deck_names = {
            submission.id: selected_deck.name if selected_deck is not None else None,
            **other_deck_names,
        }

        await db.commit()
        return MatchResultContext(
            result=result,
            all_submissions=all_submissions,
            visible_submissions=_visible_submissions(
                result=result,
                submissions=all_submissions,
                actor_user_id=actor_user_id,
                actor_is_manager=actor_is_manager,
            ),
            submitted_deck_cards=submitted_deck_cards_by_submission,
            current_deck_names=current_deck_names,
        )
    except Exception:
        await db.rollback()
        raise


async def get_match_result_context(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> MatchResultContext:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise ResultNotFoundError()
    match = await _load_match(db, season_id=season.id, match_id=match_id)
    if match is None:
        raise ResultNotFoundError()
    schedule = await _load_schedule(db, schedule_id=match.schedule_id)
    if schedule is None or schedule.status is not SeasonScheduleStatus.PUBLISHED:
        raise ResultNotFoundError()
    actor_participant = await _require_member_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    result = await _load_match_result(db, match_id=match.id)
    if result is None:
        raise ResultNotFoundError()
    submissions = await _load_attempt_submissions(
        db,
        match_id=match.id,
        attempt_number=result.attempt_number,
    )
    actor_is_manager = _is_manager(actor_global_roles, actor_participant)
    visible_submissions = _visible_submissions(
        result=result,
        submissions=submissions,
        actor_user_id=actor_user_id,
        actor_is_manager=actor_is_manager,
    )
    deck_visible_submissions = _deck_visible_submissions(
        result=result,
        submissions=visible_submissions,
        actor_user_id=actor_user_id,
        actor_is_manager=actor_is_manager,
    )
    submitted_deck_cards, current_deck_names = await _load_submission_deck_cards(
        db,
        submission_ids=tuple(submission.id for submission in deck_visible_submissions),
    )
    return MatchResultContext(
        result=result,
        all_submissions=submissions,
        visible_submissions=visible_submissions,
        submitted_deck_cards=submitted_deck_cards,
        current_deck_names=current_deck_names,
    )


async def resolve_match_result(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    score: MatchResultScore | None = None,
    submission_id: uuid.UUID | None = None,
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    try:
        timestamp = now or utc_now()
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise ResultNotFoundError()
        match = await _load_match(
            db,
            season_id=season.id,
            match_id=match_id,
            for_update=True,
        )
        if match is None:
            raise ResultNotFoundError()
        schedule = await _load_schedule(db, schedule_id=match.schedule_id)
        if schedule is None or schedule.status is not SeasonScheduleStatus.PUBLISHED:
            raise ResultNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_locked_regular_season(season=season, schedule=schedule)
        result = await _load_match_result(db, match_id=match.id, for_update=True)
        if result is None:
            result = _create_pending_result(season=season, schedule=schedule, match=match)
            db.add(result)
        if submission_id is not None:
            submission = await _load_submission_by_id(
                db,
                submission_id=submission_id,
                match_id=match.id,
                attempt_number=result.attempt_number,
            )
            if submission is None:
                raise ResultValidationError(("submission_not_found",))
            score = _submission_score(submission)
        if score is None:
            raise ResultValidationError(("resolution_score_required",))
        _validate_score(match=match, score=score)
        _apply_confirmed_score(
            result=result,
            match=match,
            score=score,
            actor_user_id=actor_user_id,
            status=SeasonMatchResultStatus.CONFIRMED,
            source="submission_chosen" if submission_id is not None else "corrected",
            timestamp=timestamp,
        )
        submissions = await _load_attempt_submissions(
            db,
            match_id=match.id,
            attempt_number=result.attempt_number,
        )
        # The result is now confirmed, so the response shows both decks played.
        submitted_deck_cards, current_deck_names = await _load_submission_deck_cards(
            db,
            submission_ids=tuple(submission.id for submission in submissions),
        )
        await db.flush()
        await _notify_match_recipients(
            db,
            season=season,
            schedule=schedule,
            match=match,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.MATCH_RESULT,
            title="Match result resolved",
            body="The result of {match} was resolved: {outcome}.",
            metadata={"match_id": str(match.id), "result_status": result.status.value},
            result=result,
            final_result_at=timestamp,
        )
        await write_audit_event(
            db,
            action="dispute.resolve" if submission_id is not None else "match.result_correct",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_match",
            resource_id=match.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"match_id": str(match.id), "attempt_number": result.attempt_number},
        )
        await _advance_playoff_if_needed(
            db,
            schedule=schedule,
            match=match,
            actor_user_id=actor_user_id,
            request_id=request_id,
            timestamp=timestamp,
        )
        await db.commit()
        return MatchResultContext(
            result=result,
            all_submissions=submissions,
            visible_submissions=submissions,
            submitted_deck_cards=submitted_deck_cards,
            current_deck_names=current_deck_names,
        )
    except Exception:
        await db.rollback()
        raise


async def reset_match_result(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    try:
        timestamp = now or utc_now()
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise ResultNotFoundError()
        match = await _load_match(
            db,
            season_id=season.id,
            match_id=match_id,
            for_update=True,
        )
        if match is None:
            raise ResultNotFoundError()
        schedule = await _load_schedule(db, schedule_id=match.schedule_id)
        if schedule is None or schedule.status is not SeasonScheduleStatus.PUBLISHED:
            raise ResultNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_locked_regular_season(season=season, schedule=schedule)
        result = await _load_match_result(db, match_id=match.id, for_update=True)
        if result is None:
            result = _create_pending_result(season=season, schedule=schedule, match=match)
            db.add(result)
        result.status = SeasonMatchResultStatus.PENDING
        result.attempt_number += 1
        _clear_result_resolution(result)
        match.status = SeasonMatchStatus.SCHEDULED
        match.result_activity_started_at = timestamp
        await _rewind_playoff_if_needed(db, schedule=schedule, match=match)
        await db.flush()
        await _notify_match_recipients(
            db,
            season=season,
            schedule=schedule,
            match=match,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.MATCH_RESULT_RESET,
            title="Match result reset",
            body="The result of {match} was reset. It can be reported again.",
            metadata={"match_id": str(match.id), "result_status": "pending"},
        )
        await write_audit_event(
            db,
            action="dispute.reset",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_match",
            resource_id=match.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"match_id": str(match.id), "attempt_number": result.attempt_number},
        )
        await db.commit()
        return MatchResultContext(result=result, all_submissions=(), visible_submissions=())
    except Exception:
        await db.rollback()
        raise


async def forfeit_match(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    winner_user_id: uuid.UUID,
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    timestamp = now or utc_now()
    season = await _load_season(db, season_id=season_id, for_update=True)
    if season is None:
        raise ResultNotFoundError()
    match = await _load_match(
        db,
        season_id=season.id,
        match_id=match_id,
        for_update=True,
    )
    if match is None:
        raise ResultNotFoundError()
    schedule = await _load_schedule(db, schedule_id=match.schedule_id)
    if schedule is None or schedule.status is not SeasonScheduleStatus.PUBLISHED:
        raise ResultNotFoundError()
    await _require_manager_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    _refuse_locked_regular_season(season=season, schedule=schedule)
    if winner_user_id == match.player_one_user_id:
        score = MatchResultScore(
            winner_user_id=winner_user_id,
            player_one_game_wins=2,
            player_two_game_wins=0,
        )
    elif winner_user_id == match.player_two_user_id:
        score = MatchResultScore(
            winner_user_id=winner_user_id,
            player_one_game_wins=0,
            player_two_game_wins=2,
        )
    else:
        raise ResultValidationError(("winner_must_be_match_participant",))
    return await _resolve_without_submission(
        db,
        season=season,
        schedule=schedule,
        match=match,
        score=score,
        actor_user_id=actor_user_id,
        status=SeasonMatchResultStatus.FORFEIT,
        source="forfeit",
        audit_action="match.result_forfeit",
        request_id=request_id,
        timestamp=timestamp,
    )


async def cancel_match(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    try:
        timestamp = now or utc_now()
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise ResultNotFoundError()
        match = await _load_match(
            db,
            season_id=season.id,
            match_id=match_id,
            for_update=True,
        )
        if match is None:
            raise ResultNotFoundError()
        schedule = await _load_schedule(db, schedule_id=match.schedule_id)
        if schedule is None or schedule.status is not SeasonScheduleStatus.PUBLISHED:
            raise ResultNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_locked_regular_season(season=season, schedule=schedule)
        result = await _load_match_result(db, match_id=match.id, for_update=True)
        if result is None:
            result = _create_pending_result(season=season, schedule=schedule, match=match)
            db.add(result)
        result.status = SeasonMatchResultStatus.CANCELLED
        _clear_result_resolution(result)
        result.resolved_by_user_id = actor_user_id
        result.resolved_at = timestamp
        result.resolution_source = "cancelled"
        match.status = SeasonMatchStatus.CANCELLED
        submissions = await _load_attempt_submissions(
            db,
            match_id=match.id,
            attempt_number=result.attempt_number,
        )
        await _rewind_playoff_if_needed(db, schedule=schedule, match=match)
        await db.flush()
        await _notify_match_recipients(
            db,
            season=season,
            schedule=schedule,
            match=match,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.MATCH_CANCELLED,
            title="Match cancelled",
            body="{Match} was cancelled.",
            metadata={"match_id": str(match.id), "result_status": "cancelled"},
        )
        await write_audit_event(
            db,
            action="match.cancel",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_match",
            resource_id=match.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"match_id": str(match.id), "attempt_number": result.attempt_number},
        )
        await db.commit()
        return MatchResultContext(
            result=result,
            all_submissions=submissions,
            visible_submissions=submissions,
        )
    except Exception:
        await db.rollback()
        raise


async def _resolve_without_submission(
    db: ResultDbSession,
    *,
    season: Season,
    schedule: SeasonSchedule,
    match: SeasonMatch,
    score: MatchResultScore,
    actor_user_id: uuid.UUID,
    status: SeasonMatchResultStatus,
    source: str,
    audit_action: str,
    request_id: str | None,
    timestamp: Any,
) -> MatchResultContext:
    try:
        result = await _load_match_result(db, match_id=match.id, for_update=True)
        if result is None:
            result = SeasonMatchResult(
                id=uuid.uuid4(),
                season_id=season.id,
                schedule_id=match.schedule_id,
                match_id=match.id,
                status=SeasonMatchResultStatus.PENDING,
                attempt_number=1,
            )
            db.add(result)
        _validate_score(match=match, score=score)
        _apply_confirmed_score(
            result=result,
            match=match,
            score=score,
            actor_user_id=actor_user_id,
            status=status,
            source=source,
            timestamp=timestamp,
        )
        submissions = await _load_attempt_submissions(
            db,
            match_id=match.id,
            attempt_number=result.attempt_number,
        )
        await db.flush()
        await _notify_match_recipients(
            db,
            season=season,
            schedule=schedule,
            match=match,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.MATCH_RESULT,
            title="Match result updated",
            body="The result of {match} was updated: {outcome}.",
            metadata={"match_id": str(match.id), "result_status": result.status.value},
            result=result,
            final_result_at=timestamp,
        )
        await write_audit_event(
            db,
            action=audit_action,
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_match",
            resource_id=match.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"match_id": str(match.id), "attempt_number": result.attempt_number},
        )
        await _advance_playoff_if_needed(
            db,
            schedule=schedule,
            match=match,
            actor_user_id=actor_user_id,
            request_id=request_id,
            timestamp=timestamp,
        )
        await db.commit()
        return MatchResultContext(
            result=result,
            all_submissions=submissions,
            visible_submissions=submissions,
        )
    except Exception:
        await db.rollback()
        raise


async def get_regular_season_standings(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> tuple[StandingRow, ...]:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise ResultNotFoundError()
    await _require_member_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    participant_result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id == season.id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username.asc())
    )
    participants = tuple(cast(list[tuple[SeasonParticipant, User]], participant_result.all()))
    schedule = await _load_published_schedule(
        db,
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
    )
    if schedule is None:
        raise ResultNotFoundError()
    match_result = await db.execute(
        select(SeasonMatch).where(SeasonMatch.schedule_id == schedule.id)
    )
    matches = tuple(cast(list[SeasonMatch], match_result.scalars().all()))
    result_result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.schedule_id == schedule.id)
    )
    results = tuple(cast(list[SeasonMatchResult], result_result.scalars().all()))
    return build_regular_season_standings(
        participants=participants,
        matches=matches,
        results=results,
    )


__all__ = [
    "MatchResultContext",
    "MatchResultScore",
    "ResultDbSession",
    "ResultForbiddenError",
    "ResultNotFoundError",
    "ResultServiceError",
    "ResultValidationError",
    "StandingRow",
    "build_regular_season_standings",
    "cancel_match",
    "forfeit_match",
    "get_match_result_context",
    "get_regular_season_standings",
    "reset_match_result",
    "resolve_match_result",
    "submit_match_result",
]
