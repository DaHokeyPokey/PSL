"""Connected areas (#461): a value worked out in more than one place comes from one source.

The places are listed in .lazytrails/maps/connected-areas-test-map.md.
"""

from __future__ import annotations

from app.modules.seasons import results, schedules, shared


def test_every_season_notification_goes_through_one_sender() -> None:
    # Result, bye, agreed-time, invite, rules and commissioner notifications.
    for module in (results, schedules):
        assert vars(module)["_notify_user"] is shared._notify_user
