from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Insert, Select
from sqlalchemy.dialects import postgresql
from sqlalchemy.engine import Dialect

from app.modules.auth.models import UserSession
from app.modules.sandbox.models import SandboxClock
from tests.support.db_fakes import FakeExecuteResult

POSTGRESQL_DIALECT: Dialect = postgresql.dialect()  # type: ignore[no-untyped-call]


class FakeClockResult(FakeExecuteResult):
    def scalar_one_or_none(self) -> object | None:
        values = self.all()
        return values[0] if values else None


class FakeClockDb:
    """Keeps the sandbox clock row and answers the session query like the real tables."""

    def __init__(
        self,
        *,
        offset_seconds: int | None = None,
        sessions: list[UserSession] | None = None,
    ) -> None:
        self.offset_seconds = offset_seconds
        self.sessions = sessions or []
        self.executed: list[Any] = []
        self.added: list[object] = []
        self.commit_count = 0
        # Ordered "execute <sql>", "add <type>" and "commit" steps, to check one transaction.
        self.events: list[str] = []
        self.expires_at_on_commit: list[datetime] = []

    def add(self, value: object) -> None:
        self.added.append(value)
        self.events.append(f"add {type(value).__name__}")

    async def execute(self, statement: Any) -> FakeClockResult:
        self.executed.append(statement)
        self.events.append(
            "execute " + " ".join(str(statement.compile(dialect=POSTGRESQL_DIALECT)).split())
        )
        if isinstance(statement, Insert):
            params = statement.compile(dialect=POSTGRESQL_DIALECT).params
            self.offset_seconds = params["offset_seconds"]
        if isinstance(statement, Select):
            entity = statement.column_descriptions[0]["entity"]
            if entity is SandboxClock:
                stored: list[object] = [] if self.offset_seconds is None else [self.offset_seconds]
                return FakeClockResult(stored)
            if entity is UserSession:
                return FakeClockResult(list(self.sessions))
        return FakeClockResult([])

    async def flush(self) -> None:
        pass

    async def commit(self) -> None:
        self.commit_count += 1
        self.events.append("commit")
        self.expires_at_on_commit = [session.expires_at for session in self.sessions]

    def compiled_sql(self) -> list[str]:
        return [
            " ".join(str(statement.compile(dialect=POSTGRESQL_DIALECT)).split())
            for statement in self.executed
        ]
