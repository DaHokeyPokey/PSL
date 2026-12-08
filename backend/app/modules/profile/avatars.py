from __future__ import annotations

import uuid
import warnings
from dataclasses import dataclass, replace
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

from app.core.config import Settings

PROFILE_AVATAR_MAX_BYTES = 5 * 1024 * 1024
PROFILE_AVATAR_MAX_DIMENSION = 4096
PROFILE_AVATAR_MAX_PIXELS = PROFILE_AVATAR_MAX_DIMENSION * PROFILE_AVATAR_MAX_DIMENSION
PROFILE_AVATAR_MIN_DIMENSION = 64
PROFILE_AVATAR_URL = "/api/v1/profile/me/avatar"

_AVATAR_JPEG_QUALITY = 90
_AVATAR_WEBP_QUALITY = 90
_PIL_FORMATS = {
    "image/png": "PNG",
    "image/jpeg": "JPEG",
    "image/webp": "WEBP",
}

Image.MAX_IMAGE_PIXELS = PROFILE_AVATAR_MAX_PIXELS

_ALLOWED_UPLOAD_CONTENT_TYPES = {None, "image/png", "image/jpeg", "image/webp"}
_STORED_AVATAR_CONTENT_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}


@dataclass(frozen=True)
class AvatarInspection:
    extension: str
    content_type: str
    width: int
    height: int


class AvatarValidationError(ValueError):
    def __init__(
        self,
        *,
        code: str,
        message: str,
        details: dict[str, object] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details


def avatar_version(avatar_path: str) -> str:
    # Stored names are "{user id}-{random hex}.{ext}": the random part is new on each upload and
    # never carries the user id.
    return Path(avatar_path).stem.rpartition("-")[2]


def avatar_url(avatar_path: str | None) -> str | None:
    # The version gives each new picture a new URL, so browsers never show a replaced one.
    return f"{PROFILE_AVATAR_URL}?v={avatar_version(avatar_path)}" if avatar_path else None


def season_member_avatar_url(
    *, season_id: uuid.UUID, user_id: uuid.UUID, avatar_path: str | None
) -> str | None:
    if not avatar_path:
        return None
    return f"/api/v1/seasons/{season_id}/members/{user_id}/avatar?v={avatar_version(avatar_path)}"


def avatar_storage_dir(settings: Settings) -> Path:
    return settings.profile_avatar_storage_dir


def avatar_file_path(*, settings: Settings, avatar_path: str) -> Path:
    storage_dir = avatar_storage_dir(settings).resolve()
    resolved = (storage_dir / avatar_path).resolve()
    resolved.relative_to(storage_dir)
    return resolved


def ensure_avatar_storage_dir(settings: Settings) -> Path:
    storage_dir = avatar_storage_dir(settings)
    storage_dir.mkdir(parents=True, exist_ok=True)
    return storage_dir


def avatar_file_exists(*, settings: Settings, avatar_path: str) -> bool:
    try:
        return avatar_file_path(settings=settings, avatar_path=avatar_path).exists()
    except ValueError:
        return False


def delete_avatar_file(*, settings: Settings, avatar_path: str | None) -> None:
    if not avatar_path:
        return
    try:
        path = avatar_file_path(settings=settings, avatar_path=avatar_path)
    except ValueError:
        return
    path.unlink(missing_ok=True)


def stored_avatar_file(*, settings: Settings, avatar_path: str) -> tuple[Path, str]:
    path = avatar_file_path(settings=settings, avatar_path=avatar_path)
    if not path.exists():
        raise FileNotFoundError(avatar_path)

    content_type = _STORED_AVATAR_CONTENT_TYPES.get(path.suffix.casefold())
    if content_type is None:
        raise FileNotFoundError(avatar_path)
    return path, content_type


def _validation_error(code: str, message: str) -> AvatarValidationError:
    return AvatarValidationError(code=code, message=message)


def _validate_decoded_image(
    image: Image.Image,
    *,
    inspection: AvatarInspection,
    expected_format: str,
) -> None:
    if image.format != expected_format:
        raise _validation_error(
            code="avatar_invalid_image",
            message="Profile image content does not match the uploaded type.",
        )
    if getattr(image, "is_animated", False) or getattr(image, "n_frames", 1) > 1:
        raise _validation_error(
            code="avatar_animated_not_allowed",
            message="Animated profile images are not allowed.",
        )
    if (image.width, image.height) != (inspection.width, inspection.height):
        raise _validation_error(
            code="avatar_invalid_image",
            message="Profile image is invalid.",
        )


def _normalize_decoded_image(
    data: bytes,
    *,
    inspection: AvatarInspection,
) -> tuple[AvatarInspection, bytes]:
    expected_format = _PIL_FORMATS[inspection.content_type]

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(data)) as image:
                _validate_decoded_image(
                    image,
                    inspection=inspection,
                    expected_format=expected_format,
                )
                image.verify()

            with Image.open(BytesIO(data)) as image:
                _validate_decoded_image(
                    image,
                    inspection=inspection,
                    expected_format=expected_format,
                )
                image.load()
                oriented = ImageOps.exif_transpose(image)
                try:
                    width, height = oriented.size
                    if (
                        width < PROFILE_AVATAR_MIN_DIMENSION
                        or height < PROFILE_AVATAR_MIN_DIMENSION
                    ):
                        raise _validation_error(
                            code="avatar_too_small",
                            message="Profile image is too small.",
                        )
                    if (
                        width > PROFILE_AVATAR_MAX_DIMENSION
                        or height > PROFILE_AVATAR_MAX_DIMENSION
                    ):
                        raise _validation_error(
                            code="avatar_dimensions_too_large",
                            message="Profile image dimensions are too large.",
                        )

                    if expected_format == "JPEG":
                        clean = oriented.convert("RGB")
                        save_kwargs: dict[str, object] = {
                            "quality": _AVATAR_JPEG_QUALITY,
                            "optimize": True,
                            "progressive": False,
                        }
                    else:
                        has_alpha = "A" in oriented.getbands() or "transparency" in oriented.info
                        mode = "RGBA" if has_alpha else "RGB"
                        clean = oriented.convert(mode)
                        save_kwargs = (
                            {"optimize": True, "compress_level": 9}
                            if expected_format == "PNG"
                            else {"quality": _AVATAR_WEBP_QUALITY, "method": 6}
                        )
                    try:
                        clean.info.clear()
                        output = BytesIO()
                        clean.save(output, format=expected_format, **save_kwargs)
                        normalized_data = output.getvalue()
                    finally:
                        clean.close()
                finally:
                    if oriented is not image:
                        oriented.close()

        return (
            replace(inspection, width=width, height=height),
            normalized_data,
        )
    except AvatarValidationError:
        raise
    except (
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
        MemoryError,
    ) as exc:
        raise _validation_error(
            code="avatar_dimensions_too_large",
            message="Profile image dimensions are too large.",
        ) from exc
    except (EOFError, OSError, SyntaxError, UnidentifiedImageError, ValueError) as exc:
        raise _validation_error(
            code="avatar_invalid_image",
            message="Profile image is invalid.",
        ) from exc


def _inspect_png(data: bytes) -> AvatarInspection | None:
    if len(data) < 24 or not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return None
    if data[12:16] != b"IHDR":
        return None
    width = int.from_bytes(data[16:20], "big")
    height = int.from_bytes(data[20:24], "big")
    # Walk chunk headers (length, type, data, CRC) so "acTL" bytes inside chunk data don't count.
    index = 8
    while index + 8 <= len(data):
        if data[index + 4 : index + 8] == b"acTL":
            raise _validation_error(
                code="avatar_animated_not_allowed",
                message="Animated profile images are not allowed.",
            )
        index += 12 + int.from_bytes(data[index : index + 4], "big")
    if index != len(data) or not data.endswith(b"\x00\x00\x00\x00IEND\xaeB`\x82"):
        return None
    return AvatarInspection(
        extension="png",
        content_type="image/png",
        width=width,
        height=height,
    )


def _inspect_jpeg(data: bytes) -> AvatarInspection | None:
    if len(data) < 4 or data[:2] != b"\xff\xd8" or data[-2:] != b"\xff\xd9":
        return None

    index = 2
    sof_markers = {
        0xC0,
        0xC1,
        0xC2,
        0xC3,
        0xC5,
        0xC6,
        0xC7,
        0xC9,
        0xCA,
        0xCB,
        0xCD,
        0xCE,
        0xCF,
    }
    inspection: AvatarInspection | None = None

    while index < len(data):
        if data[index] != 0xFF:
            return None
        while index < len(data) and data[index] == 0xFF:
            index += 1
        if index >= len(data):
            return None
        marker = data[index]
        index += 1
        if marker == 0xD9:
            return inspection if inspection is not None and index == len(data) else None
        if marker in {0xD8, 0xD9} or 0xD0 <= marker <= 0xD7 or marker == 0x01:
            continue
        if index + 2 > len(data):
            return None
        segment_length = int.from_bytes(data[index : index + 2], "big")
        if segment_length < 2 or index + segment_length > len(data):
            return None
        if marker in sof_markers and segment_length >= 7:
            height = int.from_bytes(data[index + 3 : index + 5], "big")
            width = int.from_bytes(data[index + 5 : index + 7], "big")
            inspection = AvatarInspection(
                extension="jpg",
                content_type="image/jpeg",
                width=width,
                height=height,
            )
        index += segment_length
        if marker != 0xDA:
            continue

        while index < len(data):
            if data[index] != 0xFF:
                index += 1
                continue
            marker_start = index
            index += 1
            while index < len(data) and data[index] == 0xFF:
                index += 1
            if index >= len(data):
                return None
            scan_marker = data[index]
            index += 1
            if scan_marker == 0x00 or 0xD0 <= scan_marker <= 0xD7:
                continue
            index = marker_start
            break
        else:
            return None

    return None


def _inspect_webp(data: bytes) -> AvatarInspection | None:
    if (
        len(data) < 30
        or data[:4] != b"RIFF"
        or data[8:12] != b"WEBP"
        or int.from_bytes(data[4:8], "little") + 8 != len(data)
    ):
        return None

    chunk = data[12:16]
    if chunk == b"VP8X":
        flags = data[20]
        if flags & 0x02:
            raise _validation_error(
                code="avatar_animated_not_allowed",
                message="Animated profile images are not allowed.",
            )
        width = 1 + int.from_bytes(data[24:27], "little")
        height = 1 + int.from_bytes(data[27:30], "little")
    elif chunk == b"VP8L":
        if len(data) < 25:
            return None
        b0, b1, b2, b3 = data[21:25]
        width = 1 + (((b1 & 0x3F) << 8) | b0)
        height = 1 + (((b3 & 0x0F) << 10) | (b2 << 2) | ((b1 & 0xC0) >> 6))
    elif chunk == b"VP8 ":
        if len(data) < 30 or data[23:26] != b"\x9d\x01\x2a":
            return None
        width = int.from_bytes(data[26:28], "little") & 0x3FFF
        height = int.from_bytes(data[28:30], "little") & 0x3FFF
    else:
        return None

    return AvatarInspection(
        extension="webp",
        content_type="image/webp",
        width=width,
        height=height,
    )


def inspect_avatar_upload(
    *,
    data: bytes,
    declared_content_type: str | None,
) -> AvatarInspection:
    if not data:
        raise _validation_error(
            code="avatar_invalid_image",
            message="Profile image is required.",
        )
    if len(data) > PROFILE_AVATAR_MAX_BYTES:
        raise _validation_error(
            code="avatar_too_large",
            message="Profile image must be 5 MB or smaller.",
        )

    normalized_content_type = (
        declared_content_type.split(";", 1)[0].strip().casefold()
        if declared_content_type is not None
        else None
    )
    if normalized_content_type in {"image/jpg", "image/jpeg"}:
        normalized_content_type = "image/jpeg"
    if normalized_content_type not in _ALLOWED_UPLOAD_CONTENT_TYPES:
        raise _validation_error(
            code="avatar_unsupported_type",
            message="Profile image must be png, jpg, jpeg, or webp.",
        )

    inspection = _inspect_png(data) or _inspect_jpeg(data) or _inspect_webp(data)
    if inspection is None:
        raise _validation_error(
            code="avatar_invalid_image",
            message="Profile image is invalid.",
        )
    if normalized_content_type is not None and inspection.content_type != normalized_content_type:
        raise _validation_error(
            code="avatar_invalid_image",
            message="Profile image content does not match the uploaded type.",
        )
    if (
        inspection.width < PROFILE_AVATAR_MIN_DIMENSION
        or inspection.height < PROFILE_AVATAR_MIN_DIMENSION
    ):
        raise _validation_error(
            code="avatar_too_small",
            message="Profile image is too small.",
        )
    if (
        inspection.width > PROFILE_AVATAR_MAX_DIMENSION
        or inspection.height > PROFILE_AVATAR_MAX_DIMENSION
    ):
        raise _validation_error(
            code="avatar_dimensions_too_large",
            message="Profile image dimensions are too large.",
        )
    return inspection


def normalize_avatar_upload(
    *,
    data: bytes,
    declared_content_type: str | None,
) -> tuple[AvatarInspection, bytes]:
    inspection = inspect_avatar_upload(
        data=data,
        declared_content_type=declared_content_type,
    )
    return _normalize_decoded_image(data, inspection=inspection)


__all__ = [
    "AvatarInspection",
    "AvatarValidationError",
    "PROFILE_AVATAR_MAX_BYTES",
    "PROFILE_AVATAR_MAX_DIMENSION",
    "PROFILE_AVATAR_MAX_PIXELS",
    "PROFILE_AVATAR_MIN_DIMENSION",
    "PROFILE_AVATAR_URL",
    "avatar_file_exists",
    "avatar_file_path",
    "avatar_storage_dir",
    "avatar_url",
    "avatar_version",
    "delete_avatar_file",
    "ensure_avatar_storage_dir",
    "inspect_avatar_upload",
    "normalize_avatar_upload",
    "season_member_avatar_url",
    "stored_avatar_file",
]
