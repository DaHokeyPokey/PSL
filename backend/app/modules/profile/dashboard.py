"""The profile dashboard (#260): streak, recent matches, season history, league insights and the
deck spotlight, across all the player's seasons.

Counting follows standings and #253: only resolved results count and playoff matches count;
forfeits count in records and streaks but not in deck stats. A fixed set of queries across
every season, never one per season or per match.
"""

from __future__ import annotations

import uuid
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal, cast

from sqlalchemy import case, or_, select
from sqlalchemy.orm import aliased

from app.modules.cards.models import CardPrinting, ScryfallSet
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
    SeasonMatchResultStatus,
    SeasonParticipant,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffSeed,
    SeasonResultSubmissionDeckCard,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
)
from app.modules.seasons.standings import build_regular_season_standings, is_standings_participant
from app.modules.users.models import User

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


@dataclass(frozen=True)
class ProfileSeasonHistoryRow:
    season_id: uuid.UUID
    season_name: str
    set_name: str | None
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
    deck_id: uuid.UUID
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


async def _load_match_records(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> list[ProfileMatchRecord]:
    """Every season's resolved results for the player, in the order they were played."""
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
            SeasonMatchResult.status.in_(
                (SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT)
            ),
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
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
        *players,
    ) in rows:
        # Same participant rule as standings; both players are on this match's schedule.
        match_user_ids = {match.player_one_user_id, match.player_two_user_id}
        if (
            not all(
                is_standings_participant(player, scheduled_user_ids=match_user_ids)
                for player in players
            )
            or match_result.player_one_game_wins is None
            or match_result.player_two_game_wins is None
        ):
            continue
        game_wins, game_losses = (
            (match_result.player_one_game_wins, match_result.player_two_game_wins)
            if match.player_one_user_id == user_id
            else (match_result.player_two_game_wins, match_result.player_one_game_wins)
        )
        records.append(
            ProfileMatchRecord(
                match_id=match.id,
                season_id=match.season_id,
                season_name=season_name,
                round_label=round_label,
                is_playoff=schedule_kind is SeasonScheduleKind.PLAYOFF,
                opponent_user_id=opponent_id,
                opponent_display_name=opponent_display_name or opponent_username,
                won=match_result.winner_user_id == user_id,
                is_forfeit=match_result.status is SeasonMatchResultStatus.FORFEIT,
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
) -> tuple[ProfileRecentMatch, ...]:
    return tuple(
        ProfileRecentMatch(record=record, deck_name=deck_names.get(record.match_id))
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
    seasons: Sequence[tuple[Season, str | None]],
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
    for season, set_name in seasons:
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
) -> tuple[ProfileSeasonHistoryRow, ...]:
    """The seasons the career league stats use, with every season's standings read in one go."""
    season_result = await db.execute(
        select(Season, ScryfallSet.name)
        .join(SeasonParticipant, SeasonParticipant.season_id == Season.id)
        .outerjoin(ScryfallSet, ScryfallSet.id == Season.selected_set_id)
        .where(
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
            Season.regular_season_finalized_at.is_not(None),
        )
        .order_by(Season.season_start_date.asc(), Season.created_at.asc())
    )
    seasons = cast(list[tuple[Season, str | None]], season_result.all())
    if not seasons:
        return ()
    season_ids = [season.id for season, _ in seasons]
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


def _most_played_deck(
    counted: Sequence[tuple[uuid.UUID, SeasonDeckMatch]],
) -> tuple[uuid.UUID, list[SeasonDeckMatch]] | None:
    """The season deck with the most counted matches; a tie goes to the one played last."""
    matches_by_deck: dict[uuid.UUID, list[SeasonDeckMatch]] = defaultdict(list)
    for deck_id, deck_match in counted:
        matches_by_deck[deck_id].append(deck_match)
    return max(
        matches_by_deck.items(),
        key=lambda item: (len(item[1]), max(deck_match.played_at for deck_match in item[1])),
        default=None,
    )


async def _load_deck_spotlight(
    db: ProfileDbSession,
    *,
    counted: Sequence[tuple[uuid.UUID, SeasonDeckMatch]],
    season_names: Mapping[uuid.UUID, str],
) -> ProfileDeckSpotlight | None:
    most_played = _most_played_deck(counted)
    if most_played is None:
        return None
    deck_id, matches = most_played
    latest = max(matches, key=lambda deck_match: deck_match.played_at)
    metadata = (await _load_season_deck_summary_metadata(db, deck_ids=[deck_id])).get(deck_id)
    return ProfileDeckSpotlight(
        deck_id=deck_id,
        season_id=latest.season_id,
        season_name=season_names.get(latest.season_id),
        name=latest.deck_name,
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


__all__ = [
    "ProfileDashboard",
    "ProfileDeckSpotlight",
    "ProfileInsights",
    "ProfileMatchRecord",
    "ProfileOpponentRecord",
    "ProfileRecentMatch",
    "ProfileSeasonHistoryRow",
    "ProfileStreakSummary",
    "build_profile_dashboard",
]
