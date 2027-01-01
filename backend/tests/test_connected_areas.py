"""Connected areas (#461): a value worked out in more than one place comes from one source.

The places are listed in .lazytrails/maps/connected-areas-test-map.md.
"""

from __future__ import annotations

import ast
import asyncio
import re
import uuid
from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy import Table, select

from app.modules.audit.models import AuditLog
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, ProfileDeckCard, SeasonDeckCard
from app.modules.decks.services import ProfileDeckCardGroupResult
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
from app.modules.vault import models as vault_models
from app.modules.vault import services as vault_services
from app.modules.vault.models import ProfileVaultEntry
from tests.support.season_api_fixtures import (
    _create_cancel_cleanup_sqlite_tables,
    _season,
    _season_deck,
)
from tests.test_profile_services import (
    _build_world_current_season,
    _pool_card,
    _season_progress_world,
    _store_rows,
    _world_bye,
    _world_match,
    _world_result,
    _world_submission,
)


def test_every_season_notification_goes_through_one_sender() -> None:
    # Result, bye, agreed-time, invite, rules, settings, playoff, commissioner and reopened
    # Weekly Add notifications.
    for module in (results, schedules, lifecycle, membership, playoffs, vault_services):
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


@pytest.mark.parametrize("agreed", [True, False], ids=["agreed-date", "no-agreed-date"])
def test_the_weekly_add_deadline_shown_is_when_the_server_closes_the_week(agreed: bool) -> None:
    # Round 1 won, a round 2 bye, round 3 not played yet (#331, #451), agreed for Jun 20 or not
    # agreed yet (#527).
    world = _season_progress_world()
    weeks = world.weeks
    win = _world_match(world, weeks[0], world.ash)
    next_match = _world_match(world, weeks[2], world.bree)
    next_match.agreed_match_date = date(2026, 6, 20) if agreed else None
    _store_rows(world, win, _world_bye(world, weeks[1]), next_match)
    _store_rows(world, _world_result(world, win, winner=world.me, games=(2, 0)))
    now = datetime(2026, 6, 12, 16, tzinfo=UTC)

    open_weeks = _open_weeks(world, now=now)

    # Pre-Week 1, Week 1 (round 1's result) and Week 2 (the bye, open with the week before it).
    assert sorted(open_weeks) == [1, 2, 3]
    for week_number, closes_at in open_weeks.items():
        assert _server_takes_week(world, week_number=week_number, timestamp=now)
        if closes_at is None:
            # No deadline shows until the next match has an agreed date or a result (D-154).
            assert not agreed and week_number > 1
            assert _server_takes_week(
                world, week_number=week_number, timestamp=now + timedelta(days=90)
            )
            continue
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
        can_cancel=False,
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


# Deck contents and ownership (map row 8).


def _world_cards(world: SimpleNamespace) -> dict[str, CardPrinting]:
    return {card.name: card for card in world.db.session.scalars(select(CardPrinting))}


def test_season_deck_ownership_counts_only_the_rows_the_season_pool_shows() -> None:
    world = _season_progress_world()
    cast(Table, SeasonDeckCard.__table__).create(world.db.session.get_bind())
    cards = _world_cards(world)
    deck = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Pool Check")
    _store_rows(world, deck)
    _store_rows(
        world,
        *(
            SeasonDeckCard(id=uuid.uuid4(), season_deck_id=deck.id, card_printing_id=cards[name].id)
            for name in ("Giant Growth", "Llanowar Elves", "Shock")
        ),
    )

    result = asyncio.run(
        deck_services.get_season_deck(
            world.db,
            season_id=world.season.id,
            owner_user_id=world.me.id,
            actor_user_id=world.me.id,
            deck_id=deck.id,
        )
    )

    # The pool holds a 0-copy Giant Growth and 3 Llanowar Elves outside the season's sets;
    # the Season Pool shows neither, so the deck owns neither (#461, #495).
    assert {group.name: group.owned_quantity for group in result.groups} == {
        "Giant Growth": 0,
        "Llanowar Elves": 0,
        "Shock": 1,
    }


def _group_view(groups: Iterable[ProfileDeckCardGroupResult]) -> list[tuple[object, ...]]:
    """What the API sends of each group, with each copy as (printing, owned)."""
    return [
        (
            group.name,
            group.representative_card.id,
            group.total_quantity,
            group.owned_quantity,
            group.uncovered_quantity,
            group.has_ownership_warning,
            group.allowed_quantity,
            group.excess_quantity,
            group.has_copy_limit_warning,
            sorted((str(card.card.id), card.is_owned) for card in group.selected_cards),
        )
        for group in groups
    ]


def _ownership_fixture_cards(world: SimpleNamespace) -> dict[str, CardPrinting]:
    """The world's cards plus a basic land and a snow basic in the season's main set."""
    plains = _pool_card(world.main_set, "Plains", "250")
    plains.type_line = "Basic Land — Plains"
    snow_plains = _pool_card(world.main_set, "Snow-Covered Plains", "251")
    # Not a basic land to the rules: a pool must hold every copy, and the copy limit counts it.
    snow_plains.type_line = "Basic Snow Land — Plains"
    _store_rows(world, plains, snow_plains)
    return _world_cards(world)


def test_the_builder_check_and_the_saved_season_deck_give_the_same_ownership() -> None:
    world = _season_progress_world()
    cast(Table, SeasonDeckCard.__table__).create(world.db.session.get_bind())
    world.season.max_copies_per_card = 2
    cards = _ownership_fixture_cards(world)
    _store_rows(
        world,
        world.season,
        vault_models.SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=world.me.id,
            card_printing_id=cards["Snow-Covered Plains"].id,
            quantity=1,
        ),
    )
    deck = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Ownership Check")
    _store_rows(world, deck)
    bolt_variant = next(
        card for card in cards.values() if card.name == "Lightning Bolt" and card.id != world.bolt.id
    )
    # Bolt: 1 of 2 base printings and the 1 variant owned, over the limit of 2. Plains: basic,
    # any number. Snow basic: 1 owned of 3, over the limit. Llanowar Elves: outside the sets.
    quantities = {
        world.bolt.id: 2,
        bolt_variant.id: 1,
        cards["Plains"].id: 5,
        cards["Snow-Covered Plains"].id: 3,
        cards["Llanowar Elves"].id: 1,
        cards["Shock"].id: 1,
    }
    _store_rows(
        world,
        *(
            SeasonDeckCard(id=uuid.uuid4(), season_deck_id=deck.id, card_printing_id=card_id)
            for card_id, quantity in quantities.items()
            for _ in range(quantity)
        ),
    )

    saved = asyncio.run(
        deck_services.get_season_deck(
            world.db,
            season_id=world.season.id,
            owner_user_id=world.me.id,
            actor_user_id=world.me.id,
            deck_id=deck.id,
        )
    )
    checked = asyncio.run(
        deck_services.check_season_deck_ownership(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.me.id,
            quantities=quantities,
        )
    )

    assert _group_view(checked.groups) == _group_view(saved.groups)
    assert (checked.has_ownership_warnings, checked.has_copy_limit_warnings) == (
        saved.has_ownership_warnings,
        saved.has_copy_limit_warnings,
    )
    assert {
        group.name: (group.owned_quantity, group.total_quantity, group.has_copy_limit_warning)
        for group in checked.groups
    } == {
        "Lightning Bolt": (2, 3, True),
        "Llanowar Elves": (0, 1, False),
        "Plains": (5, 5, False),
        "Shock": (1, 1, False),
        "Snow-Covered Plains": (1, 3, True),
    }


def test_season_deck_ownership_counts_every_finish_of_a_printing() -> None:
    # The Season Pool keeps one row per finish and ownership counts them together (#334); the
    # browser checked this until ownership moved to the server (#495).
    world = _season_progress_world()
    cast(Table, SeasonDeckCard.__table__).create(world.db.session.get_bind())
    deck = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Finishes")
    _store_rows(
        world,
        vault_models.SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=world.me.id,
            card_printing_id=world.bolt.id,
            finish=CardFinish.FOIL,
            quantity=1,
        ),
        deck,
        *(
            SeasonDeckCard(id=uuid.uuid4(), season_deck_id=deck.id, card_printing_id=world.bolt.id)
            for _ in range(3)
        ),
    )

    saved = asyncio.run(
        deck_services.get_season_deck(
            world.db,
            season_id=world.season.id,
            owner_user_id=world.me.id,
            actor_user_id=world.me.id,
            deck_id=deck.id,
        )
    )
    checked = asyncio.run(
        deck_services.check_season_deck_ownership(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.me.id,
            quantities={world.bolt.id: 3},
        )
    )

    # The pool holds 1 nonfoil and 1 foil of the 3 the deck plays.
    assert [(group.owned_quantity, group.total_quantity) for group in checked.groups] == [(2, 3)]
    assert _group_view(checked.groups) == _group_view(saved.groups)


def test_the_builder_check_and_the_saved_profile_deck_give_the_same_ownership() -> None:
    world = _season_progress_world()
    _create_cancel_cleanup_sqlite_tables(
        world.db.session, models=(ProfileDeck, ProfileDeckCard, ProfileVaultEntry)
    )
    cards = _ownership_fixture_cards(world)
    me = world.me

    def vault_row(
        card: CardPrinting, personal: int, floor: int = 0, finish: CardFinish = CardFinish.NONFOIL
    ) -> ProfileVaultEntry:
        return ProfileVaultEntry(
            id=uuid.uuid4(),
            user_id=me.id,
            card_printing_id=card.id,
            finish=finish,
            personal_quantity=personal,
            season_floor_quantity=floor,
        )

    deck = ProfileDeck(
        id=uuid.uuid4(),
        user_id=me.id,
        name="Ownership Check",
        minimum_legal_card_count=40,
        sort_order=0,
        created_at=datetime(2026, 6, 5, 12, tzinfo=UTC),
        updated_at=datetime(2026, 6, 5, 12, tzinfo=UTC),
    )
    # Bolt: 1 personal nonfoil + 1 foil held by a season, of 3 played: decks count a printing
    # over every finish (#577). Giant Growth: a row with no copies.
    _store_rows(
        world,
        deck,
        vault_row(world.bolt, 1),
        vault_row(world.bolt, 0, 1, CardFinish.FOIL),
        vault_row(cards["Snow-Covered Plains"], 1),
        vault_row(cards["Giant Growth"], 0),
        vault_row(cards["Shock"], 2),
    )
    quantities = {
        world.bolt.id: 3,
        cards["Plains"].id: 4,
        cards["Snow-Covered Plains"].id: 2,
        cards["Giant Growth"].id: 1,
        cards["Shock"].id: 1,
    }
    _store_rows(
        world,
        *(
            ProfileDeckCard(
                id=uuid.uuid4(),
                profile_deck_id=deck.id,
                card_printing_id=card_id,
                created_at=datetime(2026, 6, 5, 12, tzinfo=UTC),
            )
            for card_id, quantity in quantities.items()
            for _ in range(quantity)
        ),
    )

    saved = asyncio.run(deck_services.get_profile_deck(world.db, user_id=me.id, deck_id=deck.id))
    checked = asyncio.run(
        deck_services.check_profile_deck_ownership(world.db, user_id=me.id, quantities=quantities)
    )

    assert _group_view(checked.groups) == _group_view(saved.groups)
    assert checked.has_ownership_warnings is saved.has_ownership_warnings is True
    # Profile decks have no copy limit.
    assert checked.has_copy_limit_warnings is False
    assert {group.name: (group.owned_quantity, group.total_quantity) for group in checked.groups} == {
        "Giant Growth": (0, 1),
        "Lightning Bolt": (2, 3),
        "Plains": (4, 4),
        "Shock": (1, 1),
        "Snow-Covered Plains": (1, 2),
    }


@pytest.mark.parametrize("caller", ["removed player", "player of another season"])
def test_the_builder_check_refuses_whom_the_season_deck_save_refuses(caller: str) -> None:
    world = _season_progress_world()
    _create_cancel_cleanup_sqlite_tables(world.db.session, models=(AuditLog,))
    actor = world.bree if caller == "removed player" else world.ash
    season_id = world.season.id
    if caller == "removed player":
        world.seats[actor.id].status = SeasonParticipantStatus.REMOVED
        _store_rows(world, world.seats[actor.id])
    else:
        other_season = _season(world.main_set.id, world.me.id)
        _store_rows(world, other_season)
        season_id = other_season.id

    with pytest.raises(deck_services.SeasonDeckServiceError) as save_refusal:
        asyncio.run(
            deck_services.save_season_deck_cards(
                world.db, season_id=season_id, actor_user_id=actor.id, deck_id=uuid.uuid4(), cards=[]
            )
        )
    with pytest.raises(deck_services.SeasonDeckServiceError) as check_refusal:
        asyncio.run(
            deck_services.check_season_deck_ownership(
                world.db,
                season_id=season_id,
                actor_user_id=actor.id,
                quantities={world.bolt.id: 1},
            )
        )

    assert (check_refusal.value.status_code, check_refusal.value.code) == (
        save_refusal.value.status_code,
        save_refusal.value.code,
    ) == (404, "season_deck_not_found")


# Confirmations and messages (map row 11).

_APP_ROOT = Path(__file__).resolve().parents[1] / "app"
# These classes once had a default "... validation failed." message and a generic code (#563).
_NO_DEFAULT_MESSAGE_ERRORS = {
    "ResultValidationError",
    "PlayoffValidationError",
    "ScheduleValidationError",
}
_DEVELOPER_WORDS = re.compile(r"\b(?:payload|delta|iana|slug)s?\b|validation failed", re.IGNORECASE)
_SNAKE_CASE_WORD = re.compile(r"\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b")


def _is_422(node: ast.AST) -> bool:
    return (isinstance(node, ast.Constant) and node.value == 422) or (
        isinstance(node, ast.Attribute) and node.attr == "HTTP_422_UNPROCESSABLE_CONTENT"
    )


def _call_name(call: ast.Call) -> str | None:
    if isinstance(call.func, ast.Name):
        return call.func.id
    if isinstance(call.func, ast.Attribute):
        return call.func.attr
    return None


def _message_texts(node: ast.AST) -> list[str]:
    """The literal text of a message argument; a placeholder stands for each {value}."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return [node.value]
    if isinstance(node, ast.JoinedStr):
        return [
            "".join(
                str(part.value) if isinstance(part, ast.Constant) else "{value}"
                for part in node.values
            )
        ]
    if isinstance(node, ast.IfExp):
        return _message_texts(node.body) + _message_texts(node.orelse)
    return []


def test_every_rule_refusal_names_its_reason_in_plain_words() -> None:
    trees = {
        path.relative_to(_APP_ROOT).as_posix(): ast.parse(path.read_text(encoding="utf-8"))
        for path in sorted(_APP_ROOT.rglob("*.py"))
    }
    error_classes = [
        node
        for tree in trees.values()
        for node in ast.walk(tree)
        if isinstance(node, ast.ClassDef) and node.name.endswith("Error")
    ]
    # Error classes that answer 422, and their subclasses.
    unprocessable = {
        node.name for node in error_classes if any(_is_422(inner) for inner in ast.walk(node))
    }
    while grown := {
        node.name
        for node in error_classes
        if node.name not in unprocessable
        and any(isinstance(base, ast.Name) and base.id in unprocessable for base in node.bases)
    }:
        unprocessable |= grown
    messages: list[tuple[str, str]] = []
    missing: list[str] = []
    for path, tree in trees.items():
        for node in ast.walk(tree):
            if isinstance(node, ast.ClassDef) and node.name in unprocessable:
                # Fixed messages set in the class itself.
                messages += [
                    (f"{path}:{inner.lineno}", text)
                    for inner in ast.walk(node)
                    if isinstance(inner, ast.keyword) and inner.arg == "message"
                    for text in _message_texts(inner.value)
                ]
            if isinstance(node, ast.Assign | ast.AnnAssign) and isinstance(node.value, ast.Dict):
                # Messages picked by reason, kept in a *_MESSAGES table.
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                if any(isinstance(t, ast.Name) and t.id.endswith("_MESSAGES") for t in targets):
                    messages += [
                        (f"{path}:{value.lineno}", text)
                        for value in node.value.values
                        for text in _message_texts(value)
                    ]
            if not isinstance(node, ast.Call):
                continue
            name = _call_name(node)
            keywords = {keyword.arg: keyword.value for keyword in node.keywords}
            if name in _NO_DEFAULT_MESSAGE_ERRORS and not {"code", "message"} <= keywords.keys():
                missing.append(f"{path}:{node.lineno}")
            code = keywords.get("code")
            # Only request validation stays generic.
            if isinstance(code, ast.Constant) and code.value == "validation_error":
                continue
            status_code = keywords.get("status_code")
            if "message" in keywords and (
                name in unprocessable or (status_code is not None and _is_422(status_code))
            ):
                messages += [
                    (f"{path}:{node.lineno}", text) for text in _message_texts(keywords["message"])
                ]

    assert len(messages) > 100  # the walk found the refusals
    assert missing == []
    assert [
        (where, text)
        for where, text in messages
        if _DEVELOPER_WORDS.search(text) or _SNAKE_CASE_WORD.search(text)
    ] == []
