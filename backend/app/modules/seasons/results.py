from __future__ import annotations

import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time, timedelta
from typing import Any, Protocol, cast
from zoneinfo import ZoneInfo

from sqlalchemy import and_, delete, select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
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
    SeasonPlayoffBracketStatus,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonResultSubmissionKind,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.shared import (
    BUSINESS_TIMEZONE,
    MatchNotice,
    _commissioner_with_key,
    _load_active_manager_user_ids,
    _load_match_notice,
    _notify_user,
    _round_last_day,
    agreed_match_start,
    format_match_time,
)
from app.modules.seasons.standings import StandingRow, build_regular_season_standings
from app.modules.users.models import User
from app.modules.vault.services import weekly_adds_opened_by_result

logger = logging.getLogger(__name__)

# An entry made after its week ended waits this long for the other player's answer (#498).
LATE_ENTRY_ANSWER_WINDOW = timedelta(hours=48)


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
    # When an unanswered entry this viewer sees confirms itself; None otherwise.
    auto_confirm_at: datetime | None = None


@dataclass(frozen=True, kw_only=True)
class MatchPlayerTimeZone:
    user_id: uuid.UUID
    # The zone the player saved in their profile; None if they saved none or the viewer may not see it.
    time_zone: str | None


@dataclass(frozen=True, kw_only=True)
class MatchResultView:
    # None while the match has no result yet (#740).
    context: MatchResultContext | None
    # Why the result can't change, in the words a change is refused with (#736); None if it can.
    locked_reason: str | None
    # The match's players with their time zones (D-214); None for an empty seat and on a bye.
    player_one: MatchPlayerTimeZone | None
    player_two: MatchPlayerTimeZone | None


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


class ResultConflictError(ResultServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=409, code=code, message=message)


def _already_entered_error() -> ResultConflictError:
    return ResultConflictError(
        code="result_already_entered",
        message="The result was already entered. Confirm or dispute it.",
    )


def _entry_changed_error() -> ResultConflictError:
    return ResultConflictError(
        code="result_entry_changed",
        message="The result was changed. Check it again.",
    )


class ResultValidationError(ResultServiceError, ValueError):
    # No default code or message: each refusal names its own reason (#563).
    def __init__(self, blockers: tuple[str, ...], *, code: str, message: str) -> None:
        ResultServiceError.__init__(self, status_code=422, code=code, message=message)
        self.blockers = blockers


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


def _is_manager(
    actor_global_roles: tuple[GlobalRole, ...],
    actor_participant: SeasonParticipant | None,
    actor_permissions: tuple[str, ...],
) -> bool:
    """Who sees a result's manager fields: an Admin, or the season's commissioner with the key
    the four decisions need. Every member holds results.write (#902, AID-950)."""
    return _is_admin(actor_global_roles) or _commissioner_with_key(
        actor_participant, actor_permissions, "matches.write"
    )


def _submission_score(submission: SeasonResultSubmission) -> MatchResultScore:
    # Only entries and confirmations, which the score check requires to carry one.
    return MatchResultScore(
        winner_user_id=cast(uuid.UUID, submission.winner_user_id),
        player_one_game_wins=cast(int, submission.player_one_game_wins),
        player_two_game_wins=cast(int, submission.player_two_game_wins),
    )


def _entry_of(submissions: tuple[SeasonResultSubmission, ...]) -> SeasonResultSubmission | None:
    return next(
        (item for item in submissions if item.kind is SeasonResultSubmissionKind.ENTRY), None
    )


def result_auto_confirm_at(*, round_start_date: date | None, entered_at: datetime) -> datetime:
    """When an unanswered entry confirms itself (#498): the end of the match's week, midnight
    New York time a week after the round starts, as Weekly Adds count weeks; but never sooner
    than LATE_ENTRY_ANSWER_WINDOW after the entry was made or last edited, so the other player
    always has that long to answer (#582)."""
    late_deadline = entered_at + LATE_ENTRY_ANSWER_WINDOW
    if round_start_date is None:
        return late_deadline
    week_end = datetime.combine(
        _round_last_day(round_start_date) + timedelta(days=1),
        time(),
        tzinfo=ZoneInfo(BUSINESS_TIMEZONE),
    )
    return max(week_end, late_deadline)


def _refuse_bye(match: SeasonMatch) -> None:
    if match.is_bye:
        raise ResultValidationError(
            ("bye_not_result_eligible",),
            code="bye_not_result_eligible",
            message="A bye has no result to enter.",
        )


def _validate_score(*, match: SeasonMatch, score: MatchResultScore) -> None:
    _refuse_bye(match)
    if match.player_one_user_id is None or match.player_two_user_id is None:
        raise ResultValidationError(
            ("match_players_required",),
            code="match_players_required",
            message=(
                "This playoff match is still waiting for a player. "
                "Enter its result once both players are known."
            ),
        )
    if score.winner_user_id not in {match.player_one_user_id, match.player_two_user_id}:
        raise ResultValidationError(
            ("winner_must_be_match_participant",),
            code="winner_must_be_match_participant",
            message="The winner must be one of the two players in this match.",
        )
    valid_scores = {(2, 0), (2, 1), (0, 2), (1, 2)}
    score_pair = (score.player_one_game_wins, score.player_two_game_wins)
    if score_pair not in valid_scores:
        raise ResultValidationError(
            ("invalid_best_of_three_score",),
            code="invalid_best_of_three_score",
            message="Matches are best of three. Enter a score of 2-0 or 2-1.",
        )
    if (score.winner_user_id == match.player_one_user_id and score.player_one_game_wins != 2) or (
        score.winner_user_id == match.player_two_user_id and score.player_two_game_wins != 2
    ):
        raise ResultValidationError(
            ("winner_score_mismatch",),
            code="winner_score_mismatch",
            message="The winner must have won 2 games. Check the winner and the score.",
        )


def _visible_submissions(
    *,
    result: SeasonMatchResult,
    submissions: tuple[SeasonResultSubmission, ...],
    actor_user_id: uuid.UUID,
    actor_is_manager: bool,
    actor_is_player: bool,
) -> tuple[SeasonResultSubmission, ...]:
    # A pending entry shows to both players, so the other one can confirm or dispute it (#498).
    if (
        actor_is_manager
        or actor_is_player
        or result.status
        in {
            SeasonMatchResultStatus.CONFIRMED,
            SeasonMatchResultStatus.DISPUTED,
            SeasonMatchResultStatus.FORFEIT,
            SeasonMatchResultStatus.CANCELLED,
        }
    ):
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
    skip_locked: bool = False,
) -> Season | None:
    statement = select(Season).where(Season.id == season_id)
    if for_update:
        statement = statement.with_for_update(skip_locked=skip_locked)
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
    skip_locked: bool = False,
) -> SeasonMatch | None:
    statement = select(SeasonMatch).where(
        SeasonMatch.id == match_id,
        SeasonMatch.season_id == season_id,
    )
    if for_update:
        statement = statement.with_for_update(skip_locked=skip_locked)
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
    skip_locked: bool = False,
) -> SeasonMatchResult | None:
    statement = select(SeasonMatchResult).where(SeasonMatchResult.match_id == match_id)
    if for_update:
        statement = statement.with_for_update(skip_locked=skip_locked)
    result = await db.execute(statement)
    return cast(SeasonMatchResult | None, result.scalars().first())


async def _load_round_start_date(db: ResultDbSession, *, round_id: uuid.UUID) -> date | None:
    result = await db.execute(
        select(SeasonScheduleRound.round_start_date).where(SeasonScheduleRound.id == round_id)
    )
    return cast(date | None, result.scalars().first())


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



async def _notify_match_recipients(
    db: ResultDbSession,
    *,
    season: Season,
    schedule: SeasonSchedule,
    match: SeasonMatch,
    actor_user_id: uuid.UUID | None,
    notification_type: NotificationType,
    title: str,
    body: str,
    metadata: dict[str, object],
    result: SeasonMatchResult | None = None,
    entry: SeasonResultSubmission | None = None,
    deadline: datetime | None = None,
    notify_managers: bool = True,
    opens_weekly_adds_at: datetime | None = None,
    actor_body: str | None = None,
) -> None:
    """body: a MatchNotice.describe template; {outcome} reads the result's winner and score, or
    the entry's when only an entry is given; {actor} names the acting player; {deadline} is the
    deadline in each reader's time zone.
    notify_managers: False tells only the players, which leaves the other player for an entry.
    opens_weekly_adds_at: when the match got its first entered result, which opens Weekly Adds
    (#451, #527).
    actor_body: the template for the acting player, told which Weekly Adds they opened; body by
    default."""
    if match.player_one_user_id is None or match.player_two_user_id is None:
        raise ResultValidationError(
            ("match_players_required",),
            code="match_players_required",
            message=(
                "This playoff match is still waiting for a player. "
                "Enter its result once both players are known."
            ),
        )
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
    if result is not None:
        outcome = _result_outcome(notice, result)
    elif entry is not None:
        outcome = _score_outcome(notice, _submission_score(entry))
    else:
        outcome = ""
    actor = (
        notice.name(actor_user_id)
        if actor_user_id is not None and actor_user_id in notice.players
        else "PSL"
    )
    recipient_user_ids = {match.player_one_user_id, match.player_two_user_id}
    if notify_managers:
        # The managers who decide the result: the key of resolve, reset, forfeit and cancel.
        recipient_user_ids.update(
            await _load_active_manager_user_ids(
                db, season_id=season.id, permission_key="matches.write"
            )
        )
    recipient_user_ids.discard(cast(uuid.UUID, actor_user_id))
    opened_weeks = (
        await weekly_adds_opened_by_result(
            db, season=season, match=match, timestamp=opens_weekly_adds_at
        )
        if opens_weekly_adds_at is not None
        and schedule.kind is SeasonScheduleKind.REGULAR_SEASON
        else {}
    )
    if actor_user_id in opened_weeks:
        # A player whose own action enters the first result still hears which Weekly Adds it
        # opened for them (AID-334).
        recipient_user_ids.add(actor_user_id)
    for user_id in sorted(recipient_user_ids, key=str):
        reader = notice.users.get(user_id)
        text = notice.describe(
            actor_body if actor_body is not None and user_id == actor_user_id else body,
            recipient_user_id=user_id,
            outcome=outcome,
            actor=actor,
            deadline=(
                format_match_time(deadline, reader.timezone if reader is not None else None)
                if deadline is not None
                else ""
            ),
        )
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
    if result.status is SeasonMatchResultStatus.FORFEIT:
        return f"{notice.name(cast(uuid.UUID, result.winner_user_id))} won by forfeit"
    return _score_outcome(
        notice,
        MatchResultScore(
            winner_user_id=cast(uuid.UUID, result.winner_user_id),
            player_one_game_wins=result.player_one_game_wins or 0,
            player_two_game_wins=result.player_two_game_wins or 0,
        ),
    )


def _score_outcome(notice: MatchNotice, score: MatchResultScore) -> str:
    games = sorted((score.player_one_game_wins, score.player_two_game_wins))
    return f"{notice.name(score.winner_user_id)} won {games[1]}-{games[0]}"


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


def _first_entered(
    status_before: SeasonMatchResultStatus, submissions: Sequence[SeasonResultSubmission]
) -> bool:
    """Whether a manager's result is the match's first entered one, which opens Weekly Adds
    (#527): the match had no final result and no entry in its current attempt before it."""
    final = (SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT)
    return status_before not in final and not any(
        submission.kind is SeasonResultSubmissionKind.ENTRY for submission in submissions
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


async def _refuse_locked_result(
    db: ResultDbSession, *, season: Season, schedule: SeasonSchedule, match: SeasonMatch
) -> None:
    # An archived season is frozen, playoffs included (#533).
    if season.status is SeasonStatus.ARCHIVED:
        raise ResultValidationError(
            ("season_archived",),
            code="season_archived",
            message="Results can't change once the season is archived.",
        )
    # Publishing the bracket finalizes the regular season (snapshot, seeds); reopening unlocks it.
    if schedule.kind is SeasonScheduleKind.PLAYOFF:
        from app.modules.seasons.playoffs import (
            _load_bracket_by_id,
            _load_playoff_match_by_match_id,
        )

        # A correction keeps the next match it replaced off the bracket as history (D-158).
        playoff_match = await _load_playoff_match_by_match_id(db, match_id=match.id)
        if playoff_match is None:
            raise ResultValidationError(
                ("playoff_match_replaced",),
                code="playoff_result_locked",
                message="This playoff match was replaced in the bracket; its result can't change.",
            )
        # Finalizing completes the season, so even a same-winner correction is refused (#593).
        bracket = await _load_bracket_by_id(
            db, season_id=season.id, playoff_id=playoff_match.bracket_id
        )
        if bracket is not None and bracket.status is SeasonPlayoffBracketStatus.FINALIZED:
            raise ResultValidationError(
                ("playoff_bracket_finalized",),
                code="playoff_bracket_finalized",
                message="This playoff result can't change once the season is finalized.",
            )
        return
    if season.regular_season_finalized_at is not None:
        raise ResultValidationError(
            ("regular_season_finalized",),
            code="regular_season_result_locked",
            message="Regular-season results can't change once the playoff bracket is published.",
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


@dataclass(frozen=True, kw_only=True)
class _PlayerAction:
    season: Season
    schedule: SeasonSchedule
    match: SeasonMatch
    actor_is_manager: bool


async def _load_player_action(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...],
) -> _PlayerAction:
    """A match player's result action: the season and match locked, in the order every result
    write takes them."""
    season = await _load_season(db, season_id=season_id, for_update=True)
    if season is None:
        raise ResultNotFoundError()
    match = await _load_match(db, season_id=season.id, match_id=match_id, for_update=True)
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
    await _refuse_locked_result(db, season=season, schedule=schedule, match=match)
    return _PlayerAction(
        season=season,
        schedule=schedule,
        match=match,
        actor_is_manager=_is_manager(actor_global_roles, actor_participant, actor_permissions),
    )


async def _load_open_entry(
    db: ResultDbSession,
    *,
    match: SeasonMatch,
    entry_version: datetime,
) -> tuple[SeasonMatchResult, tuple[SeasonResultSubmission, ...], SeasonResultSubmission]:
    """The locked pending result and its unanswered entry. An entry withdrawn, answered or edited
    since the version the player saw is refused, so the page reloads it."""
    result = await _load_match_result(db, match_id=match.id, for_update=True)
    if result is None or result.status is not SeasonMatchResultStatus.PENDING:
        raise _entry_changed_error()
    submissions = await _load_attempt_submissions(
        db, match_id=match.id, attempt_number=result.attempt_number
    )
    entry = _entry_of(submissions)
    if entry is None or entry.updated_at != entry_version:
        raise _entry_changed_error()
    return result, submissions, entry


async def _load_chosen_deck(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    season_deck_id: uuid.UUID | None,
) -> tuple[SeasonDeck | None, tuple[Any, ...]]:
    """The player's chosen season deck and its cards to snapshot; no deck is allowed (#481)."""
    if season_deck_id is None:
        return None, ()
    deck = await _load_season_deck(
        db, season_id=season_id, user_id=user_id, season_deck_id=season_deck_id
    )
    if deck is None:
        raise ResultValidationError(
            ("season_deck_not_found",),
            code="season_deck_not_found",
            message="That season deck no longer exists. Pick another deck, or enter no deck.",
        )
    return deck, await _load_deck_card_snapshot_rows(db, season_deck_id=deck.id)


def _set_deck(
    db: ResultDbSession,
    submission: SeasonResultSubmission,
    deck: SeasonDeck | None,
    card_rows: tuple[Any, ...],
) -> None:
    submission.season_deck_id = deck.id if deck is not None else None
    submission.recorded_season_deck_id = submission.season_deck_id
    submission.season_deck_name = deck.name if deck is not None else None
    for card, set_record in card_rows:
        db.add(
            SeasonResultSubmissionDeckCard(
                id=uuid.uuid4(),
                season_id=submission.season_id,
                schedule_id=submission.schedule_id,
                match_id=submission.match_id,
                submission_id=submission.id,
                season_deck_id=cast(SeasonDeck, deck).id,
                card_printing_id=card.id,
                card_name=card.name,
                set_code=set_record.code,
                collector_number=card.collector_number,
            )
        )


def _new_submission(
    *,
    action: _PlayerAction,
    result: SeasonMatchResult,
    user_id: uuid.UUID,
    kind: SeasonResultSubmissionKind,
    score: MatchResultScore | None,
    note: str | None,
    timestamp: datetime,
) -> SeasonResultSubmission:
    return SeasonResultSubmission(
        id=uuid.uuid4(),
        season_id=action.season.id,
        schedule_id=action.schedule.id,
        match_id=action.match.id,
        user_id=user_id,
        attempt_number=result.attempt_number,
        kind=kind,
        winner_user_id=score.winner_user_id if score is not None else None,
        player_one_game_wins=score.player_one_game_wins if score is not None else None,
        player_two_game_wins=score.player_two_game_wins if score is not None else None,
        note=note,
        submitted_at=timestamp,
        updated_at=timestamp,
    )


async def _entry_auto_confirm_at(
    db: ResultDbSession,
    *,
    match: SeasonMatch,
    entry: SeasonResultSubmission,
) -> datetime:
    return result_auto_confirm_at(
        round_start_date=await _load_round_start_date(db, round_id=match.round_id),
        entered_at=entry.updated_at,
    )


async def _result_context(
    db: ResultDbSession,
    *,
    result: SeasonMatchResult,
    match: SeasonMatch,
    submissions: tuple[SeasonResultSubmission, ...],
    actor_user_id: uuid.UUID,
    actor_is_manager: bool,
    auto_confirm_at: datetime | None = None,
) -> MatchResultContext:
    """The result as this viewer sees it, with the decks they may see (D-115, #494)."""
    visible_submissions = _visible_submissions(
        result=result,
        submissions=submissions,
        actor_user_id=actor_user_id,
        actor_is_manager=actor_is_manager,
        actor_is_player=actor_user_id in {match.player_one_user_id, match.player_two_user_id},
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
        auto_confirm_at=auto_confirm_at,
    )


async def _notify_other_player(
    db: ResultDbSession,
    *,
    action: _PlayerAction,
    actor_user_id: uuid.UUID,
    entry: SeasonResultSubmission,
    title: str,
    body: str,
    deadline: datetime | None,
    opens_weekly_adds_at: datetime | None = None,
    actor_body: str | None = None,
) -> None:
    await _notify_match_recipients(
        db,
        season=action.season,
        schedule=action.schedule,
        match=action.match,
        actor_user_id=actor_user_id,
        notification_type=NotificationType.MATCH_RESULT_ENTERED,
        title=title,
        body=body,
        metadata={"match_id": str(action.match.id), "result_status": "pending"},
        entry=entry,
        deadline=deadline,
        notify_managers=False,
        opens_weekly_adds_at=opens_weekly_adds_at,
        actor_body=actor_body,
    )


async def _write_result_audit(
    db: ResultDbSession,
    *,
    action: str,
    actor_user_id: uuid.UUID | None,
    match: SeasonMatch,
    result: SeasonMatchResult,
    request_id: str | None,
    **metadata: object,
) -> None:
    await write_audit_event(
        db,
        action=action,
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=actor_user_id,
        resource_type="season_match",
        resource_id=match.id,
        season_id=match.season_id,
        request_id=request_id,
        metadata={
            "match_id": str(match.id),
            "attempt_number": result.attempt_number,
            **metadata,
        },
    )


async def submit_match_result(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
    score: MatchResultScore,
    note: str | None = None,
    season_deck_id: uuid.UUID | None = None,
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    """Enters the match result. One entry per match: either player may enter it, and the other
    then confirms or disputes it (#498)."""
    try:
        timestamp = now or utc_now()
        action = await _load_player_action(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            actor_permissions=actor_permissions,
        )
        match = action.match
        _validate_score(match=match, score=score)
        if match.status is not SeasonMatchStatus.SCHEDULED:
            raise ResultValidationError(
                ("match_not_open_for_submission",),
                code="match_not_open_for_submission",
                message="This match is finished or cancelled, so it takes no new result.",
            )
        # Like the match page, entry waits for the match to start: an early entry would open the
        # Weekly Adds early and lock the one before it (#583).
        start = agreed_match_start(
            agreed_match_date=match.agreed_match_date,
            agreed_match_time_at=match.agreed_match_time_at,
        )
        if start is None or timestamp < start:
            raise ResultValidationError(
                ("match_not_started",),
                code="match_not_started",
                message="This match hasn't started yet. Enter its result once it starts.",
            )

        result = await _load_match_result(db, match_id=match.id, for_update=True)
        if result is None:
            result = _create_pending_result(
                season=action.season, schedule=action.schedule, match=match
            )
            db.add(result)
        if result.status is not SeasonMatchResultStatus.PENDING:
            raise ResultValidationError(
                ("match_result_not_open_for_submission",),
                code="match_result_not_open_for_submission",
                message="This match already has a result. Refresh the page to see it.",
            )
        if await _load_attempt_submissions(
            db, match_id=match.id, attempt_number=result.attempt_number
        ):
            # The other player entered first: they confirm or dispute it instead.
            raise _already_entered_error()
        deck, card_rows = await _load_chosen_deck(
            db, season_id=action.season.id, user_id=actor_user_id, season_deck_id=season_deck_id
        )
        entry = _new_submission(
            action=action,
            result=result,
            user_id=actor_user_id,
            kind=SeasonResultSubmissionKind.ENTRY,
            score=score,
            note=note,
            timestamp=timestamp,
        )
        db.add(entry)
        _set_deck(db, entry, deck, card_rows)
        match.result_activity_started_at = match.result_activity_started_at or timestamp
        await db.flush()
        await _write_result_audit(
            db,
            action="match.result_submit",
            actor_user_id=actor_user_id,
            match=match,
            result=result,
            request_id=request_id,
        )
        auto_confirm_at = await _entry_auto_confirm_at(db, match=match, entry=entry)
        await _notify_other_player(
            db,
            action=action,
            actor_user_id=actor_user_id,
            entry=entry,
            title="Match result entered",
            body="{actor} entered the result of {match}: {outcome}. Confirm or dispute it by {deadline}.",
            deadline=auto_confirm_at,
            # The first entered result opens the Weekly Adds, for both players (#527).
            opens_weekly_adds_at=timestamp,
            actor_body="You entered the result of {match}: {outcome}.",
        )
        context = await _result_context(
            db,
            result=result,
            match=match,
            submissions=(entry,),
            actor_user_id=actor_user_id,
            actor_is_manager=action.actor_is_manager,
            auto_confirm_at=auto_confirm_at,
        )
        await db.commit()
        return context
    except Exception:
        await db.rollback()
        raise


async def edit_match_result(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
    entry_version: datetime,
    score: MatchResultScore,
    note: str | None = None,
    season_deck_id: uuid.UUID | None = None,
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    """The entering player replaces their entry as they saw it, deck snapshot included, until it's
    answered or its deadline passes."""
    try:
        timestamp = now or utc_now()
        action = await _load_player_action(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            actor_permissions=actor_permissions,
        )
        match = action.match
        _validate_score(match=match, score=score)
        result, submissions, entry = await _load_open_entry(
            db, match=match, entry_version=entry_version
        )
        if entry.user_id != actor_user_id:
            raise ResultForbiddenError()
        if timestamp >= await _entry_auto_confirm_at(db, match=match, entry=entry):
            # Past its deadline the entry has confirmed itself, whenever the job runs (#638).
            raise _entry_changed_error()
        deck, card_rows = await _load_chosen_deck(
            db, season_id=action.season.id, user_id=actor_user_id, season_deck_id=season_deck_id
        )
        # A deck deleted since the entry can't be picked again: an edit naming no deck keeps the
        # name and cards it stored (#511, AID-415); picking a live deck replaces them.
        keeps_deleted_deck = (
            season_deck_id is None
            and entry.season_deck_id is None
            and entry.season_deck_name is not None
        )
        if not keeps_deleted_deck:
            await db.execute(
                delete(SeasonResultSubmissionDeckCard).where(
                    SeasonResultSubmissionDeckCard.submission_id == entry.id
                )
            )
        entry.winner_user_id = score.winner_user_id
        entry.player_one_game_wins = score.player_one_game_wins
        entry.player_two_game_wins = score.player_two_game_wins
        entry.note = note
        # The new version: an answer, edit or withdrawal sent for the old one is refused.
        entry.updated_at = timestamp
        if not keeps_deleted_deck:
            _set_deck(db, entry, deck, card_rows)
        await db.flush()
        await _write_result_audit(
            db,
            action="match.result_edit",
            actor_user_id=actor_user_id,
            match=match,
            result=result,
            request_id=request_id,
        )
        auto_confirm_at = await _entry_auto_confirm_at(db, match=match, entry=entry)
        await _notify_other_player(
            db,
            action=action,
            actor_user_id=actor_user_id,
            entry=entry,
            title="Match result edited",
            body="{actor} edited the result of {match}: {outcome}. Confirm or dispute it by {deadline}.",
            deadline=auto_confirm_at,
        )
        context = await _result_context(
            db,
            result=result,
            match=match,
            submissions=submissions,
            actor_user_id=actor_user_id,
            actor_is_manager=action.actor_is_manager,
            auto_confirm_at=auto_confirm_at,
        )
        await db.commit()
        return context
    except Exception:
        await db.rollback()
        raise


async def withdraw_match_result(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
    entry_version: datetime,
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    """The entering player removes their entry as they saw it, until it's answered or its deadline
    passes; the match has no result."""
    try:
        timestamp = now or utc_now()
        action = await _load_player_action(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            actor_permissions=actor_permissions,
        )
        match = action.match
        result, _submissions, entry = await _load_open_entry(
            db, match=match, entry_version=entry_version
        )
        if entry.user_id != actor_user_id:
            raise ResultForbiddenError()
        if timestamp >= await _entry_auto_confirm_at(db, match=match, entry=entry):
            # Past its deadline the entry has confirmed itself, whenever the job runs (#638).
            raise _entry_changed_error()
        await db.execute(
            delete(SeasonResultSubmissionDeckCard).where(
                SeasonResultSubmissionDeckCard.submission_id == entry.id
            )
        )
        await db.execute(
            delete(SeasonResultSubmission).where(SeasonResultSubmission.id == entry.id)
        )
        await db.flush()
        await _write_result_audit(
            db,
            action="match.result_withdraw",
            actor_user_id=actor_user_id,
            match=match,
            result=result,
            request_id=request_id,
        )
        await _notify_other_player(
            db,
            action=action,
            actor_user_id=actor_user_id,
            entry=entry,
            title="Match result withdrawn",
            body="{actor} withdrew the result they entered for {match}.",
            deadline=None,
        )
        await db.commit()
        return MatchResultContext(result=result, all_submissions=(), visible_submissions=())
    except Exception:
        await db.rollback()
        raise


async def _confirm_entry(
    db: ResultDbSession,
    *,
    season: Season,
    schedule: SeasonSchedule,
    match: SeasonMatch,
    result: SeasonMatchResult,
    entry: SeasonResultSubmission,
    actor_user_id: uuid.UUID | None,
    source: str,
    body: str,
    audit_action: str,
    audit_metadata: dict[str, object],
    request_id: str | None,
    timestamp: datetime,
) -> None:
    """Today's confirmation for the entered result, whoever confirms it: standings, the
    notifications, the Weekly Add opening (#451), the audit row and playoff advancement."""
    _apply_confirmed_score(
        result=result,
        match=match,
        score=_submission_score(entry),
        actor_user_id=None,
        status=SeasonMatchResultStatus.CONFIRMED,
        source=source,
        timestamp=timestamp,
    )
    await db.flush()
    await _notify_match_recipients(
        db,
        season=season,
        schedule=schedule,
        match=match,
        actor_user_id=actor_user_id,
        notification_type=NotificationType.MATCH_RESULT,
        title="Match result confirmed",
        body=body,
        metadata={"match_id": str(match.id), "result_status": "confirmed"},
        result=result,
    )
    await _write_result_audit(
        db,
        action=audit_action,
        actor_user_id=actor_user_id,
        match=match,
        result=result,
        request_id=request_id,
        **audit_metadata,
    )
    await _advance_playoff_if_needed(
        db,
        schedule=schedule,
        match=match,
        actor_user_id=actor_user_id,
        request_id=request_id,
        timestamp=timestamp,
    )


async def _confirm_by_deadline(
    db: ResultDbSession,
    *,
    season: Season,
    schedule: SeasonSchedule,
    match: SeasonMatch,
    result: SeasonMatchResult,
    entry: SeasonResultSubmission,
    timestamp: datetime,
) -> None:
    """The unanswered entry confirms itself at its deadline (#498): run by the auto-confirm job,
    or by a request that finds the deadline passed before the job ran (#638)."""
    await _confirm_entry(
        db,
        season=season,
        schedule=schedule,
        match=match,
        result=result,
        entry=entry,
        actor_user_id=None,
        source="deadline_confirm",
        body="The result of {match} confirmed automatically: {outcome}.",
        audit_action="match.result_auto_confirm",
        audit_metadata={"reason": "deadline"},
        request_id=None,
        timestamp=timestamp,
    )


async def _answer_entry(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...],
    entry_version: datetime,
    kind: SeasonResultSubmissionKind,
    note: str | None,
    season_deck_id: uuid.UUID | None,
    request_id: str | None,
    now: Any | None,
) -> MatchResultContext:
    """The other player confirms or disputes the entry as they saw it, with their own deck. Once
    its deadline has passed, the entry confirms by the deadline instead (#638)."""
    try:
        timestamp = now or utc_now()
        action = await _load_player_action(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            actor_permissions=actor_permissions,
        )
        match = action.match
        result, submissions, entry = await _load_open_entry(
            db, match=match, entry_version=entry_version
        )
        if entry.user_id == actor_user_id:
            # The entering player waits for the other player's answer.
            raise ResultForbiddenError()
        if timestamp >= await _entry_auto_confirm_at(db, match=match, entry=entry):
            # The job hasn't run yet: confirm as it would, whatever the answer, and keep none.
            await _confirm_by_deadline(
                db,
                season=action.season,
                schedule=action.schedule,
                match=match,
                result=result,
                entry=entry,
                timestamp=timestamp,
            )
            context = await _result_context(
                db,
                result=result,
                match=match,
                submissions=submissions,
                actor_user_id=actor_user_id,
                actor_is_manager=action.actor_is_manager,
            )
            await db.commit()
            return context
        deck, card_rows = await _load_chosen_deck(
            db, season_id=action.season.id, user_id=actor_user_id, season_deck_id=season_deck_id
        )
        answer = _new_submission(
            action=action,
            result=result,
            user_id=actor_user_id,
            kind=kind,
            # A confirmation agrees with the entered score; a dispute keeps none.
            score=_submission_score(entry) if kind is SeasonResultSubmissionKind.CONFIRM else None,
            note=note,
            timestamp=timestamp,
        )
        db.add(answer)
        _set_deck(db, answer, deck, card_rows)
        if kind is SeasonResultSubmissionKind.CONFIRM:
            await _confirm_entry(
                db,
                season=action.season,
                schedule=action.schedule,
                match=match,
                result=result,
                entry=entry,
                actor_user_id=actor_user_id,
                source="player_confirm",
                body="The result of {match} is confirmed: {outcome}.",
                audit_action="match.result_confirm",
                audit_metadata={},
                request_id=request_id,
                timestamp=timestamp,
            )
        else:
            result.status = SeasonMatchResultStatus.DISPUTED
            await db.flush()
            await _notify_match_recipients(
                db,
                season=action.season,
                schedule=action.schedule,
                match=match,
                actor_user_id=actor_user_id,
                notification_type=NotificationType.MATCH_DISPUTE,
                title="Match result dispute",
                body="The results reported for {match} disagree and need review.",
                metadata={"match_id": str(match.id), "result_status": "disputed"},
            )
            await _write_result_audit(
                db,
                action="dispute.create",
                actor_user_id=actor_user_id,
                match=match,
                result=result,
                request_id=request_id,
            )
        context = await _result_context(
            db,
            result=result,
            match=match,
            submissions=(*submissions, answer),
            actor_user_id=actor_user_id,
            actor_is_manager=action.actor_is_manager,
        )
        await db.commit()
        return context
    except Exception:
        await db.rollback()
        raise


async def confirm_match_result(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
    entry_version: datetime,
    season_deck_id: uuid.UUID | None = None,
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    return await _answer_entry(
        db,
        season_id=season_id,
        match_id=match_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
        actor_permissions=actor_permissions,
        entry_version=entry_version,
        kind=SeasonResultSubmissionKind.CONFIRM,
        note=None,
        season_deck_id=season_deck_id,
        request_id=request_id,
        now=now,
    )


async def dispute_match_result(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
    entry_version: datetime,
    note: str | None = None,
    season_deck_id: uuid.UUID | None = None,
    request_id: str | None = None,
    now: Any | None = None,
) -> MatchResultContext:
    return await _answer_entry(
        db,
        season_id=season_id,
        match_id=match_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
        actor_permissions=actor_permissions,
        entry_version=entry_version,
        kind=SeasonResultSubmissionKind.DISPUTE,
        note=note,
        season_deck_id=season_deck_id,
        request_id=request_id,
        now=now,
    )


async def _auto_confirm_entry(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    entry_version: datetime,
    timestamp: datetime,
) -> bool:
    """Confirms one due entry in its own transaction."""
    try:
        confirmed = await _confirm_if_still_due(
            db,
            season_id=season_id,
            match_id=match_id,
            entry_version=entry_version,
            timestamp=timestamp,
        )
        if confirmed:
            await db.commit()
        else:
            await db.rollback()
        return confirmed
    except Exception:
        await db.rollback()
        raise


async def _confirm_if_still_due(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    entry_version: datetime,
    timestamp: datetime,
) -> bool:
    # Rows another writer holds are skipped, in the lock order every result write takes, and so
    # is an entry answered, withdrawn or edited since the pass read it.
    season = await _load_season(db, season_id=season_id, for_update=True, skip_locked=True)
    if season is None:
        return False
    match = await _load_match(
        db, season_id=season_id, match_id=match_id, for_update=True, skip_locked=True
    )
    if match is None:
        return False
    result = await _load_match_result(db, match_id=match_id, for_update=True, skip_locked=True)
    if result is None or result.status is not SeasonMatchResultStatus.PENDING:
        return False
    schedule = await _load_schedule(db, schedule_id=match.schedule_id)
    entry = _entry_of(
        await _load_attempt_submissions(db, match_id=match_id, attempt_number=result.attempt_number)
    )
    if (
        schedule is None
        or schedule.status is not SeasonScheduleStatus.PUBLISHED
        or entry is None
        or entry.updated_at != entry_version
    ):
        return False
    await _refuse_locked_result(db, season=season, schedule=schedule, match=match)
    await _confirm_by_deadline(
        db,
        season=season,
        schedule=schedule,
        match=match,
        result=result,
        entry=entry,
        timestamp=timestamp,
    )
    return True


async def auto_confirm_due_results(db: ResultDbSession, *, now: datetime | None = None) -> int:
    """One pass of the auto-confirm job (#498, D-137): every entry still unanswered at its
    deadline confirms through the same path as a player's Confirm. Returns how many confirmed.
    It reads the clock through utc_now(), so the sandbox clock moves it too."""
    timestamp = now or utc_now()
    rows = await db.execute(
        select(
            SeasonMatchResult.season_id,
            SeasonMatchResult.match_id,
            SeasonResultSubmission.updated_at,
            SeasonScheduleRound.round_start_date,
        )
        .join(
            SeasonResultSubmission,
            and_(
                SeasonResultSubmission.match_id == SeasonMatchResult.match_id,
                SeasonResultSubmission.attempt_number == SeasonMatchResult.attempt_number,
                SeasonResultSubmission.kind == SeasonResultSubmissionKind.ENTRY,
            ),
        )
        .join(SeasonMatch, SeasonMatch.id == SeasonMatchResult.match_id)
        .join(SeasonScheduleRound, SeasonScheduleRound.id == SeasonMatch.round_id)
        # An archived season's entries stay as they are (#533), so no pass retries them.
        .join(Season, Season.id == SeasonMatchResult.season_id)
        .where(
            SeasonMatchResult.status == SeasonMatchResultStatus.PENDING,
            Season.status != SeasonStatus.ARCHIVED,
        )
        .order_by(SeasonMatchResult.match_id)
    )
    due = [
        (season_id, match_id, entry_version)
        for season_id, match_id, entry_version, round_start_date in rows.all()
        if result_auto_confirm_at(round_start_date=round_start_date, entered_at=entry_version)
        <= timestamp
    ]
    # Ends the read; each confirmation runs in its own transaction.
    await db.commit()
    confirmed = 0
    for season_id, match_id, entry_version in due:
        try:
            confirmed += await _auto_confirm_entry(
                db,
                season_id=season_id,
                match_id=match_id,
                entry_version=entry_version,
                timestamp=timestamp,
            )
        except ResultServiceError as error:
            # A result that can't change any more (a finalized regular season, a later playoff
            # match started) stays an entry; the others still confirm.
            logger.info("Auto-confirm skipped match %s: %s", match_id, error.code)
        except Exception as error:
            # Any other failure (#547) skips only this entry, so the later ones still confirm.
            # The type only, like the job's own failure: a database error's text carries SQL.
            logger.warning(
                "Auto-confirm failed for match %s: %s", match_id, error.__class__.__name__
            )
            await db.rollback()
    return confirmed


async def get_match_result_context(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
) -> MatchResultContext:
    view = await get_match_result_view(
        db,
        season_id=season_id,
        match_id=match_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
        actor_permissions=actor_permissions,
    )
    if view.context is None:
        raise ResultNotFoundError()
    return view.context


async def _locked_reason(
    db: ResultDbSession, *, season: Season, schedule: SeasonSchedule, match: SeasonMatch
) -> str | None:
    try:
        await _refuse_locked_result(db, season=season, schedule=schedule, match=match)
    except ResultValidationError as error:
        return error.message
    if schedule.kind is SeasonScheduleKind.PLAYOFF:
        from app.modules.seasons.playoffs import later_playoff_match_started

        # Only a winner change is refused then; the page can't tell, so it locks the result.
        if await later_playoff_match_started(db, match_id=match.id):
            return "This playoff result can't change once a later match has started."
    return None


async def _match_players(
    db: ResultDbSession, *, match: SeasonMatch, can_see_time_zones: bool
) -> tuple[MatchPlayerTimeZone | None, MatchPlayerTimeZone | None]:
    user_ids = [
        user_id for user_id in (match.player_one_user_id, match.player_two_user_id) if user_id
    ]
    zones: dict[uuid.UUID, str | None] = {}
    if can_see_time_zones and user_ids:
        rows = await db.execute(select(User.id, User.timezone).where(User.id.in_(user_ids)))
        zones = {user_id: time_zone for user_id, time_zone in rows.all()}

    def player(user_id: uuid.UUID | None) -> MatchPlayerTimeZone | None:
        if user_id is None:
            return None
        return MatchPlayerTimeZone(user_id=user_id, time_zone=zones.get(user_id))

    return player(match.player_one_user_id), player(match.player_two_user_id)


async def get_match_result_view(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
) -> MatchResultView:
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
    locked_reason = await _locked_reason(db, season=season, schedule=schedule, match=match)
    actor_is_manager = _is_manager(actor_global_roles, actor_participant, actor_permissions)
    # The two players agree a time with each other, and managers set one for them (D-214).
    player_one, player_two = await _match_players(
        db,
        match=match,
        can_see_time_zones=actor_is_manager
        or actor_user_id in {match.player_one_user_id, match.player_two_user_id},
    )
    if result is None:
        return MatchResultView(
            context=None, locked_reason=locked_reason, player_one=player_one, player_two=player_two
        )
    submissions = await _load_attempt_submissions(
        db,
        match_id=match.id,
        attempt_number=result.attempt_number,
    )
    context = await _result_context(
        db,
        result=result,
        match=match,
        submissions=submissions,
        actor_user_id=actor_user_id,
        actor_is_manager=actor_is_manager,
    )
    entry = _entry_of(context.visible_submissions)
    if result.status is SeasonMatchResultStatus.PENDING and entry is not None:
        # The deadline shows to whoever sees the unanswered entry: the players and managers.
        context = replace(
            context, auto_confirm_at=await _entry_auto_confirm_at(db, match=match, entry=entry)
        )
    return MatchResultView(
        context=context, locked_reason=locked_reason, player_one=player_one, player_two=player_two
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
        await _refuse_locked_result(db, season=season, schedule=schedule, match=match)
        _refuse_bye(match)
        result = await _load_match_result(db, match_id=match.id, for_update=True)
        if result is None:
            result = _create_pending_result(season=season, schedule=schedule, match=match)
            db.add(result)
        status_before = result.status
        if submission_id is not None:
            submission = await _load_submission_by_id(
                db,
                submission_id=submission_id,
                match_id=match.id,
                attempt_number=result.attempt_number,
            )
            if submission is None:
                raise ResultValidationError(
                    ("submission_not_found",),
                    code="submission_not_found",
                    message="That entry is no longer on this match. Refresh the page.",
                )
            if submission.kind is SeasonResultSubmissionKind.DISPUTE:
                # A dispute carries no score, so it is never a result to pick (#498).
                raise ResultValidationError(
                    ("dispute_has_no_score",),
                    code="dispute_has_no_score",
                    message="A dispute has no score. Pick a player's entry or enter a score.",
                )
            score = _submission_score(submission)
        if score is None:
            raise ResultValidationError(
                ("resolution_score_required",),
                code="resolution_score_required",
                message="Pick a player's entry or enter a score to resolve this match.",
            )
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
            opens_weekly_adds_at=(
                timestamp if _first_entered(status_before, submissions) else None
            ),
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
        await _refuse_locked_result(db, season=season, schedule=schedule, match=match)
        _refuse_bye(match)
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
        await _refuse_locked_result(db, season=season, schedule=schedule, match=match)
        _refuse_bye(match)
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
            raise ResultValidationError(
                ("winner_must_be_match_participant",),
                code="winner_must_be_match_participant",
                message="The winner must be one of the two players in this match.",
            )
    except Exception:
        await db.rollback()
        raise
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
        await _refuse_locked_result(db, season=season, schedule=schedule, match=match)
        _refuse_bye(match)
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
        status_before = result.status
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
            opens_weekly_adds_at=(
                timestamp if _first_entered(status_before, submissions) else None
            ),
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
    "LATE_ENTRY_ANSWER_WINDOW",
    "MatchResultContext",
    "MatchResultScore",
    "MatchPlayerTimeZone",
    "MatchResultView",
    "ResultConflictError",
    "ResultDbSession",
    "ResultForbiddenError",
    "ResultNotFoundError",
    "ResultServiceError",
    "ResultValidationError",
    "StandingRow",
    "auto_confirm_due_results",
    "build_regular_season_standings",
    "cancel_match",
    "confirm_match_result",
    "dispute_match_result",
    "edit_match_result",
    "forfeit_match",
    "get_match_result_context",
    "get_match_result_view",
    "get_regular_season_standings",
    "reset_match_result",
    "resolve_match_result",
    "result_auto_confirm_at",
    "submit_match_result",
    "withdraw_match_result",
]
