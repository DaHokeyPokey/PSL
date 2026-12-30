from __future__ import annotations

import uuid
from collections import Counter
from collections.abc import Container
from dataclasses import dataclass, replace
from typing import cast

from app.modules.seasons.formulas import calculate_match_total_points
from app.modules.seasons.models import (
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
)
from app.modules.users.models import User


@dataclass(frozen=True, kw_only=True)
class StandingRow:
    rank: int
    user: User
    match_wins: int
    match_losses: int
    game_wins: int
    total_points: int
    power_ranking: str = "-"

    @property
    def match_record(self) -> str:
        return f"{self.match_wins}-{self.match_losses}"


@dataclass(frozen=True, kw_only=True)
class _StandingAccumulator:
    user: User
    match_wins: int = 0
    match_losses: int = 0
    game_wins: int = 0

    @property
    def total_points(self) -> int:
        match_win_points = calculate_match_total_points(match_won=True, games_won=0)
        return (self.match_wins * match_win_points) + self.game_wins


def is_standings_participant(
    participant: SeasonParticipant,
    *,
    scheduled_user_ids: Container[uuid.UUID | None],
) -> bool:
    """Whether standings count this participant's matches; a match counts only when both do."""
    # A commissioner who opted out of playing is on no schedule and must not take a table or playoff spot.
    return participant.status is SeasonParticipantStatus.ACTIVE and (
        participant.role is not SeasonParticipantRole.COMMISSIONER
        or participant.user_id in scheduled_user_ids
    )


# The result statuses a record counts; the loaders filter on them too.
FINISHED_RESULT_STATUSES = (SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT)


@dataclass(frozen=True, kw_only=True)
class FinishedMatch:
    """A finished match as every record reads it (#461): who won, the game score and the phase."""

    match: SeasonMatch
    result: SeasonMatchResult
    is_playoff: bool

    @property
    def is_forfeit(self) -> bool:
        return self.result.status is SeasonMatchResultStatus.FORFEIT

    def won(self, user_id: uuid.UUID) -> bool:
        return self.result.winner_user_id == user_id

    def games(self, user_id: uuid.UUID) -> tuple[int, int]:
        """The player's game wins and losses as scored; a forfeit is scored 2-0."""
        one, two = self.result.player_one_game_wins or 0, self.result.player_two_game_wins or 0
        return (one, two) if self.match.player_one_user_id == user_id else (two, one)


def read_finished_match(
    match: SeasonMatch,
    result: SeasonMatchResult,
    *,
    players: tuple[SeasonParticipant | None, SeasonParticipant | None],
    is_playoff: bool,
) -> FinishedMatch | None:
    """The one rule for whether a match counts in a record (#461): a confirmed or forfeit result
    with a winner from the match and both game scores, between two players standings count.

    players: the match's player one and player two seats, None when either is missing.
    """
    match_user_ids = {match.player_one_user_id, match.player_two_user_id}
    if (
        result.status not in FINISHED_RESULT_STATUSES
        or None in match_user_ids
        or result.winner_user_id not in match_user_ids
        or result.player_one_game_wins is None
        or result.player_two_game_wins is None
        or not all(
            player is not None
            and is_standings_participant(player, scheduled_user_ids=match_user_ids)
            for player in players
        )
    ):
        return None
    return FinishedMatch(match=match, result=result, is_playoff=is_playoff)


def build_regular_season_standings(
    *,
    participants: tuple[tuple[SeasonParticipant, User], ...],
    matches: tuple[SeasonMatch, ...],
    results: tuple[SeasonMatchResult, ...],
) -> tuple[StandingRow, ...]:
    scheduled_user_ids = {
        user_id
        for match in matches
        for user_id in (match.player_one_user_id, match.player_two_user_id, match.bye_user_id)
    }
    accumulators = {
        participant.user_id: _StandingAccumulator(user=user)
        for participant, user in participants
        if is_standings_participant(participant, scheduled_user_ids=scheduled_user_ids)
    }
    seats: dict[uuid.UUID | None, SeasonParticipant] = {
        participant.user_id: participant for participant, _ in participants
    }
    matches_by_id = {match.id: match for match in matches}
    # Keyed by (winner, loser) so a rematch adds a win instead of replacing the first result.
    wins_against: Counter[tuple[uuid.UUID, uuid.UUID]] = Counter()

    for result in results:
        match = matches_by_id.get(result.match_id)
        if match is None:
            continue
        finished = read_finished_match(
            match,
            result,
            players=(seats.get(match.player_one_user_id), seats.get(match.player_two_user_id)),
            is_playoff=False,
        )
        if finished is None:
            continue
        player_ids = (
            cast(uuid.UUID, match.player_one_user_id),
            cast(uuid.UUID, match.player_two_user_id),
        )
        for user_id in player_ids:
            accumulator = accumulators[user_id]
            won = finished.won(user_id)
            accumulators[user_id] = replace(
                accumulator,
                match_wins=accumulator.match_wins + int(won),
                match_losses=accumulator.match_losses + int(not won),
                game_wins=accumulator.game_wins + finished.games(user_id)[0],
            )
        winner_id = cast(uuid.UUID, result.winner_user_id)
        loser_id = player_ids[1] if winner_id == player_ids[0] else player_ids[0]
        wins_against[(winner_id, loser_id)] += 1

    def tie_key(accumulator: _StandingAccumulator) -> tuple[int, int, int]:
        return (accumulator.total_points, accumulator.match_wins, accumulator.game_wins)

    tied_user_ids: dict[tuple[int, int, int], list[uuid.UUID]] = {}
    for accumulator in accumulators.values():
        tied_user_ids.setdefault(tie_key(accumulator), []).append(accumulator.user.id)

    def sort_key(accumulator: _StandingAccumulator) -> tuple[int, int, int, int, str]:
        user_id = accumulator.user.id
        # Count head-to-head wins against the whole tie group, so the order never depends on input order.
        head_to_head_wins = sum(
            wins_against[(user_id, other_id)] for other_id in tied_user_ids[tie_key(accumulator)]
        )
        points, match_wins, game_wins = tie_key(accumulator)
        # Alphabetical ignoring case, like every player list; usernames are unique ignoring case.
        username = accumulator.user.username.casefold()
        return (-points, -match_wins, -game_wins, -head_to_head_wins, username)

    sorted_accumulators = sorted(accumulators.values(), key=sort_key)
    return tuple(
        StandingRow(
            rank=index + 1,
            user=accumulator.user,
            match_wins=accumulator.match_wins,
            match_losses=accumulator.match_losses,
            game_wins=accumulator.game_wins,
            total_points=accumulator.total_points,
        )
        for index, accumulator in enumerate(sorted_accumulators)
    )


__all__ = ["StandingRow", "build_regular_season_standings", "is_standings_participant"]
