from __future__ import annotations

from dataclasses import dataclass

MATCH_WIN_POINT = 1
WINNER_PACK_ALLOWANCE = 1
LOSER_PACK_ALLOWANCE = 2
USABLE_CARDS_PER_PACK_LOWER_BOUND = 12
CARDS_PER_PACK_UPPER_BOUND = 14


@dataclass(frozen=True, kw_only=True)
class CardComplianceResult:
    total_season_card_count: int
    pack_count: int
    minimum_card_count: int
    maximum_card_count: int
    is_compliant: bool


def _require_non_negative(value: int, *, field_name: str) -> None:
    if value < 0:
        raise ValueError(f"{field_name} must be non-negative.")


def calculate_match_total_points(*, match_won: bool, games_won: int) -> int:
    _require_non_negative(games_won, field_name="games_won")
    match_win_point = MATCH_WIN_POINT if match_won else 0
    return match_win_point + games_won


def calculate_card_compliance(
    *,
    total_season_card_count: int,
    pack_count: int,
) -> CardComplianceResult:
    _require_non_negative(total_season_card_count, field_name="total_season_card_count")
    _require_non_negative(pack_count, field_name="pack_count")

    minimum_card_count = pack_count * USABLE_CARDS_PER_PACK_LOWER_BOUND
    maximum_card_count = pack_count * CARDS_PER_PACK_UPPER_BOUND
    return CardComplianceResult(
        total_season_card_count=total_season_card_count,
        pack_count=pack_count,
        minimum_card_count=minimum_card_count,
        maximum_card_count=maximum_card_count,
        is_compliant=minimum_card_count <= total_season_card_count <= maximum_card_count,
    )


def calculate_match_winner_pack_allowance(*, match_won: bool) -> int:
    return WINNER_PACK_ALLOWANCE if match_won else LOSER_PACK_ALLOWANCE


def calculate_player_pack_count(*, initial_pack_count: int, packs_opened_during_season: int) -> int:
    _require_non_negative(initial_pack_count, field_name="initial_pack_count")
    _require_non_negative(packs_opened_during_season, field_name="packs_opened_during_season")
    return initial_pack_count + packs_opened_during_season


def calculate_season_pack_cap(*, initial_pack_count: int, additional_set_packs: int) -> int:
    _require_non_negative(initial_pack_count, field_name="initial_pack_count")
    _require_non_negative(additional_set_packs, field_name="additional_set_packs")
    return initial_pack_count + additional_set_packs


def is_player_pack_count_within_cap(
    *,
    player_pack_count: int,
    initial_pack_count: int,
    additional_set_packs: int,
) -> bool:
    _require_non_negative(player_pack_count, field_name="player_pack_count")
    return player_pack_count <= calculate_season_pack_cap(
        initial_pack_count=initial_pack_count,
        additional_set_packs=additional_set_packs,
    )


__all__ = [
    "CARDS_PER_PACK_UPPER_BOUND",
    "LOSER_PACK_ALLOWANCE",
    "MATCH_WIN_POINT",
    "USABLE_CARDS_PER_PACK_LOWER_BOUND",
    "WINNER_PACK_ALLOWANCE",
    "CardComplianceResult",
    "calculate_card_compliance",
    "calculate_match_total_points",
    "calculate_match_winner_pack_allowance",
    "calculate_player_pack_count",
    "calculate_season_pack_cap",
    "is_player_pack_count_within_cap",
]
