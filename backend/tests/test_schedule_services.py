from __future__ import annotations

import asyncio
import inspect
import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import inspect as sa_inspect

from app.modules.audit.models import AuditLog
from app.modules.auth.models import GlobalRole
from app.modules.seasons import schedules as schedule_services
from app.modules.seasons.models import (
    Notification,
    NotificationType,
    Season,
    SeasonInvite,
    SeasonInviteStatus,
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
from app.modules.seasons.schedules import (
    ScheduleByeDraft,
    ScheduleForbiddenError,
    ScheduleMatchDraft,
    ScheduleMatchResult,
    ScheduleNotFoundError,
    ScheduleValidationError,
    create_or_replace_draft_schedule,
    edit_published_match,
    generate_draft_schedule,
    generate_round_robin_draft,
    get_schedule,
    publish_schedule,
    published_match_edit_blockers,
    replace_manual_draft_schedule,
    set_agreed_match_time,
    set_main_table_match,
    shuffle_draft_schedule,
    validate_draft_schedule,
    validate_round_robin_schedule,
)
from app.modules.seasons.schemas import ScheduleResponse
from app.modules.users.models import User, UserStatus


class FakeScheduleSession:
    def __init__(self) -> None:
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        raise AssertionError("Unexpected query in fake schedule session.")

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


class ForeignKeyCheckingScheduleSession(FakeScheduleSession):
    def __init__(self) -> None:
        super().__init__()
        self.flushed_round_ids: set[uuid.UUID] = set()

    def add(self, value: object) -> None:
        if isinstance(value, SeasonMatch) and value.round_id not in self.flushed_round_ids:
            raise AssertionError("SeasonMatch added before referenced round was flushed.")
        super().add(value)

    async def flush(self) -> None:
        self.flushed_round_ids.update(
            item.id for item in self.added if isinstance(item, SeasonScheduleRound)
        )
        await super().flush()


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


class FakeScheduleQuerySession(FakeScheduleSession):
    def __init__(self, execute_results: list[list[object]]) -> None:
        super().__init__()
        self.execute_results = execute_results
        self.statements: list[object] = []

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.statements.append(statement)
        return FakeExecuteResult(self.execute_results.pop(0))


def _season(actor_user_id: uuid.UUID, **overrides: object) -> Season:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Season One",
        "status": SeasonStatus.DRAFT,
        "created_by_user_id": actor_user_id,
        "selected_set_id": uuid.uuid4(),
        "season_start_date": date(2099, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "season_end_date": date(2099, 8, 31),
        "playoff_start_date": date(2099, 9, 7),
        "playoff_end_date": None,
        "playoff_slots": 4,
        "participant_limit": 8,
        "deck_minimum_size": 40,
        "max_copies_per_card": None,
    }
    values.update(overrides)
    return Season(**values)


def _user(**overrides: object) -> User:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "email": "player@example.com",
        "username": "player",
        "display_name": "Player",
        "password_hash": "$argon2id$hash",
        "status": UserStatus.ACTIVE,
        "email_verified_at": datetime(2099, 5, 1, 12, 0, tzinfo=UTC),
    }
    values.update(overrides)
    return User(**values)


def _participant(season_id: uuid.UUID, user_id: uuid.UUID, index: int) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=SeasonParticipantRole.MEMBER if index else SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )


@pytest.mark.parametrize(
    ("draft_action", "extra_kwargs"),
    [
        (generate_draft_schedule, {}),
        (shuffle_draft_schedule, {}),
        (replace_manual_draft_schedule, {"matches": ()}),
    ],
)
def test_draft_schedules_leave_out_a_commissioner_who_opted_out(
    monkeypatch: pytest.MonkeyPatch,
    draft_action: Any,
    extra_kwargs: dict[str, object],
) -> None:
    commissioner = _user(username="commissioner")
    season = _season(commissioner.id, include_commissioner_as_member=False)
    commissioner_row = _participant(season.id, commissioner.id, 0)
    member_rows = [_participant(season.id, uuid.uuid4(), index) for index in (1, 2, 3)]
    captured: dict[str, object] = {}

    async def fake_create(db: object, **kwargs: object) -> object:
        del db
        captured.update(kwargs)
        return object()

    async def fake_build(db: object, **kwargs: object) -> object:
        del db, kwargs
        return object()

    monkeypatch.setattr(schedule_services, "create_or_replace_draft_schedule", fake_create)
    monkeypatch.setattr(schedule_services, "_build_created_schedule_result", fake_build)
    db = FakeScheduleQuerySession(
        [[season], [commissioner_row], [commissioner_row, *member_rows], []]
    )

    asyncio.run(
        draft_action(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_global_roles=(),
            replace_existing=True,
            **extra_kwargs,
        )
    )

    assert captured["participants"] == tuple(member_rows)


def test_validate_round_robin_schedule_accepts_odd_count_with_non_scoring_byes() -> None:
    players = tuple(uuid.uuid4() for _ in range(3))

    validation = validate_round_robin_schedule(
        participant_user_ids=players,
        matches=(
            ScheduleMatchDraft(
                round_number=1,
                player_one_user_id=players[0],
                player_two_user_id=players[1],
            ),
            ScheduleMatchDraft(
                round_number=2,
                player_one_user_id=players[0],
                player_two_user_id=players[2],
            ),
            ScheduleMatchDraft(
                round_number=3,
                player_one_user_id=players[1],
                player_two_user_id=players[2],
            ),
        ),
        byes=(
            ScheduleByeDraft(round_number=1, user_id=players[2]),
            ScheduleByeDraft(round_number=2, user_id=players[1]),
            ScheduleByeDraft(round_number=3, user_id=players[0]),
        ),
    )

    assert validation.is_valid is True
    assert validation.expected_rounds == 3
    assert validation.blockers == ()


def test_generate_round_robin_draft_creates_valid_odd_count_schedule_with_byes() -> None:
    players = tuple(uuid.uuid4() for _ in range(5))

    generated = generate_round_robin_draft(participant_user_ids=players)
    validation = validate_round_robin_schedule(
        participant_user_ids=players,
        matches=generated.matches,
        byes=generated.byes,
    )

    assert validation.is_valid is True
    assert validation.expected_rounds == 5
    assert len(generated.matches) == 10
    assert len(generated.byes) == 5
    assert {bye.user_id for bye in generated.byes} == set(players)


def test_validate_round_robin_schedule_detects_invalid_pairings_and_byes() -> None:
    players = tuple(uuid.uuid4() for _ in range(3))

    validation = validate_round_robin_schedule(
        participant_user_ids=players,
        matches=(
            ScheduleMatchDraft(
                round_number=1,
                player_one_user_id=players[0],
                player_two_user_id=players[1],
            ),
            ScheduleMatchDraft(
                round_number=1,
                player_one_user_id=players[0],
                player_two_user_id=players[2],
            ),
            ScheduleMatchDraft(
                round_number=2,
                player_one_user_id=players[1],
                player_two_user_id=players[0],
            ),
        ),
        byes=(ScheduleByeDraft(round_number=1, user_id=players[2]),),
    )

    assert validation.is_valid is False
    assert "double_booked_participant" in validation.blockers
    assert "duplicate_pairing" in validation.blockers
    assert "invalid_bye_count" in validation.blockers
    assert "missing_pairing" in validation.blockers


def test_create_or_replace_draft_schedule_marks_existing_draft_and_persists_rows() -> None:
    actor_user_id = uuid.uuid4()
    players = tuple(uuid.uuid4() for _ in range(3))
    season = _season(actor_user_id)
    participants = tuple(
        _participant(season.id, user_id, index) for index, user_id in enumerate(players)
    )
    existing_draft = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        status=SeasonScheduleStatus.DRAFT,
        version=1,
    )
    db = FakeScheduleSession()

    result = asyncio.run(
        create_or_replace_draft_schedule(
            db,
            season=season,
            participants=participants,
            matches=(
                ScheduleMatchDraft(
                    round_number=1,
                    player_one_user_id=players[0],
                    player_two_user_id=players[1],
                ),
                ScheduleMatchDraft(
                    round_number=2,
                    player_one_user_id=players[0],
                    player_two_user_id=players[2],
                ),
                ScheduleMatchDraft(
                    round_number=3,
                    player_one_user_id=players[1],
                    player_two_user_id=players[2],
                ),
            ),
            byes=(
                ScheduleByeDraft(round_number=1, user_id=players[2]),
                ScheduleByeDraft(round_number=2, user_id=players[1]),
                ScheduleByeDraft(round_number=3, user_id=players[0]),
            ),
            actor_user_id=actor_user_id,
            existing_draft=existing_draft,
            request_id="request-123",
        )
    )

    assert existing_draft.status is SeasonScheduleStatus.REPLACED
    assert existing_draft.replaced_by_user_id == actor_user_id
    assert result.schedule.status is SeasonScheduleStatus.DRAFT
    assert result.schedule.version == 2
    assert len(result.participant_snapshots) == 3
    assert len(result.rounds) == 3
    assert len(result.matches) == 6
    assert sum(1 for match in result.matches if match.is_bye) == 3
    assert {round_record.label for round_record in result.rounds} == {
        "Round 1",
        "Round 2",
        "Round 3",
    }

    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].action == "schedule.draft_replace"
    assert audit_logs[0].season_id == season.id
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_a_draft_schedule_with_one_player_says_it_needs_two() -> None:
    actor_user_id = uuid.uuid4()
    season = _season(actor_user_id)
    db = FakeScheduleSession()

    with pytest.raises(ScheduleValidationError) as refusal:
        asyncio.run(
            create_or_replace_draft_schedule(
                db,
                season=season,
                participants=(_participant(season.id, uuid.uuid4(), 0),),
                matches=(),
                actor_user_id=actor_user_id,
            )
        )

    # The code and message name the reason (#563), not "Schedule validation failed."
    assert (refusal.value.code, refusal.value.message) == (
        "at_least_two_participants_required",
        "A schedule needs at least 2 active players.",
    )
    assert "at_least_two_participants_required" in refusal.value.blockers


def test_every_schedule_blocker_a_refusal_names_has_a_message() -> None:
    # Draft and published-match refusals pick their message by blocker (#563).
    round_robin = inspect.getsource(validate_round_robin_schedule)
    match_edit = inspect.getsource(published_match_edit_blockers)

    assert set(re.findall(r'blockers\.add\("(\w+)"\)', round_robin)) == set(
        schedule_services._ROUND_ROBIN_BLOCKER_MESSAGES
    )
    assert set(re.findall(r'blockers\.append\("(\w+)"\)', match_edit)) == set(
        schedule_services._PUBLISHED_MATCH_EDIT_MESSAGES
    )


def test_create_or_replace_draft_schedule_flushes_rounds_before_matches() -> None:
    actor_user_id = uuid.uuid4()
    players = tuple(uuid.uuid4() for _ in range(4))
    season = _season(actor_user_id)
    participants = tuple(
        _participant(season.id, user_id, index) for index, user_id in enumerate(players)
    )
    generated = generate_round_robin_draft(participant_user_ids=players)
    db = ForeignKeyCheckingScheduleSession()

    result = asyncio.run(
        create_or_replace_draft_schedule(
            db,
            season=season,
            participants=participants,
            matches=generated.matches,
            byes=generated.byes,
            actor_user_id=actor_user_id,
            existing_draft=None,
            request_id="request-456",
        )
    )

    round_ids = {round_record.id for round_record in result.rounds}
    assert len(result.rounds) == 3
    assert len(result.matches) == 6
    assert all(match.round_id in round_ids for match in result.matches)
    assert db.flush_count >= 2
    assert db.commit_count == 1
    assert db.rollback_count == 0


def _two_player_draft(
    season: Season,
    first_row: SeasonParticipant,
    second_row: SeasonParticipant,
) -> tuple[SeasonSchedule, SeasonScheduleRound, SeasonMatch, list[object]]:
    draft = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        status=SeasonScheduleStatus.DRAFT,
        version=1,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=draft.id,
        round_number=1,
        label="Round 1",
        round_start_date=date(2099, 6, 1),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=draft.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=first_row.id,
        player_two_participant_id=second_row.id,
        player_one_user_id=first_row.user_id,
        player_two_user_id=second_row.user_id,
    )
    saved_players: list[object] = [
        SeasonScheduleParticipant(
            id=uuid.uuid4(),
            schedule_id=draft.id,
            season_participant_id=row.id,
            user_id=row.user_id,
            display_order=order,
        )
        for order, row in enumerate((first_row, second_row), start=1)
    ]
    return draft, round_record, match, saved_players


class RoutedScheduleSession(FakeScheduleSession):
    """Answers each query by the model it selects, so the test doesn't depend on query order."""

    def __init__(self, rows: list[object]) -> None:
        super().__init__()
        self.rows = rows

    async def execute(self, statement: Any) -> FakeExecuteResult:
        entity = statement.column_descriptions[0]["entity"]
        params = list(statement.compile().params.values())
        return FakeExecuteResult(
            [
                row
                for row in self.rows
                if isinstance(row, entity)
                and (not isinstance(row, SeasonSchedule) or row.status in params)
            ]
        )


def test_publish_schedule_cancels_pending_invites() -> None:
    commissioner = _user(username="commissioner")
    season = _season(commissioner.id, include_commissioner_as_member=False)
    commissioner_row = _participant(season.id, commissioner.id, 0)
    first_row, second_row = (_participant(season.id, uuid.uuid4(), index) for index in (1, 2))
    draft, round_record, match, saved_players = _two_player_draft(season, first_row, second_row)
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=uuid.uuid4(),
        invited_by_user_id=commissioner.id,
        token_hash="sha256:pending",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2099, 5, 1, 12, 0, tzinfo=UTC),
    )
    db = RoutedScheduleSession(
        [
            season,
            commissioner_row,
            first_row,
            second_row,
            draft,
            round_record,
            match,
            *saved_players,
            invite,
        ]
    )
    published_at = datetime(2099, 5, 20, 12, 0, tzinfo=UTC)

    asyncio.run(
        publish_schedule(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_global_roles=(),
            request_id="request-publish",
            now=published_at,
        )
    )

    assert draft.status is SeasonScheduleStatus.PUBLISHED
    assert invite.status is SeasonInviteStatus.CANCELED
    assert invite.canceled_at == published_at
    assert invite.canceled_by_user_id == commissioner.id
    assert [item.action for item in db.added if isinstance(item, AuditLog)] == [
        "invite.cancel",
        "schedule.publish",
    ]


@pytest.mark.parametrize(
    ("late_joiner_count", "expected_blockers"),
    [(0, ()), (1, ("schedule_membership_changed",))],
)
def test_validate_draft_schedule_blocks_when_members_changed_after_the_draft(
    late_joiner_count: int,
    expected_blockers: tuple[str, ...],
) -> None:
    commissioner = _user(username="commissioner")
    season = _season(commissioner.id, include_commissioner_as_member=False)
    commissioner_row = _participant(season.id, commissioner.id, 0)
    first_row, second_row = (
        _participant(season.id, uuid.uuid4(), index) for index in (1, 2)
    )
    late_rows = [
        _participant(season.id, uuid.uuid4(), 3 + index) for index in range(late_joiner_count)
    ]
    draft, round_record, match, saved_players = _two_player_draft(season, first_row, second_row)
    db = FakeScheduleQuerySession(
        execute_results=[
            [season],
            [commissioner_row],
            [draft],
            [round_record],
            [match],
            saved_players,
            [commissioner_row, first_row, second_row, *late_rows],
        ]
    )

    validation = asyncio.run(
        validate_draft_schedule(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_global_roles=(),
        )
    )

    assert validation.blockers == expected_blockers
    assert validation.is_valid is (not expected_blockers)


def _round_robin_season_rows(player_count: int, **season_overrides: object) -> list[object]:
    """A season with a five-week regular season and a generated draft for an even player count."""
    commissioner = _user(username="commissioner")
    season = _season(
        commissioner.id,
        **{
            "include_commissioner_as_member": False,
            "season_start_date": date(2027, 1, 2),
            "season_end_date": date(2027, 1, 30),
            "playoff_start_date": date(2027, 1, 31),
            "participant_limit": player_count,
            **season_overrides,
        },
    )
    commissioner_row = _participant(season.id, commissioner.id, 0)
    player_rows = [
        _participant(season.id, uuid.uuid4(), index) for index in range(1, player_count + 1)
    ]
    row_by_user = {row.user_id: row for row in player_rows}
    draft = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        status=SeasonScheduleStatus.DRAFT,
        version=1,
    )
    generated = generate_round_robin_draft(
        participant_user_ids=tuple(row.user_id for row in player_rows)
    )
    rounds = {
        round_number: SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=draft.id,
            round_number=round_number,
            label=f"Round {round_number}",
            round_start_date=date(2027, 1, 2),
        )
        for round_number in range(1, player_count)
    }
    matches = [
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=draft.id,
            round_id=rounds[entry.round_number].id,
            status=SeasonMatchStatus.SCHEDULED,
            is_bye=False,
            player_one_participant_id=row_by_user[entry.player_one_user_id].id,
            player_two_participant_id=row_by_user[entry.player_two_user_id].id,
            player_one_user_id=entry.player_one_user_id,
            player_two_user_id=entry.player_two_user_id,
        )
        for entry in generated.matches
    ]
    saved_players = [
        SeasonScheduleParticipant(
            id=uuid.uuid4(),
            schedule_id=draft.id,
            season_participant_id=row.id,
            user_id=row.user_id,
            display_order=order,
        )
        for order, row in enumerate(player_rows, start=1)
    ]
    return [
        season,
        commissioner_row,
        *player_rows,
        draft,
        *rounds.values(),
        *matches,
        *saved_players,
    ]


@pytest.mark.parametrize(
    ("player_count", "season_overrides", "expected_blockers"),
    [
        # Nine rounds: the last one starts on 2027-02-27, four weeks into the playoffs.
        (10, {}, ("schedule_exceeds_regular_season",)),
        # Five rounds: the last one starts on the regular season's last day.
        (6, {}, ()),
        (10, {"season_end_date": None}, ()),
        (10, {"season_start_date": None}, ()),
    ],
)
def test_validate_draft_schedule_blocks_rounds_that_start_after_the_regular_season(
    player_count: int,
    season_overrides: dict[str, object],
    expected_blockers: tuple[str, ...],
) -> None:
    rows = _round_robin_season_rows(player_count, **season_overrides)
    season = rows[0]
    assert isinstance(season, Season)

    validation = asyncio.run(
        validate_draft_schedule(
            RoutedScheduleSession(rows),
            season_id=season.id,
            actor_user_id=season.created_by_user_id,
            actor_global_roles=(),
        )
    )

    assert validation.blockers == expected_blockers
    assert validation.is_valid is (not expected_blockers)


def test_publish_schedule_refuses_rounds_that_start_after_the_regular_season() -> None:
    rows = _round_robin_season_rows(10)
    season, draft = rows[0], next(row for row in rows if isinstance(row, SeasonSchedule))
    assert isinstance(season, Season)

    with pytest.raises(schedule_services.ScheduleValidationError) as error:
        asyncio.run(
            publish_schedule(
                RoutedScheduleSession(rows),
                season_id=season.id,
                actor_user_id=season.created_by_user_id,
                actor_global_roles=(),
            )
        )

    assert error.value.blockers == ("schedule_exceeds_regular_season",)
    assert error.value.code == "schedule_publish_blocked"
    assert error.value.message == "The schedule's last week starts after the regular season ends."
    assert draft.status is SeasonScheduleStatus.DRAFT


def test_publish_schedule_publishes_a_schedule_that_fits_the_regular_season() -> None:
    rows = _round_robin_season_rows(6)
    season, draft = rows[0], next(row for row in rows if isinstance(row, SeasonSchedule))
    assert isinstance(season, Season)

    asyncio.run(
        publish_schedule(
            RoutedScheduleSession(rows),
            season_id=season.id,
            actor_user_id=season.created_by_user_id,
            actor_global_roles=(),
        )
    )

    assert draft.status is SeasonScheduleStatus.PUBLISHED


def test_get_draft_schedule_allows_active_member_for_scheduled_season() -> None:
    commissioner = _user(username="commish", display_name="Commissioner")
    member = _user(username="member", display_name="Member")
    season = _season(commissioner.id, status=SeasonStatus.SCHEDULED)
    commissioner_participant = _participant(season.id, commissioner.id, 0)
    member_participant = _participant(season.id, member.id, 1)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        status=SeasonScheduleStatus.DRAFT,
        version=2,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Round 1",
        round_start_date=date(2099, 6, 1),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=commissioner_participant.id,
        player_two_participant_id=member_participant.id,
        player_one_user_id=commissioner.id,
        player_two_user_id=member.id,
    )
    participant_snapshots: list[object] = [
        SeasonScheduleParticipant(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            season_participant_id=commissioner_participant.id,
            user_id=commissioner.id,
            display_order=1,
        ),
        SeasonScheduleParticipant(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            season_participant_id=member_participant.id,
            user_id=member.id,
            display_order=2,
        ),
    ]
    db = FakeScheduleQuerySession(
        execute_results=[
            [season],
            [member_participant],
            [schedule],
            [round_record],
            [match],
            participant_snapshots,
            [commissioner, member],
            [],
        ]
    )

    result = asyncio.run(
        get_schedule(
            db,
            season_id=season.id,
            actor_user_id=member.id,
            actor_global_roles=(),
            include_draft=True,
        )
    )

    assert result.schedule.status is SeasonScheduleStatus.DRAFT
    assert result.matches[0].player_one == commissioner
    assert result.matches[0].player_two == member
    assert result.validation.is_valid is True


def test_set_main_table_match_replaces_round_selection_and_audits() -> None:
    actor = _user(username="commish", display_name="Commissioner")
    player_one = _user(username="player-one", display_name="Player One")
    player_two = _user(username="player-two", display_name="Player Two")
    player_three = _user(username="player-three", display_name="Player Three")
    player_four = _user(username="player-four", display_name="Player Four")
    season = _season(actor.id, status=SeasonStatus.SCHEDULED)
    commissioner_participant = _participant(season.id, actor.id, 0)
    player_one_participant = _participant(season.id, player_one.id, 1)
    player_two_participant = _participant(season.id, player_two.id, 2)
    player_three_participant = _participant(season.id, player_three.id, 3)
    player_four_participant = _participant(season.id, player_four.id, 4)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Round 1",
        round_start_date=date(2099, 6, 1),
    )
    previous_main_table_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        is_main_table=True,
        player_one_participant_id=player_one_participant.id,
        player_two_participant_id=player_two_participant.id,
        player_one_user_id=player_one.id,
        player_two_user_id=player_two.id,
    )
    selected_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        is_main_table=False,
        player_one_participant_id=player_three_participant.id,
        player_two_participant_id=player_four_participant.id,
        player_one_user_id=player_three.id,
        player_two_user_id=player_four.id,
    )
    db = FakeScheduleQuerySession(
        execute_results=[
            [season],
            [commissioner_participant],
            [schedule],
            [selected_match],
            [previous_main_table_match, selected_match],
            [round_record],
            [player_three, player_four],
        ]
    )

    result = asyncio.run(
        set_main_table_match(
            db,
            season_id=season.id,
            match_id=selected_match.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            is_main_table=True,
            request_id="request-789",
        )
    )

    assert result.match == selected_match
    assert selected_match.is_main_table is True
    assert previous_main_table_match.is_main_table is False
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].action == "schedule.main_table_change"
    assert audit_logs[0].season_id == season.id
    assert audit_logs[0].request_id == "request-789"
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_set_main_table_match_rejects_non_commissioner() -> None:
    actor = _user(username="member")
    season = _season(uuid.uuid4(), status=SeasonStatus.SCHEDULED)
    member_participant = _participant(season.id, actor.id, 1)
    db = FakeScheduleQuerySession(execute_results=[[season], [member_participant]])

    try:
        asyncio.run(
            set_main_table_match(
                db,
                season_id=season.id,
                match_id=uuid.uuid4(),
                actor_user_id=actor.id,
                actor_global_roles=(),
                is_main_table=True,
            )
        )
    except ScheduleForbiddenError:
        pass
    else:
        raise AssertionError("Expected non-commissioner main table selection to be rejected.")

    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_published_match_edit_blockers_reject_result_activity_and_resolved_state() -> None:
    season_id = uuid.uuid4()
    schedule_id = uuid.uuid4()
    round_id = uuid.uuid4()
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=schedule_id,
        round_id=round_id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=uuid.uuid4(),
        player_two_user_id=uuid.uuid4(),
        result_activity_started_at=None,
    )

    assert (
        published_match_edit_blockers(
            match=match,
            round_start_date=date(2099, 6, 1),
            now=datetime(2099, 5, 1, tzinfo=UTC),
        )
        == ()
    )

    match.result_activity_started_at = datetime(2099, 5, 2, tzinfo=UTC)
    assert "result_activity_exists" in published_match_edit_blockers(
        match=match,
        round_start_date=date(2099, 6, 1),
        now=datetime(2099, 5, 1, tzinfo=UTC),
    )

    match.result_activity_started_at = None
    match.status = SeasonMatchStatus.COMPLETED
    assert "match_not_scheduled" in published_match_edit_blockers(
        match=match,
        round_start_date=date(2099, 6, 1),
        now=datetime(2099, 5, 1, tzinfo=UTC),
    )

    match.status = SeasonMatchStatus.SCHEDULED
    assert "match_round_not_future" in published_match_edit_blockers(
        match=match,
        round_start_date=date(2099, 5, 1),
        now=datetime(2099, 5, 2, tzinfo=UTC),
    )


def test_published_match_edit_blockers_lock_the_round_at_new_york_midnight() -> None:
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=uuid.uuid4(),
        schedule_id=uuid.uuid4(),
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=uuid.uuid4(),
        player_two_user_id=uuid.uuid4(),
        result_activity_started_at=None,
    )

    # 03:59 UTC on Jun 1 is still 11:59 PM on May 31 in New York.
    assert (
        published_match_edit_blockers(
            match=match,
            round_start_date=date(2099, 6, 1),
            now=datetime(2099, 6, 1, 3, 59, tzinfo=UTC),
        )
        == ()
    )
    assert "match_round_not_future" in published_match_edit_blockers(
        match=match,
        round_start_date=date(2099, 6, 1),
        now=datetime(2099, 6, 1, 4, 0, tzinfo=UTC),
    )


class FilteringScheduleSession(FakeScheduleSession):
    """Answers each query with the rows of its model whose columns hold every bound value."""

    def __init__(self, rows: list[object]) -> None:
        super().__init__()
        self.rows = rows

    async def execute(self, statement: Any) -> FakeExecuteResult:
        entity = statement.column_descriptions[0]["entity"]
        params = list(statement.compile().params.values())
        return FakeExecuteResult(
            [row for row in self.rows if isinstance(row, entity) and _row_holds(row, params)]
        )


def _row_holds(row: object, params: list[object]) -> bool:
    values = [getattr(row, column.key) for column in sa_inspect(row, raiseerr=True).mapper.column_attrs]
    # An IN (...) filter binds a collection: the row matches when it holds one of its items.
    return all(
        any(item in values for item in param)
        if isinstance(param, list | tuple | set | frozenset)
        else param in values
        for param in params
    )


@dataclass
class PublishedSchedule:
    db: FilteringScheduleSession
    season: Season
    commissioner: User
    player_rows: list[SeasonParticipant]
    rounds: list[SeasonScheduleRound]
    matches: list[SeasonMatch]

    def week(self, round_number: int) -> list[SeasonMatch]:
        round_id = self.rounds[round_number - 1].id
        return [match for match in self.matches if match.round_id == round_id]

    def edit(
        self,
        match: SeasonMatch,
        *,
        round_number: int | None = None,
        player_one_user_id: uuid.UUID | None = None,
        player_two_user_id: uuid.UUID | None = None,
        now: datetime = datetime(2099, 5, 1, tzinfo=UTC),
    ) -> schedule_services.ScheduleMatchResult:
        """Edits the match like the form does: fields left out keep their current values."""
        current_round = next(row for row in self.rounds if row.id == match.round_id)
        return asyncio.run(
            edit_published_match(
                self.db,
                season_id=self.season.id,
                match_id=match.id,
                actor_user_id=self.commissioner.id,
                actor_global_roles=(),
                round_number=round_number or current_round.round_number,
                player_one_user_id=cast(
                    uuid.UUID, player_one_user_id or match.player_one_user_id
                ),
                player_two_user_id=cast(
                    uuid.UUID, player_two_user_id or match.player_two_user_id
                ),
                request_id="request-edit",
                now=now,
            )
        )


def _published_schedule() -> PublishedSchedule:
    """A published four-player round robin: three future weeks of two matches each."""
    commissioner = _user(username="commissioner")
    season = _season(commissioner.id, include_commissioner_as_member=False)
    commissioner_row = _participant(season.id, commissioner.id, 0)
    users = [_user(username=f"player-{index}") for index in range(1, 5)]
    player_rows = [
        _participant(season.id, user.id, index) for index, user in enumerate(users, start=1)
    ]
    row_by_user = {row.user_id: row for row in player_rows}
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    rounds = [
        SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            round_number=number,
            label=f"Week {number}",
            round_start_date=date(2099, 6, 7 * number),
        )
        for number in (1, 2, 3)
    ]
    generated = generate_round_robin_draft(participant_user_ids=tuple(row_by_user))
    matches = [
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            round_id=rounds[entry.round_number - 1].id,
            status=SeasonMatchStatus.SCHEDULED,
            is_bye=False,
            player_one_participant_id=row_by_user[entry.player_one_user_id].id,
            player_two_participant_id=row_by_user[entry.player_two_user_id].id,
            player_one_user_id=entry.player_one_user_id,
            player_two_user_id=entry.player_two_user_id,
        )
        for entry in generated.matches
    ]
    saved_players = [
        SeasonScheduleParticipant(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            season_participant_id=row.id,
            user_id=row.user_id,
            display_order=order,
        )
        for order, row in enumerate(player_rows, start=1)
    ]
    db = FilteringScheduleSession(
        [
            season,
            commissioner,
            *users,
            commissioner_row,
            *player_rows,
            schedule,
            *rounds,
            *matches,
            *saved_players,
        ]
    )
    return PublishedSchedule(db, season, commissioner, player_rows, rounds, matches)


def test_edit_published_match_moves_a_match_to_another_week() -> None:
    schedule = _published_schedule()
    match = schedule.week(1)[0]

    result = schedule.edit(match, round_number=2)

    assert result.round.round_number == 2
    assert match.round_id == schedule.rounds[1].id
    assert [item.action for item in schedule.db.added if isinstance(item, AuditLog)] == [
        "schedule.published_match_edit"
    ]
    assert schedule.db.commit_count == 1
    assert schedule.db.rollback_count == 0


def test_edit_published_match_changes_a_player() -> None:
    schedule = _published_schedule()
    match, other_match = schedule.week(1)
    new_opponent = next(
        row for row in schedule.player_rows if row.user_id == other_match.player_one_user_id
    )

    result = schedule.edit(match, player_two_user_id=new_opponent.user_id)

    assert result.player_two is not None
    assert result.player_two.id == new_opponent.user_id
    assert match.player_two_participant_id == new_opponent.id
    assert schedule.db.commit_count == 1


def test_edit_published_match_refuses_a_player_against_themselves() -> None:
    schedule = _published_schedule()
    match = schedule.week(1)[0]

    with pytest.raises(ScheduleValidationError) as refusal:
        schedule.edit(match, player_two_user_id=match.player_one_user_id)

    assert refusal.value.blockers == ("self_pairing",)
    assert refusal.value.message == "A player can't play against themselves."


def test_edit_published_match_refuses_a_week_not_on_the_schedule() -> None:
    schedule = _published_schedule()
    match = schedule.week(1)[0]

    with pytest.raises(ScheduleValidationError) as refusal:
        schedule.edit(match, round_number=4)

    assert refusal.value.blockers == ("round_not_found",)
    assert refusal.value.message == "That week isn't on the schedule."
    assert match.round_id == schedule.rounds[0].id


# Weeks start Jun 7, 14 and 21; 04:00 UTC is midnight in New York in June.
@pytest.mark.parametrize(
    ("from_week", "to_week", "now"),
    [
        (3, 2, datetime(2099, 6, 14, 4, 0, tzinfo=UTC)),
        (2, 1, datetime(2099, 6, 8, 12, 0, tzinfo=UTC)),
    ],
    ids=["started_today", "started_earlier"],
)
def test_edit_published_match_refuses_a_move_to_a_week_that_has_started(
    from_week: int, to_week: int, now: datetime
) -> None:
    # A move into a started week unlocked its result entry at once (#588).
    schedule = _published_schedule()
    match = schedule.week(from_week)[0]

    with pytest.raises(ScheduleValidationError) as refusal:
        schedule.edit(match, round_number=to_week, now=now)

    assert refusal.value.code == "target_week_started"
    assert refusal.value.blockers == ("target_week_started",)
    assert refusal.value.message == "You can only move a match to a week that hasn't started."
    assert match.round_id == schedule.rounds[from_week - 1].id
    assert schedule.db.commit_count == 0
    assert schedule.db.rollback_count == 1


@pytest.mark.parametrize(
    ("from_week", "to_week", "now"),
    [
        # 03:59 UTC on Jun 14 is still 11:59 PM on Jun 13 in New York.
        (3, 2, datetime(2099, 6, 14, 3, 59, tzinfo=UTC)),
        (2, 3, datetime(2099, 6, 8, 12, 0, tzinfo=UTC)),
    ],
    ids=["starts_tomorrow", "later_week"],
)
def test_edit_published_match_moves_a_match_to_a_week_that_has_not_started(
    from_week: int, to_week: int, now: datetime
) -> None:
    schedule = _published_schedule()
    match = schedule.week(from_week)[0]

    result = schedule.edit(match, round_number=to_week, now=now)

    assert result.round.round_number == to_week
    assert match.round_id == schedule.rounds[to_week - 1].id
    assert schedule.db.commit_count == 1


@pytest.mark.parametrize("reason", ["removed_from_season", "not_on_schedule"])
def test_edit_published_match_refuses_a_player_not_active_on_the_schedule(reason: str) -> None:
    schedule = _published_schedule()
    match = schedule.week(1)[0]
    if reason == "removed_from_season":
        newcomer = next(
            row
            for row in schedule.player_rows
            if row.user_id not in (match.player_one_user_id, match.player_two_user_id)
        )
        newcomer.status = SeasonParticipantStatus.REMOVED
    else:
        newcomer = _participant(schedule.season.id, uuid.uuid4(), 5)
        schedule.db.rows.append(newcomer)
    original_opponent = match.player_two_user_id

    with pytest.raises(ScheduleValidationError) as refusal:
        schedule.edit(match, player_two_user_id=newcomer.user_id)

    assert refusal.value.blockers == ("unknown_participant",)
    assert refusal.value.message == "Both players must be active players on this schedule."
    assert match.player_two_user_id == original_opponent
    assert schedule.db.commit_count == 0


@pytest.mark.parametrize("finished", [False, True])
def test_catch_up_lets_a_past_round_match_be_edited_until_it_is_finished(finished: bool) -> None:
    schedule = _published_schedule()
    schedule.season.catch_up = True
    after_week_one = datetime(2099, 6, 20, tzinfo=UTC)
    schedule.season.catch_up_finished_at = after_week_one if finished else None
    match = schedule.week(1)[0]

    if finished:
        with pytest.raises(ScheduleValidationError) as refusal:
            schedule.edit(match, round_number=2, now=after_week_one)
        assert refusal.value.blockers == ("match_round_not_future",)
        assert match.round_id == schedule.rounds[0].id
    else:
        result = schedule.edit(match, round_number=2, now=after_week_one)
        assert result.round.round_number == 2
        assert schedule.db.commit_count == 1


def test_catch_up_still_refuses_a_past_round_match_with_result_activity() -> None:
    schedule = _published_schedule()
    schedule.season.catch_up = True
    match = schedule.week(1)[0]
    match.result_activity_started_at = datetime(2099, 6, 8, tzinfo=UTC)

    with pytest.raises(ScheduleValidationError) as refusal:
        schedule.edit(match, round_number=2, now=datetime(2099, 6, 20, tzinfo=UTC))

    assert refusal.value.blockers == ("result_activity_exists",)
    assert schedule.db.commit_count == 0


def test_edit_published_match_refuses_a_match_that_has_started() -> None:
    schedule = _published_schedule()
    match = schedule.week(1)[0]
    match.result_activity_started_at = datetime(2099, 4, 30, tzinfo=UTC)

    with pytest.raises(ScheduleValidationError) as refusal:
        schedule.edit(match, round_number=2)

    assert refusal.value.code == "published_match_edit_blocked"
    assert refusal.value.message == (
        "This match already has a result entry, so its week and players can't change."
    )
    assert "result_activity_exists" in refusal.value.blockers
    assert match.round_id == schedule.rounds[0].id
    assert schedule.db.commit_count == 0
    assert schedule.db.rollback_count == 1


@pytest.mark.parametrize(
    ("change", "keeps_agreed_time", "keeps_main_table"),
    [
        ("swap_order", True, True),
        ("re_pair", False, True),
        ("move_week", False, False),
    ],
)
def test_edit_published_match_keeps_agreed_time_and_main_table_only_while_they_still_fit(
    change: str,
    keeps_agreed_time: bool,
    keeps_main_table: bool,
) -> None:
    schedule = _published_schedule()
    match, other_match = schedule.week(1)
    agreed_at = datetime(2099, 6, 8, 19, 0, tzinfo=UTC)
    match.is_main_table = True
    match.agreed_match_time_at = agreed_at
    match.agreed_match_date = date(2099, 6, 8)
    match.agreed_match_time_set_by_user_id = match.player_one_user_id

    if change == "swap_order":
        schedule.edit(
            match,
            player_one_user_id=match.player_two_user_id,
            player_two_user_id=match.player_one_user_id,
        )
    elif change == "re_pair":
        schedule.edit(match, player_two_user_id=other_match.player_one_user_id)
    else:
        schedule.edit(match, round_number=2)

    assert (match.agreed_match_time_at == agreed_at) is keeps_agreed_time
    assert (match.agreed_match_date == date(2099, 6, 8)) is keeps_agreed_time
    assert (match.agreed_match_time_set_by_user_id is not None) is keeps_agreed_time
    assert match.is_main_table is keeps_main_table


def test_get_schedule_lists_the_saved_roster_including_a_player_with_no_fixtures() -> None:
    schedule = _published_schedule()
    left_out = schedule.player_rows[-1].user_id
    schedule.db.rows = [
        row
        for row in schedule.db.rows
        if not (
            isinstance(row, SeasonMatch)
            and left_out in (row.player_one_user_id, row.player_two_user_id)
        )
    ]

    result = asyncio.run(
        get_schedule(
            schedule.db,
            season_id=schedule.season.id,
            actor_user_id=schedule.commissioner.id,
            actor_global_roles=(),
        )
    )

    roster = [row.user_id for row in schedule.player_rows]
    assert [player.id for player in result.participants] == roster
    assert [player.id for player in ScheduleResponse.from_result(result).participants] == roster


# The season's commissioner hears of it only while their account holds schedule.write: one whose
# Commissioner role was removed keeps the seat, with the member keys only (#902, AID-952).
@pytest.mark.parametrize("commissioner_keys", [["schedule.write"], ["schedule.read"]])
@pytest.mark.parametrize("agreement", ["time", "date", "cleared"])
@pytest.mark.parametrize("in_catch_up", [False, True])
@pytest.mark.parametrize("kind", [SeasonScheduleKind.REGULAR_SEASON, SeasonScheduleKind.PLAYOFF])
def test_set_agreed_match_time_notifies_opponent_managers_and_audits(
    in_catch_up: bool, kind: SeasonScheduleKind, agreement: str, commissioner_keys: list[str]
) -> None:
    # Each reader sees the time in their profile timezone, else the league's (#272). A date
    # without a time reads as the date alone (D-155).
    cleared = agreement == "cleared"
    actor = _user(username="player-one", display_name="Player One")
    opponent = _user(username="player-two", display_name="Player Two", timezone="America/Chicago")
    commissioner = _user(username="commish", display_name="Commissioner")
    admin = _user(username="admin", display_name="Admin", timezone="America/Los_Angeles")
    season = _season(actor.id, status=SeasonStatus.SCHEDULED, catch_up=in_catch_up)
    actor_participant = _participant(season.id, actor.id, 1)
    opponent_participant = _participant(season.id, opponent.id, 2)
    commissioner_participant = _participant(season.id, commissioner.id, 0)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=kind,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Round 1",
        round_start_date=date(2099, 6, 1),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=actor_participant.id,
        player_two_participant_id=opponent_participant.id,
        player_one_user_id=actor.id,
        player_two_user_id=opponent.id,
    )
    agreed_time = datetime(2099, 6, 2, 23, 0, tzinfo=UTC) if agreement == "time" else None
    agreed_date = None if cleared else date(2099, 6, 2)
    told = "schedule.write" in commissioner_keys
    # Catch-up sends no notifications, so it never looks up the managers or the match's names.
    notice: list[list[object]] = (
        []
        if in_catch_up
        else [[round_record], [opponent, actor, *([commissioner] if told else []), admin]]
    )
    managers: list[list[object]] = (
        []
        if in_catch_up
        # The seats, the Admins, then the commissioner's roles and keys.
        else [
            [actor_participant, opponent_participant, commissioner_participant],
            [admin],
            [],
            list(commissioner_keys),
        ]
    )
    # A date or time is checked against the match's round (#813).
    round_check: list[list[object]] = [] if cleared else [[round_record]]
    db = FakeScheduleQuerySession(
        execute_results=[
            [season],
            [actor_participant],
            [match],
            [schedule],
            # No result yet, so the time can still change (#737).
            [],
            *round_check,
            *managers,
            *notice,
            [round_record],
            [opponent, actor],
        ]
    )

    result = asyncio.run(
        set_agreed_match_time(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            agreed_match_date=None if agreement == "time" else agreed_date,
            agreed_match_time_at=agreed_time,
            request_id="request-123",
        )
    )

    assert result.match.agreed_match_time_at == agreed_time
    # A time sets its New York date too.
    assert result.match.agreed_match_date == agreed_date
    assert result.match.agreed_match_time_set_by_user_id == actor.id
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.user_id for notification in notifications} == (
        set() if in_catch_up else {opponent.id, admin.id, *([commissioner.id] if told else [])}
    )
    assert all(notification.resource_id == match.id for notification in notifications)
    assert {notification.type for notification in notifications} == (
        set() if in_catch_up else {NotificationType.MATCH_TIME_UPDATED}
    )
    week = "Week 1" if kind is SeasonScheduleKind.REGULAR_SEASON else "Round 1"

    def change(time: str) -> str:
        if cleared:
            return "no longer has an agreed time."
        return f"is now set for {'Tue, Jun 2' if agreement == 'date' else time}."

    assert {notification.user_id: notification.body for notification in notifications} == (
        {}
        if in_catch_up
        else {
            opponent.id: f"Your {week} match vs Player One {change('Tue, Jun 2, 6:00 PM CDT')}",
            **(
                {
                    commissioner.id: (
                        f"The {week} match Player One vs Player Two"
                        f" {change('Tue, Jun 2, 7:00 PM EDT')}"
                    )
                }
                if told
                else {}
            ),
            admin.id: f"The {week} match Player One vs Player Two {change('Tue, Jun 2, 4:00 PM PDT')}",
        }
    )
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].action == "schedule.agreed_time_change"
    assert audit_logs[0].season_id == season.id
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1
    assert db.rollback_count == 0
    # The match's own schedule counts, whatever its kind.
    assert not any(
        "season_schedules.kind" in str(cast(Any, statement).whereclause)
        for statement in db.statements
    )


@pytest.mark.parametrize(
    ("schedule_status", "actor_in_match", "both_players_known", "error"),
    [
        (SeasonScheduleStatus.DRAFT, True, True, ScheduleNotFoundError),
        (SeasonScheduleStatus.PUBLISHED, False, True, ScheduleForbiddenError),
        (SeasonScheduleStatus.PUBLISHED, True, False, ScheduleValidationError),
    ],
    ids=["draft-schedule", "outsider", "opponent-unknown"],
)
def test_set_agreed_match_time_refuses_playoff_match(
    schedule_status: SeasonScheduleStatus,
    actor_in_match: bool,
    both_players_known: bool,
    error: type[Exception],
) -> None:
    actor = _user(username="actor")
    player = _user(username="player")
    opponent = _user(username="opponent")
    season = _season(actor.id, status=SeasonStatus.ACTIVE)
    actor_participant = _participant(season.id, actor.id, 1)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.PLAYOFF,
        status=schedule_status,
        version=1,
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=actor.id if actor_in_match else player.id,
        player_two_user_id=opponent.id if both_players_known else None,
    )
    db = FakeScheduleQuerySession(
        execute_results=[[season], [actor_participant], [match], [schedule]]
    )

    with pytest.raises(error) as raised:
        asyncio.run(
            set_agreed_match_time(
                db,
                season_id=season.id,
                match_id=match.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                agreed_match_time_at=datetime(2099, 9, 8, 23, 0, tzinfo=UTC),
            )
        )

    if isinstance(raised.value, ScheduleValidationError):
        assert raised.value.blockers == ("bye_not_editable_as_match",)
        assert (raised.value.code, raised.value.message) == (
            "bye_not_editable_as_match",
            "This playoff match is still waiting for a player. "
            "Set a time once both players are known.",
        )
    assert db.commit_count == 0
    assert not [item for item in db.added if isinstance(item, Notification)]


# The match's result, and its current attempt's entry if any: once either stands, the time is
# fixed (#737). A withdrawn entry or a reset leaves no entry on the current attempt.
_AGREED_TIME_RESULTS: dict[str, tuple[SeasonMatchResultStatus | None, tuple[int, ...]]] = {
    "no-result": (None, ()),
    "entry-withdrawn": (SeasonMatchResultStatus.PENDING, ()),
    "reset": (SeasonMatchResultStatus.PENDING, (1,)),
    "entry-waiting": (SeasonMatchResultStatus.PENDING, (2,)),
    "confirmed": (SeasonMatchResultStatus.CONFIRMED, ()),
    "disputed": (SeasonMatchResultStatus.DISPUTED, ()),
    "forfeit": (SeasonMatchResultStatus.FORFEIT, ()),
    "cancelled": (SeasonMatchResultStatus.CANCELLED, ()),
}


@pytest.mark.parametrize("actor_is_admin", [False, True], ids=["player", "admin"])
@pytest.mark.parametrize("state", list(_AGREED_TIME_RESULTS))
def test_set_agreed_match_time_is_fixed_once_a_result_is_entered(
    state: str, actor_is_admin: bool
) -> None:
    # Moving the time later would lock the page again while the entry's deadline runs (#737).
    player = _user(username="player")
    opponent = _user(username="opponent")
    admin = _user(username="admin")
    actor = admin if actor_is_admin else player
    # A catch-up season sends no notices, so a saved time takes no more lookups.
    season = _season(player.id, status=SeasonStatus.ACTIVE, catch_up=True)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Round 1",
        round_start_date=date(2099, 6, 1),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=player.id,
        player_two_user_id=opponent.id,
    )
    status, entry_attempts = _AGREED_TIME_RESULTS[state]
    result_rows: list[list[Any]] = (
        [[]]
        if status is None
        else [
            [
                SeasonMatchResult(
                    id=uuid.uuid4(),
                    season_id=season.id,
                    schedule_id=schedule.id,
                    match_id=match.id,
                    status=status,
                    attempt_number=2,
                )
            ],
            *(
                [[(match.id, attempt) for attempt in entry_attempts]]
                if status is SeasonMatchResultStatus.PENDING
                else []
            ),
        ]
    )
    fixed = state not in {"no-result", "entry-withdrawn", "reset"}
    db = FakeScheduleQuerySession(
        execute_results=[
            [season],
            [] if actor_is_admin else [_participant(season.id, player.id, 1)],
            [match],
            [schedule],
            *result_rows,
            # Its range check, then the answer.
            [round_record],
            [round_record],
            [opponent, player],
        ]
    )
    agreed_time = datetime(2099, 6, 2, 23, 0, tzinfo=UTC)

    def save() -> object:
        return asyncio.run(
            set_agreed_match_time(
                db,
                season_id=season.id,
                match_id=match.id,
                actor_user_id=actor.id,
                actor_global_roles=(GlobalRole.ADMIN,) if actor_is_admin else (),
                agreed_match_time_at=agreed_time,
            )
        )

    if not fixed:
        save()
        assert match.agreed_match_time_at == agreed_time
        assert db.commit_count == 1
        return
    with pytest.raises(ScheduleValidationError) as raised:
        save()
    assert raised.value.blockers == ("agreed_time_fixed",)
    assert (raised.value.code, raised.value.message) == (
        "agreed_time_fixed",
        "The match time can't change once a result is entered.",
    )
    assert match.agreed_match_time_at is None
    assert db.commit_count == 0
    assert not [item for item in db.added if isinstance(item, Notification)]


def test_set_agreed_match_time_refuses_a_time_on_another_new_york_date() -> None:
    # A date and a time name the same New York day (D-155): 1:00 AM UTC on Jun 3 is Jun 2 there.
    actor = _user(username="actor")
    opponent = _user(username="opponent")
    season = _season(actor.id, status=SeasonStatus.ACTIVE)
    actor_participant = _participant(season.id, actor.id, 1)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=actor.id,
        player_two_user_id=opponent.id,
    )
    db = FakeScheduleQuerySession(
        execute_results=[[season], [actor_participant], [match], [schedule]]
    )

    with pytest.raises(ScheduleValidationError) as raised:
        asyncio.run(
            set_agreed_match_time(
                db,
                season_id=season.id,
                match_id=match.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                agreed_match_date=date(2099, 6, 3),
                agreed_match_time_at=datetime(2099, 6, 3, 1, 0, tzinfo=UTC),
            )
        )

    assert raised.value.blockers == ("agreed_match_date_mismatch",)
    assert match.agreed_match_date is None
    assert db.commit_count == 0


def _published_match(
    *,
    kind: SeasonScheduleKind,
    first_day: date | None,
    as_admin: bool = False,
    status: SeasonStatus = SeasonStatus.ACTIVE,
    catch_up: bool = True,
) -> tuple[SeasonMatch, FakeScheduleQuerySession, Callable[..., ScheduleMatchResult]]:
    """A published round 2 match, and a save of its agreed time by a player or an admin. A
    catch-up season sends no notices, so a save takes no more lookups."""
    player = _user(username="player")
    opponent = _user(username="opponent")
    season = _season(player.id, status=status, catch_up=catch_up)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=kind,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=2,
        label="Playoff Round 2" if kind is SeasonScheduleKind.PLAYOFF else "Round 2",
        round_start_date=first_day,
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=player.id,
        player_two_user_id=opponent.id,
    )
    db = FakeScheduleQuerySession(execute_results=[])

    def save(*, on: date | None = None, at: datetime | None = None) -> ScheduleMatchResult:
        round_check: list[list[object]] = [] if on is None and at is None else [[round_record]]
        # Outside catch-up a save tells the opponent: no commissioner seats, no Admins, then the
        # notice's round and names.
        notice: list[list[object]] = (
            [] if catch_up else [[], [], [round_record], [player, opponent]]
        )
        db.execute_results = [
            [season],
            [] if as_admin else [_participant(season.id, player.id, 1)],
            [match],
            [schedule],
            # No result yet.
            [],
            *round_check,
            *notice,
            [round_record],
            [player, opponent],
        ]
        return asyncio.run(
            set_agreed_match_time(
                db,
                season_id=season.id,
                match_id=match.id,
                actor_user_id=uuid.uuid4() if as_admin else player.id,
                actor_global_roles=(GlobalRole.ADMIN,) if as_admin else (),
                agreed_match_date=on,
                agreed_match_time_at=at,
            )
        )

    return match, db, save


_TOKYO, _LOS_ANGELES = ZoneInfo("Asia/Tokyo"), ZoneInfo("America/Los_Angeles")
_KINDS = [SeasonScheduleKind.REGULAR_SEASON, SeasonScheduleKind.PLAYOFF]


@pytest.mark.parametrize("kind", _KINDS)
@pytest.mark.parametrize(
    ("first_day", "agreed", "new_york_date"),
    [
        (date(2099, 6, 1), date(2099, 6, 1), date(2099, 6, 1)),
        (date(2099, 6, 1), date(2099, 6, 7), date(2099, 6, 7)),
        # The round runs from New York midnight to the one a week later, which it leaves out.
        (date(2099, 6, 1), datetime(2099, 6, 1, 4, 0, tzinfo=UTC), date(2099, 6, 1)),
        (date(2099, 6, 1), datetime(2099, 6, 8, 3, 59, tzinfo=UTC), date(2099, 6, 7)),
        # In the round in New York, on the viewer's own calendar a day after or before it.
        (date(2099, 6, 1), datetime(2099, 6, 8, 8, 0, tzinfo=_TOKYO), date(2099, 6, 7)),
        (date(2099, 6, 1), datetime(2099, 5, 31, 21, 0, tzinfo=_LOS_ANGELES), date(2099, 6, 1)),
        # The clocks go back on Sun, Nov 1, 2026, and forward on Sun, Mar 14, 2027.
        (date(2026, 10, 26), datetime(2026, 10, 26, 4, 0, tzinfo=UTC), date(2026, 10, 26)),
        (date(2026, 10, 26), datetime(2026, 11, 2, 4, 59, tzinfo=UTC), date(2026, 11, 1)),
        (date(2027, 3, 8), datetime(2027, 3, 8, 5, 0, tzinfo=UTC), date(2027, 3, 8)),
        (date(2027, 3, 8), datetime(2027, 3, 15, 3, 59, tzinfo=UTC), date(2027, 3, 14)),
        # A round with no dates yet holds any day.
        (None, date(2099, 12, 25), date(2099, 12, 25)),
    ],
)
def test_set_agreed_match_time_accepts_every_new_york_day_of_the_round(
    kind: SeasonScheduleKind, first_day: date | None, agreed: date, new_york_date: date
) -> None:
    match, db, save = _published_match(kind=kind, first_day=first_day)
    at = agreed if isinstance(agreed, datetime) else None

    save(on=None if at else agreed, at=at)

    assert (match.agreed_match_date, match.agreed_match_time_at) == (new_york_date, at)
    assert db.commit_count == 1


@pytest.mark.parametrize("as_admin", [False, True], ids=["player", "admin"])
@pytest.mark.parametrize("kind", _KINDS)
@pytest.mark.parametrize(
    ("first_day", "agreed"),
    [
        (date(2099, 6, 1), date(2099, 5, 31)),
        (date(2099, 6, 1), date(2099, 6, 8)),
        (date(2099, 6, 1), datetime(2099, 6, 1, 3, 59, tzinfo=UTC)),
        (date(2099, 6, 1), datetime(2099, 6, 8, 4, 0, tzinfo=UTC)),
        # On one of the round's dates for the viewer, but outside it in New York.
        (date(2099, 6, 1), datetime(2099, 6, 1, 9, 0, tzinfo=_TOKYO)),
        (date(2099, 6, 1), datetime(2099, 6, 7, 21, 30, tzinfo=_LOS_ANGELES)),
        # The clocks go back on Sun, Nov 1, 2026, and forward on Sun, Mar 14, 2027.
        (date(2026, 10, 26), datetime(2026, 11, 2, 5, 0, tzinfo=UTC)),
        (date(2027, 3, 8), datetime(2027, 3, 8, 4, 59, tzinfo=UTC)),
        (date(2027, 3, 8), datetime(2027, 3, 15, 4, 0, tzinfo=UTC)),
    ],
)
def test_set_agreed_match_time_refuses_a_day_outside_the_round(
    first_day: date, agreed: date, kind: SeasonScheduleKind, as_admin: bool
) -> None:
    match, db, save = _published_match(kind=kind, first_day=first_day, as_admin=as_admin)
    at = agreed if isinstance(agreed, datetime) else None

    with pytest.raises(ScheduleValidationError) as raised:
        save(on=None if at else agreed, at=at)

    label = "Playoff Round 2" if kind is SeasonScheduleKind.PLAYOFF else "Week 2"
    dates = {
        date(2099, 6, 1): "Mon, Jun 1 – Sun, Jun 7",
        date(2026, 10, 26): "Mon, Oct 26 – Sun, Nov 1",
        date(2027, 3, 8): "Mon, Mar 8 – Sun, Mar 14",
    }[first_day]
    assert raised.value.blockers == ("agreed_date_outside_round",)
    assert (raised.value.status_code, raised.value.code, raised.value.message) == (
        422,
        "agreed_date_outside_round",
        f"That day is outside {label} ({dates}, New York time). Pick another day.",
    )
    assert (match.agreed_match_date, match.agreed_match_time_at) == (None, None)
    assert db.commit_count == 0


def test_clearing_an_agreed_time_works_outside_its_round() -> None:
    # Stored before the round's days were checked (#813).
    match, db, save = _published_match(
        kind=SeasonScheduleKind.REGULAR_SEASON, first_day=date(2099, 6, 1)
    )
    match.agreed_match_date = date(2099, 6, 8)
    match.agreed_match_time_at = datetime(2099, 6, 8, 23, 0, tzinfo=UTC)

    cleared = save().match

    assert (cleared.agreed_match_date, cleared.agreed_match_time_at) == (None, None)
    assert db.commit_count == 1


def test_set_agreed_match_time_is_refused_on_an_archived_season() -> None:
    # Outside catch-up, so a save would tell the opponent.
    match, db, save = _published_match(
        kind=SeasonScheduleKind.REGULAR_SEASON,
        first_day=date(2099, 6, 1),
        status=SeasonStatus.ARCHIVED,
        catch_up=False,
    )

    with pytest.raises(ScheduleValidationError) as raised:
        save(on=date(2099, 6, 2))

    assert raised.value.blockers == ("season_archived",)
    assert (raised.value.status_code, raised.value.code, raised.value.message) == (
        422,
        "season_archived",
        "Matches can't change once the season is archived.",
    )
    assert (match.agreed_match_date, match.agreed_match_time_at) == (None, None)
    # No notice and no audit row.
    assert db.added == []
    assert (db.commit_count, db.rollback_count) == (0, 1)


def test_set_main_table_match_is_refused_on_an_archived_season() -> None:
    commissioner = _user(username="commish")
    player = _user(username="player")
    opponent = _user(username="opponent")
    season = _season(commissioner.id, status=SeasonStatus.ARCHIVED)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=2,
        label="Round 2",
        round_start_date=date(2099, 6, 1),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        is_main_table=False,
        player_one_user_id=player.id,
        player_two_user_id=opponent.id,
    )
    # Without the archived check the mark goes on: the week's matches, the round, the names.
    db = FakeScheduleQuerySession(
        execute_results=[
            [season],
            [_participant(season.id, commissioner.id, 0)],
            [schedule],
            [match],
            [match],
            [round_record],
            [player, opponent],
        ]
    )

    with pytest.raises(ScheduleValidationError) as raised:
        asyncio.run(
            set_main_table_match(
                db,
                season_id=season.id,
                match_id=match.id,
                actor_user_id=commissioner.id,
                actor_global_roles=(),
                is_main_table=True,
            )
        )

    assert (raised.value.status_code, raised.value.code, raised.value.message) == (
        422,
        "season_archived",
        "Matches can't change once the season is archived.",
    )
    assert match.is_main_table is False
    assert db.added == []
    assert (db.commit_count, db.rollback_count) == (0, 1)


def test_set_agreed_match_time_locks_the_season_then_the_match_before_it_reads_the_round() -> None:
    # A settings save dates rounds under the season lock, so the round read here is final (#813).
    _, db, save = _published_match(
        kind=SeasonScheduleKind.REGULAR_SEASON, first_day=date(2099, 6, 1)
    )

    save(on=date(2099, 6, 2))

    statements = [str(statement) for statement in db.statements]
    locks = [sql for sql in statements if sql.endswith("FOR UPDATE")]
    assert [sql.split(".")[0] for sql in locks] == ["SELECT seasons", "SELECT season_matches"]
    first_round_read = next(
        index
        for index, sql in enumerate(statements)
        if sql.startswith("SELECT season_schedule_rounds.")
    )
    assert first_round_read > statements.index(locks[-1])
