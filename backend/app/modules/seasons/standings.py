from __future__ import annotations

import uuid
from collections.abc import Container
from dataclasses import dataclass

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
    matches_by_id = {match.id: match for match in matches}
    head_to_head_winners: dict[frozenset[uuid.UUID], uuid.UUID] = {}

    for result in results:
        if result.status is SeasonMatchResultStatus.CANCELLED:
            continue
        if result.status not in {
            SeasonMatchResultStatus.CONFIRMED,
            SeasonMatchResultStatus.FORFEIT,
        }:
            continue
        match = matches_by_id.get(result.match_id)
        if match is None or match.player_one_user_id is None or match.player_two_user_id is None:
            continue
        if (
            result.winner_user_id is None
            or result.player_one_game_wins is None
            or result.player_two_game_wins is None
        ):
            continue
        player_one = accumulators.get(match.player_one_user_id)
        player_two = accumulators.get(match.player_two_user_id)
        if player_one is None or player_two is None:
            continue
        accumulators[match.player_one_user_id] = _StandingAccumulator(
            user=player_one.user,
            match_wins=player_one.match_wins
            + (1 if result.winner_user_id == match.player_one_user_id else 0),
            match_losses=player_one.match_losses
            + (1 if result.winner_user_id == match.player_two_user_id else 0),
            game_wins=player_one.game_wins + result.player_one_game_wins,
        )
        accumulators[match.player_two_user_id] = _StandingAccumulator(
            user=player_two.user,
            match_wins=player_two.match_wins
            + (1 if result.winner_user_id == match.player_two_user_id else 0),
            match_losses=player_two.match_losses
            + (1 if result.winner_user_id == match.player_one_user_id else 0),
            game_wins=player_two.game_wins + result.player_two_game_wins,
        )
        head_to_head_winners[frozenset((match.player_one_user_id, match.player_two_user_id))] = (
            result.winner_user_id
        )

    def tie_key(accumulator: _StandingAccumulator) -> tuple[int, int, int]:
        return (accumulator.total_points, accumulator.match_wins, accumulator.game_wins)

    tied_user_ids: dict[tuple[int, int, int], list[uuid.UUID]] = {}
    for accumulator in accumulators.values():
        tied_user_ids.setdefault(tie_key(accumulator), []).append(accumulator.user.id)

    def sort_key(accumulator: _StandingAccumulator) -> tuple[int, int, int, int, str]:
        user_id = accumulator.user.id
        # Count head-to-head wins against the whole tie group, so the order never depends on input order.
        head_to_head_wins = sum(
            head_to_head_winners.get(frozenset((user_id, other_id))) == user_id
            for other_id in tied_user_ids[tie_key(accumulator)]
        )
        points, match_wins, game_wins = tie_key(accumulator)
        return (-points, -match_wins, -game_wins, -head_to_head_wins, accumulator.user.username)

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
