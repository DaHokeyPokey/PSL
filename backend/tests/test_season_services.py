from __future__ import annotations

from app.modules.seasons import dashboard, lifecycle, membership, notifications, services


def test_season_service_facade_reexports_domain_functions() -> None:
    exported_modules = (
        (dashboard, ("get_commissioner_dashboard", "get_commissioner_season_focus")),
        (
            lifecycle,
            (
                "archive_season",
                "cancel_upcoming_season",
                "create_season",
                "delete_draft_season",
                "get_create_season_defaults",
                "get_season_detail",
                "list_commissioner_draft_seasons",
                "list_commissioner_upcoming_seasons",
                "publish_season",
                "update_season_settings",
            ),
        ),
        (
            membership,
            (
                "accept_current_user_season_invite",
                "accept_season_invite",
                "cancel_season_invite",
                "decline_current_user_season_invite",
                "decline_season_invite",
                "list_season_participants",
                "lookup_season_invite",
                "remove_season_participant",
                "search_season_invite_candidates",
                "send_season_invite",
            ),
        ),
        (notifications, ("archive_notification", "list_notifications", "mark_notification_read")),
    )

    for module, names in exported_modules:
        for name in names:
            assert getattr(services, name) is getattr(module, name)
