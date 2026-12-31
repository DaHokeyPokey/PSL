from __future__ import annotations

import asyncio
import threading
import time
import uuid
import zlib
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from io import BytesIO
from pathlib import Path
from struct import pack
from types import SimpleNamespace
from typing import Any, cast

import pytest
from PIL import Image
from sqlalchemy import event, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, SeasonDeck, SeasonDeckCard
from app.modules.decks.services import SeasonDeckMatch
from app.modules.profile import avatars
from app.modules.profile import dashboard as profile_dashboard
from app.modules.profile import services as profile_services
from app.modules.profile.models import Title
from app.modules.seasons import dashboard as seasons_dashboard
from app.modules.seasons import shared as seasons_shared
from app.modules.seasons import snapshots as seasons_snapshots
from app.modules.seasons.models import (
    Season,
    SeasonAdditionalSet,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffBracketStatus,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.users.models import PriceCurrency, User, UserStatus
from app.modules.vault import models as vault_models
from app.modules.vault import profile_vault as vault_profile_vault
from app.modules.vault import services as vault_services
from tests.support.db_fakes import FakeExecuteResult
from tests.support.real_world import (
    MOTION_PHOTO_VIDEO,
    make_motion_photo_jpeg,
    make_ultra_hdr_jpeg,
)
from tests.support.sandbox_fakes import POSTGRESQL_DIALECT
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
    _season,
    _season_deck,
    _set_record,
    _user,
)


class FakeSession:
    def __init__(self, execute_results: list[list[object]] | None = None) -> None:
        self.execute_results = execute_results or []
        self.executed_statements: list[object] = []
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.executed_statements.append(statement)
        if not self.execute_results:
            return FakeExecuteResult([])
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


def make_user() -> User:
    return User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="player",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        price_currency="usd",
        email_verified_at=datetime(2026, 6, 3, 12, 0, tzinfo=UTC),
    )


def make_set_record(*, code: str = "dmu", name: str = "Dominaria United") -> ScryfallSet:
    return ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code=code,
        name=name,
        set_type="expansion",
        is_allowed_for_beta=True,
    )


def make_season(
    *,
    status: SeasonStatus = SeasonStatus.ACTIVE,
    selected_set_id: uuid.UUID | None = None,
) -> Season:
    return Season(
        id=uuid.uuid4(),
        name="Friday Sealed",
        slug="friday-sealed",
        status=status,
        created_by_user_id=uuid.uuid4(),
        selected_set_id=selected_set_id,
        secondary_selected_set_id=None,
        season_start_date=date(2026, 6, 6),
        week_start_day=WeekDay.SATURDAY,
        business_timezone="America/New_York",
        season_end_date=date(2026, 8, 29),
        playoff_start_date=date(2026, 9, 5),
        playoff_end_date=date(2026, 9, 12),
        playoff_slots=4,
        participant_limit=8,
        include_commissioner_as_member=False,
        deck_minimum_size=40,
        initial_pack_count=6,
        season_pack_count=15,
        secondary_season_pack_count=0,
        max_copies_per_card=None,
        created_at=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
    )


def make_card_printing(
    set_id: uuid.UUID,
    *,
    name: str,
    collector_number: str,
) -> CardPrinting:
    return CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=set_id,
        name=name,
        search_name=name.casefold(),
        collector_number=collector_number,
        image_uris={"small": "https://example.com/card.png"},
        finishes=["nonfoil", "foil"],
        is_allowed_for_beta=True,
    )


def make_profile_vault_entry(
    *,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    personal_quantity: int,
    season_floor_quantity: int,
    finish: CardFinish = CardFinish.NONFOIL,
) -> vault_models.ProfileVaultEntry:
    return vault_models.ProfileVaultEntry(
        id=uuid.uuid4(),
        user_id=user_id,
        card_printing_id=card_printing_id,
        finish=finish,
        personal_quantity=personal_quantity,
        season_floor_quantity=season_floor_quantity,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_profile_view(user: User) -> profile_services.ProfileView:
    return profile_services.ProfileView(
        user=user,
        available_titles=(),
        selected_title=None,
        avatar_url=None,
        current_season=profile_services.CurrentSeasonSummary(
            state="none",
            message="No active season",
        ),
        league_stats=profile_services.LeagueStatsSummary(),
        playoff_stats=profile_services.PlayoffStatsSummary(),
        vault_summary=profile_services.VaultSummary(),
        dashboard=profile_dashboard.ProfileDashboard(),
    )


def make_png(width: int, height: int, *, text: bytes | None = None) -> bytes:
    def chunk(tag: bytes, payload: bytes) -> bytes:
        return (
            len(payload).to_bytes(4, "big")
            + tag
            + payload
            + zlib.crc32(tag + payload).to_bytes(4, "big")
        )

    raw_rows = b"".join(b"\x00" + (b"\x00\x00\x00\xff" * width) for _ in range(height))
    header = b"\x89PNG\r\n\x1a\n"
    ihdr = pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw_rows)
    text_chunk = chunk(b"tEXt", b"Comment\x00" + text) if text is not None else b""
    return header + chunk(b"IHDR", ihdr) + text_chunk + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def make_jpeg(width: int, height: int) -> bytes:
    app0_payload = b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    sof0_payload = (
        b"\x08"
        + height.to_bytes(2, "big")
        + width.to_bytes(2, "big")
        + b"\x03\x01\x11\x00\x02\x11\x00\x03\x11\x00"
    )
    return (
        b"\xff\xd8"
        + b"\xff\xe0"
        + (len(app0_payload) + 2).to_bytes(2, "big")
        + app0_payload
        + b"\xff\xc0"
        + (len(sof0_payload) + 2).to_bytes(2, "big")
        + sof0_payload
        + b"\xff\xd9"
    )


def make_webp_vp8x(width: int, height: int, *, animated: bool = False) -> bytes:
    flags = b"\x02" if animated else b"\x00"
    return (
        b"RIFF"
        + (22).to_bytes(4, "little")
        + b"WEBP"
        + b"VP8X"
        + (10).to_bytes(4, "little")
        + flags
        + b"\x00\x00\x00"
        + (width - 1).to_bytes(3, "little")
        + (height - 1).to_bytes(3, "little")
    )


def make_decodable_image(
    image_format: str,
    *,
    width: int = 96,
    height: int = 96,
    exif_orientation: int | None = None,
) -> bytes:
    mode = "RGB" if image_format == "JPEG" else "RGBA"
    color = (255, 0, 0) if mode == "RGB" else (255, 0, 0, 255)
    image = Image.new(mode, (width, height), color)
    exif = image.getexif()
    if exif_orientation is not None:
        exif[274] = exif_orientation

    save_kwargs: dict[str, object] = {}
    if image_format == "JPEG":
        save_kwargs["quality"] = 95
    if exif_orientation is not None:
        save_kwargs["exif"] = exif.tobytes()

    output = BytesIO()
    image.save(output, format=image_format, **save_kwargs)
    return output.getvalue()


def make_noisy_jpeg(*, quality: int) -> bytes:
    image = Image.effect_noise((512, 512), 100).convert("RGB")
    output = BytesIO()
    image.save(output, format="JPEG", quality=quality)
    return output.getvalue()


def make_animated_image(image_format: str) -> bytes:
    mode = "RGB" if image_format == "JPEG" else "RGBA"
    color = (255, 0, 0) if mode == "RGB" else (255, 0, 0, 255)
    first = Image.new(mode, (96, 96), color)
    second = Image.new(mode, (96, 96), (0, 0, 255) if mode == "RGB" else (0, 0, 255, 255))
    output = BytesIO()
    first.save(
        output,
        format=image_format,
        save_all=True,
        append_images=[second],
        duration=10,
        loop=0,
    )
    return output.getvalue()


def test_inspect_avatar_upload_accepts_valid_png() -> None:
    inspection = profile_services.inspect_avatar_upload(
        data=make_png(64, 64),
        declared_content_type="image/png",
    )

    assert inspection.extension == "png"
    assert inspection.content_type == "image/png"
    assert (inspection.width, inspection.height) == (64, 64)


def test_inspect_avatar_upload_normalizes_image_jpg_to_jpeg() -> None:
    inspection = profile_services.inspect_avatar_upload(
        data=make_jpeg(128, 96),
        declared_content_type="image/jpg; charset=binary",
    )

    assert inspection.extension == "jpg"
    assert inspection.content_type == "image/jpeg"
    assert (inspection.width, inspection.height) == (128, 96)


def test_inspect_avatar_upload_accepts_valid_webp() -> None:
    inspection = profile_services.inspect_avatar_upload(
        data=make_webp_vp8x(80, 72),
        declared_content_type="image/webp",
    )

    assert inspection.extension == "webp"
    assert inspection.content_type == "image/webp"
    assert (inspection.width, inspection.height) == (80, 72)


@pytest.mark.parametrize(
    ("image_format", "content_type", "extension"),
    [
        ("PNG", "image/png", "png"),
        ("JPEG", "image/jpeg", "jpg"),
        ("WEBP", "image/webp", "webp"),
    ],
)
def test_normalize_avatar_upload_outputs_browser_served_image(
    image_format: str,
    content_type: str,
    extension: str,
    tmp_path: Path,
) -> None:
    upload_data = make_decodable_image(image_format)

    inspection, normalized_data = profile_services.normalize_avatar_upload(
        data=upload_data,
        declared_content_type=content_type,
    )

    assert inspection.extension == extension
    assert inspection.content_type == content_type
    assert (inspection.width, inspection.height) == (96, 96)
    assert normalized_data != upload_data

    stored_path = tmp_path / f"generated.{extension}"
    stored_path.write_bytes(normalized_data)
    served_path, served_content_type = avatars.stored_avatar_file(
        settings=Settings(profile_avatar_storage_dir=tmp_path),
        avatar_path=stored_path.name,
    )

    assert served_path == stored_path
    assert served_content_type == content_type
    with Image.open(BytesIO(normalized_data)) as image:
        assert image.format == image_format
        assert image.size == (96, 96)
        image.load()


def test_normalize_avatar_upload_accepts_under_limit_input_when_output_expands(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    upload_data = make_noisy_jpeg(quality=25)
    _, initial_normalized_data = profile_services.normalize_avatar_upload(
        data=upload_data,
        declared_content_type="image/jpeg",
    )
    assert len(initial_normalized_data) > len(upload_data)

    monkeypatch.setattr(avatars, "PROFILE_AVATAR_MAX_BYTES", len(upload_data) + 1)
    assert len(upload_data) <= avatars.PROFILE_AVATAR_MAX_BYTES

    _, normalized_data = profile_services.normalize_avatar_upload(
        data=upload_data,
        declared_content_type="image/jpeg",
    )

    assert len(normalized_data) > avatars.PROFILE_AVATAR_MAX_BYTES


@pytest.mark.parametrize(
    ("data", "content_type"),
    [
        (make_png(64, 64)[:-12], "image/png"),
        (make_decodable_image("JPEG")[:-2], "image/jpeg"),
        (make_decodable_image("WEBP")[:-1], "image/webp"),
        (make_png(64, 64) + b"trailing-polyglot", "image/png"),
        (make_decodable_image("JPEG") + b"trailing-polyglot\xff\xd9", "image/jpeg"),
        (make_png(64, 64).replace(b"IDAT", b"BADT", 1), "image/png"),
    ],
    ids=[
        "truncated-png",
        "truncated-jpeg",
        "truncated-webp",
        "png-polyglot",
        "jpeg-polyglot",
        "corrupt-png",
    ],
)
def test_normalize_avatar_upload_rejects_malformed_truncated_and_polyglot_inputs(
    data: bytes,
    content_type: str,
) -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.normalize_avatar_upload(
            data=data,
            declared_content_type=content_type,
        )

    assert exc_info.value.code == "avatar_invalid_image"


@pytest.mark.parametrize(
    ("image_format", "content_type"),
    [("PNG", "image/png"), ("WEBP", "image/webp")],
)
def test_normalize_avatar_upload_rejects_animated_images(
    image_format: str,
    content_type: str,
) -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.normalize_avatar_upload(
            data=make_animated_image(image_format),
            declared_content_type=content_type,
        )

    assert exc_info.value.code == "avatar_animated_not_allowed"


_PHONE_PHOTOS = pytest.mark.parametrize(
    "make_photo", [make_ultra_hdr_jpeg, make_motion_photo_jpeg], ids=["ultra-hdr", "motion-photo"]
)


@_PHONE_PHOTOS
def test_a_phone_photo_opens_as_its_96_by_72_first_image(make_photo: Callable[[], bytes]) -> None:
    data = make_photo()

    with Image.open(BytesIO(data)) as image:
        image.load()
        assert (image.format, image.size) == (
            ("MPO", (96, 72)) if make_photo is make_ultra_hdr_jpeg else ("JPEG", (96, 72))
        )
    assert (MOTION_PHOTO_VIDEO in data) is (make_photo is make_motion_photo_jpeg)


@pytest.mark.xfail(
    strict=True,
    raises=profile_services.ProfileValidationError,
    reason="#924: an Ultra HDR or motion photo from a phone is refused as an invalid image",
)
@_PHONE_PHOTOS
def test_normalize_avatar_upload_keeps_only_a_phone_photos_first_image(
    make_photo: Callable[[], bytes],
) -> None:
    inspection, normalized_data = profile_services.normalize_avatar_upload(
        data=make_photo(), declared_content_type="image/jpeg"
    )

    assert (inspection.content_type, inspection.width, inspection.height) == ("image/jpeg", 96, 72)
    with Image.open(BytesIO(normalized_data)) as image:
        image.load()
        assert (image.format, image.size, getattr(image, "n_frames", 1)) == ("JPEG", (96, 72), 1)
    assert b"ftyp" not in normalized_data


def test_normalize_avatar_upload_applies_orientation_and_strips_exif() -> None:
    inspection, normalized_data = profile_services.normalize_avatar_upload(
        data=make_decodable_image("JPEG", width=96, height=64, exif_orientation=6),
        declared_content_type="image/jpeg",
    )

    assert (inspection.width, inspection.height) == (64, 96)
    assert b"Exif" not in normalized_data
    with Image.open(BytesIO(normalized_data)) as image:
        image.load()
        assert image.size == (64, 96)
        assert image.getexif().get(274) is None


def test_normalize_avatar_upload_enforces_configured_decompression_bomb_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert Image.MAX_IMAGE_PIXELS == avatars.PROFILE_AVATAR_MAX_PIXELS
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 64 * 64)

    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.normalize_avatar_upload(
            data=make_png(96, 96),
            declared_content_type="image/png",
        )

    assert exc_info.value.code == "avatar_dimensions_too_large"


def test_inspect_avatar_upload_rejects_truncated_png() -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.inspect_avatar_upload(
            data=make_png(64, 64)[:-12],
            declared_content_type="image/png",
        )

    assert exc_info.value.code == "avatar_invalid_image"


def test_inspect_avatar_upload_rejects_excessive_dimensions() -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.inspect_avatar_upload(
            data=make_webp_vp8x(10_000, 10_000),
            declared_content_type="image/webp",
        )

    assert exc_info.value.code == "avatar_dimensions_too_large"


def test_inspect_avatar_upload_rejects_unsupported_declared_content_type() -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.inspect_avatar_upload(
            data=make_png(64, 64),
            declared_content_type="image/gif",
        )

    assert exc_info.value.code == "avatar_unsupported_type"


def test_inspect_avatar_upload_rejects_animated_png() -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.inspect_avatar_upload(
            data=make_animated_image("PNG"),
            declared_content_type="image/png",
        )

    assert exc_info.value.code == "avatar_animated_not_allowed"


def test_normalize_avatar_upload_accepts_still_png_with_actl_in_text_chunk() -> None:
    inspection, _ = profile_services.normalize_avatar_upload(
        data=make_png(64, 64, text=b"acTL"),
        declared_content_type="image/png",
    )

    assert (inspection.content_type, inspection.width, inspection.height) == (
        "image/png",
        64,
        64,
    )


def test_inspect_avatar_upload_rejects_png_with_broken_chunk_lengths() -> None:
    data = make_png(64, 64)
    # IHDR's length field claims 14 bytes instead of 13, so the chunk walk desyncs.
    data = data[:8] + (14).to_bytes(4, "big") + data[12:]

    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.inspect_avatar_upload(
            data=data,
            declared_content_type="image/png",
        )

    assert exc_info.value.code == "avatar_invalid_image"


def test_inspect_avatar_upload_rejects_animated_webp() -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.inspect_avatar_upload(
            data=make_webp_vp8x(80, 72, animated=True),
            declared_content_type="image/webp",
        )

    assert exc_info.value.code == "avatar_animated_not_allowed"


def test_inspect_avatar_upload_rejects_too_small_image() -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.inspect_avatar_upload(
            data=make_png(16, 16),
            declared_content_type="image/png",
        )

    assert exc_info.value.code == "avatar_too_small"


def test_inspect_avatar_upload_rejects_too_large_image() -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.inspect_avatar_upload(
            data=b"x" * (profile_services.PROFILE_AVATAR_MAX_BYTES + 1),
            declared_content_type="image/png",
        )

    assert exc_info.value.code == "avatar_too_large"


def test_current_round_changes_at_new_york_midnight() -> None:
    week_one = SeasonScheduleRound(round_number=1, round_start_date=date(2026, 6, 6))
    week_two = SeasonScheduleRound(round_number=2, round_start_date=date(2026, 6, 13))
    rounds = (week_one, week_two)
    # 03:59 UTC on Jun 13 is still 11:59 PM on Jun 12 in New York.
    before_midnight = datetime(2026, 6, 13, 3, 59, tzinfo=UTC)
    midnight = datetime(2026, 6, 13, 4, 0, tzinfo=UTC)

    # The profile's, the Card Pool table's and the pool pop-up's current week (#655).
    assert seasons_shared._current_round(rounds, now=before_midnight) is week_one
    assert seasons_shared._current_round(rounds, now=midnight) is week_two


def test_admin_profile_current_season_links_active_season_without_participation() -> None:
    user = make_user()
    set_record = make_set_record()
    season = make_season(selected_set_id=set_record.id)
    db = FakeSession(
        execute_results=[
            [season],
            [],
            [set_record],
        ]
    )

    result = asyncio.run(
        profile_services._build_current_season(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            actor_global_roles=(GlobalRole.ADMIN,),
        )
    )

    assert result.state == "current"
    assert result.season_id == season.id
    assert result.season_name == "Friday Sealed"
    assert result.allowed_set is set_record
    assert result.start_date == date(2026, 6, 6)
    assert result.deck_size == 40
    assert result.participant_limit == 8
    assert result.current_record is None
    assert result.opponent is None
    assert result.message == "Admin access."
    # The in-season progress is the player's own, so an admin who doesn't play sees none.
    assert result.season_progress is None


def test_profile_current_season_keeps_non_admin_nonparticipant_blocked() -> None:
    user = make_user()
    season = make_season()
    db = FakeSession(execute_results=[[season], []])

    result = asyncio.run(
        profile_services._build_current_season(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
        )
    )

    assert result.state == "not_participating"
    assert result.season_id is None
    assert result.message == "Not participating."
    assert result.season_progress is None


def test_profile_current_season_marks_this_rounds_bye_and_keeps_the_opponent() -> None:
    me, rival, resting = make_user(), make_user(), make_user()
    rival.username, rival.display_name = "rival", "Rival"
    resting.username, resting.display_name = "resting", "Resting"
    season = make_season()
    schedule = SeasonSchedule(id=uuid.uuid4(), season_id=season.id)
    week_one = SeasonScheduleRound(
        id=uuid.uuid4(), schedule_id=schedule.id, round_number=1, round_start_date=date(2026, 6, 6)
    )
    seats = {
        user.id: SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=user.id,
            role=SeasonParticipantRole.MEMBER,
            status=SeasonParticipantStatus.ACTIVE,
        )
        for user in (me, rival, resting)
    }
    matches = [
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            round_id=week_one.id,
            is_bye=False,
            player_one_participant_id=seats[me.id].id,
            player_two_participant_id=seats[rival.id].id,
            player_one_user_id=me.id,
            player_two_user_id=rival.id,
        ),
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            round_id=week_one.id,
            is_bye=True,
            bye_participant_id=seats[resting.id].id,
            bye_user_id=resting.id,
        ),
    ]

    def current_season_for(user: User) -> profile_services.CurrentSeasonSummary:
        db = FakeSession(
            execute_results=[
                [season],
                [seats[user.id]],
                [schedule],
                [week_one],
                [(seats[player.id], player) for player in (me, rival, resting)],
                list(matches),
                [],
            ]
        )
        return asyncio.run(
            profile_services._build_current_season(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                now=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
            )
        )

    on_bye = current_season_for(resting)
    assert on_bye.has_bye is True
    assert on_bye.opponent is None

    playing = current_season_for(me)
    assert playing.has_bye is False
    assert playing.opponent is not None
    assert playing.opponent.user_id == rival.id
    assert playing.opponent.display_name == "Rival"
    assert playing.opponent.match_id == matches[0].id


def test_admin_profile_current_season_links_upcoming_without_participation() -> None:
    user = make_user()
    set_record = make_set_record()
    season = make_season(status=SeasonStatus.SCHEDULED, selected_set_id=set_record.id)
    db = FakeSession(
        execute_results=[
            [],
            [season],
            [set_record],
        ]
    )

    result = asyncio.run(
        profile_services._build_current_season(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            actor_global_roles=(GlobalRole.ADMIN,),
        )
    )

    assert result.state == "upcoming"
    assert result.season_id == season.id
    assert result.season_name == "Friday Sealed"
    assert result.allowed_set is set_record
    assert result.start_date == date(2026, 6, 6)
    assert result.participant_limit == 8
    assert result.season_progress is None


def test_update_profile_changes_username_and_selected_title(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    title = Title(id=uuid.uuid4(), slug="champion", name="Champion")
    db = FakeSession(execute_results=[[], [title]])
    settings = Settings()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def fake_build_profile_view(
        *args: object,
        **kwargs: object,
    ) -> profile_services.ProfileView:
        del args, kwargs
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(profile_services, "_build_profile_view", fake_build_profile_view)

    result = asyncio.run(
        profile_services.update_profile(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            settings=settings,
            username="PlayerOne",
            selected_title_id=title.id,
            update_username=True,
            update_selected_title=True,
            request_id="req-123",
        )
    )

    assert result.user.username == "PlayerOne"
    assert user.selected_title_id == title.id
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_update_profile_rejects_unassigned_title(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    db = FakeSession(execute_results=[[]])

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)

    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        asyncio.run(
            profile_services.update_profile(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                settings=Settings(),
                selected_title_id=uuid.uuid4(),
                update_selected_title=True,
            )
        )

    assert exc_info.value.code == "title_not_assigned"
    assert db.rollback_count == 1


@pytest.mark.parametrize(
    ("constraint", "is_name_clash"),
    [
        # Another user took the name after the check (#598): the check's own refusal.
        ("users_username_lower_uq", True),
        ("users_username_uq", True),
        # Any other database error is no name clash and still raises.
        ("users_email_uq", False),
    ],
)
def test_a_username_change_maps_only_the_username_constraints_to_the_unavailable_refusal(
    monkeypatch: pytest.MonkeyPatch, constraint: str, is_name_clash: bool
) -> None:
    user = make_user()
    db = FakeSession(execute_results=[[]])  # the name is free at the check

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def racing_flush() -> None:
        raise IntegrityError(
            "UPDATE",
            {},
            Exception(f'duplicate key value violates unique constraint "{constraint}"'),
        )

    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(db, "flush", racing_flush)

    with pytest.raises(
        profile_services.ProfileValidationError if is_name_clash else IntegrityError
    ) as refusal:
        asyncio.run(
            profile_services.update_profile(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                settings=Settings(),
                username="PlayerOne",
                update_username=True,
            )
        )

    if is_name_clash:
        assert isinstance(refusal.value, profile_services.ProfileValidationError)
        assert (refusal.value.status_code, refusal.value.code, refusal.value.message) == (
            422,
            "username_unavailable",
            "Username is not available.",
        )
    assert (db.commit_count, db.rollback_count) == (0, 1)


def _update_timezone(
    monkeypatch: pytest.MonkeyPatch,
    user: User,
    db: FakeSession,
    **changes: Any,
) -> profile_services.ProfileView:
    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def fake_build_profile_view(
        *args: object,
        **kwargs: object,
    ) -> profile_services.ProfileView:
        del args, kwargs
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(profile_services, "_build_profile_view", fake_build_profile_view)
    return asyncio.run(
        profile_services.update_profile(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            settings=Settings(),
            request_id="req-tz",
            **changes,
        )
    )


def _timezone_audits(db: FakeSession) -> list[AuditLog]:
    return [
        item
        for item in db.added
        if isinstance(item, AuditLog) and item.action == "profile.timezone_update"
    ]


@pytest.mark.parametrize(
    ("before", "after"),
    [(None, "America/Los_Angeles"), ("America/Chicago", "Europe/Berlin"), ("Asia/Tokyo", None)],
)
def test_update_profile_saves_or_clears_the_timezone_and_audits_the_change(
    monkeypatch: pytest.MonkeyPatch,
    before: str | None,
    after: str | None,
) -> None:
    user = make_user()
    user.timezone = before
    db = FakeSession()

    _update_timezone(monkeypatch, user, db, timezone=after, update_timezone=True)

    assert user.timezone == after
    [audit] = _timezone_audits(db)
    assert audit.outcome is AuditOutcome.SUCCEEDED
    assert audit.actor_user_id == user.id
    assert audit.resource_id == user.id
    assert audit.metadata_json == {"timezone": {"before": before, "after": after}}
    assert db.commit_count == 1


def test_update_profile_with_the_same_timezone_writes_no_audit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.timezone = "America/Chicago"
    db = FakeSession()

    _update_timezone(monkeypatch, user, db, timezone="America/Chicago", update_timezone=True)

    assert user.timezone == "America/Chicago"
    assert db.added == []
    assert db.commit_count == 0


def test_update_profile_leaves_the_timezone_alone_when_it_is_not_sent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.timezone = "America/Chicago"
    db = FakeSession(execute_results=[[]])

    _update_timezone(monkeypatch, user, db, username="PlayerOne", update_username=True)

    assert user.timezone == "America/Chicago"
    assert _timezone_audits(db) == []


@pytest.mark.parametrize("timezone", ["Mars/Olympus_Mons", "america/chicago", "", "EST5EDT "])
def test_update_profile_rejects_an_unknown_timezone(
    monkeypatch: pytest.MonkeyPatch,
    timezone: str,
) -> None:
    user = make_user()
    db = FakeSession()

    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        _update_timezone(monkeypatch, user, db, timezone=timezone, update_timezone=True)

    assert exc_info.value.status_code == 422
    assert exc_info.value.code == "timezone_unknown"
    assert user.timezone is None
    assert db.added == []
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_get_avatar_file_uses_saved_avatar_path(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    avatar_file = tmp_path / "avatar.png"
    avatar_file.write_bytes(make_png(64, 64))
    user = make_user()
    user.avatar_path = avatar_file.name
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)

    path, content_type = asyncio.run(
        profile_services.get_avatar_file(
            cast(profile_services.ProfileDbSession, db),
            user_id=uuid.uuid4(),
            settings=settings,
        )
    )

    assert path == avatar_file
    assert content_type == "image/png"


def test_get_avatar_file_rejects_path_traversal(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    user = make_user()
    user.avatar_path = "../outside.png"
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)

    with pytest.raises(profile_services.ProfileAvatarNotFoundError):
        asyncio.run(
            profile_services.get_avatar_file(
                cast(profile_services.ProfileDbSession, db),
                user_id=uuid.uuid4(),
                settings=settings,
            )
        )


def test_get_avatar_file_rejects_missing_file(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    user = make_user()
    user.avatar_path = "missing.png"
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)

    with pytest.raises(profile_services.ProfileAvatarNotFoundError):
        asyncio.run(
            profile_services.get_avatar_file(
                cast(profile_services.ProfileDbSession, db),
                user_id=uuid.uuid4(),
                settings=settings,
            )
        )


def test_get_avatar_file_rejects_unsupported_suffix(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    avatar_file = tmp_path / "avatar.gif"
    avatar_file.write_bytes(b"gif-data")
    user = make_user()
    user.avatar_path = avatar_file.name
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)

    with pytest.raises(profile_services.ProfileAvatarNotFoundError):
        asyncio.run(
            profile_services.get_avatar_file(
                cast(profile_services.ProfileDbSession, db),
                user_id=uuid.uuid4(),
                settings=settings,
            )
        )


def test_upload_avatar_normalization_does_not_block_event_loop(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    user = make_user()
    db = FakeSession()
    started = threading.Event()
    started_at: list[float] = []

    def slow_normalize(
        *,
        data: bytes,
        declared_content_type: str | None,
    ) -> tuple[profile_services.AvatarInspection, bytes]:
        del data, declared_content_type
        started_at.append(time.monotonic())
        started.set()
        time.sleep(0.15)
        return (
            profile_services.AvatarInspection(
                extension="png",
                content_type="image/png",
                width=96,
                height=96,
            ),
            b"normalized",
        )

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def fake_write_audit_event(*args: object, **kwargs: object) -> None:
        del args, kwargs

    async def fake_build_profile_view(
        *args: object,
        **kwargs: object,
    ) -> profile_services.ProfileView:
        del args, kwargs
        return make_profile_view(user)

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "normalize_avatar_upload", slow_normalize)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(profile_services, "write_audit_event", fake_write_audit_event)
    monkeypatch.setattr(profile_services, "_build_profile_view", fake_build_profile_view)

    async def run_upload() -> None:
        upload_task = asyncio.create_task(
            profile_services.upload_avatar(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                settings=settings,
                data=b"avatar",
                declared_content_type="image/png",
            )
        )
        while not started.is_set():
            await asyncio.sleep(0)
        assert started_at
        await asyncio.sleep(0.02)
        assert time.monotonic() - started_at[0] < 0.1
        await upload_task

    asyncio.run(run_upload())


def test_upload_avatar_normalization_rejects_when_bound_is_busy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = threading.Event()
    release = threading.Event()

    def slow_normalize(
        *,
        data: bytes,
        declared_content_type: str | None,
    ) -> tuple[profile_services.AvatarInspection, bytes]:
        del data, declared_content_type
        started.set()
        release.wait(timeout=1)
        return (
            profile_services.AvatarInspection(
                extension="png",
                content_type="image/png",
                width=96,
                height=96,
            ),
            b"normalized",
        )

    monkeypatch.setattr(profile_services, "normalize_avatar_upload", slow_normalize)

    async def run_normalization() -> None:
        first_task = asyncio.create_task(
            profile_services._normalize_avatar_upload_for_request(
                data=b"avatar",
                declared_content_type="image/png",
            )
        )
        while not started.is_set():
            await asyncio.sleep(0)
        try:
            with pytest.raises(profile_services.ProfileAvatarBusyError):
                await profile_services._normalize_avatar_upload_for_request(
                    data=b"avatar",
                    declared_content_type="image/png",
                )
        finally:
            release.set()
        await first_task

    asyncio.run(run_normalization())


def test_upload_avatar_reencodes_png_before_persistence(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    previous_avatar = tmp_path / "previous.png"
    previous_avatar.write_bytes(make_png(64, 64))
    upload_data = make_png(96, 96)
    user = make_user()
    user.avatar_path = previous_avatar.name
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def fake_write_audit_event(*args: object, **kwargs: object) -> None:
        del args, kwargs

    async def fake_build_profile_view(
        *args: object,
        **kwargs: object,
    ) -> profile_services.ProfileView:
        del args, kwargs
        return make_profile_view(user)

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(profile_services, "write_audit_event", fake_write_audit_event)
    monkeypatch.setattr(profile_services, "_build_profile_view", fake_build_profile_view)

    asyncio.run(
        profile_services.upload_avatar(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            settings=settings,
            data=upload_data,
            declared_content_type="image/png",
            request_id="req-avatar-upload",
        )
    )

    assert db.commit_count == 1
    assert db.rollback_count == 0
    assert user.avatar_path is not None
    assert user.avatar_path != previous_avatar.name
    assert not previous_avatar.exists()
    stored_data = (tmp_path / user.avatar_path).read_bytes()
    assert stored_data != upload_data
    assert stored_data.startswith(b"\x89PNG\r\n\x1a\n")


def test_avatar_url_carries_the_stored_files_random_part_as_its_version() -> None:
    user_id = uuid.uuid4()

    url = avatars.avatar_url(f"{user_id}-0f1e2d3c4b5a69788796a5b4c3d2e1f0.png")

    assert url == "/api/v1/profile/me/avatar?v=0f1e2d3c4b5a69788796a5b4c3d2e1f0"
    assert avatars.avatar_url(None) is None


def test_each_avatar_upload_gets_a_new_avatar_url_version(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    user = make_user()
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def fake_write_audit_event(*args: object, **kwargs: object) -> None:
        del args, kwargs

    async def fake_build_profile_view(
        *args: object,
        **kwargs: object,
    ) -> profile_services.ProfileView:
        del args, kwargs
        return make_profile_view(user)

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(profile_services, "write_audit_event", fake_write_audit_event)
    monkeypatch.setattr(profile_services, "_build_profile_view", fake_build_profile_view)

    urls: list[str | None] = []
    for _ in range(2):
        asyncio.run(
            profile_services.upload_avatar(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                settings=settings,
                data=make_png(96, 96),
                declared_content_type="image/png",
            )
        )
        urls.append(avatars.avatar_url(user.avatar_path))

    assert urls[0] != urls[1]
    for url in urls:
        assert url is not None
        assert url.startswith("/api/v1/profile/me/avatar?v=")
        assert str(user.id) not in url


def test_upload_avatar_removes_new_file_when_audit_fails(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    user = make_user()
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def failing_write_audit_event(*args: object, **kwargs: object) -> None:
        del args, kwargs
        raise RuntimeError("audit failed")

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(profile_services, "write_audit_event", failing_write_audit_event)

    with pytest.raises(RuntimeError, match="audit failed"):
        asyncio.run(
            profile_services.upload_avatar(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                settings=settings,
                data=make_png(96, 96),
                declared_content_type="image/png",
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1
    assert not any(tmp_path.iterdir())


def test_upload_avatar_keeps_new_file_when_failure_follows_commit(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    previous_avatar = tmp_path / "previous.png"
    previous_avatar.write_bytes(make_png(64, 64))
    user = make_user()
    user.avatar_path = previous_avatar.name
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def fake_write_audit_event(*args: object, **kwargs: object) -> None:
        del args, kwargs

    async def failing_build_profile_view(
        *args: object,
        **kwargs: object,
    ) -> profile_services.ProfileView:
        del args, kwargs
        raise RuntimeError("profile view failed")

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(profile_services, "write_audit_event", fake_write_audit_event)
    monkeypatch.setattr(profile_services, "_build_profile_view", failing_build_profile_view)

    with pytest.raises(RuntimeError, match="profile view failed"):
        asyncio.run(
            profile_services.upload_avatar(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                settings=settings,
                data=make_png(96, 96),
                declared_content_type="image/png",
            )
        )

    assert db.commit_count == 1
    assert user.avatar_path is not None
    assert user.avatar_path != previous_avatar.name
    assert (tmp_path / user.avatar_path).is_file()
    assert not previous_avatar.exists()


def test_remove_avatar_deletes_previous_file_after_commit(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    previous_avatar = tmp_path / "previous.png"
    previous_avatar.write_bytes(make_png(64, 64))
    user = make_user()
    user.avatar_path = previous_avatar.name
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def fake_write_audit_event(*args: object, **kwargs: object) -> None:
        del args, kwargs

    async def fake_build_profile_view(
        *args: object,
        **kwargs: object,
    ) -> profile_services.ProfileView:
        del args, kwargs
        return make_profile_view(user)

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(profile_services, "write_audit_event", fake_write_audit_event)
    monkeypatch.setattr(profile_services, "_build_profile_view", fake_build_profile_view)

    asyncio.run(
        profile_services.remove_avatar(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            settings=settings,
            request_id="req-avatar-remove",
        )
    )

    assert db.commit_count == 1
    assert db.rollback_count == 0
    assert user.avatar_path is None
    assert not previous_avatar.exists()


async def _change_picture(
    change: str, db: object, *, user_id: uuid.UUID, settings: Settings
) -> profile_services.ProfileView:
    session = cast(profile_services.ProfileDbSession, db)
    if change == "remove":
        return await profile_services.remove_avatar(session, user_id=user_id, settings=settings)
    return await profile_services.upload_avatar(
        session,
        user_id=user_id,
        settings=settings,
        data=make_png(96, 96),
        declared_content_type="image/png",
    )


@pytest.mark.parametrize("change", ["upload", "remove"])
def test_a_picture_change_locks_the_player_and_deletes_the_picture_stored_now(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    change: str,
) -> None:
    for name in ("read-before.png", "stored-now.png"):
        (tmp_path / name).write_bytes(make_png(64, 64))

    async def fake_build_profile_view(
        *args: object, user: User, **kwargs: object
    ) -> profile_services.ProfileView:
        del args, kwargs
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "_build_profile_view", fake_build_profile_view)
    statements: list[Any] = []

    with Session(_cancel_cleanup_engine(), expire_on_commit=False) as session:
        _create_cancel_cleanup_sqlite_tables(session, (User,))
        user = make_user()
        user.avatar_path = "read-before.png"
        session.add(user)
        session.commit()
        # An overlapping change commits after this session's sign-in check read the player (#819).
        session.execute(
            update(User).values(avatar_path="stored-now.png"),
            execution_options={"synchronize_session": False},
        )
        session.commit()
        assert user.avatar_path == "read-before.png"
        event.listen(session, "do_orm_execute", lambda state: statements.append(state.statement))

        asyncio.run(
            _change_picture(
                change,
                SQLiteSeasonSession(session),
                user_id=user.id,
                settings=Settings(profile_avatar_storage_dir=tmp_path),
            )
        )

    kept = {"read-before.png"} if change == "remove" else {"read-before.png", user.avatar_path}
    assert {file.name for file in tmp_path.iterdir()} == kept
    (load,) = statements
    # Not FOR UPDATE, which would block writers that insert rows naming the player.
    assert str(load.compile(dialect=POSTGRESQL_DIALECT)).endswith("FOR NO KEY UPDATE")


def test_reading_a_picture_does_not_lock_the_player(tmp_path: Path) -> None:
    user = make_user()
    user.avatar_path = "stored.png"
    (tmp_path / "stored.png").write_bytes(make_png(64, 64))
    db = FakeSession([[user]])

    asyncio.run(
        profile_services.get_avatar_file(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            settings=Settings(profile_avatar_storage_dir=tmp_path),
        )
    )

    (load,) = cast(list[Any], db.executed_statements)
    assert "FOR " not in str(load.compile(dialect=POSTGRESQL_DIALECT))


@pytest.mark.parametrize("failing_call", ["execute", "commit"])
@pytest.mark.parametrize("change", ["upload", "remove"])
def test_a_picture_change_that_fails_at_its_lock_or_commit_keeps_only_the_old_picture(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    change: str,
    failing_call: str,
) -> None:
    user = make_user()
    user.avatar_path = "previous.png"
    (tmp_path / "previous.png").write_bytes(make_png(64, 64))
    db = FakeSession([[user]])

    async def fail(*args: object) -> None:
        del args
        raise RuntimeError(f"{failing_call} failed")

    monkeypatch.setattr(db, failing_call, fail)

    with pytest.raises(RuntimeError, match=f"{failing_call} failed"):
        asyncio.run(
            _change_picture(
                change,
                db,
                user_id=user.id,
                settings=Settings(profile_avatar_storage_dir=tmp_path),
            )
        )

    assert db.rollback_count == 1
    assert [file.name for file in tmp_path.iterdir()] == ["previous.png"]


def test_get_profile_vault_returns_saved_items_with_total_quantities() -> None:
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(
        set_record.id,
        name="Llanowar Stalker",
        collector_number="168",
    )
    entry = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=card.id,
        personal_quantity=2,
        season_floor_quantity=1,
    )
    db = FakeSession(execute_results=[[user], [(entry, card, set_record)]])

    get_profile_vault = getattr(profile_services, "get_profile_vault")
    result = asyncio.run(
        get_profile_vault(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
        )
    )

    assert result.owner.id == user.id
    assert len(result.items) == 1
    assert result.items[0].entry.personal_quantity == 2
    assert result.items[0].entry.season_floor_quantity == 1
    assert result.items[0].total_quantity == 3


def test_get_profile_vault_lists_each_cards_holds_by_running_season() -> None:
    user = make_user()
    set_record = make_set_record()
    held_card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    own_card = make_card_printing(set_record.id, name="Shivan Dragon", collector_number="10")
    held_entry = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=held_card.id,
        personal_quantity=0,
        season_floor_quantity=3,
    )
    held_foil_entry = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=held_card.id,
        personal_quantity=0,
        season_floor_quantity=4,
        finish=CardFinish.FOIL,
    )
    own_entry = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=own_card.id,
        personal_quantity=1,
        season_floor_quantity=0,
    )
    alpha_id = uuid.uuid4()
    beta_id = uuid.uuid4()
    db = FakeSession(
        execute_results=[
            [user],
            [
                (held_entry, held_card, set_record),
                (held_foil_entry, held_card, set_record),
                (own_entry, own_card, set_record),
            ],
            # The grouped holds query: one row per card, finish and running season (#577).
            [
                (held_card.id, CardFinish.NONFOIL, alpha_id, "Season Alpha", 2),
                (held_card.id, CardFinish.FOIL, alpha_id, "Season Alpha", 4),
                (held_card.id, CardFinish.NONFOIL, beta_id, "Season Beta", 1),
            ],
        ]
    )

    result = asyncio.run(
        vault_profile_vault.get_profile_vault(
            cast(vault_profile_vault.ProfileVaultDbSession, db),
            user_id=user.id,
        )
    )

    hold = vault_profile_vault.ProfileVaultSeasonHold
    # Each finish's row lists the seasons holding copies in that finish.
    assert [item.season_holds for item in result.items] == [
        (
            hold(season_id=alpha_id, season_name="Season Alpha", quantity=2),
            hold(season_id=beta_id, season_name="Season Beta", quantity=1),
        ),
        (hold(season_id=alpha_id, season_name="Season Alpha", quantity=4),),
        (),
    ]


def test_profile_vault_domain_exports_are_vault_owned() -> None:
    assert profile_services.ProfileVaultSaveItem is vault_profile_vault.ProfileVaultSaveItem
    assert profile_services.ProfileVaultEntryResult is vault_profile_vault.ProfileVaultEntryResult
    assert profile_services.ProfileVaultResult is vault_profile_vault.ProfileVaultResult
    assert callable(vault_profile_vault.get_profile_vault)
    assert callable(vault_profile_vault.save_profile_vault)


def test_save_profile_vault_replaces_personal_quantities_and_preserves_floor(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    removed_set = make_set_record(code="one", name="Phyrexia: All Will Be One")
    kept_set = make_set_record(code="bro", name="The Brothers' War")
    added_set = make_set_record(code="mom", name="March of the Machine")
    removed_card = make_card_printing(
        removed_set.id,
        name="Mandible Justiciar",
        collector_number="21",
    )
    kept_card = make_card_printing(
        kept_set.id,
        name="Thopter Architect",
        collector_number="69",
    )
    added_card = make_card_printing(
        added_set.id,
        name="Halo Hopper",
        collector_number="260",
    )
    removed_entry = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=removed_card.id,
        personal_quantity=2,
        season_floor_quantity=0,
    )
    kept_entry = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=kept_card.id,
        personal_quantity=0,
        season_floor_quantity=2,
    )
    db = FakeSession(
        execute_results=[
            [user],
            [removed_entry.id, kept_entry.id],  # the id-ordered row lock
            [
                (removed_entry, removed_card, removed_set),
                (kept_entry, kept_card, kept_set),
            ],
            [],  # no season holds
            [(added_card, added_set)],
        ]
    )

    async def fake_write_audit_event(*args: object, **kwargs: object) -> None:
        del args, kwargs

    monkeypatch.setattr(profile_services, "write_audit_event", fake_write_audit_event)

    save_item_cls = getattr(profile_services, "ProfileVaultSaveItem")
    save_profile_vault = getattr(profile_services, "save_profile_vault")
    # The version this client loaded matches the stored Vault.
    stored_version = vault_profile_vault.profile_vault_version([removed_entry, kept_entry])
    result = asyncio.run(
        save_profile_vault(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            items=[
                save_item_cls(card_printing_id=kept_card.id, personal_quantity=0),
                save_item_cls(card_printing_id=added_card.id, personal_quantity=1),
            ],
            vault_version=stored_version,
            request_id="req-456",
        )
    )

    assert db.commit_count == 1
    # The response carries the saved Vault's new version, for the client's next save.
    assert result.version != stored_version
    items_by_card_id = {item.card.id: item for item in result.items}
    assert set(items_by_card_id) == {kept_card.id, added_card.id}
    assert items_by_card_id[kept_card.id].entry.personal_quantity == 0
    assert items_by_card_id[kept_card.id].entry.season_floor_quantity == 2
    assert items_by_card_id[kept_card.id].total_quantity == 2
    assert items_by_card_id[added_card.id].entry.personal_quantity == 1
    assert items_by_card_id[added_card.id].entry.season_floor_quantity == 0
    assert items_by_card_id[added_card.id].total_quantity == 1


# A save with no version (its Vault never loaded) is refused too: it would wipe every copy it
# doesn't list (#627).
@pytest.mark.parametrize("sends_version", [True, False], ids=["older-version", "no-version"])
def test_save_profile_vault_refuses_a_save_made_against_an_older_vault_version(
    sends_version: bool,
) -> None:
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    # The client loaded 2 copies held by a running season ...
    loaded = make_profile_vault_entry(
        user_id=user.id, card_printing_id=card.id, personal_quantity=0, season_floor_quantity=2
    )
    loaded_version = vault_profile_vault.profile_vault_version([loaded]) if sends_version else None
    # ... then the season ended and moved them into the personal quantity.
    stored = make_profile_vault_entry(
        user_id=user.id, card_printing_id=card.id, personal_quantity=2, season_floor_quantity=0
    )
    db = FakeSession(
        execute_results=[
            [user],
            [stored.id],  # the id-ordered row lock
            [(stored, card, set_record)],
            [],  # no season holds
        ]
    )

    with pytest.raises(profile_services.ProfileServiceError) as exc_info:
        asyncio.run(
            profile_services.save_profile_vault(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                items=[],
                vault_version=loaded_version,
                request_id="req-stale",
            )
        )

    assert exc_info.value.status_code == 409
    assert exc_info.value.code == "profile_vault_stale"
    # Nothing was written: the stored copies are untouched and only the failure is audited.
    assert (stored.personal_quantity, stored.season_floor_quantity) == (2, 0)
    assert db.rollback_count == 1
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [log.metadata_json for log in audit_logs] == [
        {"reason": "profile_vault_stale", "item_count": 0}
    ]


@pytest.mark.parametrize("write", ["save", "import"])
def test_a_vault_write_locks_its_owner_for_no_key_update(write: str) -> None:
    # Weekly Add and finalize lock Vault rows, then insert rows naming the owner; a FOR UPDATE
    # owner lock would deadlock them (#546, #598). No owner here, so the write stops at the lock.
    db = FakeSession()
    session = cast(vault_profile_vault.ProfileVaultDbSession, db)
    owner_id = uuid.uuid4()
    write_call = (
        vault_profile_vault.save_profile_vault(
            session,
            user_id=owner_id,
            items=[],
            vault_version=vault_profile_vault.profile_vault_version([]),
        )
        if write == "save"
        else vault_profile_vault.import_profile_vault(
            session,
            user_id=owner_id,
            items=[vault_profile_vault.ProfileVaultImportItem(uuid.uuid4(), quantity=1)],
        )
    )

    with pytest.raises(vault_profile_vault.ProfileVaultNotFoundError):
        asyncio.run(write_call)

    owner_lock = str(cast(Any, db.executed_statements[0]).compile(dialect=POSTGRESQL_DIALECT))
    assert "FROM users" in owner_lock
    assert owner_lock.rstrip().endswith("FOR NO KEY UPDATE")


class _VaultRowClashSession(FakeSession):
    """Its first flush meets a Vault row another writer added for the same card and finish."""

    async def flush(self) -> None:
        await super().flush()
        if self.flush_count == 1:
            raise IntegrityError(
                "INSERT INTO profile_vault_entries",
                {},
                Exception(
                    "duplicate key value violates unique constraint "
                    '"profile_vault_entries_user_card_finish_uq"'
                ),
            )


@pytest.mark.parametrize("write", ["save", "import"])
def test_a_vault_write_whose_new_row_another_writer_added_gets_the_stale_refusal(
    write: str,
) -> None:
    # A pool write added the card's Vault row after this write read the Vault (#639).
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    if write == "save":
        db = _VaultRowClashSession(execute_results=[[user], [], [], [(card, set_record)]])
        write_call = vault_profile_vault.save_profile_vault(
            cast(vault_profile_vault.ProfileVaultDbSession, db),
            user_id=user.id,
            items=[vault_profile_vault.ProfileVaultSaveItem(card.id, personal_quantity=2)],
            vault_version=vault_profile_vault.profile_vault_version([]),
        )
    else:
        db = _VaultRowClashSession(execute_results=[[user], [(card.id, ["nonfoil"])], []])
        write_call = vault_profile_vault.import_profile_vault(
            cast(vault_profile_vault.ProfileVaultDbSession, db),
            user_id=user.id,
            items=[vault_profile_vault.ProfileVaultImportItem(card.id, quantity=2)],
        )

    with pytest.raises(vault_profile_vault.ProfileVaultStaleError):
        asyncio.run(write_call)

    assert db.rollback_count == 1
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [log.metadata_json["reason"] for log in audit_logs] == ["profile_vault_stale"]


def test_the_vault_version_changes_with_any_entry_and_not_with_row_order() -> None:
    user_id = uuid.uuid4()
    first_card, second_card = uuid.uuid4(), uuid.uuid4()

    def version(*quantities: tuple[uuid.UUID, int, int]) -> str:
        return vault_profile_vault.profile_vault_version(
            [
                make_profile_vault_entry(
                    user_id=user_id,
                    card_printing_id=card_id,
                    personal_quantity=personal,
                    season_floor_quantity=floor,
                )
                for card_id, personal, floor in quantities
            ]
        )

    loaded = version((first_card, 0, 2), (second_card, 1, 0))
    assert version((second_card, 1, 0), (first_card, 0, 2)) == loaded
    changed = {
        # A season end moves the 2 copies into the personal quantity: same total.
        "season end": version((first_card, 2, 0), (second_card, 1, 0)),
        # Weekly intake adds a season copy.
        "intake": version((first_card, 0, 3), (second_card, 1, 0)),
        # Another tab's save changes a personal quantity.
        "other save": version((first_card, 0, 2), (second_card, 2, 0)),
        # A season adds a card this client has never seen.
        "new card": version((first_card, 0, 2), (second_card, 1, 0), (uuid.uuid4(), 0, 1)),
    }
    assert loaded not in changed.values()
    assert len(set(changed.values())) == len(changed)


def test_save_profile_vault_audits_failed_duplicate_card_save() -> None:
    user = make_user()
    db = FakeSession(execute_results=[[user]])

    save_item_cls = getattr(profile_services, "ProfileVaultSaveItem")
    save_profile_vault = getattr(profile_services, "save_profile_vault")
    card_id = uuid.uuid4()

    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        asyncio.run(
            save_profile_vault(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                items=[
                    save_item_cls(card_printing_id=card_id, personal_quantity=1),
                    save_item_cls(card_printing_id=card_id, personal_quantity=2),
                ],
                vault_version=vault_profile_vault.profile_vault_version([]),
                request_id="req-789",
            )
        )

    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert exc_info.value.code == "duplicate_profile_vault_card"
    assert db.commit_count == 1
    assert db.rollback_count == 1
    assert len(audit_logs) == 1
    assert audit_logs[0].action == "user.profile_vault_save"
    assert audit_logs[0].outcome is AuditOutcome.FAILED
    assert audit_logs[0].actor_user_id == user.id
    assert audit_logs[0].resource_type == "user"
    assert audit_logs[0].resource_id == user.id
    assert audit_logs[0].request_id == "req-789"
    assert audit_logs[0].metadata_json == {
        "reason": "duplicate_profile_vault_card",
        "item_count": 2,
    }


def test_save_profile_vault_refuses_a_total_past_the_vault_bound_and_changes_nothing() -> None:
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    # A running season holds 1 copy, so 100,000 personal copies total one past the bound (#304).
    entry = make_profile_vault_entry(
        user_id=user.id, card_printing_id=card.id, personal_quantity=0, season_floor_quantity=1
    )
    db = FakeSession(
        execute_results=[
            [user],
            [entry.id],  # the id-ordered row lock
            [(entry, card, set_record)],
            [],  # no season holds
        ]
    )

    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        asyncio.run(
            profile_services.save_profile_vault(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                items=[
                    vault_profile_vault.ProfileVaultSaveItem(
                        card_printing_id=card.id, personal_quantity=100_000
                    )
                ],
                vault_version=vault_profile_vault.profile_vault_version([entry]),
                request_id="req-304",
            )
        )

    # The same 422 code import uses for an entry total past the bound.
    assert exc_info.value.status_code == 422
    assert exc_info.value.code == "import_vault_quantity_exceeded"
    assert (entry.personal_quantity, entry.season_floor_quantity) == (0, 1)
    assert db.rollback_count == 1
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [log.metadata_json for log in audit_logs] == [
        {"reason": "import_vault_quantity_exceeded", "item_count": 1}
    ]


def test_save_profile_vault_accepts_the_vault_bound_with_no_season_copies() -> None:
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    db = FakeSession(
        execute_results=[
            [user],
            [],  # the id-ordered row lock: the Vault is empty
            [],  # no entries
            [(card, set_record)],
        ]
    )

    result = asyncio.run(
        profile_services.save_profile_vault(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            items=[
                vault_profile_vault.ProfileVaultSaveItem(
                    card_printing_id=card.id, personal_quantity=100_000
                )
            ],
            vault_version=vault_profile_vault.profile_vault_version([]),
            request_id="req-304",
        )
    )

    assert db.commit_count == 1
    assert [item.total_quantity for item in result.items] == [100_000]


def _save_vault(
    db: FakeSession,
    user: User,
    *items: vault_profile_vault.ProfileVaultSaveItem,
    loaded: list[vault_models.ProfileVaultEntry] | None = None,
) -> vault_profile_vault.ProfileVaultResult:
    """Saves `items` over the Vault the client loaded: `loaded`, empty by default."""
    return asyncio.run(
        vault_profile_vault.save_profile_vault(
            cast(vault_profile_vault.ProfileVaultDbSession, db),
            user_id=user.id,
            items=list(items),
            vault_version=vault_profile_vault.profile_vault_version(loaded or []),
            request_id="req-577",
        )
    )


def test_save_profile_vault_keeps_each_finish_of_a_printing_apart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    nonfoil = make_profile_vault_entry(
        user_id=user.id, card_printing_id=card.id, personal_quantity=1, season_floor_quantity=0
    )
    foil = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=card.id,
        personal_quantity=2,
        season_floor_quantity=1,
        finish=CardFinish.FOIL,
    )
    db = FakeSession(
        execute_results=[
            [user],
            [nonfoil.id, foil.id],  # the id-ordered row lock
            [(nonfoil, card, set_record), (foil, card, set_record)],
            [],  # no season holds
        ]
    )
    audits: list[dict[str, object]] = []

    async def fake_write_audit_event(*args: object, **kwargs: object) -> None:
        del args
        audits.append(cast(dict[str, object], kwargs["metadata"]))

    monkeypatch.setattr(vault_profile_vault, "write_audit_event", fake_write_audit_event)

    save = vault_profile_vault.ProfileVaultSaveItem
    result = _save_vault(
        db,
        user,
        save(card_printing_id=card.id, personal_quantity=3),
        save(card_printing_id=card.id, personal_quantity=2, finish=CardFinish.FOIL),
        loaded=[nonfoil, foil],
    )

    # One printing in two finishes: two rows, and the foil one's save changes nothing.
    assert [(item.entry.finish, item.total_quantity) for item in result.items] == [
        (CardFinish.NONFOIL, 3),
        (CardFinish.FOIL, 3),
    ]
    assert (foil.personal_quantity, foil.season_floor_quantity) == (2, 1)
    # The audit names the finish of the row it changed.
    assert audits == [
        {
            "items": [
                {
                    "card_printing_id": str(card.id),
                    "finish": "nonfoil",
                    "personal_quantity": 3,
                    "season_floor_quantity": 0,
                    "total_quantity": 3,
                }
            ],
            "item_count": 1,
        }
    ]


def test_save_profile_vault_refuses_one_printing_and_finish_listed_twice() -> None:
    user = make_user()
    card_id = uuid.uuid4()
    db = FakeSession(execute_results=[[user]])
    save = vault_profile_vault.ProfileVaultSaveItem

    with pytest.raises(vault_profile_vault.ProfileVaultValidationError) as exc_info:
        _save_vault(
            db,
            user,
            save(card_printing_id=card_id, personal_quantity=1, finish=CardFinish.FOIL),
            save(card_printing_id=card_id, personal_quantity=2, finish=CardFinish.FOIL),
        )

    assert exc_info.value.code == "duplicate_profile_vault_card"


@pytest.mark.parametrize(
    ("finishes", "finish", "saved"),
    [
        (["nonfoil", "foil"], CardFinish.FOIL, True),
        (["foil"], CardFinish.NONFOIL, False),
        (["nonfoil"], CardFinish.ETCHED, False),
        # A printing with no finishes listed takes nonfoil, and only nonfoil.
        ([], CardFinish.NONFOIL, True),
        ([], CardFinish.FOIL, False),
    ],
)
def test_save_profile_vault_adds_a_card_only_in_a_finish_its_printing_comes_in(
    finishes: list[str], finish: CardFinish, saved: bool
) -> None:
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    card.finishes = finishes
    db = FakeSession(execute_results=[[user], [], [], [(card, set_record)]])
    item = vault_profile_vault.ProfileVaultSaveItem(
        card_printing_id=card.id, personal_quantity=1, finish=finish
    )

    if saved:
        result = _save_vault(db, user, item)
        assert [(item.entry.finish, item.total_quantity) for item in result.items] == [(finish, 1)]
        return
    with pytest.raises(vault_profile_vault.ProfileVaultValidationError) as exc_info:
        _save_vault(db, user, item)
    assert exc_info.value.code == "finish_not_available"
    assert db.rollback_count == 1


def test_save_profile_vault_saves_an_item_without_a_finish_as_nonfoil() -> None:
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    db = FakeSession(execute_results=[[user], [], [], [(card, set_record)]])

    result = _save_vault(
        db, user, vault_profile_vault.ProfileVaultSaveItem(card_printing_id=card.id, personal_quantity=2)
    )

    assert [item.entry.finish for item in result.items] == [CardFinish.NONFOIL]


def test_save_profile_vault_keeps_a_saved_finish_its_printing_no_longer_lists() -> None:
    # A later card sync dropped foil from the printing: the saved foil copies stay foil.
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    card.finishes = ["nonfoil"]
    foil = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=card.id,
        personal_quantity=1,
        season_floor_quantity=0,
        finish=CardFinish.FOIL,
    )
    db = FakeSession(execute_results=[[user], [foil.id], [(foil, card, set_record)], []])

    result = _save_vault(
        db,
        user,
        vault_profile_vault.ProfileVaultSaveItem(
            card_printing_id=card.id, personal_quantity=4, finish=CardFinish.FOIL
        ),
        loaded=[foil],
    )

    assert [(item.entry.finish, item.total_quantity) for item in result.items] == [
        (CardFinish.FOIL, 4)
    ]


@pytest.mark.parametrize("listed", [True, False], ids=["listed-at-0", "left-out"])
@pytest.mark.parametrize("held", [False, True], ids=["no-season-copies", "season-copies"])
def test_a_vault_save_deletes_a_card_it_takes_to_0_unless_a_season_still_holds_copies(
    listed: bool, held: bool
) -> None:
    world = _season_progress_world()
    _create_cancel_cleanup_sqlite_tables(
        world.db.session, models=(vault_models.ProfileVaultEntry, AuditLog)
    )
    # The world's running season holds 1 Lightning Bolt in the player's pool.
    card = world.bolt if held else _pool_card(world.main_set, "Island", "250")
    entry = make_profile_vault_entry(
        user_id=world.me.id,
        card_printing_id=card.id,
        personal_quantity=2,
        season_floor_quantity=1 if held else 0,
    )
    entry_id = entry.id
    _store_rows(world, card, entry)
    loaded = asyncio.run(vault_profile_vault.get_profile_vault(world.db, user_id=world.me.id))
    items = (
        [vault_profile_vault.ProfileVaultSaveItem(card_printing_id=card.id, personal_quantity=0)]
        if listed
        else []
    )

    saved = asyncio.run(
        vault_profile_vault.save_profile_vault(
            world.db, user_id=world.me.id, items=items, vault_version=loaded.version
        )
    )

    # Only the season's copies keep the row, at 0 personal copies (#918).
    kept = [(entry_id, 0, 1)] if held else []
    stored = world.db.session.scalars(select(vault_models.ProfileVaultEntry)).all()
    assert [(row.id, row.personal_quantity, row.season_floor_quantity) for row in stored] == kept
    assert [
        (item.entry.id, item.entry.personal_quantity, item.entry.season_floor_quantity)
        for item in saved.items
    ] == kept
    fresh = asyncio.run(vault_profile_vault.get_profile_vault(world.db, user_id=world.me.id))
    assert fresh.version == saved.version


def test_the_vault_version_changes_with_a_finish() -> None:
    user_id, card_id = uuid.uuid4(), uuid.uuid4()

    def version(finish: CardFinish) -> str:
        entry = make_profile_vault_entry(
            user_id=user_id,
            card_printing_id=card_id,
            personal_quantity=1,
            season_floor_quantity=0,
            finish=finish,
        )
        return vault_profile_vault.profile_vault_version([entry])

    assert version(CardFinish.NONFOIL) != version(CardFinish.FOIL)


def test_vault_summary_counts_a_printing_owned_in_two_finishes_once() -> None:
    session = Session(_cancel_cleanup_engine())
    _create_cancel_cleanup_sqlite_tables(
        session, models=(vault_models.ProfileVaultEntry, ProfileDeck)
    )
    user_id, card_id, other_card_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    session.add_all(
        [
            make_profile_vault_entry(
                user_id=user_id, card_printing_id=card_id, personal_quantity=1, season_floor_quantity=0
            ),
            make_profile_vault_entry(
                user_id=user_id,
                card_printing_id=card_id,
                personal_quantity=2,
                season_floor_quantity=0,
                finish=CardFinish.FOIL,
            ),
            make_profile_vault_entry(
                user_id=user_id,
                card_printing_id=other_card_id,
                personal_quantity=0,
                season_floor_quantity=1,
            ),
        ]
    )
    session.commit()

    summary = asyncio.run(
        profile_services._build_vault_summary(
            cast(profile_services.ProfileDbSession, SQLiteSeasonSession(session)),
            user_id=user_id,
        )
    )

    # Copies count every finish; different cards count printings (#577).
    assert (summary.cards_available, summary.unique_printings) == (4, 2)


def test_vault_summary_counts_the_players_profile_decks() -> None:
    # The vault totals, then the profile deck count (#260).
    db = FakeSession(execute_results=[[(12, 5)], [3]])

    summary = asyncio.run(
        profile_services._build_vault_summary(
            cast(profile_services.ProfileDbSession, db),
            user_id=uuid.uuid4(),
        )
    )

    assert (summary.cards_available, summary.unique_printings, summary.decks_created) == (12, 5, 3)
    assert summary.cards_available_display == "12 (5)"


def test_vault_summary_counts_decks_and_not_collections() -> None:
    # A Collection is a ProfileDeck row too; "Decks Created" counts decks only (#645).
    session = Session(_cancel_cleanup_engine())
    _create_cancel_cleanup_sqlite_tables(
        session, models=(vault_models.ProfileVaultEntry, ProfileDeck)
    )
    user_id = uuid.uuid4()
    session.add_all(
        [
            *(
                ProfileDeck(user_id=user_id, name=f"Deck {n}", minimum_legal_card_count=40)
                for n in range(2)
            ),
            *(
                ProfileDeck(user_id=user_id, name=f"Collection {n}", is_collection=True)
                for n in range(3)
            ),
        ]
    )
    session.commit()

    summary = asyncio.run(
        profile_services._build_vault_summary(
            cast(profile_services.ProfileDbSession, SQLiteSeasonSession(session)),
            user_id=user_id,
        )
    )

    assert summary.decks_created == 2


def make_match_record(
    *,
    won: bool,
    season_id: uuid.UUID | None = None,
    round_label: str = "Week 1",
    is_playoff: bool = False,
    opponent_user_id: uuid.UUID | None = None,
    opponent_display_name: str = "Rival",
    is_forfeit: bool = False,
    game_wins: int | None = None,
    game_losses: int | None = None,
) -> profile_dashboard.ProfileMatchRecord:
    return profile_dashboard.ProfileMatchRecord(
        match_id=uuid.uuid4(),
        season_id=season_id or uuid.uuid4(),
        season_name="Friday Sealed",
        round_label=round_label,
        is_playoff=is_playoff,
        opponent_user_id=opponent_user_id or uuid.uuid4(),
        opponent_display_name=opponent_display_name,
        won=won,
        is_forfeit=is_forfeit,
        game_wins=(2 if won else 1) if game_wins is None else game_wins,
        game_losses=(1 if won else 2) if game_losses is None else game_losses,
    )


def make_deck_match(
    *,
    won: bool,
    game_wins: int,
    game_losses: int,
    played_at: datetime = datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
    deck_name: str = "Main",
    current_deck_name: str | None = None,
    season_id: uuid.UUID | None = None,
    recorded_deck_id: uuid.UUID | None = None,
) -> SeasonDeckMatch:
    return SeasonDeckMatch(
        current_deck_name=current_deck_name,
        recorded_deck_id=recorded_deck_id,
        match_id=uuid.uuid4(),
        week_number=1,
        is_playoff=False,
        opponent_display_name="Rival",
        won=won,
        game_wins=game_wins,
        game_losses=game_losses,
        played_at=played_at,
        season_id=season_id or uuid.uuid4(),
        submission_id=uuid.uuid4(),
        deck_name=deck_name,
    )


def test_profile_streak_reads_the_last_ten_and_the_current_best_and_worst_streaks() -> None:
    records = [make_match_record(won=outcome == "W") for outcome in "WWLLLWWWWLWW"]

    assert profile_dashboard._streak_summary(records) == profile_dashboard.ProfileStreakSummary(
        recent_results=("L", "L", "L", "W", "W", "W", "W", "L", "W", "W"),
        current_streak_result="W",
        current_streak=2,
        best_win_streak=4,
        worst_losing_streak=3,
    )
    losing = profile_dashboard._streak_summary(
        [make_match_record(won=outcome == "W") for outcome in "WLL"]
    )
    assert (losing.current_streak_result, losing.current_streak) == ("L", 2)
    assert profile_dashboard._streak_summary([]) == profile_dashboard.ProfileStreakSummary()


def test_toughest_opponent_needs_two_matches_and_breaks_ties_by_fewer_wins_then_name() -> None:
    ash, bree, cole, dana, eve = (uuid.uuid4() for _ in range(5))

    def against(
        opponent_id: uuid.UUID, name: str, *results: bool
    ) -> list[profile_dashboard.ProfileMatchRecord]:
        return [
            make_match_record(won=won, opponent_user_id=opponent_id, opponent_display_name=name)
            for won in results
        ]

    records = [
        # A single match is too few, however it went.
        *against(ash, "Ash", False),
        *against(bree, "Bree", False, True, False),
        *against(dana, "Dana", False, False),
        *against(cole, "Cole", False, False),
        # Never lost to.
        *against(eve, "Eve", True, True),
    ]

    assert profile_dashboard._toughest_opponent(records) == profile_dashboard.ProfileOpponentRecord(
        user_id=cole,
        display_name="Cole",
        wins=0,
        losses=2,
    )
    assert (
        profile_dashboard._toughest_opponent(
            [*against(ash, "Ash", False), *against(eve, "Eve", True, True)]
        )
        is None
    )


def test_recent_matches_are_the_last_five_newest_first_with_the_deck_used() -> None:
    records = [
        make_match_record(won=index % 2 == 0, round_label=f"Week {index + 1}") for index in range(6)
    ]
    # A forfeit names no deck; it is not among the deck stats' counted matches.
    records.append(
        make_match_record(
            won=True,
            round_label="Final",
            is_playoff=True,
            is_forfeit=True,
            game_wins=2,
            game_losses=0,
        )
    )
    deck_names: dict[uuid.UUID, str | None] = {
        records[5].match_id: "Main",
        records[3].match_id: "Spare",
    }

    # Spare was renamed since (#466).
    current_deck_names: dict[uuid.UUID, str | None] = {
        records[5].match_id: "Main",
        records[3].match_id: "Big Spare",
    }

    recent = profile_dashboard._recent_matches(
        records, deck_names=deck_names, current_deck_names=current_deck_names
    )

    assert [
        (match.record.round_label, match.deck_name, match.current_deck_name) for match in recent
    ] == [
        ("Final", None, None),
        ("Week 6", "Main", "Main"),
        ("Week 5", None, None),
        ("Week 4", "Spare", "Big Spare"),
        ("Week 3", None, None),
    ]


def test_season_history_rows_show_finish_record_and_playoff_result_oldest_first() -> None:
    me = make_user()
    rival, other = (
        User(
            id=uuid.uuid4(),
            email=f"{name}@example.com",
            username=name,
            password_hash="$argon2id$hash",
            status=UserStatus.ACTIVE,
        )
        for name in ("rival", "other")
    )
    set_record = make_set_record()
    spring = make_season(selected_set_id=set_record.id)
    spring.name = "Spring League"
    summer = make_season()
    summer.name = "Summer League"
    schedule_id = uuid.uuid4()
    seats = {
        user.id: SeasonParticipant(
            id=uuid.uuid4(),
            season_id=spring.id,
            user_id=user.id,
            role=SeasonParticipantRole.MEMBER,
            status=SeasonParticipantStatus.ACTIVE,
        )
        for user in (me, rival, other)
    }

    def regular_match(
        winner: User, loser: User, games: tuple[int, int]
    ) -> tuple[SeasonMatch, SeasonMatchResult]:
        match = SeasonMatch(
            id=uuid.uuid4(),
            season_id=spring.id,
            schedule_id=schedule_id,
            round_id=uuid.uuid4(),
            is_bye=False,
            player_one_participant_id=seats[winner.id].id,
            player_two_participant_id=seats[loser.id].id,
            player_one_user_id=winner.id,
            player_two_user_id=loser.id,
        )
        return match, SeasonMatchResult(
            id=uuid.uuid4(),
            season_id=spring.id,
            schedule_id=schedule_id,
            match_id=match.id,
            status=SeasonMatchResultStatus.CONFIRMED,
            winner_user_id=winner.id,
            player_one_game_wins=games[0],
            player_two_game_wins=games[1],
        )

    # Rival 2-0, me 1-1, other 0-2: the regular season finished 2nd of 3.
    regular = [
        regular_match(rival, me, (2, 1)),
        regular_match(me, other, (2, 0)),
        regular_match(rival, other, (2, 0)),
    ]
    records = [
        make_match_record(won=False, season_id=spring.id, game_wins=1, game_losses=2),
        make_match_record(won=True, season_id=spring.id, game_wins=2, game_losses=0),
        make_match_record(
            won=True,
            season_id=spring.id,
            is_playoff=True,
            round_label="Final",
            game_wins=2,
            game_losses=0,
        ),
        # A forfeit counts in the record but plays no games.
        make_match_record(
            won=True, season_id=spring.id, is_forfeit=True, game_wins=2, game_losses=0
        ),
    ]

    rows = profile_dashboard._season_history_rows(
        user_id=me.id,
        seasons=[(spring, set_record.name, set_record.code), (summer, None, None)],
        participants=[(seats[user.id], user) for user in (me, rival, other)],
        matches=[match for match, _ in regular],
        results=[result for _, result in regular],
        playoff_results={spring.id: "Champion"},
        records=records,
    )

    # The set's code too, for the Season tab's picker (#707).
    assert [
        (row.season_name, row.set_name, row.set_code, row.finish, row.playoff_result) for row in rows
    ] == [
        ("Spring League", "Dominaria United", set_record.code, "2nd of 3", "Champion"),
        ("Summer League", None, None, None, None),
    ]
    spring_record, summer_record = (row.record for row in rows)
    assert (
        spring_record.match_wins,
        spring_record.match_losses,
        spring_record.game_wins,
        spring_record.game_losses,
    ) == (3, 1, 5, 2)
    assert (spring_record.match_win_rate, spring_record.game_win_rate) == ("75%", "71%")
    assert (summer_record.matches_played, summer_record.match_win_rate) == (0, None)


def test_league_insights_count_colors_sweeps_and_the_toughest_opponent() -> None:
    main, spare = uuid.uuid4(), uuid.uuid4()
    counted = [
        (main, make_deck_match(won=True, game_wins=2, game_losses=0)),
        (main, make_deck_match(won=True, game_wins=2, game_losses=1)),
        (main, make_deck_match(won=False, game_wins=0, game_losses=2)),
        (spare, make_deck_match(won=True, game_wins=2, game_losses=0, deck_name="Spare")),
        (spare, make_deck_match(won=False, game_wins=1, game_losses=2, deck_name="Spare")),
    ]
    deck_matches = [deck_match for _, deck_match in counted]
    # Each match counts once per color of its submitted deck; the last one kept no deck snapshot.
    colors_by_submission = {
        deck_matches[0].submission_id: {"U", "R"},
        deck_matches[1].submission_id: {"R"},
        deck_matches[2].submission_id: {"R", "G"},
        deck_matches[3].submission_id: set(),
    }
    rival = uuid.uuid4()
    records = [
        make_match_record(won=False, opponent_user_id=rival, opponent_display_name="Rival"),
        make_match_record(won=False, opponent_user_id=rival, opponent_display_name="Rival"),
    ]

    insights = profile_dashboard._league_insights(
        records=records,
        deck_matches=deck_matches,
        colors_by_submission=colors_by_submission,
    )

    assert insights == profile_dashboard.ProfileInsights(
        most_played_color="R",
        most_played_color_matches=3,
        toughest_opponent=profile_dashboard.ProfileOpponentRecord(
            user_id=rival, display_name="Rival", wins=0, losses=2
        ),
        # Sweeps come from the match records, not the deck matches: two 1-2 losses.
        sweep_rate="0%",
        sweeps=0,
        sweep_matches=2,
    )
    most_played = profile_dashboard._most_played_deck(counted)
    assert most_played is not None and most_played[0] == main
    # Ties go in WUBRG order, and a deck with no colors counts as colorless.
    white, blue = (make_deck_match(won=True, game_wins=2, game_losses=1) for _ in range(2))
    assert profile_dashboard._most_played_color(
        [blue, white], {blue.submission_id: {"U"}, white.submission_id: {"W"}}
    ) == ("W", 1)
    assert profile_dashboard._most_played_color([white], {white.submission_id: set()}) == ("C", 1)
    assert profile_dashboard._league_insights(
        records=[], deck_matches=[], colors_by_submission={}
    ) == profile_dashboard.ProfileInsights()


def test_sweep_rate_counts_every_non_forfeit_result_with_or_without_a_deck() -> None:
    # Only the 2-0 win was submitted with a deck; the 1-2 loss was confirmed without one.
    deck_win = make_deck_match(won=True, game_wins=2, game_losses=0)
    records = [
        make_match_record(won=True, game_wins=2, game_losses=0),
        make_match_record(won=False, game_wins=1, game_losses=2),
        # A forfeit plays no games, so it is neither a sweep nor a sweep chance.
        make_match_record(won=True, is_forfeit=True, game_wins=2, game_losses=0),
    ]

    insights = profile_dashboard._league_insights(
        records=records,
        deck_matches=[deck_win],
        colors_by_submission={deck_win.submission_id: {"R"}},
    )

    assert (insights.sweep_rate, insights.sweeps, insights.sweep_matches) == ("50%", 1, 2)
    # Colors still come from the deck match alone: not the deckless match, not the forfeit.
    assert (insights.most_played_color, insights.most_played_color_matches) == ("R", 1)

    deckless = profile_dashboard._league_insights(
        records=records, deck_matches=[], colors_by_submission={}
    )

    assert (deckless.sweep_rate, deckless.sweeps, deckless.sweep_matches) == ("50%", 1, 2)
    assert deckless.most_played_color is None


def test_most_played_deck_breaks_ties_by_the_most_recent_match() -> None:
    older, newer = uuid.uuid4(), uuid.uuid4()
    counted = [
        (
            older,
            make_deck_match(
                won=True, game_wins=2, game_losses=0, played_at=datetime(2026, 6, 13, tzinfo=UTC)
            ),
        ),
        (
            newer,
            make_deck_match(
                won=False, game_wins=0, game_losses=2, played_at=datetime(2026, 6, 20, tzinfo=UTC)
            ),
        ),
    ]

    most_played = profile_dashboard._most_played_deck(counted)

    assert most_played is not None and most_played[0] == newer
    assert profile_dashboard._most_played_deck([]) is None


def _deleted_deck_matches(
    deck_name: str, *days: int, season_id: uuid.UUID, deck_id: uuid.UUID | None
) -> list[tuple[uuid.UUID | None, SeasonDeckMatch]]:
    # A deleted deck's matches count with no live deck id, under the name they stored and the
    # deck id they recorded (#511, D-149).
    return [
        (
            None,
            make_deck_match(
                won=True,
                game_wins=2,
                game_losses=0,
                played_at=datetime(2026, 6, day, tzinfo=UTC),
                deck_name=deck_name,
                season_id=season_id,
                recorded_deck_id=deck_id,
            ),
        )
        for day in days
    ]


def test_a_deleted_deck_can_be_the_most_played_deck() -> None:
    # Deleting a deck changes no history (D-146, AID-413).
    season_id = uuid.uuid4()
    gone = _deleted_deck_matches("Gone", 13, 20, season_id=season_id, deck_id=uuid.uuid4())
    counted = [
        *gone,
        (
            uuid.uuid4(),
            make_deck_match(
                won=False, game_wins=0, game_losses=2, played_at=datetime(2026, 6, 21, tzinfo=UTC)
            ),
        ),
    ]

    most_played = profile_dashboard._most_played_deck(counted)

    assert most_played == (None, [deck_match for _, deck_match in gone])


def test_a_renamed_deck_stays_the_most_played_once_deleted() -> None:
    # Deck A played twice as Old and twice as New; deck B three times, last. A is the most
    # played while it lives and after its delete: its results recorded one deck (D-149).
    season_id, a_id, b_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    a_deleted = [
        *_deleted_deck_matches("Old", 6, 7, season_id=season_id, deck_id=a_id),
        *_deleted_deck_matches("New", 13, 14, season_id=season_id, deck_id=a_id),
    ]
    a_matches = [deck_match for _, deck_match in a_deleted]
    b_live = [
        (b_id, deck_match)
        for _, deck_match in _deleted_deck_matches(
            "B", 20, 21, 22, season_id=season_id, deck_id=b_id
        )
    ]

    live = profile_dashboard._most_played_deck(
        [*[(a_id, deck_match) for deck_match in a_matches], *b_live]
    )
    deleted = profile_dashboard._most_played_deck([*a_deleted, *b_live])

    assert (live, deleted) == ((a_id, a_matches), (None, a_matches))


def test_deleted_decks_that_reused_a_name_stay_apart() -> None:
    # Two decks named Burn in turn, both deleted, and a live deck played twice, last. Merged
    # by name the Burns would be the most played; each is its own deck (D-149).
    season_id, live_id = uuid.uuid4(), uuid.uuid4()
    first = _deleted_deck_matches("Burn", 6, 7, season_id=season_id, deck_id=uuid.uuid4())
    second = _deleted_deck_matches("Burn", 13, season_id=season_id, deck_id=uuid.uuid4())
    live = [
        (live_id, deck_match)
        for _, deck_match in _deleted_deck_matches(
            "Control", 20, 21, season_id=season_id, deck_id=live_id
        )
    ]

    most_played = profile_dashboard._most_played_deck([*first, *second, *live])

    assert most_played == (live_id, [deck_match for _, deck_match in live])


def test_deleted_decks_without_a_recorded_id_group_by_their_stored_name() -> None:
    # A result an image without #511 took after 20261205_0041 ran has no recorded id; once its
    # deck is deleted, its stored name still keeps each deck apart, with no shared "no deck"
    # bucket.
    season_id = uuid.uuid4()
    burn = _deleted_deck_matches("Old Burn", 6, 13, season_id=season_id, deck_id=None)
    control = _deleted_deck_matches("Old Control", 20, season_id=season_id, deck_id=None)

    most_played = profile_dashboard._most_played_deck([*burn, *control])

    assert most_played == (None, [deck_match for _, deck_match in burn])


@pytest.mark.parametrize(
    ("current_deck_name", "shown"),
    [
        # Renamed: the spotlight, which is the most-played deck insight, shows the name now (#466).
        ("Izzet Control", "Izzet Control"),
        # The deck is gone: the name its last result was submitted with.
        (None, "Izzet Tempo"),
    ],
)
def test_the_deck_spotlight_shows_the_deck_name_now_or_its_last_stored_name(
    monkeypatch: pytest.MonkeyPatch, current_deck_name: str | None, shown: str
) -> None:
    async def no_metadata(db: object, *, deck_ids: object) -> dict[uuid.UUID, object]:
        return {}

    monkeypatch.setattr(profile_dashboard, "_load_season_deck_summary_metadata", no_metadata)
    played = make_deck_match(
        won=True,
        game_wins=2,
        game_losses=0,
        deck_name="Izzet Tempo",
        current_deck_name=current_deck_name,
    )

    spotlight = asyncio.run(
        profile_dashboard._load_deck_spotlight(
            cast(profile_services.ProfileDbSession, FakeSession()),
            counted=[(uuid.uuid4(), played)],
            season_names={},
        )
    )

    assert spotlight is not None and spotlight.name == shown


def test_profile_dashboard_is_empty_for_a_new_player() -> None:
    db = FakeSession()

    dashboard = asyncio.run(
        profile_dashboard.build_profile_dashboard(
            cast(profile_services.ProfileDbSession, db),
            user_id=uuid.uuid4(),
        )
    )

    assert dashboard == profile_dashboard.ProfileDashboard()


def test_current_season_progress_is_empty_before_the_schedule_is_published() -> None:
    me = make_user()
    season = make_season()
    seat = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=me.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
    )
    db = FakeSession(execute_results=[[season], [seat]])

    result = asyncio.run(
        profile_services._build_current_season(
            cast(profile_services.ProfileDbSession, db),
            user_id=me.id,
        )
    )

    assert result.current_record == "0-0"
    # No set to count from, so no pool progress either.
    assert result.season_progress == profile_dashboard.ProfileSeasonProgress()


# The in-season panel (#261) reads its matches, deck and pool with real SQL, so these run on SQLite.
_SEASON_PROGRESS_MODELS: tuple[Any, ...] = (
    User,
    ScryfallSet,
    CardPrinting,
    Season,
    SeasonAdditionalSet,
    SeasonParticipant,
    SeasonSchedule,
    SeasonScheduleRound,
    SeasonMatch,
    SeasonPlayoffMatch,
    SeasonMatchResult,
    SeasonResultSubmission,
    SeasonDeck,
    vault_models.SeasonCardPoolEntry,
    vault_models.SeasonCardPoolWeeklyIntakeEntry,
    vault_models.SeasonWeeklyAddReopening,
)
# The profile's Season and Decks tabs also read the finish, the playoffs and deck covers (#707).
_SEASON_DETAIL_MODELS: tuple[Any, ...] = (
    *_SEASON_PROGRESS_MODELS,
    SeasonPlayoffBracket,
    SeasonPlayoffSeed,
    SeasonDeckCard,
)


class _CountingSQLiteSession(SQLiteSeasonSession):
    """Counts the statements a build runs, to show it never runs one per match or week."""

    def __init__(self, session: Session) -> None:
        super().__init__(session)
        self.statement_count = 0

    async def execute(self, statement: Any) -> Any:
        self.statement_count += 1
        return await super().execute(statement)


def _pool_card(set_record: ScryfallSet, name: str, collector_number: str) -> CardPrinting:
    return CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=set_record.id,
        name=name,
        search_name=name.casefold(),
        collector_number=collector_number,
        is_allowed_for_beta=True,
    )


def _season_progress_world(
    *,
    status: SeasonStatus = SeasonStatus.ACTIVE,
    season_start_date: date | None = date(2026, 6, 6),
    models: tuple[Any, ...] = _SEASON_PROGRESS_MODELS,
) -> SimpleNamespace:
    """An active season on a main and a secondary set, with published regular-season and playoff
    schedules, a replaced old schedule, and season pools."""
    me = _user(username="me", display_name="Me")
    ash, bree, cole, dana = (
        _user(username=name.casefold(), email=f"{name.casefold()}@example.com", display_name=name)
        for name in ("Ash", "Bree", "Cole", "Dana")
    )
    # Shown by username.
    bree.display_name = None
    main_set = _set_record(code="mst", name="Main Set")
    secondary_set = _set_record(code="sst", name="Secondary Set")
    outside_set = _set_record(code="ost", name="Outside Set")
    season = _season(
        main_set.id,
        me.id,
        status=status,
        secondary_selected_set_id=secondary_set.id,
        season_start_date=season_start_date,
    )
    bolt = _pool_card(main_set, "Lightning Bolt", "1")
    bolt_variant = _pool_card(main_set, "Lightning Bolt", "301")
    growth = _pool_card(main_set, "Giant Growth", "2")
    opt = _pool_card(main_set, "Opt", "3")
    shock = _pool_card(secondary_set, "Shock", "1")
    elves = _pool_card(outside_set, "Llanowar Elves", "1")
    seats = {
        user.id: SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=user.id,
            role=SeasonParticipantRole.MEMBER,
            status=SeasonParticipantStatus.ACTIVE,
        )
        for user in (me, ash, bree, cole, dana)
    }
    regular, playoff, replaced = (
        SeasonSchedule(id=uuid.uuid4(), season_id=season.id, kind=kind, status=status)
        for kind, status in (
            (SeasonScheduleKind.REGULAR_SEASON, SeasonScheduleStatus.PUBLISHED),
            (SeasonScheduleKind.PLAYOFF, SeasonScheduleStatus.PUBLISHED),
            (SeasonScheduleKind.REGULAR_SEASON, SeasonScheduleStatus.REPLACED),
        )
    )
    weeks = [
        SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=regular.id,
            round_number=number,
            label=f"Week {number}",
            round_start_date=date(2026, 6, 6) + timedelta(weeks=number - 1),
        )
        for number in range(1, 6)
    ]
    semifinal, final = (
        SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=playoff.id,
            round_number=number,
            label=label,
            round_start_date=date(2026, 7, 11) + timedelta(weeks=number - 1),
        )
        for number, label in ((1, "Semifinal"), (2, "Final"))
    )
    old_week = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=replaced.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 6, 6),
    )

    def pool_entry(
        owner: User, card: CardPrinting, quantity: int
    ) -> vault_models.SeasonCardPoolEntry:
        return vault_models.SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=owner.id,
            card_printing_id=card.id,
            quantity=quantity,
        )

    pool = [
        pool_entry(me, bolt, 1),
        # A variant printing of a name the player owns counts once.
        pool_entry(me, bolt_variant, 2),
        pool_entry(me, shock, 1),
        # No copies left.
        pool_entry(me, growth, 0),
        # Outside the season's sets.
        pool_entry(me, elves, 3),
        # Another player's pool.
        pool_entry(ash, opt, 1),
    ]
    session = Session(_cancel_cleanup_engine())
    _create_cancel_cleanup_sqlite_tables(session, models=models)
    layers: list[list[object]] = [
        [me, ash, bree, cole, dana, main_set, secondary_set, outside_set],
        [season, bolt, bolt_variant, growth, opt, shock, elves],
        [
            *seats.values(),
            SeasonAdditionalSet(
                id=uuid.uuid4(), season_id=season.id, set_id=secondary_set.id, position=0
            ),
            regular,
            playoff,
            replaced,
            *pool,
        ],
        [*weeks, semifinal, final, old_week],
    ]
    for layer in layers:
        session.add_all(layer)
        session.flush()
    session.commit()
    return SimpleNamespace(
        db=_CountingSQLiteSession(session),
        season=season,
        main_set=main_set,
        bolt=bolt,
        me=me,
        ash=ash,
        bree=bree,
        cole=cole,
        dana=dana,
        seats=seats,
        weeks=weeks,
        playoff=playoff,
        semifinal=semifinal,
        final=final,
        old_week=old_week,
    )


def _store_rows(world: SimpleNamespace, *rows: object) -> None:
    world.db.session.add_all(rows)
    world.db.session.commit()


def _world_match(
    world: SimpleNamespace,
    round_record: SeasonScheduleRound,
    opponent: User,
    *,
    opponent_first: bool = False,
) -> SeasonMatch:
    first, second = (opponent, world.me) if opponent_first else (world.me, opponent)
    return SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=round_record.schedule_id,
        round_id=round_record.id,
        is_bye=False,
        player_one_participant_id=world.seats[first.id].id,
        player_two_participant_id=world.seats[second.id].id,
        player_one_user_id=first.id,
        player_two_user_id=second.id,
    )


def _world_bye(world: SimpleNamespace, round_record: SeasonScheduleRound) -> SeasonMatch:
    return SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=round_record.schedule_id,
        round_id=round_record.id,
        is_bye=True,
        bye_participant_id=world.seats[world.me.id].id,
        bye_user_id=world.me.id,
    )


def _world_result(
    world: SimpleNamespace,
    match: SeasonMatch,
    *,
    winner: User,
    games: tuple[int, int],
    status: SeasonMatchResultStatus = SeasonMatchResultStatus.CONFIRMED,
) -> SeasonMatchResult:
    """games is the player's score first."""
    mine, theirs = games
    me_first = match.player_one_user_id == world.me.id
    return SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=match.schedule_id,
        match_id=match.id,
        status=status,
        winner_user_id=winner.id,
        player_one_game_wins=mine if me_first else theirs,
        player_two_game_wins=theirs if me_first else mine,
    )


def _world_submission(
    world: SimpleNamespace,
    result: SeasonMatchResult,
    deck: SeasonDeck | None,
    submitted_at: datetime,
) -> SeasonResultSubmission:
    return SeasonResultSubmission(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=result.schedule_id,
        match_id=result.match_id,
        user_id=world.me.id,
        winner_user_id=result.winner_user_id,
        player_one_game_wins=result.player_one_game_wins,
        player_two_game_wins=result.player_two_game_wins,
        season_deck_id=deck.id if deck is not None else None,
        season_deck_name=deck.name if deck is not None else None,
        submitted_at=submitted_at,
    )


def _build_world_current_season(
    world: SimpleNamespace,
    *,
    now: datetime,
    user_id: uuid.UUID | None = None,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> profile_services.CurrentSeasonSummary:
    world.db.statement_count = 0
    return asyncio.run(
        profile_services._build_current_season(
            cast(profile_services.ProfileDbSession, world.db),
            user_id=world.me.id if user_id is None else user_id,
            actor_global_roles=actor_global_roles,
            now=now,
        )
    )


# A season published before its start date stays saved as SCHEDULED (#401).
@pytest.mark.parametrize("status", [SeasonStatus.SCHEDULED, SeasonStatus.ACTIVE])
def test_a_published_season_is_current_from_its_start_date_whatever_its_saved_status(
    status: SeasonStatus,
) -> None:
    world = _season_progress_world(status=status)
    week_one = _world_match(world, world.weeks[0], world.ash)
    _store_rows(world, week_one)
    _store_rows(world, _world_result(world, week_one, winner=world.me, games=(2, 1)))

    # Noon in New York on the start date.
    summary = _build_world_current_season(world, now=datetime(2026, 6, 6, 16, 0, tzinfo=UTC))

    assert (summary.state, summary.season_id) == ("current", world.season.id)
    assert summary.current_record == "1-0"
    assert summary.current_standing == "1st of 5"
    assert summary.opponent is not None
    assert summary.opponent.user_id == world.ash.id
    assert summary.season_progress is not None


def test_admins_and_non_members_see_a_started_scheduled_season_as_running() -> None:
    world = _season_progress_world(status=SeasonStatus.SCHEDULED)
    outsider_id = uuid.uuid4()
    now = datetime(2026, 6, 8, 12, 0, tzinfo=UTC)

    admin = _build_world_current_season(
        world, now=now, user_id=outsider_id, actor_global_roles=(GlobalRole.ADMIN,)
    )
    outsider = _build_world_current_season(world, now=now, user_id=outsider_id)

    assert (admin.state, admin.season_id, admin.message) == (
        "current",
        world.season.id,
        "Admin access.",
    )
    assert outsider.state == "not_participating"


def _next_season_world() -> SimpleNamespace:
    """The running season, and the next one scheduled with a newcomer, me and an admin in it, and
    a leaver whose seat in it was removed (#743)."""
    world = _season_progress_world()
    next_set = _set_record(code="nxt", name="Next Set")
    newcomer, admin, leaver = (
        _user(username=name.casefold(), email=f"{name.casefold()}@example.com", display_name=name)
        for name in ("Newcomer", "Admin", "Leaver")
    )
    next_season = _season(
        next_set.id,
        world.me.id,
        name="Next Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 9, 26),
        deck_minimum_size=60,
        participant_limit=12,
    )
    _store_rows(world, next_set, newcomer, admin, leaver)
    _store_rows(world, next_season)
    _store_rows(
        world,
        *(
            SeasonParticipant(
                id=uuid.uuid4(),
                season_id=next_season.id,
                user_id=user.id,
                role=SeasonParticipantRole.MEMBER,
                status=(
                    SeasonParticipantStatus.REMOVED
                    if user is leaver
                    else SeasonParticipantStatus.ACTIVE
                ),
            )
            for user in (newcomer, world.me, admin, leaver)
        ),
    )
    world.next_set, world.next_season = next_set, next_season
    world.newcomer, world.admin, world.leaver = newcomer, admin, leaver
    return world


_WHILE_THE_SEASON_RUNS = datetime(2026, 6, 8, 12, 0, tzinfo=UTC)


def test_a_player_only_in_the_next_season_gets_it_as_upcoming_while_another_season_runs() -> None:
    world = _next_season_world()

    summary = _build_world_current_season(
        world, now=_WHILE_THE_SEASON_RUNS, user_id=world.newcomer.id
    )

    assert (summary.state, summary.season_id, summary.season_name) == (
        "upcoming",
        world.next_season.id,
        "Next Season",
    )
    assert summary.allowed_set is not None
    assert summary.allowed_set.id == world.next_set.id
    assert summary.start_date == date(2026, 9, 26)
    assert (summary.deck_size, summary.participant_limit) == (60, 12)
    assert summary.message is None
    assert summary.current_record is None
    assert summary.season_progress is None
    # Home says which season runs meanwhile (#791, D-228).
    assert summary.running_season_name == world.season.name


@pytest.mark.parametrize(
    ("who", "roles", "expected"),
    [
        # In both seasons: the running one wins.
        ("me", (), ("current", "running", None)),
        # In neither, or only removed from the next one.
        ("stranger", (), ("not_participating", None, "Not participating.")),
        ("leaver", (), ("not_participating", None, "Not participating.")),
        # Admins keep their access to the running season, even when they joined the next one.
        ("admin", (GlobalRole.ADMIN,), ("current", "running", "Admin access.")),
    ],
)
def test_the_running_season_still_decides_for_everyone_else_while_the_next_one_waits(
    who: str,
    roles: tuple[GlobalRole, ...],
    expected: tuple[str, str | None, str | None],
) -> None:
    world = _next_season_world()
    user_id = uuid.uuid4() if who == "stranger" else getattr(world, who).id

    summary = _build_world_current_season(
        world, now=_WHILE_THE_SEASON_RUNS, user_id=user_id, actor_global_roles=roles
    )

    state, season, message = expected
    assert (summary.state, summary.season_id, summary.message) == (
        state,
        world.season.id if season == "running" else None,
        message,
    )
    assert summary.running_season_name is None


# A profile or avatar save answers with the same season as a profile read (#743 review).
@pytest.mark.parametrize("operation", ["read", "profile save", "avatar upload", "avatar removal"])
@pytest.mark.parametrize(
    ("who", "roles", "expected"),
    [
        ("admin", (GlobalRole.ADMIN,), ("current", "running", "Admin access.")),
        ("newcomer", (), ("upcoming", "next", None)),
    ],
)
def test_profile_reads_and_saves_answer_with_the_same_season_while_the_next_one_waits(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    operation: str,
    who: str,
    roles: tuple[GlobalRole, ...],
    expected: tuple[str, str, str | None],
) -> None:
    world = _next_season_world()
    player: User = getattr(world, who)
    (tmp_path / "old.png").write_bytes(make_png(64, 64))
    player.avatar_path = "old.png"
    settings = Settings(profile_avatar_storage_dir=tmp_path)

    async def load_player(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return player

    async def skip_audit(*args: object, **kwargs: object) -> None:
        del args, kwargs

    # Only the current season is real: the rest of the profile needs tables this world lacks.
    async def build_profile_view(
        db: object,
        *,
        user: User,
        settings: Settings,
        actor_global_roles: tuple[GlobalRole, ...] = (),
    ) -> profile_services.ProfileView:
        del db, settings
        return replace(
            make_profile_view(user),
            current_season=await profile_services._build_current_season(
                cast(profile_services.ProfileDbSession, world.db),
                user_id=user.id,
                actor_global_roles=actor_global_roles,
                now=_WHILE_THE_SEASON_RUNS,
            ),
        )

    monkeypatch.setattr(profile_services, "_load_user", load_player)
    monkeypatch.setattr(profile_services, "write_audit_event", skip_audit)
    monkeypatch.setattr(profile_services, "_build_profile_view", build_profile_view)
    db = cast(profile_services.ProfileDbSession, FakeSession())
    calls = {
        "read": lambda: profile_services.get_profile(
            db, user_id=player.id, settings=settings, actor_global_roles=roles
        ),
        "profile save": lambda: profile_services.update_profile(
            db,
            user_id=player.id,
            settings=settings,
            timezone="America/Chicago",
            update_timezone=True,
            actor_global_roles=roles,
        ),
        "avatar upload": lambda: profile_services.upload_avatar(
            db,
            user_id=player.id,
            settings=settings,
            data=make_png(64, 64),
            declared_content_type="image/png",
            actor_global_roles=roles,
        ),
        "avatar removal": lambda: profile_services.remove_avatar(
            db, user_id=player.id, settings=settings, actor_global_roles=roles
        ),
    }

    summary = asyncio.run(calls[operation]()).current_season

    state, season, message = expected
    assert (summary.state, summary.season_id, summary.message) == (
        state,
        world.season.id if season == "running" else world.next_season.id,
        message,
    )


# A season published on its start day is saved ACTIVE, and its start date can still move ahead.
@pytest.mark.parametrize("status", [SeasonStatus.SCHEDULED, SeasonStatus.ACTIVE])
def test_a_published_season_starting_tomorrow_stays_upcoming_whatever_its_saved_status(
    status: SeasonStatus,
) -> None:
    world = _season_progress_world(status=status)
    # 11 p.m. in New York the day before the start date, already the start date in UTC.
    now = datetime(2026, 6, 6, 3, 0, tzinfo=UTC)

    member = _build_world_current_season(world, now=now)
    admin = _build_world_current_season(
        world, now=now, user_id=uuid.uuid4(), actor_global_roles=(GlobalRole.ADMIN,)
    )

    for summary in (member, admin):
        assert (summary.state, summary.season_id) == ("upcoming", world.season.id)
        assert summary.current_record is None
        assert summary.season_progress is None
        # No season runs yet (#791, D-228).
        assert summary.running_season_name is None


# With no start date there is no date to go by, so the saved status decides, as in _lifecycle_state.
@pytest.mark.parametrize(
    ("status", "state"),
    [(SeasonStatus.ACTIVE, "current"), (SeasonStatus.SCHEDULED, "upcoming")],
)
def test_a_published_season_with_no_start_date_goes_by_its_saved_status(
    status: SeasonStatus, state: str
) -> None:
    world = _season_progress_world(status=status, season_start_date=None)
    now = datetime(2026, 6, 8, 12, 0, tzinfo=UTC)

    member = _build_world_current_season(world, now=now)
    admin = _build_world_current_season(
        world, now=now, user_id=uuid.uuid4(), actor_global_roles=(GlobalRole.ADMIN,)
    )

    for summary in (member, admin):
        assert (summary.state, summary.season_id) == (state, world.season.id)


def test_current_season_progress_reads_the_weeks_streak_trend_deck_and_pool() -> None:
    world = _season_progress_world()
    me, weeks = world.me, world.weeks
    izzet = _season_deck(season_id=world.season.id, user_id=me.id, name="Izzet Tempo")
    golgari = _season_deck(
        season_id=world.season.id, user_id=me.id, name="Golgari Grind", sort_order=1
    )
    week_one = _world_match(world, weeks[0], world.ash)
    week_two = _world_match(world, weeks[1], world.bree)
    week_three = _world_bye(world, weeks[2])
    week_four = _world_match(world, weeks[3], world.cole, opponent_first=True)
    cancelled = _world_match(world, weeks[4], world.ash)
    cancelled.status = SeasonMatchStatus.CANCELLED
    semifinal = _world_match(world, world.semifinal, world.dana)
    replaced = _world_match(world, world.old_week, world.ash)
    _store_rows(world, izzet, golgari, week_one, week_two, week_three, week_four)
    _store_rows(world, cancelled, semifinal, replaced)
    week_one_result = _world_result(world, week_one, winner=world.ash, games=(1, 2))
    # A forfeit counts in the record and the streak, but plays no games and names no deck.
    week_two_result = _world_result(
        world, week_two, winner=me, games=(2, 0), status=SeasonMatchResultStatus.FORFEIT
    )
    week_four_result = _world_result(world, week_four, winner=me, games=(2, 1))
    # A playoff match counts too (D-131).
    semifinal_result = _world_result(world, semifinal, winner=me, games=(2, 0))
    _store_rows(
        world,
        week_one_result,
        week_two_result,
        week_four_result,
        semifinal_result,
        SeasonMatchResult(
            id=uuid.uuid4(),
            season_id=world.season.id,
            schedule_id=cancelled.schedule_id,
            match_id=cancelled.id,
            status=SeasonMatchResultStatus.CANCELLED,
        ),
        _world_result(world, replaced, winner=me, games=(2, 0)),
        _world_submission(world, week_one_result, izzet, datetime(2026, 6, 6, 20, tzinfo=UTC)),
        _world_submission(world, week_four_result, golgari, datetime(2026, 6, 27, 20, tzinfo=UTC)),
        # The latest submission names the current deck.
        _world_submission(world, semifinal_result, izzet, datetime(2026, 7, 11, 20, tzinfo=UTC)),
    )

    summary = _build_world_current_season(world, now=datetime(2026, 7, 13, 12, 0, tzinfo=UTC))

    progress = summary.season_progress
    assert progress is not None
    # Regular weeks then playoff rounds, oldest first. The cancelled match, the Final with no
    # opponent yet and the replaced schedule's match are left out.
    assert [
        (
            row.match_id,
            row.round_label,
            row.is_playoff,
            row.is_bye,
            row.opponent_display_name,
            None
            if row.record is None
            else (row.record.won, row.record.is_forfeit, row.record.game_wins, row.record.game_losses),
            row.deck_name,
        )
        for row in progress.matches
    ] == [
        (week_one.id, "Week 1", False, False, "Ash", (False, False, 1, 2), "Izzet Tempo"),
        (week_two.id, "Week 2", False, False, "bree", (True, True, 2, 0), None),
        (week_three.id, "Week 3", False, True, None, None, None),
        (week_four.id, "Week 4", False, False, "Cole", (True, False, 2, 1), "Golgari Grind"),
        (semifinal.id, "Semifinal", True, False, "Dana", (True, False, 2, 0), "Izzet Tempo"),
    ]
    assert (progress.streak.current_streak_result, progress.streak.current_streak) == ("W", 3)
    assert [
        (
            point.round_label,
            point.is_playoff,
            point.match_wins,
            point.match_losses,
            point.match_win_rate,
            point.game_wins,
            point.game_losses,
            point.is_forfeit,
        )
        for point in progress.trend
    ] == [
        ("Week 1", False, 0, 1, "0%", 1, 2, False),
        ("Week 2", False, 1, 1, "50%", 0, 0, True),
        ("Week 4", False, 2, 1, "67%", 2, 1, False),
        ("Semifinal", True, 3, 1, "75%", 2, 0, False),
    ]
    # Forfeit games don't count: 1-2, 2-1 and 2-0.
    assert (
        progress.record.match_wins,
        progress.record.match_losses,
        progress.record.game_wins,
        progress.record.game_losses,
    ) == (3, 1, 5, 3)
    # The deck on the latest submission, with the record #253's deck stats give it.
    deck_matches = asyncio.run(
        deck_services._load_season_deck_matches(world.db, user_id=me.id, deck_ids=[izzet.id])
    )
    assert progress.current_deck == profile_dashboard.ProfileCurrentDeck(
        deck_id=izzet.id,
        name="Izzet Tempo",
        stats=deck_services._season_deck_stats(deck_matches[izzet.id]),
    )
    assert (
        progress.current_deck.stats.match_wins,
        progress.current_deck.stats.match_losses,
        progress.current_deck.stats.game_wins,
        progress.current_deck.stats.game_losses,
    ) == (1, 1, 3, 2)
    # Lightning Bolt (two printings) and Shock, of Lightning Bolt, Giant Growth, Opt and Shock.
    assert progress.pool_progress == profile_dashboard.ProfilePoolProgress(
        owned_card_names=2, total_card_names=4
    )
    # The Record counts the same matches, playoffs included (D-131).
    assert (summary.current_record, summary.current_win_rate) == ("3-1", "75%")


def test_current_season_progress_in_week_one_lists_the_upcoming_weeks_with_no_results() -> None:
    world = _season_progress_world()
    weeks = world.weeks
    week_one = _world_match(world, weeks[0], world.ash)
    week_two = _world_bye(world, weeks[1])
    _store_rows(world, week_one, week_two)

    summary = _build_world_current_season(world, now=datetime(2026, 6, 8, 12, 0, tzinfo=UTC))

    progress = summary.season_progress
    assert progress is not None
    assert [
        (row.match_id, row.round_label, row.is_bye, row.opponent_display_name, row.record, row.deck_name)
        for row in progress.matches
    ] == [
        (week_one.id, "Week 1", False, "Ash", None, None),
        (week_two.id, "Week 2", True, None, None, None),
    ]
    assert progress.streak == profile_dashboard.ProfileStreakSummary()
    assert progress.trend == ()
    assert progress.record == deck_services.SeasonDeckStats()
    assert progress.current_deck is None
    assert progress.pool_progress == profile_dashboard.ProfilePoolProgress(
        owned_card_names=2, total_card_names=4
    )


@pytest.mark.parametrize(
    "result_status",
    [None, SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT],
)
def test_this_weeks_opponent_names_the_match_the_page_reads_the_result_from(
    result_status: SeasonMatchResultStatus | None,
) -> None:
    world = _season_progress_world()
    week_one = _world_match(world, world.weeks[0], world.ash)
    week_two = _world_match(world, world.weeks[1], world.bree)
    _store_rows(world, week_one, week_two)
    if result_status is not None:
        _store_rows(
            world,
            _world_result(world, week_one, winner=world.me, games=(2, 1), status=result_status),
        )

    summary = _build_world_current_season(world, now=datetime(2026, 6, 8, 12, 0, tzinfo=UTC))

    assert summary.opponent == profile_services.ProfileOpponentSummary(
        user_id=world.ash.id, username="ash", display_name="Ash", match_id=week_one.id
    )
    assert summary.season_progress is not None
    [this_week] = [
        row for row in summary.season_progress.matches if row.match_id == summary.opponent.match_id
    ]
    assert (this_week.record is not None) is (result_status is not None)


def _world_this_week(
    world: SimpleNamespace, now: datetime, player: User | None = None
) -> tuple[uuid.UUID | None, bool]:
    summary = _build_world_current_season(world, now=now, user_id=(player or world.me).id)
    return (summary.opponent.match_id if summary.opponent else None, summary.has_bye)


def test_this_week_starts_with_week_one_at_new_yorks_midnight_on_the_season_start_date() -> None:
    # Round one starts on the season start date, as generated schedules set it.
    world = _season_progress_world()
    week_one = _world_match(world, world.weeks[0], world.ash)
    _store_rows(world, week_one)
    last_minute = datetime(2026, 6, 6, 3, 59, tzinfo=UTC)

    before = _build_world_current_season(world, now=last_minute)
    assert (before.state, before.opponent, before.has_bye) == ("upcoming", None, False)

    started = _build_world_current_season(world, now=last_minute + timedelta(minutes=1))
    assert started.state == "current"
    assert started.opponent is not None
    assert (started.opponent.user_id, started.opponent.match_id) == (world.ash.id, week_one.id)
    assert started.has_bye is False


def test_a_cancelled_match_is_not_this_weeks_match() -> None:
    world = _season_progress_world()
    cancelled = _world_match(world, world.weeks[0], world.ash)
    cancelled.status = SeasonMatchStatus.CANCELLED
    _store_rows(world, cancelled)

    assert _world_this_week(world, datetime(2026, 6, 8, 12, 0, tzinfo=UTC)) == (None, False)


def test_this_week_after_the_season_end_date_is_the_current_playoff_round() -> None:
    world = _season_progress_world()
    # The playoffs start on July 11.
    world.season.season_end_date = date(2026, 7, 8)
    last_week = _world_match(world, world.weeks[4], world.ash)
    semifinal = _world_match(world, world.semifinal, world.dana)
    _store_rows(
        world,
        last_week,
        semifinal,
        _world_result(world, last_week, winner=world.me, games=(2, 0)),
        _world_result(world, semifinal, winner=world.dana, games=(0, 2)),
    )
    # New York's midnight ends the season end date.
    last_minute = datetime(2026, 7, 9, 3, 59, tzinfo=UTC)
    final_week = datetime(2026, 7, 18, 12, 0, tzinfo=UTC)

    assert _world_this_week(world, last_minute) == (last_week.id, False)
    assert _world_this_week(world, last_minute + timedelta(minutes=1)) == (semifinal.id, False)
    # The Final has no match for the player yet.
    assert _world_this_week(world, final_week) == (None, False)

    final = _world_match(world, world.final, world.cole)
    _store_rows(world, final)
    assert _world_this_week(world, final_week) == (final.id, False)
    # The Standing still reads the regular season only (D-131).
    summary = _build_world_current_season(world, now=final_week)
    assert (summary.current_standing, summary.current_record) == ("1st of 5", "1-1")

    # A bracket reopened to draft is not published.
    world.playoff.status = SeasonScheduleStatus.DRAFT
    _store_rows(world)
    assert _world_this_week(world, final_week) == (None, False)


def test_a_seed_waiting_for_a_later_playoff_round_has_a_bye_this_week() -> None:
    world = _season_progress_world()
    world.season.season_end_date = date(2026, 7, 8)
    third_round = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=world.playoff.id,
        round_number=3,
        label="Placement",
        round_start_date=date(2026, 7, 25),
    )

    def bracket_match(
        number: int, round_record: SeasonScheduleRound, one: User, two: User | None = None
    ) -> SeasonPlayoffMatch:
        return SeasonPlayoffMatch(
            id=uuid.uuid4(),
            bracket_id=uuid.uuid4(),
            schedule_id=world.playoff.id,
            round_id=round_record.id,
            round_number=round_record.round_number,
            match_number=number,
            label=round_record.label,
            bracket_stage="championship",
            player_one_user_id=one.id,
            player_two_user_id=two.id if two is not None else None,
        )

    # Bree and Cole play the first round; the top seed waits in the second for the winner.
    waiting = bracket_match(2, world.final, world.me)
    _store_rows(world, third_round, bracket_match(1, world.semifinal, world.bree, world.cole))
    _store_rows(world, waiting)
    round_one = datetime(2026, 7, 13, 12, 0, tzinfo=UTC)
    round_two = datetime(2026, 7, 20, 12, 0, tzinfo=UTC)

    assert _world_this_week(world, round_one) == (None, True)
    # Dana is not in the bracket.
    assert _world_this_week(world, round_one, world.dana) == (None, False)
    # Cole is out, and the top seed's own round has begun without an opponent.
    assert _world_this_week(world, round_two, world.cole) == (None, False)
    assert _world_this_week(world, round_two) == (None, False)

    # Bree won. Cole sits out this round and plays for a place in the next: no bye.
    waiting.player_two_user_id = world.bree.id
    second_match = _world_match(world, world.final, world.bree)
    _store_rows(world, second_match, bracket_match(3, third_round, world.cole))
    assert _world_this_week(world, round_two) == (second_match.id, False)
    assert _world_this_week(world, round_two, world.cole) == (None, False)

    # A bracket reopened to draft is not published.
    world.playoff.status = SeasonScheduleStatus.DRAFT
    _store_rows(world)
    assert _world_this_week(world, round_one) == (None, False)


def _season_progress_statement_count(world: SimpleNamespace) -> int:
    world.db.statement_count = 0
    asyncio.run(
        profile_dashboard.build_season_progress(
            cast(profile_services.ProfileDbSession, world.db),
            user_id=world.me.id,
            season=world.season,
        )
    )
    return cast(int, world.db.statement_count)


def test_current_season_progress_runs_the_same_statements_for_one_match_or_a_season() -> None:
    one_match = _season_progress_world()
    _store_rows(one_match, _world_match(one_match, one_match.weeks[0], one_match.ash))

    season = _season_progress_world()
    me = season.me
    deck = _season_deck(season_id=season.season.id, user_id=me.id, name="Izzet Tempo")
    opponents = (season.ash, season.bree, None, season.cole, season.dana)
    matches = [
        _world_bye(season, week) if opponent is None else _world_match(season, week, opponent)
        for week, opponent in zip(season.weeks, opponents, strict=True)
    ]
    semifinal = _world_match(season, season.semifinal, season.ash)
    played = [match for match in matches if not match.is_bye] + [semifinal]
    _store_rows(season, deck, *matches, semifinal)
    results = [_world_result(season, match, winner=me, games=(2, 1)) for match in played]
    _store_rows(season, *results)
    _store_rows(
        season,
        *(
            _world_submission(
                season, result, deck, datetime(2026, 6, 6, 20, tzinfo=UTC) + timedelta(weeks=number)
            )
            for number, result in enumerate(results)
        ),
    )

    one_match_statements = _season_progress_statement_count(one_match)
    season_statements = _season_progress_statement_count(season)

    # Never one statement per match or week: match records, counted matches, season matches,
    # current deck, season set ids, the three included basic land reads (#333), owned names and
    # total names.
    assert one_match_statements == season_statements == 10
    progress = asyncio.run(
        profile_dashboard.build_season_progress(
            cast(profile_services.ProfileDbSession, season.db), user_id=me.id, season=season.season
        )
    )
    assert len(progress.matches) == 6
    assert len(progress.trend) == 5


def test_current_deck_is_empty_when_the_latest_submission_names_no_deck() -> None:
    world = _season_progress_world()
    me, weeks = world.me, world.weeks
    izzet = _season_deck(season_id=world.season.id, user_id=me.id, name="Izzet Tempo")
    week_one = _world_match(world, weeks[0], world.ash)
    week_two = _world_match(world, weeks[1], world.bree)
    _store_rows(world, izzet, week_one, week_two)
    week_one_result = _world_result(world, week_one, winner=me, games=(2, 0))
    week_two_result = _world_result(world, week_two, winner=me, games=(2, 1))
    _store_rows(
        world,
        week_one_result,
        week_two_result,
        _world_submission(world, week_one_result, izzet, datetime(2026, 6, 6, 20, tzinfo=UTC)),
        # A deck is optional, and the newer result names none.
        _world_submission(world, week_two_result, None, datetime(2026, 6, 13, 20, tzinfo=UTC)),
    )

    summary = _build_world_current_season(world, now=datetime(2026, 6, 15, 12, 0, tzinfo=UTC))

    progress = summary.season_progress
    assert progress is not None
    # Not the older submission's deck.
    assert progress.current_deck is None
    # Each week keeps the deck its own result named.
    assert [row.deck_name for row in progress.matches] == ["Izzet Tempo", None]


def _weekly_add_season_line(
    world: SimpleNamespace, *, week_number: int, now: datetime
) -> tuple[int, int]:
    """The Weekly Add's `Season: X used, Y left` numbers, read as the Weekly Add page reads them."""
    allowance = asyncio.run(
        vault_services.get_weekly_intake_allowance(
            cast(vault_services.CardPoolDbSession, world.db),
            season_id=world.season.id,
            actor_user_id=world.me.id,
            week_number=week_number,
            now=now,
        )
    )
    return allowance.season_submitted_cards, allowance.season_remaining_cards


def _store_pool_cards(world: SimpleNamespace, quantity: int) -> None:
    card = _pool_card(world.main_set, "Weekly Add Pick", "90")
    _store_rows(world, card)
    _store_rows(
        world,
        vault_models.SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=world.me.id,
            card_printing_id=card.id,
            quantity=quantity,
        ),
    )


# Packs Remaining comes from the Weekly Add's own allowance code, so the two never disagree (#461).
def test_packs_remaining_matches_the_weekly_add_season_line_after_a_win_a_loss_and_a_bye() -> None:
    world = _season_progress_world()
    me, weeks = world.me, world.weeks
    win = _world_match(world, weeks[0], world.ash)
    loss = _world_match(world, weeks[1], world.bree)
    bye = _world_bye(world, weeks[2])
    _store_rows(world, win, loss, bye)
    _store_rows(
        world,
        _world_result(world, win, winner=me, games=(2, 0)),
        _world_result(world, loss, winner=world.bree, games=(0, 2)),
    )
    # With the world's 4 season pool cards: six initial packs, a pack after the win, two after the
    # loss and the bye pack make 140 of the 210 cards that 15 season packs allow.
    _store_pool_cards(world, 136)
    # The bye week, Week 4 (#451).
    now = datetime(2026, 6, 29, 12, 0, tzinfo=UTC)

    summary = _build_world_current_season(world, now=now)

    assert _weekly_add_season_line(world, week_number=4, now=now) == (140, 70)
    assert summary.packs_remaining == "5 packs (70 cards) left of 15"
    # The same as numbers, for the Season tab's meter (#707).
    assert (summary.remaining_packs, summary.remaining_cards, summary.season_pack_count) == (5, 70, 15)


def test_current_season_sends_its_player_limit() -> None:
    world = _season_progress_world()

    summary = _build_world_current_season(world, now=datetime(2026, 6, 6, 16, 0, tzinfo=UTC))

    # The Season tab's "Deck size · player limit" (#707), as the upcoming season sends it.
    assert (summary.state, summary.deck_size, summary.participant_limit) == (
        "current",
        world.season.deck_minimum_size,
        world.season.participant_limit,
    )


# The Season page Card Pool table's Packs (#499) counts by the Weekly Add's own pack rules, out of
# the season packs that Packs Remaining counts down from (#461): both from the entered results,
# so a loss entered but not confirmed yet counts in both (#527).
@pytest.mark.parametrize("loss_confirmed", [True, False], ids=["confirmed", "entered"])
def test_card_pool_table_packs_match_the_weekly_add_and_packs_remaining(
    loss_confirmed: bool,
) -> None:
    world = _season_progress_world()
    me, weeks = world.me, world.weeks
    win = _world_match(world, weeks[0], world.ash)
    loss = _world_match(world, weeks[1], world.bree)
    bye = _world_bye(world, weeks[2])
    _store_rows(world, win, loss, bye)
    loss_result = _world_result(
        world,
        loss,
        winner=world.bree,
        games=(0, 2),
        status=(
            SeasonMatchResultStatus.CONFIRMED if loss_confirmed else SeasonMatchResultStatus.PENDING
        ),
    )
    _store_rows(world, _world_result(world, win, winner=me, games=(2, 0)), loss_result)
    if not loss_confirmed:
        # A pending result names its winner in the entry, not on the result.
        _store_rows(
            world, _world_submission(world, loss_result, None, datetime(2026, 6, 20, tzinfo=UTC))
        )
        loss_result.winner_user_id = None
        _store_rows(world, loss_result)
    # Every earned card is in the pool: 140 with the world's 4.
    _store_pool_cards(world, 136)
    now = datetime(2026, 6, 29, 12, 0, tzinfo=UTC)
    db = cast(vault_services.CardPoolDbSession, world.db)

    summary = _build_world_current_season(world, now=now)
    breakdown = asyncio.run(
        vault_services.list_card_pool_breakdown(db, season_id=world.season.id, actor_user_id=me.id)
    )
    weekly_add_cards = sum(
        asyncio.run(
            vault_services.get_weekly_intake_allowance(
                db,
                season_id=world.season.id,
                actor_user_id=me.id,
                week_number=week_number,
                now=now,
            )
        ).allowance_cards
        for week_number in range(1, 5)
    )

    row = next(row for row in breakdown if row.user_id == me.id)
    # Six initial packs, one after the win, two after the loss and the bye pack.
    assert row.packs_earned == 10
    assert row.packs_earned * 14 == weekly_add_cards
    assert summary.packs_remaining == (
        f"{row.season_pack_count - row.packs_earned} packs (70 cards) "
        f"left of {row.season_pack_count}"
    )


def test_packs_remaining_follows_the_season_packs_setting() -> None:
    world = _season_progress_world()
    now = datetime(2026, 6, 8, 12, 0, tzinfo=UTC)
    _store_pool_cards(world, 192)

    before = _build_world_current_season(world, now=now)
    # Set on the season directly: #459 owns the route that changes Season packs.
    world.season.season_pack_count = 16
    world.db.session.commit()
    after = _build_world_current_season(world, now=now)

    assert before.packs_remaining == "1 pack (14 cards) left of 15"
    assert after.packs_remaining == "2 packs (28 cards) left of 16"
    assert _weekly_add_season_line(world, week_number=1, now=now) == (196, 28)


# Pool Progress counts the pool the Season Pool lists (#461): its included basic lands (#333)
# count, a 0-copy row (#335) and a card outside the season's sets don't.
@pytest.mark.parametrize("basics_from", ["season-set", "fallback-set"])
def test_pool_progress_counts_the_names_the_season_pool_lists(basics_from: str) -> None:
    world = _season_progress_world()
    if basics_from == "season-set":
        basic_set = world.main_set
    else:
        # The season's sets have no basic lands, so the pools include an older core set's.
        basic_set = _set_record(
            code="fbs", name="Fallback Set", set_type="core", released_at=date(2026, 1, 9)
        )
        _store_rows(world, basic_set)
    plains = _pool_card(basic_set, "Plains", "250")
    plains.type_line = "Basic Land — Plains"
    _store_rows(world, plains)

    summary = _build_world_current_season(world, now=datetime(2026, 6, 8, 12, 0, tzinfo=UTC))
    pool = asyncio.run(
        vault_services.list_card_pool(
            cast(vault_services.CardPoolDbSession, world.db),
            season_id=world.season.id,
            owner_user_id=world.me.id,
            actor_user_id=world.me.id,
            limit=100,
            offset=0,
        )
    )

    pool_names = {item.card.name for item in pool.results}
    assert pool_names == {"Lightning Bolt", "Shock", "Plains"}
    assert summary.season_progress is not None
    # Of Lightning Bolt, Giant Growth, Opt, Shock and Plains.
    assert summary.season_progress.pool_progress == profile_dashboard.ProfilePoolProgress(
        owned_card_names=len(pool_names), total_card_names=5
    )


# Connected areas (#461), Season Pool contents and totals: the Season Pool and its pop-up count,
# the Weekly Add's season line, the match pool breakdown, the commissioner dashboard, the
# regular-season snapshot and Pool Progress read one pool alike.
def test_one_season_pool_reads_the_same_on_every_page() -> None:
    world = _season_progress_world()
    me = world.me
    plains = _pool_card(world.main_set, "Plains", "250")
    plains.type_line = "Basic Land — Plains"
    _store_rows(world, plains)
    # A foil of a printing the pool also holds non-foil (#334).
    _store_rows(
        world,
        vault_models.SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=me.id,
            card_printing_id=world.bolt.id,
            finish=CardFinish.FOIL,
            quantity=1,
        ),
        # That foil came in Week 2's Weekly Add, stored week 3 (#451).
        vault_models.SeasonCardPoolWeeklyIntakeEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=me.id,
            week_number=3,
            card_printing_id=world.bolt.id,
            finish=CardFinish.FOIL,
            quantity_delta=1,
            entry_type="player_add",
            created_by_user_id=me.id,
            created_at=datetime(2026, 6, 20, 12, 0, tzinfo=UTC),
        ),
    )
    now = datetime(2026, 6, 8, 12, 0, tzinfo=UTC)
    db = cast(vault_services.CardPoolDbSession, world.db)

    pool = asyncio.run(
        vault_services.list_card_pool(
            db,
            season_id=world.season.id,
            owner_user_id=me.id,
            actor_user_id=me.id,
            limit=100,
            offset=0,
        )
    )
    breakdown = asyncio.run(
        vault_services.list_card_pool_breakdown(db, season_id=world.season.id, actor_user_id=me.id)
    )
    week_totals = {
        week: next(
            row.total
            for row in asyncio.run(
                vault_services.list_card_pool_breakdown(
                    db,
                    season_id=world.season.id,
                    actor_user_id=me.id,
                    week=week,
                    # Round 2's dates, 9 days in: Week 2 is the Season page's current week,
                    # while the calendar still puts the Weekly Add on stored week 2 (#655).
                    now=datetime(2026, 6, 15, 12, 0, tzinfo=UTC),
                )
            )
            if row.user_id == me.id
        )
        for week in (1, 2)
    }
    dashboard_counts = asyncio.run(
        seasons_dashboard._load_season_card_pool_counts(world.db, season_id=world.season.id)
    )
    snapshot_rows = asyncio.run(
        seasons_snapshots._load_card_pool_rows(world.db, season_id=world.season.id)
    )
    summary = _build_world_current_season(world, now=now)

    # Not the 0-copy Giant Growth (#335) or the Llanowar Elves outside the season's sets.
    assert sorted(
        (item.card.name, item.entry.finish.value, item.entry.quantity, item.included_basic_land)
        for item in pool.results
    ) == [
        ("Lightning Bolt", "foil", 1, False),
        ("Lightning Bolt", "nonfoil", 1, False),
        ("Lightning Bolt", "nonfoil", 2, False),
        ("Plains", "nonfoil", 1, True),
        ("Shock", "nonfoil", 1, False),
    ]
    # The pop-up's count leaves the included basic lands out (#333).
    pool_copies = sum(item.entry.quantity for item in pool.results if not item.included_basic_land)
    assert pool_copies == 5
    assert _weekly_add_season_line(world, week_number=1, now=now)[0] == pool_copies
    assert next(row.total for row in breakdown if row.user_id == me.id) == pool_copies
    # The Card Pool table's current week, Week 2, is the Season Pool; Week 1 leaves out Week 2's
    # foil.
    assert week_totals == {1: pool_copies - 1, 2: pool_copies}
    # So does the pool pop-up as of each week (#655).
    assert {
        week: sum(
            item.entry.quantity
            for item in asyncio.run(
                vault_services.list_card_pool(
                    db,
                    season_id=world.season.id,
                    owner_user_id=me.id,
                    actor_user_id=me.id,
                    limit=100,
                    offset=0,
                    week=week,
                    now=datetime(2026, 6, 15, 12, 0, tzinfo=UTC),
                )
            ).results
            if not item.included_basic_land
        )
        for week in (1, 2)
    } == week_totals
    assert dashboard_counts[me.id] == pool_copies
    assert sorted(
        (card.name, entry.finish.value, entry.quantity)
        for entry, card, _set_record, user in snapshot_rows
        if user.id == me.id
    ) == [
        (name, finish, quantity)
        for name, finish, quantity, included in sorted(
            (item.card.name, item.entry.finish.value, item.entry.quantity, item.included_basic_land)
            for item in pool.results
        )
        if not included
    ]
    assert summary.season_progress is not None
    assert summary.season_progress.pool_progress is not None
    assert summary.season_progress.pool_progress.owned_card_names == len(
        {item.card.name for item in pool.results}
    )


def _profile_update_audits(db: FakeSession) -> list[AuditLog]:
    return [
        item
        for item in db.added
        if isinstance(item, AuditLog) and item.action == "user.profile_update"
    ]


@pytest.mark.parametrize(("before", "after"), [("usd", "eur"), ("eur", "usd")])
def test_update_profile_saves_the_price_currency_and_audits_the_change(
    monkeypatch: pytest.MonkeyPatch,
    before: PriceCurrency,
    after: PriceCurrency,
) -> None:
    user = make_user()
    user.price_currency = before
    db = FakeSession()

    _update_timezone(monkeypatch, user, db, price_currency=after)

    assert user.price_currency == after
    [audit] = _profile_update_audits(db)
    assert audit.actor_user_id == user.id
    assert audit.metadata_json == {"price_currency": {"before": before, "after": after}}
    assert db.commit_count == 1


def test_update_profile_with_the_same_price_currency_writes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.price_currency = "eur"
    db = FakeSession()

    _update_timezone(monkeypatch, user, db, price_currency="eur")

    assert user.price_currency == "eur"
    assert db.added == []
    assert db.commit_count == 0


def test_update_profile_leaves_the_price_currency_alone_when_it_is_not_sent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.price_currency = "eur"
    db = FakeSession()

    _update_timezone(monkeypatch, user, db, timezone="America/Chicago", update_timezone=True)

    assert user.price_currency == "eur"
    assert _profile_update_audits(db) == []


# The profile's Season tab (#707, AID-910): any season the player was in, with a finished season's fields.
def _world_season_detail(
    world: SimpleNamespace,
    *,
    user_id: uuid.UUID | None = None,
    season_id: uuid.UUID | None = None,
) -> profile_dashboard.ProfileSeasonDetail | None:
    world.db.statement_count = 0
    return asyncio.run(
        profile_dashboard.build_profile_season_detail(
            cast(profile_services.ProfileDbSession, world.db),
            user_id=world.me.id if user_id is None else user_id,
            season_id=world.season.id if season_id is None else season_id,
        )
    )


def _world_finish_season(world: SimpleNamespace, *, final_label: str | None) -> None:
    """Finalizes the regular season and the bracket, the player finishing the playoffs as final_label."""
    world.season.regular_season_finalized_at = datetime(2026, 7, 10, 12, tzinfo=UTC)
    bracket = SeasonPlayoffBracket(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=world.playoff.id,
        status=SeasonPlayoffBracketStatus.FINALIZED,
        size=4,
        generated_at=datetime(2026, 7, 10, 12, tzinfo=UTC),
        generated_by_user_id=world.me.id,
        finalized_at=datetime(2026, 7, 30, 12, tzinfo=UTC),
        metadata_json={},
    )
    seed = SeasonPlayoffSeed(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        seed_number=1,
        season_participant_id=world.seats[world.me.id].id,
        user_id=world.me.id,
        final_place=2,
        final_label=final_label,
    )
    _store_rows(world, world.season, bracket)
    _store_rows(world, seed)


def _world_played_season(world: SimpleNamespace) -> tuple[SeasonDeck, SeasonDeck]:
    """Weeks 1 and 3 won with one deck, week 2 lost with a deck renamed since."""
    me = world.me
    night_shift = _season_deck(season_id=world.season.id, user_id=me.id, name="Night Shift")
    go_wide = _season_deck(
        season_id=world.season.id, user_id=me.id, name="Selesnya go-wide", sort_order=1
    )
    week_one = _world_match(world, world.weeks[0], world.ash)
    week_two = _world_match(world, world.weeks[1], world.bree)
    week_three = _world_match(world, world.weeks[2], world.cole)
    _store_rows(world, night_shift, go_wide, week_one, week_two, week_three)
    results = [
        _world_result(world, week_one, winner=me, games=(2, 0)),
        _world_result(world, week_two, winner=world.bree, games=(1, 2)),
        _world_result(world, week_three, winner=me, games=(2, 1)),
    ]
    _store_rows(world, *results)
    _store_rows(
        world,
        *(
            _world_submission(
                world, result, deck, datetime(2026, 6, 6, 20, tzinfo=UTC) + timedelta(weeks=number)
            )
            for number, (result, deck) in enumerate(
                zip(results, (night_shift, go_wide, night_shift), strict=True)
            )
        ),
        # The Night Shift cover.
        SeasonDeckCard(
            id=uuid.uuid4(),
            season_deck_id=night_shift.id,
            card_printing_id=world.bolt.id,
            created_at=datetime(2026, 6, 5, 12, tzinfo=UTC),
        ),
    )
    go_wide.name = "Night Shift (week 2 build)"
    _store_rows(world, go_wide)
    return night_shift, go_wide


def test_season_detail_shows_a_finished_seasons_standing_playoffs_pool_and_decks_used() -> None:
    world = _season_progress_world(models=_SEASON_DETAIL_MODELS)
    night_shift, go_wide = _world_played_season(world)
    _world_finish_season(world, final_label="Runner-up")

    detail = _world_season_detail(world)

    assert detail is not None
    assert (detail.season.id, detail.allowed_set.code if detail.allowed_set else None) == (
        world.season.id,
        "mst",
    )
    # The League Table's finish and the bracket's label, as Past seasons shows them.
    assert detail.final_standing == "1st of 5"
    assert detail.playoff_result == "Runner-up"
    # W, L, W: the season's longest win streak is 1.
    assert (detail.progress.record.match_wins, detail.progress.record.match_losses) == (2, 1)
    assert detail.progress.streak.best_win_streak == 1
    # The Season Pool's cards from the season's sets, as the Weekly Add counts them: 1 + 2 + 1 + 0.
    assert detail.pool_cards == 4
    # Each deck with its record; the renamed one keeps the name it was played as.
    assert [
        (
            deck.deck_id,
            deck.name,
            deck.played_as,
            deck.stats.match_wins,
            deck.stats.match_losses,
            deck.stats.game_wins,
            deck.stats.game_losses,
        )
        for deck in detail.decks_used
    ] == [
        (night_shift.id, "Night Shift", None, 2, 0, 4, 1),
        (go_wide.id, "Night Shift (week 2 build)", "Selesnya go-wide", 0, 1, 1, 2),
    ]
    assert [deck.representative_card.id if deck.representative_card else None for deck in detail.decks_used] == [
        world.bolt.id,
        None,
    ]
    assert [len(deck.matches) for deck in detail.decks_used] == [2, 1]


def test_season_detail_of_a_season_still_running_has_no_finish_or_playoff_result() -> None:
    world = _season_progress_world(models=_SEASON_DETAIL_MODELS)
    _world_played_season(world)

    detail = _world_season_detail(world)

    assert detail is not None
    assert (detail.final_standing, detail.playoff_result) == (None, None)
    assert len(detail.progress.matches) == 3


def test_season_detail_answers_only_for_a_season_the_player_is_active_in() -> None:
    world = _season_progress_world(models=_SEASON_DETAIL_MODELS)
    _world_played_season(world)
    _world_finish_season(world, final_label="Champion")

    # A season that doesn't exist and a season the player wasn't in read the same.
    assert _world_season_detail(world, season_id=uuid.uuid4()) is None
    assert _world_season_detail(world, user_id=uuid.uuid4()) is None
    # A player removed from the season no longer has it.
    world.seats[world.me.id].status = SeasonParticipantStatus.REMOVED
    _store_rows(world, world.seats[world.me.id])
    assert _world_season_detail(world) is None


def test_season_detail_runs_the_same_statements_for_one_match_or_a_season() -> None:
    one_match = _season_progress_world(models=_SEASON_DETAIL_MODELS)
    deck = _season_deck(season_id=one_match.season.id, user_id=one_match.me.id, name="Solo")
    match = _world_match(one_match, one_match.weeks[0], one_match.ash)
    _store_rows(one_match, deck, match)
    result = _world_result(one_match, match, winner=one_match.me, games=(2, 0))
    _store_rows(one_match, result)
    _store_rows(
        one_match, _world_submission(one_match, result, deck, datetime(2026, 6, 6, 20, tzinfo=UTC))
    )
    _world_finish_season(one_match, final_label=None)

    season = _season_progress_world(models=_SEASON_DETAIL_MODELS)
    _world_played_season(season)
    _world_finish_season(season, final_label="Runner-up")

    assert _world_season_detail(one_match) is not None
    one_match_statements = one_match.db.statement_count
    assert _world_season_detail(season) is not None
    season_statements = season.db.statement_count

    # Never one per match, week or deck: the season and seat, the season progress's 10, the
    # history's 5 (season, seats, matches, results, playoff seeds), the pool total and the covers.
    assert one_match_statements == season_statements == 18


# The profile's Decks tab (#707, AID-911): every season deck with counted matches, across seasons.
def _world_second_season(world: SimpleNamespace) -> tuple[Season, SeasonDeck]:
    """An older season where the player won one match with its own deck."""
    me = world.me
    older = _season(
        world.main_set.id,
        me.id,
        name="Season Zero",
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 1, 3),
    )
    seats = {
        user.id: SeasonParticipant(
            id=uuid.uuid4(),
            season_id=older.id,
            user_id=user.id,
            role=SeasonParticipantRole.MEMBER,
            status=SeasonParticipantStatus.ACTIVE,
        )
        for user in (me, world.dana)
    }
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=older.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
    )
    week = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 1, 3),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=older.id,
        schedule_id=schedule.id,
        round_id=week.id,
        is_bye=False,
        player_one_participant_id=seats[me.id].id,
        player_two_participant_id=seats[world.dana.id].id,
        player_one_user_id=me.id,
        player_two_user_id=world.dana.id,
    )
    deck = _season_deck(season_id=older.id, user_id=me.id, name="Boros Aggro")
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=older.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        winner_user_id=me.id,
        player_one_game_wins=2,
        player_two_game_wins=0,
    )
    submission = SeasonResultSubmission(
        id=uuid.uuid4(),
        season_id=older.id,
        schedule_id=schedule.id,
        match_id=match.id,
        user_id=me.id,
        winner_user_id=me.id,
        player_one_game_wins=2,
        player_two_game_wins=0,
        season_deck_id=deck.id,
        season_deck_name=deck.name,
        submitted_at=datetime(2026, 1, 3, 20, tzinfo=UTC),
    )
    _store_rows(world, older)
    _store_rows(world, *seats.values(), schedule, deck)
    _store_rows(world, week)
    _store_rows(world, match)
    _store_rows(world, result)
    _store_rows(world, submission)
    return older, deck


def _world_season_decks(world: SimpleNamespace) -> tuple[profile_dashboard.ProfileDeckRecord, ...]:
    world.db.statement_count = 0
    return asyncio.run(
        profile_dashboard.build_profile_season_decks(
            cast(profile_services.ProfileDbSession, world.db),
            user_id=world.me.id,
        )
    )


def test_season_decks_list_every_season_deck_with_its_season_record_and_matches() -> None:
    world = _season_progress_world(models=_SEASON_DETAIL_MODELS)
    night_shift, go_wide = _world_played_season(world)
    older, boros = _world_second_season(world)
    # A deck the player never played is not listed.
    _store_rows(world, _season_deck(season_id=world.season.id, user_id=world.me.id, name="Unplayed"))

    decks = _world_season_decks(world)

    # Last played first.
    assert [
        (deck.deck_id, deck.season_id, deck.season_name, deck.name, deck.played_as)
        for deck in decks
    ] == [
        (night_shift.id, world.season.id, world.season.name, "Night Shift", None),
        (go_wide.id, world.season.id, world.season.name, "Night Shift (week 2 build)", "Selesnya go-wide"),
        (boros.id, older.id, "Season Zero", "Boros Aggro", None),
    ]
    assert [(deck.stats.matches_played, deck.stats.match_win_rate) for deck in decks] == [
        (2, "100%"),
        (1, "0%"),
        (1, "100%"),
    ]
    # Each deck's matches by week then time, as the deck library listed them.
    assert [(match.week_number, match.opponent_display_name, match.won) for match in decks[0].matches] == [
        (1, "Ash", True),
        (3, "Cole", True),
    ]
    assert decks[0].representative_card is not None


def test_season_decks_keep_a_deleted_decks_matches_under_the_name_they_kept() -> None:
    world = _season_progress_world(models=_SEASON_DETAIL_MODELS)
    night_shift, go_wide = _world_played_season(world)
    # Deleting a deck keeps its results under the id they recorded (#511, D-149).
    world.db.session.execute(
        update(SeasonResultSubmission)
        .where(SeasonResultSubmission.season_deck_id == night_shift.id)
        .values(season_deck_id=None, recorded_season_deck_id=night_shift.id)
    )
    world.db.session.query(SeasonDeckCard).filter_by(season_deck_id=night_shift.id).delete()
    world.db.session.delete(night_shift)
    world.db.session.commit()

    decks = _world_season_decks(world)

    assert [(deck.deck_id, deck.name, deck.stats.matches_played) for deck in decks] == [
        (None, "Night Shift", 2),
        (go_wide.id, "Night Shift (week 2 build)", 1),
    ]


def test_season_decks_run_the_same_statements_for_one_deck_or_many_seasons() -> None:
    one_deck = _season_progress_world(models=_SEASON_DETAIL_MODELS)
    deck = _season_deck(season_id=one_deck.season.id, user_id=one_deck.me.id, name="Solo")
    match = _world_match(one_deck, one_deck.weeks[0], one_deck.ash)
    _store_rows(one_deck, deck, match)
    result = _world_result(one_deck, match, winner=one_deck.me, games=(2, 0))
    _store_rows(one_deck, result)
    _store_rows(one_deck, _world_submission(one_deck, result, deck, datetime(2026, 6, 6, 20, tzinfo=UTC)))

    many = _season_progress_world(models=_SEASON_DETAIL_MODELS)
    _world_played_season(many)
    _world_second_season(many)

    assert len(_world_season_decks(one_deck)) == 1
    one_deck_statements = one_deck.db.statement_count
    assert len(_world_season_decks(many)) == 3
    many_statements = many.db.statement_count

    # Never one per season or deck: the counted matches, the covers and the season names.
    assert one_deck_statements == many_statements == 3
