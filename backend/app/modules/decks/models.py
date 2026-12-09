from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import expression, func

from app.db.base import Base


class ProfileDeck(Base):
    __tablename__ = "profile_decks"
    __table_args__ = (
        UniqueConstraint("user_id", "name", name="profile_decks_user_name_uq"),
        # A deck has a size target; a Collection (#283) has none. IS NOT NULL, because a check
        # whose answer is NULL passes.
        CheckConstraint(
            "(is_collection AND minimum_legal_card_count IS NULL) "
            "OR (NOT is_collection AND minimum_legal_card_count IS NOT NULL "
            "AND minimum_legal_card_count > 0)",
            name="profile_decks_minimum_legal_card_count_ck",
        ),
        CheckConstraint("sort_order >= 0", name="profile_decks_sort_order_ck"),
        Index("profile_decks_user_sort_order_idx", "user_id", "sort_order"),
        Index("profile_decks_user_id_idx", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    minimum_legal_card_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # A Collection (#283): its cards are the owner's Vault cards from its sets, read on every read.
    is_collection: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=expression.false()
    )
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # The cover a player chose from the deck's cards (#467); null shows the default cover.
    cover_card_printing_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("card_printings.id", ondelete="SET NULL"),
        nullable=True,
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


class ProfileDeckCollectionSet(Base):
    """A set a Collection (#283) holds the owner's Vault cards from; fixed at creation."""

    __tablename__ = "profile_deck_collection_sets"

    profile_deck_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("profile_decks.id", ondelete="CASCADE"),
        primary_key=True,
    )
    set_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("scryfall_sets.id"),
        primary_key=True,
    )


class ProfileDeckCard(Base):
    __tablename__ = "profile_deck_cards"
    __table_args__ = (
        Index("profile_deck_cards_deck_id_idx", "profile_deck_id"),
        Index("profile_deck_cards_card_printing_id_idx", "card_printing_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    profile_deck_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("profile_decks.id", ondelete="CASCADE"),
        nullable=False,
    )
    card_printing_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("card_printings.id"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class SeasonDeck(Base):
    __tablename__ = "season_decks"
    __table_args__ = (
        UniqueConstraint("season_id", "user_id", "name", name="season_decks_scope_name_uq"),
        CheckConstraint("sort_order >= 0", name="season_decks_sort_order_ck"),
        Index("season_decks_season_id_idx", "season_id"),
        Index("season_decks_user_id_idx", "user_id"),
        Index("season_decks_season_user_sort_order_idx", "season_id", "user_id", "sort_order"),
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
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # The cover a player chose from the deck's cards (#467); null shows the default cover.
    cover_card_printing_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("card_printings.id", ondelete="SET NULL"),
        nullable=True,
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


class SeasonDeckCard(Base):
    __tablename__ = "season_deck_cards"
    __table_args__ = (
        Index("season_deck_cards_deck_id_idx", "season_deck_id"),
        Index("season_deck_cards_card_printing_id_idx", "card_printing_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_deck_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_decks.id", ondelete="CASCADE"),
        nullable=False,
    )
    card_printing_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("card_printings.id"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


__all__ = [
    "ProfileDeck",
    "ProfileDeckCard",
    "ProfileDeckCollectionSet",
    "SeasonDeck",
    "SeasonDeckCard",
]
