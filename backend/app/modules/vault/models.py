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
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy import Enum as SqlEnum
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.modules.cards.enums import CardFinish


def _enum_values(enum_cls: type[StrEnum]) -> list[str]:
    return [member.value for member in enum_cls]


class SeasonCardPoolEntry(Base):
    __tablename__ = "season_card_pool_entries"
    __table_args__ = (
        UniqueConstraint(
            "season_id",
            "user_id",
            "card_printing_id",
            "finish",
            name="season_card_pool_entries_scope_card_finish_uq",
        ),
        CheckConstraint("quantity >= 0", name="season_card_pool_entries_quantity_ck"),
        Index("season_card_pool_entries_season_user_idx", "season_id", "user_id"),
        Index("season_card_pool_entries_card_printing_id_idx", "card_printing_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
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


class SeasonCardPoolWeeklyIntakeEntry(Base):
    __tablename__ = "season_card_pool_weekly_intake_entries"
    __table_args__ = (
        CheckConstraint("week_number >= 1", name="season_card_pool_weekly_intake_entries_week_ck"),
        CheckConstraint(
            "quantity_delta <> 0",
            name="season_card_pool_weekly_intake_entries_quantity_delta_ck",
        ),
        CheckConstraint(
            "entry_type in ('player_add', 'commissioner_adjustment')",
            name="season_card_pool_weekly_intake_entries_type_ck",
        ),
        Index(
            "season_card_pool_weekly_intake_entries_season_user_week_idx",
            "season_id",
            "user_id",
            "week_number",
        ),
        Index(
            "season_card_pool_weekly_intake_entries_card_printing_id_idx",
            "card_printing_id",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    week_number: Mapped[int] = mapped_column(Integer, nullable=False)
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
    quantity_delta: Mapped[int] = mapped_column(Integer, nullable=False)
    entry_type: Mapped[str] = mapped_column(String(length=32), nullable=False)
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class SeasonWeeklyAddReopening(Base):
    """A locked Weekly Add week a commissioner opened again for one player (#871). Closing it
    deletes the row; the audit log keeps both events."""

    __tablename__ = "season_weekly_add_reopenings"
    __table_args__ = (
        UniqueConstraint(
            "season_id",
            "user_id",
            "week_number",
            name="season_weekly_add_reopenings_season_user_week_uq",
        ),
        CheckConstraint("week_number >= 1", name="season_weekly_add_reopenings_week_ck"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    week_number: Mapped[int] = mapped_column(Integer, nullable=False)
    reopened_by_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    reopened_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class ProfileVaultEntry(Base):
    __tablename__ = "profile_vault_entries"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "card_printing_id",
            "finish",
            name="profile_vault_entries_user_card_finish_uq",
        ),
        CheckConstraint("personal_quantity >= 0", name="profile_vault_entries_personal_qty_ck"),
        CheckConstraint(
            "season_floor_quantity >= 0",
            name="profile_vault_entries_season_floor_qty_ck",
        ),
        Index("profile_vault_entries_user_idx", "user_id"),
        Index("profile_vault_entries_card_printing_id_idx", "card_printing_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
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
    # One row per printing and finish (#577); decks still count a printing over every finish.
    finish: Mapped[CardFinish] = mapped_column(
        SqlEnum(CardFinish, name="card_finish", values_callable=_enum_values),
        nullable=False,
        default=CardFinish.NONFOIL,
        server_default=CardFinish.NONFOIL.value,
    )
    personal_quantity: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    season_floor_quantity: Mapped[int] = mapped_column(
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


__all__ = [
    "ProfileVaultEntry",
    "SeasonCardPoolEntry",
    "SeasonCardPoolWeeklyIntakeEntry",
    "SeasonWeeklyAddReopening",
]
