import uuid
from datetime import UTC, date, datetime

import pytest
from pydantic import ValidationError

from app.db.base import Base
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.services import SeasonDeckStats
from app.modules.profile import dashboard as profile_dashboard
from app.modules.profile import services as profile_services
from app.modules.profile.schemas import (
    ProfileCurrentSeasonResponse,
    ProfileResponse,
    ProfileUpdateRequest,
)
from app.modules.users.models import User, UserStatus


def test_profile_tables_and_user_profile_columns_are_registered() -> None:
    assert {"titles", "user_titles", "users"}.issubset(Base.metadata.tables)
    users = Base.metadata.tables["users"]

    assert "selected_title_id" in users.c
    assert "avatar_path" in users.c


def test_profile_update_request_requires_at_least_one_field() -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateRequest()


def test_profile_update_request_preserves_username_casing() -> None:
    payload = ProfileUpdateRequest(username="  PlayerOne  ")

    assert payload.username == "PlayerOne"


def test_profile_update_request_rejects_special_username_characters() -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateRequest(username="Player_One")


def test_profile_update_request_rejects_reserved_username_terms() -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateRequest(username="AdminMage")


def test_profile_update_request_rejects_a_null_username() -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateRequest(username=None)


def test_users_have_a_nullable_timezone_column() -> None:
    timezone = Base.metadata.tables["users"].c["timezone"]

    assert timezone.nullable is True
    assert timezone.type.length == 64  # type: ignore[attr-defined]


@pytest.mark.parametrize("timezone", ["America/Chicago", None])
def test_profile_update_request_takes_a_timezone_or_null(timezone: str | None) -> None:
    payload = ProfileUpdateRequest(timezone=timezone)

    assert payload.model_fields_set == {"timezone"}
    assert payload.timezone == timezone


def test_profile_response_includes_the_users_timezone() -> None:
    view = make_profile_view(profile_dashboard.ProfileDashboard())
    view.user.timezone = "America/Denver"

    body = ProfileResponse.from_view(view).model_dump(mode="json")

    assert body["timezone"] == "America/Denver"


def make_profile_view(
    dashboard: profile_dashboard.ProfileDashboard,
) -> profile_services.ProfileView:
    return profile_services.ProfileView(
        user=User(
            id=uuid.uuid4(),
            email="player@example.com",
            username="PlayerOne",
            display_name="Player",
            password_hash="$argon2id$hash",
            status=UserStatus.ACTIVE,
            price_currency="usd",
        ),
        available_titles=(),
        selected_title=None,
        avatar_url=None,
        current_season=profile_services.CurrentSeasonSummary(state="none"),
        league_stats=profile_services.LeagueStatsSummary(),
        playoff_stats=profile_services.PlayoffStatsSummary(),
        vault_summary=profile_services.VaultSummary(),
        dashboard=dashboard,
    )


def test_profile_response_dashboard_is_empty_for_a_new_player() -> None:
    body = ProfileResponse.from_view(
        make_profile_view(profile_dashboard.ProfileDashboard())
    ).model_dump(mode="json")

    assert body["streak"] == {
        "recent_results": [],
        "current_streak_result": None,
        "current_streak": 0,
        "best_win_streak": 0,
        "worst_losing_streak": 0,
    }
    assert body["recent_matches"] == []
    assert body["season_history"] == []
    assert body["league_insights"] == {
        "most_played_color": None,
        "most_played_color_matches": 0,
        "toughest_opponent": None,
        "sweep_rate": None,
        "sweeps": 0,
        "sweep_matches": 0,
    }
    assert body["deck_spotlight"] is None


def test_profile_current_season_response_says_when_the_player_has_a_bye() -> None:
    on_bye = profile_services.CurrentSeasonSummary(state="current", has_bye=True)
    no_season = profile_services.CurrentSeasonSummary(state="none")

    body = ProfileCurrentSeasonResponse.from_summary(on_bye).model_dump(mode="json")
    assert body["has_bye"] is True
    assert ProfileCurrentSeasonResponse.from_summary(no_season).has_bye is False


# The next season a player follows while another runs (#743).
def test_profile_current_season_response_serializes_an_upcoming_season() -> None:
    next_set = ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="nxt",
        name="Next Set",
        set_type="expansion",
        is_allowed_for_beta=True,
    )
    season_id = uuid.uuid4()
    upcoming = profile_services.CurrentSeasonSummary(
        state="upcoming",
        season_id=season_id,
        season_name="Next Season",
        allowed_set=next_set,
        start_date=date(2026, 9, 26),
        deck_size=60,
        participant_limit=12,
        running_season_name="Season 4",
    )

    body = ProfileCurrentSeasonResponse.from_summary(upcoming).model_dump(mode="json")

    assert (body["allowed_set"]["id"], body["allowed_set"]["code"]) == (str(next_set.id), "nxt")
    assert {
        key: body[key]
        for key in (
            "state",
            "season_id",
            "season_name",
            "allowed_set_display",
            "start_date",
            "deck_size",
            "participant_limit",
            "message",
            "running_season_name",
        )
    } == {
        "state": "upcoming",
        "season_id": str(season_id),
        "season_name": "Next Season",
        "allowed_set_display": "Next Set (NXT)",
        "start_date": "2026-09-26",
        "deck_size": 60,
        "participant_limit": 12,
        "message": None,
        "running_season_name": "Season 4",
    }


def test_profile_current_season_response_serializes_the_season_progress() -> None:
    match_id, bye_id, deck_id = (uuid.uuid4() for _ in range(3))
    record = profile_dashboard.ProfileMatchRecord(
        match_id=match_id,
        season_id=uuid.uuid4(),
        season_name="Spring League",
        round_label="Week 1",
        is_playoff=False,
        opponent_user_id=uuid.uuid4(),
        opponent_display_name="Rival",
        won=True,
        is_forfeit=False,
        game_wins=2,
        game_losses=1,
    )
    week_one = SeasonDeckStats(match_wins=1, game_wins=2, game_losses=1)
    progress = profile_dashboard.ProfileSeasonProgress(
        matches=(
            profile_dashboard.ProfileSeasonMatch(
                match_id=match_id,
                round_label="Week 1",
                is_playoff=False,
                is_bye=False,
                opponent_display_name="Rival",
                record=record,
                deck_name="Main",
                # Renamed since (#466).
                current_deck_name="Big Main",
            ),
            profile_dashboard.ProfileSeasonMatch(
                match_id=bye_id,
                round_label="Week 2",
                is_playoff=False,
                is_bye=True,
                opponent_display_name=None,
                record=None,
                deck_name=None,
            ),
        ),
        streak=profile_dashboard.ProfileStreakSummary(
            recent_results=("W",),
            current_streak_result="W",
            current_streak=1,
            best_win_streak=1,
        ),
        trend=(
            profile_dashboard.ProfileSeasonTrendPoint(
                round_label="Week 1",
                is_playoff=False,
                match_wins=1,
                match_losses=0,
                game_wins=2,
                game_losses=1,
                is_forfeit=False,
            ),
        ),
        record=week_one,
        current_deck=profile_dashboard.ProfileCurrentDeck(
            deck_id=deck_id, name="Main", stats=week_one
        ),
        pool_progress=profile_dashboard.ProfilePoolProgress(
            owned_card_names=12, total_card_names=281
        ),
    )
    stats = {
        "matches_played": 1,
        "match_wins": 1,
        "match_losses": 0,
        "game_wins": 2,
        "game_losses": 1,
        "match_win_rate": "100%",
        "game_win_rate": "67%",
        "last_played_at": None,
    }

    body = ProfileCurrentSeasonResponse.from_summary(
        profile_services.CurrentSeasonSummary(state="current", season_progress=progress)
    ).model_dump(mode="json")

    assert body["season_progress"] == {
        "matches": [
            {
                "match_id": str(match_id),
                "round_label": "Week 1",
                "is_playoff": False,
                "is_bye": False,
                "opponent_display_name": "Rival",
                "result": "W",
                "is_forfeit": False,
                "game_wins": 2,
                "game_losses": 1,
                "deck_name": "Main",
                "current_deck_name": "Big Main",
            },
            {
                "match_id": str(bye_id),
                "round_label": "Week 2",
                "is_playoff": False,
                "is_bye": True,
                "opponent_display_name": None,
                "result": None,
                "is_forfeit": False,
                "game_wins": None,
                "game_losses": None,
                "deck_name": None,
                "current_deck_name": None,
            },
        ],
        "current_streak_result": "W",
        "current_streak": 1,
        # The season's longest win streak, for the Season tab (#707).
        "best_win_streak": 1,
        "trend": [
            {
                "round_label": "Week 1",
                "is_playoff": False,
                "match_wins": 1,
                "match_losses": 0,
                "match_win_rate": "100%",
                "game_wins": 2,
                "game_losses": 1,
                "is_forfeit": False,
            }
        ],
        "record": stats,
        "current_deck": {"deck_id": str(deck_id), "name": "Main", "stats": stats},
        "pool_progress": {"owned_card_names": 12, "total_card_names": 281},
    }
    # The upcoming, not-participating and no-season states have none.
    for summary in (
        profile_services.CurrentSeasonSummary(state="upcoming"),
        profile_services.CurrentSeasonSummary(state="not_participating"),
        profile_services.CurrentSeasonSummary(state="none"),
    ):
        assert ProfileCurrentSeasonResponse.from_summary(summary).season_progress is None


def test_profile_response_serializes_the_dashboard() -> None:
    season_id, match_id, deck_id, rival_id = (uuid.uuid4() for _ in range(4))
    set_record = ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="dmu",
        name="Dominaria United",
        set_type="expansion",
        is_allowed_for_beta=True,
    )
    card = CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=set_record.id,
        name="Lightning Bolt",
        search_name="lightning bolt",
        collector_number="1",
        colors=["R"],
        image_uris={"normal": "https://example.com/bolt.png"},
        finishes=["nonfoil"],
        is_allowed_for_beta=True,
    )
    record = profile_dashboard.ProfileMatchRecord(
        match_id=match_id,
        season_id=season_id,
        season_name="Spring League",
        round_label="Week 3",
        is_playoff=False,
        opponent_user_id=rival_id,
        opponent_display_name="Rival",
        won=True,
        is_forfeit=False,
        game_wins=2,
        game_losses=1,
    )
    dashboard = profile_dashboard.ProfileDashboard(
        streak=profile_dashboard.ProfileStreakSummary(
            recent_results=("L", "W"),
            current_streak_result="W",
            current_streak=1,
            best_win_streak=1,
            worst_losing_streak=1,
        ),
        recent_matches=(
            profile_dashboard.ProfileRecentMatch(
                record=record, deck_name="Main", current_deck_name="Big Main"
            ),
        ),
        season_history=(
            profile_dashboard.ProfileSeasonHistoryRow(
                season_id=season_id,
                season_name="Spring League",
                set_name="Dominaria United",
                set_code="dmu",
                finish="2nd of 8",
                record=SeasonDeckStats(match_wins=3, match_losses=1, game_wins=6, game_losses=3),
                playoff_result="Champion",
            ),
        ),
        insights=profile_dashboard.ProfileInsights(
            most_played_color="R",
            most_played_color_matches=3,
            toughest_opponent=profile_dashboard.ProfileOpponentRecord(
                user_id=rival_id, display_name="Rival", wins=0, losses=2
            ),
            sweep_rate="40%",
            sweeps=2,
            sweep_matches=5,
        ),
        deck_spotlight=profile_dashboard.ProfileDeckSpotlight(
            deck_id=deck_id,
            season_id=season_id,
            season_name="Spring League",
            name="Main",
            representative_card=card,
            representative_set=set_record,
            color_identity=("R",),
            stats=SeasonDeckStats(
                match_wins=2,
                match_losses=1,
                game_wins=4,
                game_losses=2,
                last_played_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
            ),
        ),
    )

    body = ProfileResponse.from_view(make_profile_view(dashboard)).model_dump(mode="json")

    assert body["streak"]["recent_results"] == ["L", "W"]
    assert body["recent_matches"] == [
        {
            "match_id": str(match_id),
            "season_id": str(season_id),
            "season_name": "Spring League",
            "round_label": "Week 3",
            "is_playoff": False,
            "opponent_display_name": "Rival",
            "won": True,
            "is_forfeit": False,
            "game_wins": 2,
            "game_losses": 1,
            "deck_name": "Main",
            "current_deck_name": "Big Main",
        }
    ]
    assert body["season_history"] == [
        {
            "season_id": str(season_id),
            "season_name": "Spring League",
            "set_name": "Dominaria United",
            "set_code": "dmu",
            "finish": "2nd of 8",
            "match_wins": 3,
            "match_losses": 1,
            "game_wins": 6,
            "game_losses": 3,
            "match_win_rate": "75%",
            "game_win_rate": "67%",
            "playoff_result": "Champion",
        }
    ]
    assert body["league_insights"]["toughest_opponent"] == {
        "user_id": str(rival_id),
        "display_name": "Rival",
        "wins": 0,
        "losses": 2,
    }
    spotlight = body["deck_spotlight"]
    assert (spotlight["deck_id"], spotlight["name"], spotlight["season_name"]) == (
        str(deck_id),
        "Main",
        "Spring League",
    )
    assert spotlight["representative_card"]["image_uris"] == {
        "normal": "https://example.com/bolt.png"
    }
    assert spotlight["color_identity"] == ["R"]
    assert (spotlight["stats"]["match_win_rate"], spotlight["stats"]["game_win_rate"]) == (
        "67%",
        "67%",
    )


def test_users_have_a_price_currency_column_that_defaults_to_usd_and_takes_usd_or_eur() -> None:
    users = Base.metadata.tables["users"]
    price_currency = users.c["price_currency"]

    assert price_currency.nullable is False
    assert price_currency.type.length == 3  # type: ignore[attr-defined]
    assert price_currency.default.arg == "usd"  # type: ignore[union-attr]
    assert price_currency.server_default.arg == "usd"  # type: ignore[union-attr]
    [check] = [item for item in users.constraints if item.name == "users_price_currency_ck"]
    assert str(check.sqltext) == "price_currency IN ('usd', 'eur')"  # type: ignore[attr-defined]


@pytest.mark.parametrize("price_currency", ["usd", "eur"])
def test_profile_update_request_takes_usd_or_eur_as_the_price_currency(price_currency: str) -> None:
    payload = ProfileUpdateRequest(price_currency=price_currency)  # type: ignore[arg-type]

    assert payload.model_fields_set == {"price_currency"}
    assert payload.price_currency == price_currency


@pytest.mark.parametrize("price_currency", ["gbp", "USD", "", None, 1])
def test_profile_update_request_rejects_any_other_price_currency(price_currency: object) -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateRequest(price_currency=price_currency)  # type: ignore[arg-type]


@pytest.mark.parametrize("price_currency", ["usd", "eur"])
def test_profile_response_includes_the_users_price_currency(price_currency: str) -> None:
    view = make_profile_view(profile_dashboard.ProfileDashboard())
    view.user.price_currency = price_currency  # type: ignore[assignment]

    body = ProfileResponse.from_view(view).model_dump(mode="json")

    assert body["price_currency"] == price_currency
