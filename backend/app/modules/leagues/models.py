from __future__ import annotations

import uuid
from datetime import date, datetime
from enum import StrEnum

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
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


class WeekDay(StrEnum):
    SUNDAY = "sunday"
    MONDAY = "monday"
    TUESDAY = "tuesday"
    WEDNESDAY = "wednesday"
    THURSDAY = "thursday"
    FRIDAY = "friday"
    SATURDAY = "saturday"


class LeagueStatus(StrEnum):
    DRAFT = "draft"
    ACTIVE = "active"
    COMPLETED = "completed"
    ARCHIVED = "archived"


class LeagueVisibility(StrEnum):
    PUBLIC = "public"
    UNLISTED = "unlisted"
    PRIVATE = "private"


class LeagueMembershipRole(StrEnum):
    MEMBER = "member"
    COMMISSIONER = "commissioner"


class LeagueMembershipStatus(StrEnum):
    ACTIVE = "active"
    REMOVED = "removed"
    BANNED = "banned"


class LeagueInviteStatus(StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    DECLINED = "declined"
    CANCELED = "canceled"
    EXPIRED = "expired"


class NotificationType(StrEnum):
    LEAGUE_INVITE = "league_invite"
    INVITE_DECLINED = "invite_declined"
    INVITE_CAPACITY_FAILED = "invite_capacity_failed"
    MATCH_DISPUTE = "match_dispute"
    RESULT_REMINDER = "result_reminder"
    SYSTEM = "system"


class NotificationStatus(StrEnum):
    UNREAD = "unread"
    READ = "read"
    ARCHIVED = "archived"


def _enum_values(enum_cls: type[StrEnum]) -> list[str]:
    return [member.value for member in enum_cls]


class League(Base):
    __tablename__ = "leagues"
    __table_args__ = (
        UniqueConstraint("slug", name="leagues_slug_uq"),
        CheckConstraint(
            "season_end_date >= season_start_date",
            name="leagues_season_dates_ck",
        ),
        CheckConstraint(
            "playoff_start_date IS NULL OR playoff_end_date IS NULL "
            "OR playoff_end_date >= playoff_start_date",
            name="leagues_playoff_dates_ck",
        ),
        CheckConstraint("playoff_slots IN (2, 4, 8, 16)", name="leagues_playoff_slots_ck"),
        CheckConstraint("league_size_limit > 0", name="leagues_league_size_limit_ck"),
        CheckConstraint("deck_minimum_size > 0", name="leagues_deck_minimum_size_ck"),
        CheckConstraint(
            "max_copies_per_card IS NULL OR max_copies_per_card > 0",
            name="leagues_max_copies_per_card_ck",
        ),
        Index("leagues_name_idx", "name"),
        Index("leagues_status_idx", "status"),
        Index("leagues_visibility_idx", "visibility"),
        Index("leagues_created_by_user_id_idx", "created_by_user_id"),
        Index("leagues_selected_set_id_idx", "selected_set_id"),
        Index("leagues_season_start_date_idx", "season_start_date"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    slug: Mapped[str | None] = mapped_column(String(180), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[LeagueStatus] = mapped_column(
        SqlEnum(LeagueStatus, name="league_status", values_callable=_enum_values),
        nullable=False,
        default=LeagueStatus.DRAFT,
        server_default=LeagueStatus.DRAFT.value,
    )
    visibility: Mapped[LeagueVisibility] = mapped_column(
        SqlEnum(LeagueVisibility, name="league_visibility", values_callable=_enum_values),
        nullable=False,
        default=LeagueVisibility.PRIVATE,
        server_default=LeagueVisibility.PRIVATE.value,
    )
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    selected_set_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("scryfall_sets.id"),
        nullable=False,
    )
    season_start_date: Mapped[date] = mapped_column(Date, nullable=False)
    week_start_day: Mapped[WeekDay] = mapped_column(
        SqlEnum(WeekDay, name="week_day", values_callable=_enum_values),
        nullable=False,
        default=WeekDay.SATURDAY,
        server_default=WeekDay.SATURDAY.value,
    )
    season_end_date: Mapped[date] = mapped_column(Date, nullable=False)
    playoff_start_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    playoff_end_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    playoff_slots: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=4,
        server_default=text("4"),
    )
    league_size_limit: Mapped[int] = mapped_column(Integer, nullable=False)
    deck_minimum_size: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=40,
        server_default=text("40"),
    )
    max_copies_per_card: Mapped[int | None] = mapped_column(Integer, nullable=True)
    regular_season_finalized_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    regular_season_finalized_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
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
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LeagueMembership(Base):
    __tablename__ = "league_memberships"
    __table_args__ = (
        UniqueConstraint("league_id", "user_id", name="league_memberships_league_user_uq"),
        Index("league_memberships_league_id_idx", "league_id"),
        Index("league_memberships_user_id_idx", "user_id"),
        Index("league_memberships_role_status_idx", "league_id", "role", "status"),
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
    role: Mapped[LeagueMembershipRole] = mapped_column(
        SqlEnum(
            LeagueMembershipRole,
            name="league_membership_role",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=LeagueMembershipRole.MEMBER,
        server_default=LeagueMembershipRole.MEMBER.value,
    )
    status: Mapped[LeagueMembershipStatus] = mapped_column(
        SqlEnum(
            LeagueMembershipStatus,
            name="league_membership_status",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=LeagueMembershipStatus.ACTIVE,
        server_default=LeagueMembershipStatus.ACTIVE.value,
    )
    joined_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    removed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )


class LeagueInvite(Base):
    __tablename__ = "league_invites"
    __table_args__ = (
        UniqueConstraint("token_hash", name="league_invites_token_hash_uq"),
        Index("league_invites_league_status_idx", "league_id", "status"),
        Index("league_invites_invitee_status_idx", "invitee_user_id", "status"),
        Index("league_invites_expires_at_idx", "expires_at"),
        Index(
            "league_invites_pending_league_invitee_uq",
            "league_id",
            "invitee_user_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    league_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("leagues.id"),
        nullable=False,
    )
    invitee_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    invited_by_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    token_hash: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[LeagueInviteStatus] = mapped_column(
        SqlEnum(
            LeagueInviteStatus,
            name="league_invite_status",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=LeagueInviteStatus.PENDING,
        server_default=LeagueInviteStatus.PENDING.value,
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    sent_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    resent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    declined_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    canceled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    canceled_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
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


class Notification(Base):
    __tablename__ = "notifications"
    __table_args__ = (
        Index("notifications_user_status_created_idx", "user_id", "status", "created_at"),
        Index("notifications_league_id_idx", "league_id"),
        Index("notifications_actor_user_id_idx", "actor_user_id"),
        Index("notifications_resource_idx", "resource_type", "resource_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    league_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("leagues.id"),
        nullable=True,
    )
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    type: Mapped[NotificationType] = mapped_column(
        SqlEnum(NotificationType, name="notification_type", values_callable=_enum_values),
        nullable=False,
    )
    status: Mapped[NotificationStatus] = mapped_column(
        SqlEnum(NotificationStatus, name="notification_status", values_callable=_enum_values),
        nullable=False,
        default=NotificationStatus.UNREAD,
        server_default=NotificationStatus.UNREAD.value,
    )
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    resource_type: Mapped[str | None] = mapped_column(String(120), nullable=True)
    resource_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    metadata_json: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


__all__ = [
    "League",
    "LeagueInvite",
    "LeagueInviteStatus",
    "LeagueMembership",
    "LeagueMembershipRole",
    "LeagueMembershipStatus",
    "LeagueStatus",
    "LeagueVisibility",
    "Notification",
    "NotificationStatus",
    "NotificationType",
    "WeekDay",
]
