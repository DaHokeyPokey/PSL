from __future__ import annotations

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy import Enum as SqlEnum
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.modules.cards.models import CardFinish


def _enum_values(enum_cls: type[StrEnum]) -> list[str]:
    return [member.value for member in enum_cls]


class LeagueCardPoolEntry(Base):
    __tablename__ = "league_card_pool_entries"
    __table_args__ = (
        UniqueConstraint(
            "league_id",
            "user_id",
            "card_printing_id",
            "finish",
            name="league_card_pool_entries_scope_card_finish_uq",
        ),
        CheckConstraint("quantity >= 0", name="league_card_pool_entries_quantity_ck"),
        Index("league_card_pool_entries_league_user_idx", "league_id", "user_id"),
        Index("league_card_pool_entries_card_printing_id_idx", "card_printing_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    league_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("leagues.id"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    card_printing_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("card_printings.id"),
        nullable=False,
    )
    finish: Mapped[CardFinish] = mapped_column(
        SqlEnum(CardFinish, name="card_finish", values_callable=_enum_values),
        nullable=False,
        default=CardFinish.NONFOIL,
        server_default=CardFinish.NONFOIL.value,
    )
    quantity: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )


__all__ = ["LeagueCardPoolEntry"]
