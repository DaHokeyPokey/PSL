from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta

import pytest

from app.modules.seasons import schedules
from app.modules.seasons.models import SeasonStatus, WeekDay
from app.modules.seasons.shared import (
    _date_on_or_after_week_day,
    _season_joining_open,
    _season_participation_window_open,
)
from tests.support.season_api_fixtures import FakeSeasonSession, _season


def _midday(day: date) -> datetime:
    # 16:00 UTC is midday in the business timezone, so the business date is `day`.
    return datetime(day.year, day.month, day.day, 16, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("today", "is_open"),
    [
        pytest.param(date(2026, 6, 1), True, id="start-day"),
        pytest.param(date(2026, 6, 5), True, id="cutoff-day"),
        pytest.param(date(2026, 6, 6), False, id="second-week-start"),
    ],
)
def test_regular_season_participation_closes_after_the_first_week_cutoff(
    today: date, is_open: bool
) -> None:
    # Starts Monday 2026-06-01 with Saturday weeks, so the cutoff is Friday 2026-06-05.
    season = _season(
        uuid.uuid4(),
        uuid.uuid4(),
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 1),
    )

    assert _season_participation_window_open(season, now=_midday(today)) is is_open


@pytest.mark.parametrize("week_start_day", list(WeekDay))
def test_joining_closes_after_round_one_when_the_season_starts_on_its_week_start_day(
    week_start_day: WeekDay,
) -> None:
    # A season must start on its week start day (#600), so the first-week cutoff is round 1's
    # last day.
    season = _season(
        uuid.uuid4(),
        uuid.uuid4(),
        status=SeasonStatus.ACTIVE,
        season_start_date=_date_on_or_after_week_day(date(2026, 6, 1), week_start_day),
        week_start_day=week_start_day,
    )
    round_two_start = schedules._round_start_date(season, 2)
    assert round_two_start is not None

    last_day_of_round_one = _midday(round_two_start - timedelta(days=1))
    assert _season_participation_window_open(season, now=last_day_of_round_one) is True
    assert _season_participation_window_open(season, now=_midday(round_two_start)) is False


# Three weeks past the 2026-06-05 week-1 cutoff of a season that starts 2026-06-01.
AFTER_FIRST_WEEK = _midday(date(2026, 6, 25))


@pytest.mark.parametrize(
    ("catch_up_finished_at", "is_open"),
    [
        pytest.param(None, True, id="in-catch-up"),
        pytest.param(datetime(2026, 6, 20, tzinfo=UTC), False, id="catch-up-finished"),
    ],
)
def test_catch_up_keeps_participation_open_after_the_first_week_cutoff(
    catch_up_finished_at: datetime | None, is_open: bool
) -> None:
    season = _season(
        uuid.uuid4(),
        uuid.uuid4(),
        status=SeasonStatus.ACTIVE,
        catch_up=True,
        catch_up_finished_at=catch_up_finished_at,
    )

    assert _season_participation_window_open(season, now=AFTER_FIRST_WEEK) is is_open


@pytest.mark.parametrize(
    ("schedule_published", "is_open"),
    [
        pytest.param(False, True, id="no-regular-schedule"),
        pytest.param(True, False, id="regular-schedule-published"),
    ],
)
def test_catch_up_joining_closes_once_the_regular_schedule_is_published(
    schedule_published: bool, is_open: bool
) -> None:
    season = _season(uuid.uuid4(), uuid.uuid4(), status=SeasonStatus.ACTIVE, catch_up=True)
    # The only query is the published regular-schedule lookup.
    db = FakeSeasonSession(execute_results=[[uuid.uuid4()] if schedule_published else []])

    joining_open = asyncio.run(_season_joining_open(db, season=season, now=AFTER_FIRST_WEEK))

    assert joining_open is is_open
