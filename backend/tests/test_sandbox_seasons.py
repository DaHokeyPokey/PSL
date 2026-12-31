from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime

import pytest
from sqlalchemy.orm import Session

from app.modules.sandbox.schemas import SandboxSeasonSummary
from app.modules.sandbox.seasons import current_week, jump_targets, list_season_summaries
from app.modules.seasons.models import (
    Season,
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
)
from app.modules.seasons.shared import _lifecycle_state
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
    _season,
)


def _midday(day: date) -> datetime:
    # 16:00 UTC is midday in the business timezone, so the business date is `day`.
    return datetime(day.year, day.month, day.day, 16, 0, tzinfo=UTC)


def _boundary_season() -> Season:
    # Twelve full weeks, then 4-player playoffs with no stored end: the final week runs 2026-09-08
    # to 09-14, the derived end.
    return _season(
        uuid.uuid4(),
        uuid.uuid4(),
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 23),
        playoff_start_date=date(2026, 9, 1),
        playoff_end_date=None,
        participant_limit=4,
    )


REGULAR_SEASON_OVER = ("regular_season_over", date(2026, 8, 24))
PLAYOFFS_START = ("playoffs_start", date(2026, 9, 1))
PLAYOFFS_OVER = ("playoffs_over", date(2026, 9, 15))
LAST_REGULAR_DAY = ("last_regular_day", date(2026, 8, 23))


@pytest.mark.parametrize(
    ("today", "phase", "week", "targets"),
    [
        pytest.param(
            date(2026, 5, 31),
            "scheduled",
            None,
            [
                ("season_start", date(2026, 6, 1)),
                LAST_REGULAR_DAY,
                REGULAR_SEASON_OVER,
                PLAYOFFS_START,
                PLAYOFFS_OVER,
            ],
            id="before-start",
        ),
        pytest.param(
            date(2026, 6, 1),
            "regular_season",
            1,
            [
                ("next_week", date(2026, 6, 8)),
                LAST_REGULAR_DAY,
                REGULAR_SEASON_OVER,
                PLAYOFFS_START,
                PLAYOFFS_OVER,
            ],
            id="first-day",
        ),
        pytest.param(
            date(2026, 7, 15),
            "regular_season",
            7,
            [
                ("next_week", date(2026, 7, 20)),
                LAST_REGULAR_DAY,
                REGULAR_SEASON_OVER,
                PLAYOFFS_START,
                PLAYOFFS_OVER,
            ],
            id="mid-season",
        ),
        pytest.param(
            date(2026, 8, 23),
            "regular_season",
            12,
            # The next week would start after the regular season ends, so it is not offered.
            [REGULAR_SEASON_OVER, PLAYOFFS_START, PLAYOFFS_OVER],
            id="last-regular-day",
        ),
        pytest.param(
            date(2026, 8, 24),
            "pre_playoffs",
            None,
            [PLAYOFFS_START, PLAYOFFS_OVER],
            id="pre-playoffs",
        ),
        pytest.param(date(2026, 9, 1), "playoffs", None, [PLAYOFFS_OVER], id="playoffs"),
        pytest.param(
            date(2026, 9, 14), "playoffs", None, [PLAYOFFS_OVER], id="final-weeks-last-day"
        ),
        pytest.param(date(2026, 9, 15), "archive_ready", None, [], id="archive-ready"),
    ],
)
def test_current_week_and_jump_targets_at_each_phase_boundary(
    today: date,
    phase: str,
    week: int | None,
    targets: list[tuple[str, date]],
) -> None:
    season = _boundary_season()
    now = _midday(today)

    assert _lifecycle_state(season, now=now).phase == phase
    assert current_week(season, now=now) == week
    assert [(target.key, target.target_date) for target in jump_targets(season, now=now)] == (
        targets
    )


def test_regular_season_over_is_skipped_when_playoffs_start_the_next_day() -> None:
    season = _boundary_season()
    season.playoff_start_date = date(2026, 8, 24)

    keys = [target.key for target in jump_targets(season, now=_midday(date(2026, 8, 1)))]

    assert "regular_season_over" not in keys
    assert "playoffs_start" in keys


def _sqlite_summaries(today: date) -> list[SandboxSeasonSummary]:
    creator_id = uuid.uuid4()
    set_id = uuid.uuid4()
    active = _season(
        set_id,
        creator_id,
        name="Active Season",
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 1),
    )
    upcoming = _season(
        set_id,
        creator_id,
        name="Upcoming Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 10, 1),
        season_end_date=date(2026, 12, 20),
        playoff_start_date=date(2026, 12, 27),
        playoff_end_date=date(2027, 1, 10),
    )
    draft = _season(
        set_id,
        creator_id,
        name="Draft Season",
        status=SeasonStatus.DRAFT,
        season_start_date=date(2026, 5, 1),
    )
    archived = _season(
        set_id,
        creator_id,
        name="Archived Season",
        status=SeasonStatus.ARCHIVED,
        season_start_date=date(2026, 1, 1),
    )
    participants = [
        SeasonParticipant(
            season_id=active.id,
            user_id=uuid.uuid4(),
            role=role,
            status=status,
            joined_via="invite",
        )
        for role, status in (
            (SeasonParticipantRole.COMMISSIONER, SeasonParticipantStatus.ACTIVE),
            (SeasonParticipantRole.MEMBER, SeasonParticipantStatus.ACTIVE),
            (SeasonParticipantRole.MEMBER, SeasonParticipantStatus.REMOVED),
        )
    ]
    regular = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=active.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
    )
    replaced = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=active.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.REPLACED,
    )
    playoff = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=active.id,
        kind=SeasonScheduleKind.PLAYOFF,
        status=SeasonScheduleStatus.PUBLISHED,
    )

    def _round(schedule: SeasonSchedule, number: int, start: date) -> SeasonScheduleRound:
        return SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            round_number=number,
            label=f"Week {number}",
            round_start_date=start,
        )

    first_round = _round(regular, 1, date(2026, 6, 1))
    current_round = _round(regular, 2, date(2026, 7, 13))
    future_round = _round(regular, 3, date(2026, 7, 20))
    replaced_round = _round(replaced, 1, date(2026, 6, 1))
    playoff_round = _round(playoff, 1, date(2026, 9, 7))

    def _match(
        schedule: SeasonSchedule,
        round_record: SeasonScheduleRound,
        *,
        is_bye: bool = False,
        player_two_known: bool = True,
    ) -> SeasonMatch:
        return SeasonMatch(
            id=uuid.uuid4(),
            season_id=active.id,
            schedule_id=schedule.id,
            round_id=round_record.id,
            is_bye=is_bye,
            player_one_user_id=None if is_bye else uuid.uuid4(),
            player_two_user_id=uuid.uuid4() if player_two_known and not is_bye else None,
            bye_user_id=uuid.uuid4() if is_bye else None,
        )

    open_match = _match(regular, first_round)
    pending_match = _match(regular, current_round)
    disputed_match = _match(regular, current_round)
    confirmed_match = _match(regular, first_round)
    forfeit_match = _match(regular, first_round)
    cancelled_match = _match(regular, current_round)
    bye_match = _match(regular, first_round, is_bye=True)
    future_match = _match(regular, future_round)
    replaced_match = _match(replaced, replaced_round)
    ready_playoff_match = _match(playoff, playoff_round)
    decided_playoff_match = _match(playoff, playoff_round)
    waiting_playoff_match = _match(playoff, playoff_round, player_two_known=False)

    def _result(match: SeasonMatch, status: SeasonMatchResultStatus) -> SeasonMatchResult:
        return SeasonMatchResult(
            season_id=active.id,
            schedule_id=match.schedule_id,
            match_id=match.id,
            status=status,
        )

    results = [
        _result(pending_match, SeasonMatchResultStatus.PENDING),
        _result(disputed_match, SeasonMatchResultStatus.DISPUTED),
        _result(confirmed_match, SeasonMatchResultStatus.CONFIRMED),
        _result(forfeit_match, SeasonMatchResultStatus.FORFEIT),
        _result(cancelled_match, SeasonMatchResultStatus.CANCELLED),
        _result(decided_playoff_match, SeasonMatchResultStatus.CONFIRMED),
    ]
    layers: list[list[object]] = [
        # Inserted out of start-date order so the query has to sort them.
        [upcoming, draft, archived, active],
        [*participants, regular, replaced, playoff],
        [first_round, current_round, future_round, replaced_round, playoff_round],
        [
            open_match,
            pending_match,
            disputed_match,
            confirmed_match,
            forfeit_match,
            cancelled_match,
            bye_match,
            future_match,
            replaced_match,
            ready_playoff_match,
            decided_playoff_match,
            waiting_playoff_match,
        ],
        list(results),
    ]
    with Session(_cancel_cleanup_engine()) as session:
        _create_cancel_cleanup_sqlite_tables(session)
        for rows in layers:
            # The models declare no relationship(), so each layer is flushed before rows that
            # reference it.
            session.add_all(rows)
            session.flush()
        return asyncio.run(list_season_summaries(SQLiteSeasonSession(session), now=_midday(today)))


def test_season_summaries_exclude_draft_and_archived_seasons_ordered_by_start_date() -> None:
    summaries = _sqlite_summaries(date(2026, 7, 15))

    assert [summary.name for summary in summaries] == ["Active Season", "Upcoming Season"]
    assert [(summary.status, summary.phase) for summary in summaries] == [
        (SeasonStatus.ACTIVE, "regular_season"),
        (SeasonStatus.SCHEDULED, "scheduled"),
    ]


def test_season_summary_match_counts_ignore_byes_future_rounds_and_resolved_results() -> None:
    active, upcoming = _sqlite_summaries(date(2026, 7, 15))

    assert active.active_participant_count == 2
    # Open, pending and disputed in started rounds of the published schedule.
    assert active.open_regular_match_count == 3
    # Only the playoff match with both players known and no resolved result.
    assert active.ready_playoff_match_count == 1
    assert active.current_week == 7
    assert (upcoming.active_participant_count, upcoming.open_regular_match_count) == (0, 0)
    assert upcoming.ready_playoff_match_count == 0
    assert upcoming.current_week is None
