from app.modules.seasons.formulas import (
    calculate_card_compliance,
    calculate_match_total_points,
    calculate_match_winner_pack_allowance,
    calculate_player_pack_count,
    calculate_season_pack_cap,
    is_player_pack_count_within_cap,
)


def test_total_points_awards_match_win_point_plus_games_won() -> None:
    assert calculate_match_total_points(match_won=True, games_won=2) == 3
    assert calculate_match_total_points(match_won=False, games_won=0) == 0
    assert calculate_match_total_points(match_won=True, games_won=2) == 3
    assert calculate_match_total_points(match_won=False, games_won=1) == 1


def test_card_compliance_uses_inclusive_usable_card_bounds_per_pack() -> None:
    lower_boundary = calculate_card_compliance(total_season_card_count=204, pack_count=17)
    upper_boundary = calculate_card_compliance(total_season_card_count=238, pack_count=17)
    below_boundary = calculate_card_compliance(total_season_card_count=203, pack_count=17)
    above_boundary = calculate_card_compliance(total_season_card_count=239, pack_count=17)

    assert lower_boundary.minimum_card_count == 204
    assert lower_boundary.maximum_card_count == 238
    assert lower_boundary.is_compliant is True
    assert upper_boundary.is_compliant is True
    assert below_boundary.is_compliant is False
    assert above_boundary.is_compliant is False


def test_pack_formulas_track_match_allowance_player_count_and_season_cap() -> None:
    assert calculate_match_winner_pack_allowance(match_won=True) == 1
    assert calculate_match_winner_pack_allowance(match_won=False) == 2
    assert calculate_player_pack_count(initial_pack_count=6, packs_opened_during_season=11) == 17
    assert calculate_season_pack_cap(initial_pack_count=6, additional_set_packs=11) == 17
    assert is_player_pack_count_within_cap(
        player_pack_count=17,
        initial_pack_count=6,
        additional_set_packs=11,
    ) is True
    assert is_player_pack_count_within_cap(
        player_pack_count=18,
        initial_pack_count=6,
        additional_set_packs=11,
    ) is False
