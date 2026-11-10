from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import uuid
from collections.abc import Sequence
from datetime import UTC, date, datetime
from pathlib import Path

import pytest
import sqlalchemy as sa
from sqlalchemy.exc import IntegrityError

from app.modules.admin import midseason_import
from app.modules.admin.midseason_import import (
    ImportFiles,
    MainImportValidationError,
    apply_main_import,
    discard_main_import,
    finalize_main_import,
    load_main_import_status,
    map_imported_placeholder,
    preview_main_import,
    preview_pool_import,
    replace_imported_pool,
    validate_main_import_confirmation,
)
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.seasons.models import (
    Season,
    SeasonAdditionalSet,
    SeasonImport,
    SeasonImportPlayer,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import (
    ProfileVaultEntry,
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
)

MIGRATION_PATH = (
    Path(__file__).parents[1]
    / "app/db/migrations/versions/20260710_0027_midseason_import_state.py"
)

VALID_FILES = ImportFiles(
    season=b"name,slug,base_set_code,season_start_date,week_start_day,business_timezone,participant_limit,deck_minimum_size,initial_pack_count,additional_pack_count,max_copies_per_card,playoff_slots,card_pool_as_of_week\nSynthetic League,synthetic-league,fdn,2026-01-03,saturday,America/New_York,2,40,6,1,,2,1\n",
    season_sets=b"additional_set_code,display_order\ndsk,1\n",
    players=b"player_key,email,display_name\np1,alpha@example.test,Alpha\np2,,Beta\n",
    matches=b"match_key,week_number,player_one_key,player_two_key,player_one_game_wins,player_two_game_wins\nm1,1,p1,p2,2,1\n",
)


def test_import_state_migration_contract(monkeypatch: pytest.MonkeyPatch) -> None:
    assert MIGRATION_PATH.exists(), "Task 010L import-state migration is missing"
    spec = importlib.util.spec_from_file_location("task_010l_import_state", MIGRATION_PATH)
    assert spec and spec.loader
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    created_tables: dict[str, tuple[object, ...]] = {}
    created_indexes: list[tuple[str, str]] = []
    added_columns: list[tuple[str, str]] = []
    monkeypatch.setattr(
        migration.op,
        "create_table",
        lambda name, *elements: created_tables.__setitem__(name, elements),
    )
    monkeypatch.setattr(
        migration.op,
        "create_index",
        lambda name, table, *args, **kwargs: created_indexes.append((name, table)),
    )
    monkeypatch.setattr(
        migration.op,
        "add_column",
        lambda table, column: added_columns.append((table, column.name)),
    )

    migration.upgrade()

    assert migration.revision == "20260710_0027"
    assert migration.down_revision == "20260710_0026"
    assert {
        name: {getattr(element, "name") for element in elements if isinstance(element, sa.Column)}
        for name, elements in created_tables.items()
    } == {
        "season_imports": {
            "id",
            "season_id",
            "source_digest",
            "status",
            "additional_pack_count",
            "card_pool_as_of_week",
            "created_by_user_id",
            "finalized_by_user_id",
            "created_at",
            "updated_at",
            "finalized_at",
        },
        "season_import_players": {
            "id",
            "import_id",
            "participant_id",
            "player_key",
            "display_name",
            "placeholder_user_id",
            "pool_digest",
            "pool_uploaded_at",
            "pool_uploaded_by_user_id",
            "mapped_at",
            "mapped_by_user_id",
        },
    }
    constraint_names = {
        name: {
            getattr(element, "name")
            for element in elements
            if isinstance(element, sa.Constraint) and getattr(element, "name", None) is not None
        }
        for name, elements in created_tables.items()
    }
    assert {
        "season_imports_season_id_uq",
        "season_imports_source_digest_uq",
        "season_imports_status_ck",
        "season_imports_finalization_ck",
        "season_imports_additional_pack_count_ck",
        "season_imports_card_pool_week_ck",
    }.issubset(constraint_names["season_imports"])
    assert {
        "season_import_players_import_participant_uq",
        "season_import_players_import_player_key_uq",
        "season_import_players_placeholder_user_id_uq",
        "season_import_players_pool_upload_ck",
        "season_import_players_mapping_ck",
    }.issubset(constraint_names["season_import_players"])
    assert created_indexes == [
        ("season_imports_status_idx", "season_imports"),
        ("season_import_players_import_id_idx", "season_import_players"),
    ]
    assert added_columns == [("seasons", "is_hidden_import")]

    dropped: list[tuple[str, str]] = []
    monkeypatch.setattr(
        migration.op,
        "drop_index",
        lambda name, **kwargs: dropped.append(("index", name)),
    )
    monkeypatch.setattr(
        migration.op,
        "drop_table",
        lambda name: dropped.append(("table", name)),
    )
    monkeypatch.setattr(
        migration.op,
        "drop_column",
        lambda table, name: dropped.append(("column", f"{table}.{name}")),
    )
    migration.downgrade()
    assert dropped == [
        ("index", "season_import_players_import_id_idx"),
        ("table", "season_import_players"),
        ("index", "season_imports_status_idx"),
        ("table", "season_imports"),
        ("column", "seasons.is_hidden_import"),
    ]


class _ScalarResult:
    def __init__(self, values: list[object]) -> None:
        self.values = values

    def first(self) -> object | None:
        return self.values[0] if self.values else None

    def all(self) -> list[object]:
        return self.values


class _ExecuteResult:
    def __init__(self, values: list[object]) -> None:
        self.values = values

    def all(self) -> list[object]:
        return self.values

    def scalars(self) -> _ScalarResult:
        return _ScalarResult(self.values)


class _ReadSession:
    def __init__(self, responses: list[Sequence[object]]) -> None:
        self.responses = responses
        self.statements: list[object] = []

    async def execute(self, statement: object) -> _ExecuteResult:
        self.statements.append(statement)
        return _ExecuteResult(list(self.responses.pop(0)) if self.responses else [])


class _WriteSession(_ReadSession):
    def __init__(self, responses: list[Sequence[object]]) -> None:
        super().__init__(responses)
        self.added: list[object] = []
        self.commits = 0
        self.rollbacks = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        self.commits += 1

    async def rollback(self) -> None:
        self.rollbacks += 1


def test_load_main_import_status_returns_safe_pool_progress() -> None:
    import_id = uuid.uuid4()
    season_id = uuid.uuid4()
    timestamp = datetime(2026, 7, 11, tzinfo=UTC)
    import_record = SeasonImport(
        id=import_id,
        season_id=season_id,
        source_digest="a" * 64,
        status="awaiting_pools",
        created_by_user_id=uuid.uuid4(),
        created_at=timestamp,
    )
    season = Season(id=season_id, name="Synthetic League")
    existing_player = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_id,
        participant_id=uuid.uuid4(),
        player_key="p1",
        display_name="Alpha",
        placeholder_user_id=None,
        pool_digest="b" * 64,
        pool_uploaded_at=timestamp,
        pool_uploaded_by_user_id=uuid.uuid4(),
    )
    placeholder_player = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_id,
        participant_id=uuid.uuid4(),
        player_key="p2",
        display_name="Beta",
        placeholder_user_id=uuid.uuid4(),
    )
    db = _ReadSession([[import_record], [season], [existing_player, placeholder_player]])

    status = asyncio.run(load_main_import_status(db, import_id=import_id))

    assert status.import_id == import_id
    assert status.season_name == "Synthetic League"
    assert status.player_count == 2
    assert status.pool_uploaded_count == 1
    assert status.pool_pending_count == 1
    assert status.can_finalize is False
    assert status.players[0].is_mapped is True
    assert status.players[1].is_placeholder is True
    assert status.players[1].is_mapped is False
    assert not hasattr(status, "source_digest")
    assert not hasattr(status.players[1], "placeholder_user_id")


def test_load_main_import_status_blocks_ready_import_with_unmapped_placeholder() -> None:
    import_id = uuid.uuid4()
    season_id = uuid.uuid4()
    timestamp = datetime(2026, 7, 11, tzinfo=UTC)
    import_record = SeasonImport(
        id=import_id,
        season_id=season_id,
        source_digest="a" * 64,
        status="ready",
        created_by_user_id=uuid.uuid4(),
        created_at=timestamp,
    )
    season = Season(id=season_id, name="Synthetic League")
    mapped_player = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_id,
        participant_id=uuid.uuid4(),
        player_key="p1",
        display_name="Alpha",
        placeholder_user_id=None,
        pool_digest="b" * 64,
        pool_uploaded_at=timestamp,
        pool_uploaded_by_user_id=uuid.uuid4(),
    )
    unmapped_player = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_id,
        participant_id=uuid.uuid4(),
        player_key="p2",
        display_name="Beta",
        placeholder_user_id=uuid.uuid4(),
        pool_digest="c" * 64,
        pool_uploaded_at=timestamp,
        pool_uploaded_by_user_id=uuid.uuid4(),
    )
    db = _ReadSession([[import_record], [season], [mapped_player, unmapped_player]])

    status = asyncio.run(load_main_import_status(db, import_id=import_id))

    assert status.pool_uploaded_count == 2
    assert status.can_finalize is False


def test_apply_main_import_creates_hidden_graph() -> None:
    actor_id = uuid.uuid4()
    base_set = ScryfallSet(id=uuid.uuid4(), code="fdn", is_allowed_for_beta=True)
    additional_set = ScryfallSet(id=uuid.uuid4(), code="dsk", is_allowed_for_beta=True)
    existing_user = User(
        id=uuid.uuid4(),
        email="alpha@example.test",
        username="alpha",
        password_hash="existing-hash",
        status=UserStatus.ACTIVE,
    )
    db = _WriteSession([[], [], [base_set, additional_set], [existing_user]])
    digest = preview_main_import(VALID_FILES).digest

    result = asyncio.run(
        apply_main_import(
            db,
            files=VALID_FILES,
            expected_digest=digest,
            actor_user_id=actor_id,
            request_id="import-request",
        )
    )

    seasons = [value for value in db.added if isinstance(value, Season)]
    imports = [value for value in db.added if isinstance(value, SeasonImport)]
    users = [value for value in db.added if isinstance(value, User)]
    participants = [value for value in db.added if isinstance(value, SeasonParticipant)]
    import_players = [value for value in db.added if isinstance(value, SeasonImportPlayer)]
    schedules = [value for value in db.added if isinstance(value, SeasonSchedule)]
    rounds = [value for value in db.added if isinstance(value, SeasonScheduleRound)]
    matches = [value for value in db.added if isinstance(value, SeasonMatch)]
    results = [value for value in db.added if isinstance(value, SeasonMatchResult)]

    assert result.import_id == imports[0].id
    assert result.season_id == seasons[0].id
    assert seasons[0].status.value == "draft"
    assert seasons[0].published_at is None
    assert seasons[0].season_end_date is not None
    assert seasons[0].playoff_start_date is not None
    assert seasons[0].playoff_end_date is not None
    assert seasons[0].season_end_date.isoformat() == "2026-01-09"
    assert seasons[0].playoff_start_date.isoformat() == "2026-01-10"
    assert seasons[0].playoff_end_date.isoformat() == "2026-01-11"
    assert seasons[0].is_hidden_import is True
    assert seasons[0].created_by_user_id == actor_id
    assert [value.set_id for value in db.added if isinstance(value, SeasonAdditionalSet)] == [
        additional_set.id
    ]
    assert len(users) == 1
    assert users[0].status is UserStatus.DISABLED
    assert users[0].email.endswith("@placeholder.invalid")
    assert "Beta" not in users[0].email
    assert existing_user.username == "alpha"
    assert len(participants) == len(import_players) == 2
    assert {value.status for value in participants} == {SeasonParticipantStatus.REMOVED}
    assert {value.import_id for value in import_players} == {imports[0].id}
    assert len(schedules) == len(rounds) == len(matches) == len(results) == 1
    assert matches[0].status.value == "completed"
    assert results[0].status.value == "confirmed"
    assert imports[0].source_digest == digest
    assert imports[0].card_pool_as_of_week == 1
    assert db.commits == 1
    assert db.rollbacks == 0


def test_apply_main_import_maps_integrity_race_and_rolls_back() -> None:
    class FailingSession(_WriteSession):
        async def commit(self) -> None:
            raise IntegrityError("synthetic insert", {}, RuntimeError("unique race"))

    base_set = ScryfallSet(id=uuid.uuid4(), code="fdn", is_allowed_for_beta=True)
    additional_set = ScryfallSet(id=uuid.uuid4(), code="dsk", is_allowed_for_beta=True)
    existing_user = User(
        id=uuid.uuid4(),
        email="alpha@example.test",
        username="alpha",
        password_hash="existing-hash",
        status=UserStatus.ACTIVE,
    )
    db = FailingSession([[], [], [base_set, additional_set], [existing_user]])
    digest = preview_main_import(VALID_FILES).digest

    with pytest.raises(MainImportValidationError) as exc_info:
        asyncio.run(
            apply_main_import(
                db,
                files=VALID_FILES,
                expected_digest=digest,
                actor_user_id=uuid.uuid4(),
            )
        )

    assert exc_info.value.code == "import_conflict"
    assert db.added
    assert db.commits == 0
    assert db.rollbacks == 1


def test_apply_main_import_checks_normalized_name_collision() -> None:
    existing = Season(id=uuid.uuid4(), name="Synthetic League", slug="other-slug")
    db = _WriteSession([[], [existing]])
    digest = preview_main_import(VALID_FILES).digest

    with pytest.raises(MainImportValidationError) as exc_info:
        asyncio.run(
            apply_main_import(
                db,
                files=VALID_FILES,
                expected_digest=digest,
                actor_user_id=uuid.uuid4(),
            )
        )

    assert exc_info.value.code == "season_conflict"
    assert "lower(trim(seasons.name))" in str(db.statements[1])
    assert db.rollbacks == 1
    assert db.added == []


def test_apply_main_import_rejects_disabled_existing_account() -> None:
    base_set = ScryfallSet(id=uuid.uuid4(), code="fdn", is_allowed_for_beta=True)
    additional_set = ScryfallSet(id=uuid.uuid4(), code="dsk", is_allowed_for_beta=True)
    disabled_user = User(
        id=uuid.uuid4(),
        email="alpha@example.test",
        username="alpha",
        password_hash="existing-hash",
        status=UserStatus.DISABLED,
    )
    db = _WriteSession([[], [], [base_set, additional_set], [disabled_user]])
    digest = preview_main_import(VALID_FILES).digest

    with pytest.raises(MainImportValidationError) as exc_info:
        asyncio.run(
            apply_main_import(
                db,
                files=VALID_FILES,
                expected_digest=digest,
                actor_user_id=uuid.uuid4(),
            )
        )

    assert exc_info.value.code == "player_identity_conflict"
    assert db.rollbacks == 1
    assert db.added == []


def test_preview_main_import_requires_business_timezone() -> None:
    files = ImportFiles(
        season=VALID_FILES.season.replace(b"America/New_York", b"America/Chicago"),
        season_sets=VALID_FILES.season_sets,
        players=VALID_FILES.players,
        matches=VALID_FILES.matches,
    )

    preview = preview_main_import(files)

    assert preview.is_valid is False
    assert preview.errors[0].code == "invalid_season_settings"


def test_replace_imported_pool_atomically_marks_import_ready() -> None:
    actor_id = uuid.uuid4()
    import_id = uuid.uuid4()
    season_id = uuid.uuid4()
    user_id = uuid.uuid4()
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.REMOVED,
        joined_via="midseason_import",
    )
    import_record = SeasonImport(
        id=import_id,
        season_id=season_id,
        source_digest="a" * 64,
        status="awaiting_pools",
        additional_pack_count=1,
        card_pool_as_of_week=3,
        created_by_user_id=actor_id,
    )
    target = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_id,
        participant_id=participant.id,
        player_key="p1",
        display_name="Alpha",
    )
    complete_other = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_id,
        participant_id=uuid.uuid4(),
        player_key="p2",
        display_name="Beta",
        pool_digest="b" * 64,
        pool_uploaded_at=datetime.now(UTC),
        pool_uploaded_by_user_id=actor_id,
    )
    base_set = ScryfallSet(id=uuid.uuid4(), code="fdn", is_allowed_for_beta=True)
    additional_set = ScryfallSet(id=uuid.uuid4(), code="dsk", is_allowed_for_beta=True)
    season = Season(
        id=season_id,
        name="Synthetic League",
        selected_set_id=base_set.id,
        is_hidden_import=True,
    )
    additional_link = SeasonAdditionalSet(
        id=uuid.uuid4(),
        season_id=season_id,
        set_id=additional_set.id,
        position=0,
    )
    first_card = CardPrinting(
        id=uuid.uuid4(),
        set_id=base_set.id,
        collector_number="1",
        finishes=["nonfoil"],
        is_allowed_for_beta=True,
    )
    second_card = CardPrinting(
        id=uuid.uuid4(),
        set_id=additional_set.id,
        collector_number="2",
        finishes=["nonfoil"],
        is_allowed_for_beta=True,
    )
    old_entry = SeasonCardPoolEntry(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        card_printing_id=first_card.id,
        finish=CardFinish.NONFOIL,
        quantity=1,
    )
    content = b"set_code,collector_number,quantity\nfdn,1,4\ndsk,2,2\n"
    digest = hashlib.sha256(content).hexdigest()
    db = _WriteSession(
        [
            [target],
            [import_record],
            [target],
            [season],
            [participant],
            [additional_link],
            [(first_card, "fdn"), (second_card, "dsk")],
            [old_entry],
            [target, complete_other],
            [],
        ]
    )

    result = asyncio.run(
        replace_imported_pool(
            db,
            import_player_id=target.id,
            content=content,
            expected_digest=digest,
            actor_user_id=actor_id,
            request_id="pool-request",
        )
    )

    entries = [value for value in db.added if isinstance(value, SeasonCardPoolEntry)]
    weekly_entries = [
        value
        for value in db.added
        if isinstance(value, SeasonCardPoolWeeklyIntakeEntry)
    ]
    assert {
        (entry.week_number, entry.card_printing_id, entry.quantity_delta, entry.entry_type)
        for entry in weekly_entries
    } == {
        (3, first_card.id, 4, "commissioner_adjustment"),
        (3, second_card.id, 2, "commissioner_adjustment"),
    }
    assert result.diff == {"added": 1, "changed": 1, "removed": 0}
    assert {(entry.card_printing_id, entry.quantity) for entry in entries} == {
        (first_card.id, 4),
        (second_card.id, 2),
    }
    assert {entry.finish for entry in entries} == {CardFinish.NONFOIL}
    assert target.pool_digest == digest
    assert target.pool_uploaded_by_user_id == actor_id
    assert import_record.status == "ready"
    assert "FOR UPDATE" in str(db.statements[1])
    assert db.commits == 1
    assert db.rollbacks == 0

    retry_db = _WriteSession(
        [
            [target],
            [import_record],
            [target],
            [season],
            [participant],
            [additional_link],
            [(first_card, "fdn"), (second_card, "dsk")],
            entries,
        ]
    )
    retry = asyncio.run(
        replace_imported_pool(
            retry_db,
            import_player_id=target.id,
            content=content,
            expected_digest=digest,
            actor_user_id=actor_id,
        )
    )

    assert retry.idempotent is True
    assert retry.diff == {"added": 0, "changed": 0, "removed": 0}
    assert retry_db.added == []
    assert retry_db.commits == 0
    assert retry_db.rollbacks == 0


def test_map_imported_placeholder_updates_all_season_references() -> None:
    actor_id = uuid.uuid4()
    import_id = uuid.uuid4()
    season_id = uuid.uuid4()
    placeholder_id = uuid.uuid4()
    card_id = uuid.uuid4()
    target_user = User(
        id=uuid.uuid4(),
        email="registered@example.test",
        username="registered",
        password_hash="existing-hash",
        status=UserStatus.ACTIVE,
        display_name="Registered Profile",
    )
    placeholder_user = User(
        id=placeholder_id,
        email="placeholder-token@placeholder.invalid",
        username="import_placeholdertoken",
        password_hash="placeholder-hash",
        status=UserStatus.DISABLED,
    )
    import_record = SeasonImport(
        id=import_id,
        season_id=season_id,
        source_digest="a" * 64,
        status="ready",
        additional_pack_count=1,
        card_pool_as_of_week=3,
        created_by_user_id=actor_id,
    )
    import_player = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_id,
        participant_id=uuid.uuid4(),
        player_key="p2",
        display_name="Imported Name",
        placeholder_user_id=placeholder_id,
    )
    participant = SeasonParticipant(
        id=import_player.participant_id,
        season_id=season_id,
        user_id=placeholder_id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.REMOVED,
        joined_via="midseason_import",
    )
    target_profile = ProfileVaultEntry(
        id=uuid.uuid4(),
        user_id=target_user.id,
        card_printing_id=card_id,
        personal_quantity=3,
        season_floor_quantity=0,
    )
    placeholder_profile = ProfileVaultEntry(
        id=uuid.uuid4(),
        user_id=placeholder_id,
        card_printing_id=card_id,
        personal_quantity=0,
        season_floor_quantity=6,
    )
    db = _WriteSession(
        [
            [import_player],
            [import_record],
            [import_player],
            [participant],
            [target_user],
            [placeholder_user],
            [],
            *([[]] * 17),
            [(target_user.id, card_id, 6)],
            [target_profile, placeholder_profile],
            [],
        ]
    )

    result = asyncio.run(
        map_imported_placeholder(
            db,
            import_player_id=import_player.id,
            target_user_id=target_user.id,
            actor_user_id=actor_id,
            request_id="mapping-request",
        )
    )

    update_sql = "\n".join(str(statement) for statement in db.statements[7:])
    assert "FOR UPDATE" in str(db.statements[5])
    for table_name in (
        "season_schedule_participants",
        "season_matches",
        "season_result_submissions",
        "season_match_results",
        "season_playoff_brackets",
        "season_playoff_seeds",
        "season_playoff_matches",
        "season_card_pool_entries",
        "season_card_pool_weekly_intake_entries",
        "season_decks",
        "notifications",
    ):
        assert table_name in update_sql
    for provenance_column in (
        "actor_user_id",
        "created_by_user_id",
        "generated_by_user_id",
        "resolved_by_user_id",
    ):
        assert f"SET {provenance_column}" not in update_sql
    assert participant.user_id == target_user.id
    assert import_player.mapped_by_user_id == actor_id
    assert import_player.mapped_at is not None
    assert target_user.display_name == "Registered Profile"
    assert target_profile.personal_quantity == 3
    assert target_profile.season_floor_quantity == 0
    assert placeholder_profile.season_floor_quantity == 6
    assert "profile_vault_entries" not in "\n".join(
        str(statement) for statement in db.statements
    )
    assert result.import_player_id == import_player.id
    assert result.target_user_id == target_user.id
    assert result.idempotent is False
    assert db.commits == 1
    assert db.rollbacks == 0


def test_map_imported_placeholder_rejects_existing_target_participant() -> None:
    actor_id = uuid.uuid4()
    season_id = uuid.uuid4()
    placeholder_id = uuid.uuid4()
    target = User(
        id=uuid.uuid4(),
        email="registered@example.test",
        username="registered",
        password_hash="existing-hash",
        status=UserStatus.ACTIVE,
    )
    placeholder = User(
        id=placeholder_id,
        email="token@placeholder.invalid",
        username="import_token",
        password_hash="placeholder-hash",
        status=UserStatus.DISABLED,
    )
    import_record = SeasonImport(
        id=uuid.uuid4(),
        season_id=season_id,
        source_digest="a" * 64,
        status="ready",
        additional_pack_count=1,
        card_pool_as_of_week=3,
        created_by_user_id=actor_id,
    )
    import_player = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_record.id,
        participant_id=uuid.uuid4(),
        player_key="p2",
        display_name="Imported Name",
        placeholder_user_id=placeholder_id,
    )
    participant = SeasonParticipant(
        id=import_player.participant_id,
        season_id=season_id,
        user_id=placeholder_id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.REMOVED,
        joined_via="midseason_import",
    )
    conflict = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=target.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.REMOVED,
        joined_via="midseason_import",
    )
    db = _WriteSession(
        [
            [import_player],
            [import_record],
            [import_player],
            [participant],
            [target],
            [placeholder],
            [conflict],
        ]
    )

    with pytest.raises(MainImportValidationError) as exc_info:
        asyncio.run(
            map_imported_placeholder(
                db,
                import_player_id=import_player.id,
                target_user_id=target.id,
                actor_user_id=actor_id,
            )
        )

    assert exc_info.value.code == "mapping_target_conflict"
    assert participant.user_id == placeholder_id
    assert db.commits == 0
    assert db.rollbacks == 1


def test_finalize_main_import_rejects_unmapped_placeholder() -> None:
    actor_id = uuid.uuid4()
    import_record = SeasonImport(
        id=uuid.uuid4(),
        season_id=uuid.uuid4(),
        source_digest="a" * 64,
        status="ready",
        created_by_user_id=actor_id,
    )
    season = Season(
        id=import_record.season_id,
        name="Synthetic League",
        status=SeasonStatus.DRAFT,
        is_hidden_import=True,
    )
    import_player = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_record.id,
        participant_id=uuid.uuid4(),
        player_key="p1",
        display_name="Imported Player",
        placeholder_user_id=uuid.uuid4(),
        pool_digest="b" * 64,
        pool_uploaded_at=datetime.now(UTC),
        pool_uploaded_by_user_id=actor_id,
    )
    db = _WriteSession([[import_record], [season], [import_player]])

    with pytest.raises(MainImportValidationError) as exc_info:
        asyncio.run(
            finalize_main_import(
                db,
                import_id=import_record.id,
                actor_user_id=actor_id,
            )
        )

    assert exc_info.value.code == "import_not_ready"
    assert db.commits == 0
    assert db.rollbacks == 1


class _HiddenImportFilteringSession(_WriteSession):
    """Applies the hidden-import filter, which queued responses would otherwise ignore."""

    def __init__(self, responses: list[Sequence[object]], *, season: Season) -> None:
        super().__init__(responses)
        self.season = season

    async def execute(self, statement: object) -> _ExecuteResult:
        result = await super().execute(statement)
        where_clause = str(statement).split("WHERE", maxsplit=1)[-1]
        if "is_hidden_import IS false" in where_clause and self.season.is_hidden_import:
            return _ExecuteResult([])
        return result


def test_finalize_main_import_publishes_hidden_ready_graph() -> None:
    actor_id = uuid.uuid4()
    selected_set = ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="fdn",
        name="Foundations",
        set_type="expansion",
        released_at=date(2019, 11, 1),
        card_count=280,
        digital=False,
        is_allowed_for_beta=True,
    )
    import_record = SeasonImport(
        id=uuid.uuid4(),
        season_id=uuid.uuid4(),
        source_digest="a" * 64,
        status="ready",
        additional_pack_count=1,
        card_pool_as_of_week=3,
        created_by_user_id=actor_id,
    )
    season = Season(
        id=import_record.season_id,
        name="Synthetic League",
        status=SeasonStatus.DRAFT,
        is_hidden_import=True,
        created_by_user_id=actor_id,
        selected_set_id=selected_set.id,
        season_start_date=date(2020, 1, 4),
        week_start_day=WeekDay.SATURDAY,
        business_timezone="America/New_York",
        season_end_date=date(2020, 2, 1),
        playoff_start_date=date(2020, 2, 2),
        playoff_end_date=date(2020, 2, 9),
        playoff_slots=2,
        participant_limit=8,
        include_commissioner_as_member=True,
        deck_minimum_size=40,
        initial_pack_count=6,
        season_pack_count=15,
        secondary_season_pack_count=0,
    )
    participants = [
        SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=uuid.uuid4(),
            role=SeasonParticipantRole.MEMBER,
            status=SeasonParticipantStatus.REMOVED,
            joined_via="midseason_import",
        )
        for _ in range(2)
    ]
    users = [
        User(
            id=participant.user_id,
            email=f"player-{index}@example.test",
            username=f"player-{index}",
            password_hash="existing-hash",
            status=UserStatus.ACTIVE,
        )
        for index, participant in enumerate(participants, 1)
    ]
    import_players = [
        SeasonImportPlayer(
            id=uuid.uuid4(),
            import_id=import_record.id,
            participant_id=participant.id,
            player_key=f"p{index}",
            display_name=f"Player {index}",
            pool_digest=str(index) * 64,
            pool_uploaded_at=datetime.now(UTC),
            pool_uploaded_by_user_id=actor_id,
        )
        for index, participant in enumerate(participants, 1)
    ]
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.DRAFT,
    )
    schedule_participants = [
        SeasonScheduleParticipant(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            season_participant_id=participant.id,
            user_id=participant.user_id,
            display_order=index,
        )
        for index, participant in enumerate(participants, 1)
    ]
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Week 1",
    )
    completed_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_participant_id=participants[0].id,
        player_two_participant_id=participants[1].id,
        player_one_user_id=participants[0].user_id,
        player_two_user_id=participants[1].user_id,
    )
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=completed_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
    )
    pool_entries = [
        SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=participant.user_id,
            card_printing_id=uuid.uuid4(),
            finish=CardFinish.NONFOIL,
            quantity=quantity,
        )
        for participant, quantity in zip(participants, (6, 5), strict=True)
    ]
    db = _HiddenImportFilteringSession(
        [
            [import_record],
            [season],
            import_players,
            participants,
            [schedule],
            schedule_participants,
            [round_record],
            [completed_match],
            [result],
            pool_entries,
            users,
            pool_entries,
            [],
            [season],
            [],
            [selected_set],
            [],
            participants,
            [],
            [],
        ],
        season=season,
    )

    finalized = asyncio.run(
        finalize_main_import(
            db,
            import_id=import_record.id,
            actor_user_id=actor_id,
            request_id="finalize-request",
        )
    )

    assert season.status is SeasonStatus.ACTIVE
    assert season.published_by_user_id == actor_id
    assert all("FOR UPDATE" in str(statement) for statement in db.statements[5:11])
    assert {participant.status for participant in participants} == {
        SeasonParticipantStatus.ACTIVE
    }
    assert schedule.status is SeasonScheduleStatus.PUBLISHED
    assert season.is_hidden_import is False
    assert import_record.status == "finalized"
    assert import_record.finalized_by_user_id == actor_id
    assert finalized.idempotent is False
    assert db.commits == 1
    assert db.rollbacks == 0


def test_discard_main_import_removes_hidden_graph_and_placeholders() -> None:
    actor_id = uuid.uuid4()
    placeholder_id = uuid.uuid4()
    import_record = SeasonImport(
        id=uuid.uuid4(),
        season_id=uuid.uuid4(),
        source_digest="a" * 64,
        status="awaiting_pools",
        additional_pack_count=1,
        card_pool_as_of_week=3,
        created_by_user_id=actor_id,
    )
    season = Season(
        id=import_record.season_id,
        name="Synthetic League",
        status=SeasonStatus.DRAFT,
        is_hidden_import=True,
    )
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=placeholder_id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.REMOVED,
        joined_via="midseason_import",
    )
    import_player = SeasonImportPlayer(
        id=uuid.uuid4(),
        import_id=import_record.id,
        participant_id=participant.id,
        player_key="p1",
        display_name="Imported Name",
        placeholder_user_id=placeholder_id,
    )
    placeholder = User(
        id=placeholder_id,
        email="token@placeholder.invalid",
        username="import_token",
        password_hash="placeholder-hash",
        status=UserStatus.DISABLED,
    )
    db = _WriteSession(
        [
            [import_record],
            [season],
            [import_player],
            [participant],
            [placeholder],
            [],
        ]
    )

    discarded = asyncio.run(
        discard_main_import(
            db,
            import_id=import_record.id,
            actor_user_id=actor_id,
            request_id="discard-request",
        )
    )

    delete_sql = "\n".join(str(statement) for statement in db.statements[6:])
    for table_name in (
        "season_match_results",
        "season_matches",
        "season_schedule_rounds",
        "season_schedule_participants",
        "season_schedules",
        "season_card_pool_entries",
        "season_additional_sets",
        "season_import_players",
        "season_imports",
        "season_participants",
        "seasons",
        "users",
    ):
        assert table_name in delete_sql
    assert discarded.import_id == import_record.id
    assert discarded.season_id == season.id
    assert db.commits == 1
    assert db.rollbacks == 0


def test_validate_main_import_confirmation_rejects_changed_files() -> None:
    with pytest.raises(MainImportValidationError) as exc_info:
        validate_main_import_confirmation(VALID_FILES, expected_digest="0" * 64)

    assert exc_info.value.code == "import_digest_mismatch"
    assert "alpha@example.test" not in str(exc_info.value)


def test_validate_main_import_confirmation_returns_revalidated_preview() -> None:
    preview = preview_main_import(VALID_FILES)

    confirmed = validate_main_import_confirmation(
        VALID_FILES,
        expected_digest=preview.digest,
    )

    assert confirmed.digest == preview.digest
    assert confirmed.parsed is not None


def test_preview_main_import_returns_digest_and_safe_aggregates() -> None:
    preview = preview_main_import(VALID_FILES)

    assert preview.is_valid is True
    assert preview.errors == ()
    assert len(preview.digest) == 64
    assert preview.aggregates == {
        "additional_set_count": 1,
        "confirmed_match_count": 1,
        "player_count": 2,
        "scheduled_match_count": 0,
        "week_count": 1,
    }
    assert preview_main_import(VALID_FILES).digest == preview.digest


def test_preview_main_import_rejects_empty_matches() -> None:
    files = ImportFiles(
        season=VALID_FILES.season,
        season_sets=VALID_FILES.season_sets,
        players=VALID_FILES.players,
        matches=(
            b"match_key,week_number,player_one_key,player_two_key,"
            b"player_one_game_wins,player_two_game_wins\n"
        ),
    )

    preview = preview_main_import(files)

    assert preview.is_valid is False
    assert preview.errors[0].code == "empty_matches"


def test_preview_main_import_rejects_non_contiguous_weeks() -> None:
    files = ImportFiles(
        season=VALID_FILES.season,
        season_sets=VALID_FILES.season_sets,
        players=VALID_FILES.players,
        matches=(
            b"match_key,week_number,player_one_key,player_two_key,"
            b"player_one_game_wins,player_two_game_wins\n"
            b"m1,2,p1,p2,2,1\n"
        ),
    )

    preview = preview_main_import(files)

    assert preview.is_valid is False
    assert preview.errors[0].code == "non_contiguous_weeks"


def test_preview_main_import_rejects_huge_week_without_building_a_range(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A real range up to this week number would allocate over a gigabyte, so fail instead.
    def refuse_range(*args: int) -> range:
        raise AssertionError(f"range{args} was built from an imported week number")

    monkeypatch.setattr(midseason_import, "range", refuse_range, raising=False)
    files = ImportFiles(
        season=VALID_FILES.season,
        season_sets=VALID_FILES.season_sets,
        players=VALID_FILES.players,
        matches=(
            b"match_key,week_number,player_one_key,player_two_key,"
            b"player_one_game_wins,player_two_game_wins\n"
            b"m1,20260105,p1,p2,2,1\n"
        ),
    )

    preview = preview_main_import(files)

    assert preview.is_valid is False
    assert preview.errors[0].code == "non_contiguous_weeks"


def test_preview_main_import_rejects_skipped_weeks() -> None:
    files = ImportFiles(
        season=VALID_FILES.season,
        season_sets=VALID_FILES.season_sets,
        players=VALID_FILES.players,
        matches=(
            b"match_key,week_number,player_one_key,player_two_key,"
            b"player_one_game_wins,player_two_game_wins\n"
            b"m1,1,p1,p2,2,1\n"
            b"m2,3,p1,p2,2,1\n"
        ),
    )

    preview = preview_main_import(files)

    assert preview.is_valid is False
    assert preview.errors[0].code == "non_contiguous_weeks"


def test_preview_main_import_rejects_pool_week_after_schedule() -> None:
    files = ImportFiles(
        season=VALID_FILES.season.replace(b",1\n", b",2\n"),
        season_sets=VALID_FILES.season_sets,
        players=VALID_FILES.players,
        matches=VALID_FILES.matches,
    )

    preview = preview_main_import(files)

    assert preview.is_valid is False
    assert preview.errors[0].code == "invalid_card_pool_week"


def test_preview_main_import_rejects_impossible_match_score() -> None:
    files = ImportFiles(
        season=VALID_FILES.season,
        season_sets=VALID_FILES.season_sets,
        players=VALID_FILES.players,
        matches=b"match_key,week_number,player_one_key,player_two_key,player_one_game_wins,player_two_game_wins\nm1,1,p1,p2,3,2\n",
    )

    preview = preview_main_import(files)

    assert preview.is_valid is False
    assert preview.errors[0].code == "invalid_scores"


def test_preview_main_import_rejects_wrong_header_without_echoing_rows() -> None:
    files = ImportFiles(
        season=VALID_FILES.season,
        season_sets=VALID_FILES.season_sets,
        players=b"wrong,email,display_name\nsecret,alpha@example.test,Alpha\n",
        matches=VALID_FILES.matches,
    )

    preview = preview_main_import(files)

    assert preview.is_valid is False
    assert preview.errors[0].file == "players.csv"
    assert preview.errors[0].code == "invalid_header"
    assert "secret" not in preview.errors[0].message


def test_preview_pool_import_reports_complete_replacement_diff() -> None:
    preview = preview_pool_import(
        b"set_code,collector_number,quantity\nfdn,1,4\ndsk,2,2\n",
        allowed_printings={("fdn", "1"): "card-a", ("dsk", "2"): "card-b"},
        current_quantities={"card-a": 1, "card-c": 3},
    )

    assert preview.is_valid is True
    assert preview.digest
    assert preview.quantities == {"card-a": 4, "card-b": 2}
    assert preview.diff == {"added": 1, "changed": 1, "removed": 1}


def test_preview_pool_import_rejects_empty_and_excessive_quantities() -> None:
    empty = preview_pool_import(
        b"set_code,collector_number,quantity\n",
        allowed_printings={},
        current_quantities={},
    )
    excessive = preview_pool_import(
        b"set_code,collector_number,quantity\nfdn,1,100001\n",
        allowed_printings={("fdn", "1"): "card-a"},
        current_quantities={},
    )

    assert empty.is_valid is False
    assert empty.errors[0].code == "empty_pool"
    assert excessive.is_valid is False
    assert excessive.errors[0].code == "quantity_limit"


def test_preview_pool_import_rejects_duplicate_and_disallowed_rows() -> None:
    preview = preview_pool_import(
        b"set_code,collector_number,quantity\nfdn,1,2\nfdn,1,3\nother,9,1\n",
        allowed_printings={("fdn", "1"): "card-a"},
        current_quantities={},
    )

    assert preview.is_valid is False
    assert {error.code for error in preview.errors} == {
        "duplicate_printing",
        "printing_not_allowed",
    }
