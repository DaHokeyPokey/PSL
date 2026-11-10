from __future__ import annotations

import csv
import hashlib
import hmac
import io
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from email import policy
from email.parser import BytesParser
from typing import Any, ClassVar, Protocol, cast
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError

from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.passwords import hash_password
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.decks.models import SeasonDeck, SeasonDeckCard
from app.modules.seasons.models import (
    Notification,
    Season,
    SeasonAdditionalSet,
    SeasonFinalSnapshot,
    SeasonHistoryEvent,
    SeasonImport,
    SeasonImportPlayer,
    SeasonInvite,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    SeasonWeeklySnapshot,
    WeekDay,
)
from app.modules.seasons.services import derive_playoff_end_date, publish_season
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import (
    ProfileVaultEntry,
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
)

MAX_FILE_BYTES = 1_000_000
MAX_ERRORS = 50
MAX_POOL_QUANTITY = 100_000
MAX_POOL_TOTAL_QUANTITY = 1_000_000


@dataclass(frozen=True)
class ImportFiles:
    season: bytes
    season_sets: bytes
    players: bytes
    matches: bytes

    BY_NAME: ClassVar[tuple[tuple[str, str], ...]] = (
        ("season.csv", "season"),
        ("season_sets.csv", "season_sets"),
        ("players.csv", "players"),
        ("matches.csv", "matches"),
    )


@dataclass(frozen=True)
class ImportErrorDetail:
    file: str
    code: str
    message: str
    row: int | None = None


@dataclass(frozen=True)
class ParsedMainImport:
    season: dict[str, str]
    season_sets: tuple[dict[str, str], ...]
    players: tuple[dict[str, str], ...]
    matches: tuple[dict[str, str], ...]


@dataclass(frozen=True)
class MainImportPreview:
    digest: str
    is_valid: bool
    aggregates: dict[str, int]
    errors: tuple[ImportErrorDetail, ...]
    parsed: ParsedMainImport | None


class ImportReadDbSession(Protocol):
    async def execute(self, statement: object) -> Any: ...


class ImportDbSession(ImportReadDbSession, Protocol):
    def add(self, value: object) -> None: ...

    async def flush(self) -> None: ...

    async def commit(self) -> None: ...

    async def rollback(self) -> None: ...


class MainImportNotFoundError(ValueError):
    pass


class MainImportValidationError(ValueError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class MainImportPlayerStatus:
    import_player_id: uuid.UUID
    participant_id: uuid.UUID
    player_key: str
    display_name: str
    is_placeholder: bool
    is_mapped: bool
    pool_uploaded: bool
    pool_uploaded_at: datetime | None


@dataclass(frozen=True)
class MainImportStatus:
    import_id: uuid.UUID
    season_id: uuid.UUID
    season_name: str
    status: str
    player_count: int
    pool_uploaded_count: int
    pool_pending_count: int
    can_finalize: bool
    players: tuple[MainImportPlayerStatus, ...]
    created_at: datetime
    finalized_at: datetime | None


@dataclass(frozen=True)
class AppliedMainImport:
    import_id: uuid.UUID
    season_id: uuid.UUID


@dataclass(frozen=True)
class PlaceholderMappingResult:
    import_player_id: uuid.UUID
    target_user_id: uuid.UUID
    idempotent: bool


@dataclass(frozen=True)
class FinalizedMainImport:
    import_id: uuid.UUID
    season_id: uuid.UUID
    idempotent: bool


@dataclass(frozen=True)
class DiscardedMainImport:
    import_id: uuid.UUID
    season_id: uuid.UUID


@dataclass(frozen=True)
class _MainImportSettings:
    name: str
    slug: str
    base_set_code: str
    season_start_date: date
    week_start_day: WeekDay
    business_timezone: str
    participant_limit: int
    deck_minimum_size: int
    initial_pack_count: int
    additional_pack_count: int
    max_copies_per_card: int | None
    playoff_slots: int
    card_pool_as_of_week: int


_HEADERS = {
    "season.csv": (
        "name",
        "slug",
        "base_set_code",
        "season_start_date",
        "week_start_day",
        "business_timezone",
        "participant_limit",
        "deck_minimum_size",
        "initial_pack_count",
        "additional_pack_count",
        "max_copies_per_card",
        "playoff_slots",
        "card_pool_as_of_week",
    ),
    "season_sets.csv": ("additional_set_code", "display_order"),
    "players.csv": ("player_key", "email", "display_name"),
    "card_pool.csv": ("set_code", "collector_number", "quantity"),
    "matches.csv": (
        "match_key",
        "week_number",
        "player_one_key",
        "player_two_key",
        "player_one_game_wins",
        "player_two_game_wins",
    ),
}
_ROW_LIMITS = {
    "card_pool.csv": 20_000,
    "season.csv": 1,
    "season_sets.csv": 256,
    "players.csv": 512,
    "matches.csv": 10_000,
}


def _digest(files: ImportFiles) -> str:
    digest = hashlib.sha256()
    for name, attribute in ImportFiles.BY_NAME:
        content = getattr(files, attribute)
        digest.update(name.encode())
        digest.update(len(content).to_bytes(8, "big"))
        digest.update(content)
    return digest.hexdigest()


def _read_csv(
    *,
    name: str,
    content: bytes,
    errors: list[ImportErrorDetail],
) -> list[dict[str, str]]:
    if len(content) > MAX_FILE_BYTES:
        errors.append(ImportErrorDetail(name, "file_too_large", "CSV file exceeds size limit."))
        return []
    try:
        text = content.decode("utf-8-sig", errors="strict")
    except UnicodeDecodeError:
        errors.append(ImportErrorDetail(name, "invalid_utf8", "CSV file must use UTF-8."))
        return []
    try:
        reader = csv.DictReader(io.StringIO(text, newline=""), strict=True)
        if tuple(reader.fieldnames or ()) != _HEADERS[name]:
            errors.append(
                ImportErrorDetail(name, "invalid_header", "CSV headers do not match template.")
            )
            return []
        rows = [
            {key: (value or "").strip() for key, value in row.items() if key is not None}
            for row in reader
        ]
    except csv.Error:
        errors.append(ImportErrorDetail(name, "invalid_csv", "CSV file is malformed."))
        return []
    if len(rows) > _ROW_LIMITS[name]:
        errors.append(ImportErrorDetail(name, "too_many_rows", "CSV row limit exceeded."))
        return []
    return rows


def _positive_int(
    row: dict[str, str],
    field: str,
    *,
    file: str,
    row_number: int,
    errors: list[ImportErrorDetail],
    allow_blank: bool = False,
) -> int | None:
    value = row[field]
    if allow_blank and not value:
        return None
    try:
        number = int(value)
    except ValueError:
        number = 0
    if number < 1:
        errors.append(
            ImportErrorDetail(file, "invalid_integer", f"{field} must be a positive integer.", row_number)
        )
        return None
    return number


def parse_multipart_import_files(content_type: str, body: bytes) -> ImportFiles:
    if not content_type.casefold().startswith("multipart/form-data;"):
        raise ValueError("Expected multipart form data.")
    if len(body) > (MAX_FILE_BYTES * 4) + 100_000:
        raise ValueError("Import request exceeds size limit.")
    message = BytesParser(policy=policy.default).parsebytes(
        f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode() + body
    )
    parts: dict[str, bytes] = {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if name in {attribute for _, attribute in ImportFiles.BY_NAME}:
            payload = part.get_payload(decode=True)
            if isinstance(payload, bytes):
                parts[name] = payload
    required = {attribute for _, attribute in ImportFiles.BY_NAME}
    if set(parts) != required:
        raise ValueError("All four import CSV files are required.")
    return ImportFiles(**parts)


def preview_main_import(files: ImportFiles) -> MainImportPreview:
    errors: list[ImportErrorDetail] = []
    rows = {
        name: _read_csv(name=name, content=getattr(files, attribute), errors=errors)
        for name, attribute in ImportFiles.BY_NAME
    }
    digest = _digest(files)
    if errors:
        return MainImportPreview(digest, False, {}, tuple(errors[:MAX_ERRORS]), None)

    season_rows = rows["season.csv"]
    set_rows = rows["season_sets.csv"]
    player_rows = rows["players.csv"]
    match_rows = rows["matches.csv"]
    if len(season_rows) != 1:
        errors.append(
            ImportErrorDetail("season.csv", "invalid_row_count", "season.csv requires one data row.")
        )

    player_keys: set[str] = set()
    normalized_emails: set[str] = set()
    for row_number, row in enumerate(player_rows, 2):
        key = row["player_key"]
        email = row["email"].casefold()
        if not key or key in player_keys:
            errors.append(
                ImportErrorDetail(
                    "players.csv", "duplicate_player_key", "Player keys must be non-empty and unique.", row_number
                )
            )
        player_keys.add(key)
        if not row["display_name"]:
            errors.append(
                ImportErrorDetail(
                    "players.csv", "missing_display_name", "Display name is required.", row_number
                )
            )
        if email:
            if email in normalized_emails:
                errors.append(
                    ImportErrorDetail(
                        "players.csv", "duplicate_email", "Player emails must be unique.", row_number
                    )
                )
            normalized_emails.add(email)
            row["email"] = email

    set_codes: set[str] = set()
    display_orders: set[int] = set()
    for row_number, row in enumerate(set_rows, 2):
        code = row["additional_set_code"].casefold()
        order = _positive_int(
            row,
            "display_order",
            file="season_sets.csv",
            row_number=row_number,
            errors=errors,
        )
        if not code or code in set_codes:
            errors.append(
                ImportErrorDetail(
                    "season_sets.csv", "duplicate_set", "Additional set codes must be non-empty and unique.", row_number
                )
            )
        if order is not None and order in display_orders:
            errors.append(
                ImportErrorDetail(
                    "season_sets.csv", "duplicate_display_order", "Display order must be unique.", row_number
                )
            )
        set_codes.add(code)
        if order is not None:
            display_orders.add(order)
        row["additional_set_code"] = code

    match_keys: set[str] = set()
    players_by_week: dict[int, set[str]] = {}
    confirmed_count = 0
    scheduled_count = 0
    for row_number, row in enumerate(match_rows, 2):
        match_key = row["match_key"]
        first = row["player_one_key"]
        second = row["player_two_key"]
        week = _positive_int(
            row,
            "week_number",
            file="matches.csv",
            row_number=row_number,
            errors=errors,
        )
        if not match_key or match_key in match_keys:
            errors.append(
                ImportErrorDetail(
                    "matches.csv", "duplicate_match_key", "Match keys must be non-empty and unique.", row_number
                )
            )
        match_keys.add(match_key)
        if first == second or first not in player_keys or second not in player_keys:
            errors.append(
                ImportErrorDetail(
                    "matches.csv", "invalid_players", "Match players must be distinct known player keys.", row_number
                )
            )
        if week is not None:
            used = players_by_week.setdefault(week, set())
            if first in used or second in used:
                errors.append(
                    ImportErrorDetail(
                        "matches.csv", "duplicate_week_player", "Each player must appear once per week.", row_number
                    )
                )
            used.update((first, second))
        first_score = row["player_one_game_wins"]
        second_score = row["player_two_game_wins"]
        if bool(first_score) != bool(second_score):
            errors.append(
                ImportErrorDetail(
                    "matches.csv", "mixed_scores", "Both scores must be blank or populated.", row_number
                )
            )
        elif first_score:
            try:
                first_wins = int(first_score)
                second_wins = int(second_score)
            except ValueError:
                first_wins = second_wins = -1
            if (first_wins, second_wins) not in {(2, 0), (2, 1), (0, 2), (1, 2)}:
                errors.append(
                    ImportErrorDetail(
                        "matches.csv", "invalid_scores", "Completed match scores require one winner.", row_number
                    )
                )
            confirmed_count += 1
        else:
            scheduled_count += 1

    if not players_by_week:
        errors.append(
            ImportErrorDetail(
                "matches.csv",
                "empty_matches",
                "matches.csv requires at least one match row.",
            )
        )
    else:
        imported_weeks = set(players_by_week)
        expected_weeks = set(range(1, max(imported_weeks) + 1))
        if imported_weeks != expected_weeks:
            errors.append(
                ImportErrorDetail(
                    "matches.csv",
                    "non_contiguous_weeks",
                    "Match week numbers must start at 1 and be contiguous.",
                )
            )

    for used in players_by_week.values():
        if used != player_keys:
            errors.append(
                ImportErrorDetail(
                    "matches.csv", "incomplete_week", "Every player must appear exactly once per week."
                )
            )
            break

    if errors:
        return MainImportPreview(digest, False, {}, tuple(errors[:MAX_ERRORS]), None)
    parsed = ParsedMainImport(
        season=season_rows[0],
        season_sets=tuple(sorted(set_rows, key=lambda row: int(row["display_order"]))),
        players=tuple(player_rows),
        matches=tuple(match_rows),
    )
    try:
        settings = _parse_main_import_settings(parsed)
    except MainImportValidationError as exc:
        return MainImportPreview(
            digest,
            False,
            {},
            (ImportErrorDetail("season.csv", exc.code, str(exc)),),
            None,
        )
    if settings.card_pool_as_of_week > max(players_by_week):
        return MainImportPreview(
            digest,
            False,
            {},
            (
                ImportErrorDetail(
                    "season.csv",
                    "invalid_card_pool_week",
                    "Card pool baseline week must be within imported schedule weeks.",
                ),
            ),
            None,
        )
    aggregates = {
        "additional_set_count": len(set_rows),
        "confirmed_match_count": confirmed_count,
        "player_count": len(player_rows),
        "scheduled_match_count": scheduled_count,
        "week_count": len(players_by_week),
    }
    return MainImportPreview(digest, True, aggregates, (), parsed)


def _parse_main_import_settings(parsed: ParsedMainImport) -> _MainImportSettings:
    row = parsed.season

    def required_int(name: str, *, minimum: int = 1) -> int:
        try:
            value = int(row[name])
        except ValueError as exc:
            raise MainImportValidationError(
                code="invalid_season_settings",
                message="Season settings contain an invalid number.",
            ) from exc
        if value < minimum:
            raise MainImportValidationError(
                code="invalid_season_settings",
                message="Season settings contain an out-of-range number.",
            )
        return value

    name = row["name"].strip()
    slug = row["slug"].strip().casefold()
    base_set_code = row["base_set_code"].strip().casefold()
    if not name or not slug or not base_set_code or any(
        not (character.isalnum() or character == "-") for character in slug
    ):
        raise MainImportValidationError(
            code="invalid_season_settings",
            message="Season identity settings are invalid.",
        )
    try:
        start_date = date.fromisoformat(row["season_start_date"])
        week_start_day = WeekDay(row["week_start_day"].casefold())
        ZoneInfo(row["business_timezone"])
        if row["business_timezone"] != "America/New_York":
            raise ValueError("unsupported business timezone")
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise MainImportValidationError(
            code="invalid_season_settings",
            message="Season date, week day, or timezone is invalid.",
        ) from exc

    participant_limit = required_int("participant_limit")
    if participant_limit != len(parsed.players):
        raise MainImportValidationError(
            code="participant_limit_mismatch",
            message="Participant limit must match imported roster size.",
        )
    playoff_slots = required_int("playoff_slots")
    if playoff_slots not in {2, 4, 6, 8}:
        raise MainImportValidationError(
            code="invalid_season_settings",
            message="Playoff slots are invalid.",
        )
    max_copies = row["max_copies_per_card"]
    return _MainImportSettings(
        name=name,
        slug=slug,
        base_set_code=base_set_code,
        season_start_date=start_date,
        week_start_day=week_start_day,
        business_timezone=row["business_timezone"],
        participant_limit=participant_limit,
        deck_minimum_size=required_int("deck_minimum_size"),
        initial_pack_count=required_int("initial_pack_count", minimum=0),
        additional_pack_count=required_int("additional_pack_count", minimum=0),
        max_copies_per_card=(
            required_int("max_copies_per_card") if max_copies else None
        ),
        playoff_slots=playoff_slots,
        card_pool_as_of_week=required_int("card_pool_as_of_week"),
    )


async def apply_main_import(
    db: ImportDbSession,
    *,
    files: ImportFiles,
    expected_digest: str,
    actor_user_id: uuid.UUID,
    request_id: str | None = None,
) -> AppliedMainImport:
    try:
        preview = validate_main_import_confirmation(
            files,
            expected_digest=expected_digest,
        )
        parsed = cast(ParsedMainImport, preview.parsed)
        settings = _parse_main_import_settings(parsed)

        existing_import_result = await db.execute(
            select(SeasonImport).where(SeasonImport.source_digest == preview.digest)
        )
        if existing_import_result.scalars().first() is not None:
            raise MainImportValidationError(
                code="duplicate_import",
                message="These import files were already applied.",
            )
        existing_season_result = await db.execute(
            select(Season).where(
                or_(
                    Season.slug == settings.slug,
                    func.lower(func.trim(Season.name)) == settings.name.casefold(),
                )
            )
        )
        if existing_season_result.scalars().first() is not None:
            raise MainImportValidationError(
                code="season_conflict",
                message="Season slug is already in use.",
            )

        additional_codes = [row["additional_set_code"] for row in parsed.season_sets]
        if settings.base_set_code in additional_codes:
            raise MainImportValidationError(
                code="duplicate_base_set",
                message="Base set cannot also be an additional set.",
            )
        requested_codes = [settings.base_set_code, *additional_codes]
        set_result = await db.execute(
            select(ScryfallSet).where(
                func.lower(ScryfallSet.code).in_(requested_codes),
                ScryfallSet.is_allowed_for_beta.is_(True),
            )
        )
        sets_by_code = {
            record.code.casefold(): record
            for record in cast(list[ScryfallSet], set_result.scalars().all())
        }
        if set(sets_by_code) != set(requested_codes):
            raise MainImportValidationError(
                code="set_not_allowed",
                message="One or more season sets are unavailable.",
            )

        requested_emails = [row["email"] for row in parsed.players if row["email"]]
        existing_users: list[User] = []
        if requested_emails:
            user_result = await db.execute(
                select(User).where(func.lower(User.email).in_(requested_emails))
            )
            existing_users = cast(list[User], user_result.scalars().all())
        users_by_email = {record.email.casefold(): record for record in existing_users}
        if len(users_by_email) != len(requested_emails) or any(
            user.status is not UserStatus.ACTIVE for user in existing_users
        ):
            raise MainImportValidationError(
                code="player_identity_conflict",
                message="Every supplied player email must match one account.",
            )

        timestamp = datetime.now(UTC)
        last_week = max(int(row["week_number"]) for row in parsed.matches)
        season_end_date = settings.season_start_date + timedelta(
            days=((last_week - 1) * 7) + 6
        )
        playoff_start_date = season_end_date + timedelta(days=1)
        season = Season(
            id=uuid.uuid4(),
            name=settings.name,
            slug=settings.slug,
            status=SeasonStatus.DRAFT,
            is_hidden_import=True,
            created_by_user_id=actor_user_id,
            selected_set_id=sets_by_code[settings.base_set_code].id,
            secondary_selected_set_id=(
                sets_by_code[additional_codes[0]].id if additional_codes else None
            ),
            season_start_date=settings.season_start_date,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=derive_playoff_end_date(
                playoff_start_date=playoff_start_date,
                playoff_slots=settings.playoff_slots,
            ),
            week_start_day=settings.week_start_day,
            business_timezone=settings.business_timezone,
            playoff_slots=settings.playoff_slots,
            participant_limit=settings.participant_limit,
            include_commissioner_as_member=False,
            deck_minimum_size=settings.deck_minimum_size,
            initial_pack_count=settings.initial_pack_count,
            season_pack_count=settings.initial_pack_count + settings.additional_pack_count,
            secondary_season_pack_count=0,
            max_copies_per_card=settings.max_copies_per_card,
        )
        db.add(season)
        for position, code in enumerate(additional_codes):
            db.add(
                SeasonAdditionalSet(
                    id=uuid.uuid4(),
                    season_id=season.id,
                    set_id=sets_by_code[code].id,
                    position=position,
                )
            )

        import_record = SeasonImport(
            id=uuid.uuid4(),
            season_id=season.id,
            source_digest=preview.digest,
            status="awaiting_pools",
            additional_pack_count=settings.additional_pack_count,
            card_pool_as_of_week=settings.card_pool_as_of_week,
            created_by_user_id=actor_user_id,
            created_at=timestamp,
        )
        db.add(import_record)

        participants_by_key: dict[str, SeasonParticipant] = {}
        users_by_key: dict[str, User] = {}
        for row in parsed.players:
            user = users_by_email.get(row["email"])
            placeholder_user_id: uuid.UUID | None = None
            if user is None:
                placeholder_user_id = uuid.uuid4()
                token = secrets.token_hex(16)
                username = f"import_{token[:24]}"
                user = User(
                    id=placeholder_user_id,
                    email=f"{token}@placeholder.invalid",
                    username=username,
                    display_name=None,
                    password_hash=hash_password(f"{secrets.token_hex(8)}!1"),
                    status=UserStatus.DISABLED,
                )
                db.add(user)
            participant = SeasonParticipant(
                id=uuid.uuid4(),
                season_id=season.id,
                user_id=user.id,
                role=SeasonParticipantRole.MEMBER,
                status=SeasonParticipantStatus.REMOVED,
                joined_via="midseason_import",
                removed_at=timestamp,
                removed_by_user_id=actor_user_id,
            )
            db.add(participant)
            db.add(
                SeasonImportPlayer(
                    id=uuid.uuid4(),
                    import_id=import_record.id,
                    participant_id=participant.id,
                    player_key=row["player_key"],
                    display_name=row["display_name"],
                    placeholder_user_id=placeholder_user_id,
                )
            )
            participants_by_key[row["player_key"]] = participant
            users_by_key[row["player_key"]] = user

        schedule = SeasonSchedule(
            id=uuid.uuid4(),
            season_id=season.id,
            kind=SeasonScheduleKind.REGULAR_SEASON,
            status=SeasonScheduleStatus.DRAFT,
            version=1,
            metadata_json={"source": "midseason_import"},
        )
        db.add(schedule)
        for display_order, row in enumerate(parsed.players, 1):
            participant = participants_by_key[row["player_key"]]
            db.add(
                SeasonScheduleParticipant(
                    id=uuid.uuid4(),
                    schedule_id=schedule.id,
                    season_participant_id=participant.id,
                    user_id=participant.user_id,
                    display_order=display_order,
                )
            )

        rounds: dict[int, SeasonScheduleRound] = {}
        for week_number in sorted({int(row["week_number"]) for row in parsed.matches}):
            round_record = SeasonScheduleRound(
                id=uuid.uuid4(),
                schedule_id=schedule.id,
                round_number=week_number,
                label=f"Week {week_number}",
                round_start_date=(
                    settings.season_start_date + timedelta(days=(week_number - 1) * 7)
                ),
            )
            db.add(round_record)
            rounds[week_number] = round_record

        for row in parsed.matches:
            week_number = int(row["week_number"])
            first_key = row["player_one_key"]
            second_key = row["player_two_key"]
            first_score = row["player_one_game_wins"]
            completed = bool(first_score)
            match = SeasonMatch(
                id=uuid.uuid4(),
                season_id=season.id,
                schedule_id=schedule.id,
                round_id=rounds[week_number].id,
                status=(SeasonMatchStatus.COMPLETED if completed else SeasonMatchStatus.SCHEDULED),
                is_bye=False,
                is_main_table=False,
                player_one_participant_id=participants_by_key[first_key].id,
                player_two_participant_id=participants_by_key[second_key].id,
                player_one_user_id=users_by_key[first_key].id,
                player_two_user_id=users_by_key[second_key].id,
                result_activity_started_at=timestamp if completed else None,
            )
            db.add(match)
            if completed:
                first_wins = int(first_score)
                second_wins = int(row["player_two_game_wins"])
                db.add(
                    SeasonMatchResult(
                        id=uuid.uuid4(),
                        season_id=season.id,
                        schedule_id=schedule.id,
                        match_id=match.id,
                        status=SeasonMatchResultStatus.CONFIRMED,
                        attempt_number=1,
                        winner_user_id=(
                            users_by_key[first_key].id
                            if first_wins > second_wins
                            else users_by_key[second_key].id
                        ),
                        player_one_game_wins=first_wins,
                        player_two_game_wins=second_wins,
                        resolved_by_user_id=actor_user_id,
                        resolved_at=timestamp,
                        resolution_source="midseason_import",
                    )
                )

        await db.flush()
        await write_audit_event(
            db,
            action="admin.midseason_import.apply",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_import",
            resource_id=import_record.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "player_count": len(parsed.players),
                "match_count": len(parsed.matches),
                "additional_set_count": len(parsed.season_sets),
            },
        )
        await db.commit()
        return AppliedMainImport(import_id=import_record.id, season_id=season.id)
    except IntegrityError as exc:
        await db.rollback()
        raise MainImportValidationError(
            code="import_conflict",
            message="Import conflicts with existing data.",
        ) from exc
    except Exception:
        await db.rollback()
        raise


def validate_main_import_confirmation(
    files: ImportFiles,
    *,
    expected_digest: str,
) -> MainImportPreview:
    preview = preview_main_import(files)
    if not preview.is_valid:
        raise MainImportValidationError(
            code="invalid_import",
            message="Import files failed validation.",
        )
    if not hmac.compare_digest(preview.digest, expected_digest):
        raise MainImportValidationError(
            code="import_digest_mismatch",
            message="Import files changed after preview.",
        )
    return preview


async def load_main_import_status(
    db: ImportReadDbSession,
    *,
    import_id: uuid.UUID,
) -> MainImportStatus:
    import_result = await db.execute(select(SeasonImport).where(SeasonImport.id == import_id))
    import_record = cast(SeasonImport | None, import_result.scalars().first())
    if import_record is None:
        raise MainImportNotFoundError()

    season_result = await db.execute(select(Season).where(Season.id == import_record.season_id))
    season = cast(Season | None, season_result.scalars().first())
    if season is None:
        raise MainImportNotFoundError()

    player_result = await db.execute(
        select(SeasonImportPlayer)
        .where(SeasonImportPlayer.import_id == import_record.id)
        .order_by(SeasonImportPlayer.player_key)
    )
    records = cast(list[SeasonImportPlayer], player_result.scalars().all())
    players = tuple(
        MainImportPlayerStatus(
            import_player_id=record.id,
            participant_id=record.participant_id,
            player_key=record.player_key,
            display_name=record.display_name,
            is_placeholder=record.placeholder_user_id is not None,
            is_mapped=record.placeholder_user_id is None or record.mapped_at is not None,
            pool_uploaded=record.pool_digest is not None,
            pool_uploaded_at=record.pool_uploaded_at,
        )
        for record in records
    )
    uploaded_count = sum(player.pool_uploaded for player in players)
    return MainImportStatus(
        import_id=import_record.id,
        season_id=season.id,
        season_name=season.name,
        status=import_record.status,
        player_count=len(players),
        pool_uploaded_count=uploaded_count,
        pool_pending_count=len(players) - uploaded_count,
        can_finalize=(
            import_record.status == "ready"
            and bool(players)
            and uploaded_count == len(players)
            and all(player.is_mapped for player in players)
        ),
        players=players,
        created_at=import_record.created_at,
        finalized_at=import_record.finalized_at,
    )


@dataclass(frozen=True)
class PoolReplacementResult:
    digest: str
    diff: dict[str, int]
    idempotent: bool


@dataclass(frozen=True)
class PoolImportPreview:
    digest: str
    is_valid: bool
    quantities: dict[str, int]
    diff: dict[str, int]
    errors: tuple[ImportErrorDetail, ...]


async def discard_main_import(
    db: ImportDbSession,
    *,
    import_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    request_id: str | None = None,
) -> DiscardedMainImport:
    try:
        import_result = await db.execute(
            select(SeasonImport)
            .where(SeasonImport.id == import_id)
            .with_for_update()
        )
        import_record = cast(SeasonImport | None, import_result.scalars().first())
        if import_record is None:
            raise MainImportNotFoundError()
        if import_record.status == "finalized":
            raise MainImportValidationError(
                code="import_discard_closed",
                message="Finalized imports cannot be discarded.",
            )

        season_result = await db.execute(
            select(Season)
            .where(
                Season.id == import_record.season_id,
                Season.is_hidden_import.is_(True),
            )
            .with_for_update()
        )
        season = cast(Season | None, season_result.scalars().first())
        if season is None or season.status is not SeasonStatus.DRAFT:
            raise MainImportValidationError(
                code="import_season_conflict",
                message="Imported season is not a hidden draft.",
            )

        players_result = await db.execute(
            select(SeasonImportPlayer)
            .where(SeasonImportPlayer.import_id == import_record.id)
            .with_for_update()
        )
        import_players = cast(
            list[SeasonImportPlayer],
            players_result.scalars().all(),
        )
        participants_result = await db.execute(
            select(SeasonParticipant)
            .where(SeasonParticipant.season_id == season.id)
            .with_for_update()
        )
        participants = cast(
            list[SeasonParticipant],
            participants_result.scalars().all(),
        )
        placeholder_ids = {
            player.placeholder_user_id
            for player in import_players
            if player.placeholder_user_id is not None
        }
        if placeholder_ids:
            placeholder_result = await db.execute(
                select(User).where(User.id.in_(placeholder_ids)).with_for_update()
            )
            placeholders = cast(list[User], placeholder_result.scalars().all())
            if {user.id for user in placeholders} != placeholder_ids or any(
                user.status is not UserStatus.DISABLED
                or not user.email.endswith("@placeholder.invalid")
                or not user.username.startswith("import_")
                for user in placeholders
            ):
                raise MainImportValidationError(
                    code="import_placeholder_conflict",
                    message="Import placeholder state is invalid.",
                )
            external_result = await db.execute(
                select(SeasonParticipant).where(
                    SeasonParticipant.user_id.in_(placeholder_ids),
                    SeasonParticipant.season_id != season.id,
                )
            )
            if external_result.scalars().first() is not None:
                raise MainImportValidationError(
                    code="import_placeholder_conflict",
                    message="Import placeholder has external season references.",
                )

        await write_audit_event(
            db,
            action="admin.midseason_import.discard",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_import",
            resource_id=import_record.id,
            request_id=request_id,
            metadata={"player_count": len(import_players)},
        )
        await db.execute(
            update(AuditLog)
            .where(AuditLog.season_id == season.id)
            .values(season_id=None)
        )

        submission_ids = select(SeasonResultSubmission.id).where(
            SeasonResultSubmission.season_id == season.id
        )
        deck_ids = select(SeasonDeck.id).where(SeasonDeck.season_id == season.id)
        bracket_ids = select(SeasonPlayoffBracket.id).where(
            SeasonPlayoffBracket.season_id == season.id
        )
        await db.execute(
            delete(SeasonResultSubmissionDeckCard).where(
                SeasonResultSubmissionDeckCard.submission_id.in_(submission_ids)
            )
        )
        await db.execute(
            delete(SeasonMatchResult).where(SeasonMatchResult.season_id == season.id)
        )
        await db.execute(
            delete(SeasonResultSubmission).where(
                SeasonResultSubmission.season_id == season.id
            )
        )
        await db.execute(
            delete(SeasonPlayoffMatch).where(
                SeasonPlayoffMatch.bracket_id.in_(bracket_ids)
            )
        )
        await db.execute(
            delete(SeasonPlayoffSeed).where(
                SeasonPlayoffSeed.bracket_id.in_(bracket_ids)
            )
        )
        await db.execute(
            delete(SeasonPlayoffBracket).where(
                SeasonPlayoffBracket.season_id == season.id
            )
        )
        await db.execute(delete(SeasonMatch).where(SeasonMatch.season_id == season.id))
        await db.execute(
            delete(SeasonScheduleParticipant).where(
                SeasonScheduleParticipant.schedule_id.in_(
                    select(SeasonSchedule.id).where(SeasonSchedule.season_id == season.id)
                )
            )
        )
        await db.execute(
            delete(SeasonScheduleRound).where(
                SeasonScheduleRound.schedule_id.in_(
                    select(SeasonSchedule.id).where(SeasonSchedule.season_id == season.id)
                )
            )
        )
        await db.execute(
            delete(SeasonSchedule).where(SeasonSchedule.season_id == season.id)
        )
        await db.execute(
            delete(SeasonDeckCard).where(SeasonDeckCard.season_deck_id.in_(deck_ids))
        )
        await db.execute(delete(SeasonDeck).where(SeasonDeck.season_id == season.id))
        await db.execute(
            delete(SeasonCardPoolWeeklyIntakeEntry).where(
                SeasonCardPoolWeeklyIntakeEntry.season_id == season.id
            )
        )
        await db.execute(
            delete(SeasonCardPoolEntry).where(SeasonCardPoolEntry.season_id == season.id)
        )
        await db.execute(delete(Notification).where(Notification.season_id == season.id))
        await db.execute(delete(SeasonInvite).where(SeasonInvite.season_id == season.id))
        await db.execute(
            delete(SeasonWeeklySnapshot).where(SeasonWeeklySnapshot.season_id == season.id)
        )
        await db.execute(
            delete(SeasonFinalSnapshot).where(SeasonFinalSnapshot.season_id == season.id)
        )
        await db.execute(
            delete(SeasonHistoryEvent).where(SeasonHistoryEvent.season_id == season.id)
        )
        await db.execute(
            delete(SeasonAdditionalSet).where(SeasonAdditionalSet.season_id == season.id)
        )
        await db.execute(
            delete(SeasonImportPlayer).where(
                SeasonImportPlayer.import_id == import_record.id
            )
        )
        await db.execute(delete(SeasonImport).where(SeasonImport.id == import_record.id))
        await db.execute(
            delete(SeasonParticipant).where(SeasonParticipant.season_id == season.id)
        )
        await db.execute(delete(Season).where(Season.id == season.id))
        await db.flush()

        participant_user_ids = {participant.user_id for participant in participants}
        if participant_user_ids:
            await _sync_profile_vault_floors(
                db,
                user_ids=tuple(participant_user_ids),
                timestamp=datetime.now(UTC),
            )
        if placeholder_ids:
            await db.execute(delete(User).where(User.id.in_(placeholder_ids)))
        await db.commit()
        return DiscardedMainImport(import_id=import_record.id, season_id=season.id)
    except IntegrityError as exc:
        await db.rollback()
        raise MainImportValidationError(
            code="import_discard_conflict",
            message="Import discard conflicts with related data.",
        ) from exc
    except Exception:
        await db.rollback()
        raise


async def finalize_main_import(
    db: ImportDbSession,
    *,
    import_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    request_id: str | None = None,
) -> FinalizedMainImport:
    try:
        import_result = await db.execute(
            select(SeasonImport)
            .where(SeasonImport.id == import_id)
            .with_for_update()
        )
        import_record = cast(SeasonImport | None, import_result.scalars().first())
        if import_record is None:
            raise MainImportNotFoundError()
        if import_record.status == "finalized":
            return FinalizedMainImport(
                import_id=import_record.id,
                season_id=import_record.season_id,
                idempotent=True,
            )
        if import_record.status != "ready":
            raise MainImportValidationError(
                code="import_not_ready",
                message="Every player pool must be complete before finalization.",
            )

        season_result = await db.execute(
            select(Season)
            .where(
                Season.id == import_record.season_id,
                Season.is_hidden_import.is_(True),
            )
            .with_for_update()
        )
        season = cast(Season | None, season_result.scalars().first())
        if season is None or season.status is not SeasonStatus.DRAFT:
            raise MainImportValidationError(
                code="import_season_conflict",
                message="Imported season is not a hidden draft.",
            )

        players_result = await db.execute(
            select(SeasonImportPlayer)
            .where(SeasonImportPlayer.import_id == import_record.id)
            .with_for_update()
        )
        import_players = cast(
            list[SeasonImportPlayer],
            players_result.scalars().all(),
        )
        if not import_players or any(
            player.pool_digest is None
            or (
                player.placeholder_user_id is not None
                and player.mapped_at is None
            )
            for player in import_players
        ):
            raise MainImportValidationError(
                code="import_not_ready",
                message="Every player pool must be complete before finalization.",
            )

        participants_result = await db.execute(
            select(SeasonParticipant)
            .where(SeasonParticipant.season_id == season.id)
            .with_for_update()
        )
        participants = cast(
            list[SeasonParticipant],
            participants_result.scalars().all(),
        )
        if (
            {player.participant_id for player in import_players}
            != {participant.id for participant in participants}
            or any(
                participant.status is not SeasonParticipantStatus.REMOVED
                for participant in participants
            )
        ):
            raise MainImportValidationError(
                code="import_roster_conflict",
                message="Imported roster state is invalid.",
            )

        schedule_result = await db.execute(
            select(SeasonSchedule)
            .where(
                SeasonSchedule.season_id == season.id,
                SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            )
            .with_for_update()
        )
        schedules = cast(list[SeasonSchedule], schedule_result.scalars().all())
        if len(schedules) != 1 or schedules[0].status is not SeasonScheduleStatus.DRAFT:
            raise MainImportValidationError(
                code="import_schedule_conflict",
                message="Imported schedule state is invalid.",
            )
        schedule = schedules[0]

        schedule_participants_result = await db.execute(
            select(SeasonScheduleParticipant)
            .where(SeasonScheduleParticipant.schedule_id == schedule.id)
            .with_for_update()
        )
        schedule_participants = cast(
            list[SeasonScheduleParticipant],
            schedule_participants_result.scalars().all(),
        )
        participant_by_id = {participant.id: participant for participant in participants}
        if {
            (record.season_participant_id, record.user_id)
            for record in schedule_participants
        } != {
            (participant.id, participant.user_id) for participant in participants
        }:
            raise MainImportValidationError(
                code="import_schedule_conflict",
                message="Imported schedule roster is invalid.",
            )

        rounds_result = await db.execute(
            select(SeasonScheduleRound)
            .where(SeasonScheduleRound.schedule_id == schedule.id)
            .with_for_update()
        )
        rounds = cast(list[SeasonScheduleRound], rounds_result.scalars().all())
        if not rounds or {round_record.round_number for round_record in rounds} != set(
            range(1, len(rounds) + 1)
        ):
            raise MainImportValidationError(
                code="import_schedule_conflict",
                message="Imported schedule rounds are invalid.",
            )

        matches_result = await db.execute(
            select(SeasonMatch)
            .where(
                SeasonMatch.season_id == season.id,
                SeasonMatch.schedule_id == schedule.id,
            )
            .with_for_update()
        )
        matches = cast(list[SeasonMatch], matches_result.scalars().all())
        round_ids = {round_record.id for round_record in rounds}
        used_by_round: dict[uuid.UUID, set[uuid.UUID]] = {
            round_id: set() for round_id in round_ids
        }
        schedule_structure_invalid = False
        for match in matches:
            first = (
                participant_by_id.get(match.player_one_participant_id)
                if match.player_one_participant_id is not None
                else None
            )
            second = (
                participant_by_id.get(match.player_two_participant_id)
                if match.player_two_participant_id is not None
                else None
            )
            if (
                match.is_bye
                or match.round_id not in round_ids
                or first is None
                or second is None
                or first.id == second.id
                or match.player_one_user_id != first.user_id
                or match.player_two_user_id != second.user_id
            ):
                schedule_structure_invalid = True
                break
            used = used_by_round[match.round_id]
            if first.id in used or second.id in used:
                schedule_structure_invalid = True
                break
            used.update((first.id, second.id))
        if schedule_structure_invalid or any(
            used != set(participant_by_id) for used in used_by_round.values()
        ):
            raise MainImportValidationError(
                code="import_schedule_conflict",
                message="Imported schedule pairings are incomplete or invalid.",
            )

        results_result = await db.execute(
            select(SeasonMatchResult)
            .where(
                SeasonMatchResult.season_id == season.id,
                SeasonMatchResult.schedule_id == schedule.id,
            )
            .with_for_update()
        )
        results = cast(list[SeasonMatchResult], results_result.scalars().all())
        results_by_match = {result.match_id: result for result in results}
        completed_match_ids = {
            match.id for match in matches if match.status is SeasonMatchStatus.COMPLETED
        }
        if set(results_by_match) != completed_match_ids or any(
            (
                match.status is SeasonMatchStatus.COMPLETED
                and (
                    match.id not in results_by_match
                    or results_by_match[match.id].status
                    is not SeasonMatchResultStatus.CONFIRMED
                )
            )
            or (
                match.status is SeasonMatchStatus.SCHEDULED
                and match.id in results_by_match
            )
            or match.status
            not in {SeasonMatchStatus.COMPLETED, SeasonMatchStatus.SCHEDULED}
            for match in matches
        ):
            raise MainImportValidationError(
                code="import_results_conflict",
                message="Imported match results are incomplete or invalid.",
            )

        pool_result = await db.execute(
            select(SeasonCardPoolEntry)
            .where(SeasonCardPoolEntry.season_id == season.id)
            .with_for_update()
        )
        pool_entries = cast(list[SeasonCardPoolEntry], pool_result.scalars().all())
        pool_totals: dict[uuid.UUID, int] = {}
        for entry in pool_entries:
            pool_totals[entry.user_id] = pool_totals.get(entry.user_id, 0) + entry.quantity
        participant_user_ids = {participant.user_id for participant in participants}
        if set(pool_totals) != participant_user_ids or any(
            quantity <= 0 or quantity > MAX_POOL_TOTAL_QUANTITY
            for quantity in pool_totals.values()
        ):
            raise MainImportValidationError(
                code="import_pool_totals_invalid",
                message="Imported card pool totals are incomplete or invalid.",
            )

        user_result = await db.execute(
            select(User).where(User.id.in_(participant_user_ids)).with_for_update()
        )
        if {user.id for user in user_result.scalars().all()} != participant_user_ids:
            raise MainImportValidationError(
                code="import_roster_conflict",
                message="Imported roster account state is invalid.",
            )

        timestamp = datetime.now(UTC)
        await _sync_profile_vault_floors(
            db,
            user_ids=tuple(participant_user_ids),
            timestamp=timestamp,
        )
        for participant in participants:
            participant.status = SeasonParticipantStatus.ACTIVE
            participant.removed_at = None
            participant.removed_by_user_id = None
        schedule.status = SeasonScheduleStatus.PUBLISHED
        schedule.published_at = timestamp
        schedule.published_by_user_id = actor_user_id
        await db.flush()

        # publish_season can't see a hidden season. A rollback below restores the flag with the rest.
        season.is_hidden_import = False
        await db.flush()
        await publish_season(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=True,
            request_id=request_id,
            allow_historical_start=True,
            commit=False,
        )
        import_record.status = "finalized"
        import_record.finalized_at = timestamp
        import_record.finalized_by_user_id = actor_user_id
        await db.flush()
        await write_audit_event(
            db,
            action="admin.midseason_import.finalize",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_import",
            resource_id=import_record.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "player_count": len(participants),
                "pool_total_quantity": sum(pool_totals.values()),
                "match_count": len(matches),
            },
        )
        await db.commit()
        return FinalizedMainImport(
            import_id=import_record.id,
            season_id=season.id,
            idempotent=False,
        )
    except IntegrityError as exc:
        await db.rollback()
        raise MainImportValidationError(
            code="import_finalize_conflict",
            message="Import finalization conflicts with season data.",
        ) from exc
    except Exception:
        await db.rollback()
        raise


async def _sync_profile_vault_floors(
    db: ImportDbSession,
    *,
    user_ids: tuple[uuid.UUID, ...],
    timestamp: datetime,
) -> None:
    pool_result = await db.execute(
        select(SeasonCardPoolEntry)
        .where(SeasonCardPoolEntry.user_id.in_(user_ids))
        .with_for_update()
    )
    floors: dict[tuple[uuid.UUID, uuid.UUID], int] = {}
    for entry in cast(list[SeasonCardPoolEntry], pool_result.scalars().all()):
        key = (entry.user_id, entry.card_printing_id)
        floors[key] = floors.get(key, 0) + entry.quantity
    profile_result = await db.execute(
        select(ProfileVaultEntry)
        .where(ProfileVaultEntry.user_id.in_(user_ids))
        .with_for_update()
    )
    profiles = cast(list[ProfileVaultEntry], profile_result.scalars().all())
    for profile in profiles:
        floor = floors.pop((profile.user_id, profile.card_printing_id), 0)
        if floor == 0 and profile.personal_quantity == 0:
            await db.execute(
                delete(ProfileVaultEntry).where(ProfileVaultEntry.id == profile.id)
            )
        else:
            profile.season_floor_quantity = floor
            profile.updated_at = timestamp
    for (user_id, card_printing_id), floor in floors.items():
        db.add(
            ProfileVaultEntry(
                id=uuid.uuid4(),
                user_id=user_id,
                card_printing_id=card_printing_id,
                personal_quantity=0,
                season_floor_quantity=floor,
                created_at=timestamp,
                updated_at=timestamp,
            )
        )
    await db.flush()


async def map_imported_placeholder(
    db: ImportDbSession,
    *,
    import_player_id: uuid.UUID,
    target_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    request_id: str | None = None,
) -> PlaceholderMappingResult:
    try:
        initial_player_result = await db.execute(
            select(SeasonImportPlayer).where(SeasonImportPlayer.id == import_player_id)
        )
        initial_player = cast(
            SeasonImportPlayer | None,
            initial_player_result.scalars().first(),
        )
        if initial_player is None:
            raise MainImportNotFoundError()

        import_result = await db.execute(
            select(SeasonImport)
            .where(SeasonImport.id == initial_player.import_id)
            .with_for_update()
        )
        import_record = cast(SeasonImport | None, import_result.scalars().first())
        if import_record is None:
            raise MainImportNotFoundError()

        player_result = await db.execute(
            select(SeasonImportPlayer)
            .where(SeasonImportPlayer.id == import_player_id)
            .with_for_update()
        )
        import_player = cast(SeasonImportPlayer | None, player_result.scalars().first())
        if import_player is None or import_player.import_id != import_record.id:
            raise MainImportNotFoundError()

        participant_result = await db.execute(
            select(SeasonParticipant)
            .where(
                SeasonParticipant.id == import_player.participant_id,
                SeasonParticipant.season_id == import_record.season_id,
            )
            .with_for_update()
        )
        participant = cast(SeasonParticipant | None, participant_result.scalars().first())
        if participant is None or import_player.placeholder_user_id is None:
            raise MainImportValidationError(
                code="placeholder_mapping_unavailable",
                message="Import player is not an unmapped placeholder.",
            )

        target_result = await db.execute(
            select(User).where(User.id == target_user_id).with_for_update()
        )
        target_user = cast(User | None, target_result.scalars().first())
        if target_user is None or target_user.status is not UserStatus.ACTIVE:
            raise MainImportValidationError(
                code="mapping_target_unavailable",
                message="Mapping target is not an active account.",
            )
        if import_player.mapped_at is not None and participant.user_id == target_user.id:
            return PlaceholderMappingResult(
                import_player_id=import_player.id,
                target_user_id=target_user.id,
                idempotent=True,
            )
        placeholder_user_id = import_player.placeholder_user_id
        if import_player.mapped_at is not None or participant.user_id != placeholder_user_id:
            raise MainImportValidationError(
                code="placeholder_mapping_conflict",
                message="Import player identity no longer matches placeholder state.",
            )

        placeholder_result = await db.execute(
            select(User).where(User.id == placeholder_user_id).with_for_update()
        )
        placeholder_user = cast(User | None, placeholder_result.scalars().first())
        if (
            placeholder_user is None
            or placeholder_user.status is not UserStatus.DISABLED
            or not placeholder_user.email.endswith("@placeholder.invalid")
            or not placeholder_user.username.startswith("import_")
        ):
            raise MainImportValidationError(
                code="placeholder_mapping_conflict",
                message="Placeholder account state is invalid.",
            )

        conflict_result = await db.execute(
            select(SeasonParticipant).where(
                SeasonParticipant.season_id == import_record.season_id,
                SeasonParticipant.user_id == target_user.id,
                SeasonParticipant.id != participant.id,
            )
        )
        if conflict_result.scalars().first() is not None:
            raise MainImportValidationError(
                code="mapping_target_conflict",
                message="Target account already belongs to this season.",
            )

        schedule_ids = select(SeasonSchedule.id).where(
            SeasonSchedule.season_id == import_record.season_id
        )
        bracket_ids = select(SeasonPlayoffBracket.id).where(
            SeasonPlayoffBracket.season_id == import_record.season_id
        )
        updates: tuple[tuple[Any, Any, Any], ...] = (
            (
                SeasonScheduleParticipant,
                SeasonScheduleParticipant.user_id,
                SeasonScheduleParticipant.schedule_id.in_(schedule_ids),
            ),
            (SeasonMatch, SeasonMatch.player_one_user_id, SeasonMatch.season_id == import_record.season_id),
            (SeasonMatch, SeasonMatch.player_two_user_id, SeasonMatch.season_id == import_record.season_id),
            (SeasonMatch, SeasonMatch.bye_user_id, SeasonMatch.season_id == import_record.season_id),
            (
                SeasonResultSubmission,
                SeasonResultSubmission.user_id,
                SeasonResultSubmission.season_id == import_record.season_id,
            ),
            (
                SeasonResultSubmission,
                SeasonResultSubmission.winner_user_id,
                SeasonResultSubmission.season_id == import_record.season_id,
            ),
            (
                SeasonMatchResult,
                SeasonMatchResult.winner_user_id,
                SeasonMatchResult.season_id == import_record.season_id,
            ),
            (
                SeasonPlayoffBracket,
                SeasonPlayoffBracket.champion_user_id,
                SeasonPlayoffBracket.season_id == import_record.season_id,
            ),
            (
                SeasonPlayoffSeed,
                SeasonPlayoffSeed.user_id,
                SeasonPlayoffSeed.bracket_id.in_(bracket_ids),
            ),
            (
                SeasonPlayoffMatch,
                SeasonPlayoffMatch.player_one_user_id,
                SeasonPlayoffMatch.bracket_id.in_(bracket_ids),
            ),
            (
                SeasonPlayoffMatch,
                SeasonPlayoffMatch.player_two_user_id,
                SeasonPlayoffMatch.bracket_id.in_(bracket_ids),
            ),
            (
                SeasonPlayoffMatch,
                SeasonPlayoffMatch.winner_user_id,
                SeasonPlayoffMatch.bracket_id.in_(bracket_ids),
            ),
            (
                SeasonPlayoffMatch,
                SeasonPlayoffMatch.loser_user_id,
                SeasonPlayoffMatch.bracket_id.in_(bracket_ids),
            ),
            (
                SeasonCardPoolEntry,
                SeasonCardPoolEntry.user_id,
                SeasonCardPoolEntry.season_id == import_record.season_id,
            ),
            (
                SeasonCardPoolWeeklyIntakeEntry,
                SeasonCardPoolWeeklyIntakeEntry.user_id,
                SeasonCardPoolWeeklyIntakeEntry.season_id == import_record.season_id,
            ),
            (
                SeasonDeck,
                SeasonDeck.user_id,
                SeasonDeck.season_id == import_record.season_id,
            ),
            (
                Notification,
                Notification.user_id,
                Notification.season_id == import_record.season_id,
            ),
        )
        for model, column, scope in updates:
            await db.execute(
                update(model)
                .where(scope, column == placeholder_user_id)
                .values({column.key: target_user.id})
            )

        participant.user_id = target_user.id
        timestamp = datetime.now(UTC)
        import_player.mapped_at = timestamp
        import_player.mapped_by_user_id = actor_user_id
        await db.flush()
        if import_record.status == "finalized":
            await _sync_profile_vault_floors(
                db,
                user_ids=(placeholder_user_id, target_user.id),
                timestamp=timestamp,
            )
        await write_audit_event(
            db,
            action="admin.midseason_import.map_placeholder",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_import_player",
            resource_id=import_player.id,
            season_id=import_record.season_id,
            request_id=request_id,
            metadata={"target_user_id": str(target_user.id)},
        )
        await db.commit()
        return PlaceholderMappingResult(
            import_player_id=import_player.id,
            target_user_id=target_user.id,
            idempotent=False,
        )
    except IntegrityError as exc:
        await db.rollback()
        raise MainImportValidationError(
            code="placeholder_mapping_conflict",
            message="Placeholder mapping conflicts with season data.",
        ) from exc
    except Exception:
        await db.rollback()
        raise


@dataclass(frozen=True)
class _PoolImportContext:
    import_record: SeasonImport
    season: Season
    import_player: SeasonImportPlayer
    participant: SeasonParticipant
    allowed_printings: dict[tuple[str, str], str]
    current_quantities: dict[str, int]


async def _load_pool_import_context(
    db: ImportReadDbSession,
    *,
    import_player_id: uuid.UUID,
    for_update: bool = False,
) -> _PoolImportContext:
    player_result = await db.execute(
        select(SeasonImportPlayer).where(SeasonImportPlayer.id == import_player_id)
    )
    import_player = cast(SeasonImportPlayer | None, player_result.scalars().first())
    if import_player is None:
        raise MainImportNotFoundError()

    import_statement = select(SeasonImport).where(
        SeasonImport.id == import_player.import_id
    )
    if for_update:
        import_statement = import_statement.with_for_update()
    import_result = await db.execute(import_statement)
    import_record = cast(SeasonImport | None, import_result.scalars().first())
    if import_record is None:
        raise MainImportNotFoundError()
    if import_record.status == "finalized":
        raise MainImportValidationError(
            code="import_finalized",
            message="Finalized import pools cannot be replaced.",
        )
    if for_update:
        refreshed_player_result = await db.execute(
            select(SeasonImportPlayer)
            .where(SeasonImportPlayer.id == import_player_id)
            .with_for_update()
        )
        import_player = cast(
            SeasonImportPlayer | None,
            refreshed_player_result.scalars().first(),
        )
        if import_player is None or import_player.import_id != import_record.id:
            raise MainImportNotFoundError()

    season_result = await db.execute(
        select(Season).where(
            Season.id == import_record.season_id,
            Season.is_hidden_import.is_(True),
        )
    )
    season = cast(Season | None, season_result.scalars().first())
    if season is None:
        raise MainImportNotFoundError()

    participant_result = await db.execute(
        select(SeasonParticipant).where(
            SeasonParticipant.id == import_player.participant_id,
            SeasonParticipant.season_id == season.id,
        )
    )
    participant = cast(SeasonParticipant | None, participant_result.scalars().first())
    if participant is None:
        raise MainImportValidationError(
            code="import_player_conflict",
            message="Import player does not belong to this season.",
        )

    additional_result = await db.execute(
        select(SeasonAdditionalSet).where(SeasonAdditionalSet.season_id == season.id)
    )
    additional_sets = cast(
        list[SeasonAdditionalSet],
        additional_result.scalars().all(),
    )
    allowed_set_ids = {season.selected_set_id, *(record.set_id for record in additional_sets)}
    allowed_set_ids.discard(None)
    printing_result = await db.execute(
        select(CardPrinting, ScryfallSet.code)
        .join(ScryfallSet, ScryfallSet.id == CardPrinting.set_id)
        .where(
            CardPrinting.set_id.in_(allowed_set_ids),
            CardPrinting.is_allowed_for_beta.is_(True),
            ScryfallSet.is_allowed_for_beta.is_(True),
        )
    )
    printing_rows = cast(list[tuple[CardPrinting, str]], printing_result.all())
    allowed_printings = {
        (code.casefold(), card.collector_number.casefold()): str(card.id)
        for card, code in printing_rows
        if "nonfoil" in card.finishes
    }

    current_result = await db.execute(
        select(SeasonCardPoolEntry).where(
            SeasonCardPoolEntry.season_id == season.id,
            SeasonCardPoolEntry.user_id == participant.user_id,
        )
    )
    current_entries = cast(list[SeasonCardPoolEntry], current_result.scalars().all())
    return _PoolImportContext(
        import_record=import_record,
        season=season,
        import_player=import_player,
        participant=participant,
        allowed_printings=allowed_printings,
        current_quantities={
            str(entry.card_printing_id): entry.quantity for entry in current_entries
        },
    )


async def preview_imported_pool(
    db: ImportReadDbSession,
    *,
    import_player_id: uuid.UUID,
    content: bytes,
) -> PoolImportPreview:
    context = await _load_pool_import_context(
        db,
        import_player_id=import_player_id,
    )
    return preview_pool_import(
        content,
        allowed_printings=context.allowed_printings,
        current_quantities=context.current_quantities,
    )


async def replace_imported_pool(
    db: ImportDbSession,
    *,
    import_player_id: uuid.UUID,
    content: bytes,
    expected_digest: str,
    actor_user_id: uuid.UUID,
    request_id: str | None = None,
) -> PoolReplacementResult:
    try:
        context = await _load_pool_import_context(
            db,
            import_player_id=import_player_id,
            for_update=True,
        )
        preview = preview_pool_import(
            content,
            allowed_printings=context.allowed_printings,
            current_quantities=context.current_quantities,
        )
        if not preview.is_valid:
            raise MainImportValidationError(
                code="invalid_pool_import",
                message="Card pool failed validation.",
            )
        if not hmac.compare_digest(preview.digest, expected_digest):
            raise MainImportValidationError(
                code="import_digest_mismatch",
                message="Card pool file changed after preview.",
            )
        if (
            context.import_player.pool_digest == preview.digest
            and context.current_quantities == preview.quantities
        ):
            return PoolReplacementResult(
                digest=preview.digest,
                diff={"added": 0, "changed": 0, "removed": 0},
                idempotent=True,
            )

        all_players_result = await db.execute(
            select(SeasonImportPlayer).where(
                SeasonImportPlayer.import_id == context.import_record.id
            )
        )
        all_players = cast(
            list[SeasonImportPlayer],
            all_players_result.scalars().all(),
        )
        await db.execute(
            delete(SeasonCardPoolEntry).where(
                SeasonCardPoolEntry.season_id == context.season.id,
                SeasonCardPoolEntry.user_id == context.participant.user_id,
            )
        )
        await db.execute(
            delete(SeasonCardPoolWeeklyIntakeEntry).where(
                SeasonCardPoolWeeklyIntakeEntry.season_id == context.season.id,
                SeasonCardPoolWeeklyIntakeEntry.user_id == context.participant.user_id,
                SeasonCardPoolWeeklyIntakeEntry.week_number
                == context.import_record.card_pool_as_of_week,
                SeasonCardPoolWeeklyIntakeEntry.entry_type == "commissioner_adjustment",
            )
        )
        timestamp = datetime.now(UTC)
        for printing_id, quantity in preview.quantities.items():
            card_printing_uuid = uuid.UUID(printing_id)
            db.add(
                SeasonCardPoolEntry(
                    id=uuid.uuid4(),
                    season_id=context.season.id,
                    user_id=context.participant.user_id,
                    card_printing_id=card_printing_uuid,
                    finish=CardFinish.NONFOIL,
                    quantity=quantity,
                    created_at=timestamp,
                    updated_at=timestamp,
                )
            )
            db.add(
                SeasonCardPoolWeeklyIntakeEntry(
                    id=uuid.uuid4(),
                    season_id=context.season.id,
                    user_id=context.participant.user_id,
                    week_number=context.import_record.card_pool_as_of_week,
                    card_printing_id=card_printing_uuid,
                    finish=CardFinish.NONFOIL,
                    quantity_delta=quantity,
                    entry_type="commissioner_adjustment",
                    created_by_user_id=actor_user_id,
                    created_at=timestamp,
                )
            )
        context.import_player.pool_digest = preview.digest
        context.import_player.pool_uploaded_at = timestamp
        context.import_player.pool_uploaded_by_user_id = actor_user_id
        if all(
            record.id == context.import_player.id or record.pool_digest is not None
            for record in all_players
        ):
            context.import_record.status = "ready"
        await db.flush()
        await write_audit_event(
            db,
            action="admin.midseason_import.replace_pool",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_import_player",
            resource_id=context.import_player.id,
            season_id=context.season.id,
            request_id=request_id,
            metadata={
                "added": preview.diff["added"],
                "changed": preview.diff["changed"],
                "removed": preview.diff["removed"],
                "total_quantity": sum(preview.quantities.values()),
            },
        )
        await db.commit()
        return PoolReplacementResult(
            digest=preview.digest,
            diff=preview.diff,
            idempotent=False,
        )
    except IntegrityError as exc:
        await db.rollback()
        raise MainImportValidationError(
            code="pool_import_conflict",
            message="Card pool conflicts with existing data.",
        ) from exc
    except Exception:
        await db.rollback()
        raise


def preview_pool_import(
    content: bytes,
    *,
    allowed_printings: dict[tuple[str, str], str],
    current_quantities: dict[str, int],
) -> PoolImportPreview:
    errors: list[ImportErrorDetail] = []
    rows = _read_csv(name="card_pool.csv", content=content, errors=errors)
    quantities: dict[str, int] = {}
    seen: set[tuple[str, str]] = set()
    for row_number, row in enumerate(rows, 2):
        key = (row["set_code"].casefold(), row["collector_number"].casefold())
        if key in seen:
            errors.append(
                ImportErrorDetail(
                    "card_pool.csv",
                    "duplicate_printing",
                    "Each printing may appear only once.",
                    row_number,
                )
            )
            continue
        seen.add(key)
        printing_id = allowed_printings.get(key)
        if printing_id is None:
            errors.append(
                ImportErrorDetail(
                    "card_pool.csv",
                    "printing_not_allowed",
                    "Card printing is not available for this season.",
                    row_number,
                )
            )
            continue
        quantity = _positive_int(
            row,
            "quantity",
            file="card_pool.csv",
            row_number=row_number,
            errors=errors,
        )
        if quantity is not None:
            if quantity > MAX_POOL_QUANTITY:
                errors.append(
                    ImportErrorDetail(
                        "card_pool.csv",
                        "quantity_limit",
                        "Card quantity exceeds import limit.",
                        row_number,
                    )
                )
            else:
                quantities[printing_id] = quantity
    if not rows and not errors:
        errors.append(
            ImportErrorDetail(
                "card_pool.csv",
                "empty_pool",
                "Card pool requires at least one row.",
            )
        )
    if sum(quantities.values()) > MAX_POOL_TOTAL_QUANTITY:
        errors.append(
            ImportErrorDetail(
                "card_pool.csv",
                "pool_total_limit",
                "Card pool total exceeds import limit.",
            )
        )
    if errors:
        return PoolImportPreview(
            hashlib.sha256(content).hexdigest(),
            False,
            {},
            {"added": 0, "changed": 0, "removed": 0},
            tuple(errors[:MAX_ERRORS]),
        )
    current_ids = set(current_quantities)
    next_ids = set(quantities)
    diff = {
        "added": len(next_ids - current_ids),
        "changed": sum(
            current_quantities[printing_id] != quantities[printing_id]
            for printing_id in current_ids & next_ids
        ),
        "removed": len(current_ids - next_ids),
    }
    return PoolImportPreview(
        hashlib.sha256(content).hexdigest(),
        True,
        quantities,
        diff,
        (),
    )


__all__ = [
    "AppliedMainImport",
    "DiscardedMainImport",
    "FinalizedMainImport",
    "ImportDbSession",
    "ImportErrorDetail",
    "ImportFiles",
    "MainImportNotFoundError",
    "MainImportPlayerStatus",
    "MainImportPreview",
    "MainImportStatus",
    "MainImportValidationError",
    "ParsedMainImport",
    "PlaceholderMappingResult",
    "PoolImportPreview",
    "PoolReplacementResult",
    "apply_main_import",
    "discard_main_import",
    "finalize_main_import",
    "load_main_import_status",
    "map_imported_placeholder",
    "parse_multipart_import_files",
    "preview_imported_pool",
    "preview_main_import",
    "preview_pool_import",
    "replace_imported_pool",
    "validate_main_import_confirmation",
]
