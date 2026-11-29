from __future__ import annotations

import asyncio
import threading
import time
import uuid
import zlib
from datetime import UTC, date, datetime
from io import BytesIO
from pathlib import Path
from struct import pack
from typing import cast

import pytest
from PIL import Image

from app.core.config import Settings
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.profile import avatars
from app.modules.profile import services as profile_services
from app.modules.profile.models import Title
from app.modules.seasons.models import Season, SeasonScheduleRound, SeasonStatus, WeekDay
from app.modules.users.models import User, UserStatus
from app.modules.vault import models as vault_models
from app.modules.vault import profile_vault as vault_profile_vault
from tests.support.db_fakes import FakeExecuteResult


class FakeSession:
    def __init__(self, execute_results: list[list[object]] | None = None) -> None:
        self.execute_results = execute_results or []
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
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
) -> vault_models.ProfileVaultEntry:
    return vault_models.ProfileVaultEntry(
        id=uuid.uuid4(),
        user_id=user_id,
        card_printing_id=card_printing_id,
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
    )


def make_png(width: int, height: int) -> bytes:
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
    return header + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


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
            data=make_png(64, 64) + b"acTL",
            declared_content_type="image/png",
        )

    assert exc_info.value.code == "avatar_animated_not_allowed"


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

    assert profile_services._current_round(rounds, now=before_midnight) is week_one
    assert profile_services._current_round(rounds, now=midnight) is week_two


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
            [(held_entry, held_card, set_record), (own_entry, own_card, set_record)],
            # The grouped holds query: one row per card and running season.
            [
                (held_card.id, alpha_id, "Season Alpha", 2),
                (held_card.id, beta_id, "Season Beta", 1),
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
    assert [item.season_holds for item in result.items] == [
        (
            hold(season_id=alpha_id, season_name="Season Alpha", quantity=2),
            hold(season_id=beta_id, season_name="Season Beta", quantity=1),
        ),
        (),
    ]


def test_profile_vault_domain_exports_are_vault_owned() -> None:
    assert profile_services.ProfileVaultSaveItem is vault_profile_vault.ProfileVaultSaveItem
    assert profile_services.ProfileVaultEntryResult is vault_profile_vault.ProfileVaultEntryResult
    assert profile_services.ProfileVaultResult is vault_profile_vault.ProfileVaultResult
    assert callable(vault_profile_vault.get_profile_vault)
    assert callable(vault_profile_vault.save_profile_vault)


@pytest.mark.parametrize("sends_version", [True, False], ids=["current-version", "no-version"])
def test_save_profile_vault_replaces_personal_quantities_and_preserves_floor(
    monkeypatch: pytest.MonkeyPatch,
    sends_version: bool,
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
    # The version this client loaded matches the stored Vault; an older client sends none.
    stored_version = vault_profile_vault.profile_vault_version([removed_entry, kept_entry])
    loaded_version = stored_version if sends_version else None
    result = asyncio.run(
        save_profile_vault(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            items=[
                save_item_cls(card_printing_id=kept_card.id, personal_quantity=0),
                save_item_cls(card_printing_id=added_card.id, personal_quantity=1),
            ],
            vault_version=loaded_version,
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


def test_save_profile_vault_refuses_a_save_made_against_an_older_vault_version() -> None:
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(set_record.id, name="Llanowar Stalker", collector_number="168")
    # The client loaded 2 copies held by a running season ...
    loaded = make_profile_vault_entry(
        user_id=user.id, card_printing_id=card.id, personal_quantity=0, season_floor_quantity=2
    )
    loaded_version = vault_profile_vault.profile_vault_version([loaded])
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
