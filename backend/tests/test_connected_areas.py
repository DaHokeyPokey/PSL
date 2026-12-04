"""Connected areas (#461): a value worked out in more than one place comes from one source.

The places are listed in .lazytrails/maps/connected-areas-test-map.md.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy import Table

from app.modules.decks import services as deck_services
from app.modules.decks.models import SeasonDeckCard
from app.modules.profile import dashboard as profile_dashboard
from app.modules.profile import services as profile_services
from app.modules.profile.schemas import (
    ProfileCurrentSeasonResponse,
    ProfileLeagueStatsResponse,
    ProfileSeasonProgressResponse,
    ProfileStreakResponse,
)
from app.modules.seasons import lifecycle, membership, playoffs, results, schedules, shared
from app.modules.seasons.models import (
    SeasonMatchResultStatus,
    SeasonParticipantStatus,
    SeasonResultSubmissionDeckCard,
)
from app.modules.seasons.schemas import SeasonDetailResponse
from app.modules.vault import services as vault_services
from tests.support.season_api_fixtures import _season_deck
from tests.test_profile_services import (
    _build_world_current_season,
    _season_progress_world,
    _store_rows,
    _world_bye,
    _world_match,
    _world_result,
    _world_submission,
)


def test_every_season_notification_goes_through_one_sender() -> None:
    # Result, bye, agreed-time, invite, rules, settings, playoff and commissioner notifications.
    for module in (results, schedules, lifecycle, membership, playoffs):
        assert vars(module)["_notify_user"] is shared._notify_user
    # No module builds a notification row of its own (AID-377).
    assert "Notification" not in vars(playoffs)


# Weekly Add weeks (map row 3).


def _open_weeks(world: SimpleNamespace, *, now: datetime) -> dict[int, datetime | None]:
    """The weeks the Weekly Add page lists as open, with the deadline it shows for each."""
    allowance = asyncio.run(
        vault_services.get_weekly_intake_allowance(
            cast(vault_services.CardPoolDbSession, world.db),
            season_id=world.season.id,
            actor_user_id=world.me.id,
            week_number=1,
            now=now,
        )
    )
    return {week.week_number: week.closes_at for week in allowance.open_weeks}


def _server_takes_week(world: SimpleNamespace, *, week_number: int, timestamp: datetime) -> bool:
    """Whether saving a Weekly Add for the week goes through on the server at that moment."""
    rounds = asyncio.run(
        vault_services._load_player_rounds(
            cast(vault_services.CardPoolDbSession, world.db),
            season_id=world.season.id,
            owner_user_id=world.me.id,
        )
    )
    try:
        vault_services._ensure_player_weekly_intake_window_open(
            season=world.season, rounds=rounds, week_number=week_number, timestamp=timestamp
        )
    except vault_services.CardPoolValidationError:
        return False
    return True


def test_the_weekly_add_deadline_shown_is_when_the_server_closes_the_week() -> None:
    # Round 1 won, a round 2 bye, round 3 not played yet (#331, #451).
    world = _season_progress_world()
    weeks = world.weeks
    win = _world_match(world, weeks[0], world.ash)
    _store_rows(world, win, _world_bye(world, weeks[1]), _world_match(world, weeks[2], world.bree))
    _store_rows(world, _world_result(world, win, winner=world.me, games=(2, 0)))
    now = datetime(2026, 6, 12, 16, tzinfo=UTC)

    open_weeks = _open_weeks(world, now=now)

    # Pre-Week 1, Week 1 (round 1's result) and Week 2 (the bye, open with the week before it).
    assert sorted(open_weeks) == [1, 2, 3]
    for week_number, closes_at in open_weeks.items():
        assert closes_at is not None
        assert _server_takes_week(world, week_number=week_number, timestamp=now)
        assert _server_takes_week(
            world, week_number=week_number, timestamp=closes_at - timedelta(minutes=1)
        )
        assert not _server_takes_week(world, week_number=week_number, timestamp=closes_at)
    # A week the page does not list is one the server does not take.
    for week_number in (4, 5, 6):
        assert not _server_takes_week(world, week_number=week_number, timestamp=now)


def test_catch_up_lists_and_takes_every_past_weekly_add_week() -> None:
    world = _season_progress_world()
    world.season.catch_up = True
    _store_rows(world, world.season)
    now = datetime(2026, 6, 25, 16, tzinfo=UTC)

    open_weeks = _open_weeks(world, now=now)

    # 2026-06-25 is in week 3 of a season that started on 2026-06-06.
    assert sorted(open_weeks) == [1, 2, 3]
    for week_number in open_weeks:
        assert _server_takes_week(world, week_number=week_number, timestamp=now)


def _weekly_add_current_week(world: SimpleNamespace) -> int:
    """The week the Weekly Add page opens on, read from the season the page loads."""
    result = shared.SeasonDetailResult(
        season=world.season,
        selected_set=None,
        active_participant_count=5,
        pending_invite_count=0,
        current_user_role=None,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=shared._lifecycle_state(world.season),
    )
    return SeasonDetailResponse.from_result(result).weekly_add_current_week


# The page opens the Weekly Add on the week the server sends, not on a week it works out (AID-369).
@pytest.mark.parametrize("catch_up", [False, True], ids=["running", "catch-up"])
def test_the_weekly_add_opens_on_the_last_week_the_server_lists(
    catch_up: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = _season_progress_world()
    world.season.catch_up = catch_up
    _store_rows(world, world.season)
    # Before the start, in week 3, and past the regular season's last week, week 13.
    for now, week in (
        (datetime(2026, 6, 1, 16, tzinfo=UTC), 1),
        (datetime(2026, 6, 25, 16, tzinfo=UTC), 3),
        (datetime(2026, 9, 20, 16, tzinfo=UTC), 13 if catch_up else 16),
    ):
        monkeypatch.setattr(shared, "utc_now", lambda now=now: now)

        assert _weekly_add_current_week(world) == week
        if catch_up and week > 1:
            # Catch-up lists every week up to the current one.
            assert max(_open_weeks(world, now=now)) == week


@pytest.mark.parametrize(
    ("stored_weeks", "line"),
    [
        ((2,), "Your Week 1 Weekly Add is open."),
        ((3, 4), "Your Week 2 and Week 3 Weekly Adds are open."),
    ],
)
def test_weekly_add_notifications_name_weeks_as_the_pages_do(
    stored_weeks: tuple[int, ...], line: str
) -> None:
    # The pages' weeklyAddWeekLabel: stored week 1 is Pre-Week 1, stored week N + 1 is Week N.
    assert results._weekly_adds_open_line(stored_weeks) == line


# Records, standings and win rates (map row 5).


def test_one_season_shows_the_same_record_win_rate_and_streak_everywhere() -> None:
    # Regular season: a 2-1 win, a 1-2 loss and a forfeit win; then a 0-2 playoff loss. Profile and
    # deck figures count the playoffs too (D-131); only the League Table is regular season.
    world = _season_progress_world()
    # The dashboard reads deck cards and submitted decks' colors.
    for table in (SeasonResultSubmissionDeckCard.__table__, SeasonDeckCard.__table__):
        cast(Table, table).create(world.db.session.get_bind())
    me, weeks = world.me, world.weeks
    deck = _season_deck(season_id=world.season.id, user_id=me.id, name="Izzet Tempo")
    win = _world_match(world, weeks[0], world.ash)
    loss = _world_match(world, weeks[1], world.bree)
    forfeit = _world_match(world, weeks[2], world.cole)
    playoff_loss = _world_match(world, world.semifinal, world.dana)
    _store_rows(world, deck, win, loss, forfeit, playoff_loss)
    played = [
        _world_result(world, win, winner=me, games=(2, 1)),
        _world_result(world, loss, winner=world.bree, games=(1, 2)),
        _world_result(world, playoff_loss, winner=world.dana, games=(0, 2)),
    ]
    forfeit_win = _world_result(
        world, forfeit, winner=me, games=(2, 0), status=SeasonMatchResultStatus.FORFEIT
    )
    _store_rows(world, *played, forfeit_win)
    _store_rows(
        world,
        *(
            _world_submission(
                world, result, deck, datetime(2026, 6, 6, 20, tzinfo=UTC) + timedelta(weeks=week)
            )
            for week, result in enumerate([*played, forfeit_win])
        ),
    )
    db = cast(profile_services.ProfileDbSession, world.db)

    league_table = asyncio.run(
        results.get_regular_season_standings(
            cast(results.ResultDbSession, world.db),
            season_id=world.season.id,
            actor_user_id=me.id,
            actor_global_roles=(),
        )
    )
    profile = _build_world_current_season(world, now=datetime(2026, 7, 13, 16, tzinfo=UTC))
    progress = profile.season_progress
    dashboard = asyncio.run(profile_dashboard.build_profile_dashboard(db, user_id=me.id))
    deck_stats = asyncio.run(
        deck_services._load_season_deck_stats(world.db, user_id=me.id, deck_ids=[deck.id])
    )[deck.id]

    table_row = next(row for row in league_table if row.user.id == me.id)
    assert table_row.match_record == "2-1"
    # Profile Record, win rate, Game Record, season streak and trend.
    assert (profile.current_record, profile.current_win_rate) == ("2-2", "50%")
    assert progress is not None
    assert (progress.record.match_wins, progress.record.match_losses) == (2, 2)
    assert (progress.streak.current_streak_result, progress.streak.current_streak) == ("L", 1)
    assert (progress.trend[-1].match_wins, progress.trend[-1].match_losses) == (2, 2)
    assert progress.trend[-1].match_win_rate == "50%"
    # The dashboard's Recent Form.
    assert (dashboard.streak.current_streak_result, dashboard.streak.current_streak) == ("L", 1)
    assert dashboard.streak.recent_results == ("W", "L", "W", "L")
    # The deck played the win, the loss and the playoff loss; a forfeit is no game (AID-373).
    assert (deck_stats.match_wins, deck_stats.match_losses) == (1, 2)
    # This season's match list still lists the playoff match with its result.
    assert [row.record is not None for row in progress.matches] == [True, True, True, True]


def test_the_api_describes_the_profile_figures_as_they_count() -> None:
    # Profile figures count the playoffs (D-131); the Standing is the League Table's rank.
    current = ProfileCurrentSeasonResponse.model_fields
    league = ProfileLeagueStatsResponse.model_fields
    counted_with_playoffs = (
        current["current_record"],
        current["current_win_rate"],
        league["career_wins"],
        league["career_losses"],
        league["most_wins_in_a_season"],
        league["longest_win_streak"],
        ProfileSeasonProgressResponse.model_fields["current_streak"],
        ProfileStreakResponse.model_fields["recent_results"],
    )
    for field in counted_with_playoffs:
        assert "playoffs" in (field.description or "")
    assert "regular season" in (current["current_standing"].description or "")
    assert "regular season" in (league["best_regular_season_finish"].description or "")


def test_career_record_and_longest_win_streak_count_the_same_matches() -> None:
    world = _season_progress_world()
    me, weeks = world.me, world.weeks
    world.season.regular_season_finalized_at = datetime(2026, 7, 10, tzinfo=UTC)
    # Bree left the season, so the League Table and the Career Record no longer count her match.
    # The playoff win counts toward the Career Record and the streak (D-131).
    world.seats[world.bree.id].status = SeasonParticipantStatus.REMOVED
    _store_rows(world, world.season, world.seats[world.bree.id])
    first = _world_match(world, weeks[0], world.ash)
    second = _world_match(world, weeks[1], world.bree)
    playoff = _world_match(world, world.semifinal, world.dana)
    _store_rows(world, first, second, playoff)
    _store_rows(
        world,
        _world_result(world, first, winner=me, games=(2, 0)),
        _world_result(world, second, winner=me, games=(2, 1)),
        _world_result(world, playoff, winner=me, games=(2, 1)),
    )

    stats = asyncio.run(
        profile_services._build_league_stats(
            cast(profile_services.ProfileDbSession, world.db), user_id=me.id
        )
    )

    assert (stats.career_wins, stats.career_losses, stats.longest_win_streak) == (2, 0, 2)
    assert (stats.career_win_rate, stats.most_wins_in_a_season) == ("100%", 2)
    assert stats.best_regular_season_finish is not None
