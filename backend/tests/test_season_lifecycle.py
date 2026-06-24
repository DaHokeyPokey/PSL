from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime

import pytest

from app.modules.audit.models import AuditLog
from app.modules.cards.models import ScryfallSet
from app.modules.seasons.models import (
    Season,
    SeasonJoinPolicy,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
    SeasonVisibility,
    WeekDay,
)
from app.modules.seasons.services import (
    SeasonConflictError,
    SeasonValidationError,
    archive_season,
    create_season,
    publish_season,
    update_season_settings,
)


class FakeScalarResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def first(self) -> object | None:
        return self._values[0] if self._values else None


class FakeExecuteResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSeasonSession:
    def __init__(self, execute_results: list[list[object]] | None = None) -> None:
        self.execute_results = execute_results or []
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


def _set_record(**overrides: object) -> ScryfallSet:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "scryfall_id": uuid.uuid4(),
        "code": "tst",
        "name": "Test Set",
        "set_type": "expansion",
        "released_at": date(2026, 5, 24),
        "card_count": 280,
        "digital": False,
        "is_allowed_for_beta": True,
    }
    values.update(overrides)
    return ScryfallSet(**values)


def _season(actor_user_id: uuid.UUID, set_id: uuid.UUID | None, **overrides: object) -> Season:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Season One",
        "description": None,
        "status": SeasonStatus.DRAFT,
        "visibility": SeasonVisibility.PRIVATE,
        "created_by_user_id": actor_user_id,
        "selected_set_id": set_id,
        "season_start_date": date(2099, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "join_policy": SeasonJoinPolicy.REQUEST_TO_JOIN,
        "season_end_date": date(2099, 8, 31),
        "playoff_start_date": date(2099, 9, 7),
        "playoff_end_date": None,
        "playoff_slots": 4,
        "participant_limit": 8,
        "deck_minimum_size": 40,
        "initial_pack_count": 6,
        "season_pack_count": 15,
        "max_copies_per_card": None,
    }
    values.update(overrides)
    return Season(**values)


def _participant(season_id: uuid.UUID, actor_user_id: uuid.UUID) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=actor_user_id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )


def test_create_season_allows_incomplete_draft_settings() -> None:
    actor_user_id = uuid.uuid4()
    db = FakeSeasonSession()

    result = asyncio.run(
        create_season(
            db,
            actor_user_id=actor_user_id,
            name="Draft Season",
            description=None,
            selected_set_id=None,
            season_start_date=None,
            season_end_date=None,
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            max_copies_per_card=None,
            visibility=SeasonVisibility.PRIVATE,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
            join_policy=SeasonJoinPolicy.REQUEST_TO_JOIN,
        )
    )

    season = result.detail.season
    assert season.selected_set_id is None
    assert season.season_start_date is None
    assert result.detail.selected_set is None
    assert result.detail.lifecycle.can_publish is False
    assert result.detail.lifecycle.publish_blockers == (
        "selected_set_required",
        "season_start_date_required",
        "regular_season_end_date_required",
        "playoff_start_date_required",
    )
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_publish_derives_playoff_end_and_sets_scheduled_status() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    season = _season(
        actor_user_id,
        set_record.id,
        playoff_start_date=date(2099, 9, 1),
        playoff_end_date=None,
    )
    participant = _participant(season.id, actor_user_id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [participant],
            [set_record],
            [],
            [participant],
            [],
            [],
            [],
            [],
        ]
    )

    result = asyncio.run(
        publish_season(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=False,
            request_id="request-123",
        )
    )

    assert result.season.status is SeasonStatus.SCHEDULED
    assert result.season.playoff_end_date == date(2099, 9, 9)
    assert result.lifecycle.phase == "scheduled"
    assert result.lifecycle.can_archive is False
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].action == "season.publish"
    assert audit_logs[0].metadata_json["playoff_end_date"] == "2099-09-09"
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_publish_blocks_overlapping_published_lifecycle_season() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    season = _season(actor_user_id, set_record.id)
    participant = _participant(season.id, actor_user_id)
    conflict = _season(
        uuid.uuid4(),
        set_record.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2099, 6, 15),
        season_end_date=date(2099, 9, 1),
        playoff_start_date=date(2099, 9, 8),
        playoff_end_date=date(2099, 9, 15),
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [participant],
            [set_record],
            [conflict],
        ]
    )

    with pytest.raises(SeasonConflictError):
        asyncio.run(
            publish_season(
                db,
                season_id=season.id,
                actor_user_id=actor_user_id,
                actor_is_admin=False,
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_published_season_locks_selected_set_changes() -> None:
    actor_user_id = uuid.uuid4()
    original_set = _set_record()
    replacement_set = _set_record(code="new")
    season = _season(
        actor_user_id,
        original_set.id,
        status=SeasonStatus.SCHEDULED,
        published_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        published_by_user_id=actor_user_id,
    )
    participant = _participant(season.id, actor_user_id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [participant],
            [replacement_set],
        ]
    )

    with pytest.raises(SeasonValidationError) as exc_info:
        asyncio.run(
            publish_locked_update(
                db,
                season=season,
                actor_user_id=actor_user_id,
                replacement_set_id=replacement_set.id,
            )
        )

    assert exc_info.value.code == "selected_set_locked"
    assert db.commit_count == 0
    assert db.rollback_count == 1


async def publish_locked_update(
    db: FakeSeasonSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    replacement_set_id: uuid.UUID,
) -> object:
    return await update_season_settings(
        db,
        season_id=season.id,
        actor_user_id=actor_user_id,
        actor_is_admin=False,
        selected_set_id=replacement_set_id,
        name=None,
        description=None,
        description_is_set=False,
        season_start_date=season.season_start_date,
        week_start_day=season.week_start_day,
        business_timezone=season.business_timezone,
        join_policy=season.join_policy,
        season_end_date=season.season_end_date,
        playoff_start_date=season.playoff_start_date,
        playoff_end_date=season.playoff_end_date,
        playoff_slots=season.playoff_slots,
        participant_limit=season.participant_limit,
        deck_minimum_size=season.deck_minimum_size,
        initial_pack_count=season.initial_pack_count,
        season_pack_count=season.season_pack_count,
        max_copies_per_card=season.max_copies_per_card,
        visibility=season.visibility,
    )


def test_archive_marks_completed_season_and_records_snapshot_hook_metadata() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    season = _season(
        actor_user_id,
        set_record.id,
        status=SeasonStatus.COMPLETED,
        season_start_date=date(2025, 1, 4),
        season_end_date=date(2025, 3, 29),
        playoff_start_date=date(2025, 4, 5),
        playoff_end_date=date(2025, 4, 13),
        published_at=datetime(2025, 1, 1, 12, 0, tzinfo=UTC),
        published_by_user_id=actor_user_id,
    )
    participant = _participant(season.id, actor_user_id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [participant],
            [set_record],
            [participant],
            [],
            [],
            [],
            [],
        ]
    )

    result = asyncio.run(
        archive_season(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=False,
            request_id="request-123",
        )
    )

    assert result.season.status is SeasonStatus.ARCHIVED
    assert result.season.archived_by_user_id == actor_user_id
    assert result.season.regular_season_finalized_by_user_id == actor_user_id
    assert result.lifecycle.phase == "archived"
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].action == "season.archive"
    assert audit_logs[0].metadata_json["snapshot_hooks"] == ["regular_season", "playoffs"]
    assert db.commit_count == 1
    assert db.rollback_count == 0
