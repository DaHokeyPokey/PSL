"""A commissioner reopens a player's locked Weekly Add week, and closes it again (#871); and a
week that opens again by itself (#877).

Two saves or two commissioners at once need PostgreSQL's locks:
tests/integration/test_postgres_weekly_add_reopenings.py.
"""

from __future__ import annotations

import asyncio
import uuid
from collections import Counter
from collections.abc import Generator
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select, update

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardFinish, CardPrinting
from app.modules.decks.models import SeasonDeck, SeasonDeckCard
from app.modules.seasons.models import (
    Notification,
    NotificationType,
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonStatus,
)
from app.modules.users.models import User
from app.modules.vault import services as vault_services
from app.modules.vault.models import (
    ProfileVaultEntry,
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
    SeasonWeeklyAddReopening,
)
from app.modules.vault.services import (
    CardPoolForbiddenError,
    CardPoolNotFoundError,
    CardPoolServiceError,
)
from tests.support.season_api_fixtures import (
    SEASON_MANAGERS,
    _create_cancel_cleanup_sqlite_tables,
    _season_manager_context,
)
from tests.test_card_pool_api import (
    _add_match,
    _bye_world,
    _card_record,
    _participant,
    _result_rows,
    _save_weekly_add,
    _season,
    _user,
    _verified_context,
)
from tests.test_query_counts import _count, _WritingSession

# B and C's round 2 match is agreed for Jun 10, which locks B's Pre-Week 1 and Week 1 (stored
# weeks 1 and 2) and C's (its round 1 bye). A's first playoff match is agreed for Jun 17, which
# locks A's Week 1 and Week 2 (stored weeks 2 and 3).
_NOW = datetime(2026, 6, 20, 16, 0, tzinfo=UTC)
_LONG_AFTER = datetime(2026, 8, 20, 16, 0, tzinfo=UTC)
# Before that match, while B's Week 1 is open.
_IN_ROUND_ONE = datetime(2026, 6, 9, 16, 0, tzinfo=UTC)
_ADMIN = (GlobalRole.ADMIN,)


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


def _world() -> SimpleNamespace:
    """A _bye_world with every week locked. Boss runs the season without playing in it, C runs it
    too and plays, and Stranger is not in it."""
    world = _bye_world()
    world.db = _WritingSession(world.db.session)
    session = world.db.session
    world.next_match = _add_match(world, ("b", "c"), 2, agreed_on=date(2026, 6, 10))
    world.playoff_match = _add_match(
        world, ("a", "c"), 3, playoff=True, agreed_on=date(2026, 6, 17)
    )
    for name in ("boss", "stranger"):
        world.players[name] = uuid.uuid4()
        session.add(_user(id=world.players[name], username=name, email=f"{name}@example.com"))
    session.flush()
    session.add(
        _participant(
            season_id=world.season.id,
            user_id=world.players["boss"],
            role=SeasonParticipantRole.COMMISSIONER,
        )
    )
    session.execute(
        update(SeasonParticipant)
        .where(SeasonParticipant.user_id == world.players["c"])
        .values(role=SeasonParticipantRole.COMMISSIONER)
    )
    session.commit()
    return world


def _call(
    world: SimpleNamespace,
    service: Any,
    player: str | None,
    week_number: int | None = None,
    *,
    by: str = "boss",
    roles: tuple[GlobalRole, ...] = (),
    now: datetime = _NOW,
) -> vault_services.WeeklyAddReopenings:
    week = {} if week_number is None else {"week_number": week_number}
    result: vault_services.WeeklyAddReopenings = asyncio.run(
        service(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players[by],
            actor_global_roles=roles,
            owner_user_id=None if player is None else world.players[player],
            now=now,
            **week,
        )
    )
    return result


def _reopen(
    world: SimpleNamespace, player: str, week_number: int, **kwargs: Any
) -> vault_services.WeeklyAddReopenings:
    return _call(world, vault_services.reopen_weekly_add_week, player, week_number, **kwargs)


def _close(
    world: SimpleNamespace, player: str, week_number: int, **kwargs: Any
) -> vault_services.WeeklyAddReopenings:
    return _call(world, vault_services.close_weekly_add_week, player, week_number, **kwargs)


def _list(
    world: SimpleNamespace, player: str | None = None, **kwargs: Any
) -> vault_services.WeeklyAddReopenings:
    return _call(world, vault_services.list_weekly_add_reopenings, player, **kwargs)


def _refusal(call: Any, *args: Any, **kwargs: Any) -> CardPoolServiceError:
    with pytest.raises(CardPoolServiceError) as refused:
        call(*args, **kwargs)
    return refused.value


def _weeks(
    world: SimpleNamespace, player: str, now: datetime = _NOW
) -> tuple[dict[int, str], list[int]]:
    """The weeks the player's Weekly Add shows: open ones with what closes each, and locked ones."""
    allowance = asyncio.run(
        vault_services.get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players[player],
            week_number=1,
            now=now,
        )
    )
    assert all(
        week.closes_at is None
        for week in allowance.open_weeks
        if week.closes_with == "commissioner"
    )
    return (
        {week.week_number: week.closes_with for week in allowance.open_weeks},
        [week.week_number for week in allowance.locked_weeks],
    )


def _picks(world: SimpleNamespace, player: str, week_number: int) -> list[int]:
    submission = asyncio.run(
        vault_services.get_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players[player],
            week_number=week_number,
        )
    )
    return [item.quantity for item in submission.items]


_Picks = dict[tuple[uuid.UUID, CardFinish], int]


def _save_picks(
    world: SimpleNamespace,
    player: str,
    week_number: int,
    picks: _Picks,
    *,
    saved: _Picks | None = None,
    now: datetime = _NOW,
) -> vault_services.WeeklySubmission:
    return asyncio.run(
        vault_services.upsert_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players[player],
            week_number=week_number,
            items=[
                {"card_printing_id": card_id, "finish": finish, "quantity": count}
                for (card_id, finish), count in picks.items()
            ],
            version=vault_services.weekly_submission_version(saved or {}),
            now=now,
        )
    )


def _save(
    world: SimpleNamespace, player: str, week_number: int, quantity: int, *, saved: int = 0
) -> vault_services.WeeklySubmission:
    """Saves that many copies of the world's card as the week's picks, over the saved ones."""

    def picks(count: int) -> _Picks:
        return {(world.card.id, CardFinish.NONFOIL): count} if count else {}

    return _save_picks(world, player, week_number, picks(quantity), saved=picks(saved))


def _save_in_round_one(world: SimpleNamespace, copies: dict[CardFinish, int]) -> None:
    """B's Week 1 picks of the world's card, saved before the week locks."""
    picks = {(world.card.id, finish): count for finish, count in copies.items()}
    _save_picks(world, "b", 2, picks, now=_IN_ROUND_ONE)


def _correct(
    world: SimpleNamespace,
    quantity: int,
    finish: CardFinish = CardFinish.NONFOIL,
    *,
    card: CardPrinting | None = None,
) -> None:
    """Boss sets how many copies of the card, the world's by default, B's pool has, from a page
    that loaded the current count."""
    card = card or world.card
    asyncio.run(
        vault_services.update_card_pool_entry(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["boss"],
            owner_user_id=world.players["b"],
            card_printing_id=card.id,
            finish=finish,
            quantity=quantity,
            expected_quantity=_pool_by_finish(world, card).get(finish, 0),
            now=_NOW,
        )
    )


def _adjust(world: SimpleNamespace, quantity_delta: int) -> None:
    """Boss's weekly adjustment of B's nonfoil copies of the world's card."""
    asyncio.run(
        vault_services.record_commissioner_weekly_adjustment(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["boss"],
            owner_user_id=world.players["b"],
            week_number=2,
            card_printing_id=world.card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=quantity_delta,
            now=_NOW,
        )
    )


def _change_finish(world: SimpleNamespace, from_finish: CardFinish, to_finish: CardFinish) -> None:
    asyncio.run(
        vault_services.change_card_pool_finish(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["b"],
            card_printing_id=world.card.id,
            from_finish=from_finish,
            to_finish=to_finish,
            quantity=1,
            now=_NOW,
        )
    )


def _pool_by_finish(
    world: SimpleNamespace, card: CardPrinting | None = None
) -> dict[CardFinish, int]:
    """B's copies of the card, the world's by default, in each finish."""
    rows = world.db.session.execute(
        select(SeasonCardPoolEntry.finish, SeasonCardPoolEntry.quantity).where(
            SeasonCardPoolEntry.user_id == world.players["b"],
            SeasonCardPoolEntry.card_printing_id == (card or world.card).id,
        )
    )
    return {finish: quantity for finish, quantity in rows}


def _pool(world: SimpleNamespace) -> int:
    """The nonfoil copies of the world's card in B's pool."""
    return _pool_by_finish(world).get(CardFinish.NONFOIL, 0)


def _new_card(world: SimpleNamespace, number: str) -> CardPrinting:
    """Another card of the season's set, named after its collector number."""
    card = _card_record(
        world.card.set_id,
        name=f"Card {number}",
        search_name=f"card {number}",
        collector_number=number,
        cmc=None,
    )
    world.db.session.add(card)
    world.db.session.commit()
    return card


def _enter_win(world: SimpleNamespace, match: SeasonMatch) -> None:
    """B wins the match."""
    world.db.session.add_all(
        _result_rows(match, vault_services._ENTERED_RESULT[0], world.players["b"])
    )
    world.db.session.commit()


def _same_card_twice(world: SimpleNamespace, *, week_two_locks: bool) -> None:
    """B's Week 1, reopened, and their Week 2 (stored weeks 2 and 3) each list one copy."""
    _save_in_round_one(world, {CardFinish.NONFOIL: 1})
    _enter_win(world, world.next_match)
    _save(world, "b", 3, 1)
    if week_two_locks:
        _lock_week_two(world)
    _reopen(world, "b", 2)


def _lock_week_two(world: SimpleNamespace) -> None:
    """B's playoff match has started."""
    _add_match(world, ("b", "c"), 4, playoff=True, agreed_on=date(2026, 6, 19))


def _add_deck(world: SimpleNamespace, copies: int) -> SeasonDeck:
    """A season deck of B's with that many copies of the world's card."""
    deck = SeasonDeck(
        id=uuid.uuid4(),
        season_id=world.season.id,
        user_id=world.players["b"],
        name="Burn",
        sort_order=0,
    )
    world.db.session.add(deck)
    world.db.session.flush()
    world.db.session.add_all(
        SeasonDeckCard(id=uuid.uuid4(), season_deck_id=deck.id, card_printing_id=world.card.id)
        for _ in range(copies)
    )
    world.db.session.commit()
    return deck


def _submit_deck(world: SimpleNamespace, deck: SeasonDeck, copies: int) -> None:
    """B's round 1 entry with that deck, and the snapshot of its cards."""
    session, match = world.db.session, world.round_one_match
    # The shared SQLite world leaves the snapshot's table out.
    _create_cancel_cleanup_sqlite_tables(session, models=(SeasonResultSubmissionDeckCard,))
    [_, entry] = _result_rows(match, vault_services._ENTERED_RESULT[0], world.players["b"])
    assert isinstance(entry, SeasonResultSubmission)
    entry.season_deck_id = entry.recorded_season_deck_id = deck.id
    entry.season_deck_name = deck.name
    session.add(entry)
    session.flush()
    session.add_all(
        SeasonResultSubmissionDeckCard(
            season_id=match.season_id,
            schedule_id=match.schedule_id,
            match_id=match.id,
            submission_id=entry.id,
            season_deck_id=deck.id,
            card_printing_id=world.card.id,
            card_name=world.card.name,
            set_code="tst",
            collector_number=world.card.collector_number,
        )
        for _ in range(copies)
    )
    session.commit()


def _match_history(world: SimpleNamespace) -> list[list[Any]]:
    """Every stored value of the results, their entries and the submitted decks' cards."""
    return [
        list(world.db.session.execute(select(model.__table__).order_by(model.id)).all())
        for model in (SeasonMatchResult, SeasonResultSubmission, SeasonResultSubmissionDeckCard)
    ]


def _deck_copies(world: SimpleNamespace) -> int:
    return world.db.session.scalar(select(func.count(SeasonDeckCard.id))) or 0


def _notices(world: SimpleNamespace) -> list[Notification]:
    return list(
        world.db.session.scalars(select(Notification).order_by(Notification.created_at)).all()
    )


def _audits(world: SimpleNamespace) -> list[AuditLog]:
    return list(
        world.db.session.scalars(
            select(AuditLog).where(AuditLog.action.like("card_pool.weekly_add_%"))
        ).all()
    )


@pytest.mark.parametrize(
    ("player", "week_number"),
    [("b", 2), ("a", 3), ("b", 1)],
    ids=["next match", "first playoff match", "Pre-Week 1, after Week 1"],
)
def test_a_reopened_week_takes_saves_until_the_commissioner_closes_it(
    player: str, week_number: int
) -> None:
    world = _world()
    assert _save_weekly_add(world, player, week_number, _NOW) == "weekly_intake_window_closed"
    assert week_number in _weeks(world, player)[1]

    reopened = _reopen(world, player, week_number)

    assert [(row.owner.username, row.week_number) for row in reopened.reopenings] == [
        (player, week_number)
    ]
    assert week_number not in reopened.locked_weeks
    # No match start and no date locks it again.
    for now in (_NOW, _LONG_AFTER):
        open_weeks, locked_weeks = _weeks(world, player, now)
        assert open_weeks == {week_number: "commissioner"}
        assert week_number not in locked_weeks
    assert _save_weekly_add(world, player, week_number, _LONG_AFTER) is None

    closed = _close(world, player, week_number, now=_LONG_AFTER)

    assert closed.reopenings == ()
    assert week_number in closed.locked_weeks
    assert _save_weekly_add(world, player, week_number, _LONG_AFTER) == (
        "weekly_intake_window_closed"
    )
    # What the player saved while it was open stays.
    assert _picks(world, player, week_number) == [1]


def test_a_reopening_opens_one_week_of_one_player() -> None:
    world = _world()

    _reopen(world, "b", 2)

    # B's other week and C's same week, which the same match locked, stay locked.
    assert _weeks(world, "b") == ({2: "commissioner"}, [1])
    assert _weeks(world, "c") == ({}, [1, 2])
    assert _save_weekly_add(world, "b", 1, _NOW) == "weekly_intake_window_closed"
    assert _save_weekly_add(world, "c", 2, _NOW) == "weekly_intake_window_closed"


def test_a_reopening_in_another_season_changes_nothing_here() -> None:
    world = _world()
    other = _season(world.card.set_id, world.players["boss"])
    world.db.session.add(other)
    world.db.session.flush()
    world.db.session.add(
        SeasonWeeklyAddReopening(
            id=uuid.uuid4(),
            season_id=other.id,
            user_id=world.players["b"],
            week_number=2,
            reopened_by_user_id=world.players["boss"],
            reopened_at=_NOW,
        )
    )
    world.db.session.commit()

    assert _weeks(world, "b") == ({}, [1, 2])
    assert _list(world).reopenings == ()
    assert _refusal(_close, world, "b", 2).code == "weekly_add_not_reopened"


def _add_one(world: SimpleNamespace, player: str, week_number: int) -> None:
    asyncio.run(
        vault_services.record_weekly_intake(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players[player],
            week_number=week_number,
            card_printing_id=world.card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=1,
            now=_NOW,
        )
    )


def test_single_card_adds_follow_the_reopening() -> None:
    world = _world()

    assert _refusal(_add_one, world, "b", 2).code == "weekly_intake_window_closed"
    _reopen(world, "b", 2)
    _add_one(world, "b", 2)
    _close(world, "b", 2)
    assert _refusal(_add_one, world, "b", 2).code == "weekly_intake_window_closed"


@pytest.mark.parametrize(
    "change", [_add_one, _reopen, _close], ids=["single add", "reopen", "close"]
)
def test_every_change_takes_the_players_lock_before_it_reads_their_weeks(
    monkeypatch: pytest.MonkeyPatch, change: Any
) -> None:
    # So none crosses another. test_card_pool_api.py has the Weekly Add save's order.
    world = _world()
    if change is not _reopen:
        _reopen(world, "b", 2)
    calls: list[str] = []

    def record(name: str) -> None:
        service = getattr(vault_services, name)

        async def recorded(*args: Any, **kwargs: Any) -> Any:
            calls.append(name)
            return await service(*args, **kwargs)

        monkeypatch.setattr(vault_services, name, recorded)

    record("_lock_owner_intake")
    record("_load_player_rounds")
    change(world, "b", 2)

    assert calls[:2] == ["_lock_owner_intake", "_load_player_rounds"]


@pytest.mark.parametrize("status", [SeasonStatus.COMPLETED, SeasonStatus.ARCHIVED])
def test_an_ended_season_reopens_nothing_and_closes_its_reopened_weeks(
    status: SeasonStatus,
) -> None:
    world = _world()
    _reopen(world, "b", 2)
    world.season.status = status
    world.db.session.commit()

    for refused in (_refusal(_reopen, world, "a", 3), _refusal(_close, world, "b", 2)):
        assert (refused.status_code, refused.code) == (422, "season_archived")
    assert _save_weekly_add(world, "b", 2, _NOW) == "weekly_intake_window_closed"
    assert _weeks(world, "b") == ({}, [1, 2])
    # Nothing to close or to reopen shows.
    ended = _list(world, "b")
    assert (ended.reopenings, ended.locked_weeks) == ((), ())


def test_only_a_locked_week_reopens() -> None:
    world = _world()

    still_open = _refusal(_reopen, world, "b", 2, now=_IN_ROUND_ONE)
    not_opened = _refusal(_reopen, world, "b", 3)
    _reopen(world, "b", 2)
    # The other of two commissioners.
    reopened_already = _refusal(_reopen, world, "b", 2, by="c")

    assert (still_open.status_code, still_open.code, still_open.message) == (
        422,
        "weekly_add_already_open",
        "This player's Weekly Add for that week is already open.",
    )
    assert (not_opened.status_code, not_opened.code, not_opened.message) == (
        422,
        "weekly_intake_not_open",
        "This week's Weekly Add is not open yet.",
    )
    assert reopened_already.code == "weekly_add_already_open"
    assert world.db.session.scalar(select(func.count(SeasonWeeklyAddReopening.id))) == 1
    assert [notice.title for notice in _notices(world)] == ["Weekly Add reopened"]


def test_catch_up_leaves_no_week_to_reopen() -> None:
    world = _world()
    world.season.catch_up = True
    world.db.session.commit()

    assert _list(world, "b").locked_weeks == ()
    assert _refusal(_reopen, world, "b", 2).code == "weekly_add_already_open"


def test_only_a_reopened_week_closes() -> None:
    world = _world()
    never = _refusal(_close, world, "b", 2)
    _reopen(world, "b", 2)
    _close(world, "b", 2)
    # The other of two commissioners.
    twice = _refusal(_close, world, "b", 2, by="c")

    for refused in (never, twice):
        assert (refused.status_code, refused.code, refused.message) == (
            422,
            "weekly_add_not_reopened",
            "This player's Weekly Add for that week isn't reopened, so there's nothing to close.",
        )
    assert len(_audits(world)) == 2


def _reset_match(world: SimpleNamespace, match: SeasonMatch) -> None:
    for model in (SeasonResultSubmission, SeasonMatchResult):
        world.db.session.execute(delete(model).where(model.match_id == match.id))


def _reset_round_one(world: SimpleNamespace) -> None:
    _reset_match(world, world.round_one_match)
    world.db.session.commit()


def test_a_reopened_week_whose_result_is_reset_is_not_open_until_it_is_entered_again() -> None:
    world = _world()
    _reopen(world, "b", 2)
    _reset_round_one(world)

    assert _save_weekly_add(world, "b", 2, _NOW) == "weekly_intake_not_open"
    assert _weeks(world, "b") == ({}, [1])

    _enter_win(world, world.round_one_match)
    opened = asyncio.run(
        vault_services.weekly_adds_opened_by_result(
            world.db, season=world.season, match=world.round_one_match, timestamp=_NOW
        )
    )

    # B hears that Week 1 is open, which it is; A's Week 1 is locked again at once.
    assert opened == {world.players["b"]: (2,)}
    assert _save_weekly_add(world, "b", 2, _NOW) is None


def test_the_player_adds_changes_and_removes_cards_within_the_same_limits() -> None:
    world = _world()
    _reopen(world, "b", 2)

    # Week 1 gives B's win its one pack of 14 cards, as before the lock.
    over = _refusal(_save, world, "b", 2, 15)
    saved = _save(world, "b", 2, 14)
    _submit_deck(world, _add_deck(world, 3), 3)
    history = _match_history(world)
    lowered = _save(world, "b", 2, 2, saved=14)

    assert over.code == "weekly_intake_allowance_exceeded"
    assert (saved.allowance.allowance_cards, saved.allowance.submitted_cards) == (14, 14)
    # The third copy left the deck with the pool's.
    assert [(change.kind, change.count) for change in lowered.deck_changes] == [("removed", 1)]
    assert _deck_copies(world) == 2
    # The saved result, its entry and the deck submitted with it keep every value.
    assert [len(rows) for rows in history] == [1, 1, 3]
    assert _match_history(world) == history


def test_the_season_card_limit_holds_in_a_reopened_week() -> None:
    world = _world()
    world.db.session.execute(update(Season).values(season_pack_count=1))
    world.db.session.commit()
    _reopen(world, "a", 2)

    # A's loss gives Week 1 two packs, and the season allows one.
    assert _refusal(_save, world, "a", 2, 15).code == "season_card_limit_exceeded"
    assert _save(world, "a", 2, 14).allowance.season_remaining_cards == 0


def test_a_commissioner_cannot_lower_a_card_below_the_picks_of_a_reopened_week() -> None:
    world = _world()

    _reopen(world, "b", 2)
    _save(world, "b", 2, 2)

    assert _refusal(_correct, world, 1).code == "card_pool_copies_in_open_weekly_add"
    _close(world, "b", 2)
    _correct(world, 1)


# Every way one nonfoil copy leaves B's pool outside a Weekly Add, with its refusal for the picks of
# the open weeks, and for a reopened week's card.
_COPIES_REFUSED = [
    (
        "card_pool_copies_in_open_weekly_add",
        "This card is in the player's open Weekly Add; change it there.",
    ),
    (
        "card_pool_copies_in_open_weekly_add",
        "This card is in a Weekly Add week that's reopened for this player. Close that week first, "
        "then change the card.",
    ),
]
_FINISH_REFUSED = [
    (
        "card_pool_finish_in_open_weekly_add",
        "Change this card's finish in this week's Weekly Add.",
    ),
    (
        "card_pool_finish_in_open_weekly_add",
        "This card is in a Weekly Add week the commissioner reopened. Its finish can change once "
        "they close that week.",
    ),
]
_each_way_to_take_a_copy = pytest.mark.parametrize(
    ("take_copy", "refusals"),
    [
        pytest.param(
            lambda world: _correct(world, _pool(world) - 1), _COPIES_REFUSED, id="correction"
        ),
        pytest.param(lambda world: _adjust(world, -1), _COPIES_REFUSED, id="weekly adjustment"),
        pytest.param(
            lambda world: _change_finish(world, CardFinish.NONFOIL, CardFinish.FOIL),
            _FINISH_REFUSED,
            id="finish change",
        ),
    ],
)


def _refused(take_copy: Any, world: SimpleNamespace) -> tuple[str, str]:
    refused = _refusal(take_copy, world)
    return refused.code, refused.message


@_each_way_to_take_a_copy
def test_a_reopened_weeks_card_keeps_a_copy_for_every_week(take_copy: Any, refusals: Any) -> None:
    # With one copy left, the reopened Week 1 could take the locked Week 2's (AID-857).
    world = _world()
    _same_card_twice(world, week_two_locks=True)

    assert _refused(take_copy, world) == refusals[1]
    assert _pool(world) == 2

    _close(world, "b", 2)
    take_copy(world)
    assert _pool(world) == 1


@pytest.mark.parametrize("week_two_locks", [False, True], ids=["Week 2 open", "Week 2 locked"])
@_each_way_to_take_a_copy
def test_a_reset_result_leaves_a_reopened_weeks_copies_kept(
    take_copy: Any, refusals: Any, week_two_locks: bool
) -> None:
    # The reopening outlives the reset: the result entered again opens the week at once (AID-858).
    world = _world()
    _same_card_twice(world, week_two_locks=week_two_locks)
    _add_deck(world, 1)
    _reset_round_one(world)

    assert _refused(take_copy, world) == refusals[1]
    assert _refusal(_save, world, "b", 2, 0, saved=1).code == "weekly_intake_not_open"

    _enter_win(world, world.round_one_match)
    _save(world, "b", 2, 0, saved=1)
    assert (_pool(world), _picks(world, "b", 3), _deck_copies(world)) == (1, [1], 1)


@_each_way_to_take_a_copy
def test_a_reset_result_leaves_only_a_reopened_weeks_spare_copies_free(
    take_copy: Any, refusals: Any
) -> None:
    # Weeks 1 and 2 need two of the three copies (AID-859).
    world = _world()
    _same_card_twice(world, week_two_locks=True)
    _correct(world, 3)
    _reset_round_one(world)

    take_copy(world)

    assert _pool(world) == 2
    assert _refused(take_copy, world) == refusals[1]


@pytest.mark.parametrize("week_two_locks", [False, True], ids=["Week 2 open", "Week 2 locked"])
@_each_way_to_take_a_copy
def test_closing_a_reopened_week_frees_its_copies_while_its_result_is_reset(
    take_copy: Any, refusals: Any, week_two_locks: bool
) -> None:
    world = _world()
    _same_card_twice(world, week_two_locks=week_two_locks)
    _reset_round_one(world)

    _close(world, "b", 2)
    take_copy(world)

    assert _pool(world) == 1


@_each_way_to_take_a_copy
def test_a_card_only_a_locked_week_lists_can_change_while_another_week_is_reopened(
    take_copy: Any, refusals: Any
) -> None:
    world = _world()
    _save_in_round_one(world, {CardFinish.FOIL: 1})
    _enter_win(world, world.next_match)
    _save(world, "b", 3, 1)
    _lock_week_two(world)
    _reopen(world, "b", 2)

    take_copy(world)

    assert _pool(world) == 0


@_each_way_to_take_a_copy
def test_a_week_open_by_the_season_keeps_only_its_own_copies(take_copy: Any, refusals: Any) -> None:
    world = _world()
    _save_in_round_one(world, {CardFinish.NONFOIL: 1})
    _enter_win(world, world.next_match)
    _save(world, "b", 3, 1)

    take_copy(world)

    assert _pool(world) == 1
    assert _refused(take_copy, world) == refusals[0]


@_each_way_to_take_a_copy
def test_the_open_weeks_refuse_first_beside_a_reopened_week(take_copy: Any, refusals: Any) -> None:
    # Both weeks are open and need both copies, so the player can change either one.
    world = _world()
    _same_card_twice(world, week_two_locks=False)

    assert _refused(take_copy, world) == refusals[0]


def _missing(*cards: str) -> str:
    return (
        f"This player's pool has fewer copies than their saved Weekly Adds: {'; '.join(cards)}. "
        "Put the copies back in Card pool corrections, or have the player change the finish back, "
        "then reopen the week."
    )


@pytest.mark.parametrize("later_week", [None, "open", "locked"])
@pytest.mark.parametrize(
    ("take_copy", "put_back"),
    [
        (lambda world: _correct(world, 0), lambda world: _correct(world, _pool(world) + 1)),
        (
            lambda world: _change_finish(world, CardFinish.NONFOIL, CardFinish.FOIL),
            lambda world: _change_finish(world, CardFinish.FOIL, CardFinish.NONFOIL),
        ),
    ],
    ids=["correction", "finish change"],
)
def test_a_week_reopens_only_while_the_pool_still_has_its_picks(
    take_copy: Any, put_back: Any, later_week: str | None
) -> None:
    # Open again without the copy, Week 1 could take Week 2's out of the pool (AID-856).
    world = _world()
    assert _save_weekly_add(world, "b", 2, _IN_ROUND_ONE) is None
    take_copy(world)
    if later_week is not None:
        _enter_win(world, world.next_match)
        _save(world, "b", 3, 1)
        _add_deck(world, 1)
    if later_week == "locked":
        _lock_week_two(world)
    weeks = _weeks(world, "b")
    assert 2 in weeks[1]

    refused = _refusal(_reopen, world, "b", 2)

    assert (refused.status_code, refused.code, refused.message) == (
        422,
        "weekly_add_picks_not_in_pool",
        _missing("Test Card (TST 42, nonfoil) is missing 1"),
    )
    assert _weeks(world, "b") == weeks
    assert (_list(world).reopenings, _audits(world), _notices(world)) == ((), [], [])

    put_back(world)
    _reopen(world, "b", 2)
    # The old pick can go now, and takes only its own copy.
    _save(world, "b", 2, 0, saved=1)

    if later_week is None:
        assert _pool(world) == 0
        return
    assert (_pool(world), _picks(world, "b", 3), _deck_copies(world)) == (1, [1], 1)
    if later_week == "locked":
        _reopen(world, "b", 3)
    _save(world, "b", 3, 2, saved=1)
    assert (_pool(world), _picks(world, "b", 3)) == (2, [2])


def test_the_refusal_names_every_card_with_its_missing_copies() -> None:
    world = _world()
    _save_in_round_one(world, {CardFinish.NONFOIL: 3, CardFinish.FOIL: 1})
    _correct(world, 1)
    _correct(world, 0, CardFinish.FOIL)

    assert _refusal(_reopen, world, "b", 2).message == _missing(
        "Test Card (TST 42, foil) is missing 1", "Test Card (TST 42, nonfoil) is missing 2"
    )


def test_a_pick_missing_from_another_week_keeps_no_other_week_closed() -> None:
    world = _world()
    _save_in_round_one(world, {CardFinish.FOIL: 1})
    _enter_win(world, world.next_match)
    _save(world, "b", 3, 1)
    _lock_week_two(world)
    _correct(world, 0)

    # Week 2's nonfoil is gone; Week 1's own foil is still in the pool.
    assert [row.week_number for row in _reopen(world, "b", 2).reopenings] == [2]


# A week that opens again by itself, or an open week beside a locked one, after a card was
# corrected: its save takes no copy another week's picks need (#877).


def _move_match(world: SimpleNamespace, match: SeasonMatch) -> None:
    match.agreed_match_date = date(2026, 6, 27)


def _cancel_match(world: SimpleNamespace, match: SeasonMatch) -> None:
    match.status = SeasonMatchStatus.CANCELLED


def _lock_and_unlock_week_two(
    world: SimpleNamespace, while_locked: Any, unlock: Any = _move_match
) -> None:
    """Runs while_locked with B's Week 2 (stored week 3) locked by their playoff match."""
    agreed: dict[str, Any] = (
        {"entered_winner": "b"} if unlock is _reset_match else {"agreed_on": date(2026, 6, 19)}
    )
    match = _add_match(world, ("b", "c"), 4, playoff=True, **agreed)
    assert 3 in _weeks(world, "b")[1]
    while_locked(world)
    unlock(world, match)
    world.db.session.commit()
    open_weeks, locked_weeks = _weeks(world, "b")
    assert (list(open_weeks), 2 in locked_weeks) == ([3], True)


def _save_both_weeks(world: SimpleNamespace, *, week_one: bool = True) -> None:
    """B's Week 2 lists one nonfoil copy, and so does their locked Week 1 if asked."""
    if week_one:
        _save_in_round_one(world, {CardFinish.NONFOIL: 1})
    _enter_win(world, world.next_match)
    _save(world, "b", 3, 1)


def _to_foil(world: SimpleNamespace) -> None:
    _change_finish(world, CardFinish.NONFOIL, CardFinish.FOIL)


def _to_nonfoil(world: SimpleNamespace) -> None:
    _change_finish(world, CardFinish.FOIL, CardFinish.NONFOIL)


def _everything(world: SimpleNamespace) -> list[list[Any]]:
    """Every stored value of the pools, the picks, the Vaults, the season decks and the audits."""
    return [
        list(world.db.session.execute(select(model.__table__).order_by(model.id)).all())
        for model in (
            SeasonCardPoolEntry,
            SeasonCardPoolWeeklyIntakeEntry,
            ProfileVaultEntry,
            SeasonDeck,
            SeasonDeckCard,
            AuditLog,
        )
    ]


def _refused_save(world: SimpleNamespace, picks: _Picks, *, saved: _Picks) -> str:
    """The text that refuses B's Week 2 save, which changes nothing."""
    before = _everything(world)
    refused = _refusal(_save_picks, world, "b", 3, picks, saved=saved)
    assert (refused.status_code, refused.code) == (422, "weekly_add_picks_not_in_pool")
    assert _everything(world) == before
    return refused.message


def _put_back_first(*cards: str) -> str:
    return (
        f"Your Season Pool has fewer copies of {' and '.join(cards)} than your Weekly Adds list. "
        "Ask the commissioner to put the missing copies back in Card pool corrections, then change "
        "or remove the pick."
    )


def _change_back_first(*cards: str) -> str:
    return (
        f"Your Season Pool now has copies of {' and '.join(cards)} in another finish. Change the "
        "finish back there, then change or remove the pick."
    )


_NONFOIL_CARD = "Test Card (TST 42, nonfoil)"


@pytest.mark.parametrize("week_one", [True, False], ids=["in both weeks", "in Week 2 only"])
@pytest.mark.parametrize(
    "take_copy",
    [lambda world: _correct(world, _pool(world) - 1), lambda world: _adjust(world, -1)],
    ids=["set quantity", "weekly adjustment"],
)
@pytest.mark.parametrize(
    "unlock",
    [_move_match, _cancel_match, _reset_match],
    ids=["agreed time moved", "match cancelled", "result reset"],
)
def test_an_unlocked_week_cannot_remove_a_pick_whose_copy_was_taken_out(
    unlock: Any, take_copy: Any, week_one: bool
) -> None:
    world = _world()
    _save_both_weeks(world, week_one=week_one)
    _add_deck(world, 1)
    _lock_and_unlock_week_two(world, take_copy, unlock)
    pick = {(world.card.id, CardFinish.NONFOIL): 1}

    assert _refused_save(world, {}, saved=pick) == _put_back_first(_NONFOIL_CARD)
    assert _pool(world) == int(week_one)

    # With the copy back, the same removal saves and leaves Week 1 its own.
    _correct(world, _pool(world) + 1)
    _save(world, "b", 3, 0, saved=1)
    assert (_pool(world), _picks(world, "b", 3)) == (int(week_one), [])
    assert (_picks(world, "b", 2), _deck_copies(world)) == (([1], 1) if week_one else ([], 0))


def test_an_open_week_cannot_take_the_copy_of_a_locked_week() -> None:
    # A correction leaves the open week's picks in the pool, not the locked week's too (#537).
    world = _world()
    _save_both_weeks(world)
    _correct(world, 1)

    refused = _refused_save(world, {}, saved={(world.card.id, CardFinish.NONFOIL): 1})

    assert refused == _put_back_first(_NONFOIL_CARD)


def test_a_pick_whose_only_copy_changed_finish_goes_once_the_finish_is_changed_back() -> None:
    world = _world()
    _save_both_weeks(world, week_one=False)
    _lock_and_unlock_week_two(world, _to_foil)
    pick = {(world.card.id, CardFinish.NONFOIL): 1}

    assert _refused_save(world, {}, saved=pick) == _change_back_first(_NONFOIL_CARD)
    # Moved to the finish the copy has now, the pick would still need a nonfoil one to give up.
    foil_pick = {(world.card.id, CardFinish.FOIL): 1}
    assert _refused_save(world, foil_pick, saved=pick) == _change_back_first(_NONFOIL_CARD)

    _to_nonfoil(world)
    _save(world, "b", 3, 0, saved=1)
    assert (_pool(world), _picks(world, "b", 3)) == (0, [])


def test_a_finish_change_alone_leaves_a_pick_the_copy_of_its_own_finish() -> None:
    world = _world()
    _save_both_weeks(world)
    _lock_and_unlock_week_two(world, _to_foil)

    _save(world, "b", 3, 0, saved=1)

    # Week 1 keeps the copy that is foil now.
    assert _pool_by_finish(world) == {CardFinish.FOIL: 1}


def test_a_card_added_by_mistake_goes_again_beside_a_locked_weeks_changed_finish() -> None:
    world = _world()
    _save_in_round_one(world, {CardFinish.NONFOIL: 1})
    _enter_win(world, world.next_match)
    _to_foil(world)

    _save(world, "b", 3, 1)
    _save(world, "b", 3, 0, saved=1)

    assert _pool_by_finish(world) == {CardFinish.FOIL: 1}


def test_the_rest_of_a_week_saves_while_one_pick_has_no_copy() -> None:
    world = _world()
    other, third = (_new_card(world, number) for number in ("43", "44"))
    short = (world.card.id, CardFinish.NONFOIL)
    saved = {short: 1, (other.id, CardFinish.NONFOIL): 3}
    _enter_win(world, world.next_match)
    _save_picks(world, "b", 3, saved)
    _lock_and_unlock_week_two(world, lambda world: _correct(world, 0))

    # One card lowered, one moved to foil and one added.
    changed = {
        short: 1,
        (other.id, CardFinish.NONFOIL): 1,
        (other.id, CardFinish.FOIL): 1,
        (third.id, CardFinish.NONFOIL): 1,
    }
    _save_picks(world, "b", 3, changed, saved=saved)
    assert _pool(world) == 0
    assert sorted(_picks(world, "b", 3)) == [1, 1, 1, 1]
    # Another copy of the short card can be added too.
    _save_picks(world, "b", 3, changed | {short: 2}, saved=changed)
    assert _pool(world) == 1


def test_a_pick_moved_to_another_finish_still_needs_the_missing_copy_to_go() -> None:
    # The move keeps the printing's copies, so it saves; the pick can't leave by way of it.
    world = _world()
    _save_both_weeks(world)
    _lock_and_unlock_week_two(world, lambda world: _correct(world, 1))
    nonfoil, foil = (
        {(world.card.id, finish): 1} for finish in (CardFinish.NONFOIL, CardFinish.FOIL)
    )

    _save_picks(world, "b", 3, foil, saved=nonfoil)

    assert _pool_by_finish(world) == {CardFinish.FOIL: 1}
    # It is Week 1's nonfoil copy that is missing.
    assert _refused_save(world, {}, saved=foil) == _put_back_first(_NONFOIL_CARD)


def test_one_refusal_names_every_card_with_its_way_out() -> None:
    world = _world()
    cards = [_new_card(world, number) for number in ("43", "44")]
    saved = {(card.id, CardFinish.NONFOIL): 1 for card in (world.card, *cards)}
    _enter_win(world, world.next_match)
    _save_picks(world, "b", 3, saved)

    def take_copies(world: SimpleNamespace) -> None:
        _to_foil(world)
        for card in cards:
            _correct(world, 0, card=card)

    _lock_and_unlock_week_two(world, take_copies)

    assert _refused_save(world, {}, saved=saved) == " ".join(
        (
            _put_back_first("Card 43 (TST 43, nonfoil)", "Card 44 (TST 44, nonfoil)"),
            _change_back_first(_NONFOIL_CARD),
        )
    )


@pytest.mark.parametrize("service", [_reopen, _close, _list], ids=["reopen", "close", "list"])
@pytest.mark.parametrize(
    ("by", "roles", "owner", "refusal"),
    [
        ("a", (), "b", CardPoolForbiddenError),  # a player
        ("b", (), "b", CardPoolForbiddenError),  # the player themself
        ("stranger", (), "b", CardPoolNotFoundError),  # who may run another season
        ("c", (), "c", CardPoolForbiddenError),  # a commissioner's own week
        ("boss", (), "c", CardPoolForbiddenError),  # another commissioner's week
        ("boss", (), "stranger", CardPoolNotFoundError),
        ("boss", (), "b", None),
        ("c", _ADMIN, "c", None),
        ("stranger", _ADMIN, "c", None),
    ],
)
def test_only_the_seasons_commissioners_and_admins_reopen_and_close(
    service: Any,
    by: str,
    roles: tuple[GlobalRole, ...],
    owner: str,
    refusal: type[CardPoolServiceError] | None,
) -> None:
    world = _world()
    if service is _close and owner != "stranger":
        _reopen(world, owner, 2, by="stranger", roles=_ADMIN)
    week = () if service is _list else (2,)
    before = len(_audits(world))

    if refusal is not None:
        assert type(_refusal(service, world, owner, *week, by=by, roles=roles)) is refusal
        assert len(_audits(world)) == before
        return
    service(world, owner, *week, by=by, roles=roles)


def test_the_season_list_names_every_reopened_week_oldest_first() -> None:
    world = _world()
    earlier = datetime(2026, 6, 18, 9, 0, tzinfo=UTC)
    _reopen(world, "c", 1, by="stranger", roles=_ADMIN)
    _reopen(world, "a", 2, now=earlier)

    everyone = _list(world)

    assert [
        (row.owner.id, row.week_number, row.reopened_at.replace(tzinfo=UTC))
        for row in everyone.reopenings
    ] == [(world.players["a"], 2, earlier), (world.players["c"], 1, _NOW)]
    assert everyone.locked_weeks == ()
    # With a player, their locked weeks too.
    assert _list(world, "a").reopenings == everyone.reopenings
    assert _list(world, "a").locked_weeks == (1, 3)
    # A player may not ask who has what reopened.
    assert type(_refusal(_list, world, by="a")) is CardPoolForbiddenError


def test_the_player_hears_of_the_reopening_and_the_closing_and_both_are_audited() -> None:
    world = _world()

    _reopen(world, "b", 2)
    _close(world, "b", 2)
    _reopen(world, "b", 1)

    assert [
        (notice.user_id, notice.actor_user_id, notice.season_id, notice.type)
        for notice in _notices(world)
    ] == [
        (
            world.players["b"],
            world.players["boss"],
            world.season.id,
            NotificationType.WEEKLY_ADD_REOPENED,
        )
    ] * 3
    assert {(notice.title, notice.body) for notice in _notices(world)} == {
        (
            "Weekly Add reopened",
            "Your Week 1 Weekly Add is open again, until the commissioner closes it.",
        ),
        (
            "Weekly Add closed",
            "Your Week 1 Weekly Add is closed again. The cards you saved stay in your Season Pool.",
        ),
        (
            "Weekly Add reopened",
            "Your Pre-Week 1 Weekly Add is open again, until the commissioner closes it.",
        ),
    }
    assert Counter(notice.metadata_json["week_number"] for notice in _notices(world)) == {
        1: 1,
        2: 2,
    }
    assert [
        (audit.action, audit.actor_user_id, audit.season_id, audit.metadata_json)
        for audit in _audits(world)
    ] == [
        (
            f"card_pool.weekly_add_{event}",
            world.players["boss"],
            world.season.id,
            {"owner_user_id": str(world.players["b"]), "week_number": week_number},
        )
        for event, week_number in (("reopen", 2), ("close", 2), ("reopen", 1))
    ]


def test_closing_a_week_that_stays_open_anyway_tells_the_player_nothing() -> None:
    world = _world()
    _reopen(world, "b", 2)
    # The match that locked it was cancelled meanwhile.
    world.db.session.execute(
        update(SeasonMatch)
        .where(SeasonMatch.id == world.next_match.id)
        .values(status=SeasonMatchStatus.CANCELLED)
    )
    world.db.session.commit()

    closed = _close(world, "b", 2)

    assert closed.reopenings == ()
    assert 2 not in closed.locked_weeks
    assert _save_weekly_add(world, "b", 2, _NOW) is None
    assert [notice.title for notice in _notices(world)] == ["Weekly Add reopened"]
    assert [audit.action for audit in _audits(world)] == [
        "card_pool.weekly_add_reopen",
        "card_pool.weekly_add_close",
    ]


def test_the_weeks_read_their_reopenings_in_one_statement() -> None:
    # One more statement than before #871, however many weeks are reopened.
    def statements(world: SimpleNamespace) -> int:
        season_id, owner_id = world.season.id, world.players["b"]
        count, _ = _count(
            world.db,
            lambda: vault_services._load_player_rounds(
                world.db, season_id=season_id, owner_user_id=owner_id
            ),
        )
        return count

    none, both = _world(), _world()
    for week_number in (1, 2):
        _reopen(both, "b", week_number)

    assert (statements(none), statements(both)) == (2, 2)


def test_the_routes_list_reopen_and_close_a_week(monkeypatch: pytest.MonkeyPatch) -> None:
    world = _world()
    monkeypatch.setattr(vault_services, "utc_now", lambda: _NOW)
    boss = _season_manager_context(
        "commissioner", user=world.db.session.get(User, world.players["boss"])
    )
    app.dependency_overrides[get_db_session] = lambda: world.db
    app.dependency_overrides[require_verified_user] = lambda: boss
    url = f"/api/v1/seasons/{world.season.id}/card-pool/weekly-reopenings"
    owner_id = str(world.players["b"])
    week_two = {"owner_user_id": owner_id, "week_number": 2}

    async def requests() -> list[httpx.Response]:
        # SQLite stays in one thread, so no TestClient, which runs the app in another.
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            return [
                await client.get(url, params={"owner_user_id": owner_id}),
                await client.post(url, json=week_two),
                await client.post(url, json=week_two),
                await client.get(url),
                await client.delete(f"{url}/{owner_id}/2"),
                await client.post(url, json={**week_two, "week_number": 0}),
            ]

    before, reopened, again, listed, closed, no_such_week = asyncio.run(requests())

    assert (before.status_code, before.json()) == (
        200,
        {
            "weekly_reopenings": {
                "season_id": str(world.season.id),
                "reopenings": [],
                "locked_weeks": [1, 2],
            }
        },
    )
    assert reopened.status_code == 200
    [row] = reopened.json()["weekly_reopenings"]["reopenings"]
    assert (row["owner"], row["week_number"]) == (
        {"id": owner_id, "username": "b", "display_name": "Player"},
        2,
    )
    assert row["reopened_at"].startswith("2026-06-20T16:00:00")
    assert reopened.json()["weekly_reopenings"]["locked_weeks"] == [1]
    assert (again.status_code, again.json()["error"]["code"]) == (422, "weekly_add_already_open")
    assert len(listed.json()["weekly_reopenings"]["reopenings"]) == 1
    assert listed.json()["weekly_reopenings"]["locked_weeks"] == []
    assert closed.json() == before.json()
    assert no_such_week.status_code == 422


def test_the_routes_need_the_permission_to_change_season_pools() -> None:
    app.dependency_overrides[get_db_session] = lambda: None
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_vault.read",)
    )
    client = TestClient(app)
    url = f"/api/v1/seasons/{uuid.uuid4()}/card-pool/weekly-reopenings"

    answers = [
        client.get(url),
        client.post(url, json={"owner_user_id": str(uuid.uuid4()), "week_number": 2}),
        client.delete(f"{url}/{uuid.uuid4()}/2"),
    ]

    assert [answer.status_code for answer in answers] == [403, 403, 403]


@pytest.mark.parametrize("manager", list(SEASON_MANAGERS))
def test_the_routes_need_the_season_settings_key(
    manager: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Every player holds season_vault.write, so the routes check season_settings.write (#902).
    world = _world()
    monkeypatch.setattr(vault_services, "utc_now", lambda: _NOW)
    boss = _season_manager_context(manager, user=world.db.session.get(User, world.players["boss"]))
    app.dependency_overrides[get_db_session] = lambda: world.db
    app.dependency_overrides[require_verified_user] = lambda: boss
    url = f"/api/v1/seasons/{world.season.id}/card-pool/weekly-reopenings"
    owner_id = str(world.players["b"])

    async def requests() -> list[httpx.Response]:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            return [
                await client.get(url),
                await client.post(url, json={"owner_user_id": owner_id, "week_number": 2}),
                await client.delete(f"{url}/{owner_id}/2"),
            ]

    answers = asyncio.run(requests())

    if SEASON_MANAGERS[manager][2]:
        assert [answer.status_code for answer in answers] == [200, 200, 200]
    else:
        assert [(answer.status_code, answer.json()["error"]["code"]) for answer in answers] == [
            (403, "permission_required")
        ] * 3
        assert world.db.session.scalars(select(SeasonWeeklyAddReopening)).all() == []
        assert (_notices(world), _audits(world)) == ([], [])
