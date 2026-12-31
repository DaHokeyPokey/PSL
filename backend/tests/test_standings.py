from __future__ import annotations

import itertools
import uuid
from datetime import UTC, datetime

from app.modules.seasons.models import (
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
)
from app.modules.seasons.standings import build_regular_season_standings
from app.modules.users.models import User, UserStatus
from tests.support.real_world import PLAYERS

SEASON_ID = uuid.uuid4()


def _player(username: str) -> tuple[SeasonParticipant, User]:
    user = User(
        id=uuid.uuid4(),
        email=f"{username}@example.com",
        username=username,
        display_name=username.title(),
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        email_verified_at=datetime(2099, 5, 1, 12, 0, tzinfo=UTC),
    )
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=SEASON_ID,
        user_id=user.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    return participant, user


def _played(
    player_one: User,
    player_two: User,
    games: tuple[int, int],
    *,
    status: SeasonMatchResultStatus = SeasonMatchResultStatus.CONFIRMED,
) -> tuple[SeasonMatch, SeasonMatchResult]:
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=SEASON_ID,
        schedule_id=uuid.uuid4(),
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_user_id=player_one.id,
        player_two_user_id=player_two.id,
    )
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=SEASON_ID,
        schedule_id=match.schedule_id,
        match_id=match.id,
        status=status,
        attempt_number=1,
        winner_user_id=player_one.id if games[0] > games[1] else player_two.id,
        player_one_game_wins=games[0],
        player_two_game_wins=games[1],
    )
    return match, result


def _usernames(
    participants: tuple[tuple[SeasonParticipant, User], ...],
    played: list[tuple[SeasonMatch, SeasonMatchResult]],
) -> list[str]:
    rows = build_regular_season_standings(
        participants=participants,
        matches=tuple(match for match, _ in played),
        results=tuple(result for _, result in played),
    )
    assert [row.rank for row in rows] == list(range(1, len(rows) + 1))
    return [row.user.username for row in rows]


def _three_way_tie() -> tuple[
    tuple[tuple[SeasonParticipant, User], ...], list[tuple[SeasonMatch, SeasonMatchResult]]
]:
    # amy, bob and cat all finish 1-1 with 3 game wins; only cat-amy was played inside the group.
    amy, bob, cat, dan, eve = (_player(name) for name in ("amy", "bob", "cat", "dan", "eve"))
    played = [
        _played(cat[1], amy[1], (2, 1)),
        _played(amy[1], dan[1], (2, 0)),
        _played(cat[1], eve[1], (1, 2)),
        _played(bob[1], dan[1], (2, 0)),
        _played(bob[1], eve[1], (1, 2)),
        _played(amy[1], bob[1], (2, 0), status=SeasonMatchResultStatus.CANCELLED),
    ]
    return (amy, bob, cat, dan, eve), played


def test_three_way_tie_ranks_the_head_to_head_winner_above_the_player_they_beat() -> None:
    participants, played = _three_way_tie()

    assert _usernames(participants, played) == ["eve", "cat", "amy", "bob", "dan"]


def test_three_way_tie_order_does_not_depend_on_participant_order() -> None:
    participants, played = _three_way_tie()

    orders = {
        tuple(_usernames(tuple(permutation), played))
        for permutation in itertools.permutations(participants)
    }

    assert orders == {("eve", "cat", "amy", "bob", "dan")}


def test_two_player_tie_is_decided_by_head_to_head() -> None:
    amy, bob, cat, dan = (_player(name) for name in ("amy", "bob", "cat", "dan"))
    played = [
        _played(bob[1], amy[1], (2, 1)),
        _played(amy[1], cat[1], (2, 0)),
        _played(bob[1], dan[1], (1, 2)),
    ]

    assert _usernames((amy, bob, cat, dan), played) == ["bob", "amy", "dan", "cat"]


def test_tie_without_head_to_head_games_is_ordered_by_username() -> None:
    amy, bob, cat, dan = (_player(name) for name in ("amy", "bob", "cat", "dan"))
    played = [
        _played(bob[1], dan[1], (2, 0)),
        _played(amy[1], cat[1], (2, 0)),
    ]

    assert _usernames((bob, amy, dan, cat), played) == ["amy", "bob", "cat", "dan"]


def test_full_tie_is_ordered_by_username_ignoring_case() -> None:
    amy, bob, cat = (_player(name) for name in ("amy", "Bob", "cat"))

    assert _usernames((bob, cat, amy), []) == ["amy", "Bob", "cat"]


def test_a_full_tie_of_real_world_usernames_is_ordered_ignoring_case() -> None:
    players = [_player(username) for username, _ in PLAYERS]
    for (_, user), (_, display_name) in zip(players, PLAYERS, strict=True):
        user.display_name = display_name

    assert _usernames(tuple(reversed(players)), []) == [
        "Ash",
        "bree",
        "jeanluc",
        "Kai",
        "ONeil",
        "Zoe",
    ]


def test_head_to_head_win_ranks_a_lowercase_name_above_a_capitalised_one() -> None:
    # dan and Bob both finish 1-1 with 3 game wins; dan beat Bob, and either name order puts Bob first.
    bob, cat, dan, eve = (_player(name) for name in ("Bob", "cat", "dan", "eve"))
    played = [
        _played(dan[1], bob[1], (2, 1)),
        _played(bob[1], cat[1], (2, 0)),
        _played(dan[1], eve[1], (1, 2)),
    ]

    assert _usernames((bob, cat, dan, eve), played) == ["dan", "Bob", "eve", "cat"]


def test_rematch_split_one_one_is_even_and_ordered_by_username_in_any_result_order() -> None:
    # amy and bob met twice and won once each: both 1-1 with 3 game wins.
    amy, bob = _player("amy"), _player("bob")
    played = [
        _played(amy[1], bob[1], (2, 1)),
        _played(bob[1], amy[1], (2, 1)),
    ]

    for results_order in (played, played[::-1]):
        assert _usernames((bob, amy), results_order) == ["amy", "bob"]


def test_rematch_won_twice_ranks_that_player_first() -> None:
    # bob beat amy twice; amy and bob both finish 2-2 with 6 game wins.
    amy, bob, cat, dan = (_player(name) for name in ("amy", "bob", "cat", "dan"))
    played = [
        _played(bob[1], amy[1], (2, 1)),
        _played(bob[1], amy[1], (2, 1)),
        _played(amy[1], cat[1], (2, 0)),
        _played(amy[1], cat[1], (2, 0)),
        _played(dan[1], bob[1], (2, 1)),
        _played(dan[1], bob[1], (2, 1)),
    ]

    for results_order in (played, played[::-1]):
        assert _usernames((amy, bob, cat, dan), results_order) == ["bob", "amy", "dan", "cat"]
