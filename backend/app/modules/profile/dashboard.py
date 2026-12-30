"""The profile dashboard (#260): streak, recent matches, season history, league insights and the
deck spotlight, across all the player's seasons. Also the current season's progress (#261).

Counting follows standings and #253: only resolved results count and playoff matches count;
forfeits count in records and streaks but not in deck stats. A fixed set of queries across
every season, never one per season or per match.
"""

from __future__ import annotations

import uuid
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from itertools import groupby
from typing import Literal, cast

from sqlalchemy import ColumnElement, case, or_, select
from sqlalchemy.orm import aliased

from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.models import SeasonDeck
from app.modules.decks.services import (
    SeasonDeckMatch,
    SeasonDeckStats,
    _load_counted_matches,
    _load_season_deck_summary_metadata,
    _season_deck_stats,
)
from app.modules.profile.services import ProfileDbSession, _format_win_rate, _ordinal
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
)
from app.modules.seasons.standings import (
    FINISHED_RESULT_STATUSES,
    build_regular_season_standings,
    read_finished_match,
)
from app.modules.users.models import User
from app.modules.vault.services import load_season_card_allowance, load_season_pool_card_names

MatchOutcome = Literal["W", "L"]
ColorCode = Literal["W", "U", "B", "R", "G", "C"]

RECENT_RESULTS_LIMIT = 10
RECENT_MATCHES_LIMIT = 5
TOUGHEST_OPPONENT_MIN_MATCHES = 2
# Ties go in WUBRG order, colorless last.
COLOR_ORDER: tuple[ColorCode, ...] = ("W", "U", "B", "R", "G", "C")


@dataclass(frozen=True)
class ProfileMatchRecord:
    """One of the player's results as standings count it."""

    match_id: uuid.UUID
    season_id: uuid.UUID
    season_name: str
    # The regular-season week or the playoff round, as the schedule names it.
    round_label: str
    is_playoff: bool
    opponent_user_id: uuid.UUID
    opponent_display_name: str
    won: bool
    is_forfeit: bool
    game_wins: int
    game_losses: int


@dataclass(frozen=True)
class ProfileStreakSummary:
    # Oldest first.
    recent_results: tuple[MatchOutcome, ...] = ()
    current_streak_result: MatchOutcome | None = None
    current_streak: int = 0
    best_win_streak: int = 0
    worst_losing_streak: int = 0


@dataclass(frozen=True)
class ProfileRecentMatch:
    record: ProfileMatchRecord
    # None for a forfeit, or when the player named no deck.
    deck_name: str | None
    # The deck's name now (#466); None also once the deck is gone.
    current_deck_name: str | None = None


@dataclass(frozen=True)
class ProfileSeasonHistoryRow:
    season_id: uuid.UUID
    season_name: str
    set_name: str | None
    set_code: str | None
    # Regular-season rank of the field, such as "2nd of 8".
    finish: str | None
    # Playoffs and forfeits count; forfeit games do not.
    record: SeasonDeckStats
    playoff_result: str | None


@dataclass(frozen=True)
class ProfileOpponentRecord:
    user_id: uuid.UUID
    display_name: str
    wins: int
    losses: int


@dataclass(frozen=True)
class ProfileInsights:
    most_played_color: ColorCode | None = None
    most_played_color_matches: int = 0
    toughest_opponent: ProfileOpponentRecord | None = None
    # Share of the non-forfeit matches won 2-0, with or without a submitted deck.
    sweep_rate: str | None = None
    sweeps: int = 0
    sweep_matches: int = 0


@dataclass(frozen=True)
class ProfileDeckSpotlight:
    # None once the deck is deleted (#511).
    deck_id: uuid.UUID | None
    season_id: uuid.UUID
    season_name: str | None
    name: str | None
    representative_card: CardPrinting | None
    representative_set: ScryfallSet | None
    color_identity: tuple[str, ...]
    stats: SeasonDeckStats


@dataclass(frozen=True)
class ProfileDashboard:
    streak: ProfileStreakSummary = ProfileStreakSummary()
    # Newest first.
    recent_matches: tuple[ProfileRecentMatch, ...] = ()
    # Oldest first; also the win-rate trend, one point per season.
    season_history: tuple[ProfileSeasonHistoryRow, ...] = ()
    insights: ProfileInsights = ProfileInsights()
    # The most-played season deck, which is also the insights' most-played deck.
    deck_spotlight: ProfileDeckSpotlight | None = None


@dataclass(frozen=True)
class ProfileSeasonMatch:
    """One of the player's matches this season, played or still to come."""

    match_id: uuid.UUID
    # The regular-season week or the playoff round, as the schedule names it.
    round_label: str
    is_playoff: bool
    is_bye: bool
    # None for a bye.
    opponent_display_name: str | None
    # None until the result counts.
    record: ProfileMatchRecord | None
    # None for a forfeit, or when the player named no deck.
    deck_name: str | None
    # The deck's name now (#466); None also once the deck is gone.
    current_deck_name: str | None = None


@dataclass(frozen=True)
class ProfileSeasonTrendPoint:
    """The season's match record after a played week, with that week's games."""

    round_label: str
    is_playoff: bool
    match_wins: int
    match_losses: int
    # A forfeit plays no games.
    game_wins: int
    game_losses: int
    is_forfeit: bool

    @property
    def match_win_rate(self) -> str:
        return _format_win_rate(self.match_wins, self.match_losses)


@dataclass(frozen=True)
class ProfileCurrentDeck:
    deck_id: uuid.UUID
    name: str
    stats: SeasonDeckStats


@dataclass(frozen=True)
class ProfilePoolProgress:
    # Distinct card names, so variant printings count once.
    owned_card_names: int
    total_card_names: int


@dataclass(frozen=True)
class ProfileSeasonProgress:
    """The player's current season so far (#261)."""

    # Regular weeks then playoff rounds, oldest first.
    matches: tuple[ProfileSeasonMatch, ...] = ()
    streak: ProfileStreakSummary = ProfileStreakSummary()
    # One point per played week, oldest first.
    trend: tuple[ProfileSeasonTrendPoint, ...] = ()
    # Playoffs and forfeits count; forfeit games do not.
    record: SeasonDeckStats = SeasonDeckStats()
    # The deck on the player's latest submission this season; None when it names none.
    current_deck: ProfileCurrentDeck | None = None
    # None when the season has no sets.
    pool_progress: ProfilePoolProgress | None = None


@dataclass(frozen=True)
class ProfileDeckRecord:
    """A season deck and its counted matches (#707): playoffs count, forfeits don't (#253)."""

    # None once the deck is deleted (#511); its matches still count under the id they recorded.
    deck_id: uuid.UUID | None
    season_id: uuid.UUID
    season_name: str | None
    # The deck as it is called now; once it is gone, the name its last result kept.
    name: str | None
    # The name its last result kept, when the deck has been renamed since (#466).
    played_as: str | None
    representative_card: CardPrinting | None
    representative_set: ScryfallSet | None
    stats: SeasonDeckStats
    # By week then time, the playoff rounds after the regular season.
    matches: tuple[SeasonDeckMatch, ...]


@dataclass(frozen=True)
class ProfileSeasonDetail:
    """One season the player was in, for the profile's Season tab (#707, AID-910)."""

    season: Season
    allowed_set: ScryfallSet | None
    progress: ProfileSeasonProgress
    # Once the regular season is finalized: the League Table finish, such as "2nd of 9".
    final_standing: str | None
    # The finalized bracket's label for the player, such as "Runner-up".
    playoff_result: str | None
    # The cards in the player's Season Pool.
    pool_cards: int
    # Most played first.
    decks_used: tuple[ProfileDeckRecord, ...]


async def _load_match_records(
    db: ProfileDbSession,
    *conditions: ColumnElement[bool],
    user_id: uuid.UUID,
) -> list[ProfileMatchRecord]:
    """Every season's resolved results for the player, in the order they were played.

    The conditions narrow the matches, such as to one season.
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
            SeasonMatchResult,
            SeasonMatch,
            Season.name,
            SeasonScheduleRound.label,
            SeasonSchedule.kind,
            # The name columns only; the opponent's account row stays unloaded.
            opponent.id,
            opponent.display_name,
            opponent.username,
            player_one,
            player_two,
        )
        .join(SeasonMatch, SeasonMatch.id == SeasonMatchResult.match_id)
        .join(Season, Season.id == SeasonMatch.season_id)
        .join(SeasonSchedule, SeasonSchedule.id == SeasonMatch.schedule_id)
        .join(SeasonScheduleRound, SeasonScheduleRound.id == SeasonMatch.round_id)
        .join(opponent, opponent.id == opponent_user_id)
        .join(player_one, player_one.id == SeasonMatch.player_one_participant_id)
        .join(player_two, player_two.id == SeasonMatch.player_two_participant_id)
        .where(
            or_(
                SeasonMatch.player_one_user_id == user_id,
                SeasonMatch.player_two_user_id == user_id,
            ),
            SeasonMatchResult.status.in_(FINISHED_RESULT_STATUSES),
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
            *conditions,
        )
        .order_by(
            Season.season_start_date.asc(),
            Season.created_at.asc(),
            Season.id.asc(),
            # Playoff rounds restart at 1, so the regular season comes first.
            case((SeasonSchedule.kind == SeasonScheduleKind.PLAYOFF, 1), else_=0),
            SeasonScheduleRound.round_number.asc(),
            SeasonMatchResult.created_at.asc(),
        )
    )
    rows = cast(
        list[
            tuple[
                SeasonMatchResult,
                SeasonMatch,
                str,
                str,
                SeasonScheduleKind,
                uuid.UUID,
                str | None,
                str,
                SeasonParticipant,
                SeasonParticipant,
            ]
        ],
        result.all(),
    )
    records: list[ProfileMatchRecord] = []
    for (
        match_result,
        match,
        season_name,
        round_label,
        schedule_kind,
        opponent_id,
        opponent_display_name,
        opponent_username,
        player_one_seat,
        player_two_seat,
    ) in rows:
        finished = read_finished_match(
            match,
            match_result,
            players=(player_one_seat, player_two_seat),
            is_playoff=schedule_kind is SeasonScheduleKind.PLAYOFF,
        )
        if finished is None:
            continue
        game_wins, game_losses = finished.games(user_id)
        records.append(
            ProfileMatchRecord(
                match_id=match.id,
                season_id=match.season_id,
                season_name=season_name,
                round_label=round_label,
                is_playoff=finished.is_playoff,
                opponent_user_id=opponent_id,
                opponent_display_name=opponent_display_name or opponent_username,
                won=finished.won(user_id),
                is_forfeit=finished.is_forfeit,
                game_wins=game_wins,
                game_losses=game_losses,
            )
        )
    return records


def _streak_summary(records: Sequence[ProfileMatchRecord]) -> ProfileStreakSummary:
    outcomes: list[MatchOutcome] = ["W" if record.won else "L" for record in records]
    current: MatchOutcome | None = None
    run = best_win = worst_loss = 0
    for outcome in outcomes:
        run = run + 1 if outcome == current else 1
        current = outcome
        if outcome == "W":
            best_win = max(best_win, run)
        else:
            worst_loss = max(worst_loss, run)
    return ProfileStreakSummary(
        recent_results=tuple(outcomes[-RECENT_RESULTS_LIMIT:]),
        current_streak_result=current,
        current_streak=run,
        best_win_streak=best_win,
        worst_losing_streak=worst_loss,
    )


def _recent_matches(
    records: Sequence[ProfileMatchRecord],
    *,
    deck_names: Mapping[uuid.UUID, str | None],
    current_deck_names: Mapping[uuid.UUID, str | None],
) -> tuple[ProfileRecentMatch, ...]:
    return tuple(
        ProfileRecentMatch(
            record=record,
            deck_name=deck_names.get(record.match_id),
            current_deck_name=current_deck_names.get(record.match_id),
        )
        for record in reversed(records[-RECENT_MATCHES_LIMIT:])
    )


def _toughest_opponent(records: Sequence[ProfileMatchRecord]) -> ProfileOpponentRecord | None:
    """The opponent the player lost to most, over at least two matches."""
    tallies: dict[uuid.UUID, list[int]] = defaultdict(lambda: [0, 0])
    names: dict[uuid.UUID, str] = {}
    for record in records:
        tallies[record.opponent_user_id][0 if record.won else 1] += 1
        names[record.opponent_user_id] = record.opponent_display_name
    candidates = [
        ProfileOpponentRecord(
            user_id=opponent_id,
            display_name=names[opponent_id],
            wins=wins,
            losses=losses,
        )
        for opponent_id, (wins, losses) in tallies.items()
        if losses > 0 and wins + losses >= TOUGHEST_OPPONENT_MIN_MATCHES
    ]
    return min(
        candidates,
        key=lambda opponent: (-opponent.losses, opponent.wins, opponent.display_name.casefold()),
        default=None,
    )


def _season_record(records: Sequence[ProfileMatchRecord]) -> SeasonDeckStats:
    # A forfeit plays no games, so only its match counts.
    played = [record for record in records if not record.is_forfeit]
    return SeasonDeckStats(
        match_wins=sum(1 for record in records if record.won),
        match_losses=sum(1 for record in records if not record.won),
        game_wins=sum(record.game_wins for record in played),
        game_losses=sum(record.game_losses for record in played),
    )


def _season_history_rows(
    *,
    user_id: uuid.UUID,
    # Each season with its set's name and code.
    seasons: Sequence[tuple[Season, str | None, str | None]],
    participants: Sequence[tuple[SeasonParticipant, User]],
    matches: Sequence[SeasonMatch],
    results: Sequence[SeasonMatchResult],
    playoff_results: Mapping[uuid.UUID, str | None],
    records: Sequence[ProfileMatchRecord],
) -> tuple[ProfileSeasonHistoryRow, ...]:
    participants_by_season: dict[uuid.UUID, list[tuple[SeasonParticipant, User]]] = defaultdict(
        list
    )
    for participant, user in participants:
        participants_by_season[participant.season_id].append((participant, user))
    matches_by_season: dict[uuid.UUID, list[SeasonMatch]] = defaultdict(list)
    for match in matches:
        matches_by_season[match.season_id].append(match)
    results_by_season: dict[uuid.UUID, list[SeasonMatchResult]] = defaultdict(list)
    for match_result in results:
        results_by_season[match_result.season_id].append(match_result)
    records_by_season: dict[uuid.UUID, list[ProfileMatchRecord]] = defaultdict(list)
    for record in records:
        records_by_season[record.season_id].append(record)

    rows: list[ProfileSeasonHistoryRow] = []
    for season, set_name, set_code in seasons:
        finish: str | None = None
        # The same standings the season page shows, so the finish matches it.
        if matches_by_season[season.id]:
            standings = build_regular_season_standings(
                participants=tuple(participants_by_season[season.id]),
                matches=tuple(matches_by_season[season.id]),
                results=tuple(results_by_season[season.id]),
            )
            row = next((row for row in standings if row.user.id == user_id), None)
            if row is not None:
                finish = f"{_ordinal(row.rank)} of {len(standings)}"
        rows.append(
            ProfileSeasonHistoryRow(
                season_id=season.id,
                season_name=season.name,
                set_name=set_name,
                set_code=set_code,
                finish=finish,
                record=_season_record(records_by_season[season.id]),
                playoff_result=playoff_results.get(season.id),
            )
        )
    return tuple(rows)


async def _load_season_history(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    records: Sequence[ProfileMatchRecord],
    season_id: uuid.UUID | None = None,
) -> tuple[ProfileSeasonHistoryRow, ...]:
    """The seasons the career league stats use, with every season's standings read in one go.

    season_id narrows it to that one season (the profile's Season tab, #707).
    """
    season_result = await db.execute(
        select(Season, ScryfallSet.name, ScryfallSet.code)
        .join(SeasonParticipant, SeasonParticipant.season_id == Season.id)
        .outerjoin(ScryfallSet, ScryfallSet.id == Season.selected_set_id)
        .where(
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
            Season.regular_season_finalized_at.is_not(None),
            *([Season.id == season_id] if season_id is not None else []),
        )
        .order_by(Season.season_start_date.asc(), Season.created_at.asc())
    )
    seasons = cast(list[tuple[Season, str | None, str | None]], season_result.all())
    if not seasons:
        return ()
    season_ids = [season.id for season, _, _ in seasons]
    regular_schedule_ids = select(SeasonSchedule.id).where(
        SeasonSchedule.season_id.in_(season_ids),
        SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
        SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
    )
    participant_result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id.in_(season_ids),
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username.asc())
    )
    match_result = await db.execute(
        select(SeasonMatch).where(SeasonMatch.schedule_id.in_(regular_schedule_ids))
    )
    outcome_result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.schedule_id.in_(regular_schedule_ids))
    )
    # The same finalized brackets the career playoff stats use.
    seed_result = await db.execute(
        select(SeasonPlayoffBracket.season_id, SeasonPlayoffSeed.final_label)
        .join(SeasonPlayoffSeed, SeasonPlayoffSeed.bracket_id == SeasonPlayoffBracket.id)
        .where(
            SeasonPlayoffSeed.user_id == user_id,
            SeasonPlayoffBracket.season_id.in_(season_ids),
            SeasonPlayoffBracket.finalized_at.is_not(None),
        )
    )
    return _season_history_rows(
        user_id=user_id,
        seasons=seasons,
        participants=cast(list[tuple[SeasonParticipant, User]], participant_result.all()),
        matches=cast(list[SeasonMatch], match_result.scalars().all()),
        results=cast(list[SeasonMatchResult], outcome_result.scalars().all()),
        playoff_results=dict(cast(list[tuple[uuid.UUID, str | None]], seed_result.all())),
        records=records,
    )


async def _load_submission_colors(
    db: ProfileDbSession,
    *,
    submission_ids: list[uuid.UUID],
) -> dict[uuid.UUID, set[str]]:
    """The color identity of each submitted deck snapshot; a submission without one is absent."""
    if not submission_ids:
        return {}
    result = await db.execute(
        select(SeasonResultSubmissionDeckCard.submission_id, CardPrinting.color_identity)
        .join(CardPrinting, CardPrinting.id == SeasonResultSubmissionDeckCard.card_printing_id)
        .where(SeasonResultSubmissionDeckCard.submission_id.in_(submission_ids))
    )
    colors: dict[uuid.UUID, set[str]] = defaultdict(set)
    for submission_id, color_identity in cast(list[tuple[uuid.UUID, list[str]]], result.all()):
        colors[submission_id].update(color_identity or [])
    return dict(colors)


def _most_played_color(
    deck_matches: Sequence[SeasonDeckMatch],
    colors_by_submission: Mapping[uuid.UUID, set[str]],
) -> tuple[ColorCode, int] | None:
    """Each match counts once per color of its submitted deck, or once as colorless."""
    counts: Counter[ColorCode] = Counter()
    for deck_match in deck_matches:
        colors = colors_by_submission.get(deck_match.submission_id)
        if colors is None:
            continue
        deck_colors = [color for color in COLOR_ORDER[:-1] if color in colors]
        counts.update(deck_colors or ["C"])
    if not counts:
        return None
    color = min(counts, key=lambda code: (-counts[code], COLOR_ORDER.index(code)))
    return color, counts[color]


def _league_insights(
    *,
    records: Sequence[ProfileMatchRecord],
    deck_matches: Sequence[SeasonDeckMatch],
    colors_by_submission: Mapping[uuid.UUID, set[str]],
) -> ProfileInsights:
    most_played_color = _most_played_color(deck_matches, colors_by_submission)
    # Every played result counts, with or without a submitted deck; forfeits play no games.
    played = [record for record in records if not record.is_forfeit]
    sweeps = sum(
        1 for record in played if record.won and record.game_wins == 2 and record.game_losses == 0
    )
    return ProfileInsights(
        most_played_color=most_played_color[0] if most_played_color else None,
        most_played_color_matches=most_played_color[1] if most_played_color else 0,
        toughest_opponent=_toughest_opponent(records),
        sweep_rate=_format_win_rate(sweeps, len(played) - sweeps) if played else None,
        sweeps=sweeps,
        sweep_matches=len(played),
    )


def _deck_groups(
    counted: Sequence[tuple[uuid.UUID | None, SeasonDeckMatch]],
) -> list[tuple[uuid.UUID | None, list[SeasonDeckMatch]]]:
    """The counted matches grouped by season deck, each with the deck's live id.

    A deleted deck has no live id (#511), so its matches group by the deck id they recorded
    (D-149): a renamed deck stays one deck, decks that reused a name stay apart.
    """
    decks: dict[
        uuid.UUID | tuple[uuid.UUID, str | None], list[tuple[uuid.UUID | None, SeasonDeckMatch]]
    ] = defaultdict(list)
    for deck_id, deck_match in counted:
        # An image without #511 that served after 20261205_0041 recorded no id; once that
        # result's deck is deleted, its stored name is all that is left to group by.
        key = deck_id or deck_match.recorded_deck_id or (deck_match.season_id, deck_match.deck_name)
        decks[key].append((deck_id, deck_match))
    # A deck's matches share its live id, None once it is deleted.
    return [(deck[0][0], [deck_match for _, deck_match in deck]) for deck in decks.values()]


def _last_played(matches: Sequence[SeasonDeckMatch]) -> datetime:
    return max(deck_match.played_at for deck_match in matches)


def _most_played_deck(
    counted: Sequence[tuple[uuid.UUID | None, SeasonDeckMatch]],
) -> tuple[uuid.UUID | None, list[SeasonDeckMatch]] | None:
    """The season deck with the most counted matches; a tie goes to the one played last.

    A deleted deck can still be the most played (AID-413).
    """
    return max(
        _deck_groups(counted),
        key=lambda deck: (len(deck[1]), _last_played(deck[1])),
        default=None,
    )


async def _load_deck_spotlight(
    db: ProfileDbSession,
    *,
    counted: Sequence[tuple[uuid.UUID | None, SeasonDeckMatch]],
    season_names: Mapping[uuid.UUID, str],
) -> ProfileDeckSpotlight | None:
    most_played = _most_played_deck(counted)
    if most_played is None:
        return None
    deck_id, matches = most_played
    latest = max(matches, key=lambda deck_match: deck_match.played_at)
    # A deleted deck has no live cards to sum up; it keeps its stored name below.
    metadata = (
        (await _load_season_deck_summary_metadata(db, deck_ids=[deck_id])).get(deck_id)
        if deck_id is not None
        else None
    )
    return ProfileDeckSpotlight(
        deck_id=deck_id,
        season_id=latest.season_id,
        season_name=season_names.get(latest.season_id),
        # The deck as it is called now (#466); once it is gone, the name its last result kept.
        name=latest.current_deck_name or latest.deck_name,
        representative_card=metadata.representative_card if metadata else None,
        representative_set=metadata.representative_set if metadata else None,
        color_identity=metadata.color_identity if metadata else (),
        stats=_season_deck_stats(matches),
    )


async def build_profile_dashboard(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> ProfileDashboard:
    records = await _load_match_records(db, user_id=user_id)
    # Deck stats' counted matches: confirmed results only, so forfeits stay out.
    counted = await _load_counted_matches(db, user_id=user_id)
    deck_matches = [deck_match for _, deck_match in counted]
    colors_by_submission = await _load_submission_colors(
        db,
        submission_ids=[deck_match.submission_id for deck_match in deck_matches],
    )
    return ProfileDashboard(
        streak=_streak_summary(records),
        recent_matches=_recent_matches(
            records,
            deck_names={deck_match.match_id: deck_match.deck_name for deck_match in deck_matches},
            current_deck_names={
                deck_match.match_id: deck_match.current_deck_name for deck_match in deck_matches
            },
        ),
        season_history=await _load_season_history(db, user_id=user_id, records=records),
        insights=_league_insights(
            records=records,
            deck_matches=deck_matches,
            colors_by_submission=colors_by_submission,
        ),
        deck_spotlight=await _load_deck_spotlight(
            db,
            counted=counted,
            season_names={record.season_id: record.season_name for record in records},
        ),
    )


async def _load_season_matches(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    season_id: uuid.UUID,
) -> list[tuple[uuid.UUID, bool, str, SeasonScheduleKind, str | None, str | None]]:
    """The player's matches and byes on the season's published schedules, oldest first.

    A playoff round without an opponent yet has no match, so it is not here.
    """
    opponent = aliased(User)
    opponent_user_id = case(
        (SeasonMatch.player_one_user_id == user_id, SeasonMatch.player_two_user_id),
        else_=SeasonMatch.player_one_user_id,
    )
    result = await db.execute(
        select(
            SeasonMatch.id,
            SeasonMatch.is_bye,
            SeasonScheduleRound.label,
            SeasonSchedule.kind,
            # The name columns only; the opponent's account row stays unloaded.
            opponent.display_name,
            opponent.username,
        )
        .join(SeasonSchedule, SeasonSchedule.id == SeasonMatch.schedule_id)
        .join(SeasonScheduleRound, SeasonScheduleRound.id == SeasonMatch.round_id)
        # A bye has no opponent.
        .outerjoin(opponent, opponent.id == opponent_user_id)
        .where(
            SeasonMatch.season_id == season_id,
            or_(
                SeasonMatch.player_one_user_id == user_id,
                SeasonMatch.player_two_user_id == user_id,
                SeasonMatch.bye_user_id == user_id,
            ),
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
            # A cancelled match will not be played.
            SeasonMatch.status != SeasonMatchStatus.CANCELLED,
        )
        .order_by(
            # Playoff rounds restart at 1, so the regular season comes first.
            case((SeasonSchedule.kind == SeasonScheduleKind.PLAYOFF, 1), else_=0),
            SeasonScheduleRound.round_number.asc(),
        )
    )
    return cast(
        list[tuple[uuid.UUID, bool, str, SeasonScheduleKind, str | None, str | None]],
        result.all(),
    )


def _season_trend(records: Sequence[ProfileMatchRecord]) -> tuple[ProfileSeasonTrendPoint, ...]:
    """The season's match record after each played week, from records in the order played."""
    points: list[ProfileSeasonTrendPoint] = []
    match_wins = match_losses = 0
    for (is_playoff, round_label), week in groupby(
        records, key=lambda record: (record.is_playoff, record.round_label)
    ):
        week_records = list(week)
        week_record = _season_record(week_records)
        match_wins += week_record.match_wins
        match_losses += week_record.match_losses
        points.append(
            ProfileSeasonTrendPoint(
                round_label=round_label,
                is_playoff=is_playoff,
                match_wins=match_wins,
                match_losses=match_losses,
                game_wins=week_record.game_wins,
                game_losses=week_record.game_losses,
                is_forfeit=all(record.is_forfeit for record in week_records),
            )
        )
    return tuple(points)


async def _load_current_deck(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    season_id: uuid.UUID,
    counted: Sequence[tuple[uuid.UUID | None, SeasonDeckMatch]],
) -> ProfileCurrentDeck | None:
    """The deck on the player's latest submission this season.

    None when that submission names no deck (a deck is optional) or its deck is gone: an
    older submission's deck is never shown. Its record is #253's deck stats: the deck's
    counted matches.
    """
    result = await db.execute(
        select(SeasonResultSubmission.season_deck_id, SeasonDeck.name)
        .outerjoin(SeasonDeck, SeasonDeck.id == SeasonResultSubmission.season_deck_id)
        .where(
            SeasonResultSubmission.user_id == user_id,
            SeasonResultSubmission.season_id == season_id,
        )
        .order_by(SeasonResultSubmission.submitted_at.desc())
        .limit(1)
    )
    rows = cast(list[tuple[uuid.UUID | None, str | None]], result.all())
    if not rows:
        return None
    deck_id, name = rows[0]
    if deck_id is None or name is None:
        return None
    return ProfileCurrentDeck(
        deck_id=deck_id,
        name=name,
        stats=_season_deck_stats(
            [deck_match for match_deck_id, deck_match in counted if match_deck_id == deck_id]
        ),
    )


async def _load_pool_progress(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    season: Season,
) -> ProfilePoolProgress | None:
    """Distinct card names in the player's Season Pool, of those the season's sets offer."""
    names = await load_season_pool_card_names(db, season=season, owner_user_id=user_id)
    if names is None:
        return None
    return ProfilePoolProgress(
        owned_card_names=len(names.owned),
        total_card_names=len(names.offered),
    )


async def build_season_progress(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    season: Season,
) -> ProfileSeasonProgress:
    """The player's current season so far, counted as the dashboard counts every season."""
    progress, _counted = await _build_season_progress(db, user_id=user_id, season=season)
    return progress


async def _build_season_progress(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    season: Season,
) -> tuple[ProfileSeasonProgress, list[tuple[uuid.UUID | None, SeasonDeckMatch]]]:
    """The season's progress, with the deck stats' counted matches it read."""
    records = await _load_match_records(db, SeasonMatch.season_id == season.id, user_id=user_id)
    # Deck stats' counted matches: confirmed results only, so forfeits stay out.
    counted = await _load_counted_matches(
        db, SeasonResultSubmission.season_id == season.id, user_id=user_id
    )
    records_by_match = {record.match_id: record for record in records}
    deck_names = {deck_match.match_id: deck_match.deck_name for _, deck_match in counted}
    current_deck_names = {
        deck_match.match_id: deck_match.current_deck_name for _, deck_match in counted
    }
    season_matches = await _load_season_matches(db, user_id=user_id, season_id=season.id)
    progress = ProfileSeasonProgress(
        matches=tuple(
            ProfileSeasonMatch(
                match_id=match_id,
                round_label=round_label,
                is_playoff=schedule_kind is SeasonScheduleKind.PLAYOFF,
                is_bye=is_bye,
                # The name the app shows for a player everywhere else.
                opponent_display_name=display_name or username,
                record=records_by_match.get(match_id),
                deck_name=deck_names.get(match_id),
                current_deck_name=current_deck_names.get(match_id),
            )
            for match_id, is_bye, round_label, schedule_kind, display_name, username in (
                season_matches
            )
        ),
        streak=_streak_summary(records),
        trend=_season_trend(records),
        record=_season_record(records),
        current_deck=await _load_current_deck(
            db, user_id=user_id, season_id=season.id, counted=counted
        ),
        pool_progress=await _load_pool_progress(db, user_id=user_id, season=season),
    )
    return progress, counted


async def _load_deck_records(
    db: ProfileDbSession,
    *,
    counted: Sequence[tuple[uuid.UUID | None, SeasonDeckMatch]],
    season_names: Mapping[uuid.UUID, str],
) -> list[ProfileDeckRecord]:
    """Each season deck with its counted matches, record and cover, in one read for the covers."""
    groups = _deck_groups(counted)
    metadata = await _load_season_deck_summary_metadata(
        db, deck_ids=[deck_id for deck_id, _ in groups if deck_id is not None]
    )
    records: list[ProfileDeckRecord] = []
    for deck_id, matches in groups:
        latest = max(matches, key=lambda deck_match: deck_match.played_at)
        # A deleted deck has no live cards, so no cover; it keeps its stored name.
        deck_metadata = metadata.get(deck_id) if deck_id is not None else None
        records.append(
            ProfileDeckRecord(
                deck_id=deck_id,
                season_id=latest.season_id,
                season_name=season_names.get(latest.season_id),
                # The deck as it is called now (#466); once it is gone, the name its last result kept.
                name=latest.current_deck_name or latest.deck_name,
                played_as=(
                    latest.deck_name
                    if latest.current_deck_name is not None
                    and latest.current_deck_name != latest.deck_name
                    else None
                ),
                representative_card=deck_metadata.representative_card if deck_metadata else None,
                representative_set=deck_metadata.representative_set if deck_metadata else None,
                stats=_season_deck_stats(matches),
                # Playoff rounds restart at 1, so the regular season comes first.
                matches=tuple(
                    sorted(
                        matches,
                        key=lambda deck_match: (
                            deck_match.is_playoff,
                            deck_match.week_number,
                            deck_match.played_at,
                        ),
                    )
                ),
            )
        )
    return records


async def _load_player_season(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    season_id: uuid.UUID,
) -> tuple[Season, ScryfallSet | None] | None:
    """The season with its main set, while the player is an active member of it."""
    result = await db.execute(
        select(Season, ScryfallSet)
        .join(SeasonParticipant, SeasonParticipant.season_id == Season.id)
        .outerjoin(ScryfallSet, ScryfallSet.id == Season.selected_set_id)
        .where(
            Season.id == season_id,
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
    )
    row = cast(tuple[Season, ScryfallSet | None] | None, result.first())
    return None if row is None else (row[0], row[1])


async def build_profile_season_detail(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    season_id: uuid.UUID,
) -> ProfileSeasonDetail | None:
    """One season the player was in, for the profile's Season tab (#707, AID-910).

    None for a season that doesn't exist and for one the player isn't an active member of, so
    the two read the same. A fixed set of statements, never one per match, week or deck.
    """
    found = await _load_player_season(db, user_id=user_id, season_id=season_id)
    if found is None:
        return None
    season, allowed_set = found
    progress, counted = await _build_season_progress(db, user_id=user_id, season=season)
    # Only the row's finish and playoff result are read, so it needs no match records.
    history = await _load_season_history(db, user_id=user_id, records=(), season_id=season.id)
    allowance = await load_season_card_allowance(db, season=season, owner_user_id=user_id)
    decks = await _load_deck_records(db, counted=counted, season_names={season.id: season.name})
    return ProfileSeasonDetail(
        season=season,
        allowed_set=allowed_set,
        progress=progress,
        final_standing=history[0].finish if history else None,
        playoff_result=history[0].playoff_result if history else None,
        pool_cards=allowance.submitted_cards,
        # Most played first, then the one played last.
        decks_used=tuple(
            sorted(
                decks,
                key=lambda deck: (deck.stats.matches_played, _last_played(deck.matches)),
                reverse=True,
            )
        ),
    )


async def build_profile_season_decks(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> tuple[ProfileDeckRecord, ...]:
    """Every season deck the player has counted matches with, across seasons, last played first.

    The profile's Decks tab (#707, AID-911): three statements whatever the number of seasons
    or decks.
    """
    counted = await _load_counted_matches(db, user_id=user_id)
    if not counted:
        return ()
    season_ids = {deck_match.season_id for _, deck_match in counted}
    season_result = await db.execute(
        select(Season.id, Season.name).where(Season.id.in_(season_ids))
    )
    season_names = dict(cast(list[tuple[uuid.UUID, str]], season_result.all()))
    decks = await _load_deck_records(db, counted=counted, season_names=season_names)
    return tuple(sorted(decks, key=lambda deck: _last_played(deck.matches), reverse=True))


__all__ = [
    "ProfileCurrentDeck",
    "ProfileDashboard",
    "ProfileDeckRecord",
    "ProfileDeckSpotlight",
    "ProfileInsights",
    "ProfileMatchRecord",
    "ProfileOpponentRecord",
    "ProfilePoolProgress",
    "ProfileRecentMatch",
    "ProfileSeasonDetail",
    "ProfileSeasonHistoryRow",
    "ProfileSeasonMatch",
    "ProfileSeasonProgress",
    "ProfileSeasonTrendPoint",
    "ProfileStreakSummary",
    "build_profile_dashboard",
    "build_profile_season_decks",
    "build_profile_season_detail",
    "build_season_progress",
]
