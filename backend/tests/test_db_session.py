from __future__ import annotations

from typing import Any, cast

import pytest

from app.core.config import Settings
from app.db import session as db_session


@pytest.fixture(autouse=True)
def clear_db_session_caches() -> None:
    db_session.get_engine.cache_clear()
    db_session.get_sessionmaker.cache_clear()


class FakeCursor:
    def __init__(self) -> None:
        self.executed: list[str] = []
        self.closed = False

    def execute(self, statement: str) -> None:
        self.executed.append(statement)

    def close(self) -> None:
        self.closed = True


class FakeDbapiConnection:
    def __init__(self) -> None:
        self.cursor_instance = FakeCursor()

    def cursor(self) -> FakeCursor:
        return self.cursor_instance


class FakeEngine:
    def __init__(self) -> None:
        self.sync_engine = object()


def test_get_engine_sets_schema_search_path_on_pool_checkout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_engine = FakeEngine()
    registered_listeners: dict[str, Any] = {}

    def fake_create_async_engine(*args: Any, **kwargs: Any) -> FakeEngine:
        return fake_engine

    def fake_listens_for(target: object, event_name: str) -> Any:
        assert target is fake_engine.sync_engine

        def register(listener: Any) -> Any:
            registered_listeners[event_name] = listener
            return listener

        return register

    monkeypatch.setattr(
        db_session,
        "get_settings",
        lambda: Settings(
            database_url="postgresql+asyncpg://user:pass@localhost/dev_db",
            database_schema="psl",
        ),
    )
    monkeypatch.setattr(db_session, "create_async_engine", fake_create_async_engine)
    monkeypatch.setattr(db_session.event, "listens_for", fake_listens_for)  # type: ignore[attr-defined]

    engine = db_session.get_engine()

    assert engine is cast(Any, fake_engine)
    checkout_listener = registered_listeners["checkout"]
    connection = FakeDbapiConnection()

    checkout_listener(connection, object(), object())

    assert connection.cursor_instance.executed == ['SET search_path TO "psl"']
    assert connection.cursor_instance.closed is True
