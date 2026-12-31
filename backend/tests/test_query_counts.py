"""Lists and saves that run the same statements for one item or five (#551).

The Weekly Add's owner lock is a PostgreSQL statement; tests/integration/test_postgres_query_counts.py
counts it there.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy import delete, event, select
from sqlalchemy.orm import Session

from app.core.security import utc_now
from app.modules.admin import services as admin_services
from app.modules.audit.models import AuditLog
from app.modules.auth import rbac
from app.modules.auth.models import ModulePermission, Role, RolePermission, UserRole
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.models import SeasonDeckCard
from app.modules.profile import services as profile_services
from app.modules.seasons.models import (
    SeasonMatch,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
)
from app.modules.users.models import User
from app.modules.vault import models as vault_models
from app.modules.vault import profile_vault
from app.modules.vault import services as vault_services
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _create_cancel_cleanup_sqlite_tables,
    _season,
)
from tests.test_admin_rbac_api import _search_user, _sqlite_admin_db
from tests.test_profile_services import (
    _pool_card,
    _season_progress_world,
    _store_rows,
    _world_bye,
    _world_match,
    _world_result,
)


class _WritingSession(SQLiteSeasonSession):
    """Stores what a service adds, so its later reads see the rows as they would on PostgreSQL."""

    def __init__(self, session: Session) -> None:
        super().__init__(session)
        # As the app's sessions: no re-read of each row after the commit.
        session.expire_on_commit = False

    def add(self, value: object) -> None:
        self.session.add(value)

    async def flush(self) -> None:
        self.session.flush()


@contextmanager
def _statements(db: SQLiteSeasonSession) -> Iterator[list[str]]:
    """The SQL the block runs."""
    ran: list[str] = []

    def record(_connection: Any, _cursor: Any, statement: str, *_: Any) -> None:
        ran.append(statement)

    bind = db.session.get_bind()
    event.listen(bind, "before_cursor_execute", record)
    try:
        yield ran
    finally:
        event.remove(bind, "before_cursor_execute", record)


def _count(db: SQLiteSeasonSession, call: Callable[[], Awaitable[Any]]) -> tuple[int, Any]:
    async def run() -> Any:
        return await call()

    with _statements(db) as ran:
        result = asyncio.run(run())
    return len(ran), result


# Admin member list.


def _admin_db(member_count: int) -> SQLiteSeasonSession:
    """Members who each hold a role of their own, which grants a permission of its own."""
    rows: list[object] = []
    grants: list[object] = []
    for number in range(member_count):
        user = _search_user(f"member_{number}", f"Member {number}")
        role = Role(id=uuid.uuid4(), slug=f"role_{number}", display_name=f"Role {number}")
        permission = ModulePermission(
            id=uuid.uuid4(), permission_key=f"module.{number}", description="Test"
        )
        rows += [user, role, permission]
        grants += [
            UserRole(id=uuid.uuid4(), user_id=user.id, role_id=role.id),
            RolePermission(id=uuid.uuid4(), role_id=role.id, permission_id=permission.id),
        ]
    return _store_admin_rows(rows, grants)


def _store_admin_rows(rows: list[object], grants: list[object]) -> SQLiteSeasonSession:
    db = _sqlite_admin_db((User, Role, UserRole, ModulePermission, RolePermission), rows)
    db.session.add_all(grants)
    db.session.commit()
    return db


def _list_members(db: SQLiteSeasonSession) -> tuple[int, admin_services.AdminMemberPage]:
    return _count(db, lambda: admin_services.list_admin_members(db, query=None, limit=25, offset=0))


def test_the_admin_member_list_runs_the_same_statements_for_one_member_or_five() -> None:
    one_statements, _ = _list_members(_admin_db(1))
    five_statements, page = _list_members(_admin_db(5))

    assert [(view.roles, view.effective_permissions) for view in page.results] == [
        ((f"role_{number}",), (f"module.{number}",)) for number in range(5)
    ]
    assert one_statements == five_statements


# Weekly Add picks, open weeks and locked weeks.


def _cards(world: SimpleNamespace, count: int) -> list[CardPrinting]:
    """New cards of the season's main set, in the order a Weekly Add save takes them."""
    cards = [_pool_card(world.main_set, f"Pick {number}", f"9{number}") for number in range(count)]
    for number, card in enumerate(cards):
        card.id = uuid.UUID(int=(number + 1) << 96)
        card.finishes = ["nonfoil", "foil"]
    _store_rows(world, *cards)
    return cards


def _store_picks(
    world: SimpleNamespace, picks: dict[uuid.UUID, int], *, week_number: int = 1
) -> None:
    """The player's saved Weekly Add picks, with their Season Pool copies."""
    for card_id, quantity in picks.items():
        _store_rows(
            world,
            vault_models.SeasonCardPoolEntry(
                id=uuid.uuid4(),
                season_id=world.season.id,
                user_id=world.me.id,
                card_printing_id=card_id,
                finish=CardFinish.NONFOIL,
                quantity=quantity,
            ),
            vault_models.SeasonCardPoolWeeklyIntakeEntry(
                id=uuid.uuid4(),
                season_id=world.season.id,
                user_id=world.me.id,
                week_number=week_number,
                card_printing_id=card_id,
                finish=CardFinish.NONFOIL,
                quantity_delta=quantity,
                entry_type="player_add",
                created_by_user_id=world.me.id,
            ),
        )


def _picks_statements(pick_count: int) -> int:
    world = _season_progress_world()
    card_ids = [card.id for card in _cards(world, pick_count)]
    _store_picks(world, {card_id: 2 for card_id in card_ids})
    season_id, me_id = world.season.id, world.me.id

    statements, submission = _count(
        world.db,
        lambda: vault_services.get_weekly_submission(
            world.db, season_id=season_id, actor_user_id=me_id, week_number=1
        ),
    )

    assert {(item.card.id, item.set_record.id, item.quantity) for item in submission.items} == {
        (card_id, world.main_set.id, 2) for card_id in card_ids
    }
    return statements


def test_the_weekly_add_picks_load_in_the_same_statements_for_one_pick_or_five() -> None:
    assert _picks_statements(1) == _picks_statements(5)


def test_the_picked_cards_load_in_batches_postgres_can_take() -> None:
    world = _season_progress_world()

    def statements(id_count: int) -> int:
        ids = {uuid.UUID(int=number) for number in range(id_count)}
        return _count(
            world.db, lambda: vault_services._load_cards_and_sets(world.db, card_printing_ids=ids)
        )[0]

    assert [statements(count) for count in (0, 1, 30_000, 30_001)] == [0, 1, 1, 2]


def _allowance(
    world: SimpleNamespace, *, week_number: int, now: datetime
) -> tuple[int, vault_services.WeeklyIntakeAllowance]:
    season_id, me_id = world.season.id, world.me.id
    return _count(
        world.db,
        lambda: vault_services.get_weekly_intake_allowance(
            world.db,
            season_id=season_id,
            actor_user_id=me_id,
            week_number=week_number,
            now=now,
        ),
    )


def _play(world: SimpleNamespace, rounds: str) -> None:
    """The player's rounds from round 1 on: W a win, L a loss, B a bye."""
    matches = []
    for letter, week, opponent in zip(
        rounds, world.weeks, (world.ash, world.bree, world.cole, world.dana, world.ash)
    ):
        if letter == "B":
            _store_rows(world, _world_bye(world, week))
            continue
        match = _world_match(world, week, opponent)
        matches.append((match, world.me if letter == "W" else opponent))
    _store_rows(world, *(match for match, _ in matches))
    _store_rows(
        world,
        *(
            _world_result(
                world, match, winner=winner, games=(2, 0) if winner is world.me else (0, 2)
            )
            for match, winner in matches
        ),
    )


def _catch_up_world(rounds: str) -> SimpleNamespace:
    world = _season_progress_world()
    world.season.catch_up = True
    _store_rows(world, world.season)
    _play(world, rounds)
    return world


def test_the_open_weeks_load_in_the_same_statements_for_one_week_or_five() -> None:
    # Catch-up keeps every week up to the current one open; Pre-Week 1 is the week asked for.
    one_statements, one = _allowance(
        _catch_up_world("W"), week_number=1, now=datetime(2026, 6, 15, 16, tzinfo=UTC)
    )
    five_statements, five = _allowance(
        _catch_up_world("WLBWL"), week_number=1, now=datetime(2026, 7, 13, 16, tzinfo=UTC)
    )

    assert [week.week_number for week in one.open_weeks] == [1, 2]
    assert [week.week_number for week in five.open_weeks] == [1, 2, 3, 4, 5, 6]
    assert one_statements == five_statements


def _locked_weeks_statements(rounds: str) -> int:
    world = _season_progress_world()
    _play(world, rounds)
    [card] = _cards(world, 1)
    for week_number in range(1, len(rounds) + 1):
        _store_picks(world, {card.id: week_number}, week_number=week_number)

    statements, allowance = _allowance(
        world, week_number=len(rounds) + 1, now=datetime(2026, 7, 10, 16, tzinfo=UTC)
    )

    assert [(week.week_number, week.submitted_cards) for week in allowance.locked_weeks] == [
        (week_number, week_number) for week_number in range(1, len(rounds) + 1)
    ]
    return statements


def test_the_locked_weeks_load_in_the_same_statements_for_one_week_or_five() -> None:
    assert _locked_weeks_statements("W") == _locked_weeks_statements("WLWLW")


def test_every_open_week_reads_the_same_as_when_it_is_the_week_asked_for() -> None:
    # A win, a loss, a bye (the season cap cuts its pack short), a win and a loss, with picks in
    # three weeks: the list of weeks and each week's own allowance come from the same math.
    world = _catch_up_world("WLBWL")
    world.season.season_pack_count = 7
    _store_rows(world, world.season)
    [card] = _cards(world, 1)
    for week_number, quantity in ((1, 60), (2, 14), (4, 9)):
        _store_picks(world, {card.id: quantity}, week_number=week_number)
    now = datetime(2026, 7, 13, 16, tzinfo=UTC)

    allowances = {
        week_number: _allowance(world, week_number=week_number, now=now)[1]
        for week_number in range(1, 7)
    }

    assert [
        (week.allowance_cards, week.submitted_cards, week.bye_cards, week.season_limited)
        for week in allowances.values()
    ] == [
        (84, 60, 0, False),
        (14, 14, 0, False),
        (28, 0, 0, False),
        # The cap's 98 cards less the 78 the other weeks and the world's pool hold.
        (14, 9, 14, False),
        (14, 0, 0, False),
        (28, 0, 0, False),
    ]
    for allowance in allowances.values():
        assert [
            (week.week_number, week.eligible, week.submitted_cards) for week in allowance.open_weeks
        ] == [(number, week.eligible, week.submitted_cards) for number, week in allowances.items()]


# Vault save.


def _vault_save_statements(card_count: int) -> int:
    world = _season_progress_world()
    _create_cancel_cleanup_sqlite_tables(
        world.db.session, models=(vault_models.ProfileVaultEntry, AuditLog)
    )
    db = _WritingSession(world.db.session)
    card_ids = [card.id for card in _cards(world, card_count)]
    me_id = world.me.id

    statements, saved = _count(
        db,
        lambda: profile_vault.save_profile_vault(
            db,
            user_id=me_id,
            items=[
                profile_vault.ProfileVaultSaveItem(card_printing_id=card_id, personal_quantity=2)
                for card_id in card_ids
            ],
            vault_version=profile_vault.profile_vault_version([]),
        ),
    )

    assert [(item.card.id, item.set_record.id, item.total_quantity) for item in saved.items] == [
        (card_id, world.main_set.id, 2) for card_id in card_ids
    ]
    return statements


def test_a_vault_save_runs_the_same_statements_for_one_new_card_or_five() -> None:
    assert _vault_save_statements(1) == _vault_save_statements(5)


def _vault_emptying_deletes(card_count: int) -> int:
    """The DELETE statements a save runs that takes `card_count` cards out of the Vault."""
    world = _season_progress_world()
    _create_cancel_cleanup_sqlite_tables(
        world.db.session, models=(vault_models.ProfileVaultEntry, AuditLog)
    )
    db = _WritingSession(world.db.session)
    card_ids = [card.id for card in _cards(world, card_count)]
    me_id = world.me.id
    filled = asyncio.run(
        profile_vault.save_profile_vault(
            db,
            user_id=me_id,
            items=[
                profile_vault.ProfileVaultSaveItem(card_printing_id=card_id, personal_quantity=1)
                for card_id in card_ids
            ],
            vault_version=profile_vault.profile_vault_version([]),
        )
    )

    with _statements(db) as ran:
        emptied = asyncio.run(
            profile_vault.save_profile_vault(
                db, user_id=me_id, items=[], vault_version=filled.version
            )
        )

    # The rows are gone, and the emptied Vault reads back as the save answered.
    assert emptied.items == []
    assert world.db.session.scalars(select(vault_models.ProfileVaultEntry)).all() == []
    fresh = asyncio.run(profile_vault.get_profile_vault(db, user_id=me_id))
    assert (fresh.items, fresh.version) == ([], emptied.version)
    return sum(statement.lstrip().upper().startswith("DELETE") for statement in ran)


def test_a_vault_save_deletes_one_removed_card_or_five_in_the_same_statements() -> None:
    # One DELETE per removed row, each synced against every loaded row: 5,000 took 90 s (#918).
    assert _vault_emptying_deletes(1) == _vault_emptying_deletes(5)


# Profile league stats.


def _finalized_season(world: SimpleNamespace, name: str, *, won: bool, player_count: int) -> None:
    """Another finalized season the player was in, with one match, which they won or lost."""
    season = _season(
        world.main_set.id,
        world.me.id,
        name=name,
        regular_season_finalized_at=datetime(2026, 5, 1, tzinfo=UTC),
        season_start_date=date(2026, 1, 3),
    )
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
    )
    week = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 1, 3),
    )
    players = [world.me, world.ash, world.bree, world.cole, world.dana][:player_count]
    seats = [
        SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=player.id,
            role=SeasonParticipantRole.MEMBER,
            status=SeasonParticipantStatus.ACTIVE,
        )
        for player in players
    ]
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=week.id,
        is_bye=False,
        player_one_participant_id=seats[0].id,
        player_two_participant_id=seats[1].id,
        player_one_user_id=world.me.id,
        player_two_user_id=world.ash.id,
    )
    result = _world_result(
        world, match, winner=world.me if won else world.ash, games=(2, 0) if won else (0, 2)
    )
    result.season_id = season.id
    _store_rows(world, season)
    _store_rows(world, schedule, *seats)
    _store_rows(world, week)
    _store_rows(world, match)
    _store_rows(world, result)


def _league_stats(
    *seasons: tuple[bool, int],
) -> tuple[int, profile_services.LeagueStatsSummary]:
    """The stats of these finalized seasons, each whether its match was won and its players."""
    world = _season_progress_world()
    for number, (won, player_count) in enumerate(seasons):
        _finalized_season(world, f"Season {number}", won=won, player_count=player_count)
    me_id = world.me.id
    return _count(
        world.db,
        lambda: profile_services._build_league_stats(
            cast(profile_services.ProfileDbSession, world.db), user_id=me_id
        ),
    )


def test_the_league_stats_load_in_the_same_statements_for_one_season_or_five() -> None:
    one_statements, one = _league_stats((True, 3))
    five_statements, five = _league_stats((False, 2), (True, 4), (False, 5), (True, 3), (False, 4))

    assert (one.career_wins, one.career_losses, one.best_regular_season_finish) == (
        1,
        0,
        "1st of 3",
    )
    # Each season's own table: 1st of 3 beats 1st of 4, and the losses are 2nd or lower.
    assert (five.career_wins, five.career_losses, five.most_wins_in_a_season) == (2, 3, 1)
    assert (five.best_regular_season_finish, five.longest_win_streak) == ("1st of 3", 1)
    assert one_statements == five_statements


# Weekly Add save.


def _save_world(rounds: str = "") -> SimpleNamespace:
    world = _season_progress_world()
    _create_cancel_cleanup_sqlite_tables(
        world.db.session, models=(vault_models.ProfileVaultEntry, AuditLog, SeasonDeckCard)
    )
    world.db = _WritingSession(world.db.session)
    _play(world, rounds)
    return world


def _save_picks(
    world: SimpleNamespace,
    picks: dict[uuid.UUID, int],
    *,
    saved: dict[uuid.UUID, int] | None = None,
    week_number: int = 1,
    finish: CardFinish = CardFinish.NONFOIL,
) -> str:
    """Saves the week's picks, in this finish, over the saved nonfoil ones; returns the refusal's
    code, or "saved"."""
    season_id, me_id = world.season.id, world.me.id
    try:
        asyncio.run(
            vault_services.upsert_weekly_submission(
                world.db,
                season_id=season_id,
                actor_user_id=me_id,
                week_number=week_number,
                items=[
                    {
                        "card_printing_id": card_id,
                        "finish": finish,
                        "quantity": quantity,
                    }
                    for card_id, quantity in picks.items()
                ],
                version=vault_services.weekly_submission_version(
                    {
                        (card_id, CardFinish.NONFOIL): quantity
                        for card_id, quantity in (saved or {}).items()
                    }
                ),
                now=datetime(2026, 6, 8, 16, tzinfo=UTC),
            )
        )
    except vault_services.CardPoolValidationError as error:
        return error.code
    return "saved"


def _reads_the_allowance(sql: str) -> bool:
    """A read of the week's or season's total, or of the results and byes that earn packs."""
    week_total = (
        "sum(season_card_pool_weekly_intake_entries.quantity_delta)" in sql
        and "season_card_pool_weekly_intake_entries.finish" not in sql
    )
    season_total = "sum(season_card_pool_entries.quantity)" in sql and "JOIN card_printings" in sql
    return week_total or season_total or "FROM season_match" in sql


def _reads_the_saved_picks_or_the_pool(sql: str) -> bool:
    """A read of the owner's picks or pool rows, but for the row each change writes."""
    return sql.startswith("SELECT season_card_pool") and "card_printing_id = ?" not in sql


@pytest.mark.parametrize("change", ["additions", "removals", "refused removals"])
def test_a_weekly_add_save_locks_and_reads_the_same_for_one_change_or_five(
    change: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lock_owner_intake = vault_services._lock_owner_intake
    locks: list[uuid.UUID] = []

    async def counted_lock(db: Any, *, season_id: uuid.UUID, owner_user_id: uuid.UUID) -> None:
        locks.append(owner_user_id)
        await lock_owner_intake(db, season_id=season_id, owner_user_id=owner_user_id)

    monkeypatch.setattr(vault_services, "_lock_owner_intake", counted_lock)
    counts = []
    for card_count in (1, 5):
        # Week 1, open since the round 1 loss: two packs, so its results and byes are read too.
        world = _save_world("L")
        picks = {card.id: 2 for card in _cards(world, card_count)}
        saved: dict[uuid.UUID, int] = {}
        if change != "additions":
            _store_picks(world, picks, week_number=2)
            picks, saved = {}, picks
        if change == "refused removals":
            world.db.session.execute(delete(vault_models.SeasonCardPoolEntry))
            world.db.session.commit()
        locks.clear()

        with _statements(world.db) as ran:
            outcome = _save_picks(world, picks, saved=saved, week_number=2)

        if change == "refused removals":
            # It writes nothing, so every statement counts, the refused cards' names too.
            assert outcome == "weekly_add_picks_not_in_pool"
            counts.append([len(locks), len(ran)])
            continue
        assert outcome == "saved"
        counts.append(
            [
                len(locks),
                sum(_reads_the_allowance(sql) for sql in ran),
                sum(_reads_the_saved_picks_or_the_pool(sql) for sql in ran),
            ]
        )
    assert counts[0] == counts[1]


def _pool(world: SimpleNamespace) -> dict[uuid.UUID, int]:
    entry = vault_models.SeasonCardPoolEntry
    rows = world.db.session.execute(
        select(entry.card_printing_id, entry.quantity).where(entry.user_id == world.me.id)
    )
    return {card_id: quantity for card_id, quantity in rows}


_WEEK = "weekly_intake_allowance_exceeded"
_SEASON = "season_card_limit_exceeded"


@pytest.mark.parametrize(
    ("rounds", "packs", "saved", "picks", "outcome"),
    [
        # The commissioner lowered the week to 5 packs, 70 cards, after 84 were saved. Every save
        # below takes out more than it adds, and an addition still has to fit the 70.
        ("", (5, 15), (50, 34, 0), (33, 34, 3), "saved"),
        ("", (5, 15), (50, 34, 0), (34, 34, 3), _WEEK),
        # Taking cards out is fine while the week stays over it.
        ("", (5, 15), (50, 34, 0), (48, 34, 0), "saved"),
        # The season holds 88 cards, 4 of them from outside this week, and now allows 84.
        ("", (6, 6), (50, 34, 0), (40, 34, 6), "saved"),
        ("", (6, 6), (50, 34, 0), (40, 34, 7), _SEASON),
        # A full week swaps card for card, and no further.
        ("", (6, 15), (50, 34, 0), (49, 34, 1), "saved"),
        ("", (6, 15), (50, 34, 0), (49, 34, 2), _WEEK),
        # The season allows 14 cards, so 10 are left for the bye week's pack: its own cards don't
        # shrink it as they go out and in.
        ("B", (1, 1), (6, 4, 0), (3, 4, 3), "saved"),
        ("B", (1, 1), (6, 4, 0), (3, 4, 4), _SEASON),
        ("B", (1, 1), (6, 4, 0), (3, 5, 2), "saved"),
        ("B", (1, 1), (6, 4, 0), (3, 5, 3), _SEASON),
        # A loss's two packs, 28 cards.
        ("L", (1, 15), (20, 8, 0), (18, 9, 1), "saved"),
        ("L", (1, 15), (20, 8, 0), (18, 9, 2), _WEEK),
        # Each fits alone; the second doesn't after the first.
        ("", (1, 15), (0, 0, 0), (0, 10, 4), "saved"),
        ("", (1, 15), (0, 0, 0), (0, 10, 5), _WEEK),
    ],
)
def test_an_addition_is_checked_against_the_totals_the_saves_earlier_changes_left(
    rounds: str,
    packs: tuple[int, int],
    saved: tuple[int, ...],
    picks: tuple[int, ...],
    outcome: str,
) -> None:
    world = _save_world(rounds)
    card_ids = [card.id for card in _cards(world, 3)]
    week_number = 2 if rounds else 1
    saved_picks = {card_id: count for card_id, count in zip(card_ids, saved) if count}
    _store_picks(world, saved_picks, week_number=week_number)
    world.season.initial_pack_count, world.season.season_pack_count = packs
    _store_rows(world, world.season)
    pool_before = _pool(world)

    assert (
        _save_picks(
            world,
            dict(zip(card_ids, picks)),
            saved=saved_picks,
            week_number=week_number,
        )
        == outcome
    )

    changed = {card_id: count for card_id, count in zip(card_ids, picks) if count}
    unchanged = {
        card_id: count for card_id, count in pool_before.items() if card_id not in card_ids
    }
    assert _pool(world) == (pool_before if outcome != "saved" else {**unchanged, **changed})


@pytest.mark.parametrize("kind", ["main set", "second set", "foil", "basic land", "outside set"])
def test_the_totals_carried_between_additions_are_the_ones_read_again(
    kind: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The season's total leaves out cards outside its sets, and those can't be added."""
    world = _save_world()
    first, second = _cards(world, 2)
    if kind in ("second set", "outside set"):
        set_code = "sst" if kind == "second set" else "ost"
        first.set_id = world.db.session.scalar(
            select(ScryfallSet.id).where(ScryfallSet.code == set_code)
        )
    if kind == "basic land":
        first.type_line = "Basic Land — Island"
    _store_rows(world, first)
    record = vault_services._record_weekly_intake_for_owner
    carried: list[tuple[int, int]] = []
    read_again: list[tuple[int, int]] = []

    async def compared(db: Any, **kwargs: Any) -> vault_services.WeeklyIntakeResult:
        recorded = await record(db, **kwargs)
        fresh = await vault_services._weekly_intake_allowance_for_owner(
            db,
            season=kwargs["season"],
            owner_user_id=kwargs["owner_user_id"],
            week_number=kwargs["week_number"],
        )
        assert recorded.allowance is not None
        carried.append(
            (recorded.allowance.submitted_cards, recorded.allowance.season_submitted_cards)
        )
        read_again.append((fresh.submitted_cards, fresh.season_submitted_cards))
        return recorded

    monkeypatch.setattr(vault_services, "_record_weekly_intake_for_owner", compared)
    finish = CardFinish.FOIL if kind == "foil" else CardFinish.NONFOIL
    outcome = _save_picks(world, {first.id: 3, second.id: 4}, finish=finish)

    if kind == "outside set":
        assert (outcome, carried) == ("card_not_in_selected_set", [])
        return
    assert outcome == "saved"
    # The world's pool starts with 4 cards.
    assert carried == read_again == [(3, 7), (7, 11)]


@pytest.mark.parametrize(
    ("initial_packs", "outcome"),
    [
        (6, "saved"),
        # Taken out in one finish and added in the other, the 84 cards no longer fit.
        (5, _WEEK),
    ],
)
def test_a_full_weeks_picks_move_to_another_finish_only_while_they_fit(
    initial_packs: int, outcome: str
) -> None:
    world = _save_world()
    picks = {card.id: 42 for card in _cards(world, 2)}
    _store_picks(world, picks)
    world.season.initial_pack_count = initial_packs
    _store_rows(world, world.season)
    pool_before = _pool(world)

    assert _save_picks(world, picks, saved=picks, finish=CardFinish.FOIL) == outcome

    assert _pool(world) == pool_before
    entry = vault_models.SeasonCardPoolEntry
    finishes = world.db.session.scalars(
        select(entry.finish).where(entry.card_printing_id.in_(picks))
    )
    assert set(finishes) == {CardFinish.FOIL if outcome == "saved" else CardFinish.NONFOIL}


@pytest.mark.parametrize(
    ("changes", "outcome"),
    [
        # Removals go first, then additions, each in printing order; the first refusal is the one
        # reported.
        (("over", "unknown"), _WEEK),
        (("unknown", "over"), "card_printing_not_available"),
        (("over", "outside"), _WEEK),
        (("outside", "over"), "card_not_in_selected_set"),
        # The removal's card is no longer in the pool (#877).
        (("over", "gone"), "weekly_add_picks_not_in_pool"),
    ],
    ids=lambda value: "-".join(value) if isinstance(value, tuple) else None,
)
def test_a_weekly_add_save_with_two_refusals_reports_the_first(
    changes: tuple[str, str], outcome: str
) -> None:
    world = _save_world()
    first, second = _cards(world, 2)
    picks: dict[uuid.UUID, int] = {}
    saved: dict[uuid.UUID, int] = {}
    outside_set_id = world.db.session.scalar(
        select(ScryfallSet.id).where(ScryfallSet.code == "ost")
    )
    gone_id = second.id
    for card, change in zip((first, second), changes):
        if change == "gone":
            saved[card.id] = 1
            continue
        picks[card.id] = 85 if change == "over" else 1
        if change == "unknown":
            world.db.session.delete(card)
        elif change == "outside":
            card.set_id = outside_set_id
    world.db.session.commit()
    _store_picks(world, saved)
    if saved:
        world.db.session.execute(
            delete(vault_models.SeasonCardPoolEntry).where(
                vault_models.SeasonCardPoolEntry.card_printing_id == gone_id
            )
        )
    world.db.session.commit()
    pool_before = _pool(world)

    assert _save_picks(world, picks, saved=saved) == outcome
    assert _pool(world) == pool_before


# The batch load reads what the request check reads.


def test_the_admin_member_list_shows_the_roles_and_permissions_requests_are_checked_against() -> (
    None
):
    now = utc_now()

    def role(slug: str, *, deleted: bool = False) -> Role:
        return Role(
            id=uuid.uuid4(), slug=slug, display_name=slug, deleted_at=now if deleted else None
        )

    def grant(role: Role, permission: ModulePermission, *, revoked: bool = False) -> RolePermission:
        return RolePermission(
            id=uuid.uuid4(),
            role_id=role.id,
            permission_id=permission.id,
            revoked_at=now if revoked else None,
        )

    def hold(user: User, role: Role, *, revoked: bool = False) -> UserRole:
        return UserRole(
            id=uuid.uuid4(),
            user_id=user.id,
            role_id=role.id,
            revoked_at=now if revoked else None,
        )

    users = {
        name: _search_user(name, name)
        for name in ("both", "deleted_role", "none", "regranted", "revoked_role", "scorer")
    }
    scorer, editor, empty, gone = (
        role("scorer"),
        role("editor"),
        role("empty"),
        role("gone", deleted=True),
    )
    score, edit, publish, old = (
        ModulePermission(id=uuid.uuid4(), permission_key=key, description=key)
        for key in ("results.score", "cards.edit", "cards.publish", "cards.old")
    )
    db = _store_admin_rows(
        [*users.values(), scorer, editor, empty, gone, score, edit, publish, old],
        [
            grant(scorer, score),
            # Two roles grant one permission.
            grant(scorer, edit),
            grant(editor, edit),
            grant(editor, publish),
            grant(editor, old, revoked=True),
            grant(gone, old),
            hold(users["both"], scorer),
            hold(users["both"], editor),
            hold(users["both"], empty),
            hold(users["scorer"], scorer),
            hold(users["deleted_role"], gone),
            hold(users["revoked_role"], editor, revoked=True),
            # Taken away once and given again.
            hold(users["regranted"], scorer, revoked=True),
            hold(users["regranted"], scorer),
        ],
    )

    _, page = _list_members(db)

    listed = {view.user.username: (view.roles, view.effective_permissions) for view in page.results}
    checked = {}
    for name, user in users.items():
        state = asyncio.run(rbac.load_user_rbac_state(db, user_id=user.id))
        checked[name] = (state.roles, state.permissions)
    assert listed == checked
    assert listed == {
        "both": (("editor", "empty", "scorer"), ("cards.edit", "cards.publish", "results.score")),
        "deleted_role": ((), ()),
        "none": ((), ()),
        "regranted": (("scorer",), ("cards.edit", "results.score")),
        "revoked_role": ((), ()),
        "scorer": (("scorer",), ("cards.edit", "results.score")),
    }
