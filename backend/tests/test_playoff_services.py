from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy.sql.dml import Delete
from sqlalchemy.sql.selectable import Select

from app.modules.audit.models import AuditLog
from app.modules.auth.models import GlobalRole
from app.modules.seasons import results as result_services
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
    SeasonPlayoffBracket,
    SeasonPlayoffBracketStatus,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonResultSubmissionKind,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.seasons.playoffs import (
    PlayoffBracketResult,
    PlayoffServiceError,
    PlayoffValidationError,
    _planned_matches,
    _PlannedMatch,
    _sync_season_match_from_playoff_match,
    adjust_draft_playoff_seeds,
    advance_playoff_match_result,
    finalize_playoff_bracket,
    generate_playoff_bracket,
    get_playoff_bracket,
    get_playoff_bracket_by_id,
    publish_playoff_bracket,
    reopen_playoff_bracket,
)
from app.modules.seasons.schemas import PlayoffBracketResponse
from app.modules.seasons.shared import _playoff_round_count
from app.modules.users.models import User, UserStatus
from tests.support.season_api_fixtures import SEASON_WINDOW_LOCK_SQL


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


def _season_players_filter(statement: object) -> dict[str, Any] | None:
    """The filter values of a whole-season participant read, or None for any other statement."""
    if not isinstance(statement, Select):
        return None
    columns = statement.column_descriptions
    if len(columns) != 1 or columns[0]["expr"] is not SeasonParticipant:
        return None
    params = statement.compile().params
    return None if "user_id_1" in params else params


class FakePlayoffSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        # Who is in the season, for the read that finds the players to notify.
        self.season_participants: list[SeasonParticipant] = []
        # The season's pending invites, which finalizing expires (#953).
        self.pending_invites: list[SeasonInvite] = []
        self.added: list[object] = []
        self.deleted: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def delete(self, value: object) -> None:
        self.deleted.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        if str(statement).startswith(SEASON_WINDOW_LOCK_SQL):
            return FakeExecuteResult([])
        if "FROM season_invites" in str(statement):
            return FakeExecuteResult(list(self.pending_invites))
        players_filter = _season_players_filter(statement)
        if players_filter is not None:
            return FakeExecuteResult(
                [
                    row
                    for row in self.season_participants
                    if row.season_id == players_filter["season_id_1"]
                    and row.status == players_filter["status_1"]
                ]
            )
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


def _user(index: int, **overrides: object) -> User:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "email": f"player-{index}@example.com",
        "username": f"player-{index}",
        "display_name": f"Player {index}",
        "password_hash": "$argon2id$hash",
        "status": UserStatus.ACTIVE,
        "email_verified_at": datetime(2099, 5, 1, 12, 0, tzinfo=UTC),
    }
    values.update(overrides)
    return User(**values)


def _season(actor_user_id: uuid.UUID, **overrides: object) -> Season:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Season One",
        "status": SeasonStatus.ACTIVE,
        "created_by_user_id": actor_user_id,
        "selected_set_id": uuid.uuid4(),
        "season_start_date": date(2099, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "season_end_date": date(2099, 8, 31),
        "playoff_start_date": date(2099, 9, 7),
        "playoff_end_date": None,
        "playoff_slots": 6,
        "participant_limit": 8,
        "deck_minimum_size": 40,
        "max_copies_per_card": None,
    }
    values.update(overrides)
    return Season(**values)


def _participant(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    role: SeasonParticipantRole = SeasonParticipantRole.MEMBER,
) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=role,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )


def _regular_schedule(season_id: uuid.UUID) -> SeasonSchedule:
    return SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season_id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )


def _playoff_schedule(season_id: uuid.UUID, status: SeasonScheduleStatus) -> SeasonSchedule:
    return SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season_id,
        kind=SeasonScheduleKind.PLAYOFF,
        status=status,
        version=1,
    )


def _bracket(
    season: Season,
    schedule: SeasonSchedule,
    *,
    status: SeasonPlayoffBracketStatus = SeasonPlayoffBracketStatus.DRAFT,
) -> SeasonPlayoffBracket:
    return SeasonPlayoffBracket(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        status=status,
        size=season.playoff_slots,
        generated_at=datetime(2099, 9, 1, 12, 0, tzinfo=UTC),
        generated_by_user_id=season.created_by_user_id,
    )


def test_generate_six_player_playoff_bracket_creates_byes_and_placement_placeholders() -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    users = tuple(_user(index) for index in range(1, 7))
    participant_rows = tuple(
        (_participant(season_id=season.id, user_id=user.id), user) for user in users
    )
    regular_schedule = _regular_schedule(season.id)
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [],
            [regular_schedule],
            [],
            [],
            list(participant_rows),
            # No reserved season blocks setting the empty playoff end date.
            [],
        ]
    )
    # A draft stays with the commissioner who made it (#747).
    db.season_participants = [manager, *(row for row, _ in participant_rows)]

    result = asyncio.run(
        generate_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            request_id="request-123",
            now=datetime(2099, 9, 1, 12, 0, tzinfo=UTC),
        )
    )

    assert result.bracket.status is SeasonPlayoffBracketStatus.DRAFT
    assert result.bracket.size == 6
    assert result.schedule.kind is SeasonScheduleKind.PLAYOFF
    assert result.schedule.status is SeasonScheduleStatus.DRAFT
    assert [seed.seed_number for seed in result.seeds] == [1, 2, 3, 4, 5, 6]
    matches_by_label = {match.label: match for match in result.matches}
    assert set(matches_by_label) == {
        "Quarterfinal 1",
        "Quarterfinal 2",
        "Semifinal 1",
        "Semifinal 2",
        "Championship",
        "3rd Place",
        "5th Place",
    }
    assert matches_by_label["Semifinal 1"].player_one_seed_number == 1
    assert matches_by_label["Semifinal 2"].player_one_seed_number == 2
    assert matches_by_label["Quarterfinal 1"].player_one_seed_number == 3
    assert matches_by_label["Quarterfinal 1"].player_two_seed_number == 6
    assert matches_by_label["Quarterfinal 2"].player_one_seed_number == 4
    assert matches_by_label["Quarterfinal 2"].player_two_seed_number == 5
    assert matches_by_label["5th Place"].winner_place == 5
    assert matches_by_label["5th Place"].loser_place == 6
    assert len([item for item in db.added if isinstance(item, SeasonMatch)]) == 2
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert [(notification.user_id, notification.type) for notification in notifications] == [
        (actor.id, NotificationType.PLAYOFFS)
    ]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["season.playoff_generate"]
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1


class DeleteRecordingPlayoffSession(FakePlayoffSession):
    """Records each bulk delete's table without taking a queued result for it."""

    def __init__(self, execute_results: list[list[object]]) -> None:
        super().__init__(execute_results)
        self.deleted_tables: list[str] = []

    async def execute(self, statement: object) -> FakeExecuteResult:
        if isinstance(statement, Delete):
            self.deleted_tables.append(statement.table.description)
            return FakeExecuteResult([])
        return await super().execute(statement)


_AGREED_AT = datetime(2099, 9, 9, 23, 0, tzinfo=UTC)
_AGREED_ON = date(2099, 9, 9)


def _hand_ordered_draft_session(
    *,
    season_status: SeasonStatus = SeasonStatus.ACTIVE,
    reopened: bool = True,
    old_pairs: tuple[tuple[int, int, int], ...] = ((1, 2, 5), (1, 0, 4)),
    playoff_start_date: date = date(2099, 9, 7),
) -> tuple[DeleteRecordingPlayoffSession, Season, User, tuple[User, ...], SeasonPlayoffBracket]:
    """A session for generating over a six-player draft whose old season matches are
    `old_pairs` of (round number, player one index, player two index)."""
    actor = _user(0, username="commissioner")
    season = _season(actor.id, status=season_status, playoff_start_date=playoff_start_date)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    # No regular-season results, so the standings rank the six players by username.
    users = tuple(_user(index) for index in range(1, 7))
    participant_rows = tuple(
        (_participant(season_id=season.id, user_id=user.id), user) for user in users
    )
    old_schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    old_bracket = _bracket(season, old_schedule)
    # Only a reopened draft was ever published, so only its players could agree a time.
    if reopened:
        old_bracket.reopened_at = datetime(2099, 9, 3, 12, 0, tzinfo=UTC)
    old_season_matches = tuple(
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=old_schedule.id,
            round_id=uuid.uuid4(),
            status=SeasonMatchStatus.SCHEDULED,
            is_bye=False,
            player_one_user_id=users[one].id,
            player_two_user_id=users[two].id,
            # The first pair agreed a date and a time, the others only a date (D-155).
            agreed_match_date=_AGREED_ON if reopened else None,
            agreed_match_time_at=_AGREED_AT if reopened and index == 0 else None,
            agreed_match_time_set_by_user_id=users[one].id if reopened else None,
        )
        for index, (_, one, two) in enumerate(old_pairs)
    )
    old_playoff_matches = tuple(
        SeasonPlayoffMatch(
            id=uuid.uuid4(),
            bracket_id=old_bracket.id,
            schedule_id=old_schedule.id,
            round_number=round_number,
            match_number=match_number,
            label=f"Match {match_number}",
            bracket_stage="championship",
            match_id=season_match.id,
        )
        for match_number, ((round_number, _, _), season_match) in enumerate(
            zip(old_pairs, old_season_matches, strict=True), start=1
        )
    )
    db = DeleteRecordingPlayoffSession(
        execute_results=[
            [season],
            [manager],
            [old_bracket],
            # No playoff results.
            [],
            list(old_playoff_matches),
            list(old_season_matches),
            [_regular_schedule(season.id)],
            [],
            [],
            list(participant_rows),
            # No reserved season blocks setting the empty playoff end date.
            [],
        ]
    )
    return db, season, actor, users, old_bracket


def _regenerate_hand_ordered_draft(
    *,
    reopened: bool = True,
    old_pairs: tuple[tuple[int, int, int], ...] = ((1, 2, 5), (1, 0, 4)),
    playoff_start_date: date = date(2099, 9, 7),
) -> tuple[
    PlayoffBracketResult,
    DeleteRecordingPlayoffSession,
    tuple[User, ...],
    SeasonPlayoffBracket,
]:
    # By default the hand-made order put player 4 first, so the quarterfinals were 3 v 6 and
    # 1 v 5, and on a reopened draft both pairs agreed a time while it was published.
    db, season, actor, users, old_bracket = _hand_ordered_draft_session(
        reopened=reopened,
        old_pairs=old_pairs,
        playoff_start_date=playoff_start_date,
    )
    result = asyncio.run(
        generate_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            request_id="request-123",
            now=datetime(2099, 9, 4, 12, 0, tzinfo=UTC),
        )
    )
    return result, db, users, old_bracket


@pytest.mark.parametrize("reopened", [False, True], ids=["never-published", "reopened"])
def test_generating_again_replaces_a_draft_bracket_with_seeds_from_the_current_standings(
    reopened: bool,
) -> None:
    result, db, users, old_bracket = _regenerate_hand_ordered_draft(reopened=reopened)

    # The same foreign-key order as deleting a season's rows.
    assert db.deleted_tables == [
        "season_playoff_matches",
        "season_playoff_seeds",
        "season_playoff_brackets",
        "season_matches",
        "season_schedule_participants",
        "season_schedule_rounds",
        "season_schedules",
    ]
    assert result.bracket.id != old_bracket.id
    assert result.bracket.status is SeasonPlayoffBracketStatus.DRAFT
    assert result.result_activity_started is False
    assert result.schedule.id != old_bracket.schedule_id
    assert [seed.user_id for seed in result.seeds] == [user.id for user in users]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["season.playoff_generate"]
    assert audit_logs[0].metadata_json["replaced_draft_bracket_id"] == str(old_bracket.id)
    # A never-published draft has no agreed times to carry.
    assert audit_logs[0].metadata_json["carried_agreed_times"] == (1 if reopened else 0)
    assert db.commit_count == 1


def test_generating_again_keeps_an_agreed_time_only_where_the_same_pairing_survives() -> None:
    _, db, users, _ = _regenerate_hand_ordered_draft()

    season_matches = {
        frozenset((match.player_one_user_id, match.player_two_user_id)): match
        for match in db.added
        if isinstance(match, SeasonMatch)
    }
    # The standings order meets 3 v 6 again, and 4 v 5 instead of the hand-made 1 v 5.
    assert set(season_matches) == {
        frozenset((users[2].id, users[5].id)),
        frozenset((users[3].id, users[4].id)),
    }
    kept = season_matches[frozenset((users[2].id, users[5].id))]
    changed = season_matches[frozenset((users[3].id, users[4].id))]
    assert (
        kept.agreed_match_date,
        kept.agreed_match_time_at,
        kept.agreed_match_time_set_by_user_id,
    ) == (_AGREED_ON, _AGREED_AT, users[2].id)
    assert (
        changed.agreed_match_date,
        changed.agreed_match_time_at,
        changed.agreed_match_time_set_by_user_id,
    ) == (None, None, None)
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].metadata_json["carried_agreed_times"] == 1
    assert audit_logs[0].metadata_json["cleared_agreed_times"] == 1


def test_generating_again_matches_agreed_times_by_round_and_pair_whatever_the_sides() -> None:
    # The old 3 v 6 met in round 2; the old 5 v 4 met in round 1 with the sides swapped.
    _, db, users, _ = _regenerate_hand_ordered_draft(old_pairs=((2, 2, 5), (1, 4, 3)))

    season_matches = {
        frozenset((match.player_one_user_id, match.player_two_user_id)): match
        for match in db.added
        if isinstance(match, SeasonMatch)
    }
    # The standings order meets 3 v 6 and 4 v 5, both in round 1.
    moved_round = season_matches[frozenset((users[2].id, users[5].id))]
    swapped_sides = season_matches[frozenset((users[3].id, users[4].id))]
    assert (moved_round.agreed_match_date, moved_round.agreed_match_time_at) == (None, None)
    assert moved_round.agreed_match_time_set_by_user_id is None
    # A date agreed without a time is kept the same way.
    assert (
        swapped_sides.agreed_match_date,
        swapped_sides.agreed_match_time_at,
        swapped_sides.agreed_match_time_set_by_user_id,
    ) == (_AGREED_ON, None, users[4].id)


@pytest.mark.parametrize(
    ("playoff_start_date", "keeps"),
    [
        # Round 1's first and last day can be the agreed one, Sep 9.
        (date(2099, 9, 9), True),
        (date(2099, 9, 3), True),
        (date(2099, 9, 10), False),
        (date(2099, 9, 2), False),
    ],
)
def test_generating_again_drops_an_agreed_time_outside_the_moved_round(
    playoff_start_date: date, keeps: bool
) -> None:
    # 3 v 6 and 4 v 5 both meet again in round 1, with a time and with only a date (#813).
    _, db, users, _ = _regenerate_hand_ordered_draft(
        old_pairs=((1, 2, 5), (1, 3, 4)), playoff_start_date=playoff_start_date
    )

    agreements = {
        match.player_one_user_id: (
            match.agreed_match_date,
            match.agreed_match_time_at,
            match.agreed_match_time_set_by_user_id,
        )
        for match in db.added
        if isinstance(match, SeasonMatch)
    }
    assert agreements == (
        {
            users[2].id: (_AGREED_ON, _AGREED_AT, users[2].id),
            users[3].id: (_AGREED_ON, None, users[3].id),
        }
        if keeps
        else {users[2].id: (None, None, None), users[3].id: (None, None, None)}
    )
    [audit] = [item for item in db.added if isinstance(item, AuditLog)]
    assert (
        audit.metadata_json["carried_agreed_times"],
        audit.metadata_json["cleared_agreed_times"],
    ) == ((2, 0) if keeps else (0, 2))


def test_generating_is_refused_in_an_archived_season_and_keeps_its_draft_bracket() -> None:
    db, season, actor, _, old_bracket = _hand_ordered_draft_session(
        season_status=SeasonStatus.ARCHIVED
    )

    with pytest.raises(PlayoffValidationError) as raised:
        asyncio.run(
            generate_playoff_bracket(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
            )
        )

    assert raised.value.blockers == ("season_already_archived",)
    # No delete statement ran, so the old bracket's seeds and matches stay as they were.
    assert db.deleted_tables == []
    assert db.added == []
    assert (db.commit_count, db.rollback_count) == (0, 1)
    assert old_bracket.status is SeasonPlayoffBracketStatus.DRAFT


@pytest.mark.parametrize(
    ("status", "has_playoff_result", "blocker"),
    [
        (SeasonPlayoffBracketStatus.PUBLISHED, False, "playoff_bracket_already_exists"),
        (SeasonPlayoffBracketStatus.DRAFT, True, "playoff_result_activity_started"),
    ],
)
def test_generating_again_is_refused_for_a_published_bracket_or_a_draft_with_a_playoff_result(
    status: SeasonPlayoffBracketStatus,
    has_playoff_result: bool,
    blocker: str,
) -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, schedule, status=status)
    playoff_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=uuid.uuid4(),
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
    )
    db = DeleteRecordingPlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [playoff_result] if has_playoff_result else [],
        ]
    )

    with pytest.raises(PlayoffValidationError) as raised:
        asyncio.run(
            generate_playoff_bracket(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
            )
        )

    assert raised.value.blockers == (blocker,)
    assert db.deleted_tables == []
    assert db.added == []
    assert db.commit_count == 0


def test_publish_playoff_bracket_blocks_when_regular_season_has_unresolved_matches() -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    playoff_schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, playoff_schedule)
    regular_schedule = _regular_schedule(season.id)
    unresolved_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=uuid.uuid4(),
        player_two_participant_id=uuid.uuid4(),
        player_one_user_id=uuid.uuid4(),
        player_two_user_id=uuid.uuid4(),
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [playoff_schedule],
            [],
            [regular_schedule],
            [unresolved_match],
            [],
        ]
    )

    with pytest.raises(Exception) as raised:
        asyncio.run(
            publish_playoff_bracket(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                request_id="request-123",
                now=datetime(2099, 9, 2, 12, 0, tzinfo=UTC),
            )
        )

    error = raised.value
    assert getattr(error, "blockers", ()) == ("regular_season_unresolved_matches",)


@pytest.mark.parametrize(
    "non_final_status",
    [SeasonMatchResultStatus.PENDING, SeasonMatchResultStatus.DISPUTED],
)
def test_publish_playoff_bracket_blocks_when_completed_regular_match_has_non_final_result(
    non_final_status: SeasonMatchResultStatus,
) -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    playoff_schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, playoff_schedule)
    regular_schedule = _regular_schedule(season.id)
    unresolved_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_participant_id=uuid.uuid4(),
        player_two_participant_id=uuid.uuid4(),
        player_one_user_id=uuid.uuid4(),
        player_two_user_id=uuid.uuid4(),
    )
    unresolved_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        match_id=unresolved_match.id,
        status=non_final_status,
        attempt_number=1,
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [playoff_schedule],
            [],
            [regular_schedule],
            [unresolved_match],
            [unresolved_result],
        ]
    )

    with pytest.raises(Exception) as raised:
        asyncio.run(
            publish_playoff_bracket(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                request_id="request-123",
                now=datetime(2099, 9, 2, 12, 0, tzinfo=UTC),
            )
        )

    error = raised.value
    assert getattr(error, "blockers", ()) == ("regular_season_unresolved_matches",)



def test_publish_playoff_bracket_approves_regular_season_captures_snapshot_and_keeps_season_active(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    playoff_schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, playoff_schedule)
    regular_schedule = _regular_schedule(season.id)
    winner = _user(1)
    loser = _user(2)
    regular_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=uuid.uuid4(),
        player_two_participant_id=uuid.uuid4(),
        player_one_user_id=winner.id,
        player_two_user_id=loser.id,
    )
    participant_rows = tuple(
        (_participant(season_id=season.id, user_id=user.id), user) for user in (winner, loser)
    )
    final_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        match_id=regular_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=regular_match.player_one_user_id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    # The commissioner swapped the generated seeds before publishing: the regular-season loser is seed 1.
    loser_seed = SeasonPlayoffSeed(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        seed_number=1,
        season_participant_id=regular_match.player_two_participant_id,
        user_id=regular_match.player_two_user_id,
    )
    winner_seed = SeasonPlayoffSeed(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        seed_number=2,
        season_participant_id=regular_match.player_one_participant_id,
        user_id=regular_match.player_one_user_id,
    )
    playoff_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=playoff_schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=loser_seed.user_id,
        player_two_user_id=winner_seed.user_id,
        agreed_match_time_at=datetime(2099, 9, 8, 23, 0, tzinfo=UTC),
    )
    snapshot_calls: list[dict[str, object]] = []

    async def fake_capture_final_snapshot(*args: object, **kwargs: object) -> object:
        snapshot_calls.append({"args": args, **kwargs})
        return object()

    monkeypatch.setattr(
        "app.modules.seasons.playoffs.capture_final_snapshot",
        fake_capture_final_snapshot,
        raising=False,
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [playoff_schedule],
            [],
            [regular_schedule],
            [regular_match],
            [final_result],
            [loser_seed, winner_seed],
            # The same two players the standings qualify: the hand-made order publishes once the
            # commissioner chooses to keep it (#594).
            list(participant_rows),
            [],
            # The playoff schedule's matches, which a reopened bracket keeps with their agreed times.
            [playoff_match],
            # Their results, for each card's result status: none yet.
            [],
        ]
    )
    timestamp = datetime(2099, 9, 2, 12, 0, tzinfo=UTC)

    result = asyncio.run(
        publish_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            request_id="request-123",
            now=timestamp,
            keep_seed_order=True,
        )
    )

    assert result.bracket.status is SeasonPlayoffBracketStatus.PUBLISHED
    assert result.schedule.status is SeasonScheduleStatus.PUBLISHED
    assert result.bracket.published_by_user_id == actor.id
    assert season.regular_season_finalized_at == timestamp
    assert season.regular_season_finalized_by_user_id == actor.id
    assert season.status is SeasonStatus.ACTIVE
    assert result.seeds == (loser_seed, winner_seed)
    assert result.season_matches == (playoff_match,)
    assert snapshot_calls == [
        {
            "args": (db,),
            "captured_at": timestamp,
            "captured_by_user_id": actor.id,
            "commit": False,
            "season_id": season.id,
            "seed_number_by_user_id": {
                regular_match.player_two_user_id: 1,
                regular_match.player_one_user_id: 2,
            },
        }
    ]
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert [(notification.user_id, notification.type) for notification in notifications] == [
        (actor.id, NotificationType.PLAYOFFS)
    ]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["season.playoff_publish"]
    assert db.commit_count == 1


@pytest.mark.parametrize("change", ["seeded_player_dropped", "unseeded_player_qualifies"])
# Keeping the draft's seed order never gets past a changed field (#594).
@pytest.mark.parametrize("keep_seed_order", [False, True])
def test_publish_playoff_bracket_refuses_seeds_that_no_longer_match_the_standings(
    monkeypatch: pytest.MonkeyPatch,
    change: str,
    keep_seed_order: bool,
) -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    playoff_schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, playoff_schedule)
    regular_schedule = _regular_schedule(season.id)
    rows = tuple(
        (_participant(season_id=season.id, user_id=user.id), user)
        for user in (_user(1), _user(2), _user(3))
    )
    regular_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=rows[0][0].id,
        player_two_participant_id=rows[1][0].id,
        player_one_user_id=rows[0][1].id,
        player_two_user_id=rows[1][1].id,
    )
    final_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        match_id=regular_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=regular_match.player_one_user_id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    # Either the third seed was removed from the season, or a third player now qualifies.
    seeded_rows, active_rows = (rows, rows[:2]) if change == "seeded_player_dropped" else (rows[:2], rows)
    seeds = [
        SeasonPlayoffSeed(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            seed_number=seed_number,
            season_participant_id=participant.id,
            user_id=user.id,
        )
        for seed_number, (participant, user) in enumerate(seeded_rows, start=1)
    ]

    async def fake_capture_final_snapshot(*args: object, **kwargs: object) -> object:
        return object()

    monkeypatch.setattr(
        "app.modules.seasons.playoffs.capture_final_snapshot",
        fake_capture_final_snapshot,
        raising=False,
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [playoff_schedule],
            [],
            [regular_schedule],
            [regular_match],
            [final_result],
            list(seeds),
            list(active_rows),
        ]
    )

    with pytest.raises(PlayoffValidationError) as raised:
        asyncio.run(
            publish_playoff_bracket(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                request_id="request-123",
                now=datetime(2099, 9, 2, 12, 0, tzinfo=UTC),
                keep_seed_order=keep_seed_order,
            )
        )

    assert raised.value.code == "playoff_seeds_out_of_date"
    assert raised.value.status_code == 422
    assert "Generate the bracket again" in raised.value.message
    assert bracket.status is SeasonPlayoffBracketStatus.DRAFT
    assert db.commit_count == 0
    assert db.rollback_count == 1


def publish_after_a_reordering_correction(
    *, draft_order_matches: bool = False
) -> tuple[User, Season, SeasonPlayoffBracket, list[SeasonPlayoffSeed], FakePlayoffSession]:
    """A draft generated while player 1 led, a corrected result that now ranks player 2 first,
    and the reads publish takes. The API test reuses it."""
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    playoff_schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, playoff_schedule)
    regular_schedule = _regular_schedule(season.id)
    rows = tuple(
        (_participant(season_id=season.id, user_id=user.id), user) for user in (_user(1), _user(2))
    )
    regular_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=rows[0][0].id,
        player_two_participant_id=rows[1][0].id,
        player_one_user_id=rows[0][1].id,
        player_two_user_id=rows[1][1].id,
    )
    corrected_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        match_id=regular_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=2,
        winner_user_id=regular_match.player_two_user_id,
        player_one_game_wins=1,
        player_two_game_wins=2,
    )
    seeded_rows = rows[::-1] if draft_order_matches else rows
    seeds = [
        SeasonPlayoffSeed(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            seed_number=seed_number,
            season_participant_id=participant.id,
            user_id=user.id,
        )
        for seed_number, (participant, user) in enumerate(seeded_rows, start=1)
    ]
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [playoff_schedule],
            [],
            [regular_schedule],
            [regular_match],
            [corrected_result],
            list(seeds),
            list(rows),
            # A publish goes on to read the bracket's matches, the schedule's matches and results.
            [],
            [],
            [],
        ]
    )
    return actor, season, bracket, seeds, db


def _silence_final_snapshot(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, object]]:
    calls: list[dict[str, object]] = []

    async def fake_capture_final_snapshot(*args: object, **kwargs: object) -> object:
        calls.append(kwargs)
        return object()

    monkeypatch.setattr(
        "app.modules.seasons.playoffs.capture_final_snapshot",
        fake_capture_final_snapshot,
        raising=False,
    )
    return calls


def test_publish_refuses_a_draft_whose_seed_order_differs_from_the_standings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _silence_final_snapshot(monkeypatch)
    actor, season, bracket, _, db = publish_after_a_reordering_correction()

    with pytest.raises(PlayoffValidationError) as raised:
        asyncio.run(
            publish_playoff_bracket(
                db, season_id=season.id, actor_user_id=actor.id, actor_global_roles=()
            )
        )

    assert (raised.value.status_code, raised.value.code, raised.value.message) == (
        422,
        "playoff_seed_order_differs",
        "The seeds differ from the current standings. Regenerate the bracket, or publish with "
        "these seeds.",
    )
    assert bracket.status is SeasonPlayoffBracketStatus.DRAFT
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_publish_with_keep_seed_order_publishes_the_drafts_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    snapshot_calls = _silence_final_snapshot(monkeypatch)
    actor, season, bracket, seeds, db = publish_after_a_reordering_correction()

    result = asyncio.run(
        publish_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            keep_seed_order=True,
        )
    )

    assert bracket.status is SeasonPlayoffBracketStatus.PUBLISHED
    assert result.result_activity_started is False
    assert result.seeds == tuple(seeds)
    # Player 1 stays seed 1, though the standings now rank player 2 first.
    assert snapshot_calls[0]["seed_number_by_user_id"] == {
        seeds[0].user_id: 1,
        seeds[1].user_id: 2,
    }
    assert db.commit_count == 1


def test_publish_a_draft_in_the_standings_order_needs_no_flag(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _silence_final_snapshot(monkeypatch)
    actor, season, bracket, _, db = publish_after_a_reordering_correction(
        draft_order_matches=True
    )

    asyncio.run(
        publish_playoff_bracket(
            db, season_id=season.id, actor_user_id=actor.id, actor_global_roles=()
        )
    )

    assert bracket.status is SeasonPlayoffBracketStatus.PUBLISHED
    assert db.commit_count == 1


def test_get_playoff_bracket_allows_global_admin_without_season_participation() -> None:
    actor = _user(0, username="admin")
    season = _season(actor.id)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    seed = SeasonPlayoffSeed(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        seed_number=1,
        season_participant_id=uuid.uuid4(),
        user_id=actor.id,
    )
    match = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Final",
        bracket_stage="championship",
    )

    class TableMappedPlayoffSession(FakePlayoffSession):
        def __init__(self) -> None:
            super().__init__(execute_results=[])
            self.statements: list[str] = []

        async def execute(self, statement: object) -> FakeExecuteResult:
            statement_text = str(statement)
            self.statements.append(statement_text)
            if "FROM seasons" in statement_text:
                return FakeExecuteResult([season])
            if "FROM season_participants" in statement_text:
                return FakeExecuteResult([])
            if "FROM season_playoff_brackets" in statement_text:
                return FakeExecuteResult([bracket])
            if "FROM season_schedules" in statement_text:
                return FakeExecuteResult([schedule])
            if "FROM season_playoff_seeds" in statement_text:
                return FakeExecuteResult([seed])
            if "FROM season_playoff_matches" in statement_text:
                return FakeExecuteResult([match])
            if "FROM season_matches" in statement_text:
                return FakeExecuteResult([])
            if "FROM season_match_results" in statement_text:
                return FakeExecuteResult([])
            raise AssertionError(statement_text)

    db = TableMappedPlayoffSession()

    result = asyncio.run(
        get_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(GlobalRole.ADMIN,),
        )
    )

    assert result.bracket is bracket
    assert result.seeds == (seed,)
    assert result.matches == (match,)
    assert not any("FROM season_participants" in statement for statement in db.statements)


@pytest.mark.parametrize("by_id", [False, True], ids=["current", "by-id"])
def test_playoff_bracket_response_carries_linked_match_agreed_time(by_id: bool) -> None:
    actor = _user(0, username="admin")
    player_one = _user(1)
    player_two = _user(2)
    season = _season(actor.id)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    season_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=player_one.id,
        player_two_user_id=player_two.id,
        agreed_match_date=date(2099, 9, 8),
        agreed_match_time_at=datetime(2099, 9, 8, 23, 0, tzinfo=UTC),
        agreed_match_time_set_by_user_id=player_one.id,
    )
    linked = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Final",
        bracket_stage="championship",
        match_id=season_match.id,
        player_one_user_id=player_one.id,
        player_two_user_id=player_two.id,
    )
    unlinked = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=2,
        match_number=2,
        label="Third place",
        bracket_stage="placement",
    )
    db = FakePlayoffSession(
        # The last reads are the linked match's result (none), so its status is "tbd", and the
        # playoff results for the admin's result_activity_started.
        execute_results=[
            [season],
            [bracket],
            [schedule],
            [],
            [linked, unlinked],
            [season_match],
            [],
            [],
        ]
    )
    kwargs: dict[str, Any] = {
        "season_id": season.id,
        "actor_user_id": actor.id,
        "actor_global_roles": (GlobalRole.ADMIN,),
    }

    result = asyncio.run(
        get_playoff_bracket_by_id(db, playoff_id=bracket.id, **kwargs)
        if by_id
        else get_playoff_bracket(db, **kwargs)
    )

    matches = PlayoffBracketResponse.from_result(result).matches
    assert matches[0].agreed_match_time_at == datetime(2099, 9, 8, 23, 0, tzinfo=UTC)
    assert matches[0].agreed_match_date == date(2099, 9, 8)
    assert matches[0].agreed_match_time_set_by_user_id == player_one.id
    assert matches[1].agreed_match_time_at is None
    assert matches[1].agreed_match_date is None
    assert matches[1].agreed_match_time_set_by_user_id is None


def test_playoff_bracket_response_says_where_each_matchs_winner_and_loser_go() -> None:
    # The match page names an empty slot's source match from these (#739).
    actor = _user(0, username="admin")
    player_one = _user(1)
    player_two = _user(2)
    season = _season(actor.id)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    season_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=player_one.id,
        player_two_user_id=player_two.id,
    )
    final = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=2,
        match_number=2,
        label="Final",
        bracket_stage="championship",
    )
    third_place = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=2,
        match_number=3,
        label="Third place",
        bracket_stage="placement",
    )
    semifinal = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Semifinal 1",
        bracket_stage="semifinal",
        match_id=season_match.id,
        player_one_user_id=player_one.id,
        player_two_user_id=player_two.id,
        winner_to_match_id=final.id,
        winner_to_slot="player_one",
        loser_to_match_id=third_place.id,
        loser_to_slot="player_two",
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [bracket],
            [schedule],
            [],
            [semifinal, final, third_place],
            [season_match],
            [],
            [],
        ]
    )

    result = asyncio.run(
        get_playoff_bracket(
            db, season_id=season.id, actor_user_id=actor.id, actor_global_roles=(GlobalRole.ADMIN,)
        )
    )

    matches = PlayoffBracketResponse.from_result(result).matches
    assert [
        (match.winner_to_match_id, match.winner_to_slot, match.loser_to_match_id, match.loser_to_slot)
        for match in matches
    ] == [
        (final.id, "player_one", third_place.id, "player_two"),
        (None, None, None, None),
        (None, None, None, None),
    ]


@pytest.mark.parametrize("by_id", [False, True], ids=["current", "by-id"])
def test_playoff_bracket_response_carries_each_linked_matchs_result_status(by_id: bool) -> None:
    # A playoff card shows "Awaiting confirmation" for an entered result, as the weekly board
    # does (#498): the bracket gives each linked match its result status, and nothing more.
    actor = _user(0, username="admin")
    season = _season(actor.id)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    season_matches = [
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            round_id=uuid.uuid4(),
            status=SeasonMatchStatus.SCHEDULED,
            is_bye=False,
            player_one_user_id=_user(1).id,
            player_two_user_id=_user(2).id,
        )
        for _ in range(3)
    ]
    entered, disputed, open_match = season_matches
    playoff_matches = [
        SeasonPlayoffMatch(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            schedule_id=schedule.id,
            round_number=1,
            match_number=number,
            label=f"Semifinal {number}",
            bracket_stage="semifinal",
            match_id=season_match.id if season_match is not None else None,
        )
        for number, season_match in enumerate([entered, disputed, open_match, None], start=1)
    ]
    results = [
        SeasonMatchResult(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            match_id=season_match.id,
            status=status,
            attempt_number=1,
        )
        for season_match, status in [
            (entered, SeasonMatchResultStatus.PENDING),
            (disputed, SeasonMatchResultStatus.DISPUTED),
        ]
    ]
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [bracket],
            [schedule],
            [],
            list(playoff_matches),
            list(season_matches),
            list(results),
            # The entry rows of the pending results: match id and attempt.
            [(entered.id, 1)],
            list(results),
        ]
    )
    kwargs: dict[str, Any] = {
        "season_id": season.id,
        "actor_user_id": actor.id,
        "actor_global_roles": (GlobalRole.ADMIN,),
    }

    result = asyncio.run(
        get_playoff_bracket_by_id(db, playoff_id=bracket.id, **kwargs)
        if by_id
        else get_playoff_bracket(db, **kwargs)
    )

    matches = PlayoffBracketResponse.from_result(result).matches
    assert [match.result_status for match in matches] == ["entered", "dispute", "tbd", None]
    assert db.execute_results == []


@pytest.mark.parametrize("by_id", [False, True], ids=["current", "by-id"])
@pytest.mark.parametrize(
    ("activity", "started"),
    [("none", False), ("recorded", True), ("withdrawn", True), ("reset", True), ("time-only", True)],
)
# A removed commissioner keeps the seat but not the Commissioner role's playoffs.write (#902).
@pytest.mark.parametrize("viewer", ["member", "commissioner", "removed commissioner", "admin"])
def test_only_a_bracket_manager_learns_that_a_playoff_result_was_started(
    by_id: bool, activity: str, started: bool, viewer: str
) -> None:
    # The rule reopening uses (#748). A withdrawn or reset entry reads "tbd" on its match, so
    # only this field says why approval can't be reopened, and no member learns of the entry.
    actor = _user(0)
    season = _season(_user(3).id)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    season_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=_user(1).id,
        player_two_user_id=_user(2).id,
        result_activity_started_at=(
            datetime(2099, 9, 10, 12, 0, tzinfo=UTC)
            if activity in {"reset", "time-only"}
            else None
        ),
    )
    linked = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Final",
        bracket_stage="championship",
        match_id=season_match.id,
    )
    results: list[object] = []
    if activity in {"recorded", "withdrawn", "reset"}:
        results.append(
            SeasonMatchResult(
                id=uuid.uuid4(),
                season_id=season.id,
                schedule_id=schedule.id,
                match_id=season_match.id,
                status=(
                    SeasonMatchResultStatus.DISPUTED
                    if activity == "recorded"
                    else SeasonMatchResultStatus.PENDING
                ),
                attempt_number=2 if activity == "reset" else 1,
            )
        )
    manages = viewer in {"commissioner", "admin"}
    participants: list[list[object]] = []
    if viewer != "admin":
        role = (
            SeasonParticipantRole.MEMBER
            if viewer == "member"
            else SeasonParticipantRole.COMMISSIONER
        )
        participants.append([_participant(season_id=season.id, user_id=actor.id, role=role)])
    db = FakePlayoffSession(
        execute_results=[
            [season],
            *participants,
            [bracket],
            [schedule],
            [],
            [linked],
            [season_match],
            list(results),
            # A pending result's entry rows: none is left.
            *([[]] if activity in {"withdrawn", "reset"} else []),
            # Read again only for whoever may reopen.
            *([list(results)] if manages else []),
        ]
    )
    kwargs: dict[str, Any] = {
        "season_id": season.id,
        "actor_user_id": actor.id,
        "actor_global_roles": (GlobalRole.ADMIN,) if viewer == "admin" else (),
        "actor_permissions": ("playoffs.write",) if viewer == "commissioner" else (),
    }

    result = asyncio.run(
        get_playoff_bracket_by_id(db, playoff_id=bracket.id, **kwargs)
        if by_id
        else get_playoff_bracket(db, **kwargs)
    )

    response = PlayoffBracketResponse.from_result(result)
    assert response.result_activity_started is (started if manages else None)
    assert response.matches[0].result_status == ("dispute" if activity == "recorded" else "tbd")
    assert db.execute_results == []


def test_a_draft_playoff_bracket_gives_no_result_status() -> None:
    actor = _user(0, username="admin")
    season = _season(actor.id)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.DRAFT)
    season_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=_user(1).id,
        player_two_user_id=_user(2).id,
    )
    linked = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Final",
        bracket_stage="championship",
        match_id=season_match.id,
    )
    # No result is read for a draft.
    db = FakePlayoffSession(
        execute_results=[[season], [bracket], [schedule], [], [linked], [season_match], []]
    )

    result = asyncio.run(
        get_playoff_bracket_by_id(
            db,
            season_id=season.id,
            playoff_id=bracket.id,
            actor_user_id=actor.id,
            actor_global_roles=(GlobalRole.ADMIN,),
        )
    )

    assert PlayoffBracketResponse.from_result(result).matches[0].result_status is None


@pytest.mark.parametrize("by_id", [False, True], ids=["current", "by-id"])
def test_playoff_bracket_response_gives_games_won_only_once_a_result_is_final(by_id: bool) -> None:
    # The bracket shows both players' games won (#746), never a score still to be confirmed.
    actor = _user(0, username="admin")
    season = _season(actor.id)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    season_matches = [
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            round_id=uuid.uuid4(),
            status=SeasonMatchStatus.SCHEDULED,
            is_bye=False,
            player_one_user_id=_user(1).id,
            player_two_user_id=_user(2).id,
        )
        for _ in range(3)
    ]
    confirmed, entered, disputed = season_matches
    playoff_matches = [
        SeasonPlayoffMatch(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            schedule_id=schedule.id,
            round_number=1,
            match_number=number,
            label=f"Quarterfinal {number}",
            bracket_stage="championship",
            match_id=season_match.id if season_match is not None else None,
        )
        for number, season_match in enumerate([confirmed, entered, disputed, None], start=1)
    ]
    results = [
        SeasonMatchResult(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            match_id=season_match.id,
            status=status,
            attempt_number=1,
            winner_user_id=season_match.player_two_user_id,
            player_one_game_wins=1,
            player_two_game_wins=2,
        )
        for season_match, status in [
            (confirmed, SeasonMatchResultStatus.CONFIRMED),
            (entered, SeasonMatchResultStatus.PENDING),
            (disputed, SeasonMatchResultStatus.DISPUTED),
        ]
    ]
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [bracket],
            [schedule],
            [],
            list(playoff_matches),
            list(season_matches),
            list(results),
            # The entry rows of the pending results: match id and attempt.
            [(entered.id, 1)],
            list(results),
        ]
    )
    kwargs: dict[str, Any] = {
        "season_id": season.id,
        "actor_user_id": actor.id,
        "actor_global_roles": (GlobalRole.ADMIN,),
    }

    result = asyncio.run(
        get_playoff_bracket_by_id(db, playoff_id=bracket.id, **kwargs)
        if by_id
        else get_playoff_bracket(db, **kwargs)
    )

    matches = PlayoffBracketResponse.from_result(result).matches
    assert [(match.player_one_game_wins, match.player_two_game_wins) for match in matches] == [
        (1, 2),
        (None, None),
        (None, None),
        (None, None),
    ]


@pytest.mark.parametrize(
    ("playoff_start_date", "expected"),
    [
        (
            date(2099, 9, 5),
            [
                (date(2099, 9, 5), date(2099, 9, 11)),
                (date(2099, 9, 19), date(2099, 9, 25)),
            ],
        ),
        (None, [(None, None), (None, None)]),
    ],
    ids=["dated", "no-playoff-start"],
)
def test_playoff_bracket_response_gives_each_rounds_first_and_last_day(
    playoff_start_date: date | None, expected: list[tuple[date | None, date | None]]
) -> None:
    # A round is the seven days from its start (#746), on a draft too.
    actor = _user(0, username="admin")
    season = _season(actor.id, playoff_start_date=playoff_start_date)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.DRAFT)
    playoff_matches = [
        SeasonPlayoffMatch(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            schedule_id=schedule.id,
            round_number=round_number,
            match_number=round_number,
            label=label,
            bracket_stage="championship",
        )
        for round_number, label in [(1, "Semifinal 1"), (3, "Championship")]
    ]
    db = FakePlayoffSession(
        execute_results=[[season], [bracket], [schedule], [], list(playoff_matches), [], []]
    )

    result = asyncio.run(
        get_playoff_bracket_by_id(
            db,
            season_id=season.id,
            playoff_id=bracket.id,
            actor_user_id=actor.id,
            actor_global_roles=(GlobalRole.ADMIN,),
        )
    )

    matches = PlayoffBracketResponse.from_result(result).matches
    assert [(match.round_start_date, match.round_end_date) for match in matches] == expected


def test_adjust_draft_playoff_seeds_updates_slots_schedule_matches_and_audits() -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id, playoff_slots=4)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, schedule)
    users = tuple(_user(index) for index in range(1, 5))
    participants = tuple(_participant(season_id=season.id, user_id=user.id) for user in users)
    seeds = tuple(
        SeasonPlayoffSeed(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            seed_number=index,
            season_participant_id=participant.id,
            user_id=user.id,
        )
        for index, (participant, user) in enumerate(zip(participants, users, strict=True), start=1)
    )
    schedule_participants = tuple(
        SeasonScheduleParticipant(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            season_participant_id=participant.id,
            user_id=user.id,
            display_order=index,
        )
        for index, (participant, user) in enumerate(zip(participants, users, strict=True), start=1)
    )
    semifinal_one_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        is_bye=False,
        player_one_participant_id=participants[0].id,
        player_two_participant_id=participants[3].id,
        player_one_user_id=users[0].id,
        player_two_user_id=users[3].id,
        # Agreed by the old pairing before the bracket was reopened.
        agreed_match_time_at=datetime(2099, 9, 8, 23, 0, tzinfo=UTC),
        agreed_match_time_set_by_user_id=users[3].id,
    )
    semifinal_two_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        is_bye=False,
        player_one_participant_id=participants[1].id,
        player_two_participant_id=participants[2].id,
        player_one_user_id=users[1].id,
        player_two_user_id=users[2].id,
    )
    semifinal_one = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Semifinal 1",
        bracket_stage="championship",
        match_id=semifinal_one_match.id,
        player_one_seed_number=1,
        player_one_participant_id=participants[0].id,
        player_one_user_id=users[0].id,
        player_two_seed_number=4,
        player_two_participant_id=participants[3].id,
        player_two_user_id=users[3].id,
    )
    semifinal_two = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=2,
        label="Semifinal 2",
        bracket_stage="championship",
        match_id=semifinal_two_match.id,
        player_one_seed_number=2,
        player_one_participant_id=participants[1].id,
        player_one_user_id=users[1].id,
        player_two_seed_number=3,
        player_two_participant_id=participants[2].id,
        player_two_user_id=users[2].id,
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [schedule],
            [],
            list(seeds),
            [semifinal_one, semifinal_two],
            list(schedule_participants),
            [semifinal_one_match, semifinal_two_match],
        ]
    )
    # A draft stays with the commissioner who changed it (#747).
    db.season_participants = [manager, *participants]

    result = asyncio.run(
        adjust_draft_playoff_seeds(
            db,
            season_id=season.id,
            seed_user_ids=(users[1].id, users[0].id, users[2].id, users[3].id),
            actor_user_id=actor.id,
            actor_global_roles=(),
            request_id="request-123",
        )
    )

    assert [seed.user_id for seed in result.seeds] == [
        users[1].id,
        users[0].id,
        users[2].id,
        users[3].id,
    ]
    assert semifinal_one.player_one_user_id == users[1].id
    assert semifinal_one.player_two_user_id == users[3].id
    assert semifinal_two.player_one_user_id == users[0].id
    assert semifinal_two.player_two_user_id == users[2].id
    assert semifinal_one_match.player_one_user_id == users[1].id
    assert semifinal_one_match.player_two_user_id == users[3].id
    assert schedule_participants[1].display_order == 1
    assert schedule_participants[0].display_order == 2
    assert result.season_matches == (semifinal_one_match, semifinal_two_match)
    assert result.result_activity_started is False
    # The new pairing never agreed to the old pairing's time.
    assert semifinal_one_match.agreed_match_time_at is None
    assert semifinal_one_match.agreed_match_time_set_by_user_id is None
    response_match = PlayoffBracketResponse.from_result(result).matches[0]
    assert response_match.agreed_match_time_at is None
    assert response_match.agreed_match_time_set_by_user_id is None
    # The page keeps this answer, so it carries the round's dates too (#746).
    assert response_match.round_start_date == season.playoff_start_date
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert [(notification.user_id, notification.type) for notification in notifications] == [
        (actor.id, NotificationType.PLAYOFFS)
    ]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["season.playoff_adjust"]
    assert db.commit_count == 1


@pytest.mark.parametrize(
    ("new_pairing", "keeps_agreed_time"),
    [(("a", "c"), False), (("a", "d"), True), (("d", "a"), True)],
    ids=["new-opponent", "same-pairing", "sides-swapped"],
)
def test_reseeding_keeps_an_agreed_time_only_for_the_same_pairing(
    new_pairing: tuple[str, str],
    keeps_agreed_time: bool,
) -> None:
    user_ids = {name: uuid.uuid4() for name in "acd"}
    agreed_at = datetime(2099, 9, 8, 23, 0, tzinfo=UTC)
    season_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=uuid.uuid4(),
        schedule_id=uuid.uuid4(),
        round_id=uuid.uuid4(),
        is_bye=False,
        player_one_user_id=user_ids["a"],
        player_two_user_id=user_ids["d"],
        agreed_match_date=date(2099, 9, 8),
        agreed_match_time_at=agreed_at,
        agreed_match_time_set_by_user_id=user_ids["d"],
    )
    playoff_match = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=uuid.uuid4(),
        schedule_id=season_match.schedule_id,
        round_number=1,
        match_number=1,
        label="Semifinal 1",
        bracket_stage="championship",
        match_id=season_match.id,
        player_one_user_id=user_ids[new_pairing[0]],
        player_two_user_id=user_ids[new_pairing[1]],
    )

    _sync_season_match_from_playoff_match(
        playoff_match,
        season_match_by_id={season_match.id: season_match},
    )

    assert season_match.player_one_user_id == user_ids[new_pairing[0]]
    assert season_match.player_two_user_id == user_ids[new_pairing[1]]
    assert season_match.agreed_match_time_at == (agreed_at if keeps_agreed_time else None)
    assert season_match.agreed_match_date == (date(2099, 9, 8) if keeps_agreed_time else None)
    assert season_match.agreed_match_time_set_by_user_id == (
        user_ids["d"] if keeps_agreed_time else None
    )


def test_advancing_playoff_result_fills_winner_and_loser_destinations() -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    seed_one_user = _user(1)
    winner_user = _user(3)
    loser_user = _user(6)
    qf_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_user_id=winner_user.id,
        player_two_user_id=loser_user.id,
    )
    qf_slot = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Quarterfinal 1",
        bracket_stage="championship",
        player_one_seed_number=3,
        player_one_participant_id=uuid.uuid4(),
        player_one_user_id=winner_user.id,
        player_two_seed_number=6,
        player_two_participant_id=uuid.uuid4(),
        player_two_user_id=loser_user.id,
        match_id=qf_match.id,
    )
    semifinal = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        round_number=2,
        match_number=3,
        label="Semifinal 1",
        bracket_stage="championship",
        player_one_seed_number=1,
        player_one_participant_id=uuid.uuid4(),
        player_one_user_id=seed_one_user.id,
    )
    fifth_place = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=3,
        match_number=7,
        label="5th Place",
        bracket_stage="placement",
        winner_place=5,
        loser_place=6,
    )
    qf_slot.winner_to_match_id = semifinal.id
    qf_slot.winner_to_slot = "player_two"
    qf_slot.loser_to_match_id = fifth_place.id
    qf_slot.loser_to_slot = "player_one"
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=qf_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=winner_user.id,
        player_one_game_wins=2,
        player_two_game_wins=0,
    )
    db = FakePlayoffSession(
        execute_results=[
            [qf_slot],
            [bracket],
            [result],
            [semifinal],
            [fifth_place],
            [],
        ]
    )

    playoff_result = asyncio.run(
        advance_playoff_match_result(
            db,
            match_id=qf_match.id,
            actor_user_id=actor.id,
            request_id="request-123",
            now=datetime(2099, 9, 3, 12, 0, tzinfo=UTC),
        )
    )

    assert semifinal.player_two_user_id == winner_user.id
    assert fifth_place.player_one_user_id == loser_user.id
    assert semifinal.match_id is not None
    created_match = next(item for item in db.added if isinstance(item, SeasonMatch))
    assert created_match.player_one_user_id == seed_one_user.id
    assert created_match.player_two_user_id == winner_user.id
    # The created match must point at real rows: season_matches has foreign keys on these.
    assert created_match.round_id == semifinal.round_id
    assert created_match.player_one_participant_id == semifinal.player_one_participant_id
    assert created_match.player_two_participant_id == qf_slot.player_one_participant_id
    assert playoff_result is not None
    assert playoff_result.advanced_matches == (semifinal, fifth_place)
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["match.playoff_advance"]


class ForeignKeyCheckingPlayoffSession(FakePlayoffSession):
    """A next-round match can be deleted only once the bracket row no longer points at it."""

    def __init__(
        self,
        execute_results: list[list[object]],
        *,
        bracket_row: SeasonPlayoffMatch,
    ) -> None:
        super().__init__(execute_results)
        self.bracket_row = bracket_row
        self.flushed_match_id = bracket_row.match_id
        self.deleted_statements: list[Delete] = []

    async def flush(self) -> None:
        await super().flush()
        self.flushed_match_id = self.bracket_row.match_id

    async def execute(self, statement: object) -> FakeExecuteResult:
        if isinstance(statement, Delete):
            assert self.flushed_match_id is None
            self.deleted_statements.append(statement)
        return await super().execute(statement)


def _semifinal_rewind_rows() -> dict[str, Any]:
    commissioner = _user(0, username="commissioner")
    winner = _user(1)
    loser = _user(4)
    other_finalist = _user(2)
    season = _season(commissioner.id, playoff_slots=4)
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    semifinal_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_user_id=winner.id,
        player_two_user_id=loser.id,
    )
    final_slot = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=2,
        match_number=3,
        label="Final",
        bracket_stage="championship",
        match_id=uuid.uuid4(),
        player_one_seed_number=1,
        player_one_participant_id=uuid.uuid4(),
        player_one_user_id=winner.id,
        player_two_seed_number=2,
        player_two_participant_id=uuid.uuid4(),
        player_two_user_id=other_finalist.id,
        winner_place=1,
        loser_place=2,
    )
    third_place_slot = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=2,
        match_number=4,
        label="3rd Place",
        bracket_stage="placement",
        player_one_seed_number=4,
        player_one_participant_id=uuid.uuid4(),
        player_one_user_id=loser.id,
        winner_place=3,
        loser_place=4,
    )
    semifinal_slot = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Semifinal 1",
        bracket_stage="championship",
        match_id=semifinal_match.id,
        player_one_user_id=winner.id,
        player_two_user_id=loser.id,
        winner_user_id=winner.id,
        loser_user_id=loser.id,
        winner_to_match_id=final_slot.id,
        winner_to_slot="player_one",
        loser_to_match_id=third_place_slot.id,
        loser_to_slot="player_one",
    )
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=semifinal_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=winner.id,
        player_one_game_wins=2,
        player_two_game_wins=0,
    )
    return {
        "commissioner": commissioner,
        "commissioner_row": _participant(
            season_id=season.id,
            user_id=commissioner.id,
            role=SeasonParticipantRole.COMMISSIONER,
        ),
        "season": season,
        "schedule": schedule,
        "bracket": bracket,
        "semifinal_match": semifinal_match,
        "semifinal_slot": semifinal_slot,
        "final_slot": final_slot,
        "third_place_slot": third_place_slot,
        "result": result,
        "winner": winner,
        "loser": loser,
        "other_finalist": other_finalist,
    }


def _result_action_kwargs(rows: dict[str, Any]) -> dict[str, Any]:
    return {
        "season_id": rows["season"].id,
        "match_id": rows["semifinal_match"].id,
        "actor_user_id": rows["commissioner"].id,
        "actor_global_roles": (),
        "now": datetime(2099, 9, 3, 12, 0, tzinfo=UTC),
    }


def _silence_result_side_effects(monkeypatch: pytest.MonkeyPatch) -> None:
    async def noop(*args: object, **kwargs: object) -> None:
        del args, kwargs

    monkeypatch.setattr(result_services, "_notify_match_recipients", noop)
    monkeypatch.setattr(result_services, "write_audit_event", noop)


def _queries_before_rewind(rows: dict[str, Any], *, action: Any) -> list[list[object]]:
    queries: list[list[object]] = [
        [rows["season"]],
        [rows["semifinal_match"]],
        [rows["schedule"]],
        [rows["commissioner_row"]],
        # Every playoff result write first checks the match is still on the bracket (#540) and
        # the bracket isn't finalized (#593).
        [rows["semifinal_slot"]],
        [rows["bracket"]],
        [rows["result"]],
    ]
    if action is result_services.cancel_match:
        queries.append([])
    return queries


@pytest.mark.parametrize(
    "action",
    [result_services.reset_match_result, result_services.cancel_match],
)
def test_undoing_a_playoff_result_rewinds_the_bracket(
    monkeypatch: pytest.MonkeyPatch,
    action: Any,
) -> None:
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    db = ForeignKeyCheckingPlayoffSession(
        [
            *_queries_before_rewind(rows, action=action),
            [rows["semifinal_slot"]],
            [rows["bracket"]],
            [rows["final_slot"]],
            [],
            [rows["third_place_slot"]],
            [],
        ],
        bracket_row=rows["final_slot"],
    )

    asyncio.run(action(db, **_result_action_kwargs(rows)))

    assert rows["semifinal_slot"].winner_user_id is None
    assert rows["semifinal_slot"].loser_user_id is None
    assert rows["final_slot"].player_one_user_id is None
    assert rows["final_slot"].player_one_participant_id is None
    assert rows["final_slot"].player_one_seed_number is None
    assert rows["final_slot"].player_two_user_id == rows["other_finalist"].id
    assert rows["final_slot"].match_id is None
    assert rows["third_place_slot"].player_one_user_id is None
    assert len(db.deleted_statements) == 1
    assert db.commit_count == 1


@pytest.mark.parametrize(
    "action",
    [result_services.reset_match_result, result_services.cancel_match],
)
def test_undoing_a_playoff_result_is_refused_while_a_later_match_has_an_entry_waiting(
    monkeypatch: pytest.MonkeyPatch,
    action: Any,
) -> None:
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    _final_match, final_result, entry = _final_rows(rows, *_STARTED_FINALS["entry_waiting"])
    db = FakePlayoffSession(
        [
            *_queries_before_rewind(rows, action=action),
            [rows["semifinal_slot"]],
            [rows["bracket"]],
            [rows["final_slot"]],
            [final_result],
            [entry],
        ]
    )

    with pytest.raises(result_services.ResultValidationError) as error:
        asyncio.run(action(db, **_result_action_kwargs(rows)))

    assert error.value.blockers == ("playoff_later_match_started",)
    assert rows["semifinal_slot"].winner_user_id is not None
    assert rows["final_slot"].match_id is not None
    assert db.commit_count == 0
    assert db.rollback_count == 1


@pytest.mark.parametrize(
    "action",
    [result_services.reset_match_result, result_services.cancel_match],
)
def test_undoing_a_playoff_result_is_refused_once_the_bracket_is_finalized(
    monkeypatch: pytest.MonkeyPatch,
    action: Any,
) -> None:
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    rows["bracket"].status = SeasonPlayoffBracketStatus.FINALIZED
    db = FakePlayoffSession(
        [
            *_queries_before_rewind(rows, action=action),
            [rows["semifinal_slot"]],
            [rows["bracket"]],
        ]
    )

    with pytest.raises(result_services.ResultValidationError) as error:
        asyncio.run(action(db, **_result_action_kwargs(rows)))

    assert error.value.blockers == ("playoff_bracket_finalized",)
    assert db.commit_count == 0
    assert db.rollback_count == 1


class RoutedPlayoffSession(FakePlayoffSession):
    """Answers lookups by the ids in each query, so these tests don't depend on query order."""

    def __init__(self, rows: list[object], *, bracket_row: SeasonPlayoffMatch) -> None:
        super().__init__([])
        self.rows = rows
        self.bracket_row = bracket_row
        self.flushed_match_id = bracket_row.match_id
        self.deleted_statements: list[Delete] = []

    async def flush(self) -> None:
        await super().flush()
        self.flushed_match_id = self.bracket_row.match_id

    async def execute(self, statement: Any) -> FakeExecuteResult:
        if isinstance(statement, Delete):
            if statement.table is SeasonMatch.__table__:
                assert self.flushed_match_id is None
            self.deleted_statements.append(statement)
            # The rows a delete names by id go, so later lookups miss them as the database would.
            deleted = set(statement.compile().params.values())
            self.rows = [row for row in self.rows if getattr(row, "id", None) not in deleted]
            return FakeExecuteResult([])
        entity = statement.column_descriptions[0]["entity"]
        # An IN list is one parameter holding every id.
        params = {
            item
            for value in statement.compile().params.values()
            for item in (value if isinstance(value, list) else [value])
        }
        return FakeExecuteResult(
            [
                row
                for row in self.rows
                if isinstance(row, entity)
                and params
                & {row.id, getattr(row, "match_id", None), getattr(row, "user_id", None)}
            ]
        )


def _routed_session(rows: dict[str, Any], *extra_rows: object) -> RoutedPlayoffSession:
    return RoutedPlayoffSession(
        [
            rows["season"],
            rows["commissioner_row"],
            rows["schedule"],
            rows["bracket"],
            rows["semifinal_match"],
            rows["semifinal_slot"],
            rows["final_slot"],
            rows["third_place_slot"],
            rows["result"],
            *extra_rows,
        ],
        bracket_row=rows["final_slot"],
    )


def _final_result(rows: dict[str, Any]) -> SeasonMatchResult:
    return SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=rows["season"].id,
        schedule_id=rows["schedule"].id,
        match_id=rows["final_slot"].match_id,
        status=SeasonMatchResultStatus.PENDING,
        attempt_number=1,
    )


def _final_rows(
    rows: dict[str, Any],
    status: SeasonMatchResultStatus,
    attempt_number: int = 1,
    entry_attempts: tuple[int, ...] = (),
) -> list[object]:
    """The final's match and result, with the semifinal winner's entry on each given attempt."""
    final_match = SeasonMatch(
        id=rows["final_slot"].match_id,
        season_id=rows["season"].id,
        schedule_id=rows["schedule"].id,
        round_id=uuid.uuid4(),
        status=(
            SeasonMatchStatus.CANCELLED
            if status is SeasonMatchResultStatus.CANCELLED
            else SeasonMatchStatus.SCHEDULED
        ),
        is_bye=False,
        player_one_user_id=rows["winner"].id,
        player_two_user_id=rows["other_finalist"].id,
    )
    final_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=rows["season"].id,
        schedule_id=rows["schedule"].id,
        match_id=final_match.id,
        status=status,
        attempt_number=attempt_number,
    )
    entries = [
        SeasonResultSubmission(
            id=uuid.uuid4(),
            season_id=rows["season"].id,
            schedule_id=rows["schedule"].id,
            match_id=final_match.id,
            user_id=rows["winner"].id,
            attempt_number=attempt,
            kind=SeasonResultSubmissionKind.ENTRY,
            winner_user_id=rows["winner"].id,
            player_one_game_wins=2,
            player_two_game_wins=0,
        )
        for attempt in entry_attempts
    ]
    rows["final_match"], rows["final_result"] = final_match, final_result
    return [final_match, final_result, *entries]


# The final's result status, attempt and entry attempts once its entry is undone: a withdrawal
# leaves the pending row, a reset starts attempt 2 and keeps attempt 1's entry (#540).
_UNDONE_FINALS: dict[str, tuple[SeasonMatchResultStatus, int, tuple[int, ...]]] = {
    "withdrawn": (SeasonMatchResultStatus.PENDING, 1, ()),
    "reset": (SeasonMatchResultStatus.PENDING, 2, (1,)),
    "cancelled": (SeasonMatchResultStatus.CANCELLED, 1, (1,)),
}
# A final whose result stands or whose current attempt has an entry waiting (D-158).
_STARTED_FINALS: dict[str, tuple[SeasonMatchResultStatus, int, tuple[int, ...]]] = {
    "entry_waiting": (SeasonMatchResultStatus.PENDING, 1, (1,)),
    "entry_waiting_after_a_reset": (SeasonMatchResultStatus.PENDING, 2, (1, 2)),
    "disputed": (SeasonMatchResultStatus.DISPUTED, 1, (1,)),
    "confirmed": (SeasonMatchResultStatus.CONFIRMED, 1, (1,)),
    "forfeit": (SeasonMatchResultStatus.FORFEIT, 1, ()),
}


async def _correct_with_resolve(db: Any, rows: dict[str, Any]) -> object:
    return await result_services.resolve_match_result(
        db,
        **_result_action_kwargs(rows),
        score=result_services.MatchResultScore(
            winner_user_id=rows["loser"].id,
            player_one_game_wins=0,
            player_two_game_wins=2,
        ),
    )


async def _correct_with_forfeit(db: Any, rows: dict[str, Any]) -> object:
    return await result_services.forfeit_match(
        db,
        **_result_action_kwargs(rows),
        winner_user_id=rows["loser"].id,
    )


@pytest.mark.parametrize("correct_result", [_correct_with_resolve, _correct_with_forfeit])
def test_correcting_a_playoff_winner_replaces_an_unplayed_next_match(
    monkeypatch: pytest.MonkeyPatch,
    correct_result: Any,
) -> None:
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    old_final_match_id = rows["final_slot"].match_id
    db = _routed_session(rows)

    asyncio.run(correct_result(db, rows))

    created_match = next(item for item in db.added if isinstance(item, SeasonMatch))
    assert rows["semifinal_slot"].winner_user_id == rows["loser"].id
    assert rows["final_slot"].player_one_user_id == rows["loser"].id
    assert rows["final_slot"].player_two_user_id == rows["other_finalist"].id
    assert rows["third_place_slot"].player_one_user_id == rows["winner"].id
    assert len(db.deleted_statements) == 1
    assert rows["final_slot"].match_id == created_match.id != old_final_match_id
    assert created_match.player_one_user_id == rows["loser"].id


@pytest.mark.parametrize("correct_result", [_correct_with_resolve, _correct_with_forfeit])
@pytest.mark.parametrize("final_state", sorted(_UNDONE_FINALS))
def test_correcting_a_playoff_winner_keeps_a_next_match_whose_entry_was_undone(
    monkeypatch: pytest.MonkeyPatch,
    correct_result: Any,
    final_state: str,
) -> None:
    # A withdrawn, reset or cancelled entry no longer blocks the correction (#540). Its match
    # leaves the bracket, cancelled, with every row; a new final has the new pair (D-158).
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    db = _routed_session(rows, *_final_rows(rows, *_UNDONE_FINALS[final_state]))

    asyncio.run(correct_result(db, rows))

    created_match = next(item for item in db.added if isinstance(item, SeasonMatch))
    assert db.deleted_statements == []
    assert rows["final_match"].status is SeasonMatchStatus.CANCELLED
    assert rows["final_result"].status is SeasonMatchResultStatus.CANCELLED
    assert rows["final_slot"].match_id == created_match.id != rows["final_match"].id
    assert (created_match.player_one_user_id, created_match.player_two_user_id) == (
        rows["loser"].id,
        rows["other_finalist"].id,
    )
    assert db.commit_count == 1


@pytest.mark.parametrize(
    "action",
    [result_services.reset_match_result, result_services.cancel_match],
)
def test_undoing_a_playoff_result_keeps_a_next_match_whose_entry_was_withdrawn(
    monkeypatch: pytest.MonkeyPatch,
    action: Any,
) -> None:
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    db = _routed_session(rows, *_final_rows(rows, *_UNDONE_FINALS["withdrawn"]))

    asyncio.run(action(db, **_result_action_kwargs(rows)))

    assert db.deleted_statements == []
    assert rows["final_slot"].match_id is None
    assert rows["final_slot"].player_one_user_id is None
    assert rows["final_match"].status is SeasonMatchStatus.CANCELLED
    assert rows["final_result"].status is SeasonMatchResultStatus.CANCELLED
    assert db.commit_count == 1


@pytest.mark.parametrize("write", ["reset", "cancel", "resolve", "forfeit"])
def test_a_next_match_replaced_by_a_correction_takes_no_more_result_writes(
    monkeypatch: pytest.MonkeyPatch,
    write: str,
) -> None:
    # The kept final is history (D-146, D-158): a reset would reopen it, and a resolve or
    # forfeit would count a result the bracket never sees (#540).
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    db = _routed_session(rows, *_final_rows(rows, *_UNDONE_FINALS["reset"]))
    asyncio.run(_correct_with_resolve(db, rows))
    writes: dict[str, tuple[Any, dict[str, Any]]] = {
        "reset": (result_services.reset_match_result, {}),
        "cancel": (result_services.cancel_match, {}),
        "resolve": (
            result_services.resolve_match_result,
            {
                "score": result_services.MatchResultScore(
                    winner_user_id=rows["winner"].id,
                    player_one_game_wins=2,
                    player_two_game_wins=0,
                )
            },
        ),
        "forfeit": (result_services.forfeit_match, {"winner_user_id": rows["winner"].id}),
    }
    action, fields = writes[write]

    with pytest.raises(result_services.ResultValidationError) as refused:
        asyncio.run(
            action(
                db,
                **{**_result_action_kwargs(rows), "match_id": rows["final_match"].id},
                **fields,
            )
        )

    assert (refused.value.code, refused.value.blockers) == (
        "playoff_result_locked",
        ("playoff_match_replaced",),
    )
    assert rows["final_match"].status is SeasonMatchStatus.CANCELLED
    assert (rows["final_result"].status, rows["final_result"].attempt_number) == (
        SeasonMatchResultStatus.CANCELLED,
        2,
    )
    assert db.commit_count == 1


@pytest.mark.parametrize("correct_result", [_correct_with_resolve, _correct_with_forfeit])
@pytest.mark.parametrize("final_state", sorted(_STARTED_FINALS))
@pytest.mark.parametrize(
    ("finalized", "expected_blocker"),
    [(False, "playoff_later_match_started"), (True, "playoff_bracket_finalized")],
)
def test_correcting_a_playoff_winner_is_refused_when_the_bracket_has_moved_on(
    monkeypatch: pytest.MonkeyPatch,
    correct_result: Any,
    final_state: str,
    finalized: bool,
    expected_blocker: str,
) -> None:
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    if finalized:
        rows["bracket"].status = SeasonPlayoffBracketStatus.FINALIZED
    db = _routed_session(rows, *_final_rows(rows, *_STARTED_FINALS[final_state]))

    with pytest.raises(result_services.ResultValidationError) as error:
        asyncio.run(correct_result(db, rows))

    assert error.value.blockers == (expected_blocker,)
    assert rows["final_slot"].player_one_user_id == rows["winner"].id
    assert db.commit_count == 0


@pytest.mark.parametrize(
    ("final_state", "finalized", "locked_reason"),
    [
        (None, False, None),
        ("withdrawn", False, None),
        ("entry_waiting", False, "This playoff result can't change once a later match has started."),
        ("confirmed", False, "This playoff result can't change once a later match has started."),
        (None, True, "This playoff result can't change once the season is finalized."),
    ],
)
def test_a_playoff_result_shows_why_it_cant_change_once_the_bracket_moves_on(
    final_state: str | None, finalized: bool, locked_reason: str | None
) -> None:
    # The match page hides the result actions and says why, in the words a change is refused
    # with (#736).
    rows = _semifinal_rewind_rows()
    if finalized:
        rows["bracket"].status = SeasonPlayoffBracketStatus.FINALIZED
    final_rows: list[object] = []
    if final_state is not None:
        final_rows = _final_rows(
            rows, *{**_STARTED_FINALS, **_UNDONE_FINALS}[final_state]
        )
    db = _routed_session(rows, *final_rows)

    view = asyncio.run(
        result_services.get_match_result_view(
            db,
            season_id=rows["season"].id,
            match_id=rows["semifinal_match"].id,
            actor_user_id=rows["commissioner"].id,
            actor_global_roles=(),
        )
    )

    assert view.context is not None
    assert view.context.result is rows["result"]
    assert view.locked_reason == locked_reason
    assert db.commit_count == 0


def test_correcting_only_the_score_is_allowed_after_a_later_match_has_a_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    final_match_id = rows["final_slot"].match_id
    db = _routed_session(rows, _final_result(rows))

    asyncio.run(
        result_services.resolve_match_result(
            db,
            **_result_action_kwargs(rows),
            score=result_services.MatchResultScore(
                winner_user_id=rows["winner"].id,
                player_one_game_wins=2,
                player_two_game_wins=1,
            ),
        )
    )

    assert rows["result"].player_two_game_wins == 1
    assert rows["final_slot"].player_one_user_id == rows["winner"].id
    assert rows["final_slot"].match_id == final_match_id
    assert db.deleted_statements == []
    assert db.commit_count == 1


@pytest.mark.parametrize(
    ("correct", "fields"),
    [
        (
            result_services.resolve_match_result,
            lambda rows: {
                "score": result_services.MatchResultScore(
                    winner_user_id=rows["winner"].id,
                    player_one_game_wins=2,
                    player_two_game_wins=1,
                )
            },
        ),
        (result_services.forfeit_match, lambda rows: {"winner_user_id": rows["winner"].id}),
    ],
    ids=["resolve", "forfeit"],
)
def test_a_same_winner_correction_is_refused_once_the_bracket_is_finalized(
    monkeypatch: pytest.MonkeyPatch,
    correct: Any,
    fields: Any,
) -> None:
    # The score correction above works only until the season is finalized: after that the
    # playoff records and deck stats stop changing, the winner kept or not (#593).
    _silence_result_side_effects(monkeypatch)
    rows = _semifinal_rewind_rows()
    rows["bracket"].status = SeasonPlayoffBracketStatus.FINALIZED
    db = _routed_session(rows)

    with pytest.raises(result_services.ResultValidationError) as refused:
        asyncio.run(correct(db, **_result_action_kwargs(rows), **fields(rows)))

    assert (refused.value.status_code, refused.value.code, refused.value.message) == (
        422,
        "playoff_bracket_finalized",
        "This playoff result can't change once the season is finalized.",
    )
    assert (rows["result"].status, rows["result"].player_two_game_wins) == (
        SeasonMatchResultStatus.CONFIRMED,
        0,
    )
    assert (db.added, db.commit_count) == ([], 0)


def test_finalize_playoff_bracket_records_playoff_completion_outputs_and_audits() -> None:
    actor = _user(0, username="commissioner")
    existing_regular_season_finalize = datetime(2099, 9, 2, 12, 0, tzinfo=UTC)
    season = _season(actor.id, regular_season_finalized_at=existing_regular_season_finalize)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    champion = _user(1)
    runner_up = _user(2)
    seeds = (
        SeasonPlayoffSeed(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            seed_number=1,
            season_participant_id=uuid.uuid4(),
            user_id=champion.id,
        ),
        SeasonPlayoffSeed(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            seed_number=2,
            season_participant_id=uuid.uuid4(),
            user_id=runner_up.id,
        ),
    )
    championship = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Championship",
        bracket_stage="championship",
        player_one_user_id=champion.id,
        player_two_user_id=runner_up.id,
        winner_user_id=champion.id,
        loser_user_id=runner_up.id,
        winner_place=1,
        loser_place=2,
        match_id=uuid.uuid4(),
    )
    championship_match = SeasonMatch(
        id=championship.match_id,
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_user_id=champion.id,
        player_two_user_id=runner_up.id,
        agreed_match_time_at=datetime(2099, 9, 8, 23, 0, tzinfo=UTC),
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [championship],
            list(seeds),
            # The season's card pool: no cards to move into the Vaults.
            [],
            [championship_match],
            # Its result, for the card's result status (not the point here).
            [],
            # The playoff results, for whether approval could be reopened.
            [
                SeasonMatchResult(
                    id=uuid.uuid4(),
                    season_id=season.id,
                    schedule_id=schedule.id,
                    match_id=championship.match_id,
                    status=SeasonMatchResultStatus.CONFIRMED,
                    attempt_number=1,
                )
            ],
        ]
    )
    timestamp = datetime(2099, 9, 10, 12, 0, tzinfo=UTC)

    finalized = asyncio.run(
        finalize_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            request_id="request-123",
            now=timestamp,
        )
    )

    assert finalized.bracket.status is SeasonPlayoffBracketStatus.FINALIZED
    assert finalized.bracket.champion_user_id == champion.id
    assert finalized.result_activity_started is True
    assert season.regular_season_finalized_at == existing_regular_season_finalize
    assert season.playoffs_finalized_at == timestamp
    assert season.status is SeasonStatus.COMPLETED
    assert seeds[0].final_place == 1
    assert seeds[0].final_label == "Champion"
    assert seeds[1].final_place == 2
    assert seeds[1].final_label == "Runner-up"
    assert finalized.season_matches == (championship_match,)
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert [(notification.user_id, notification.type) for notification in notifications] == [
        (actor.id, NotificationType.SEASON_FINALIZED)
    ]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["season.playoff_finalize"]


@pytest.mark.parametrize(
    ("playoff_write", "bracket_status", "reads_schedule"),
    [
        (publish_playoff_bracket, SeasonPlayoffBracketStatus.DRAFT, True),
        (reopen_playoff_bracket, SeasonPlayoffBracketStatus.PUBLISHED, True),
        (finalize_playoff_bracket, SeasonPlayoffBracketStatus.PUBLISHED, False),
    ],
    ids=["publish", "reopen", "finalize"],
)
def test_playoff_bracket_writes_are_refused_on_an_archived_season(
    playoff_write: Any,
    bracket_status: SeasonPlayoffBracketStatus,
    reads_schedule: bool,
) -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id, status=SeasonStatus.ARCHIVED)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=bracket_status)
    # Without the archived check each write goes on: its schedule (publish and reopen read
    # it), then empty matches and results.
    later_reads: list[list[object]] = [[schedule]] if reads_schedule else []
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            *later_reads,
            *([] for _ in range(8)),
        ]
    )

    with pytest.raises(PlayoffValidationError) as raised:
        asyncio.run(
            playoff_write(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
            )
        )

    # Archived seasons are frozen: nothing changes, and their cards stay with the players.
    assert raised.value.blockers == ("season_already_archived",)
    assert season.status is SeasonStatus.ARCHIVED
    assert bracket.status is bracket_status
    assert db.added == []
    assert (db.commit_count, db.rollback_count) == (0, 1)


def test_adjusting_draft_seeds_is_refused_on_an_archived_season() -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id, playoff_slots=4, status=SeasonStatus.ARCHIVED)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, schedule)
    users = tuple(_user(index) for index in range(1, 5))
    seeds = tuple(
        SeasonPlayoffSeed(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            seed_number=index,
            season_participant_id=uuid.uuid4(),
            user_id=user.id,
        )
        for index, user in enumerate(users, start=1)
    )
    semifinals = tuple(
        SeasonPlayoffMatch(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            schedule_id=schedule.id,
            round_number=1,
            match_number=number,
            label=f"Semifinal {number}",
            bracket_stage="championship",
            player_one_seed_number=high_seed,
            player_one_user_id=users[high_seed - 1].id,
            player_two_seed_number=low_seed,
            player_two_user_id=users[low_seed - 1].id,
        )
        for number, (high_seed, low_seed) in enumerate(((1, 4), (2, 3)), start=1)
    )
    # Without the archived check the reorder goes on: no results, the seeds, the two
    # semifinals, then no schedule players and no season matches.
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [schedule],
            [],
            list(seeds),
            list(semifinals),
            [],
            [],
        ]
    )
    db.season_participants = [manager]

    with pytest.raises(PlayoffValidationError) as raised:
        asyncio.run(
            adjust_draft_playoff_seeds(
                db,
                season_id=season.id,
                seed_user_ids=(users[1].id, users[0].id, users[2].id, users[3].id),
                actor_user_id=actor.id,
                actor_global_roles=(),
            )
        )

    assert raised.value.blockers == ("season_already_archived",)
    assert [seed.seed_number for seed in seeds] == [1, 2, 3, 4]
    assert [(match.player_one_user_id, match.player_two_user_id) for match in semifinals] == [
        (users[0].id, users[3].id),
        (users[1].id, users[2].id),
    ]
    assert db.added == []
    assert (db.commit_count, db.rollback_count) == (0, 1)



def test_reopen_playoff_bracket_reverts_approval_state_before_playoff_result_activity() -> None:
    actor = _user(0, username="commissioner")
    timestamp = datetime(2099, 9, 10, 12, 0, tzinfo=UTC)
    season = _season(
        actor.id,
        regular_season_finalized_at=timestamp,
        regular_season_finalized_by_user_id=actor.id,
    )
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    schedule.published_at = timestamp
    schedule.published_by_user_id = actor.id
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    bracket.published_at = timestamp
    bracket.published_by_user_id = actor.id
    playoff_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=uuid.uuid4(),
        player_two_participant_id=uuid.uuid4(),
        player_one_user_id=uuid.uuid4(),
        player_two_user_id=uuid.uuid4(),
        result_activity_started_at=None,
    )
    final = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Championship",
        bracket_stage="championship",
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [schedule],
            [playoff_match],
            [],
            [],
            [],
            [final],
        ]
    )

    reopened = asyncio.run(
        reopen_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            request_id="request-456",
            now=timestamp,
        )
    )

    assert reopened.bracket.status is SeasonPlayoffBracketStatus.DRAFT
    assert reopened.result_activity_started is False
    assert schedule.status is SeasonScheduleStatus.DRAFT
    assert schedule.published_at is None
    assert schedule.published_by_user_id is None
    assert bracket.published_at is None
    assert bracket.published_by_user_id is None
    assert season.regular_season_finalized_at is None
    assert season.regular_season_finalized_by_user_id is None
    assert reopened.season_matches == (playoff_match,)
    # The page keeps this answer, so it carries the round's dates too (#746).
    assert reopened.round_dates == {1: (date(2099, 9, 7), date(2099, 9, 13))}
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert [(notification.user_id, notification.type) for notification in notifications] == [
        (actor.id, NotificationType.PLAYOFFS)
    ]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["season.playoff_reopen"]



def _publish_event() -> tuple[User, Season, SeasonPlayoffBracket, FakePlayoffSession]:
    actor, season, bracket, _, db = publish_after_a_reordering_correction(draft_order_matches=True)
    return actor, season, bracket, db


def _reopen_event() -> tuple[User, Season, SeasonPlayoffBracket, FakePlayoffSession]:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id, user_id=actor.id, role=SeasonParticipantRole.COMMISSIONER
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    db = FakePlayoffSession([[season], [manager], [bracket], [schedule], *([] for _ in range(5))])
    return actor, season, bracket, db


def _finalize_event() -> tuple[User, Season, SeasonPlayoffBracket, FakePlayoffSession]:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id, user_id=actor.id, role=SeasonParticipantRole.COMMISSIONER
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    champion = SeasonPlayoffSeed(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        seed_number=1,
        season_participant_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
    )
    championship = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Championship",
        bracket_stage="championship",
        winner_user_id=champion.user_id,
        winner_place=1,
    )
    db = FakePlayoffSession(
        [[season], [manager], [bracket], [championship], [champion], *([] for _ in range(4))]
    )
    return actor, season, bracket, db


@pytest.mark.parametrize("commissioners_play", [False, True], ids=["not-playing", "playing"])
@pytest.mark.parametrize(
    ("make_event", "act", "notification_type", "title", "body"),
    [
        (
            _publish_event,
            publish_playoff_bracket,
            NotificationType.PLAYOFFS,
            "Playoffs approved",
            "The regular season for Season One was finalized and the playoff bracket was published.",
        ),
        (
            _reopen_event,
            reopen_playoff_bracket,
            NotificationType.PLAYOFFS,
            "Playoff approval reopened",
            "The regular-season approval for Season One was reopened and the bracket returned to "
            "draft review.",
        ),
        (
            _finalize_event,
            finalize_playoff_bracket,
            NotificationType.SEASON_FINALIZED,
            "Season finalized",
            "The playoffs for Season One were finalized.",
        ),
    ],
    ids=["publish", "reopen", "finalize"],
)
def test_a_playoff_milestone_notifies_the_actor_and_every_active_player_once(
    monkeypatch: pytest.MonkeyPatch,
    make_event: Any,
    act: Any,
    notification_type: NotificationType,
    title: str,
    body: str,
    commissioners_play: bool,
) -> None:
    _silence_final_snapshot(monkeypatch)
    actor, season, bracket, db = make_event()
    season.include_commissioner_as_member = commissioners_play
    commissioner = SeasonParticipantRole.COMMISSIONER
    acting = _participant(season_id=season.id, user_id=actor.id, role=commissioner)
    other_commissioner = _participant(
        season_id=season.id, user_id=uuid.uuid4(), role=commissioner
    )
    players = [_participant(season_id=season.id, user_id=uuid.uuid4()) for _ in range(3)]
    left = _participant(season_id=season.id, user_id=uuid.uuid4())
    left.status = SeasonParticipantStatus.REMOVED
    db.season_participants = [players[0], acting, other_commissioner, left, *players[1:]]

    asyncio.run(
        act(db, season_id=season.id, actor_user_id=actor.id, actor_global_roles=())
    )

    expected = [actor.id, *(player.user_id for player in players)]
    if commissioners_play:
        expected.append(other_commissioner.user_id)
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert sorted(notification.user_id for notification in notifications) == sorted(expected)
    for notification in notifications:
        assert (notification.type, notification.title, notification.body) == (
            notification_type,
            title,
            body,
        )
        assert (notification.resource_type, notification.resource_id) == (
            "season_playoff_bracket",
            bracket.id,
        )
        assert notification.actor_user_id == actor.id
        assert notification.metadata_json == notifications[0].metadata_json
    assert db.commit_count == 1


@pytest.mark.parametrize("catch_up", [False, True], ids=["out-of-catch-up", "in-catch-up"])
def test_finalizing_the_playoffs_expires_the_seasons_pending_invites(catch_up: bool) -> None:
    actor, season, _, db = _finalize_event()
    # Catch-up holds joining open; finalizing ends the season and catch-up with it (D-309).
    season.catch_up = catch_up
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=uuid.uuid4(),
        invited_by_user_id=actor.id,
        token_hash=f"sha256:{uuid.uuid4()}",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 9, 30, 12, 0, tzinfo=UTC),
        sent_at=datetime(2099, 9, 1, 12, 0, tzinfo=UTC),
    )
    db.pending_invites = [invite]

    asyncio.run(
        finalize_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            now=datetime(2099, 9, 20, 12, 0, tzinfo=UTC),
        )
    )

    # Kept as history in the finalize's own commit (#953).
    assert invite.status is SeasonInviteStatus.EXPIRED
    assert db.commit_count == 1


_EARLIER_CATCH_UP_FINISH = datetime(2099, 8, 1, 12, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("catch_up", "finished_at", "expected_finished_at", "audit_metadata"),
    [
        (True, None, datetime(2099, 9, 20, 12, 0, tzinfo=UTC), {"catch_up_finished": True}),
        (False, None, None, {}),
        (True, _EARLIER_CATCH_UP_FINISH, _EARLIER_CATCH_UP_FINISH, {}),
    ],
    ids=["in-catch-up", "never-in-catch-up", "catch-up-already-finished"],
)
def test_finalizing_the_playoffs_ends_catch_up_so_the_season_can_be_archived(
    catch_up: bool,
    finished_at: datetime | None,
    expected_finished_at: datetime | None,
    audit_metadata: dict[str, object],
) -> None:
    actor, season, _, db = _finalize_event()
    season.catch_up = catch_up
    season.catch_up_finished_at = finished_at

    asyncio.run(
        finalize_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            now=datetime(2099, 9, 20, 12, 0, tzinfo=UTC),
        )
    )

    # Finalizing ends catch-up as Finish catch-up does (D-309); a season out of it is unchanged.
    assert season.catch_up_finished_at == expected_finished_at
    # Archive waits only for this, then the playoff end date: no separate Finish catch-up.
    assert season.in_catch_up is False
    (audit,) = (item for item in db.added if isinstance(item, AuditLog))
    # Finalize's own event records the end of catch-up; no separate season.catch_up_finish.
    assert audit.action == "season.playoff_finalize"
    assert {
        key: value for key, value in audit.metadata_json.items() if key != "champion_user_id"
    } == audit_metadata


def reopen_blocked_by_result_activity() -> tuple[User, Season, FakePlayoffSession]:
    """A commissioner, an approved bracket with a playoff entry started, and the reads reopen
    takes before it refuses. The API test reuses it."""
    actor = _user(0, username="commissioner")
    timestamp = datetime(2099, 9, 10, 12, 0, tzinfo=UTC)
    season = _season(
        actor.id,
        regular_season_finalized_at=timestamp,
        regular_season_finalized_by_user_id=actor.id,
    )
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    playoff_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=uuid.uuid4(),
        player_two_participant_id=uuid.uuid4(),
        player_one_user_id=uuid.uuid4(),
        player_two_user_id=uuid.uuid4(),
        result_activity_started_at=timestamp,
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [schedule],
            [playoff_match],
            [],
        ]
    )
    return actor, season, db


def test_reopen_playoff_bracket_blocks_after_playoff_result_activity() -> None:
    actor, season, db = reopen_blocked_by_result_activity()

    with pytest.raises(PlayoffValidationError) as raised:
        asyncio.run(
            reopen_playoff_bracket(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                request_id="request-456",
                now=datetime(2099, 9, 10, 12, 0, tzinfo=UTC),
            )
        )

    error = raised.value
    assert error.blockers == ("playoff_result_activity_started",)
    # The refusal names its reason (#563), not "Playoff validation failed."
    assert (error.status_code, error.code, error.message) == (
        422,
        "playoff_result_activity_started",
        "Playoff approval can't be reopened once a playoff result or submission is recorded.",
    )


_FINALIZED_AT = datetime(2099, 9, 2, 12, 0, tzinfo=UTC)


def _open_match_rows(
    *,
    schedule_kind: SeasonScheduleKind,
    **season_overrides: object,
) -> dict[str, Any]:
    commissioner = _user(0, username="commissioner")
    season = _season(commissioner.id, **season_overrides)
    commissioner_row = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    schedule = (
        _regular_schedule(season.id)
        if schedule_kind is SeasonScheduleKind.REGULAR_SEASON
        else _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    )
    # The commissioner plays too, so one actor can submit as well as correct.
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=commissioner_row.id,
        player_two_participant_id=uuid.uuid4(),
        player_one_user_id=commissioner.id,
        player_two_user_id=_user(1).id,
        # Agreed for the day the actions run, so it has started when a result is entered (#583).
        agreed_match_date=date(2099, 9, 3),
    )
    # A playoff match is always on a bracket, and its result writes check both (#540, #593).
    bracket = (
        None
        if schedule_kind is SeasonScheduleKind.REGULAR_SEASON
        else _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    )
    slot = (
        None
        if bracket is None
        else SeasonPlayoffMatch(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            schedule_id=schedule.id,
            round_number=1,
            match_number=1,
            label="Final",
            bracket_stage="championship",
            match_id=match.id,
        )
    )
    return {
        "commissioner": commissioner,
        "commissioner_row": commissioner_row,
        "season": season,
        "schedule": schedule,
        "match": match,
        "slot": slot,
        "bracket": bracket,
    }


def _open_match_session(rows: dict[str, Any]) -> FakePlayoffSession:
    # Season, match, schedule, the actor's membership and a playoff match's bracket slot and
    # bracket; every later read (result, submissions, bracket slot) finds nothing.
    return FakePlayoffSession(
        [
            [rows["season"]],
            [rows["match"]],
            [rows["schedule"]],
            [rows["commissioner_row"]],
            *([[rows["slot"]], [rows["bracket"]]] if rows["slot"] is not None else []),
            *([] for _ in range(4)),
        ]
    )


def _open_match_kwargs(rows: dict[str, Any]) -> dict[str, Any]:
    return {
        "season_id": rows["season"].id,
        "match_id": rows["match"].id,
        "actor_user_id": rows["commissioner"].id,
        "actor_global_roles": (),
        "now": datetime(2099, 9, 3, 12, 0, tzinfo=UTC),
    }


def _player_one_win(rows: dict[str, Any]) -> result_services.MatchResultScore:
    return result_services.MatchResultScore(
        winner_user_id=rows["commissioner"].id,
        player_one_game_wins=2,
        player_two_game_wins=0,
    )


_RESULT_ACTIONS: dict[str, Any] = {
    "submit": lambda db, rows: result_services.submit_match_result(
        db, **_open_match_kwargs(rows), score=_player_one_win(rows)
    ),
    "resolve": lambda db, rows: result_services.resolve_match_result(
        db, **_open_match_kwargs(rows), score=_player_one_win(rows)
    ),
    "reset": lambda db, rows: result_services.reset_match_result(db, **_open_match_kwargs(rows)),
    "forfeit": lambda db, rows: result_services.forfeit_match(
        db, **_open_match_kwargs(rows), winner_user_id=rows["commissioner"].id
    ),
    "cancel": lambda db, rows: result_services.cancel_match(db, **_open_match_kwargs(rows)),
}


@pytest.mark.parametrize("action", list(_RESULT_ACTIONS))
def test_regular_season_results_are_locked_once_the_bracket_is_published(
    monkeypatch: pytest.MonkeyPatch,
    action: str,
) -> None:
    # An archived season's own refusal is tested with the results (#533).
    _silence_result_side_effects(monkeypatch)
    rows = _open_match_rows(
        schedule_kind=SeasonScheduleKind.REGULAR_SEASON,
        regular_season_finalized_at=_FINALIZED_AT,
    )
    db = _open_match_session(rows)

    with pytest.raises(result_services.ResultValidationError) as raised:
        asyncio.run(_RESULT_ACTIONS[action](db, rows))

    assert raised.value.blockers == ("regular_season_finalized",)
    assert raised.value.code == "regular_season_result_locked"
    assert rows["match"].status is SeasonMatchStatus.SCHEDULED
    assert db.added == []
    assert db.commit_count == 0


@pytest.mark.parametrize("action", list(_RESULT_ACTIONS))
def test_reopening_the_bracket_unlocks_regular_season_results(
    monkeypatch: pytest.MonkeyPatch,
    action: str,
) -> None:
    _silence_result_side_effects(monkeypatch)
    rows = _open_match_rows(
        schedule_kind=SeasonScheduleKind.REGULAR_SEASON,
        regular_season_finalized_at=_FINALIZED_AT,
    )
    playoff_schedule = _playoff_schedule(rows["season"].id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(
        rows["season"], playoff_schedule, status=SeasonPlayoffBracketStatus.PUBLISHED
    )
    reopen_db = FakePlayoffSession(
        [
            [rows["season"]],
            [rows["commissioner_row"]],
            [bracket],
            [playoff_schedule],
            *([] for _ in range(5)),
        ]
    )
    asyncio.run(
        reopen_playoff_bracket(
            reopen_db,
            season_id=rows["season"].id,
            actor_user_id=rows["commissioner"].id,
            actor_global_roles=(),
        )
    )
    db = _open_match_session(rows)

    asyncio.run(_RESULT_ACTIONS[action](db, rows))

    assert db.commit_count == 1


@pytest.mark.parametrize("action", list(_RESULT_ACTIONS))
def test_playoff_results_still_change_after_the_bracket_is_published(
    monkeypatch: pytest.MonkeyPatch,
    action: str,
) -> None:
    _silence_result_side_effects(monkeypatch)
    rows = _open_match_rows(
        schedule_kind=SeasonScheduleKind.PLAYOFF,
        regular_season_finalized_at=_FINALIZED_AT,
    )
    db = _open_match_session(rows)

    asyncio.run(_RESULT_ACTIONS[action](db, rows))

    assert db.commit_count == 1


@pytest.mark.parametrize("action", list(_RESULT_ACTIONS))
def test_no_playoff_result_moves_the_bracket_once_the_season_is_archived(
    monkeypatch: pytest.MonkeyPatch,
    action: str,
) -> None:
    # Archiving freezes the playoffs too (#533): no result advances or rewinds the bracket.
    _silence_result_side_effects(monkeypatch)
    moved: list[str] = []

    async def advance(*args: object, **kwargs: object) -> None:
        del args, kwargs
        moved.append("advance")

    async def rewind(*args: object, **kwargs: object) -> None:
        del args, kwargs
        moved.append("rewind")

    monkeypatch.setattr("app.modules.seasons.playoffs.advance_playoff_match_result", advance)
    monkeypatch.setattr("app.modules.seasons.playoffs.rewind_playoff_match_result", rewind)
    rows = _open_match_rows(
        schedule_kind=SeasonScheduleKind.PLAYOFF,
        regular_season_finalized_at=_FINALIZED_AT,
        status=SeasonStatus.ARCHIVED,
    )
    db = _open_match_session(rows)

    with pytest.raises(result_services.ResultValidationError) as raised:
        asyncio.run(_RESULT_ACTIONS[action](db, rows))

    assert raised.value.code == "season_archived"
    assert moved == []
    assert rows["match"].status is SeasonMatchStatus.SCHEDULED
    assert (db.added, db.commit_count) == ([], 0)


# Today's 2/4/6/8 plans, copied verbatim from before every-player playoffs: they must not change.
_TODAYS_PLANS: dict[int, tuple[_PlannedMatch, ...]] = {
    2: (
        _PlannedMatch(1, 1, "Championship", "championship", 1, 2, winner_place=1, loser_place=2),
    ),
    4: (
        _PlannedMatch(1, 1, "Semifinal 1", "championship", 1, 4, 3, "player_one", 4, "player_one"),
        _PlannedMatch(2, 1, "Semifinal 2", "championship", 2, 3, 3, "player_two", 4, "player_two"),
        _PlannedMatch(3, 2, "Championship", "championship", winner_place=1, loser_place=2),
        _PlannedMatch(4, 2, "3rd Place", "placement", winner_place=3, loser_place=4),
    ),
    6: (
        _PlannedMatch(
            1, 1, "Quarterfinal 1", "championship", 3, 6, 3, "player_two", 7, "player_one"
        ),
        _PlannedMatch(
            2, 1, "Quarterfinal 2", "championship", 4, 5, 4, "player_two", 7, "player_two"
        ),
        _PlannedMatch(
            3, 2, "Semifinal 1", "championship", 1, None, 5, "player_one", 6, "player_one"
        ),
        _PlannedMatch(
            4, 2, "Semifinal 2", "championship", 2, None, 5, "player_two", 6, "player_two"
        ),
        _PlannedMatch(5, 3, "Championship", "championship", winner_place=1, loser_place=2),
        _PlannedMatch(6, 3, "3rd Place", "placement", winner_place=3, loser_place=4),
        _PlannedMatch(7, 3, "5th Place", "placement", winner_place=5, loser_place=6),
    ),
    8: (
        _PlannedMatch(
            1, 1, "Quarterfinal 1", "championship", 1, 8, 5, "player_one", 7, "player_one"
        ),
        _PlannedMatch(
            2, 1, "Quarterfinal 2", "championship", 4, 5, 5, "player_two", 7, "player_two"
        ),
        _PlannedMatch(
            3, 1, "Quarterfinal 3", "championship", 2, 7, 6, "player_one", 8, "player_one"
        ),
        _PlannedMatch(
            4, 1, "Quarterfinal 4", "championship", 3, 6, 6, "player_two", 8, "player_two"
        ),
        _PlannedMatch(
            5,
            2,
            "Semifinal 1",
            "championship",
            winner_to_match=9,
            winner_to_slot="player_one",
            loser_to_match=10,
            loser_to_slot="player_one",
        ),
        _PlannedMatch(
            6,
            2,
            "Semifinal 2",
            "championship",
            winner_to_match=9,
            winner_to_slot="player_two",
            loser_to_match=10,
            loser_to_slot="player_two",
        ),
        _PlannedMatch(
            7,
            2,
            "5th Place Semifinal 1",
            "placement",
            winner_to_match=11,
            winner_to_slot="player_one",
            loser_to_match=12,
            loser_to_slot="player_one",
        ),
        _PlannedMatch(
            8,
            2,
            "5th Place Semifinal 2",
            "placement",
            winner_to_match=11,
            winner_to_slot="player_two",
            loser_to_match=12,
            loser_to_slot="player_two",
        ),
        _PlannedMatch(9, 3, "Championship", "championship", winner_place=1, loser_place=2),
        _PlannedMatch(10, 3, "3rd Place", "placement", winner_place=3, loser_place=4),
        _PlannedMatch(11, 3, "5th Place", "placement", winner_place=5, loser_place=6),
        _PlannedMatch(12, 3, "7th Place", "placement", winner_place=7, loser_place=8),
    ),
}


@pytest.mark.parametrize("size", sorted(_TODAYS_PLANS))
def test_todays_two_four_six_and_eight_player_brackets_are_unchanged(size: int) -> None:
    assert _planned_matches(size) == _TODAYS_PLANS[size]


def _play_plan(size: int) -> dict[int, int]:
    """Plays a plan where the better seed always wins and returns each seed's final place."""
    plan = _planned_matches(size)
    round_by_number = {match.match_number: match.round_number for match in plan}
    slots: dict[tuple[int, str], int | None] = {}
    for match in plan:
        slots[(match.match_number, "player_one")] = match.player_one_seed
        slots[(match.match_number, "player_two")] = match.player_two_seed
    places: dict[int, int] = {}
    for match in sorted(plan, key=lambda item: (item.round_number, item.match_number)):
        one = slots[(match.match_number, "player_one")]
        two = slots[(match.match_number, "player_two")]
        assert one is not None and two is not None, f"{match.label} is missing a player"
        for seed, to_match, to_slot, place in (
            (min(one, two), match.winner_to_match, match.winner_to_slot, match.winner_place),
            (max(one, two), match.loser_to_match, match.loser_to_slot, match.loser_place),
        ):
            # Every outcome goes to exactly one later slot or one final place.
            assert (to_match is None) != (place is None), match.label
            if to_match is not None and to_slot is not None:
                assert round_by_number[to_match] > match.round_number
                assert slots[(to_match, to_slot)] is None
                slots[(to_match, to_slot)] = seed
            elif place is not None:
                assert seed not in places
                places[seed] = place
    return places


@pytest.mark.parametrize("size", range(2, 18))
def test_every_player_gets_a_final_place_in_the_real_number_of_playoff_weeks(size: int) -> None:
    plan = _planned_matches(size)

    assert _play_plan(size) == {seed: seed for seed in range(1, size + 1)}
    assert max(match.round_number for match in plan) == _playoff_round_count(size)


@pytest.mark.parametrize("size", range(3, 18, 2))
def test_an_odd_field_opens_with_a_play_in_between_the_two_lowest_seeds(size: int) -> None:
    play_in, *bracket = _planned_matches(size)
    even_plan = _planned_matches(size - 1)

    assert (play_in.match_number, play_in.round_number) == (1, 1)
    assert (play_in.label, play_in.bracket_stage) == ("Play-in", "play_in")
    assert (play_in.player_one_seed, play_in.player_two_seed) == (size - 1, size)
    assert (play_in.winner_place, play_in.loser_place, play_in.loser_to_match) == (None, size, None)
    # The rest is the bracket of the field minus one, a week later, with the winner in the
    # lowest seed's slot.
    assert [match.label for match in bracket] == [match.label for match in even_plan]
    assert all(match.round_number >= 2 for match in bracket)
    lowest_seed_entry = next(
        match for match in even_plan if size - 1 in (match.player_one_seed, match.player_two_seed)
    )
    assert play_in.winner_to_match == lowest_seed_entry.match_number + 1
    assert play_in.winner_to_slot == (
        "player_one" if lowest_seed_entry.player_one_seed == size - 1 else "player_two"
    )
    assert all(
        size - 1 not in (match.player_one_seed, match.player_two_seed) for match in bracket
    )


@pytest.mark.parametrize("size", [10, 12, 14, 16])
def test_ten_to_sixteen_player_brackets_give_the_top_seeds_first_round_byes(size: int) -> None:
    first_round_seeds = {
        seed
        for match in _planned_matches(size)
        if match.round_number == 1
        for seed in (match.player_one_seed, match.player_two_seed)
    }

    assert set(range(1, size + 1)) - first_round_seeds == set(range(1, 17 - size))


def _next_reserved_season(actor_user_id: uuid.UUID, *, season_start_date: date) -> Season:
    return _season(
        actor_user_id,
        name="Next Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=season_start_date,
        season_end_date=season_start_date + timedelta(days=55),
        playoff_start_date=season_start_date + timedelta(days=63),
        playoff_end_date=season_start_date + timedelta(days=71),
    )


def _nine_player_generation_session(
    season: Season,
    *,
    actor: User,
    users: tuple[User, ...],
    reserved_seasons: list[object] | None = None,
) -> FakePlayoffSession:
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    execute_results: list[list[object]] = [
        [season],
        [manager],
        [],
        [_regular_schedule(season.id)],
        [],
        [],
        [(_participant(season_id=season.id, user_id=user.id), user) for user in users],
    ]
    if reserved_seasons is not None:
        # The reserved seasons the extended playoff window is checked against.
        execute_results.append(reserved_seasons)
    return FakePlayoffSession(execute_results=execute_results)


@pytest.mark.parametrize(
    ("stored_end_date", "next_season_start", "expected_end_date"),
    [
        # 8-player dates end 2099-09-27; nine players need until the final week's last day,
        # 10-04, and the next season starts after the archive week that follows it.
        (date(2099, 9, 27), date(2099, 10, 12), date(2099, 10, 4)),
        # A stored end that already covers the bracket is never shortened or rechecked.
        (date(2099, 10, 31), None, date(2099, 10, 31)),
    ],
)
def test_generate_nine_player_bracket_seeds_everyone_with_a_play_in_and_extends_the_end_date(
    stored_end_date: date,
    next_season_start: date | None,
    expected_end_date: date,
) -> None:
    actor = _user(0, username="commissioner")
    # The old playoff_slots setting no longer decides who qualifies.
    season = _season(actor.id, playoff_slots=4, playoff_end_date=stored_end_date)
    users = tuple(_user(index) for index in range(1, 10))
    db = _nine_player_generation_session(
        season,
        actor=actor,
        users=users,
        reserved_seasons=(
            [_next_reserved_season(actor.id, season_start_date=next_season_start)]
            if next_season_start is not None
            else None
        ),
    )

    result = asyncio.run(
        generate_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            now=datetime(2099, 9, 1, 12, 0, tzinfo=UTC),
        )
    )

    assert result.bracket.size == 9
    assert [seed.user_id for seed in result.seeds] == [user.id for user in users]
    matches_by_label = {match.label: match for match in result.matches}
    play_in = matches_by_label["Play-in"]
    assert (play_in.round_number, play_in.bracket_stage) == (1, "play_in")
    assert (play_in.player_one_user_id, play_in.player_two_user_id) == (users[7].id, users[8].id)
    assert play_in.loser_place == 9
    assert play_in.winner_to_match_id == matches_by_label["Quarterfinal 1"].id
    assert play_in.winner_to_slot == "player_two"
    assert matches_by_label["Quarterfinal 1"].player_one_user_id == users[0].id
    assert matches_by_label["Quarterfinal 1"].player_two_user_id is None
    assert matches_by_label["Championship"].round_number == 4
    rounds = sorted(
        (item for item in db.added if isinstance(item, SeasonScheduleRound)),
        key=lambda item: item.round_number,
    )
    assert [item.round_start_date for item in rounds] == [
        date(2099, 9, 7),
        date(2099, 9, 14),
        date(2099, 9, 21),
        date(2099, 9, 28),
    ]
    # Seven days each, on the answer too (#746).
    assert result.round_dates[4] == (date(2099, 9, 28), date(2099, 10, 4))
    # The play-in and the three quarterfinals whose players are already known.
    assert len([item for item in db.added if isinstance(item, SeasonMatch)]) == 4
    assert season.playoff_end_date == expected_end_date
    assert db.commit_count == 1
    assert db.execute_results == []


def test_a_play_in_week_moves_the_playoff_end_to_the_last_day_of_the_final_week() -> None:
    actor = _user(0, username="commissioner")
    # Planned for 8 players: the final week is 2027-01-16 to 01-22. A 9th player adds a play-in
    # week, so the final week is 01-23 to 01-29 (#908).
    season = _season(
        actor.id,
        season_start_date=date(2026, 11, 7),
        season_end_date=date(2027, 1, 1),
        playoff_start_date=date(2027, 1, 2),
        playoff_end_date=date(2027, 1, 22),
    )
    users = tuple(_user(index) for index in range(1, 10))
    db = _nine_player_generation_session(season, actor=actor, users=users, reserved_seasons=[])

    result = asyncio.run(
        generate_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            now=datetime(2026, 12, 31, 12, 0, tzinfo=UTC),
        )
    )

    assert result.round_dates[4] == (date(2027, 1, 23), date(2027, 1, 29))
    assert season.playoff_end_date == date(2027, 1, 29)


@pytest.mark.parametrize(
    "next_season_start",
    [date(2099, 10, 5), date(2099, 10, 11)],
    ids=["the_day_after_the_planned_archive_week", "the_last_day_of_the_longer_archive_week"],
)
def test_generate_refuses_a_longer_playoff_that_would_overlap_the_next_reserved_season(
    next_season_start: date,
) -> None:
    actor = _user(0, username="commissioner")
    # 8-player dates end 2099-09-27, so the archive week ends 10-04, before the next season
    # starts. Nine players need until 10-04, so the archive week runs to 10-11 and reaches it;
    # a start on 10-12 is free (the first case of the nine-player generation test).
    season = _season(actor.id, playoff_end_date=date(2099, 9, 27))
    users = tuple(_user(index) for index in range(1, 10))
    db = _nine_player_generation_session(
        season,
        actor=actor,
        users=users,
        reserved_seasons=[_next_reserved_season(actor.id, season_start_date=next_season_start)],
    )

    with pytest.raises(PlayoffServiceError) as raised:
        asyncio.run(
            generate_playoff_bracket(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                now=datetime(2099, 9, 1, 12, 0, tzinfo=UTC),
            )
        )

    assert (raised.value.status_code, raised.value.code) == (409, "season_lifecycle_conflict")
    assert "run until Sun, Oct 4, 2099, and with the archive week through Sun, Oct 11, 2099" in (
        raised.value.message
    )
    assert season.playoff_end_date == date(2099, 9, 27)
    # Nothing is written: no schedule, rounds, bracket, seeds, matches, notice or audit row.
    assert db.added == []
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_generate_playoff_bracket_refuses_more_than_seventeen_players() -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    users = tuple(_user(index) for index in range(1, 19))
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [],
            [_regular_schedule(season.id)],
            [],
            [],
            [(_participant(season_id=season.id, user_id=user.id), user) for user in users],
        ]
    )

    with pytest.raises(PlayoffValidationError) as raised:
        asyncio.run(
            generate_playoff_bracket(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
            )
        )

    assert raised.value.code == "playoff_field_too_large"
    assert raised.value.message == "Playoffs support at most 17 players."
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_finalize_playoff_bracket_places_the_play_in_loser_last() -> None:
    actor = _user(0, username="commissioner")
    season = _season(actor.id)
    manager = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.PUBLISHED)
    bracket = _bracket(season, schedule, status=SeasonPlayoffBracketStatus.PUBLISHED)
    users = tuple(_user(index) for index in range(1, 4))
    seeds = tuple(
        SeasonPlayoffSeed(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            seed_number=index,
            season_participant_id=uuid.uuid4(),
            user_id=user.id,
        )
        for index, user in enumerate(users, start=1)
    )
    play_in = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Play-in",
        bracket_stage="play_in",
        player_one_user_id=users[1].id,
        player_two_user_id=users[2].id,
        winner_user_id=users[1].id,
        loser_user_id=users[2].id,
        loser_place=3,
        match_id=uuid.uuid4(),
    )
    championship = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=2,
        match_number=2,
        label="Championship",
        bracket_stage="championship",
        player_one_user_id=users[0].id,
        player_two_user_id=users[1].id,
        winner_user_id=users[0].id,
        loser_user_id=users[1].id,
        winner_place=1,
        loser_place=2,
        match_id=uuid.uuid4(),
    )
    db = FakePlayoffSession(
        execute_results=[
            [season],
            [manager],
            [bracket],
            [play_in, championship],
            list(seeds),
            # The season's card pool: no cards to move into the Vaults.
            [],
            # The playoff schedule's matches, then its results.
            [],
            [],
        ]
    )

    asyncio.run(
        finalize_playoff_bracket(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            now=datetime(2099, 9, 20, 12, 0, tzinfo=UTC),
        )
    )

    assert [(seed.final_place, seed.final_label) for seed in seeds] == [
        (1, "Champion"),
        (2, "Runner-up"),
        (3, "3rd place"),
    ]
