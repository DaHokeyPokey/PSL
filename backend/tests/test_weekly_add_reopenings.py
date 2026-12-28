"""A commissioner reopens a player's locked Weekly Add week, and closes it again (#871).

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
from app.modules.cards.models import CardFinish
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
    SeasonStatus,
)
from app.modules.users.models import User
from app.modules.vault import services as vault_services
from app.modules.vault.models import SeasonWeeklyAddReopening
from app.modules.vault.services import (
    CardPoolForbiddenError,
    CardPoolNotFoundError,
    CardPoolServiceError,
)
from tests.test_card_pool_api import (
    _add_match,
    _bye_world,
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


def _save(
    world: SimpleNamespace, player: str, week_number: int, quantity: int, *, saved: int = 0
) -> vault_services.WeeklySubmission:
    """Saves that many copies of the world's card as the week's picks, over the saved ones."""

    def items(count: int) -> dict[tuple[uuid.UUID, CardFinish], int]:
        return {(world.card.id, CardFinish.NONFOIL): count} if count else {}

    return asyncio.run(
        vault_services.upsert_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players[player],
            week_number=week_number,
            items=[
                {"card_printing_id": card_id, "finish": finish, "quantity": count}
                for (card_id, finish), count in items(quantity).items()
            ],
            version=vault_services.weekly_submission_version(items(saved)),
            now=_NOW,
        )
    )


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
    in_round_one = datetime(2026, 6, 9, 16, 0, tzinfo=UTC)

    still_open = _refusal(_reopen, world, "b", 2, now=in_round_one)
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


def _reset_round_one(world: SimpleNamespace) -> None:
    for model in (SeasonResultSubmission, SeasonMatchResult):
        world.db.session.execute(delete(model).where(model.match_id == world.round_one_match.id))
    world.db.session.commit()


def test_a_reopened_week_whose_result_is_reset_is_not_open_until_it_is_entered_again() -> None:
    world = _world()
    _reopen(world, "b", 2)
    _reset_round_one(world)

    assert _save_weekly_add(world, "b", 2, _NOW) == "weekly_intake_not_open"
    assert _weeks(world, "b") == ({}, [1])

    world.db.session.add_all(
        _result_rows(world.round_one_match, vault_services._ENTERED_RESULT[0], world.players["b"])
    )
    world.db.session.commit()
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
    copies = select(func.count(SeasonDeckCard.id))

    # Week 1 gives B's win its one pack of 14 cards, as before the lock.
    over = _refusal(_save, world, "b", 2, 15)
    saved = _save(world, "b", 2, 14)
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
        for _ in range(3)
    )
    world.db.session.commit()
    lowered = _save(world, "b", 2, 2, saved=14)

    assert over.code == "weekly_intake_allowance_exceeded"
    assert (saved.allowance.allowance_cards, saved.allowance.submitted_cards) == (14, 14)
    # The third copy left the deck with the pool's.
    assert [(change.kind, change.count) for change in lowered.deck_changes] == [("removed", 1)]
    assert world.db.session.scalar(copies) == 2
    # Results keep what they are.
    assert world.db.session.scalar(select(func.count(SeasonMatchResult.id))) == 1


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

    def set_quantity(quantity: int) -> None:
        asyncio.run(
            vault_services.update_card_pool_entry(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.players["boss"],
                owner_user_id=world.players["b"],
                card_printing_id=world.card.id,
                finish=CardFinish.NONFOIL,
                quantity=quantity,
                now=_NOW,
            )
        )

    _reopen(world, "b", 2)
    _save(world, "b", 2, 2)

    assert _refusal(set_quantity, 1).code == "card_pool_copies_in_open_weekly_add"
    _close(world, "b", 2)
    set_quantity(1)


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
    boss = _verified_context(user=world.db.session.get(User, world.players["boss"]))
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
