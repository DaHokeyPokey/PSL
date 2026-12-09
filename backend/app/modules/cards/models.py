from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy import (
    Enum as SqlEnum,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.modules.cards.enums import CardFinish


class ScryfallSyncRunStatus(StrEnum):
    PENDING = "pending"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


def _enum_values(enum_cls: type[StrEnum]) -> list[str]:
    return [member.value for member in enum_cls]


class ScryfallSet(Base):
    __tablename__ = "scryfall_sets"
    __table_args__ = (
        UniqueConstraint("scryfall_id", name="scryfall_sets_scryfall_id_uq"),
        UniqueConstraint("code", name="scryfall_sets_code_uq"),
        CheckConstraint(
            "card_count IS NULL OR card_count >= 0",
            name="scryfall_sets_card_count_ck",
        ),
        Index("scryfall_sets_name_idx", "name"),
        Index("scryfall_sets_allowed_released_idx", "is_allowed_for_beta", "released_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    scryfall_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    code: Mapped[str] = mapped_column(String(16), nullable=False)
    mtgo_code: Mapped[str | None] = mapped_column(String(16), nullable=True)
    arena_code: Mapped[str | None] = mapped_column(String(16), nullable=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    set_type: Mapped[str] = mapped_column(String(64), nullable=False)
    released_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    card_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    digital: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    icon_svg_uri: Mapped[str | None] = mapped_column(Text, nullable=True)
    scryfall_uri: Mapped[str | None] = mapped_column(Text, nullable=True)
    search_uri: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The top of the set's Scryfall parent_set_code chain; null until the card sync fills it.
    group_code: Mapped[str | None] = mapped_column(String(16), nullable=True)
    group_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_allowed_for_beta: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )
    imported_at: Mapped[datetime] = mapped_column(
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


class CardPrinting(Base):
    __tablename__ = "card_printings"
    __table_args__ = (
        UniqueConstraint("scryfall_id", name="card_printings_scryfall_id_uq"),
        Index("card_printings_oracle_id_idx", "oracle_id"),
        Index("card_printings_set_id_idx", "set_id"),
        Index("card_printings_search_name_idx", "search_name"),
        Index("card_printings_set_collector_idx", "set_id", "collector_number"),
        Index("card_printings_allowed_search_idx", "is_allowed_for_beta", "search_name"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    scryfall_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    oracle_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    set_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("scryfall_sets.id"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    search_name: Mapped[str] = mapped_column(String(255), nullable=False)
    lang: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="en",
        server_default="en",
    )
    collector_number: Mapped[str] = mapped_column(String(32), nullable=False)
    rarity: Mapped[str | None] = mapped_column(String(32), nullable=True)
    mana_cost: Mapped[str | None] = mapped_column(String(120), nullable=True)
    cmc: Mapped[Decimal | None] = mapped_column(Numeric, nullable=True)
    type_line: Mapped[str | None] = mapped_column(Text, nullable=True)
    oracle_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    power: Mapped[str | None] = mapped_column(String(32), nullable=True)
    toughness: Mapped[str | None] = mapped_column(String(32), nullable=True)
    colors: Mapped[list[str]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'[]'::jsonb"),
    )
    color_identity: Mapped[list[str]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'[]'::jsonb"),
    )
    keywords: Mapped[list[str]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'[]'::jsonb"),
    )
    layout: Mapped[str | None] = mapped_column(String(64), nullable=True)
    image_uris: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    legalities: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    games: Mapped[list[str]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'[]'::jsonb"),
    )
    finishes: Mapped[list[str]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'[]'::jsonb"),
    )
    digital: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    oversized: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    promo: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    is_allowed_for_beta: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )
    # Scryfall's own price per finish and currency as of the last card sync; null means it has none.
    price_usd: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    price_usd_foil: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    price_usd_etched: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    price_eur: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    price_eur_foil: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    price_eur_etched: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    scryfall_updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    imported_at: Mapped[datetime] = mapped_column(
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


class ScryfallSyncRun(Base):
    __tablename__ = "scryfall_sync_runs"
    __table_args__ = (
        CheckConstraint("sets_seen_count >= 0", name="scryfall_sync_runs_sets_seen_count_ck"),
        CheckConstraint(
            "sets_upserted_count >= 0",
            name="scryfall_sync_runs_sets_upserted_count_ck",
        ),
        CheckConstraint("sets_failed_count >= 0", name="scryfall_sync_runs_sets_failed_count_ck"),
        CheckConstraint("cards_seen_count >= 0", name="scryfall_sync_runs_cards_seen_count_ck"),
        CheckConstraint(
            "cards_upserted_count >= 0",
            name="scryfall_sync_runs_cards_upserted_count_ck",
        ),
        CheckConstraint("cards_failed_count >= 0", name="scryfall_sync_runs_cards_failed_count_ck"),
        Index("scryfall_sync_runs_status_idx", "status"),
        Index("scryfall_sync_runs_started_at_idx", "started_at"),
        Index("scryfall_sync_runs_started_by_idx", "started_by_user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    status: Mapped[ScryfallSyncRunStatus] = mapped_column(
        SqlEnum(
            ScryfallSyncRunStatus,
            name="sync_run_status",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=ScryfallSyncRunStatus.PENDING,
        server_default=ScryfallSyncRunStatus.PENDING.value,
    )
    started_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    sets_seen_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    sets_upserted_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    sets_failed_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    cards_seen_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    cards_upserted_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    cards_failed_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    safe_error_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    metadata_json: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )


__all__ = [
    "CardFinish",
    "CardPrinting",
    "ScryfallSet",
    "ScryfallSyncRun",
    "ScryfallSyncRunStatus",
]
