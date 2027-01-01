from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole
from app.modules.seasons import services as season_services
from app.modules.seasons.models import (
    Notification,
    NotificationType,
    Season,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonRulesVersion,
    SeasonStatus,
    WeekDay,
)
from app.modules.seasons.services import (
    CreatedSeasonResult,
    SeasonDetailResult,
    SeasonForbiddenError,
    SeasonLifecycleState,
    SeasonNotFoundError,
    SeasonRulesCopySourceResult,
    SeasonRulesStaleError,
    SeasonRulesState,
    SeasonRulesVersionResult,
    SeasonServiceError,
    SeasonValidationError,
    create_season,
    get_season_rules_version,
    list_season_rules_versions,
    save_season_rules,
)
from app.modules.users.models import User
from tests.support.season_api_fixtures import (
    FakeDb,
    FakeExecuteResult,
    FakeSeasonSession,
    _season,
    _set_record,
    _user,
    _verified_context,
    clear_dependency_overrides,  # noqa: F401
)

UPDATED_AT = datetime(2026, 11, 30, 18, 0, tzinfo=UTC)


def _participant(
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
    )


def _version(season_id: uuid.UUID, user_id: uuid.UUID, rules_text: str) -> SeasonRulesVersion:
    return SeasonRulesVersion(
        id=uuid.uuid4(),
        season_id=season_id,
        rules_text=rules_text,
        created_by_user_id=user_id,
        created_at=UPDATED_AT,
    )


def _active_season(creator_id: uuid.UUID, **overrides: object) -> Season:
    # Started in the past, so its settings are locked.
    values: dict[str, object] = {
        "status": SeasonStatus.ACTIVE,
        "season_start_date": date(2026, 1, 3),
        "season_end_date": date(2026, 3, 28),
        "playoff_start_date": date(2026, 4, 4),
        "playoff_end_date": date(2026, 4, 11),
    }
    values.update(overrides)
    return _season(_set_record().id, creator_id, **values)


def _save(db: FakeSeasonSession, **kwargs: object) -> SeasonRulesState | None:
    return asyncio.run(save_season_rules(db, **kwargs))  # type: ignore[arg-type]


# The version the page loaded is the latest one: the rules' id, or "" before any rules (#969).
@pytest.mark.parametrize("has_rules", [False, True], ids=["no rules yet", "saved rules"])
def test_commissioner_saves_rules_on_a_locked_active_season_and_notifies_other_players(
    has_rules: bool,
) -> None:
    commissioner = _user(username="commish", display_name="Commish")
    season = _active_season(commissioner.id)
    commissioner_row = _participant(season.id, commissioner.id, SeasonParticipantRole.COMMISSIONER)
    member_ids = (uuid.uuid4(), uuid.uuid4())
    latest = _version(season.id, commissioner.id, "Old rules") if has_rules else None
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_row],
            [latest] if latest else [],
            [commissioner],
            [commissioner_row, *(_participant(season.id, member_id) for member_id in member_ids)],
        ]
    )

    state = _save(
        db,
        season_id=season.id,
        actor_user_id=commissioner.id,
        actor_is_admin=False,
        rules_text="# Season rules\n\n- Be kind",
        rules_version=str(latest.id) if latest else "",
        request_id="request-324",
    )

    versions = [item for item in db.added if isinstance(item, SeasonRulesVersion)]
    notifications = [item for item in db.added if isinstance(item, Notification)]
    audits = [item for item in db.added if isinstance(item, AuditLog)]
    assert len(versions) == 1
    assert versions[0].season_id == season.id
    assert versions[0].rules_text == "# Season rules\n\n- Be kind"
    assert versions[0].created_by_user_id == commissioner.id
    # One notice for each other player, once.
    assert sorted(notification.user_id for notification in notifications) == sorted(member_ids)
    for notification in notifications:
        assert notification.type is NotificationType.SEASON_RULES_UPDATED
        assert notification.title == "Season rules updated"
        assert notification.body == "Commish updated the rules for Season One."
        assert notification.season_id == season.id
        assert notification.resource_type == "season"
        assert notification.resource_id == season.id
        assert notification.actor_user_id == commissioner.id
    assert [audit.action for audit in audits] == ["season.rules_update"]
    assert audits[0].season_id == season.id
    assert audits[0].request_id == "request-324"
    assert db.commit_count == 1
    assert state == SeasonRulesState(
        rules_text="# Season rules\n\n- Be kind",
        updated_at=versions[0].created_at,
        updated_by_name="Commish",
        id=versions[0].id,
    )


def test_a_save_from_an_older_rules_version_is_refused_and_changes_nothing() -> None:
    commissioner = _user(display_name="Commish")
    season = _active_season(commissioner.id)
    # Another commissioner saved since this page loaded the version before it.
    latest = _version(season.id, uuid.uuid4(), "Newer rules")
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_participant(season.id, commissioner.id, SeasonParticipantRole.COMMISSIONER)],
            [latest],
        ]
    )

    with pytest.raises(SeasonRulesStaleError) as refused:
        _save(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            rules_text="Older rules, typo fixed",
            rules_version=str(uuid.uuid4()),
        )

    assert (refused.value.status_code, refused.value.code, refused.value.message) == (
        409,
        "season_rules_stale",
        "These rules changed since you opened them. Check them and save again.",
    )
    # No rules version, notice or audit row.
    assert db.added == []
    assert db.commit_count == 0


# A page from before the version sends none: refused like an old one, rules or not (AID-1009).
@pytest.mark.parametrize("has_rules", [False, True], ids=["no rules yet", "saved rules"])
def test_a_save_without_a_rules_version_is_refused(has_rules: bool) -> None:
    commissioner = _user()
    season = _active_season(commissioner.id)
    latest = _version(season.id, commissioner.id, "Saved rules") if has_rules else None
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_participant(season.id, commissioner.id, SeasonParticipantRole.COMMISSIONER)],
            [latest] if latest else [],
        ]
    )

    with pytest.raises(SeasonRulesStaleError):
        _save(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            rules_text="New rules",
            rules_version=None,
        )

    assert db.added == []
    assert db.commit_count == 0


def test_an_admin_who_is_not_playing_can_save_and_every_player_is_notified() -> None:
    admin = _user(username="admin", display_name=None)
    commissioner_id = uuid.uuid4()
    season = _active_season(commissioner_id)
    players = [
        _participant(season.id, commissioner_id, SeasonParticipantRole.COMMISSIONER),
        _participant(season.id, uuid.uuid4()),
    ]
    db = FakeSeasonSession(execute_results=[[season], [], [], [admin], list(players)])

    state = _save(
        db,
        season_id=season.id,
        actor_user_id=admin.id,
        actor_is_admin=True,
        rules_text="Rules",
        rules_version="",
    )

    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.user_id for notification in notifications} == {
        player.user_id for player in players
    }
    assert notifications[0].body == "admin updated the rules for Season One."
    assert state is not None
    assert state.updated_by_name == "admin"


def test_a_player_cannot_save_rules() -> None:
    commissioner_id = uuid.uuid4()
    player = _user()
    season = _active_season(commissioner_id)
    db = FakeSeasonSession(execute_results=[[season], [_participant(season.id, player.id)]])

    with pytest.raises(SeasonForbiddenError):
        _save(
            db,
            season_id=season.id,
            actor_user_id=player.id,
            actor_is_admin=False,
            rules_text="My rules",
            rules_version="",
        )

    assert db.added == []
    assert db.commit_count == 0


def test_an_archived_season_rejects_a_rules_save() -> None:
    commissioner = _user()
    season = _active_season(commissioner.id, status=SeasonStatus.ARCHIVED)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_participant(season.id, commissioner.id, SeasonParticipantRole.COMMISSIONER)],
        ]
    )

    with pytest.raises(SeasonValidationError) as rejected:
        _save(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            rules_text="New rules",
            rules_version="",
        )

    assert rejected.value.code == "season_archived"
    assert db.added == []
    assert db.commit_count == 0


def test_saving_the_current_rules_again_saves_and_sends_nothing() -> None:
    commissioner = _user(display_name="Commish")
    season = _active_season(commissioner.id)
    latest = _version(season.id, commissioner.id, "Same rules")
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_participant(season.id, commissioner.id, SeasonParticipantRole.COMMISSIONER)],
            [latest],
            [commissioner],
        ]
    )

    state = _save(
        db,
        season_id=season.id,
        actor_user_id=commissioner.id,
        actor_is_admin=False,
        rules_text="Same rules",
        rules_version=str(latest.id),
    )

    assert db.added == []
    assert db.commit_count == 0
    assert state == SeasonRulesState(
        rules_text="Same rules", updated_at=UPDATED_AT, updated_by_name="Commish", id=latest.id
    )


def test_saving_empty_rules_on_a_season_without_rules_saves_nothing() -> None:
    commissioner = _user()
    season = _active_season(commissioner.id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_participant(season.id, commissioner.id, SeasonParticipantRole.COMMISSIONER)],
            [],
        ]
    )

    state = _save(
        db,
        season_id=season.id,
        actor_user_id=commissioner.id,
        actor_is_admin=False,
        rules_text="",
        rules_version="",
    )

    assert db.added == []
    assert state is None


def test_commissioner_lists_versions_newest_first_without_their_text() -> None:
    commissioner = _user()
    season = _active_season(commissioner.id, status=SeasonStatus.ARCHIVED)
    newer_id, older_id = uuid.uuid4(), uuid.uuid4()
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_participant(season.id, commissioner.id, SeasonParticipantRole.COMMISSIONER)],
            [
                (newer_id, UPDATED_AT, "Commish", "commish"),
                (older_id, datetime(2026, 11, 1, tzinfo=UTC), None, "admin"),
            ],
        ]
    )

    versions = asyncio.run(
        list_season_rules_versions(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            actor_permissions=("season_settings.write",),
        )
    )

    assert versions == [
        SeasonRulesVersionResult(id=newer_id, created_at=UPDATED_AT, created_by_name="Commish"),
        SeasonRulesVersionResult(
            id=older_id, created_at=datetime(2026, 11, 1, tzinfo=UTC), created_by_name="admin"
        ),
    ]


def test_a_player_cannot_list_or_read_rules_versions() -> None:
    season = _active_season(uuid.uuid4())
    player = _user()

    def player_db() -> FakeSeasonSession:
        return FakeSeasonSession(
            execute_results=[[season], [_participant(season.id, player.id)]]
        )

    with pytest.raises(SeasonForbiddenError):
        asyncio.run(
            list_season_rules_versions(
                player_db(),
                season_id=season.id,
                actor_user_id=player.id,
                actor_is_admin=False,
            )
        )
    with pytest.raises(SeasonForbiddenError):
        asyncio.run(
            get_season_rules_version(
                player_db(),
                season_id=season.id,
                version_id=uuid.uuid4(),
                actor_user_id=player.id,
                actor_is_admin=False,
            )
        )


def test_an_admin_reads_one_version_with_its_text() -> None:
    admin = _user(username="admin")
    commissioner = _user(username="commish", display_name="Commish")
    season = _active_season(commissioner.id)
    version = _version(season.id, commissioner.id, "Old rules")
    db = FakeSeasonSession(execute_results=[[season], [], [(version, "Commish", "commish")]])

    result = asyncio.run(
        get_season_rules_version(
            db,
            season_id=season.id,
            version_id=version.id,
            actor_user_id=admin.id,
            actor_is_admin=True,
        )
    )

    assert result == SeasonRulesVersionResult(
        id=version.id,
        created_at=UPDATED_AT,
        created_by_name="Commish",
        rules_text="Old rules",
    )


def test_reading_a_version_of_another_season_is_not_found() -> None:
    season = _active_season(uuid.uuid4())
    db = FakeSeasonSession(execute_results=[[season], [], []])

    with pytest.raises(SeasonServiceError) as missing:
        asyncio.run(
            get_season_rules_version(
                db,
                season_id=season.id,
                version_id=uuid.uuid4(),
                actor_user_id=uuid.uuid4(),
                actor_is_admin=True,
            )
        )

    assert missing.value.status_code == 404
    assert missing.value.code == "season_rules_version_not_found"


def test_rules_of_an_unknown_season_are_not_found() -> None:
    with pytest.raises(SeasonNotFoundError):
        asyncio.run(
            list_season_rules_versions(
                FakeSeasonSession(execute_results=[[]]),
                season_id=uuid.uuid4(),
                actor_user_id=uuid.uuid4(),
                actor_is_admin=True,
            )
        )


def _create(db: FakeSeasonSession, actor_id: uuid.UUID, rules_text: str | None) -> CreatedSeasonResult:
    return asyncio.run(
        create_season(
            db,
            actor_user_id=actor_id,
            name="Season One",
            selected_set_id=None,
            secondary_selected_set_id=None,
            season_start_date=date(2099, 6, 6),
            season_end_date=date(2099, 8, 31),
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
            rules_text=rules_text,
        )
    )


class _UserLookupSession(FakeSeasonSession):
    """Answers user lookups with the given users and every other query with no rows."""

    def __init__(self, users: list[User]) -> None:
        super().__init__(execute_results=[])
        self.users = users

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.executed_statements.append(statement)
        froms = statement.get_final_froms()  # type: ignore[attr-defined]
        return FakeExecuteResult(list(self.users) if User.__table__ in froms else [])


def test_creating_a_season_with_rules_saves_the_first_version_without_notifying() -> None:
    actor = _user(display_name="Commish")
    db = _UserLookupSession([actor])

    result = _create(db, actor.id, "# Rules")

    versions = [item for item in db.added if isinstance(item, SeasonRulesVersion)]
    audits = [item.action for item in db.added if isinstance(item, AuditLog)]
    assert len(versions) == 1
    assert versions[0].season_id == result.detail.season.id
    assert versions[0].rules_text == "# Rules"
    assert versions[0].created_by_user_id == actor.id
    assert audits == ["season.create", "season.rules_update"]
    assert not any(isinstance(item, Notification) for item in db.added)
    assert db.commit_count == 1
    assert result.detail.rules == SeasonRulesState(
        rules_text="# Rules",
        updated_at=versions[0].created_at,
        updated_by_name="Commish",
        id=versions[0].id,
    )


@pytest.mark.parametrize("rules_text", [None, ""])
def test_creating_a_season_without_rules_saves_no_version(rules_text: str | None) -> None:
    actor = _user()
    db = FakeSeasonSession(execute_results=[])

    result = _create(db, actor.id, rules_text)

    assert not any(isinstance(item, SeasonRulesVersion) for item in db.added)
    assert result.detail.rules is None


def _detail(season: Season, rules: SeasonRulesState | None = None) -> SeasonDetailResult:
    return SeasonDetailResult(
        season=season,
        selected_set=None,
        active_participant_count=1,
        pending_invite_count=0,
        current_user_role=SeasonParticipantRole.MEMBER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.ACTIVE,
            phase="regular_season",
            can_publish=False,
            publish_blockers=(),
            can_archive=False,
            auto_archive_due_at=None,
        ),
        rules=rules,
        can_cancel=True,
    )


def _client_as(
    user: User, *, admin: bool = False, permissions: tuple[str, ...] = ()
) -> TestClient:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,) if admin else (),
        permissions=permissions,
        user=user,
    )
    return TestClient(app)


def test_season_response_includes_the_current_rules(monkeypatch: pytest.MonkeyPatch) -> None:
    player = _user()
    season = _active_season(uuid.uuid4())
    rules = SeasonRulesState(
        rules_text="# Rules", updated_at=UPDATED_AT, updated_by_name="Commish", id=uuid.uuid4()
    )

    async def fake_get_season_detail(*args: object, **kwargs: object) -> SeasonDetailResult:
        return _detail(season, rules)

    monkeypatch.setattr(season_services, "get_season_detail", fake_get_season_detail)

    response = _client_as(player).get(f"/api/v1/seasons/{season.id}")

    assert response.status_code == 200
    body = response.json()["season"]
    assert body["rules_text"] == "# Rules"
    assert body["rules_updated_at"] == "2026-11-30T18:00:00Z"
    assert body["rules_updated_by_name"] == "Commish"
    # The version a rules save sends back (#969).
    assert body["rules_version"] == str(rules.id)


def test_season_response_without_rules_has_null_rules(monkeypatch: pytest.MonkeyPatch) -> None:
    season = _active_season(uuid.uuid4())

    async def fake_get_season_detail(*args: object, **kwargs: object) -> SeasonDetailResult:
        return _detail(season)

    monkeypatch.setattr(season_services, "get_season_detail", fake_get_season_detail)

    body = _client_as(_user()).get(f"/api/v1/seasons/{season.id}").json()["season"]

    assert (body["rules_text"], body["rules_updated_at"], body["rules_updated_by_name"]) == (
        None,
        None,
        None,
    )
    # The empty version: a missing one is refused, so "none yet" has its own value (AID-1009).
    assert body["rules_version"] == ""


# Admin, and a non-admin season commissioner holding only the required grant (#585).
@pytest.mark.parametrize(
    ("admin", "permissions"),
    [(True, ()), (False, ("season_settings.write",))],
    ids=["admin", "commissioner_with_grant"],
)
def test_put_rules_passes_the_text_and_returns_the_current_rules(
    monkeypatch: pytest.MonkeyPatch, admin: bool, permissions: tuple[str, ...]
) -> None:
    actor = _user(username="admin")
    season_id, loaded_id, saved_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_save_season_rules(*args: object, **kwargs: object) -> SeasonRulesState:
        calls.append(kwargs)
        return SeasonRulesState(
            rules_text="x" * 20_000, updated_at=UPDATED_AT, updated_by_name="admin", id=saved_id
        )

    monkeypatch.setattr(season_services, "save_season_rules", fake_save_season_rules)

    response = _client_as(actor, admin=admin, permissions=permissions).put(
        f"/api/v1/seasons/{season_id}/rules",
        json={"rules_text": "x" * 20_000, "rules_version": str(loaded_id)},
    )

    assert response.status_code == 200
    assert len(calls) == 1
    assert calls[0]["season_id"] == season_id
    assert calls[0]["actor_user_id"] == actor.id
    assert calls[0]["actor_is_admin"] is admin
    assert calls[0]["rules_text"] == "x" * 20_000
    assert calls[0]["rules_version"] == str(loaded_id)
    # The new version, for the page's next save (#969).
    assert response.json() == {
        "rules_text": "x" * 20_000,
        "rules_updated_at": "2026-11-30T18:00:00Z",
        "rules_updated_by_name": "admin",
        "rules_version": str(saved_id),
    }


def test_put_rules_answers_a_stale_save_with_409(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, object]] = []

    async def fake_save_season_rules(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)
        raise SeasonRulesStaleError()

    monkeypatch.setattr(season_services, "save_season_rules", fake_save_season_rules)

    # No version: the schema takes it, and the service refuses it.
    response = _client_as(_user(), permissions=("season_settings.write",)).put(
        f"/api/v1/seasons/{uuid.uuid4()}/rules", json={"rules_text": "Rules"}
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "season_rules_stale"
    assert calls[0]["rules_version"] is None


def test_put_rules_rejects_text_over_the_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[object] = []

    async def fake_save_season_rules(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)

    monkeypatch.setattr(season_services, "save_season_rules", fake_save_season_rules)

    response = _client_as(_user(), permissions=("season_settings.write",)).put(
        f"/api/v1/seasons/{uuid.uuid4()}/rules", json={"rules_text": "x" * 20_001}
    )

    assert response.status_code == 422
    assert calls == []


def test_put_rules_answers_another_seasons_commissioner_with_403(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_save_season_rules(*args: object, **kwargs: object) -> None:
        raise SeasonForbiddenError()

    monkeypatch.setattr(season_services, "save_season_rules", fake_save_season_rules)

    response = _client_as(_user(), permissions=("season_settings.write",)).put(
        f"/api/v1/seasons/{uuid.uuid4()}/rules", json={"rules_text": "Rules"}
    )

    assert response.status_code == 403


def test_put_rules_requires_settings_write_permission(monkeypatch: pytest.MonkeyPatch) -> None:
    # A season's commissioner whose global commissioner role was removed (#585).
    calls: list[object] = []

    async def fake_save_season_rules(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)

    monkeypatch.setattr(season_services, "save_season_rules", fake_save_season_rules)

    response = _client_as(_user(username="commish")).put(
        f"/api/v1/seasons/{uuid.uuid4()}/rules", json={"rules_text": "Rules"}
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"
    assert calls == []


def test_rules_version_routes_return_the_list_and_one_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    season_id, version_id = uuid.uuid4(), uuid.uuid4()
    summary = SeasonRulesVersionResult(id=version_id, created_at=UPDATED_AT, created_by_name="Commish")

    async def fake_list(*args: object, **kwargs: object) -> list[SeasonRulesVersionResult]:
        assert kwargs["season_id"] == season_id
        return [summary]

    async def fake_get(*args: object, **kwargs: object) -> SeasonRulesVersionResult:
        assert kwargs["version_id"] == version_id
        return SeasonRulesVersionResult(
            id=version_id, created_at=UPDATED_AT, created_by_name="Commish", rules_text="Old"
        )

    monkeypatch.setattr(season_services, "list_season_rules_versions", fake_list)
    monkeypatch.setattr(season_services, "get_season_rules_version", fake_get)
    client = _client_as(_user())

    listed = client.get(f"/api/v1/seasons/{season_id}/rules/versions")
    read = client.get(f"/api/v1/seasons/{season_id}/rules/versions/{version_id}")

    assert listed.status_code == 200
    assert listed.json() == {
        "items": [
            {
                "id": str(version_id),
                "created_at": "2026-11-30T18:00:00Z",
                "created_by_name": "Commish",
            }
        ]
    }
    assert read.status_code == 200
    assert read.json() == {
        "id": str(version_id),
        "created_at": "2026-11-30T18:00:00Z",
        "created_by_name": "Commish",
        "rules_text": "Old",
    }


def test_copy_sources_route_is_not_taken_for_a_season_id(monkeypatch: pytest.MonkeyPatch) -> None:
    commissioner = _user()
    source_id, excluded_id = uuid.uuid4(), uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_copy_sources(*args: object, **kwargs: object) -> list[SeasonRulesCopySourceResult]:
        calls.append(kwargs)
        return [
            SeasonRulesCopySourceResult(
                season_id=source_id, season_name="Season 3", rules_updated_at=UPDATED_AT
            )
        ]

    monkeypatch.setattr(season_services, "list_season_rules_copy_sources", fake_copy_sources)

    response = _client_as(commissioner).get(
        f"/api/v1/seasons/rules/copy-sources?exclude_season_id={excluded_id}"
    )

    assert response.status_code == 200
    assert calls[0]["actor_user_id"] == commissioner.id
    assert calls[0]["actor_is_admin"] is False
    assert calls[0]["exclude_season_id"] == excluded_id
    assert response.json() == {
        "items": [{"id": str(source_id), "name": "Season 3", "updated_at": "2026-11-30T18:00:00Z"}]
    }


def test_season_create_passes_optional_rules_text(monkeypatch: pytest.MonkeyPatch) -> None:
    season = _active_season(uuid.uuid4())
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append(kwargs)
        return CreatedSeasonResult(detail=_detail(season))

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    client = _client_as(_user(), permissions=("season_settings.write",))

    with_rules = client.post("/api/v1/seasons", json={"name": "S", "rules_text": "# Rules"})
    without_rules = client.post("/api/v1/seasons", json={"name": "T"})
    too_long = client.post("/api/v1/seasons", json={"name": "U", "rules_text": "x" * 20_001})

    assert with_rules.status_code == 201
    assert without_rules.status_code == 201
    assert too_long.status_code == 422
    assert [call["rules_text"] for call in calls] == ["# Rules", None]
