from __future__ import annotations

import uuid
from datetime import UTC, date, datetime

import pytest

from app.modules.seasons.models import SeasonStatus
from app.modules.seasons.shared import _season_participation_window_open
from tests.support.season_api_fixtures import _season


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
