from app.modules.seasons.formulas import calculate_match_total_points


def test_total_points_awards_match_win_point_plus_games_won() -> None:
    assert calculate_match_total_points(match_won=True, games_won=2) == 3
    assert calculate_match_total_points(match_won=False, games_won=0) == 0
    assert calculate_match_total_points(match_won=True, games_won=2) == 3
    assert calculate_match_total_points(match_won=False, games_won=1) == 1
