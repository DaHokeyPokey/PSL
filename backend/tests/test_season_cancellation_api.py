from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.modules.audit.models import AuditLog
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    Season,
    SeasonAdditionalSet,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.seasons.schemas import SeasonDetailResponse
from app.modules.users.models import User
from app.modules.vault.models import ProfileVaultEntry
from tests.support.season_api_fixtures import (
    SQLITE_CANCEL_MODELS,
    FakeSeasonSession,
    SQLiteSeasonSession,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
    _insert_sqlite_row,
    _season,
    _set_record,
    _sqlite_ids,
    _sqlite_scalar,
    _user,
    _uuid_sql,
    clear_dependency_overrides,  # noqa: F401
)

# Cancel re-syncs each affected player's Vault floor, so it needs the Vault table too.
_CANCEL_MODELS_WITH_VAULT = (*SQLITE_CANCEL_MODELS, ProfileVaultEntry)
# The season detail also reads these. Created apart, so the seeded rows need no users or cards.
_DETAIL_ONLY_MODELS = (User, ScryfallSet, CardPrinting, SeasonAdditionalSet)


def test_commissioner_cancel_upcoming_season_deletes_scheduled_season_and_releases_members(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    timestamp = datetime(2026, 6, 25, 13, 0, tzinfo=UTC)
    monkeypatch.setattr(season_shared, "utc_now", lambda: timestamp)

    actor_id = uuid.uuid4()
    target_season_id = uuid.uuid4()
    other_season_id = uuid.uuid4()
    target_participant_id = uuid.uuid4()
    other_participant_id = uuid.uuid4()
    target_schedule_id = uuid.uuid4()
    other_schedule_id = uuid.uuid4()
    target_round_id = uuid.uuid4()
    other_round_id = uuid.uuid4()
    target_match_id = uuid.uuid4()
    other_match_id = uuid.uuid4()
    target_bracket_id = uuid.uuid4()
    other_bracket_id = uuid.uuid4()
    target_deck_id = uuid.uuid4()
    other_deck_id = uuid.uuid4()
    target_audit_id = uuid.uuid4()
    other_audit_id = uuid.uuid4()

    # No result entry or Weekly Add: a season with either can't be canceled (#910).
    deleted_rows = {
        "seasons": target_season_id,
        "season_participants": target_participant_id,
        "season_invites": uuid.uuid4(),
        "notifications": uuid.uuid4(),
        "season_schedules": target_schedule_id,
        "season_schedule_participants": uuid.uuid4(),
        "season_schedule_rounds": target_round_id,
        "season_matches": target_match_id,
        "season_match_results": uuid.uuid4(),
        "season_playoff_brackets": target_bracket_id,
        "season_playoff_seeds": uuid.uuid4(),
        "season_playoff_matches": uuid.uuid4(),
        "season_decks": target_deck_id,
        "season_deck_cards": uuid.uuid4(),
        "season_card_pool_entries": uuid.uuid4(),
        "season_weekly_add_reopenings": uuid.uuid4(),
        "season_final_snapshots": uuid.uuid4(),
        "season_weekly_snapshots": uuid.uuid4(),
        "season_history_events": uuid.uuid4(),
    }
    remaining_rows = {
        "seasons": other_season_id,
        "season_participants": other_participant_id,
        "season_invites": uuid.uuid4(),
        "notifications": uuid.uuid4(),
        "season_schedules": other_schedule_id,
        "season_schedule_participants": uuid.uuid4(),
        "season_schedule_rounds": other_round_id,
        "season_matches": other_match_id,
        "season_result_submissions": uuid.uuid4(),
        "season_match_results": uuid.uuid4(),
        "season_playoff_brackets": other_bracket_id,
        "season_playoff_seeds": uuid.uuid4(),
        "season_playoff_matches": uuid.uuid4(),
        "season_decks": other_deck_id,
        "season_deck_cards": uuid.uuid4(),
        "season_card_pool_entries": uuid.uuid4(),
        "season_card_pool_weekly_intake_entries": uuid.uuid4(),
        "season_weekly_add_reopenings": uuid.uuid4(),
        "season_final_snapshots": uuid.uuid4(),
        "season_weekly_snapshots": uuid.uuid4(),
        "season_history_events": uuid.uuid4(),
    }

    engine = _cancel_cleanup_engine()
    with Session(engine) as sqlite_session:
        _create_cancel_cleanup_sqlite_tables(sqlite_session, _CANCEL_MODELS_WITH_VAULT)
        for season_id, name in (
            (target_season_id, "Target Season"),
            (other_season_id, "Other Season"),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "seasons",
                id=_uuid_sql(season_id),
                name=name,
                slug=name.lower().replace(" ", "-"),
                status=SeasonStatus.SCHEDULED.value,
                created_by_user_id=_uuid_sql(actor_id),
                season_start_date="2099-06-01",
                week_start_day=WeekDay.SATURDAY.value,
                business_timezone="America/New_York",
                season_end_date="2099-08-31",
                playoff_start_date="2099-09-07",
                playoff_end_date="2099-09-14",
                playoff_slots=4,
                participant_limit=8,
                include_commissioner_as_member=True,
                deck_minimum_size=40,
                initial_pack_count=6,
                season_pack_count=15,
                secondary_season_pack_count=0,
            )

        for participant_id, season_id in (
            (target_participant_id, target_season_id),
            (other_participant_id, other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_participants",
                id=_uuid_sql(participant_id),
                season_id=_uuid_sql(season_id),
                user_id=_uuid_sql(actor_id),
                role=SeasonParticipantRole.COMMISSIONER.value,
                status=SeasonParticipantStatus.ACTIVE.value,
                joined_via="commissioner_action",
            )

        for row_id, season_id in (
            (deleted_rows["season_invites"], target_season_id),
            (remaining_rows["season_invites"], other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_invites",
                id=_uuid_sql(row_id),
                season_id=_uuid_sql(season_id),
            )
        for row_id, season_id in (
            (deleted_rows["notifications"], target_season_id),
            (remaining_rows["notifications"], other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "notifications",
                id=_uuid_sql(row_id),
                season_id=_uuid_sql(season_id),
            )
        for schedule_id, season_id in (
            (target_schedule_id, target_season_id),
            (other_schedule_id, other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_schedules",
                id=_uuid_sql(schedule_id),
                season_id=_uuid_sql(season_id),
            )
        for row_id, schedule_id, participant_id in (
            (
                deleted_rows["season_schedule_participants"],
                target_schedule_id,
                target_participant_id,
            ),
            (
                remaining_rows["season_schedule_participants"],
                other_schedule_id,
                other_participant_id,
            ),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_schedule_participants",
                id=_uuid_sql(row_id),
                schedule_id=_uuid_sql(schedule_id),
                season_participant_id=_uuid_sql(participant_id),
            )
        for round_id, schedule_id in (
            (target_round_id, target_schedule_id),
            (other_round_id, other_schedule_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_schedule_rounds",
                id=_uuid_sql(round_id),
                schedule_id=_uuid_sql(schedule_id),
            )
        for match_id, season_id, schedule_id, round_id in (
            (target_match_id, target_season_id, target_schedule_id, target_round_id),
            (other_match_id, other_season_id, other_schedule_id, other_round_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_matches",
                id=_uuid_sql(match_id),
                season_id=_uuid_sql(season_id),
                schedule_id=_uuid_sql(schedule_id),
                round_id=_uuid_sql(round_id),
            )
        for table_name in ("season_result_submissions", "season_match_results"):
            for result_row_id, season_id, schedule_id, match_id in (
                (
                    deleted_rows.get(table_name),
                    target_season_id,
                    target_schedule_id,
                    target_match_id,
                ),
                (
                    remaining_rows[table_name],
                    other_season_id,
                    other_schedule_id,
                    other_match_id,
                ),
            ):
                if result_row_id is None:
                    continue
                _insert_sqlite_row(
                    sqlite_session,
                    table_name,
                    id=_uuid_sql(result_row_id),
                    season_id=_uuid_sql(season_id),
                    schedule_id=_uuid_sql(schedule_id),
                    match_id=_uuid_sql(match_id),
                )
        for bracket_id, season_id, schedule_id in (
            (target_bracket_id, target_season_id, target_schedule_id),
            (other_bracket_id, other_season_id, other_schedule_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_playoff_brackets",
                id=_uuid_sql(bracket_id),
                season_id=_uuid_sql(season_id),
                schedule_id=_uuid_sql(schedule_id),
            )
        for table_name in ("season_playoff_seeds", "season_playoff_matches"):
            for row_id, bracket_id in (
                (deleted_rows[table_name], target_bracket_id),
                (remaining_rows[table_name], other_bracket_id),
            ):
                _insert_sqlite_row(
                    sqlite_session,
                    table_name,
                    id=_uuid_sql(row_id),
                    bracket_id=_uuid_sql(bracket_id),
                )
        for deck_id, season_id in (
            (target_deck_id, target_season_id),
            (other_deck_id, other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_decks",
                id=_uuid_sql(deck_id),
                season_id=_uuid_sql(season_id),
            )
        for row_id, deck_id in (
            (deleted_rows["season_deck_cards"], target_deck_id),
            (remaining_rows["season_deck_cards"], other_deck_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_deck_cards",
                id=_uuid_sql(row_id),
                season_deck_id=_uuid_sql(deck_id),
            )
        for table_name in (
            "season_card_pool_entries",
            "season_card_pool_weekly_intake_entries",
            "season_weekly_add_reopenings",
            "season_final_snapshots",
            "season_weekly_snapshots",
            "season_history_events",
        ):
            for season_row_id, season_id in (
                (deleted_rows.get(table_name), target_season_id),
                (remaining_rows[table_name], other_season_id),
            ):
                if season_row_id is None:
                    continue
                _insert_sqlite_row(
                    sqlite_session,
                    table_name,
                    id=_uuid_sql(season_row_id),
                    season_id=_uuid_sql(season_id),
                )
        for audit_id, season_id in (
            (target_audit_id, target_season_id),
            (other_audit_id, other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "audit_logs",
                id=_uuid_sql(audit_id),
                season_id=_uuid_sql(season_id),
            )
        sqlite_session.commit()

        db = SQLiteSeasonSession(sqlite_session)
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=target_season_id,
                actor_user_id=actor_id,
                actor_is_admin=False,
                request_id="request-123",
            )
        )

        audit_events = [item for item in db.added if isinstance(item, AuditLog)]
        assert audit_events[0].action == "season.cancel"
        assert audit_events[0].season_id is None
        assert audit_events[0].metadata_json == {
            "season_name": "Target Season",
            "previous_status": "scheduled",
            "previous_phase": "scheduled",
        }
        for table_name, row_id in deleted_rows.items():
            assert _uuid_sql(row_id) not in _sqlite_ids(sqlite_session, table_name), table_name
        for table_name, row_id in remaining_rows.items():
            assert _uuid_sql(row_id) in _sqlite_ids(sqlite_session, table_name), table_name
        assert (
            _sqlite_scalar(
                sqlite_session,
                'SELECT season_id FROM "audit_logs" WHERE id = :id',
                id=_uuid_sql(target_audit_id),
            )
            is None
        )
        assert _sqlite_scalar(
            sqlite_session,
            'SELECT season_id FROM "audit_logs" WHERE id = :id',
            id=_uuid_sql(other_audit_id),
        ) == _uuid_sql(other_season_id)
        assert db.commit_count == 1
        assert db.rollback_count == 0


@pytest.mark.parametrize(
    ("other_season_status", "two_season_vault_before", "two_season_vault_after"),
    [
        # A running season keeps its own 2 non-foil copies locked; the foil one leaves (#577).
        (SeasonStatus.SCHEDULED, (0, 3), {"nonfoil": (0, 2)}),
        # An ended season's 2 copies already moved to personal, so none stay locked.
        (SeasonStatus.COMPLETED, (2, 1), {"nonfoil": (2, 0)}),
    ],
    ids=["other-season-running", "other-season-ended"],
)
@pytest.mark.parametrize(
    ("target_status", "target_catch_up", "target_year"),
    [
        (SeasonStatus.SCHEDULED, False, 2099),
        # Published after its dates passed: stored active, dates all past, in catch-up (#633).
        (SeasonStatus.ACTIVE, True, 2020),
    ],
    ids=["target-scheduled", "target-in-catch-up"],
)
def test_cancel_releases_the_cancelled_seasons_copies_from_player_vaults(
    other_season_status: SeasonStatus,
    two_season_vault_before: tuple[int, int],
    two_season_vault_after: dict[str, tuple[int, int]],
    target_status: SeasonStatus,
    target_catch_up: bool,
    target_year: int,
) -> None:
    actor_id = uuid.uuid4()
    player_id = uuid.uuid4()
    target_season_id = uuid.uuid4()
    other_season_id = uuid.uuid4()
    season_only_card_id = uuid.uuid4()
    personal_card_id = uuid.uuid4()
    two_season_card_id = uuid.uuid4()

    engine = _cancel_cleanup_engine()
    with Session(engine) as sqlite_session:
        _create_cancel_cleanup_sqlite_tables(sqlite_session, _CANCEL_MODELS_WITH_VAULT)
        for season_id, name, status, catch_up, year in (
            (target_season_id, "Target Season", target_status, target_catch_up, target_year),
            (other_season_id, "Other Season", other_season_status, False, 2099),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "seasons",
                id=_uuid_sql(season_id),
                name=name,
                slug=name.lower().replace(" ", "-"),
                status=status.value,
                catch_up=catch_up,
                created_by_user_id=_uuid_sql(actor_id),
                season_start_date=f"{year}-06-01",
                week_start_day=WeekDay.SATURDAY.value,
                business_timezone="America/New_York",
                season_end_date=f"{year}-08-31",
                playoff_start_date=f"{year}-09-07",
                playoff_end_date=f"{year}-09-14",
                playoff_slots=4,
                participant_limit=8,
                include_commissioner_as_member=True,
                deck_minimum_size=40,
                initial_pack_count=6,
                season_pack_count=15,
                secondary_season_pack_count=0,
            )
        _insert_sqlite_row(
            sqlite_session,
            "season_participants",
            id=_uuid_sql(uuid.uuid4()),
            season_id=_uuid_sql(target_season_id),
            user_id=_uuid_sql(actor_id),
            role=SeasonParticipantRole.COMMISSIONER.value,
            status=SeasonParticipantStatus.ACTIVE.value,
            joined_via="commissioner_action",
        )
        for season_id, card_id, finish, quantity in (
            (target_season_id, season_only_card_id, "nonfoil", 2),
            (target_season_id, personal_card_id, "nonfoil", 1),
            (target_season_id, two_season_card_id, "nonfoil", 1),
            (target_season_id, two_season_card_id, "foil", 1),
            (other_season_id, two_season_card_id, "nonfoil", 2),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_card_pool_entries",
                id=_uuid_sql(uuid.uuid4()),
                season_id=_uuid_sql(season_id),
                user_id=_uuid_sql(player_id),
                card_printing_id=_uuid_sql(card_id),
                finish=finish,
                quantity=quantity,
            )
        # One Vault row per printing and finish: season copies in their pool finish (#577).
        for card_id, finish, personal_quantity, season_floor_quantity in (
            (season_only_card_id, "nonfoil", 0, 2),
            (personal_card_id, "nonfoil", 3, 1),
            (two_season_card_id, "nonfoil", *two_season_vault_before),
            (two_season_card_id, "foil", 0, 1),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "profile_vault_entries",
                id=_uuid_sql(uuid.uuid4()),
                user_id=_uuid_sql(player_id),
                card_printing_id=_uuid_sql(card_id),
                finish=finish,
                personal_quantity=personal_quantity,
                season_floor_quantity=season_floor_quantity,
            )
        sqlite_session.commit()

        db = SQLiteSeasonSession(sqlite_session)
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=target_season_id,
                actor_user_id=actor_id,
                actor_is_admin=False,
            )
        )

        vault = {
            (card_id, finish): (personal_quantity, season_floor_quantity)
            for card_id, finish, personal_quantity, season_floor_quantity in sqlite_session.execute(
                text(
                    'SELECT card_printing_id, finish, personal_quantity, season_floor_quantity '
                    'FROM "profile_vault_entries"'
                )
            )
        }
        # The season-only card drops out, personal copies stay, and the other season's
        # copies stay locked only while that season runs.
        assert vault == {
            (_uuid_sql(personal_card_id), "nonfoil"): (3, 0),
            **{
                (_uuid_sql(two_season_card_id), finish): quantities
                for finish, quantities in two_season_vault_after.items()
            },
        }
        pool_season_ids = {
            season_id
            for (season_id,) in sqlite_session.execute(
                text('SELECT season_id FROM "season_card_pool_entries"')
            )
        }
        assert pool_season_ids == {_uuid_sql(other_season_id)}
        assert db.commit_count == 1
        assert db.rollback_count == 0

def test_commissioner_can_cancel_current_active_season(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 31),
        playoff_start_date=date(2026, 9, 7),
        playoff_end_date=date(2026, 9, 14),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(execute_results=[[season], [commissioner_participant]])
    monkeypatch.setattr(
        "app.modules.seasons.lifecycle.utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    asyncio.run(
        season_services.cancel_upcoming_season(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_is_admin=False,
            request_id="request-123",
        )
    )

    audit_events = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_events[0].action == "season.cancel"
    assert audit_events[0].season_id is None
    assert audit_events[0].metadata_json == {
        "season_name": season.name,
        "previous_status": "active",
        "previous_phase": "regular_season",
    }
    assert db.commit_count == 1
    assert db.rollback_count == 0


# In the regular season of the seeded 2026 season.
_REGULAR_SEASON_NOW = datetime(2026, 6, 25, 13, 0, tzinfo=UTC)

# Play has started once a result is entered or recorded, or a Weekly Add saved (#910, AID-995).
_PLAY_STARTED_ROWS: dict[str, list[tuple[str, dict[str, object]]]] = {
    "result-entered": [("season_result_submissions", {"kind": "entry", "attempt_number": 1})],
    # A reset keeps the entry of the attempt before it.
    "result-reset": [
        ("season_match_results", {"status": "pending", "attempt_number": 2}),
        ("season_result_submissions", {"kind": "entry", "attempt_number": 1}),
    ],
    "result-entered-by-commissioner": [
        ("season_match_results", {"status": "confirmed", "attempt_number": 1})
    ],
    "forfeit": [("season_match_results", {"status": "forfeit", "attempt_number": 1})],
    "weekly-add": [("season_card_pool_weekly_intake_entries", {"quantity_delta": 1})],
    # Picks taken back still count, as catch-up counts the week saved.
    "weekly-add-taken-back": [
        ("season_card_pool_weekly_intake_entries", {"quantity_delta": 1}),
        ("season_card_pool_weekly_intake_entries", {"quantity_delta": -1}),
    ],
    # A commissioner's score or forfeit writes no entry, and a later reset or match cancel
    # overwrites its result row; its audit row still shows it was recorded (AID-998).
    **{
        f"{recorded}-then-{undone}": [
            ("audit_logs", {"action": action}),
            ("audit_logs", {"action": undo_action}),
            ("season_match_results", result),
        ]
        for recorded, action in (
            ("result-entered-by-commissioner", "match.result_correct"),
            ("forfeit", "match.result_forfeit"),
        )
        for undone, undo_action, result in (
            ("reset", "dispute.reset", {"status": "pending", "attempt_number": 2}),
            ("match-cancelled", "match.cancel", {"status": "cancelled", "attempt_number": 1}),
        )
    },
}
_NO_PLAY_ROWS: dict[str, list[tuple[str, dict[str, object]]]] = {
    "nothing-played": [],
    # A withdrawn entry leaves its result pending with no entry.
    "entry-withdrawn": [("season_match_results", {"status": "pending", "attempt_number": 1})],
    "match-cancelled": [
        ("audit_logs", {"action": "match.cancel"}),
        ("season_match_results", {"status": "cancelled", "attempt_number": 1}),
    ],
    "never-scored-match-reset": [
        ("audit_logs", {"action": "dispute.reset"}),
        ("season_match_results", {"status": "pending", "attempt_number": 2}),
    ],
}


def _seed_current_season(
    session: Session,
    *,
    actor_id: uuid.UUID,
    season_id: uuid.UUID,
    rows: list[tuple[str, dict[str, object]]],
) -> None:
    """A season in its regular season with a match, a deck and one pool card held in its player's
    Vault, plus the given result and Weekly Add rows."""
    player_id, schedule_id, round_id, match_id, deck_id, card_id = (
        uuid.uuid4() for _ in range(6)
    )
    _insert_sqlite_row(
        session,
        "seasons",
        id=_uuid_sql(season_id),
        name="Current Season",
        slug="current-season",
        status=SeasonStatus.ACTIVE.value,
        catch_up=False,
        updated_at="2026-05-25 12:00:00.000000",
        created_by_user_id=_uuid_sql(actor_id),
        season_start_date="2026-06-01",
        week_start_day=WeekDay.SATURDAY.value,
        business_timezone="America/New_York",
        season_end_date="2026-08-31",
        playoff_start_date="2026-09-07",
        playoff_end_date="2026-09-14",
        playoff_slots=4,
        participant_limit=8,
        include_commissioner_as_member=True,
        deck_minimum_size=40,
        initial_pack_count=6,
        season_pack_count=15,
        secondary_season_pack_count=0,
    )
    _insert_sqlite_row(
        session,
        "season_participants",
        id=_uuid_sql(uuid.uuid4()),
        season_id=_uuid_sql(season_id),
        user_id=_uuid_sql(actor_id),
        role=SeasonParticipantRole.COMMISSIONER.value,
        status=SeasonParticipantStatus.ACTIVE.value,
        joined_via="commissioner_action",
    )
    linked: dict[str, dict[str, object]] = {
        "season_schedules": {"id": schedule_id},
        "season_schedule_rounds": {"id": round_id, "schedule_id": schedule_id},
        "season_matches": {"id": match_id, "schedule_id": schedule_id, "round_id": round_id},
        "season_decks": {"id": deck_id, "user_id": player_id},
        "season_card_pool_entries": {
            "user_id": player_id,
            "card_printing_id": card_id,
            "finish": "nonfoil",
            "quantity": 1,
        },
        "season_result_submissions": {
            "schedule_id": schedule_id,
            "match_id": match_id,
            "user_id": player_id,
        },
        "season_match_results": {"schedule_id": schedule_id, "match_id": match_id},
        "season_card_pool_weekly_intake_entries": {
            "user_id": player_id,
            "week_number": 1,
            "card_printing_id": card_id,
            "finish": "nonfoil",
            "entry_type": "player_add",
        },
        "audit_logs": {
            "outcome": "succeeded",
            "actor_user_id": actor_id,
            "resource_type": "season_match",
            "resource_id": match_id,
        },
    }
    for table_name, values in [
        ("season_schedules", {}),
        ("season_schedule_rounds", {}),
        ("season_matches", {}),
        ("season_decks", {}),
        ("season_card_pool_entries", {}),
        *rows,
    ]:
        row = {"id": uuid.uuid4(), "season_id": season_id, **linked[table_name], **values}
        if table_name == "season_schedule_rounds":
            del row["season_id"]
        _insert_sqlite_row(
            session,
            table_name,
            **{
                column: _uuid_sql(value) if isinstance(value, uuid.UUID) else value
                for column, value in row.items()
            },
        )
    _insert_sqlite_row(
        session,
        "season_deck_cards",
        id=_uuid_sql(uuid.uuid4()),
        season_deck_id=_uuid_sql(deck_id),
        card_printing_id=_uuid_sql(card_id),
    )
    _insert_sqlite_row(
        session,
        "profile_vault_entries",
        id=_uuid_sql(uuid.uuid4()),
        user_id=_uuid_sql(player_id),
        card_printing_id=_uuid_sql(card_id),
        finish="nonfoil",
        personal_quantity=0,
        season_floor_quantity=1,
    )


def _all_rows(session: Session) -> dict[str, set[tuple[object, ...]]]:
    return {
        model.__table__.name: {
            tuple(row)
            for row in session.execute(text(f'SELECT * FROM "{model.__table__.name}"'))
        }
        for model in _CANCEL_MODELS_WITH_VAULT
    }


@pytest.mark.parametrize(
    "rows", list(_PLAY_STARTED_ROWS.values()), ids=list(_PLAY_STARTED_ROWS)
)
def test_cancel_refuses_a_season_whose_play_has_started_and_deletes_nothing(
    rows: list[tuple[str, dict[str, object]]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.modules.seasons.lifecycle.utc_now", lambda: _REGULAR_SEASON_NOW)
    actor_id = uuid.uuid4()
    season_id = uuid.uuid4()

    with Session(_cancel_cleanup_engine()) as sqlite_session:
        _create_cancel_cleanup_sqlite_tables(sqlite_session, _CANCEL_MODELS_WITH_VAULT)
        _seed_current_season(sqlite_session, actor_id=actor_id, season_id=season_id, rows=rows)
        sqlite_session.commit()
        before = _all_rows(sqlite_session)
        db = SQLiteSeasonSession(sqlite_session)

        with pytest.raises(season_services.SeasonValidationError) as error:
            asyncio.run(
                season_services.cancel_upcoming_season(
                    db,
                    season_id=season_id,
                    actor_user_id=actor_id,
                    actor_is_admin=False,
                )
            )

        assert (error.value.status_code, error.value.code, error.value.message) == (
            422,
            "season_cancel_not_allowed",
            "This season has results or Weekly Adds, so it can't be canceled.",
        )
        # Its matches, results, decks, pool rows and Vault rows all stay, with no audit row.
        assert _all_rows(sqlite_session) == before
        assert [item for item in db.added if isinstance(item, AuditLog)] == []
        assert (db.commit_count, db.rollback_count) == (0, 1)


@pytest.mark.parametrize("rows", list(_NO_PLAY_ROWS.values()), ids=list(_NO_PLAY_ROWS))
def test_cancel_still_deletes_a_current_season_with_no_play(
    rows: list[tuple[str, dict[str, object]]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.modules.seasons.lifecycle.utc_now", lambda: _REGULAR_SEASON_NOW)
    actor_id = uuid.uuid4()
    season_id = uuid.uuid4()

    with Session(_cancel_cleanup_engine()) as sqlite_session:
        _create_cancel_cleanup_sqlite_tables(sqlite_session, _CANCEL_MODELS_WITH_VAULT)
        _seed_current_season(sqlite_session, actor_id=actor_id, season_id=season_id, rows=rows)
        sqlite_session.commit()
        db = SQLiteSeasonSession(sqlite_session)

        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=season_id,
                actor_user_id=actor_id,
                actor_is_admin=False,
            )
        )

        # Every row goes, the pool rows too, and the Vault floor sync drops the season-only card.
        # The audit rows stay, unlinked from the season.
        rows_after = _all_rows(sqlite_session)
        audit_season_ids = {
            season_id
            for (season_id,) in sqlite_session.execute(text('SELECT season_id FROM "audit_logs"'))
        }
        assert audit_season_ids <= {None}
        assert {name: rows for name, rows in rows_after.items() if name != "audit_logs"} == {
            model.__table__.name: set()
            for model in _CANCEL_MODELS_WITH_VAULT
            if model.__table__.name != "audit_logs"
        }
        assert (db.commit_count, db.rollback_count) == (1, 0)


@pytest.mark.parametrize(
    ("rows", "now", "can_cancel"),
    [
        *((rows, _REGULAR_SEASON_NOW, True) for rows in _NO_PLAY_ROWS.values()),
        *((rows, _REGULAR_SEASON_NOW, False) for rows in _PLAY_STARTED_ROWS.values()),
        # Its dates have all passed and it isn't in catch-up.
        (_NO_PLAY_ROWS["nothing-played"], datetime(2026, 10, 1, 13, 0, tzinfo=UTC), False),
    ],
    ids=[*_NO_PLAY_ROWS, *_PLAY_STARTED_ROWS, "season-ended"],
)
def test_the_season_detail_offers_cancel_only_when_cancel_would_go_through(
    rows: list[tuple[str, dict[str, object]]],
    now: datetime,
    can_cancel: bool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(season_shared, "utc_now", lambda: now)
    actor_id = uuid.uuid4()
    season_id = uuid.uuid4()

    with Session(_cancel_cleanup_engine()) as sqlite_session:
        _create_cancel_cleanup_sqlite_tables(sqlite_session, _CANCEL_MODELS_WITH_VAULT)
        _create_cancel_cleanup_sqlite_tables(sqlite_session, _DETAIL_ONLY_MODELS)
        _seed_current_season(sqlite_session, actor_id=actor_id, season_id=season_id, rows=rows)
        sqlite_session.commit()
        season = sqlite_session.get(Season, season_id)
        assert season is not None

        detail = asyncio.run(
            season_shared._build_detail_result(
                SQLiteSeasonSession(sqlite_session),
                season=season,
                selected_set=None,
                actor_user_id=actor_id,
            )
        )

    assert SeasonDetailResponse.from_result(detail).can_cancel is can_cancel

@pytest.mark.parametrize(
    "status",
    [SeasonStatus.DRAFT, SeasonStatus.COMPLETED, SeasonStatus.ARCHIVED],
)
# Catch-up waives only the date-based check, never the stored status (#633).
@pytest.mark.parametrize("catch_up", [False, True], ids=["catch-up-off", "in-catch-up"])
def test_commissioner_cancel_upcoming_season_rejects_non_scheduled_statuses(
    status: SeasonStatus,
    catch_up: bool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        status=status,
        catch_up=catch_up,
        catch_up_finished_at=None,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(execute_results=[[season], [commissioner_participant]])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    with pytest.raises(season_services.SeasonValidationError) as error:
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_is_admin=False,
                request_id="request-123",
            )
        )

    assert error.value.code == "season_cancel_not_allowed"
    assert db.commit_count == 0
    assert db.rollback_count == 1


@pytest.mark.parametrize(
    ("catch_up", "catch_up_finished_at"),
    [(False, None), (True, datetime(2026, 9, 20, 12, 0, tzinfo=UTC))],
    ids=["never-in-catch-up", "catch-up-finished"],
)
def test_cancel_refuses_an_ended_season_that_is_not_in_catch_up(
    catch_up: bool,
    catch_up_finished_at: datetime | None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    # Stored active, but every date (default 2026-06-01 to 2026-09-14) has passed.
    season = _season(
        set_record.id,
        actor.id,
        status=SeasonStatus.ACTIVE,
        catch_up=catch_up,
        catch_up_finished_at=catch_up_finished_at,
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(execute_results=[[season], [commissioner_participant]])
    monkeypatch.setattr(
        "app.modules.seasons.lifecycle.utc_now",
        lambda: datetime(2026, 10, 1, 13, 0, tzinfo=UTC),
    )

    with pytest.raises(season_services.SeasonValidationError) as error:
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_is_admin=False,
                request_id="request-123",
            )
        )

    assert error.value.code == "season_cancel_not_allowed"
    assert db.commit_count == 0
    assert db.rollback_count == 1

def test_commissioner_cancel_upcoming_season_rejects_non_commissioner_member(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(
        set_record.id,
        uuid.uuid4(),
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    member_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite",
    )
    db = FakeSeasonSession(execute_results=[[season], [member_participant]])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    with pytest.raises(season_services.SeasonForbiddenError):
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_is_admin=False,
                request_id="request-123",
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1

def test_commissioner_cancel_upcoming_season_rejects_permission_user_without_membership(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="othercommish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        uuid.uuid4(),
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    db = FakeSeasonSession(execute_results=[[season], []])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    with pytest.raises(season_services.SeasonNotFoundError):
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_is_admin=False,
                request_id="request-123",
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1

def test_admin_can_cancel_upcoming_season_without_season_membership(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    admin = _user(username="admin")
    set_record = _set_record()
    season = _season(
        set_record.id,
        uuid.uuid4(),
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    db = FakeSeasonSession(execute_results=[[season], []])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    asyncio.run(
        season_services.cancel_upcoming_season(
            db,
            season_id=season.id,
            actor_user_id=admin.id,
            actor_is_admin=True,
            request_id="request-123",
        )
    )

    audit_events = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_events[0].action == "season.cancel"
    assert db.commit_count == 1
    assert db.rollback_count == 0

