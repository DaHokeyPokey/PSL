from __future__ import annotations

import asyncio
import inspect
import re
import uuid
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy.sql.expression import ClauseElement

from app.modules.audit.models import AuditLog
from app.modules.cards.models import ScryfallSet
from app.modules.cards.scryfall_sync import SCRYFALL_SYNC_LOCK_KEY
from app.modules.sandbox.services import SANDBOX_CLOCK_LOCK_KEY
from app.modules.seasons import lifecycle as season_lifecycle
from app.modules.seasons import playoffs as season_playoffs
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    Notification,
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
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
from app.modules.users.models import User, UserStatus
from app.modules.vault import services as card_pool_services
from tests.support.real_world import SEASON_NAMES
from tests.support.season_api_fixtures import (
    LARGEST_PACK_TOTAL_SQL,
    PUBLISHED_SCHEDULE_LAST_ROUND_SQL,
    SEASON_PLAY_STARTED_SQL,
    SEASON_WINDOW_LOCK_SQL,
)
from tests.support.season_api_fixtures import FakeExecuteResult as LenientExecuteResult
from tests.support.season_api_fixtures import FakeSeasonSession as LenientSeasonSession
from tests.test_profile_services import _season_progress_world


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
    # Whether the season's play has started, as Cancel season asks it (#910).
    play_started = False

    def __init__(self, execute_results: list[list[object]] | None = None) -> None:
        self.execute_results = execute_results or []
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        if str(statement).startswith(LARGEST_PACK_TOTAL_SQL):
            return FakeExecuteResult([0])
        if str(statement).startswith(SEASON_PLAY_STARTED_SQL):
            return FakeExecuteResult([self.play_started])
        if str(statement).startswith((PUBLISHED_SCHEDULE_LAST_ROUND_SQL, SEASON_WINDOW_LOCK_SQL)):
            return FakeExecuteResult([])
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
        # A Monday: a season starts on its week start day (#600).
        "season_start_date": date(2099, 6, 1),
        "week_start_day": WeekDay.MONDAY,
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
        # The settings version a page loads (#909).
        "updated_at": datetime(2099, 1, 1, 12, 0, 0, 123456, tzinfo=UTC),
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


@pytest.mark.parametrize(
    "name",
    [
        pytest.param(
            name,
            marks=pytest.mark.xfail(
                strict=True,
                reason="#913: casefold turns ß into ss but SQL lower keeps ß, so the name never "
                "matches the season that has it",
            )
            if "ß" in name
            else [],
        )
        for name in SEASON_NAMES
    ],
)
def test_a_real_world_season_name_is_taken_by_the_season_with_that_name(name: str) -> None:
    world = _season_progress_world()
    world.season.name = name
    world.db.session.commit()

    with pytest.raises(season_services.SeasonValidationError) as exc_info:
        asyncio.run(season_shared._validate_unique_season_name(world.db, name=name))
    # The season's own name never blocks a save of that season.
    asyncio.run(
        season_shared._validate_unique_season_name(
            world.db, name=name, exclude_season_id=world.season.id
        )
    )

    assert exc_info.value.code == "season_name_not_unique"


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
                settings_version=season.updated_at,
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
            # The season's additional sets: none.
            [],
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
    assert result.season.catch_up is False
    assert result.season.playoff_end_date == date(2099, 9, 9)
    assert result.lifecycle.phase == "scheduled"
    assert result.lifecycle.can_archive is False
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].action == "season.publish"
    assert audit_logs[0].metadata_json["playoff_end_date"] == "2099-09-09"
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_publish_with_a_past_start_opens_catch_up_without_committing() -> None:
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
            # The season's additional sets: none.
            [],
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
            commit=False,
        )
    )

    assert result.season.status is SeasonStatus.ACTIVE
    assert (result.season.catch_up, result.season.in_catch_up) == (True, True)
    assert db.commit_count == 0
    assert db.rollback_count == 0


def test_publish_with_a_start_of_today_does_not_enter_catch_up() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    today = season_shared._business_today()
    season = _season(
        actor_user_id,
        set_record.id,
        season_start_date=today,
        season_end_date=today + timedelta(weeks=4),
        playoff_start_date=today + timedelta(weeks=5),
        playoff_end_date=today + timedelta(weeks=6),
    )
    participant = _participant(season.id, actor_user_id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [participant],
            [set_record],
            # The season's additional sets: none.
            [],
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
            db, season_id=season.id, actor_user_id=actor_user_id, actor_is_admin=False
        )
    )

    assert result.season.status is SeasonStatus.ACTIVE
    assert (result.season.catch_up, result.season.in_catch_up) == (False, False)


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
    # The message names the missing setting (#563).
    assert exc_info.value.message == (
        "This season needs a playoff end date before it can be published."
    )
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_the_publish_refusal_names_every_missing_setting() -> None:
    # Each blocker names its setting, and several read as one list (#563).
    source = inspect.getsource(season_shared._publish_blockers)
    assert set(re.findall(r'blockers\.append\("(\w+)"\)', source)) == set(
        season_shared._PUBLISH_BLOCKER_MESSAGES
    )
    assert season_shared._publish_blocked_message(
        ("season_name_required", "selected_set_required", "playoff_end_date_required")
    ) == "This season needs a name, a set and a playoff end date before it can be published."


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
            # The season's additional sets: none.
            [],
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
            # The season's additional sets: none.
            [],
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


def test_the_overlap_check_takes_the_window_lock_before_it_reads_the_other_seasons() -> None:
    actor_user_id = uuid.uuid4()
    set_record = _set_record()
    season = _season(actor_user_id, set_record.id, playoff_end_date=date(2099, 9, 15))
    conflict = _season(uuid.uuid4(), set_record.id, status=SeasonStatus.ACTIVE)
    db = LenientSeasonSession(
        # The season, its commissioner, its set, its additional sets (none), the other seasons.
        [[season], [_participant(season.id, actor_user_id)], [set_record], [], [conflict]]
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

    own_row, *_, lock, others = cast(list[Any], db.executed_statements)
    assert str(own_row).endswith("FOR UPDATE")
    assert str(lock).startswith(SEASON_WINDOW_LOCK_SQL)
    assert lock.compile().params == {"lock_key": season_lifecycle.SEASON_WINDOW_LOCK_KEY}
    assert "FROM seasons" in str(others)
    # A season this session read before the lock must show what was committed since.
    assert others.get_execution_options()["populate_existing"] is True


def test_the_window_lock_shares_its_key_with_no_other_lock() -> None:
    assert season_lifecycle.SEASON_WINDOW_LOCK_KEY not in {
        SCRYFALL_SYNC_LOCK_KEY,
        SANDBOX_CLOCK_LOCK_KEY,
    }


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
        settings_version=season.updated_at,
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
        settings_version=season.updated_at,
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
    **season_overrides: object,
) -> tuple[Season, PublishedScheduleSession]:
    set_record = _set_record()
    season = _season(
        uuid.uuid4(),
        set_record.id,
        **{"status": SeasonStatus.SCHEDULED, "participant_limit": 4, **season_overrides},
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


@pytest.mark.parametrize(
    ("catch_up", "invites_hold_slots"),
    [
        pytest.param(False, False, id="joining-closed"),
        pytest.param(True, True, id="catch-up-still-joining"),
    ],
)
def test_pending_invites_hold_slots_only_while_joining_is_open(
    catch_up: bool, invites_hold_slots: bool
) -> None:
    # Three weeks in, past the week-1 cutoff, with no schedule yet: Accept refuses then (#637),
    # unless catch-up keeps joining open (#404).
    start = season_shared._business_today() - timedelta(weeks=3)
    season, db = _full_season_with_pending_invite(
        has_published_schedule=False,
        status=SeasonStatus.ACTIVE,
        catch_up=catch_up,
        season_start_date=start,
        week_start_day=_week_day_of(start),
        season_end_date=start + timedelta(weeks=8, days=-1),
        playoff_start_date=start + timedelta(weeks=10),
    )

    if invites_hold_slots:
        with pytest.raises(season_services.SeasonCapacityError):
            asyncio.run(
                _rename_with_commissioner_counting(
                    db, season=season, include_commissioner_as_member=True
                )
            )
    else:
        with pytest.raises(season_services.SeasonValidationError) as exc_info:
            asyncio.run(
                _rename_with_commissioner_counting(
                    db, season=season, include_commissioner_as_member=True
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
            # No pending invites to expire.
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


class InviteReadsSession(LenientSeasonSession):
    """Answers each read of the season's invites with `invites`; every other query stays in
    queue order."""

    def __init__(self, execute_results: list[list[object]], *, invites: list[SeasonInvite]) -> None:
        super().__init__(execute_results=execute_results)
        self.invites = invites

    async def execute(self, statement: object) -> LenientExecuteResult:
        if "FROM season_invites" in str(statement):
            return LenientExecuteResult(list(self.invites))
        return await super().execute(statement)


def _pending_invite(season: Season) -> SeasonInvite:
    now = datetime.now(UTC)
    return SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=uuid.uuid4(),
        invited_by_user_id=season.created_by_user_id,
        token_hash=f"sha256:{uuid.uuid4()}",
        status=SeasonInviteStatus.PENDING,
        # Inside its 7 days: only the season closing joining ends it.
        expires_at=now + timedelta(days=3),
        sent_at=now,
    )


def test_archiving_a_season_expires_its_pending_invites() -> None:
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
    )
    participant = _participant(season.id, actor_user_id)
    invite = _pending_invite(season)
    db = InviteReadsSession([[season], [participant], [set_record]], invites=[invite])

    asyncio.run(
        season_lifecycle.archive_season(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=False,
        )
    )

    # Kept as history in the archive's own commit (#953).
    assert invite.status is SeasonInviteStatus.EXPIRED
    assert db.commit_count == 1


@pytest.mark.parametrize(
    ("player_count", "playoff_end_date"),
    [
        # The last day of the final's week (#908).
        (2, date(2099, 9, 13)),
        (3, date(2099, 9, 20)),
        (4, date(2099, 9, 20)),
        (5, date(2099, 9, 27)),
        (6, date(2099, 9, 27)),
        (8, date(2099, 9, 27)),
        (9, date(2099, 10, 4)),
        (16, date(2099, 10, 4)),
        (17, date(2099, 10, 11)),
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

    assert season_lifecycle._season_completion_date(season) == date(2099, 10, 4)
    assert season_shared._season_lifecycle_window(season) == (date(2099, 6, 1), date(2099, 10, 11))
    lifecycle = season_shared._lifecycle_state(season, now=datetime(2099, 7, 1, 12, 0, tzinfo=UTC))
    assert lifecycle.auto_archive_due_at == date(2099, 10, 11)


@pytest.mark.parametrize(
    ("now", "phase", "can_archive"),
    [
        # New York is UTC-5 in February.
        pytest.param(datetime(2027, 2, 25, 17, 0, tzinfo=UTC), "playoffs", False, id="feb-25-noon"),
        pytest.param(datetime(2027, 2, 26, 17, 0, tzinfo=UTC), "playoffs", False, id="feb-26-noon"),
        pytest.param(
            datetime(2027, 2, 27, 4, 59, tzinfo=UTC), "playoffs", False, id="feb-26-23:59"
        ),
        pytest.param(
            datetime(2027, 2, 27, 5, 0, tzinfo=UTC), "archive_ready", True, id="feb-27-midnight"
        ),
        pytest.param(
            datetime(2027, 2, 27, 17, 0, tzinfo=UTC), "archive_ready", True, id="feb-27-noon"
        ),
    ],
)
def test_the_playoffs_run_until_the_last_day_of_the_final_week(
    now: datetime, phase: str, can_archive: bool
) -> None:
    # Nine players: a play-in, then three rounds; the final week runs 2027-02-20 to 02-26 (#908).
    season = _season(
        uuid.uuid4(),
        None,
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 11, 28),
        week_start_day=WeekDay.SATURDAY,
        season_end_date=date(2027, 1, 22),
        playoff_start_date=date(2027, 1, 30),
        participant_limit=9,
    )
    final_start = season_playoffs._round_start_date(season, 4)
    assert final_start == date(2027, 2, 20)
    assert season_shared._date_in_round(date(2027, 2, 25), first_day=final_start)

    lifecycle = season_shared._lifecycle_state(season, now=now)

    assert (lifecycle.phase, lifecycle.can_archive) == (phase, can_archive)
    assert lifecycle.auto_archive_due_at == date(2027, 3, 5)


@pytest.mark.parametrize(
    ("stored_status", "now", "expected"),
    [
        (
            SeasonStatus.COMPLETED,
            datetime(2099, 9, 10, 12, 0, tzinfo=UTC),
            (SeasonStatus.COMPLETED, "playoffs", False),
        ),
        (
            SeasonStatus.ACTIVE,
            datetime(2099, 9, 10, 12, 0, tzinfo=UTC),
            (SeasonStatus.ACTIVE, "playoffs", False),
        ),
        (
            SeasonStatus.COMPLETED,
            datetime(2099, 9, 16, 12, 0, tzinfo=UTC),
            (SeasonStatus.COMPLETED, "archive_ready", True),
        ),
    ],
    ids=[
        "finalized_before_the_playoff_end_date",
        "not_finalized_before_the_playoff_end_date",
        "finalized_after_the_playoff_end_date",
    ],
)
def test_a_finalized_season_reads_completed_while_its_phase_follows_the_dates(
    stored_status: SeasonStatus,
    now: datetime,
    expected: tuple[SeasonStatus, str, bool],
) -> None:
    # Finalizing the playoff final stores COMPLETED, often before the playoff end date (#640).
    season = _season(
        uuid.uuid4(),
        None,
        status=stored_status,
        playoff_end_date=date(2099, 9, 14),
    )

    lifecycle = season_shared._lifecycle_state(season, now=now)

    assert (lifecycle.status, lifecycle.phase, lifecycle.can_archive) == expected


def test_settings_save_refuses_a_playoff_end_date_before_the_generated_bracket_ends() -> None:
    actor_user_id = uuid.uuid4()
    # Generating a nine-player bracket moved the end from 2099-09-27 to 10-04; a tab loaded
    # before that still sends 09-27 along with an unrelated change.
    season = _season(
        actor_user_id,
        None,
        status=SeasonStatus.ACTIVE,
        playoff_end_date=date(2099, 10, 4),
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
                settings_version=season.updated_at,
                selected_set_id=None,
                secondary_selected_set_id=None,
                name=None,
                season_start_date=season.season_start_date,
                week_start_day=season.week_start_day,
                business_timezone=season.business_timezone,
                season_end_date=season.season_end_date,
                playoff_start_date=season.playoff_start_date,
                playoff_end_date=date(2099, 9, 27),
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
    assert "runs until Sun, Oct 4, 2099, so" in raised.value.message
    assert "Refresh" in raised.value.message
    assert season.playoff_end_date == date(2099, 10, 4)
    assert season.deck_minimum_size == 40
    assert db.commit_count == 0
    assert db.rollback_count == 1


class ScheduleRoundsSession(FakeSeasonSession):
    """Answers schedule, round and match lookups from the given rows; other queries stay in queue
    order."""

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
        self.matches: list[SeasonMatch] = []
        self.match_results: list[SeasonMatchResult] = []
        # The match and attempt of each result entry.
        self.entries: list[tuple[uuid.UUID, int]] = []

    async def execute(self, statement: object) -> FakeExecuteResult:
        sql = str(statement)
        params = cast(ClauseElement, statement).compile().params
        if sql.startswith("SELECT season_match_results."):
            return FakeExecuteResult(
                [
                    match_result
                    for match_result in self.match_results
                    if match_result.match_id in params["match_id_1"]
                ]
            )
        if sql.startswith("SELECT season_result_submissions."):
            return FakeExecuteResult(
                [entry for entry in self.entries if entry[0] in params["match_id_1"]]
            )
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
        if sql.startswith("SELECT season_matches."):
            return FakeExecuteResult(
                [match for match in self.matches if match.round_id in params["round_id_1"]]
            )
        if sql.startswith("SELECT max(season_schedule_rounds.round_start_date)"):
            # The start of the stored bracket's last round; NULL, as in SQL, without one.
            last_round_start = max(
                (
                    round_record.round_start_date
                    for round_record in self.rounds
                    if round_record.round_start_date is not None
                ),
                default=None,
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


async def _save_settings(
    db: FakeSeasonSession, season: Season, **changes: Any
) -> season_services.SeasonDetailResult:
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
        "settings_version": season.updated_at,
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
        WeekDay.MONDAY,
        date(2099, 9, 7),
    )
    assert db.commit_count == 0


def test_start_date_still_changes_before_any_schedule_exists() -> None:
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED)
    db = _dates_session(season)

    asyncio.run(_save_settings(db, season, season_start_date=date(2099, 6, 8)))

    assert season.season_start_date == date(2099, 6, 8)
    assert db.commit_count == 1


# A page opened before another device's save would put back what that save changed (#909).
@pytest.mark.parametrize(
    "version",
    [datetime(2099, 1, 1, 12, 0, 0, 123455, tzinfo=UTC), None],
    ids=["an older version", "no version"],
)
def test_a_settings_save_from_an_old_copy_changes_nothing_and_sends_no_notice(
    version: datetime | None,
) -> None:
    # Scheduled, so a pack change would tell its active player.
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED)
    loaded = season.updated_at
    db = _dates_session(season)

    with pytest.raises(season_services.SeasonServiceError) as raised:
        asyncio.run(_save_settings(db, season, season_pack_count=16, settings_version=version))

    assert (raised.value.status_code, raised.value.code, raised.value.message) == (
        409,
        "season_settings_stale",
        "These settings changed since you opened them. Check them and save again.",
    )
    assert (season.season_pack_count, season.updated_at) == (15, loaded)
    assert db.added == []
    assert (db.flush_count, db.commit_count) == (0, 0)


def test_a_settings_save_from_the_current_copy_saves_and_answers_its_new_version() -> None:
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED)
    loaded = season.updated_at
    db = _dates_session(season)

    detail = asyncio.run(_save_settings(db, season, season_pack_count=16, settings_version=loaded))

    assert detail.season.season_pack_count == 16
    # One round of pack notices, to the season's one active player.
    assert [(item.title, item.body) for item in db.added if isinstance(item, Notification)] == [
        ("Pack totals changed", "Season packs changed from 15 to 16.")
    ]
    saved = detail.season.updated_at
    assert saved != loaded
    # The page keeps the version its save answered, so its next save goes through.
    db.execute_results = _save_queue(season)
    asyncio.run(_save_settings(db, season, deck_minimum_size=41, settings_version=saved))
    assert season.deck_minimum_size == 41
    # The version from before is old now.
    db.execute_results = _save_queue(season)
    with pytest.raises(season_services.SeasonServiceError) as raised:
        asyncio.run(_save_settings(db, season, deck_minimum_size=60, settings_version=loaded))
    assert raised.value.code == "season_settings_stale"
    assert season.deck_minimum_size == 41


def test_a_settings_save_that_changes_nothing_keeps_its_version() -> None:
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED)
    loaded = season.updated_at
    db = _dates_session(season)

    detail = asyncio.run(_save_settings(db, season, settings_version=loaded))

    # Another page that loaded the same copy can still save.
    assert detail.season.updated_at == loaded


# The commissioner pages keep a save's answer, so it must offer Cancel as a read does (#910).
@pytest.mark.parametrize("play_started", [False, True], ids=["no-play", "play-started"])
def test_a_settings_save_answers_can_cancel_as_the_season_detail_does(play_started: bool) -> None:
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED)
    saving = _dates_session(season)
    saving.play_started = play_started
    reading = LenientSeasonSession([])
    reading.play_started = play_started

    saved = asyncio.run(_save_settings(saving, season, season_pack_count=16))
    read = asyncio.run(
        season_shared._build_detail_result(
            reading, season=season, selected_set=None, actor_user_id=season.created_by_user_id
        )
    )

    assert (saved.can_cancel, read.can_cancel) == (not play_started, not play_started)


def _season_with_every_date(status: SeasonStatus, **overrides: object) -> Season:
    # Saturday to Saturday, with the playoffs from the day after the regular season ends.
    dates: dict[str, object] = {
        "season_start_date": date(2099, 1, 3),
        "week_start_day": WeekDay.SATURDAY,
        "season_end_date": date(2099, 3, 6),
        "playoff_start_date": date(2099, 3, 7),
        "playoff_end_date": date(2099, 4, 3),
    }
    return _season(uuid.uuid4(), None, status=status, **{**dates, **overrides})


# A published season keeps its dates, so it still archives on time and holds its window (#911).
@pytest.mark.parametrize(
    ("cleared", "name"),
    [
        (("season_start_date",), "Season start date"),
        (("season_end_date",), "Regular season end date"),
        (("playoff_start_date",), "Playoff start date"),
        (("playoff_end_date",), "Playoff end date"),
        (("playoff_start_date", "playoff_end_date"), "Playoff start date"),
    ],
    ids=["start", "regular_end", "playoff_start", "playoff_end", "both_playoff_dates"],
)
def test_a_settings_save_cannot_clear_a_published_seasons_date(
    cleared: tuple[str, ...], name: str
) -> None:
    season = _season_with_every_date(SeasonStatus.SCHEDULED)
    stored = {field: getattr(season, field) for field in cleared}
    window = season_shared._season_lifecycle_window(season)
    db = _dates_session(season)

    with pytest.raises(season_services.SeasonValidationError) as raised:
        asyncio.run(_save_settings(db, season, **dict.fromkeys(cleared)))

    assert (raised.value.code, raised.value.message) == (
        "season_date_required",
        f"{name} can't be removed once the season is published.",
    )
    assert {field: getattr(season, field) for field in cleared} == stored
    assert window is not None
    assert season_shared._season_lifecycle_window(season) == window
    assert db.commit_count == 0


@pytest.mark.parametrize(
    ("status", "stored", "changes"),
    [
        (
            SeasonStatus.DRAFT,
            {},
            dict.fromkeys(
                ("season_start_date", "season_end_date", "playoff_start_date", "playoff_end_date")
            ),
        ),
        (SeasonStatus.SCHEDULED, {}, {"season_end_date": date(2099, 3, 5)}),
        # Only a set date must stay: a legacy season without a playoff end still saves.
        (SeasonStatus.SCHEDULED, {"playoff_end_date": None}, {"season_pack_count": 16}),
    ],
    ids=["a_draft_clears_every_date", "a_published_date_moves", "a_legacy_unset_date_stays_unset"],
)
def test_a_settings_save_still_clears_a_draft_date_and_moves_a_published_one(
    status: SeasonStatus, stored: dict[str, Any], changes: dict[str, Any]
) -> None:
    season = _season_with_every_date(status, **stored)
    db = _dates_session(season)

    asyncio.run(_save_settings(db, season, **changes))

    assert {name: getattr(season, name) for name in changes} == changes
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
    # Only a draft can clear its start now (#911); older data has published seasons without one.
    season = _season(uuid.uuid4(), None, status=SeasonStatus.DRAFT)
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
    season.status = SeasonStatus.SCHEDULED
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
    assert season.week_start_day is WeekDay.MONDAY
    assert db.commit_count == 0


def _season_with_draft_bracket() -> tuple[Season, ScheduleRoundsSession]:
    season = _season(
        uuid.uuid4(),
        None,
        status=SeasonStatus.ACTIVE,
        playoff_start_date=date(2099, 9, 14),
        playoff_end_date=date(2099, 10, 4),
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
            playoff_end_date=date(2099, 9, 27),
        )
    )

    assert (season.playoff_start_date, season.playoff_end_date) == (
        date(2099, 9, 7),
        date(2099, 9, 27),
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
    # Its last round would start 2099-10-05, so its final could be played until 10-11.
    assert "runs until Sun, Oct 11, 2099, so" in raised.value.message
    assert [round_record.round_start_date for round_record in db.rounds] == [
        date(2099, 9, 14),
        date(2099, 9, 21),
        date(2099, 9, 28),
    ]
    assert season.playoff_start_date == date(2099, 9, 14)
    assert db.commit_count == 0


@pytest.mark.parametrize(
    ("stored_end_date", "changes", "refused"),
    [
        (date(2099, 10, 11), {"playoff_end_date": date(2099, 10, 3)}, True),
        (date(2099, 10, 11), {"playoff_end_date": date(2099, 10, 4)}, False),
        # An end saved by the old rule (the final's start + 1 day): a new end must still reach
        # the final week's last day, but an edit that keeps the old end saves (D-287).
        (date(2099, 9, 29), {"playoff_end_date": date(2099, 10, 3)}, True),
        (date(2099, 9, 29), {"playoff_end_date": date(2099, 10, 4)}, False),
        (date(2099, 9, 29), {"deck_minimum_size": 45}, False),
        (date(2099, 10, 11), {"playoff_end_date": None}, True),
        # No saved end beside dated rounds: only rows from before the end was required.
        (None, {"playoff_end_date": date(2099, 10, 3)}, True),
        (None, {"playoff_end_date": date(2099, 10, 4)}, False),
    ],
    ids=[
        "shortened_to_the_day_before_the_final_weeks_last_day",
        "shortened_to_the_final_weeks_last_day",
        "a_legacy_end_moved_to_the_day_before_the_final_weeks_last_day",
        "a_legacy_end_moved_to_the_final_weeks_last_day",
        "a_legacy_end_kept_by_an_unrelated_edit",
        "cleared",
        "set_for_the_first_time_to_the_day_before_the_final_weeks_last_day",
        "set_for_the_first_time_to_the_final_weeks_last_day",
    ],
)
def test_a_settings_save_keeps_the_playoff_end_on_the_final_weeks_last_day_or_later(
    stored_end_date: date | None,
    changes: dict[str, Any],
    refused: bool,
) -> None:
    # The bracket's final round starts 2099-09-28, so it can be played until 10-04 (#908).
    season, db = _season_with_draft_bracket()
    season.playoff_end_date = stored_end_date

    if refused:
        with pytest.raises(season_services.SeasonServiceError) as raised:
            asyncio.run(_save_settings(db, season, **changes))
        assert raised.value.code == "playoff_end_date_before_bracket"
        assert "runs until Sun, Oct 4, 2099, so" in raised.value.message
        assert season.playoff_end_date == stored_end_date
        assert db.commit_count == 0
    else:
        asyncio.run(_save_settings(db, season, **changes))
        assert {name: getattr(season, name) for name in changes} == changes
        # Read after the save: the end sent, else the stored one, never moved (D-287).
        assert season.playoff_end_date == changes.get("playoff_end_date", stored_end_date)
        assert db.commit_count == 1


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
                playoff_end_date=date(2099, 10, 3),
            )
        )
    assert raised.value.code == "playoff_end_date_before_bracket"
    assert [round_record.round_start_date for round_record in db.rounds] == [None, None, None]
    assert db.commit_count == 0

    # The last day of the final's week is enough.
    db.execute_results = _save_queue(season)
    asyncio.run(
        _save_settings(
            db,
            season,
            playoff_start_date=date(2099, 9, 14),
            playoff_end_date=date(2099, 10, 4),
        )
    )

    assert season.playoff_start_date == date(2099, 9, 14)
    assert [round_record.round_start_date for round_record in db.rounds] == [
        date(2099, 9, 14),
        date(2099, 9, 21),
        date(2099, 9, 28),
    ]
    assert db.commit_count == 1


def _agreed_match(
    round_record: SeasonScheduleRound,
    on: date,
    at: datetime | None = None,
    *,
    entered: bool = False,
) -> SeasonMatch:
    return SeasonMatch(
        id=uuid.uuid4(),
        schedule_id=round_record.schedule_id,
        round_id=round_record.id,
        agreed_match_date=on,
        agreed_match_time_at=at,
        agreed_match_time_set_by_user_id=uuid.uuid4(),
        result_activity_started_at=datetime(2099, 6, 1, 12, 0, tzinfo=UTC) if entered else None,
    )


def _agreements(db: ScheduleRoundsSession) -> list[tuple[date | None, datetime | None, bool]]:
    return [
        (
            match.agreed_match_date,
            match.agreed_match_time_at,
            match.agreed_match_time_set_by_user_id is not None,
        )
        for match in db.matches
    ]


def _settings_audit(db: ScheduleRoundsSession) -> dict[str, object]:
    [audit] = [item for item in db.added if isinstance(item, AuditLog)]
    return audit.metadata_json


def test_a_moved_draft_bracket_clears_only_the_agreed_times_its_rounds_no_longer_hold() -> None:
    # A reopened draft holds the times agreed while it was published (#813).
    season, db = _season_with_draft_bracket()
    first, second, _ = db.rounds
    late_evening = datetime(2099, 9, 17, 3, 0, tzinfo=UTC)
    next_midnight = datetime(2099, 9, 17, 4, 0, tzinfo=UTC)
    db.matches = [
        _agreed_match(first, date(2099, 9, 14)),
        # The last minutes of the moved round in New York, then the first of the next.
        _agreed_match(first, date(2099, 9, 16), late_evening),
        _agreed_match(first, date(2099, 9, 17), next_midnight),
        _agreed_match(second, date(2099, 9, 23)),
        _agreed_match(second, date(2099, 9, 24)),
    ]

    # The rounds move four days earlier: Sep 10 to 16, then Sep 17 to 23.
    asyncio.run(_save_settings(db, season, playoff_start_date=date(2099, 9, 10)))

    assert _agreements(db) == [
        (date(2099, 9, 14), None, True),
        (date(2099, 9, 16), late_evening, True),
        (None, None, False),
        (date(2099, 9, 23), None, True),
        (None, None, False),
    ]
    assert _settings_audit(db)["cleared_agreed_times"] == 2
    assert db.commit_count == 1


def test_a_settings_save_that_moves_no_round_keeps_every_agreed_time() -> None:
    # An agreement already stored outside its round stays until the round moves (#813).
    season, db = _season_with_draft_bracket()
    db.matches = [_agreed_match(db.rounds[0], date(2099, 10, 30))]

    asyncio.run(_save_settings(db, season, playoff_end_date=date(2099, 10, 6)))

    assert _agreements(db) == [(date(2099, 10, 30), None, True)]
    assert "cleared_agreed_times" not in _settings_audit(db)


# Each match's result on its second attempt, the attempts with an entry, and whether one was ever
# entered: a withdrawal and a reset keep that timestamp, and a direct forfeit never sets it, so
# it can't tell which times are fixed. The setter's matrix is in test_schedule_services.py.
_STANDING_RESULTS: dict[str, tuple[SeasonMatchResultStatus | None, tuple[int, ...], bool]] = {
    "no-result": (None, (), False),
    "entry-withdrawn": (SeasonMatchResultStatus.PENDING, (), True),
    "reset": (SeasonMatchResultStatus.PENDING, (1,), True),
    "entry-waiting": (SeasonMatchResultStatus.PENDING, (1, 2), True),
    "confirmed": (SeasonMatchResultStatus.CONFIRMED, (2,), True),
    "disputed": (SeasonMatchResultStatus.DISPUTED, (2,), True),
    "direct-forfeit": (SeasonMatchResultStatus.FORFEIT, (), False),
    "cancelled": (SeasonMatchResultStatus.CANCELLED, (), False),
}


def test_dating_a_published_schedule_clears_only_the_agreed_times_that_can_still_change() -> None:
    # With no dates yet, its rounds took any day. The setter's rule says which times are fixed
    # (#737): a current entry or a final result keeps its date, time and setter.
    season = _season(uuid.uuid4(), None, status=SeasonStatus.SCHEDULED, season_start_date=None)
    db = _dates_session(
        season,
        _schedule(
            season,
            kind=SeasonScheduleKind.REGULAR_SEASON,
            status=SeasonScheduleStatus.PUBLISHED,
            first_round_start=None,
        ),
    )
    first = db.rounds[0]
    in_the_round = datetime(2099, 6, 7, 23, 0, tzinfo=UTC)
    outside = datetime(2099, 6, 8, 23, 0, tzinfo=UTC)
    db.matches = [_agreed_match(first, date(2099, 6, 7), in_the_round)]
    for status, entry_attempts, entered in _STANDING_RESULTS.values():
        match = _agreed_match(first, date(2099, 6, 8), outside, entered=entered)
        db.matches.append(match)
        db.entries += [(match.id, attempt) for attempt in entry_attempts]
        if status is not None:
            db.match_results.append(
                SeasonMatchResult(
                    id=uuid.uuid4(), match_id=match.id, status=status, attempt_number=2
                )
            )

    asyncio.run(_save_settings(db, season, season_start_date=date(2099, 6, 1)))

    cleared = (None, None, False)
    kept = (date(2099, 6, 8), outside, True)
    assert dict(zip(["in-the-round", *_STANDING_RESULTS], _agreements(db), strict=True)) == {
        "in-the-round": (date(2099, 6, 7), in_the_round, True),
        "no-result": cleared,
        "entry-withdrawn": cleared,
        "reset": cleared,
        "entry-waiting": kept,
        "confirmed": kept,
        "disputed": kept,
        "direct-forfeit": kept,
        "cancelled": kept,
    }
    assert _settings_audit(db)["cleared_agreed_times"] == 3


class CatchUpSettingsSession(ScheduleRoundsSession):
    """No schedules; answers the largest pool and Pre-Week 1 totals. Other queries stay in queue
    order."""

    def __init__(
        self, season: Season, *, largest_pool: int = 0, largest_pre_week_one: int = 0
    ) -> None:
        super().__init__(_save_queue(season), schedules=[], rounds=[])
        self.largest_pool = largest_pool
        self.largest_pre_week_one = largest_pre_week_one

    async def execute(self, statement: object) -> FakeExecuteResult:
        sql = str(statement)
        if sql.startswith(LARGEST_PACK_TOTAL_SQL):
            pre_week_one = "season_card_pool_weekly_intake_entries" in sql
            return FakeExecuteResult(
                [self.largest_pre_week_one if pre_week_one else self.largest_pool]
            )
        return await super().execute(statement)


def _week_day_of(day: date) -> WeekDay:
    return WeekDay(day.strftime("%A").lower())


def _catch_up_season(*, weeks_ago: int = 3, weeks_long: int = 8, **overrides: object) -> Season:
    start = season_shared._business_today() - timedelta(weeks=weeks_ago)
    values: dict[str, object] = {
        "status": SeasonStatus.ACTIVE,
        "catch_up": True,
        "season_start_date": start,
        # A season starts on its week start day (#600); starts moved by whole weeks keep it.
        "week_start_day": _week_day_of(start),
        "season_end_date": start + timedelta(weeks=weeks_long, days=-1),
        "playoff_start_date": start + timedelta(weeks=weeks_long + 2),
        "playoff_end_date": start + timedelta(weeks=weeks_long + 3),
    }
    return _season(uuid.uuid4(), None, **{**values, **overrides})


@pytest.mark.parametrize(
    ("field", "code"),
    [
        ("season_start_date", "season_start_date_locked"),
        ("week_start_day", "week_start_day_locked"),
        ("include_commissioner_as_member", "commissioner_member_count_locked"),
        ("season_end_date", "regular_season_end_date_locked"),
        ("initial_pack_count", "initial_pack_count_locked"),
    ],
)
@pytest.mark.parametrize("finished", [False, True])
def test_catch_up_lifts_the_date_locks_until_it_is_finished(
    field: str, code: str, finished: bool
) -> None:
    # The regular season ended last week, so every date lock would apply outside catch-up.
    season = _catch_up_season(
        weeks_ago=10,
        weeks_long=9,
        catch_up_finished_at=datetime.now(UTC) if finished else None,
    )
    assert season.season_start_date is not None and season.season_end_date is not None
    if field == "week_start_day":
        # A season on its week start day can't change only the day (#600); one stored a day off can.
        season.week_start_day = _week_day_of(season.season_start_date - timedelta(days=1))
    change: dict[str, object] = {
        "season_start_date": season.season_start_date - timedelta(weeks=1),
        "week_start_day": _week_day_of(season.season_start_date),
        "include_commissioner_as_member": False,
        "season_end_date": season.season_end_date + timedelta(days=3),
        "initial_pack_count": season.initial_pack_count - 1,
    }
    db = CatchUpSettingsSession(season)

    if finished:
        with pytest.raises(season_services.SeasonValidationError) as raised:
            asyncio.run(_save_settings(db, season, **{field: change[field]}))
        assert raised.value.code == code
        assert db.commit_count == 0
    else:
        asyncio.run(_save_settings(db, season, **{field: change[field]}))
        assert getattr(season, field) == change[field]
        assert db.commit_count == 1


def test_catch_up_keeps_pack_changes_within_the_saved_pools() -> None:
    # #459: the same rules as outside catch-up, though Weekly Adds are saved.
    season = _catch_up_season()
    db = CatchUpSettingsSession(season, largest_pool=168, largest_pre_week_one=84)

    with pytest.raises(season_services.SeasonValidationError) as raised:
        asyncio.run(_save_settings(db, season, season_pack_count=11))
    assert raised.value.code == "season_pack_count_below_pool"
    db.execute_results = _save_queue(season)
    with pytest.raises(season_services.SeasonValidationError) as raised:
        asyncio.run(_save_settings(db, season, initial_pack_count=5))
    assert raised.value.code == "initial_pack_count_below_saved"
    assert (season.season_pack_count, season.initial_pack_count) == (15, 6)

    db.execute_results = _save_queue(season)
    asyncio.run(_save_settings(db, season, season_pack_count=16, initial_pack_count=7))

    assert (season.season_pack_count, season.initial_pack_count) == (16, 7)
    assert db.commit_count == 1


def test_catch_up_keeps_the_playoff_lock_once_playoffs_start() -> None:
    season = _catch_up_season(weeks_ago=10, weeks_long=8)
    assert season.playoff_end_date is not None
    db = CatchUpSettingsSession(season)

    with pytest.raises(season_services.SeasonValidationError) as raised:
        asyncio.run(
            _save_settings(db, season, playoff_end_date=season.playoff_end_date + timedelta(days=1))
        )

    assert raised.value.code == "playoff_settings_locked"


@pytest.mark.parametrize("new_start", ["today", "none"])
def test_catch_up_start_date_must_stay_before_today(new_start: str) -> None:
    season = _catch_up_season()
    start_before = season.season_start_date
    db = CatchUpSettingsSession(season)
    # A season in catch-up has started, so its start can neither move ahead nor be cleared.
    start = season_shared._business_today() if new_start == "today" else None

    with pytest.raises(season_services.SeasonValidationError) as raised:
        asyncio.run(_save_settings(db, season, season_start_date=start))

    assert raised.value.code == "catch_up_start_date_not_past"
    assert (season.season_start_date, season.in_catch_up) == (start_before, True)
    assert db.commit_count == 0


def test_moving_a_published_start_into_the_past_opens_catch_up_and_its_past_weekly_adds() -> None:
    # Published to start next week, so no date lock holds yet (#408).
    season = _catch_up_season(weeks_ago=-1, status=SeasonStatus.SCHEDULED, catch_up=False)
    db = _dates_session(season)
    new_start = season_shared._business_today() - timedelta(weeks=3)

    asyncio.run(_save_settings(db, season, season_start_date=new_start))

    assert (season.season_start_date, season.catch_up, season.in_catch_up) == (
        new_start,
        True,
        True,
    )
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [log.metadata_json for log in audit_logs] == [
        {"changed_fields": ["season_start_date", "catch_up"]}
    ]
    assert db.commit_count == 1
    # Week 1 ended two weeks ago; catch-up keeps its Weekly Add open.
    card_pool_services._ensure_player_weekly_intake_window_open(
        season=season,
        rounds=card_pool_services._PlayerRounds(),
        week_number=1,
        timestamp=datetime.now(UTC),
    )


@pytest.mark.parametrize(
    ("status", "weeks_ago", "new_weeks_ago"),
    [
        (SeasonStatus.SCHEDULED, -1, -2),  # moved to a later future date
        (SeasonStatus.DRAFT, -1, 3),  # a draft enters catch-up at publish instead
        (SeasonStatus.ACTIVE, 3, 3),  # already running: a save that keeps its start
    ],
)
def test_catch_up_stays_off_unless_a_published_start_moves_into_the_past(
    status: SeasonStatus, weeks_ago: int, new_weeks_ago: int
) -> None:
    season = _catch_up_season(weeks_ago=weeks_ago, status=status, catch_up=False)
    db = _dates_session(season)
    new_start = season_shared._business_today() - timedelta(weeks=new_weeks_ago)

    asyncio.run(_save_settings(db, season, season_start_date=new_start))

    assert (season.season_start_date, season.catch_up) == (new_start, False)
    assert db.commit_count == 1


def test_catch_up_keeps_participant_removal_open_until_the_schedule_is_published() -> None:
    season = _catch_up_season()

    def removal_open(*, has_published_schedule: bool) -> bool:
        db = PublishedScheduleSession([], has_published_schedule=has_published_schedule)
        return asyncio.run(season_shared._season_removal_open(db, season=season))

    assert removal_open(has_published_schedule=False) is True
    assert removal_open(has_published_schedule=True) is False
    season.catch_up_finished_at = datetime.now(UTC)
    assert removal_open(has_published_schedule=False) is False


def _member(season_id: uuid.UUID, user_id: uuid.UUID) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite",
    )


@pytest.mark.parametrize("actor", ["commissioner", "admin"])
def test_finish_catch_up_ends_it_and_audits(actor: str) -> None:
    season = _catch_up_season()
    actor_user_id = season.created_by_user_id if actor == "commissioner" else uuid.uuid4()
    actor_row: list[object] = (
        [_participant(season.id, actor_user_id)] if actor == "commissioner" else []
    )
    db = LenientSeasonSession(execute_results=[[season], actor_row])

    result = asyncio.run(
        season_services.finish_catch_up(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor == "admin",
            request_id="request-finish",
        )
    )

    assert result.season is season
    assert season.catch_up_finished_at is not None
    assert (season.catch_up, season.in_catch_up) == (True, False)
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [(log.action, log.actor_user_id, log.season_id) for log in audit_logs] == [
        ("season.catch_up_finish", actor_user_id, season.id)
    ]
    assert audit_logs[0].request_id == "request-finish"
    assert db.commit_count == 1


@pytest.mark.parametrize(
    ("weeks_ago", "status"),
    [
        # Past its first week: finishing catch-up closes joining, so the invite ends (#953).
        (3, SeasonInviteStatus.EXPIRED),
        # Still in its first week: joining stays open, and so does the invite.
        (0, SeasonInviteStatus.PENDING),
    ],
)
def test_finishing_catch_up_expires_the_invites_once_joining_closes(
    weeks_ago: int, status: SeasonInviteStatus
) -> None:
    season = _catch_up_season(weeks_ago=weeks_ago)
    actor_user_id = season.created_by_user_id
    invite = _pending_invite(season)
    db = InviteReadsSession([[season], [_participant(season.id, actor_user_id)]], invites=[invite])

    asyncio.run(
        season_services.finish_catch_up(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=False,
        )
    )

    assert invite.status is status
    assert db.commit_count == 1


def test_a_season_in_catch_up_cannot_be_archived_until_catch_up_is_finished() -> None:
    set_record = _set_record()
    # Every date, playoffs included, ended weeks ago, so only catch-up holds the season open.
    season = _catch_up_season(weeks_ago=20, selected_set_id=set_record.id)
    actor_user_id = season.created_by_user_id
    participant = _participant(season.id, actor_user_id)
    lifecycle = season_shared._lifecycle_state(season)
    assert (lifecycle.phase, lifecycle.can_archive) == ("archive_overdue", False)
    db = LenientSeasonSession(execute_results=[[season], [participant]])

    with pytest.raises(season_services.SeasonServiceError) as raised:
        asyncio.run(
            season_lifecycle.archive_season(
                db,
                season_id=season.id,
                actor_user_id=actor_user_id,
                actor_is_admin=False,
            )
        )

    assert (raised.value.status_code, raised.value.code) == (409, "season_in_catch_up")
    assert (season.status, season.archived_at, season.regular_season_finalized_at) == (
        SeasonStatus.ACTIVE,
        None,
        None,
    )
    assert (db.commit_count, db.rollback_count) == (0, 1)

    season.catch_up_finished_at = datetime(2026, 1, 2, 12, 0, tzinfo=UTC)
    assert season_shared._lifecycle_state(season).can_archive is True
    # The rest (the Vault move, the detail reload) finds nothing.
    db = LenientSeasonSession(execute_results=[[season], [participant], [set_record]])

    result = asyncio.run(
        season_lifecycle.archive_season(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=False,
        )
    )

    assert result.season.status is SeasonStatus.ARCHIVED
    assert result.season.archived_by_user_id == actor_user_id
    assert db.commit_count == 1


def test_a_player_cannot_finish_catch_up() -> None:
    season = _catch_up_season()
    player_id = uuid.uuid4()
    db = LenientSeasonSession(execute_results=[[season], [_member(season.id, player_id)]])

    with pytest.raises(season_services.SeasonForbiddenError):
        asyncio.run(
            season_services.finish_catch_up(
                db, season_id=season.id, actor_user_id=player_id, actor_is_admin=False
            )
        )

    assert season.in_catch_up is True
    assert db.commit_count == 0


@pytest.mark.parametrize("state", ["never", "finished"])
def test_finish_catch_up_is_refused_outside_catch_up(state: str) -> None:
    season = _catch_up_season(
        catch_up=state == "finished",
        catch_up_finished_at=datetime(2026, 1, 1, tzinfo=UTC) if state == "finished" else None,
    )
    commissioner = _participant(season.id, season.created_by_user_id)

    for action in (season_services.finish_catch_up, season_services.get_catch_up_status):
        db = LenientSeasonSession(execute_results=[[season], [commissioner]])
        with pytest.raises(season_services.SeasonServiceError) as raised:
            asyncio.run(
                action(
                    db,
                    season_id=season.id,
                    actor_user_id=season.created_by_user_id,
                    actor_is_admin=False,
                )
            )
        assert (raised.value.status_code, raised.value.code) == (409, "season_not_in_catch_up")
        assert db.commit_count == 0
    assert season.catch_up_finished_at == (
        datetime(2026, 1, 1, tzinfo=UTC) if state == "finished" else None
    )


def _user(username: str, display_name: str | None = None) -> User:
    return User(
        id=uuid.uuid4(),
        email=f"{username}@example.test",
        username=username,
        display_name=display_name,
        password_hash="hash",
        status=UserStatus.ACTIVE,
    )


def test_catch_up_status_lists_past_matches_without_results_and_missing_weekly_adds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_allowance(*args: object, **kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(eligible=True)

    monkeypatch.setattr(season_lifecycle, "_weekly_intake_allowance_for_owner", fake_allowance)
    # Three weeks ago and a day: weeks 1 to 3 have ended and week 4 is current.
    season = _catch_up_season(include_commissioner_as_member=False)
    assert season.season_start_date is not None
    season.season_start_date -= timedelta(days=1)
    commissioner = _participant(season.id, season.created_by_user_id)
    commissioner_user = _user("commish")
    ana, bo = _user("ana", "Ana"), _user("bo")
    match_id = uuid.uuid4()
    db = LenientSeasonSession(
        execute_results=[
            [season],
            [commissioner],
            # Past matches with no result: match id, week, then each player's name.
            [(match_id, 2, "ana", "Ana", "bo", None)],
            # Active participants; the commissioner is not playing.
            [
                (commissioner, commissioner_user),
                (_member(season.id, ana.id), ana),
                (_member(season.id, bo.id), bo),
            ],
            # Saved Weekly Adds: Ana entered every past week, Bo only week 2.
            [(ana.id, 1), (ana.id, 2), (ana.id, 3), (bo.id, 2), (bo.id, 4)],
        ]
    )

    status = asyncio.run(
        season_services.get_catch_up_status(
            db,
            season_id=season.id,
            actor_user_id=season.created_by_user_id,
            actor_is_admin=False,
        )
    )

    assert [
        (item.match_id, item.round_number, item.player_one_name, item.player_two_name)
        for item in status.missing_results
    ] == [(match_id, 2, "Ana", "bo")]
    assert [
        (item.user_id, item.display_name, item.week_numbers) for item in status.missing_weekly_adds
    ] == [(bo.id, "bo", (1, 3))]
    assert db.commit_count == 0


def test_catch_up_status_leaves_out_weeks_with_nothing_to_add(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A week with no allowance left (no pack earned, or the pool is full) cannot be saved (#422).
    season = _catch_up_season(include_commissioner_as_member=False)
    assert season.season_start_date is not None
    season.season_start_date -= timedelta(days=1)
    commissioner = _participant(season.id, season.created_by_user_id)
    ana, bo = _user("ana", "Ana"), _user("bo")
    nothing_to_add = {(ana.id, 2), (bo.id, 1), (bo.id, 2), (bo.id, 3)}
    checked: list[tuple[uuid.UUID, int]] = []

    async def fake_allowance(
        *args: object, owner_user_id: uuid.UUID, week_number: int, **kwargs: object
    ) -> SimpleNamespace:
        checked.append((owner_user_id, week_number))
        return SimpleNamespace(eligible=(owner_user_id, week_number) not in nothing_to_add)

    monkeypatch.setattr(season_lifecycle, "_weekly_intake_allowance_for_owner", fake_allowance)
    db = LenientSeasonSession(
        execute_results=[
            [season],
            [commissioner],
            [],
            [
                (commissioner, _user("commish")),
                (_member(season.id, ana.id), ana),
                (_member(season.id, bo.id), bo),
            ],
            # Saved Weekly Adds: Ana entered week 1.
            [(ana.id, 1)],
        ]
    )

    status = asyncio.run(
        season_services.get_catch_up_status(
            db,
            season_id=season.id,
            actor_user_id=season.created_by_user_id,
            actor_is_admin=False,
        )
    )

    # Ana can still add week 3; Bo has nothing to add in any past week.
    assert [(item.user_id, item.week_numbers) for item in status.missing_weekly_adds] == [
        (ana.id, (3,))
    ]
    # Only unsaved weeks of playing members are checked.
    assert checked == [(ana.id, 2), (ana.id, 3), (bo.id, 1), (bo.id, 2), (bo.id, 3)]


def test_commissioner_draft_seasons_break_sort_ties_on_the_season_id() -> None:
    db = LenientSeasonSession(execute_results=[[]])

    asyncio.run(
        season_lifecycle.list_commissioner_draft_seasons(
            db, actor_user_id=uuid.uuid4(), actor_is_admin=True, limit=10, offset=0
        )
    )

    # Two drafts with the same name and times would otherwise tie, and a paged list could
    # show one on two pages and the other on none.
    order_by = str(db.executed_statements[0]).split("ORDER BY ", 1)[1].split("\n LIMIT", 1)[0]
    assert order_by == (
        "seasons.updated_at DESC, seasons.created_at DESC, seasons.name ASC, seasons.id ASC"
    )


def test_commissioner_upcoming_seasons_page_tied_seasons_in_id_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor_id = uuid.uuid4()
    first, second = sorted(
        (_season(actor_id, None, status=SeasonStatus.SCHEDULED) for _ in range(2)),
        key=lambda season: season.id,
    )

    async def season_itself(db: object, *, season: Season, **kwargs: object) -> Season:
        return season

    monkeypatch.setattr(season_lifecycle, "_build_detail_result", season_itself)

    # The query has no ORDER BY, so the database may return the two in either order.
    page_ids = [
        [
            cast(Season, detail).id
            for detail in asyncio.run(
                season_lifecycle.list_commissioner_upcoming_seasons(
                    LenientSeasonSession(execute_results=[[*stored_order]]),
                    actor_user_id=actor_id,
                    actor_is_admin=True,
                    limit=1,
                    offset=offset,
                )
            ).results
        ]
        for stored_order in ((first, second), (second, first))
        for offset in (0, 1)
    ]

    assert page_ids == [[first.id], [second.id], [first.id], [second.id]]
