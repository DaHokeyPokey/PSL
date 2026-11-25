from __future__ import annotations

from datetime import datetime

from sqlalchemy import BigInteger, DateTime, SmallInteger
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class SandboxBase(DeclarativeBase):
    """Kept apart from app.db.base.Base so sandbox tables stay out of Alembic and migrations."""


class SandboxClock(SandboxBase):
    __tablename__ = "sandbox_clock"

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True, autoincrement=False)
    offset_seconds: Mapped[int] = mapped_column(BigInteger, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


def include_in_alembic_autogenerate(name: str | None, type_: str, parent_names: object) -> bool:
    """Alembic include_name hook: autogenerate never proposes changes to sandbox tables."""
    return not (type_ == "table" and name in SandboxBase.metadata.tables)
