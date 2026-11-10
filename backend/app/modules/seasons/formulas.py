from __future__ import annotations

MATCH_WIN_POINT = 1


def _require_non_negative(value: int, *, field_name: str) -> None:
    if value < 0:
        raise ValueError(f"{field_name} must be non-negative.")


def calculate_match_total_points(*, match_won: bool, games_won: int) -> int:
    _require_non_negative(games_won, field_name="games_won")
    match_win_point = MATCH_WIN_POINT if match_won else 0
    return match_win_point + games_won


__all__ = [
    "MATCH_WIN_POINT",
    "calculate_match_total_points",
]
