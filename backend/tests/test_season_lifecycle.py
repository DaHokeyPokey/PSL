from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any, cast

import pytest
from sqlalchemy.sql.expression import ClauseElement

from app.modules.audit.models import AuditLog
from app.modules.cards.models import ScryfallSet
from app.modules.seasons import lifecycle as season_lifecycle
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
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
        "status": SeasonStatus.DRAFT,
        "created_by_user_id": actor_user_id,
        "selected_set_id": set_id,
        "secondary_selected_set_id": None,
        "season_start_date": date(2099, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "season_end_date": date(2099, 8, 31),
        "playoff_start_date": date(2099, 9, 7),
        "playoff_end_date": None,
        "playoff_slots": 4,
        "participant_limit": 8,
        "include_commissioner_as_member": True,
        "deck_minimum_size": 40,
        "initial_pack_count": 6,
        "season_pack_count": 15,
        "secondary_season_pack_count": 0,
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
    db = FakeSeasonSession(execute_results=[[]])

    result = asyncio.run(
        season_lifecycle.create_season(
            db,
            actor_user_id=actor_user_id,
            name="Draft Season",
            selected_set_id=None,
            secondary_selected_set_id=None,
            season_start_date=None,
            season_end_date=None,
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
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
        "playoff_end_date_required",
    )
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_create_season_rejects_duplicate_name_across_all_seasons() -> None:
    actor_user_id = uuid.uuid4()
    existing = _season(uuid.uuid4(), None, name=" Friday Sealed ")
    db = FakeSeasonSession(execute_results=[[existing]])

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
        asyncio.run(
            season_lifecycle.create_season(
                db,
                actor_user_id=actor_user_id,
                name="friday sealed",
                selected_set_id=None,
                secondary_selected_set_id=None,
                season_start_date=None,
                season_end_date=None,
                playoff_start_date=None,
                playoff_end_date=None,
                playoff_slots=4,
                participant_limit=8,
                deck_minimum_size=40,
                initial_pack_count=6,
                season_pack_count=15,
                secondary_season_pack_count=0,
                max_copies_per_card=None,
                week_start_day=WeekDay.SATURDAY,
                business_timezone="America/New_York",
            )
        )

    assert exc_info.value.code == "season_name_not_unique"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_update_season_settings_rejects_duplicate_name_across_all_seasons() -> None:
    actor_user_id = uuid.uuid4()
    season = _season(actor_user_id, None, name="Draft Alpha")
    participant = _participant(season.id, actor_user_id)
    duplicate = _season(uuid.uuid4(), None, name="Friday Sealed", status=SeasonStatus.SCHEDULED)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [participant],
            [],
            [participant],
            [],
            [duplicate],
        ]
    )

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
        asyncio.run(
            season_lifecycle.update_season_settings(
                db,
                season_id=season.id,
                actor_user_id=actor_user_id,
                actor_is_admin=False,
                selected_set_id=None,
                secondary_selected_set_id=None,
                name=" friday sealed ",
                season_start_date=season.season_start_date,
                week_start_day=season.week_start_day,
                business_timezone=season.business_timezone,
                season_end_date=season.season_end_date,
                playoff_start_date=season.playoff_start_date,
                playoff_end_date=season.playoff_end_date,
                playoff_slots=season.playoff_slots,
                participant_limit=season.participant_limit,
                deck_minimum_size=season.deck_minimum_size,
                initial_pack_count=season.initial_pack_count,
                season_pack_count=season.season_pack_count,
                secondary_season_pack_count=season.secondary_season_pack_count,
                max_copies_per_card=season.max_copies_per_card,
            )
        )

    assert exc_info.value.code == "season_name_not_unique"
    assert season.name == "Draft Alpha"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_publish_sets_scheduled_status_with_complete_dates() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    season = _season(
        actor_user_id,
        set_record.id,
        playoff_start_date=date(2099, 9, 1),
        playoff_end_date=date(2099, 9, 9),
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
            [],
        ]
    )

    result = asyncio.run(
        season_lifecycle.publish_season(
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


def test_publish_allows_historical_import_without_committing() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    season = _season(
        actor_user_id,
        set_record.id,
        season_start_date=date(2020, 1, 4),
        season_end_date=date(2020, 2, 1),
        playoff_start_date=date(2020, 2, 2),
        playoff_end_date=date(2020, 2, 9),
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
            [],
        ]
    )

    result = asyncio.run(
        season_lifecycle.publish_season(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=False,
            allow_historical_start=True,
            commit=False,
        )
    )

    assert result.season.status is SeasonStatus.ACTIVE
    assert db.commit_count == 0
    assert db.rollback_count == 0


def test_publish_requires_playoff_end_date() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    season = _season(actor_user_id, set_record.id, playoff_end_date=None)
    participant = _participant(season.id, actor_user_id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [participant],
        ]
    )

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
        asyncio.run(
            season_lifecycle.publish_season(
                db,
                season_id=season.id,
                actor_user_id=actor_user_id,
                actor_is_admin=False,
            )
        )

    assert exc_info.value.code == "season_publish_blocked"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_publish_rejects_playoff_overlap_with_regular_season() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    season = _season(
        actor_user_id,
        set_record.id,
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 8, 31),
        playoff_end_date=date(2099, 9, 7),
    )
    participant = _participant(season.id, actor_user_id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [participant],
            [set_record],
        ]
    )

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
        asyncio.run(
            season_lifecycle.publish_season(
                db,
                season_id=season.id,
                actor_user_id=actor_user_id,
                actor_is_admin=False,
            )
        )

    assert exc_info.value.code == "invalid_lifecycle_dates"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_publish_blocks_overlapping_published_lifecycle_season() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    season = _season(actor_user_id, set_record.id, playoff_end_date=date(2099, 9, 15))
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

    with pytest.raises(season_services.SeasonConflictError):
        asyncio.run(
            season_lifecycle.publish_season(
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
            [],
        ]
    )

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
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
    return await season_lifecycle.update_season_settings(
        db,
        season_id=season.id,
        actor_user_id=actor_user_id,
        actor_is_admin=False,
        selected_set_id=replacement_set_id,
        secondary_selected_set_id=season.secondary_selected_set_id,
        name=None,
        season_start_date=season.season_start_date,
        week_start_day=season.week_start_day,
        business_timezone=season.business_timezone,
        season_end_date=season.season_end_date,
        playoff_start_date=season.playoff_start_date,
        playoff_end_date=season.playoff_end_date,
        playoff_slots=season.playoff_slots,
        participant_limit=season.participant_limit,
        deck_minimum_size=season.deck_minimum_size,
        initial_pack_count=season.initial_pack_count,
        season_pack_count=season.season_pack_count,
        secondary_season_pack_count=season.secondary_season_pack_count,
        max_copies_per_card=season.max_copies_per_card,
    )


class PublishedScheduleSession(FakeSeasonSession):
    """Answers the published-schedule lookup; every other query stays in queue order."""

    def __init__(
        self,
        execute_results: list[list[object]],
        *,
        has_published_schedule: bool = True,
    ) -> None:
        super().__init__(execute_results)
        self.has_published_schedule = has_published_schedule
        self.statements: list[str] = []
        self.published_lookups = 0

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.statements.append(str(statement))
        if "season_schedules" in self.statements[-1]:
            self.published_lookups += 1
            return FakeExecuteResult([uuid.uuid4()] if self.has_published_schedule else [])
        return await super().execute(statement)


def _duplicate_name_session(season: Season, set_record: ScryfallSet) -> PublishedScheduleSession:
    participant = _participant(season.id, season.created_by_user_id)
    duplicate = _season(uuid.uuid4(), None, name="Friday Sealed", status=SeasonStatus.SCHEDULED)
    return PublishedScheduleSession(
        execute_results=[
            [season],
            [participant],
            [set_record],
            [],
            [participant],
            [],
            [duplicate],
        ]
    )


async def _rename_with_commissioner_counting(
    db: FakeSeasonSession,
    *,
    season: Season,
    include_commissioner_as_member: bool,
) -> object:
    return await season_lifecycle.update_season_settings(
        db,
        season_id=season.id,
        actor_user_id=season.created_by_user_id,
        actor_is_admin=False,
        selected_set_id=season.selected_set_id,
        secondary_selected_set_id=season.secondary_selected_set_id,
        name="Friday Sealed",
        season_start_date=season.season_start_date,
        week_start_day=season.week_start_day,
        business_timezone=season.business_timezone,
        season_end_date=season.season_end_date,
        playoff_start_date=season.playoff_start_date,
        playoff_end_date=season.playoff_end_date,
        playoff_slots=season.playoff_slots,
        participant_limit=season.participant_limit,
        deck_minimum_size=season.deck_minimum_size,
        initial_pack_count=season.initial_pack_count,
        season_pack_count=season.season_pack_count,
        secondary_season_pack_count=season.secondary_season_pack_count,
        max_copies_per_card=season.max_copies_per_card,
        include_commissioner_as_member=include_commissioner_as_member,
    )


@pytest.mark.parametrize("currently_included", [False, True])
def test_commissioner_member_count_is_locked_once_a_schedule_is_published(
    currently_included: bool,
) -> None:
    set_record = _set_record()
    season = _season(
        uuid.uuid4(),
        set_record.id,
        status=SeasonStatus.SCHEDULED,
        include_commissioner_as_member=currently_included,
    )
    db = _duplicate_name_session(season, set_record)

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
        asyncio.run(
            _rename_with_commissioner_counting(
                db,
                season=season,
                include_commissioner_as_member=not currently_included,
            )
        )

    assert exc_info.value.code == "commissioner_member_count_locked"
    assert season.include_commissioner_as_member is currently_included
    assert "FOR UPDATE" in db.statements[0]
    assert db.commit_count == 0


def test_other_settings_stay_editable_once_a_schedule_is_published() -> None:
    set_record = _set_record()
    season = _season(uuid.uuid4(), set_record.id, status=SeasonStatus.SCHEDULED)
    db = _duplicate_name_session(season, set_record)

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
        asyncio.run(
            _rename_with_commissioner_counting(
                db,
                season=season,
                include_commissioner_as_member=True,
            )
        )

    # Reaching the later name check proves an unchanged flag isn't blocked.
    assert exc_info.value.code == "season_name_not_unique"
    assert db.published_lookups == 0


def _full_season_with_pending_invite(
    *,
    has_published_schedule: bool,
    invite_expires_at: datetime | None = None,
) -> tuple[Season, PublishedScheduleSession]:
    set_record = _set_record()
    season = _season(
        uuid.uuid4(),
        set_record.id,
        status=SeasonStatus.SCHEDULED,
        participant_limit=4,
    )
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=uuid.uuid4(),
        invited_by_user_id=season.created_by_user_id,
        token_hash="sha256:pending",
        status=SeasonInviteStatus.PENDING,
        expires_at=invite_expires_at or datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2099, 5, 1, 12, 0, tzinfo=UTC),
    )
    duplicate = _season(uuid.uuid4(), None, name="Friday Sealed", status=SeasonStatus.SCHEDULED)
    db = PublishedScheduleSession(
        execute_results=[
            [season],
            [_participant(season.id, season.created_by_user_id)],
            [set_record],
            [],
            [_participant(season.id, uuid.uuid4()) for _ in range(4)],
            [invite],
            [duplicate],
        ],
        has_published_schedule=has_published_schedule,
    )
    return season, db


def test_pending_invites_stop_holding_slots_once_a_schedule_is_published() -> None:
    season, db = _full_season_with_pending_invite(has_published_schedule=True)

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
        asyncio.run(
            _rename_with_commissioner_counting(
                db,
                season=season,
                include_commissioner_as_member=True,
            )
        )

    # Reaching the later name check proves the capacity check passed.
    assert exc_info.value.code == "season_name_not_unique"


def test_pending_invites_hold_slots_before_a_schedule_is_published() -> None:
    season, db = _full_season_with_pending_invite(has_published_schedule=False)

    with pytest.raises(season_services.SeasonCapacityError):
        asyncio.run(
            _rename_with_commissioner_counting(
                db,
                season=season,
                include_commissioner_as_member=True,
            )
        )


def test_expired_invites_do_not_hold_slots_before_a_schedule_is_published() -> None:
    season, db = _full_season_with_pending_invite(
        has_published_schedule=False,
        invite_expires_at=datetime(2020, 1, 1, 12, 0, tzinfo=UTC),
    )

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
        asyncio.run(
            _rename_with_commissioner_counting(
                db,
                season=season,
                include_commissioner_as_member=True,
            )
        )

    # Reaching the later name check proves the capacity check passed.
    assert exc_info.value.code == "season_name_not_unique"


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
            [],
        ]
    )

    result = asyncio.run(
        season_lifecycle.archive_season(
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


@pytest.mark.parametrize(
    ("player_count", "playoff_end_date"),
    [
        (2, date(2099, 9, 8)),
        (3, date(2099, 9, 15)),
        (4, date(2099, 9, 15)),
        (5, date(2099, 9, 22)),
        (6, date(2099, 9, 22)),
        (8, date(2099, 9, 22)),
        (9, date(2099, 9, 29)),
        (16, date(2099, 9, 29)),
        (17, date(2099, 10, 6)),
    ],
)
def test_derived_playoff_end_date_counts_every_playoff_week_including_a_play_in(
    player_count: int,
    playoff_end_date: date,
) -> None:
    assert (
        season_services.derive_playoff_end_date(
            playoff_start_date=date(2099, 9, 7),
            player_count=player_count,
        )
        == playoff_end_date
    )


def test_season_dates_without_a_playoff_end_date_follow_the_participant_limit() -> None:
    # Nine players: a play-in, then three rounds of an eight-player bracket.
    season = _season(
        uuid.uuid4(),
        None,
        status=SeasonStatus.ACTIVE,
        playoff_slots=2,
        participant_limit=9,
    )

    assert season_lifecycle._season_completion_date(season) == date(2099, 9, 29)
    assert season_shared._season_lifecycle_window(season) == (date(2099, 6, 1), date(2099, 10, 6))
    lifecycle = season_shared._lifecycle_state(season, now=datetime(2099, 7, 1, 12, 0, tzinfo=UTC))
    assert lifecycle.auto_archive_due_at == date(2099, 10, 6)


def test_settings_save_refuses_a_playoff_end_date_before_the_generated_bracket_ends() -> None:
    actor_user_id = uuid.uuid4()
    # Generating a nine-player bracket moved the end from 2099-09-22 to 09-29; a tab loaded
    # before that still sends 09-22 along with an unrelated change.
    season = _season(
        actor_user_id,
        None,
        status=SeasonStatus.ACTIVE,
        playoff_end_date=date(2099, 9, 29),
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_participant(season.id, actor_user_id)],
            [],
            # The start of the bracket's last round.
            [date(2099, 9, 28)],
        ]
    )

    with pytest.raises(season_services.SeasonServiceError) as raised:
        asyncio.run(
            season_lifecycle.update_season_settings(
                db,
                season_id=season.id,
                actor_user_id=actor_user_id,
                actor_is_admin=False,
                selected_set_id=None,
                secondary_selected_set_id=None,
                name=None,
                season_start_date=season.season_start_date,
                week_start_day=season.week_start_day,
                business_timezone=season.business_timezone,
                season_end_date=season.season_end_date,
                playoff_start_date=season.playoff_start_date,
                playoff_end_date=date(2099, 9, 22),
                playoff_slots=season.playoff_slots,
                participant_limit=season.participant_limit,
                deck_minimum_size=45,
                initial_pack_count=season.initial_pack_count,
                season_pack_count=season.season_pack_count,
                secondary_season_pack_count=season.secondary_season_pack_count,
                max_copies_per_card=season.max_copies_per_card,
            )
        )

    assert (raised.value.status_code, raised.value.code) == (409, "playoff_end_date_before_bracket")
    assert "runs until Tue, Sep 29, 2099, so" in raised.value.message
    assert "Refresh" in raised.value.message
    assert season.playoff_end_date == date(2099, 9, 29)
    assert season.deck_minimum_size == 40
    assert db.commit_count == 0
    assert db.rollback_count == 1


class ScheduleRoundsSession(FakeSeasonSession):
    """Answers schedule and round lookups from the given rows; other queries stay in queue order."""

    def __init__(
        self,
        execute_results: list[list[object]],
        *,
        schedules: list[SeasonSchedule],
        rounds: list[SeasonScheduleRound],
    ) -> None:
        super().__init__(execute_results)
        self.schedules = schedules
        self.rounds = rounds

    async def execute(self, statement: object) -> FakeExecuteResult:
        sql = str(statement)
        params = cast(ClauseElement, statement).compile().params
        if sql.startswith("SELECT season_schedules."):
            return FakeExecuteResult(
                [schedule for schedule in self.schedules if schedule.kind is params["kind_1"]]
            )
        if sql.startswith("SELECT season_schedule_rounds."):
            return FakeExecuteResult(
                [
                    round_record
                    for round_record in self.rounds
                    if round_record.schedule_id in params["schedule_id_1"]
                ]
            )
        if sql.startswith("SELECT max(season_schedule_rounds.round_start_date)"):
            # The start of the stored bracket's last round.
            last_round_start = max(
                round_record.round_start_date
                for round_record in self.rounds
                if round_record.round_start_date is not None
            )
            return FakeExecuteResult([last_round_start])
        return await super().execute(statement)


def _schedule(
    season: Season,
    *,
    kind: SeasonScheduleKind,
    status: SeasonScheduleStatus,
    first_round_start: date | None,
) -> tuple[SeasonSchedule, list[SeasonScheduleRound]]:
    schedule = SeasonSchedule(
        id=uuid.uuid4(), season_id=season.id, kind=kind, status=status, version=1
    )
    rounds = [
        SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            round_number=round_number,
            label=f"Round {round_number}",
            round_start_date=(
                first_round_start + timedelta(weeks=round_number - 1)
                if first_round_start is not None
                else None
            ),
        )
        for round_number in range(1, 4)
    ]
    return schedule, rounds


def _save_queue(season: Season) -> list[list[object]]:
    commissioner = _participant(season.id, season.created_by_user_id)
    # Season, commissioner, additional sets, members, invites, window conflicts, set delete,
    # current rules.
    return [[season], [commissioner], [], [commissioner], [], [], [], []]


def _dates_session(
    season: Season,
    *schedules: tuple[SeasonSchedule, list[SeasonScheduleRound]],
) -> ScheduleRoundsSession:
    return ScheduleRoundsSession(
        execute_results=_save_queue(season),
        schedules=[schedule for schedule, _ in schedules],
        rounds=[round_record for _, rounds in schedules for round_record in rounds],
    )


async def _save_settings(db: FakeSeasonSession, season: Season, **changes: Any) -> object:
    settings: dict[str, Any] = {
        "selected_set_id": season.selected_set_id,
        "secondary_selected_set_id": season.secondary_selected_set_id,
        "name": None,
        "season_start_date": season.season_start_date,
        "week_start_day": season.week_start_day,
        "business_timezone": season.business_timezone,
        "season_end_date": season.season_end_date,
        "playoff_start_date": season.playoff_start_date,
        "playoff_end_date": season.playoff_end_date,
        "playoff_slots": season.playoff_slots,
        "participant_limit": season.participant_limit,
        "deck_minimum_size": season.deck_minimum_size,
        "initial_pack_count": season.initial_pack_count,
        "season_pack_count": season.season_pack_count,
        "secondary_season_pack_count": season.secondary_season_pack_count,
        "max_copies_per_card": season.max_copies_per_card,
    }
    return await season_lifecycle.update_season_settings(
        db,
        season_id=season.id,
        actor_user_id=season.created_by_user_id,
        actor_is_admin=False,
        **{**settings, **changes},
    )


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"season_start_date": date(2099, 6, 8)}, "season_dates_locked_by_schedule"),
        ({"season_start_date": None}, "season_dates_locked_by_schedule"),
        ({"week_start_day": WeekDay.SUNDAY}, "season_dates_locked_by_schedule"),
        ({"playoff_start_date": date(2099, 9, 14)}, "playoff_dates_locked_by_bracket"),
        ({"playoff_start_date": None}, "playoff_dates_locked_by_bracket"),
    ],
)
def test_published_schedules_lock_the_dates_their_rounds_follow(
    changes: dict[str, object],
    code: str,
) -> None:
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED)
    db = _dates_session(
        season,
        _schedule(
            season,
            kind=SeasonScheduleKind.REGULAR_SEASON,
            status=SeasonScheduleStatus.PUBLISHED,
            first_round_start=date(2099, 6, 1),
        ),
        _schedule(
            season,
            kind=SeasonScheduleKind.PLAYOFF,
            status=SeasonScheduleStatus.PUBLISHED,
            first_round_start=date(2099, 9, 7),
        ),
    )
    round_dates = [round_record.round_start_date for round_record in db.rounds]

    with pytest.raises(season_services.SeasonValidationError) as raised:
        asyncio.run(_save_settings(db, season, **changes))

    assert raised.value.code == code
    assert [round_record.round_start_date for round_record in db.rounds] == round_dates
    assert (season.season_start_date, season.week_start_day, season.playoff_start_date) == (
        date(2099, 6, 1),
        WeekDay.SATURDAY,
        date(2099, 9, 7),
    )
    assert db.commit_count == 0


def test_start_date_still_changes_before_any_schedule_exists() -> None:
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED)
    db = _dates_session(season)

    asyncio.run(_save_settings(db, season, season_start_date=date(2099, 6, 8)))

    assert season.season_start_date == date(2099, 6, 8)
    assert db.commit_count == 1


def test_a_draft_schedule_moves_with_the_season_start_date() -> None:
    # A draft season can already hold a draft schedule.
    season = _season(uuid.uuid4(), None, status=SeasonStatus.DRAFT)
    db = _dates_session(
        season,
        _schedule(
            season,
            kind=SeasonScheduleKind.REGULAR_SEASON,
            status=SeasonScheduleStatus.DRAFT,
            first_round_start=date(2099, 6, 1),
        ),
    )

    asyncio.run(_save_settings(db, season, season_start_date=date(2099, 6, 8)))

    assert season.season_start_date == date(2099, 6, 8)
    assert [round_record.round_start_date for round_record in db.rounds] == [
        date(2099, 6, 8),
        date(2099, 6, 15),
        date(2099, 6, 22),
    ]
    assert db.commit_count == 1


def test_an_unset_start_date_can_be_set_again_once_its_schedule_is_published() -> None:
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED)
    schedule, rounds = _schedule(
        season,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.DRAFT,
        first_round_start=date(2099, 6, 1),
    )
    db = _dates_session(season, (schedule, rounds))
    # Clearing the start leaves the draft's rounds undated, and publishing doesn't check dates.
    asyncio.run(_save_settings(db, season, season_start_date=None))
    assert [round_record.round_start_date for round_record in rounds] == [None, None, None]
    schedule.status = SeasonScheduleStatus.PUBLISHED

    db.execute_results = _save_queue(season)
    asyncio.run(_save_settings(db, season, season_start_date=date(2099, 6, 1)))

    assert season.season_start_date == date(2099, 6, 1)
    assert [round_record.round_start_date for round_record in rounds] == [
        date(2099, 6, 1),
        date(2099, 6, 8),
        date(2099, 6, 15),
    ]
    assert db.commit_count == 2


def test_a_week_day_change_alone_cannot_clear_published_round_dates() -> None:
    # Older data: a published schedule kept its round dates after the start date was cleared.
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED, season_start_date=None)
    db = _dates_session(
        season,
        _schedule(
            season,
            kind=SeasonScheduleKind.REGULAR_SEASON,
            status=SeasonScheduleStatus.PUBLISHED,
            first_round_start=date(2099, 6, 1),
        ),
    )

    with pytest.raises(season_services.SeasonValidationError) as raised:
        asyncio.run(_save_settings(db, season, week_start_day=WeekDay.SUNDAY))

    assert raised.value.code == "season_dates_locked_by_schedule"
    assert [round_record.round_start_date for round_record in db.rounds] == [
        date(2099, 6, 1),
        date(2099, 6, 8),
        date(2099, 6, 15),
    ]
    assert season.week_start_day is WeekDay.SATURDAY
    assert db.commit_count == 0


def _season_with_draft_bracket() -> tuple[Season, ScheduleRoundsSession]:
    season = _season(
        uuid.uuid4(),
        None,
        status=SeasonStatus.ACTIVE,
        playoff_start_date=date(2099, 9, 14),
        playoff_end_date=date(2099, 9, 29),
    )
    db = _dates_session(
        season,
        (
            _schedule(
                season,
                kind=SeasonScheduleKind.REGULAR_SEASON,
                status=SeasonScheduleStatus.PUBLISHED,
                first_round_start=date(2099, 6, 1),
            )[0],
            [],
        ),
        _schedule(
            season,
            kind=SeasonScheduleKind.PLAYOFF,
            status=SeasonScheduleStatus.DRAFT,
            first_round_start=date(2099, 9, 14),
        ),
    )
    return season, db


def test_a_draft_bracket_moves_with_the_playoff_start_date() -> None:
    season, db = _season_with_draft_bracket()

    # Both dates move a week earlier; the moved bracket still ends in time.
    asyncio.run(
        _save_settings(
            db,
            season,
            playoff_start_date=date(2099, 9, 7),
            playoff_end_date=date(2099, 9, 22),
        )
    )

    assert (season.playoff_start_date, season.playoff_end_date) == (
        date(2099, 9, 7),
        date(2099, 9, 22),
    )
    assert [round_record.round_start_date for round_record in db.rounds] == [
        date(2099, 9, 7),
        date(2099, 9, 14),
        date(2099, 9, 21),
    ]
    assert db.commit_count == 1


def test_a_moved_draft_bracket_must_still_end_by_the_playoff_end_date() -> None:
    season, db = _season_with_draft_bracket()

    with pytest.raises(season_services.SeasonServiceError) as raised:
        asyncio.run(_save_settings(db, season, playoff_start_date=date(2099, 9, 21)))

    assert (raised.value.status_code, raised.value.code) == (409, "playoff_end_date_before_bracket")
    # Its last round would start 2099-10-05.
    assert "runs until Tue, Oct 6, 2099, so" in raised.value.message
    assert [round_record.round_start_date for round_record in db.rounds] == [
        date(2099, 9, 14),
        date(2099, 9, 21),
        date(2099, 9, 28),
    ]
    assert season.playoff_start_date == date(2099, 9, 14)
    assert db.commit_count == 0


def test_an_unset_playoff_start_date_can_be_set_under_a_published_bracket() -> None:
    season = _season(uuid.uuid4(), None, status=SeasonStatus.ACTIVE, playoff_start_date=None)
    db = _dates_session(
        season,
        _schedule(
            season,
            kind=SeasonScheduleKind.PLAYOFF,
            status=SeasonScheduleStatus.PUBLISHED,
            first_round_start=None,
        ),
    )

    # The newly dated bracket must still end by the playoff end date.
    with pytest.raises(season_services.SeasonServiceError) as raised:
        asyncio.run(
            _save_settings(
                db,
                season,
                playoff_start_date=date(2099, 9, 14),
                playoff_end_date=date(2099, 9, 22),
            )
        )
    assert raised.value.code == "playoff_end_date_before_bracket"
    assert [round_record.round_start_date for round_record in db.rounds] == [None, None, None]

    db.execute_results = _save_queue(season)
    asyncio.run(
        _save_settings(
            db,
            season,
            playoff_start_date=date(2099, 9, 14),
            playoff_end_date=date(2099, 9, 29),
        )
    )

    assert season.playoff_start_date == date(2099, 9, 14)
    assert [round_record.round_start_date for round_record in db.rounds] == [
        date(2099, 9, 14),
        date(2099, 9, 21),
        date(2099, 9, 28),
    ]
    assert db.commit_count == 1
