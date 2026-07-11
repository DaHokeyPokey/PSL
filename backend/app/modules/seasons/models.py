from __future__ import annotations

import uuid
from datetime import date, datetime
from enum import StrEnum

from sqlalchemy import (
    Boolean,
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
from sqlalchemy import Enum as SqlEnum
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


class SeasonStatus(StrEnum):
    DRAFT = "draft"
    SCHEDULED = "scheduled"
    ACTIVE = "active"
    COMPLETED = "completed"
    ARCHIVED = "archived"


class SeasonParticipantRole(StrEnum):
    MEMBER = "member"
    COMMISSIONER = "commissioner"


class SeasonParticipantStatus(StrEnum):
    ACTIVE = "active"
    REMOVED = "removed"
    BANNED = "banned"


class SeasonInviteStatus(StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    DECLINED = "declined"
    CANCELED = "canceled"
    EXPIRED = "expired"


class SeasonScheduleStatus(StrEnum):
    DRAFT = "draft"
    PUBLISHED = "published"
    REPLACED = "replaced"


class SeasonScheduleKind(StrEnum):
    REGULAR_SEASON = "regular_season"
    PLAYOFF = "playoff"


class SeasonMatchStatus(StrEnum):
    SCHEDULED = "scheduled"
    COMPLETED = "completed"
    CANCELLED = "cancelled"
    FORFEIT = "forfeit"


class SeasonMatchResultStatus(StrEnum):
    PENDING = "pending"
    DISPUTED = "disputed"
    CONFIRMED = "confirmed"
    FORFEIT = "forfeit"
    CANCELLED = "cancelled"


class SeasonPlayoffBracketStatus(StrEnum):
    DRAFT = "draft"
    PUBLISHED = "published"
    FINALIZED = "finalized"


class NotificationType(StrEnum):
    SEASON_INVITE = "season_invite"
    INVITE_DECLINED = "invite_declined"
    INVITE_CAPACITY_FAILED = "invite_capacity_failed"
    MATCH_DISPUTE = "match_dispute"
    RESULT_REMINDER = "result_reminder"
    SYSTEM = "system"


class NotificationStatus(StrEnum):
    UNREAD = "unread"
    READ = "read"
    ARCHIVED = "archived"


class SeasonFormulaKey(StrEnum):
    TOTAL_POINTS = "total_points"
    CARD_COMPLIANCE = "card_compliance"
    PACKS = "packs"


def _enum_values(enum_cls: type[StrEnum]) -> list[str]:
    return [member.value for member in enum_cls]


class Season(Base):
    __tablename__ = "seasons"
    __table_args__ = (
        UniqueConstraint("slug", name="seasons_slug_uq"),
        CheckConstraint(
            "season_start_date IS NULL OR season_end_date IS NULL "
            "OR season_end_date >= season_start_date",
            name="seasons_season_dates_ck",
        ),
        CheckConstraint(
            "playoff_start_date IS NULL OR playoff_end_date IS NULL "
            "OR playoff_end_date >= playoff_start_date",
            name="seasons_playoff_dates_ck",
        ),
        CheckConstraint("playoff_slots IN (2, 4, 6, 8)", name="seasons_playoff_slots_ck"),
        CheckConstraint("participant_limit > 0", name="seasons_participant_limit_ck"),
        CheckConstraint("deck_minimum_size > 0", name="seasons_deck_minimum_size_ck"),
        CheckConstraint("initial_pack_count >= 0", name="seasons_initial_pack_count_ck"),
        CheckConstraint("season_pack_count >= 0", name="seasons_season_pack_count_ck"),
        CheckConstraint(
            "secondary_season_pack_count >= 0",
            name="seasons_secondary_season_pack_count_ck",
        ),
        CheckConstraint(
            "initial_pack_count <= season_pack_count",
            name="seasons_pack_counts_ck",
        ),
        CheckConstraint(
            "secondary_selected_set_id IS NOT NULL OR secondary_season_pack_count = 0",
            name="seasons_secondary_pack_requires_set_ck",
        ),
        CheckConstraint(
            "max_copies_per_card IS NULL OR max_copies_per_card > 0",
            name="seasons_max_copies_per_card_ck",
        ),
        Index("seasons_name_idx", "name"),
        Index("seasons_status_idx", "status"),
        Index("seasons_created_by_user_id_idx", "created_by_user_id"),
        Index("seasons_selected_set_id_idx", "selected_set_id"),
        Index("seasons_secondary_selected_set_id_idx", "secondary_selected_set_id"),
        Index("seasons_season_start_date_idx", "season_start_date"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    slug: Mapped[str | None] = mapped_column(String(180), nullable=True)
    status: Mapped[SeasonStatus] = mapped_column(
        SqlEnum(SeasonStatus, name="season_status", values_callable=_enum_values),
        nullable=False,
        default=SeasonStatus.DRAFT,
        server_default=SeasonStatus.DRAFT.value,
    )
    is_hidden_import: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    selected_set_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("scryfall_sets.id"),
        nullable=True,
    )
    secondary_selected_set_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("scryfall_sets.id"),
        nullable=True,
    )
    season_start_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    week_start_day: Mapped[WeekDay] = mapped_column(
        SqlEnum(WeekDay, name="week_day", values_callable=_enum_values),
        nullable=False,
        default=WeekDay.SATURDAY,
        server_default=WeekDay.SATURDAY.value,
    )
    business_timezone: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        default="America/New_York",
        server_default="America/New_York",
    )
    season_end_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    playoff_start_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    playoff_end_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    playoff_slots: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=4,
        server_default=text("4"),
    )
    participant_limit: Mapped[int] = mapped_column(Integer, nullable=False)
    include_commissioner_as_member: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )
    deck_minimum_size: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=40,
        server_default=text("40"),
    )
    initial_pack_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=6,
        server_default=text("6"),
    )
    season_pack_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=15,
        server_default=text("15"),
    )
    secondary_season_pack_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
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
    playoffs_finalized_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    playoffs_finalized_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    published_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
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
    archived_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )


class SeasonAdditionalSet(Base):
    __tablename__ = "season_additional_sets"
    __table_args__ = (
        UniqueConstraint(
            "season_id",
            "set_id",
            name="season_additional_sets_season_set_uq",
        ),
        UniqueConstraint(
            "season_id",
            "position",
            name="season_additional_sets_season_position_uq",
        ),
        CheckConstraint("position >= 0", name="season_additional_sets_position_ck"),
        Index("season_additional_sets_season_id_idx", "season_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id", ondelete="CASCADE"),
        nullable=False,
    )
    set_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("scryfall_sets.id"),
        nullable=False,
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)


class SeasonParticipant(Base):
    __tablename__ = "season_participants"
    __table_args__ = (
        UniqueConstraint("season_id", "user_id", name="season_participants_season_user_uq"),
        Index("season_participants_season_id_idx", "season_id"),
        Index("season_participants_user_id_idx", "user_id"),
        Index("season_participants_role_status_idx", "season_id", "role", "status"),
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
    role: Mapped[SeasonParticipantRole] = mapped_column(
        SqlEnum(
            SeasonParticipantRole,
            name="season_participant_role",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=SeasonParticipantRole.MEMBER,
        server_default=SeasonParticipantRole.MEMBER.value,
    )
    status: Mapped[SeasonParticipantStatus] = mapped_column(
        SqlEnum(
            SeasonParticipantStatus,
            name="season_participant_status",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=SeasonParticipantStatus.ACTIVE,
        server_default=SeasonParticipantStatus.ACTIVE.value,
    )
    joined_via: Mapped[str] = mapped_column(
        String(40),
        nullable=False,
        default="commissioner_action",
        server_default="commissioner_action",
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


class SeasonImport(Base):
    __tablename__ = "season_imports"
    __table_args__ = (
        UniqueConstraint("season_id", name="season_imports_season_id_uq"),
        UniqueConstraint("source_digest", name="season_imports_source_digest_uq"),
        CheckConstraint(
            "status IN ('awaiting_pools', 'ready', 'finalized')",
            name="season_imports_status_ck",
        ),
        CheckConstraint(
            "additional_pack_count >= 0",
            name="season_imports_additional_pack_count_ck",
        ),
        CheckConstraint(
            "card_pool_as_of_week >= 1",
            name="season_imports_card_pool_week_ck",
        ),
        CheckConstraint(
            "(status = 'finalized' AND finalized_at IS NOT NULL "
            "AND finalized_by_user_id IS NOT NULL) OR "
            "(status <> 'finalized' AND finalized_at IS NULL "
            "AND finalized_by_user_id IS NULL)",
            name="season_imports_finalization_ck",
        ),
        Index("season_imports_status_idx", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id", ondelete="CASCADE"),
        nullable=False,
    )
    source_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(
        String(24),
        nullable=False,
        default="awaiting_pools",
        server_default="awaiting_pools",
    )
    additional_pack_count: Mapped[int] = mapped_column(Integer, nullable=False)
    card_pool_as_of_week: Mapped[int] = mapped_column(Integer, nullable=False)
    created_by_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    finalized_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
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
    finalized_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )


class SeasonImportPlayer(Base):
    __tablename__ = "season_import_players"
    __table_args__ = (
        UniqueConstraint(
            "import_id",
            "participant_id",
            name="season_import_players_import_participant_uq",
        ),
        UniqueConstraint(
            "import_id",
            "player_key",
            name="season_import_players_import_player_key_uq",
        ),
        UniqueConstraint(
            "placeholder_user_id",
            name="season_import_players_placeholder_user_id_uq",
        ),
        CheckConstraint(
            "(pool_digest IS NULL AND pool_uploaded_at IS NULL "
            "AND pool_uploaded_by_user_id IS NULL) OR "
            "(pool_digest IS NOT NULL AND pool_uploaded_at IS NOT NULL "
            "AND pool_uploaded_by_user_id IS NOT NULL)",
            name="season_import_players_pool_upload_ck",
        ),
        CheckConstraint(
            "(mapped_at IS NULL AND mapped_by_user_id IS NULL) OR "
            "(mapped_at IS NOT NULL AND mapped_by_user_id IS NOT NULL)",
            name="season_import_players_mapping_ck",
        ),
        Index("season_import_players_import_id_idx", "import_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    import_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_imports.id", ondelete="CASCADE"),
        nullable=False,
    )
    participant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_participants.id", ondelete="CASCADE"),
        nullable=False,
    )
    player_key: Mapped[str] = mapped_column(String(100), nullable=False)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
    placeholder_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    pool_digest: Mapped[str | None] = mapped_column(String(64), nullable=True)
    pool_uploaded_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    pool_uploaded_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    mapped_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    mapped_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )


class SeasonInvite(Base):
    __tablename__ = "season_invites"
    __table_args__ = (
        UniqueConstraint("token_hash", name="season_invites_token_hash_uq"),
        Index("season_invites_season_status_idx", "season_id", "status"),
        Index("season_invites_invitee_status_idx", "invitee_user_id", "status"),
        Index("season_invites_expires_at_idx", "expires_at"),
        Index(
            "season_invites_pending_season_invitee_uq",
            "season_id",
            "invitee_user_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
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
    status: Mapped[SeasonInviteStatus] = mapped_column(
        SqlEnum(
            SeasonInviteStatus,
            name="season_invite_status",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=SeasonInviteStatus.PENDING,
        server_default=SeasonInviteStatus.PENDING.value,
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


class SeasonSchedule(Base):
    __tablename__ = "season_schedules"
    __table_args__ = (
        CheckConstraint("version > 0", name="season_schedules_version_ck"),
        Index("season_schedules_season_status_idx", "season_id", "status"),
        Index(
            "season_schedules_active_draft_uq",
            "season_id",
            "kind",
            unique=True,
            postgresql_where=text("status = 'draft'"),
        ),
        Index(
            "season_schedules_published_uq",
            "season_id",
            "kind",
            unique=True,
            postgresql_where=text("status = 'published'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    kind: Mapped[SeasonScheduleKind] = mapped_column(
        SqlEnum(
            SeasonScheduleKind,
            name="season_schedule_kind",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=SeasonScheduleKind.REGULAR_SEASON,
        server_default=SeasonScheduleKind.REGULAR_SEASON.value,
    )
    status: Mapped[SeasonScheduleStatus] = mapped_column(
        SqlEnum(
            SeasonScheduleStatus,
            name="season_schedule_status",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=SeasonScheduleStatus.DRAFT,
        server_default=SeasonScheduleStatus.DRAFT.value,
    )
    version: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=1,
        server_default=text("1"),
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    published_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    replaced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    replaced_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    metadata_json: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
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


class SeasonScheduleParticipant(Base):
    __tablename__ = "season_schedule_participants"
    __table_args__ = (
        UniqueConstraint(
            "schedule_id",
            "season_participant_id",
            name="season_schedule_participants_schedule_participant_uq",
        ),
        UniqueConstraint(
            "schedule_id",
            "user_id",
            name="season_schedule_participants_schedule_user_uq",
        ),
        CheckConstraint("display_order > 0", name="season_schedule_participants_order_ck"),
        Index("season_schedule_participants_schedule_idx", "schedule_id"),
        Index("season_schedule_participants_user_idx", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    schedule_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedules.id"),
        nullable=False,
    )
    season_participant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_participants.id"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    display_order: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class SeasonScheduleRound(Base):
    __tablename__ = "season_schedule_rounds"
    __table_args__ = (
        UniqueConstraint(
            "schedule_id",
            "round_number",
            name="season_schedule_rounds_schedule_round_uq",
        ),
        CheckConstraint("round_number > 0", name="season_schedule_rounds_round_number_ck"),
        Index("season_schedule_rounds_schedule_idx", "schedule_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    schedule_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedules.id"),
        nullable=False,
    )
    round_number: Mapped[int] = mapped_column(Integer, nullable=False)
    label: Mapped[str] = mapped_column(String(80), nullable=False)
    round_start_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class SeasonMatch(Base):
    __tablename__ = "season_matches"
    __table_args__ = (
        CheckConstraint(
            "("
            "is_bye = true "
            "AND bye_participant_id IS NOT NULL "
            "AND bye_user_id IS NOT NULL "
            "AND player_one_participant_id IS NULL "
            "AND player_two_participant_id IS NULL "
            "AND player_one_user_id IS NULL "
            "AND player_two_user_id IS NULL"
            ") OR ("
            "is_bye = false "
            "AND bye_participant_id IS NULL "
            "AND bye_user_id IS NULL "
            "AND player_one_participant_id IS NOT NULL "
            "AND player_two_participant_id IS NOT NULL "
            "AND player_one_user_id IS NOT NULL "
            "AND player_two_user_id IS NOT NULL "
            "AND player_one_user_id <> player_two_user_id"
            ")",
            name="season_matches_pair_or_bye_ck",
        ),
        Index("season_matches_season_status_idx", "season_id", "status"),
        Index("season_matches_schedule_round_idx", "schedule_id", "round_id"),
        Index("season_matches_player_one_idx", "player_one_user_id"),
        Index("season_matches_player_two_idx", "player_two_user_id"),
        Index("season_matches_bye_user_idx", "bye_user_id"),
        Index(
            "season_matches_main_table_round_uq",
            "season_id",
            "schedule_id",
            "round_id",
            unique=True,
            postgresql_where=text("is_main_table = true"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    schedule_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedules.id"),
        nullable=False,
    )
    round_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedule_rounds.id"),
        nullable=False,
    )
    status: Mapped[SeasonMatchStatus] = mapped_column(
        SqlEnum(SeasonMatchStatus, name="season_match_status", values_callable=_enum_values),
        nullable=False,
        default=SeasonMatchStatus.SCHEDULED,
        server_default=SeasonMatchStatus.SCHEDULED.value,
    )
    is_bye: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    is_main_table: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    player_one_participant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_participants.id"),
        nullable=True,
    )
    player_two_participant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_participants.id"),
        nullable=True,
    )
    player_one_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    player_two_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    bye_participant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_participants.id"),
        nullable=True,
    )
    bye_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    agreed_match_time_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    agreed_match_time_set_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    result_activity_started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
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


class SeasonResultSubmission(Base):
    __tablename__ = "season_result_submissions"
    __table_args__ = (
        UniqueConstraint(
            "match_id",
            "user_id",
            "attempt_number",
            name="season_result_submissions_match_user_attempt_uq",
        ),
        CheckConstraint("attempt_number > 0", name="season_result_submissions_attempt_ck"),
        CheckConstraint(
            "player_one_game_wins IN (0, 1, 2) "
            "AND player_two_game_wins IN (0, 1, 2) "
            "AND player_one_game_wins + player_two_game_wins IN (2, 3)",
            name="season_result_submissions_score_ck",
        ),
        Index(
            "season_result_submissions_match_attempt_idx",
            "match_id",
            "attempt_number",
        ),
        Index("season_result_submissions_user_idx", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    schedule_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedules.id"),
        nullable=False,
    )
    match_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_matches.id"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    attempt_number: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=1,
        server_default=text("1"),
    )
    winner_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    player_one_game_wins: Mapped[int] = mapped_column(Integer, nullable=False)
    player_two_game_wins: Mapped[int] = mapped_column(Integer, nullable=False)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    season_deck_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_decks.id"),
        nullable=True,
    )
    season_deck_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    submitted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class SeasonResultSubmissionDeckCard(Base):
    __tablename__ = "season_result_submission_deck_cards"
    __table_args__ = (
        Index("season_result_submission_deck_cards_submission_idx", "submission_id"),
        Index("season_result_submission_deck_cards_match_idx", "match_id"),
        Index("season_result_submission_deck_cards_deck_idx", "season_deck_id"),
        Index("season_result_submission_deck_cards_card_idx", "card_printing_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    schedule_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedules.id"),
        nullable=False,
    )
    match_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_matches.id"),
        nullable=False,
    )
    submission_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_result_submissions.id", ondelete="CASCADE"),
        nullable=False,
    )
    season_deck_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_decks.id"),
        nullable=False,
    )
    card_printing_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("card_printings.id"),
        nullable=False,
    )
    card_name: Mapped[str] = mapped_column(String(255), nullable=False)
    set_code: Mapped[str] = mapped_column(String(16), nullable=False)
    collector_number: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class SeasonMatchResult(Base):
    __tablename__ = "season_match_results"
    __table_args__ = (
        UniqueConstraint("match_id", name="season_match_results_match_uq"),
        CheckConstraint("attempt_number > 0", name="season_match_results_attempt_ck"),
        CheckConstraint(
            "("
            "status IN ('pending', 'disputed', 'cancelled') "
            "AND winner_user_id IS NULL "
            "AND player_one_game_wins IS NULL "
            "AND player_two_game_wins IS NULL"
            ") OR ("
            "status IN ('confirmed', 'forfeit') "
            "AND winner_user_id IS NOT NULL "
            "AND player_one_game_wins IS NOT NULL "
            "AND player_two_game_wins IS NOT NULL"
            ")",
            name="season_match_results_resolution_ck",
        ),
        Index("season_match_results_season_status_idx", "season_id", "status"),
        Index("season_match_results_match_idx", "match_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    schedule_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedules.id"),
        nullable=False,
    )
    match_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_matches.id"),
        nullable=False,
    )
    status: Mapped[SeasonMatchResultStatus] = mapped_column(
        SqlEnum(
            SeasonMatchResultStatus,
            name="season_match_result_status",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=SeasonMatchResultStatus.PENDING,
        server_default=SeasonMatchResultStatus.PENDING.value,
    )
    attempt_number: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=1,
        server_default=text("1"),
    )
    winner_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    player_one_game_wins: Mapped[int | None] = mapped_column(Integer, nullable=True)
    player_two_game_wins: Mapped[int | None] = mapped_column(Integer, nullable=True)
    resolved_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolution_source: Mapped[str | None] = mapped_column(String(80), nullable=True)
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


class SeasonPlayoffBracket(Base):
    __tablename__ = "season_playoff_brackets"
    __table_args__ = (
        UniqueConstraint("season_id", name="season_playoff_brackets_season_uq"),
        CheckConstraint("size IN (2, 4, 6, 8)", name="season_playoff_brackets_size_ck"),
        Index("season_playoff_brackets_season_status_idx", "season_id", "status"),
        Index("season_playoff_brackets_schedule_idx", "schedule_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    schedule_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedules.id"),
        nullable=False,
    )
    status: Mapped[SeasonPlayoffBracketStatus] = mapped_column(
        SqlEnum(
            SeasonPlayoffBracketStatus,
            name="season_playoff_bracket_status",
            values_callable=_enum_values,
        ),
        nullable=False,
        default=SeasonPlayoffBracketStatus.DRAFT,
        server_default=SeasonPlayoffBracketStatus.DRAFT.value,
    )
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    generated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    generated_by_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    published_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    finalized_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finalized_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    reopened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reopened_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    champion_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    metadata_json: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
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


class SeasonPlayoffSeed(Base):
    __tablename__ = "season_playoff_seeds"
    __table_args__ = (
        UniqueConstraint("bracket_id", "seed_number", name="season_playoff_seeds_bracket_seed_uq"),
        UniqueConstraint("bracket_id", "user_id", name="season_playoff_seeds_bracket_user_uq"),
        CheckConstraint("seed_number > 0", name="season_playoff_seeds_seed_number_ck"),
        CheckConstraint(
            "final_place IS NULL OR final_place > 0",
            name="season_playoff_seeds_place_ck",
        ),
        Index("season_playoff_seeds_bracket_idx", "bracket_id"),
        Index("season_playoff_seeds_user_idx", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    bracket_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_playoff_brackets.id"),
        nullable=False,
    )
    seed_number: Mapped[int] = mapped_column(Integer, nullable=False)
    season_participant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_participants.id"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    final_place: Mapped[int | None] = mapped_column(Integer, nullable=True)
    final_label: Mapped[str | None] = mapped_column(String(80), nullable=True)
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


class SeasonPlayoffMatch(Base):
    __tablename__ = "season_playoff_matches"
    __table_args__ = (
        UniqueConstraint(
            "bracket_id",
            "match_number",
            name="season_playoff_matches_bracket_match_uq",
        ),
        UniqueConstraint("match_id", name="season_playoff_matches_match_uq"),
        CheckConstraint("round_number > 0", name="season_playoff_matches_round_number_ck"),
        CheckConstraint("match_number > 0", name="season_playoff_matches_match_number_ck"),
        CheckConstraint(
            "winner_to_slot IS NULL OR winner_to_slot IN ('player_one', 'player_two')",
            name="season_playoff_matches_winner_slot_ck",
        ),
        CheckConstraint(
            "loser_to_slot IS NULL OR loser_to_slot IN ('player_one', 'player_two')",
            name="season_playoff_matches_loser_slot_ck",
        ),
        Index("season_playoff_matches_bracket_round_idx", "bracket_id", "round_number"),
        Index("season_playoff_matches_schedule_idx", "schedule_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    bracket_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_playoff_brackets.id"),
        nullable=False,
    )
    schedule_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedules.id"),
        nullable=False,
    )
    round_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_schedule_rounds.id"),
        nullable=True,
    )
    round_number: Mapped[int] = mapped_column(Integer, nullable=False)
    match_number: Mapped[int] = mapped_column(Integer, nullable=False)
    label: Mapped[str] = mapped_column(String(80), nullable=False)
    bracket_stage: Mapped[str] = mapped_column(String(40), nullable=False)
    match_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_matches.id"),
        nullable=True,
    )
    player_one_seed_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    player_one_participant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_participants.id"),
        nullable=True,
    )
    player_one_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    player_two_seed_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    player_two_participant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_participants.id"),
        nullable=True,
    )
    player_two_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    winner_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    loser_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    winner_to_match_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_playoff_matches.id"),
        nullable=True,
    )
    winner_to_slot: Mapped[str | None] = mapped_column(String(20), nullable=True)
    loser_to_match_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_playoff_matches.id"),
        nullable=True,
    )
    loser_to_slot: Mapped[str | None] = mapped_column(String(20), nullable=True)
    winner_place: Mapped[int | None] = mapped_column(Integer, nullable=True)
    loser_place: Mapped[int | None] = mapped_column(Integer, nullable=True)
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
        Index("notifications_season_id_idx", "season_id"),
        Index("notifications_actor_user_id_idx", "actor_user_id"),
        Index("notifications_resource_idx", "resource_type", "resource_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    season_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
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


class SeasonHistoryEvent(Base):
    __tablename__ = "season_history_events"
    __table_args__ = (
        Index("season_history_events_season_occurred_idx", "season_id", "occurred_at"),
        Index("season_history_events_type_idx", "event_type"),
        Index("season_history_events_actor_idx", "actor_user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    event_type: Mapped[str] = mapped_column(String(120), nullable=False)
    resource_type: Mapped[str | None] = mapped_column(String(120), nullable=True)
    resource_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    metadata_json: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class SeasonMetricFormula(Base):
    __tablename__ = "season_metric_formulas"
    __table_args__ = (
        UniqueConstraint(
            "formula_key",
            "version",
            name="season_metric_formulas_key_version_uq",
        ),
        CheckConstraint("version > 0", name="season_metric_formulas_version_ck"),
        Index("season_metric_formulas_key_active_idx", "formula_key", "is_active"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    formula_key: Mapped[SeasonFormulaKey] = mapped_column(
        SqlEnum(SeasonFormulaKey, name="season_formula_key", values_callable=_enum_values),
        nullable=False,
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    definition_json: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default=text("true"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class SeasonWeeklySnapshot(Base):
    __tablename__ = "season_weekly_snapshots"
    __table_args__ = (
        UniqueConstraint(
            "season_id",
            "week_number",
            name="season_weekly_snapshots_season_week_uq",
        ),
        Index("season_weekly_snapshots_season_captured_idx", "season_id", "captured_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    week_number: Mapped[int] = mapped_column(Integer, nullable=False)
    window_start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    window_end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    boundary_timezone: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        default="America/New_York",
        server_default="America/New_York",
    )
    boundary_week_start_day: Mapped[WeekDay] = mapped_column(
        SqlEnum(WeekDay, name="week_day", values_callable=_enum_values),
        nullable=False,
        default=WeekDay.SATURDAY,
        server_default=WeekDay.SATURDAY.value,
    )
    captured_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    captured_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    total_points_formula_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_metric_formulas.id"),
        nullable=True,
    )
    card_compliance_formula_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_metric_formulas.id"),
        nullable=True,
    )
    packs_formula_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_metric_formulas.id"),
        nullable=True,
    )
    snapshot_json: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class SeasonFinalSnapshot(Base):
    __tablename__ = "season_final_snapshots"
    __table_args__ = (
        UniqueConstraint("season_id", name="season_final_snapshots_season_uq"),
        Index("season_final_snapshots_captured_idx", "captured_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    season_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("seasons.id"),
        nullable=False,
    )
    regular_season_finalized_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    playoffs_finalized_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    captured_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    captured_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=True,
    )
    boundary_timezone: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
        default="America/New_York",
        server_default="America/New_York",
    )
    total_points_formula_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_metric_formulas.id"),
        nullable=True,
    )
    card_compliance_formula_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_metric_formulas.id"),
        nullable=True,
    )
    packs_formula_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("season_metric_formulas.id"),
        nullable=True,
    )
    snapshot_json: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


__all__ = [
    "Notification",
    "NotificationStatus",
    "NotificationType",
    "Season",
    "SeasonAdditionalSet",
    "SeasonFinalSnapshot",
    "SeasonHistoryEvent",
    "SeasonFormulaKey",
    "SeasonInvite",
    "SeasonInviteStatus",
    "SeasonImport",
    "SeasonImportPlayer",
    "SeasonMatch",
    "SeasonMatchResult",
    "SeasonMatchResultStatus",
    "SeasonMatchStatus",
    "SeasonMetricFormula",
    "SeasonParticipant",
    "SeasonParticipantRole",
    "SeasonParticipantStatus",
    "SeasonPlayoffBracket",
    "SeasonPlayoffBracketStatus",
    "SeasonPlayoffMatch",
    "SeasonPlayoffSeed",
    "SeasonResultSubmission",
    "SeasonResultSubmissionDeckCard",
    "SeasonSchedule",
    "SeasonScheduleKind",
    "SeasonScheduleParticipant",
    "SeasonScheduleRound",
    "SeasonScheduleStatus",
    "SeasonStatus",
    "SeasonWeeklySnapshot",
    "WeekDay",
]
