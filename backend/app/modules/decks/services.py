from __future__ import annotations

import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from typing import cast

from sqlalchemy import ColumnElement, case, delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import aliased

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import load_included_basic_land_fallback_set
from app.modules.decks.models import (
    ProfileDeck,
    ProfileDeckCard,
    SeasonDeck,
    SeasonDeckCard,
)
from app.modules.decks.profile_decks import (
    DECK_NAME_MAX_LENGTH,
    DECK_STALE_MESSAGE,
    EMPTY_MANA_CURVE,
    PROFILE_DECK_COPY_SUFFIX,
    DeckCardUsage,
    DeckDbSession,
    DeckOwnershipCheckResult,
    DeckSummaryMetadata,
    ProfileDeckCardGroupResult,
    ProfileDeckCardResult,
    ProfileDeckDbSession,
    ProfileDeckNotFoundError,
    ProfileDeckResult,
    ProfileDeckSaveCard,
    ProfileDeckServiceError,
    ProfileDeckValidationError,
    _build_group_results,
    _copy_name,
    _cover_change_metadata,
    _current_save_cards,
    _draft_check_result,
    _flush_profile_deck_name,
    _groups_version,
    _is_basic_land,
    _kept_cover,
    _load_card_printings,
    _load_draft_detail_rows,
    _load_profile_decks,
    _summary_metadata_from_cards,
    _summary_result,
    check_profile_deck_ownership,
    copy_profile_deck,
    create_profile_deck,
    delete_profile_deck,
    get_profile_deck,
    list_profile_deck_card_usage,
    list_profile_decks,
    rename_profile_deck,
    reorder_profile_decks,
    save_profile_deck_cards,
    set_profile_deck_cover,
)
from app.modules.profile.services import _format_win_rate
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonParticipant,
    SeasonParticipantStatus,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.shared import _commissioner_with_key, season_pool_row_conditions
from app.modules.seasons.standings import read_finished_match
from app.modules.users.models import User
from app.modules.vault.models import SeasonCardPoolEntry
from app.modules.vault.services import _load_allowed_season_set_ids, _lock_owner_intake

SEASON_DECK_EXPORT_SUFFIX = " (Season Copy)"
# The unique name constraint on a player's decks in one season (models.py).
SEASON_DECK_NAME_CONSTRAINT = "season_decks_scope_name_uq"


@dataclass(frozen=True)
class SeasonDeckStats:
    match_wins: int = 0
    match_losses: int = 0
    game_wins: int = 0
    game_losses: int = 0
    last_played_at: datetime | None = None

    @property
    def matches_played(self) -> int:
        return self.match_wins + self.match_losses

    @property
    def match_win_rate(self) -> str | None:
        if not self.matches_played:
            return None
        return _format_win_rate(self.match_wins, self.match_losses)

    @property
    def game_win_rate(self) -> str | None:
        if not self.game_wins + self.game_losses:
            return None
        return _format_win_rate(self.game_wins, self.game_losses)


@dataclass(frozen=True)
class SeasonDeckMatch:
    match_id: uuid.UUID
    # The regular-season week, or the playoff round when is_playoff.
    week_number: int
    is_playoff: bool
    opponent_display_name: str
    won: bool
    game_wins: int
    game_losses: int
    played_at: datetime
    # For the profile dashboard (#260), which reads every season's matches at once.
    season_id: uuid.UUID
    submission_id: uuid.UUID
    # The deck name the submission kept.
    deck_name: str | None
    # The deck's name now, which a rename can change (#466); None once the deck is gone.
    current_deck_name: str | None = None
    # The deck's id the submission recorded, kept once the deck is gone (#511, D-149).
    recorded_deck_id: uuid.UUID | None = None


@dataclass(frozen=True)
class SeasonDeckResult:
    deck: SeasonDeck
    season: Season
    card_count: int = 0
    minimum_legal_card_count: int = 0
    max_copies_per_card: int | None = None
    has_minimum_size_warning: bool = False
    minimum_size_shortfall: int = 0
    has_ownership_warnings: bool = False
    has_copy_limit_warnings: bool = False
    groups: tuple[ProfileDeckCardGroupResult, ...] = ()
    representative_card: CardPrinting | None = None
    representative_set: ScryfallSet | None = None
    color_identity: tuple[str, ...] = ()
    key_cards: tuple[tuple[CardPrinting, ScryfallSet], ...] = ()
    mana_curve: tuple[int, ...] = EMPTY_MANA_CURVE
    stats: SeasonDeckStats = SeasonDeckStats()
    # Loaded for the deck detail only; summaries leave it empty.
    matches: tuple[SeasonDeckMatch, ...] = ()

    @property
    def version(self) -> str:
        """Of a detail's cards; summaries list none."""
        return _groups_version(self.groups)


@dataclass(frozen=True)
class SeasonCardUsageResult:
    decks: tuple[DeckCardUsage, ...] = ()
    # Matches where the card was in the player's submitted deck, counted as deck stats count them.
    record: SeasonDeckStats = SeasonDeckStats()


class SeasonDeckServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class SeasonDeckNotFoundError(SeasonDeckServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="season_deck_not_found",
            message="Season deck not found.",
        )


class SeasonDeckStaleError(SeasonDeckServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=409, code="season_deck_stale", message=DECK_STALE_MESSAGE)


class SeasonDeckValidationError(SeasonDeckServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=422, code=code, message=message)


def _normalize_season_deck_name(value: str) -> str:
    normalized = value.strip()
    if not normalized:
        raise SeasonDeckValidationError(
            code="invalid_season_deck_name",
            message="Deck name is required.",
        )
    if len(normalized) > DECK_NAME_MAX_LENGTH:
        raise SeasonDeckValidationError(
            code="invalid_season_deck_name",
            message=f"Deck name must be {DECK_NAME_MAX_LENGTH} characters or fewer.",
        )
    return normalized


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


async def _load_season(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    key_share_lock: bool = False,
) -> Season | None:
    statement = select(Season).where(Season.id == season_id)
    if key_share_lock:
        statement = statement.with_for_update(read=True, key_share=True)
    result = await db.execute(statement)
    return cast(Season | None, result.scalars().first())


async def _load_active_season_participant(
    db: DeckDbSession,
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


async def _load_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    for_update: bool = False,
    key_share: bool = False,
) -> SeasonDeck | None:
    statement = select(SeasonDeck).where(
        SeasonDeck.season_id == season_id,
        SeasonDeck.user_id == user_id,
        SeasonDeck.id == deck_id,
    )
    if for_update:
        # key_share=True renders FOR NO KEY UPDATE, which lets foreign key checks through.
        statement = statement.with_for_update(key_share=key_share)
    result = await db.execute(statement)
    return cast(SeasonDeck | None, result.scalars().first())


async def _load_season_deck_by_name(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    name: str,
) -> SeasonDeck | None:
    result = await db.execute(
        select(SeasonDeck).where(
            SeasonDeck.season_id == season_id,
            SeasonDeck.user_id == user_id,
            SeasonDeck.name == name,
        )
    )
    return cast(SeasonDeck | None, result.scalars().first())


async def _load_season_decks(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> list[SeasonDeck]:
    result = await db.execute(
        select(SeasonDeck)
        .where(
            SeasonDeck.season_id == season_id,
            SeasonDeck.user_id == user_id,
        )
        .order_by(SeasonDeck.sort_order.asc(), SeasonDeck.created_at.asc())
    )
    return cast(list[SeasonDeck], result.scalars().all())


async def _load_season_deck_card_rows(
    db: DeckDbSession,
    *,
    deck_id: uuid.UUID,
) -> list[tuple[SeasonDeckCard, CardPrinting, ScryfallSet]]:
    result = await db.execute(
        select(SeasonDeckCard, CardPrinting, ScryfallSet)
        .join(CardPrinting, SeasonDeckCard.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(SeasonDeckCard.season_deck_id == deck_id)
        .order_by(
            CardPrinting.search_name.asc(),
            CardPrinting.collector_number.asc(),
            SeasonDeckCard.created_at.asc(),
            SeasonDeckCard.id.asc(),
        )
    )
    return cast(list[tuple[SeasonDeckCard, CardPrinting, ScryfallSet]], result.all())


async def _load_season_deck_card_counts(
    db: DeckDbSession,
    *,
    deck_ids: list[uuid.UUID],
) -> dict[uuid.UUID, int]:
    if not deck_ids:
        return {}
    result = await db.execute(
        select(SeasonDeckCard.season_deck_id, func.count(SeasonDeckCard.id))
        .where(SeasonDeckCard.season_deck_id.in_(deck_ids))
        .group_by(SeasonDeckCard.season_deck_id)
    )
    rows = cast(list[tuple[uuid.UUID, int]], result.all())
    return {deck_id: int(count) for deck_id, count in rows}


async def _load_season_deck_summary_metadata(
    db: DeckDbSession,
    *,
    deck_ids: list[uuid.UUID],
) -> dict[uuid.UUID, DeckSummaryMetadata]:
    if not deck_ids:
        return {}

    result = await db.execute(
        select(SeasonDeckCard, CardPrinting, ScryfallSet, SeasonDeck.cover_card_printing_id)
        .join(CardPrinting, SeasonDeckCard.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .join(SeasonDeck, SeasonDeckCard.season_deck_id == SeasonDeck.id)
        .where(SeasonDeckCard.season_deck_id.in_(deck_ids))
        .order_by(
            SeasonDeckCard.season_deck_id.asc(),
            CardPrinting.search_name.asc(),
            CardPrinting.collector_number.asc(),
            SeasonDeckCard.created_at.asc(),
            SeasonDeckCard.id.asc(),
        )
    )
    rows = cast(
        list[tuple[SeasonDeckCard, CardPrinting, ScryfallSet, uuid.UUID | None]], result.all()
    )
    cards_by_deck_id: defaultdict[uuid.UUID, list[tuple[CardPrinting, ScryfallSet]]] = defaultdict(list)
    cover_by_deck_id: dict[uuid.UUID, uuid.UUID | None] = {}
    for deck_card, card, set_record, cover_card_printing_id in rows:
        cards_by_deck_id[deck_card.season_deck_id].append((card, set_record))
        cover_by_deck_id[deck_card.season_deck_id] = cover_card_printing_id
    return {
        deck_id: _summary_metadata_from_cards(
            cards, cover_card_printing_id=cover_by_deck_id[deck_id]
        )
        for deck_id, cards in cards_by_deck_id.items()
    }


async def _load_counted_matches(
    db: DeckDbSession,
    *conditions: ColumnElement[bool],
    user_id: uuid.UUID,
) -> list[tuple[uuid.UUID | None, SeasonDeckMatch]]:
    """The player's matches that standings count, each with the deck the player named.

    One rule for deck stats, a deck's match list and a card's record, so they can't drift.
    The conditions narrow the player's submissions. A deleted deck's matches keep counting
    under the name they stored, with no live deck id but the one they recorded (#511, AID-412,
    D-149).
    """
    player_one = aliased(SeasonParticipant)
    player_two = aliased(SeasonParticipant)
    opponent = aliased(User)
    opponent_user_id = case(
        (SeasonMatch.player_one_user_id == user_id, SeasonMatch.player_two_user_id),
        else_=SeasonMatch.player_one_user_id,
    )
    result = await db.execute(
        select(
            SeasonResultSubmission,
            SeasonMatchResult,
            SeasonMatch,
            SeasonSchedule.status,
            SeasonSchedule.kind,
            SeasonScheduleRound.round_number,
            # The name columns only; the opponent's account row stays unloaded.
            opponent.display_name,
            opponent.username,
            player_one,
            player_two,
            SeasonDeck.name,
        )
        .join(SeasonMatchResult, SeasonMatchResult.match_id == SeasonResultSubmission.match_id)
        .join(SeasonMatch, SeasonMatch.id == SeasonResultSubmission.match_id)
        .join(SeasonSchedule, SeasonSchedule.id == SeasonMatch.schedule_id)
        .join(SeasonScheduleRound, SeasonScheduleRound.id == SeasonMatch.round_id)
        .join(opponent, opponent.id == opponent_user_id)
        .join(player_one, player_one.id == SeasonMatch.player_one_participant_id)
        .join(player_two, player_two.id == SeasonMatch.player_two_participant_id)
        # Outer: a submission without a deck, or whose deck is gone, has no current name.
        .outerjoin(SeasonDeck, SeasonDeck.id == SeasonResultSubmission.season_deck_id)
        .where(SeasonResultSubmission.user_id == user_id, *conditions)
    )
    rows = cast(
        list[
            tuple[
                SeasonResultSubmission,
                SeasonMatchResult,
                SeasonMatch,
                SeasonScheduleStatus,
                SeasonScheduleKind,
                int,
                str | None,
                str,
                SeasonParticipant,
                SeasonParticipant,
                str | None,
            ]
        ],
        result.all(),
    )
    counted: list[tuple[uuid.UUID | None, SeasonDeckMatch]] = []
    for (
        submission,
        match_result,
        match,
        schedule_status,
        schedule_kind,
        round_number,
        opponent_display_name,
        opponent_username,
        player_one_seat,
        player_two_seat,
        current_deck_name,
    ) in rows:
        # The matches records count (#461), less forfeits: a forfeit plays no games, so deck stats
        # leave it out. Only the player's submission for the resolved attempt names the deck.
        finished = read_finished_match(
            match,
            match_result,
            players=(player_one_seat, player_two_seat),
            is_playoff=schedule_kind is SeasonScheduleKind.PLAYOFF,
        )
        if (
            finished is None
            or finished.is_forfeit
            or schedule_status is not SeasonScheduleStatus.PUBLISHED
            or submission.attempt_number != match_result.attempt_number
            or submission.season_deck_name is None
        ):
            continue
        game_wins, game_losses = finished.games(user_id)
        counted.append(
            (
                submission.season_deck_id,
                SeasonDeckMatch(
                    match_id=match.id,
                    week_number=round_number,
                    is_playoff=finished.is_playoff,
                    # The name the app shows for a player everywhere else.
                    opponent_display_name=opponent_display_name or opponent_username,
                    won=finished.won(user_id),
                    game_wins=game_wins,
                    game_losses=game_losses,
                    played_at=submission.submitted_at,
                    season_id=submission.season_id,
                    submission_id=submission.id,
                    deck_name=submission.season_deck_name,
                    current_deck_name=current_deck_name,
                    recorded_deck_id=submission.recorded_season_deck_id,
                ),
            )
        )
    return counted


async def _load_season_deck_matches(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_ids: list[uuid.UUID],
) -> dict[uuid.UUID, list[SeasonDeckMatch]]:
    """The matches each deck counts, by week then time; deck stats and the deck's match list."""
    if not deck_ids:
        return {}

    matches_by_deck_id: dict[uuid.UUID, list[SeasonDeckMatch]] = defaultdict(list)
    for deck_id, deck_match in await _load_counted_matches(
        db,
        SeasonResultSubmission.season_deck_id.in_(deck_ids),
        user_id=user_id,
    ):
        # The live ids filter the query, so a deleted deck's None never lands here.
        if deck_id is not None:
            matches_by_deck_id[deck_id].append(deck_match)
    # Playoff rounds restart at 1, so the regular season comes first.
    return {
        deck_id: sorted(
            matches,
            key=lambda deck_match: (
                deck_match.is_playoff,
                deck_match.week_number,
                deck_match.played_at,
            ),
        )
        for deck_id, matches in matches_by_deck_id.items()
    }


def _season_deck_stats(matches: list[SeasonDeckMatch]) -> SeasonDeckStats:
    return SeasonDeckStats(
        match_wins=sum(1 for deck_match in matches if deck_match.won),
        match_losses=sum(1 for deck_match in matches if not deck_match.won),
        game_wins=sum(deck_match.game_wins for deck_match in matches),
        game_losses=sum(deck_match.game_losses for deck_match in matches),
        last_played_at=max((deck_match.played_at for deck_match in matches), default=None),
    )


async def _load_season_deck_stats(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_ids: list[uuid.UUID],
) -> dict[uuid.UUID, SeasonDeckStats]:
    matches_by_deck_id = await _load_season_deck_matches(db, user_id=user_id, deck_ids=deck_ids)
    return {deck_id: _season_deck_stats(matches) for deck_id, matches in matches_by_deck_id.items()}


async def _load_season_card_pool_entries(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    card_printing_ids: set[uuid.UUID],
) -> list[SeasonCardPoolEntry]:
    if not card_printing_ids:
        return []
    # Only the rows the Season Pool shows count toward ownership (#461, #495).
    result = await db.execute(
        select(SeasonCardPoolEntry)
        .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
        .where(
            *season_pool_row_conditions(season_id),
            SeasonCardPoolEntry.user_id == user_id,
            SeasonCardPoolEntry.card_printing_id.in_(card_printing_ids),
        )
    )
    return cast(list[SeasonCardPoolEntry], result.scalars().all())


async def _next_season_sort_order(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> int:
    result = await db.execute(
        select(func.max(SeasonDeck.sort_order)).where(
            SeasonDeck.season_id == season_id,
            SeasonDeck.user_id == user_id,
        )
    )
    current_max = cast(int | None, result.scalars().first())
    return 0 if current_max is None else current_max + 1


def _summary_season_result(
    deck: SeasonDeck,
    *,
    season: Season,
    card_count: int,
    summary_metadata: DeckSummaryMetadata | None = None,
    stats: SeasonDeckStats | None = None,
) -> SeasonDeckResult:
    minimum_legal_card_count = season.deck_minimum_size
    minimum_size_shortfall = max(0, minimum_legal_card_count - card_count)
    metadata = summary_metadata or DeckSummaryMetadata()
    return SeasonDeckResult(
        deck=deck,
        season=season,
        card_count=card_count,
        minimum_legal_card_count=minimum_legal_card_count,
        max_copies_per_card=season.max_copies_per_card,
        has_minimum_size_warning=minimum_size_shortfall > 0,
        minimum_size_shortfall=minimum_size_shortfall,
        representative_card=metadata.representative_card,
        representative_set=metadata.representative_set,
        color_identity=metadata.color_identity,
        key_cards=metadata.key_cards,
        mana_curve=metadata.mana_curve,
        stats=stats or SeasonDeckStats(),
    )


def _season_results_from_decks(
    decks: list[SeasonDeck],
    *,
    season: Season,
    counts_by_deck_id: dict[uuid.UUID, int],
    summary_metadata_by_deck_id: dict[uuid.UUID, DeckSummaryMetadata] | None = None,
    stats_by_deck_id: dict[uuid.UUID, SeasonDeckStats],
) -> list[SeasonDeckResult]:
    metadata_by_deck_id = summary_metadata_by_deck_id or {}
    return [
        _summary_season_result(
            deck,
            season=season,
            card_count=counts_by_deck_id.get(deck.id, 0),
            summary_metadata=metadata_by_deck_id.get(deck.id),
            stats=stats_by_deck_id.get(deck.id),
        )
        for deck in decks
    ]

def _season_pool_quantities(season_pool_entries: list[SeasonCardPoolEntry]) -> dict[uuid.UUID, int]:
    # A printing has one pool row per finish; every finish counts toward ownership (#334).
    owned_quantity_by_printing_id: dict[uuid.UUID, int] = defaultdict(int)
    for entry in season_pool_entries:
        owned_quantity_by_printing_id[entry.card_printing_id] += entry.quantity
    return dict(owned_quantity_by_printing_id)


def _build_season_deck_result(
    deck: SeasonDeck,
    *,
    season: Season,
    detail_rows: list[tuple[SeasonDeckCard, CardPrinting, ScryfallSet]],
    season_pool_entries: list[SeasonCardPoolEntry],
    matches: list[SeasonDeckMatch],
) -> SeasonDeckResult:
    groups, has_ownership_warnings, has_copy_limit_warnings = _build_group_results(
        cast(list[tuple[object, CardPrinting, ScryfallSet]], detail_rows),
        owned_quantity_by_printing_id=_season_pool_quantities(season_pool_entries),
        max_copies_per_card=season.max_copies_per_card,
    )
    minimum_legal_card_count = season.deck_minimum_size
    minimum_size_shortfall = max(0, minimum_legal_card_count - len(detail_rows))
    summary_metadata = _summary_metadata_from_cards(
        [(card, set_record) for _, card, set_record in detail_rows],
        cover_card_printing_id=deck.cover_card_printing_id,
    )
    return SeasonDeckResult(
        deck=deck,
        season=season,
        card_count=len(detail_rows),
        minimum_legal_card_count=minimum_legal_card_count,
        max_copies_per_card=season.max_copies_per_card,
        has_minimum_size_warning=minimum_size_shortfall > 0,
        minimum_size_shortfall=minimum_size_shortfall,
        has_ownership_warnings=has_ownership_warnings,
        has_copy_limit_warnings=has_copy_limit_warnings,
        groups=groups,
        representative_card=summary_metadata.representative_card,
        representative_set=summary_metadata.representative_set,
        color_identity=summary_metadata.color_identity,
        key_cards=summary_metadata.key_cards,
        mana_curve=summary_metadata.mana_curve,
        stats=_season_deck_stats(matches),
        matches=tuple(matches),
    )


async def _write_season_deck_save_failure_audit(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None,
    reason: str,
    card_count: int,
) -> None:
    await write_audit_event(
        db,
        action="deck.save",
        outcome=AuditOutcome.FAILED,
        actor_user_id=user_id,
        season_id=season_id,
        resource_type="season_deck",
        resource_id=deck_id,
        request_id=request_id,
        metadata={"reason": reason, "card_count": card_count},
    )


def _validate_season_card_for_save(
    *,
    allowed_set_ids: set[uuid.UUID],
    basic_land_set_ids: set[uuid.UUID],
    card: CardPrinting,
    set_record: ScryfallSet,
) -> None:
    card_set_ids = allowed_set_ids | basic_land_set_ids if _is_basic_land(card) else allowed_set_ids
    if card.set_id not in card_set_ids or set_record.id not in card_set_ids:
        raise SeasonDeckValidationError(
            code="card_not_in_selected_set",
            message="Card printing is not in an allowed season set.",
        )


async def _require_season_write_participant(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    allow_archived: bool = False,
) -> tuple[Season, SeasonParticipant]:
    # FOR KEY SHARE waits for an archive holding the season FOR UPDATE, so the status read below
    # is the one it commits; a write holding it makes the archive wait (#914).
    season = await _load_season(db, season_id=season_id, key_share_lock=not allow_archived)
    if season is None:
        raise SeasonDeckNotFoundError()
    participant = await _load_active_season_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if participant is None:
        raise SeasonDeckNotFoundError()
    # An archived season is frozen (#533); a player still exports a deck to keep it (D-286).
    if season.status is SeasonStatus.ARCHIVED and not allow_archived:
        raise SeasonDeckValidationError(
            code="season_archived",
            message="Decks can't change once the season is archived.",
        )
    return season, participant


async def _flush_season_deck_name(db: DeckDbSession) -> None:
    """Flush a season deck's new or changed name.

    A deck that took the name after the caller's name check, in a request that ran at the same
    time, is the same clash as one before it, not a server error (#546).
    """
    try:
        await db.flush()
    except IntegrityError as exc:
        if SEASON_DECK_NAME_CONSTRAINT not in str(exc.orig):
            raise
        raise SeasonDeckValidationError(
            code="season_deck_name_exists",
            message="Deck name already exists.",
        ) from exc


async def _require_season_deck_read_owner(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...],
) -> tuple[Season, SeasonParticipant]:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonDeckNotFoundError()
    if owner_user_id == actor_user_id:
        owner_participant = await _load_active_season_participant(
            db,
            season_id=season.id,
            user_id=owner_user_id,
        )
        if owner_participant is None:
            raise SeasonDeckNotFoundError()
        return season, owner_participant

    actor_participant = None
    if not _is_admin(actor_global_roles):
        actor_participant = await _load_active_season_participant(
            db,
            season_id=season.id,
            user_id=actor_user_id,
        )
        if not _commissioner_with_key(actor_participant, actor_permissions, "season_settings.write"):
            raise SeasonDeckNotFoundError()

    owner_participant = await _load_active_season_participant(
        db,
        season_id=season.id,
        user_id=owner_user_id,
    )
    if owner_participant is None:
        raise SeasonDeckNotFoundError()
    return season, owner_participant


async def create_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    name: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonDeckResult:
    del actor_global_roles
    timestamp = now or utc_now()
    normalized_name = _normalize_season_deck_name(name)

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        if (
            await _load_season_deck_by_name(
                db,
                season_id=season.id,
                user_id=actor_user_id,
                name=normalized_name,
            )
            is not None
        ):
            raise SeasonDeckValidationError(
                code="season_deck_name_exists",
                message="Deck name already exists.",
            )

        deck = SeasonDeck(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=actor_user_id,
            name=normalized_name,
            sort_order=await _next_season_sort_order(
                db,
                season_id=season.id,
                user_id=actor_user_id,
            ),
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(deck)
        await _flush_season_deck_name(db)
        await write_audit_event(
            db,
            action="deck.create",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={
                "name": deck.name,
                "sort_order": deck.sort_order,
                "minimum_legal_card_count": season.deck_minimum_size,
                "max_copies_per_card": season.max_copies_per_card,
            },
        )
        await db.commit()
        return _summary_season_result(deck, season=season, card_count=0)
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def list_season_decks(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    actor_permissions: tuple[str, ...] = (),
) -> list[SeasonDeckResult]:
    season, _ = await _require_season_deck_read_owner(
        db,
        season_id=season_id,
        owner_user_id=owner_user_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
        actor_permissions=actor_permissions,
    )
    decks = await _load_season_decks(db, season_id=season.id, user_id=owner_user_id)
    counts_by_deck_id = await _load_season_deck_card_counts(
        db,
        deck_ids=[deck.id for deck in decks],
    )
    summary_metadata_by_deck_id = await _load_season_deck_summary_metadata(
        db,
        deck_ids=[deck.id for deck in decks],
    )
    stats_by_deck_id = await _load_season_deck_stats(
        db,
        user_id=owner_user_id,
        deck_ids=[deck.id for deck in decks],
    )
    return _season_results_from_decks(
        decks,
        season=season,
        counts_by_deck_id=counts_by_deck_id,
        summary_metadata_by_deck_id=summary_metadata_by_deck_id,
        stats_by_deck_id=stats_by_deck_id,
    )


async def get_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    actor_permissions: tuple[str, ...] = (),
) -> SeasonDeckResult:
    season, _ = await _require_season_deck_read_owner(
        db,
        season_id=season_id,
        owner_user_id=owner_user_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
        actor_permissions=actor_permissions,
    )
    deck = await _load_season_deck(
        db,
        season_id=season.id,
        user_id=owner_user_id,
        deck_id=deck_id,
    )
    if deck is None:
        raise SeasonDeckNotFoundError()
    detail_rows = await _load_season_deck_card_rows(db, deck_id=deck.id)
    season_pool_entries = await _load_season_card_pool_entries(
        db,
        season_id=season.id,
        user_id=owner_user_id,
        card_printing_ids={card.id for _, card, _ in detail_rows},
    )
    matches_by_deck_id = await _load_season_deck_matches(
        db,
        user_id=owner_user_id,
        deck_ids=[deck.id],
    )
    return _build_season_deck_result(
        deck,
        season=season,
        detail_rows=detail_rows,
        season_pool_entries=season_pool_entries,
        matches=matches_by_deck_id.get(deck.id, []),
    )


async def get_season_card_usage(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    card_name: str,
) -> SeasonCardUsageResult:
    """The player's own season decks holding a card, and the card's match record.

    Matched by search name, as deck grouping matches, so every printing counts together.
    """
    season, _ = await _require_season_deck_read_owner(
        db,
        season_id=season_id,
        owner_user_id=actor_user_id,
        actor_user_id=actor_user_id,
        actor_global_roles=(),
        actor_permissions=(),
    )
    search_name = card_name.casefold()
    deck_result = await db.execute(
        select(SeasonDeck.id, SeasonDeck.name, func.count(SeasonDeckCard.id))
        .join(SeasonDeckCard, SeasonDeckCard.season_deck_id == SeasonDeck.id)
        .join(CardPrinting, CardPrinting.id == SeasonDeckCard.card_printing_id)
        .where(
            SeasonDeck.season_id == season.id,
            SeasonDeck.user_id == actor_user_id,
            CardPrinting.search_name == search_name,
        )
        .group_by(SeasonDeck.id, SeasonDeck.name, SeasonDeck.sort_order, SeasonDeck.created_at)
        .order_by(SeasonDeck.sort_order.asc(), SeasonDeck.created_at.asc())
    )
    deck_rows = cast(list[tuple[uuid.UUID, str, int]], deck_result.all())
    # The deck snapshot each submission kept; IN counts a match once however many copies it held.
    card_submission_ids = (
        select(SeasonResultSubmissionDeckCard.submission_id)
        .join(CardPrinting, CardPrinting.id == SeasonResultSubmissionDeckCard.card_printing_id)
        .where(CardPrinting.search_name == search_name)
    )
    counted = await _load_counted_matches(
        db,
        SeasonResultSubmission.season_id == season.id,
        SeasonResultSubmission.id.in_(card_submission_ids),
        user_id=actor_user_id,
    )
    return SeasonCardUsageResult(
        decks=tuple(
            DeckCardUsage(deck_id=deck_id, name=name, copy_count=int(count))
            for deck_id, name, count in deck_rows
        ),
        record=_season_deck_stats([deck_match for _, deck_match in counted]),
    )


async def save_season_deck_cards(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    cards: list[ProfileDeckSaveCard],
    version: str | None = None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonDeckResult:
    """Replace the deck's cards with `cards`; `version` as in save_profile_deck_cards (#810)."""
    timestamp = now or utc_now()

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        # After the season's lock (#914), before the deck and ownership reads: a pool save holds
        # it while it fits this owner's decks, so this save waits and then sees the pool it left
        # (#335). A pool save also locks the season first (FOR SHARE, which FOR KEY SHARE never
        # waits for), so both take season, owner intake, then deck.
        await _lock_owner_intake(db, season_id=season.id, owner_user_id=actor_user_id)
        # Locked, so a delete of this deck at the same time leaves this save no deck (#598).
        # FOR NO KEY UPDATE: a result entry naming the deck, holding its season FOR UPDATE, takes
        # a key-share lock on it; FOR UPDATE would deadlock with that entry over this audit row.
        deck = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
            for_update=True,
            key_share=True,
        )
        if deck is None:
            raise SeasonDeckNotFoundError()

        existing_rows = await _load_season_deck_card_rows(db, deck_id=deck.id)
        existing_by_selected_card_id = {
            selected_card.id: (selected_card, card, set_record)
            for selected_card, card, set_record in existing_rows
        }
        # As in a profile deck save; a pool change fitting the deck changes its version too (#810).
        current_cards = _current_save_cards(
            version, cards, {selected_card.id: card.id for selected_card, card, _ in existing_rows}
        )
        if current_cards is None:
            raise SeasonDeckStaleError()
        cards = current_cards

        seen_selected_card_ids: set[uuid.UUID] = set()
        new_card_printing_ids = {
            item.card_printing_id for item in cards if item.selected_card_id is None
        }
        for item in cards:
            if item.selected_card_id is None:
                continue
            if item.selected_card_id in seen_selected_card_ids:
                raise SeasonDeckValidationError(
                    code="duplicate_season_deck_selected_card",
                    message="A card in this deck is listed twice. Refresh the page and save again.",
                )
            existing = existing_by_selected_card_id.get(item.selected_card_id)
            if existing is None:
                raise SeasonDeckValidationError(
                    code="unknown_season_deck_selected_card",
                    message="A card in this save left the deck. Refresh the page and save again.",
                )
            if existing[0].card_printing_id != item.card_printing_id:
                raise SeasonDeckValidationError(
                    code="season_deck_selected_card_mismatch",
                    message="A card in this save doesn't match the deck. Refresh the page.",
                )
            seen_selected_card_ids.add(item.selected_card_id)

        loaded_new_cards = await _load_card_printings(
            db,
            card_printing_ids=new_card_printing_ids,
        )
        missing_new_card_ids = sorted(new_card_printing_ids - loaded_new_cards.keys(), key=str)
        if missing_new_card_ids:
            raise SeasonDeckValidationError(
                code="card_printing_not_available",
                message="Card printing is not available.",
            )

        # Same set rule as the season card pool: the selected set plus the additional sets.
        allowed_set_ids = await _load_allowed_season_set_ids(db, season=season)
        # Basic lands may also come from the fallback set every pool includes them from (#333).
        basic_land_set_ids: set[uuid.UUID] = set()
        if any(
            _is_basic_land(card) and card.set_id not in allowed_set_ids
            for card, _ in loaded_new_cards.values()
        ):
            fallback_set = await load_included_basic_land_fallback_set(
                db, season_set_ids=allowed_set_ids, primary_set_id=season.selected_set_id
            )
            if fallback_set is not None:
                basic_land_set_ids.add(fallback_set.id)
        final_rows: list[tuple[SeasonDeckCard, CardPrinting, ScryfallSet]] = []
        for item in cards:
            if item.selected_card_id is not None:
                final_rows.append(existing_by_selected_card_id[item.selected_card_id])
                continue

            card, set_record = loaded_new_cards[item.card_printing_id]
            _validate_season_card_for_save(
                allowed_set_ids=allowed_set_ids,
                basic_land_set_ids=basic_land_set_ids,
                card=card,
                set_record=set_record,
            )
            selected_card = SeasonDeckCard(
                id=uuid.uuid4(),
                season_deck_id=deck.id,
                card_printing_id=card.id,
                created_at=timestamp,
            )
            db.add(selected_card)
            final_rows.append((selected_card, card, set_record))

        removed_selected_card_ids = [
            selected_card_id
            for selected_card_id in existing_by_selected_card_id
            if selected_card_id not in seen_selected_card_ids
        ]
        if removed_selected_card_ids:
            await db.execute(
                delete(SeasonDeckCard).where(SeasonDeckCard.id.in_(removed_selected_card_ids))
            )

        deck.updated_at = timestamp
        await db.flush()

        season_pool_entries = await _load_season_card_pool_entries(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            card_printing_ids={card.id for _, card, _ in final_rows},
        )
        matches_by_deck_id = await _load_season_deck_matches(
            db,
            user_id=actor_user_id,
            deck_ids=[deck.id],
        )
        result = _build_season_deck_result(
            deck,
            season=season,
            detail_rows=final_rows,
            season_pool_entries=season_pool_entries,
            matches=matches_by_deck_id.get(deck.id, []),
        )
        await write_audit_event(
            db,
            action="deck.save",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={
                "card_count": result.card_count,
                "group_count": len(result.groups),
                "has_ownership_warnings": result.has_ownership_warnings,
                "has_copy_limit_warnings": result.has_copy_limit_warnings,
                "minimum_size_shortfall": result.minimum_size_shortfall,
                "removed_selected_card_ids": [str(value) for value in removed_selected_card_ids],
            },
        )
        await db.commit()
        return result
    except SeasonDeckServiceError as exc:
        await db.rollback()
        await _write_season_deck_save_failure_audit(
            db,
            season_id=season_id,
            user_id=actor_user_id,
            deck_id=deck_id,
            request_id=request_id,
            reason=exc.code,
            card_count=len(cards),
        )
        await db.commit()
        raise
    except Exception:
        await db.rollback()
        raise


async def check_season_deck_ownership(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    quantities: dict[uuid.UUID, int],
) -> DeckOwnershipCheckResult:
    """A deck-builder draft's groups against the actor's own Season Pool, as a saved deck reads them.

    The same access check as a season deck save: only an active member, for their own pool.
    """
    season, _ = await _require_season_write_participant(
        db,
        season_id=season_id,
        actor_user_id=actor_user_id,
        allow_archived=True,
    )
    detail_rows = await _load_draft_detail_rows(db, quantities=quantities)
    if detail_rows is None:
        raise SeasonDeckValidationError(
            code="card_printing_not_available",
            message="Card printing is not available.",
        )
    season_pool_entries = await _load_season_card_pool_entries(
        db,
        season_id=season.id,
        user_id=actor_user_id,
        card_printing_ids=set(quantities),
    )
    return _draft_check_result(
        detail_rows,
        owned_quantity_by_printing_id=_season_pool_quantities(season_pool_entries),
        max_copies_per_card=season.max_copies_per_card,
    )


async def copy_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonDeckResult:
    timestamp = now or utc_now()

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        # After the season's lock, as in save_season_deck_cards: the copies come from rows a pool
        # save may be fitting to the owner's pool (#335).
        await _lock_owner_intake(db, season_id=season.id, owner_user_id=actor_user_id)
        # Locked as in save_season_deck_cards: a delete at the same time leaves no deck (#598).
        source = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
            for_update=True,
            key_share=True,
        )
        if source is None:
            raise SeasonDeckNotFoundError()

        decks = await _load_season_decks(db, season_id=season.id, user_id=actor_user_id)
        source_rows = await _load_season_deck_card_rows(db, deck_id=source.id)
        copied_name = _copy_name(
            source.name,
            {deck.name for deck in decks},
            suffix=PROFILE_DECK_COPY_SUFFIX,
        )
        copied_deck = SeasonDeck(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=actor_user_id,
            name=copied_name,
            sort_order=max((deck.sort_order for deck in decks), default=-1) + 1,
            cover_card_printing_id=_kept_cover(source.cover_card_printing_id, source_rows),
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(copied_deck)
        await _flush_season_deck_name(db)

        for _, card, _ in source_rows:
            copied_card = SeasonDeckCard(
                id=uuid.uuid4(),
                season_deck_id=copied_deck.id,
                card_printing_id=card.id,
                created_at=timestamp,
            )
            db.add(copied_card)
        await db.flush()

        await write_audit_event(
            db,
            action="deck.copy",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=copied_deck.id,
            request_id=request_id,
            metadata={
                "source_deck_id": str(source.id),
                "source_name": source.name,
                "copied_name": copied_deck.name,
                "sort_order": copied_deck.sort_order,
                "card_count": len(source_rows),
            },
        )
        await db.commit()
        # The copy's cards are the source's, so its summary shows the cover it keeps.
        return _summary_season_result(
            copied_deck,
            season=season,
            card_count=len(source_rows),
            summary_metadata=_summary_metadata_from_cards(
                [(card, set_record) for _, card, set_record in source_rows],
                cover_card_printing_id=copied_deck.cover_card_printing_id,
            ),
        )
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def delete_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None = None,
) -> None:
    try:
        # The season first, FOR KEY SHARE: the lock this delete's audit row takes anyway. A result
        # entry holds the season FOR UPDATE while it names this deck, so the two queue here; taken
        # after the deck, each would hold what the other waits for (#598).
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        # The locks a deck save or copy takes, in their order: one landing meanwhile waits, then
        # finds no deck (#598). The intake lock before the deck's, or a pool save fitting this
        # deck's cards (it holds them, then updates the deck) deadlocks with the deck lock.
        await _lock_owner_intake(db, season_id=season.id, owner_user_id=actor_user_id)
        deck = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
            for_update=True,
        )
        if deck is None:
            raise SeasonDeckNotFoundError()

        await db.execute(delete(SeasonDeckCard).where(SeasonDeckCard.season_deck_id == deck.id))
        await db.execute(delete(SeasonDeck).where(SeasonDeck.id == deck.id))
        await write_audit_event(
            db,
            action="deck.delete",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={"name": deck.name},
        )
        await db.commit()
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def rename_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    name: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonDeckResult:
    normalized_name = _normalize_season_deck_name(name)

    try:
        # The check saving the deck's cards makes: the owner, an active member of the season.
        # The season FOR KEY SHARE first, as the delete takes it: the name change holds the deck
        # FOR UPDATE, so a result entry naming it would deadlock with this audit row (#598).
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        # Locked first, so a rename racing this one waits and audits the name this one leaves.
        deck = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
            for_update=True,
        )
        if deck is None:
            raise SeasonDeckNotFoundError()
        # Deck creation's name rule; the deck's own name is no clash.
        same_name = await _load_season_deck_by_name(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            name=normalized_name,
        )
        if same_name is not None and same_name.id != deck.id:
            raise SeasonDeckValidationError(
                code="season_deck_name_exists",
                message="Deck name already exists.",
            )

        old_name = deck.name
        deck.name = normalized_name
        deck.updated_at = now or utc_now()
        await _flush_season_deck_name(db)
        await write_audit_event(
            db,
            action="season_deck.rename",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={"old_name": old_name, "new_name": deck.name},
        )
        await db.commit()
        return await _load_season_deck_summary(db, deck, season=season)
    except Exception:
        await db.rollback()
        raise


async def _season_deck_holds_card(
    db: DeckDbSession, *, deck_id: uuid.UUID, card_printing_id: uuid.UUID
) -> bool:
    result = await db.execute(
        select(SeasonDeckCard.id)
        .where(
            SeasonDeckCard.season_deck_id == deck_id,
            SeasonDeckCard.card_printing_id == card_printing_id,
        )
        .limit(1)
    )
    return result.scalar_one_or_none() is not None


async def set_season_deck_cover(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    cover_card_printing_id: uuid.UUID | None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonDeckResult:
    """Chooses the deck's cover from its cards (#467); None goes back to the default cover."""
    try:
        # The check saving the deck's cards makes: the owner, an active member of the season.
        # The season FOR KEY SHARE first, as the delete takes it: this holds the deck FOR UPDATE,
        # so a result entry naming it would deadlock with this audit row (#598).
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        # Locked first, so a cover change racing this one waits and audits the cover this one leaves.
        deck = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
            for_update=True,
        )
        if deck is None:
            raise SeasonDeckNotFoundError()
        if cover_card_printing_id is not None and not await _season_deck_holds_card(
            db, deck_id=deck.id, card_printing_id=cover_card_printing_id
        ):
            raise SeasonDeckValidationError(
                code="cover_card_not_in_deck",
                message="That card is not in this deck.",
            )

        old_cover = deck.cover_card_printing_id
        # Use default is always offered (AID-430): with nothing chosen it changes and audits nothing.
        if old_cover is not None or cover_card_printing_id is not None:
            deck.cover_card_printing_id = cover_card_printing_id
            deck.updated_at = now or utc_now()
            await db.flush()
            await write_audit_event(
                db,
                action="season_deck.cover",
                outcome=AuditOutcome.SUCCEEDED,
                actor_user_id=actor_user_id,
                season_id=season.id,
                resource_type="season_deck",
                resource_id=deck.id,
                request_id=request_id,
                metadata=_cover_change_metadata(old_cover, cover_card_printing_id),
            )
        await db.commit()
        return await _load_season_deck_summary(db, deck, season=season)
    except Exception:
        await db.rollback()
        raise


async def _load_season_deck_summary(
    db: DeckDbSession, deck: SeasonDeck, *, season: Season
) -> SeasonDeckResult:
    """The deck as a deck library lists it, cover and record included."""
    counts_by_deck_id = await _load_season_deck_card_counts(db, deck_ids=[deck.id])
    summary_metadata_by_deck_id = await _load_season_deck_summary_metadata(db, deck_ids=[deck.id])
    stats_by_deck_id = await _load_season_deck_stats(db, user_id=deck.user_id, deck_ids=[deck.id])
    return _summary_season_result(
        deck,
        season=season,
        card_count=counts_by_deck_id.get(deck.id, 0),
        summary_metadata=summary_metadata_by_deck_id.get(deck.id),
        stats=stats_by_deck_id.get(deck.id),
    )


async def reorder_season_decks(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_ids: list[uuid.UUID],
    request_id: str | None = None,
    now: datetime | None = None,
) -> list[SeasonDeckResult]:
    timestamp = now or utc_now()

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        decks = await _load_season_decks(db, season_id=season.id, user_id=actor_user_id)
        existing_ids = [deck.id for deck in decks]
        if len(set(deck_ids)) != len(deck_ids) or set(existing_ids) != set(deck_ids):
            raise SeasonDeckValidationError(
                code="invalid_season_deck_order",
                message="The new order must list each of your decks once. Refresh the page.",
            )

        decks_by_id = {deck.id: deck for deck in decks}
        reordered: list[SeasonDeck] = []
        for position, deck_id in enumerate(deck_ids):
            deck = decks_by_id[deck_id]
            deck.sort_order = position
            deck.updated_at = timestamp
            reordered.append(deck)

        await db.flush()
        await write_audit_event(
            db,
            action="deck.reorder",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck_collection",
            request_id=request_id,
            metadata={"deck_ids": [str(deck_id) for deck_id in deck_ids]},
        )
        await db.commit()

        counts_by_deck_id = await _load_season_deck_card_counts(
            db,
            deck_ids=[deck.id for deck in reordered],
        )
        stats_by_deck_id = await _load_season_deck_stats(
            db,
            user_id=actor_user_id,
            deck_ids=[deck.id for deck in reordered],
        )
        return _season_results_from_decks(
            reordered,
            season=season,
            counts_by_deck_id=counts_by_deck_id,
            stats_by_deck_id=stats_by_deck_id,
        )
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def export_season_deck_to_profile(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    timestamp = now or utc_now()

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
            allow_archived=True,
        )
        source = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
        )
        if source is None:
            raise SeasonDeckNotFoundError()

        existing_profile_decks = await _load_profile_decks(db, user_id=actor_user_id)
        source_rows = await _load_season_deck_card_rows(db, deck_id=source.id)
        existing_names = {deck.name for deck in existing_profile_decks}
        export_name = (
            source.name
            if source.name not in existing_names
            else _copy_name(
                source.name,
                existing_names,
                suffix=SEASON_DECK_EXPORT_SUFFIX,
            )
        )
        exported_deck = ProfileDeck(
            id=uuid.uuid4(),
            user_id=actor_user_id,
            name=export_name,
            minimum_legal_card_count=season.deck_minimum_size,
            is_collection=False,
            sort_order=max((deck.sort_order for deck in existing_profile_decks), default=-1) + 1,
            cover_card_printing_id=_kept_cover(source.cover_card_printing_id, source_rows),
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(exported_deck)
        try:
            await _flush_profile_deck_name(db)
        except ProfileDeckValidationError as exc:
            # The season routes answer season deck errors only; the code still names the clash.
            raise SeasonDeckValidationError(code=exc.code, message=exc.message) from exc

        for _, card, _ in source_rows:
            copied_card = ProfileDeckCard(
                id=uuid.uuid4(),
                profile_deck_id=exported_deck.id,
                card_printing_id=card.id,
                created_at=timestamp,
            )
            db.add(copied_card)
        await db.flush()

        await write_audit_event(
            db,
            action="deck.export",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=source.id,
            request_id=request_id,
            metadata={
                "profile_deck_id": str(exported_deck.id),
                "exported_name": exported_deck.name,
                "minimum_legal_card_count": exported_deck.minimum_legal_card_count,
                "card_count": len(source_rows),
            },
        )
        await db.commit()
        return _summary_result(
            exported_deck,
            card_count=len(source_rows),
            summary_metadata=_summary_metadata_from_cards(
                [(card, set_record) for _, card, set_record in source_rows],
                cover_card_printing_id=exported_deck.cover_card_printing_id,
            ),
        )
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "DeckCardUsage",
    "DeckDbSession",
    "DeckOwnershipCheckResult",
    "ProfileDeckCardGroupResult",
    "ProfileDeckCardResult",
    "ProfileDeckDbSession",
    "ProfileDeckNotFoundError",
    "ProfileDeckResult",
    "ProfileDeckSaveCard",
    "ProfileDeckServiceError",
    "ProfileDeckValidationError",
    "SeasonCardUsageResult",
    "SeasonDeckMatch",
    "SeasonDeckNotFoundError",
    "SeasonDeckResult",
    "SeasonDeckServiceError",
    "SeasonDeckStaleError",
    "SeasonDeckStats",
    "SeasonDeckValidationError",
    "check_profile_deck_ownership",
    "check_season_deck_ownership",
    "copy_profile_deck",
    "copy_season_deck",
    "create_profile_deck",
    "create_season_deck",
    "delete_profile_deck",
    "delete_season_deck",
    "export_season_deck_to_profile",
    "get_profile_deck",
    "get_season_card_usage",
    "get_season_deck",
    "list_profile_deck_card_usage",
    "list_profile_decks",
    "list_season_decks",
    "rename_profile_deck",
    "rename_season_deck",
    "reorder_profile_decks",
    "reorder_season_decks",
    "save_profile_deck_cards",
    "save_season_deck_cards",
    "set_profile_deck_cover",
    "set_season_deck_cover",
]
