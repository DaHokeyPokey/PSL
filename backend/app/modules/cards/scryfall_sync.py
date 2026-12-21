from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator, Mapping, Sequence
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any, Protocol, cast

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.security import utc_now
from app.db.session import get_engine
from app.integrations.scryfall.client import ScryfallBulkFile, ScryfallClientError
from app.modules.cards.models import (
    CardPrinting,
    ScryfallSet,
    ScryfallSyncRun,
    ScryfallSyncRunStatus,
)

type JsonMapping = Mapping[str, Any]

DISALLOWED_SET_TYPES = frozenset(
    {
        "alchemy",
        "draft_innovation",
        "duel_deck",
        "funny",
        "memorabilia",
        "minigame",
        "promo",
        "token",
    }
)
DISALLOWED_CARD_LAYOUTS = frozenset(
    {
        "art_series",
        "double_faced_token",
        "emblem",
        "minigame",
        "planar",
        "scheme",
        "token",
        "vanguard",
    }
)
SAFE_ERROR_MAX_LENGTH = 500
DEFAULT_CARD_BATCH_SIZE = 1000
SCRYFALL_SYNC_LOCK_KEY = 16_001_016


class ScryfallSyncClient(Protocol):
    async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
        pass

    async def fetch_sets(self) -> Sequence[JsonMapping]:
        pass

    def iter_default_cards(self, download_uri: str) -> AsyncIterator[JsonMapping]:
        pass


class ScryfallSyncLock(Protocol):
    async def acquire(self) -> bool:
        pass

    async def release(self) -> None:
        pass


class ScryfallSyncDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
        pass

    async def flush(self) -> None:
        pass

    async def commit(self) -> None:
        pass

    async def rollback(self) -> None:
        pass


class ScryfallSyncAlreadyRunningError(RuntimeError):
    def __init__(self) -> None:
        super().__init__("A Scryfall sync is already running.")


class ScryfallSyncLockUnavailableError(RuntimeError):
    def __init__(self) -> None:
        super().__init__("Scryfall sync lock is unavailable.")


async def open_scryfall_sync_lock_connection() -> AsyncConnection:
    connection: AsyncConnection | None = None
    try:
        connection = get_engine().connect()
        await connection.start()
    except asyncio.CancelledError:
        if connection is not None:
            try:
                await connection.close()
            except Exception:
                pass
        raise
    except Exception:
        if connection is not None:
            try:
                await connection.close()
            except Exception:
                pass
        raise ScryfallSyncLockUnavailableError() from None
    if connection is None:
        raise ScryfallSyncLockUnavailableError()
    return connection


class PostgresScryfallSyncLock:
    def __init__(self, connection: AsyncConnection) -> None:
        self._connection = connection
        self._acquired = False

    async def acquire(self) -> bool:
        try:
            acquired = await self._connection.scalar(
                text("SELECT pg_try_advisory_lock(CAST(:lock_key AS bigint))"),
                {"lock_key": SCRYFALL_SYNC_LOCK_KEY},
            )
        except Exception:
            raise ScryfallSyncLockUnavailableError() from None

        if acquired is False:
            return False
        if acquired is not True:
            raise ScryfallSyncLockUnavailableError()
        self._acquired = True
        return True

    async def release(self) -> None:
        if not self._acquired:
            return
        self._acquired = False
        try:
            released = await self._connection.scalar(
                text("SELECT pg_advisory_unlock(CAST(:lock_key AS bigint))"),
                {"lock_key": SCRYFALL_SYNC_LOCK_KEY},
            )
            if released is not True:
                raise RuntimeError("Scryfall sync advisory lock release was not confirmed.")
        except asyncio.CancelledError:
            await self._invalidate_connection()
            raise
        except Exception:
            await self._invalidate_connection()

    async def _invalidate_connection(self) -> None:
        try:
            await self._connection.invalidate()
        except Exception:
            pass


async def scryfall_sync_is_running() -> bool:
    connection = await open_scryfall_sync_lock_connection()
    try:
        lock = PostgresScryfallSyncLock(connection)
        try:
            return not await lock.acquire()
        finally:
            await lock.release()
    finally:
        await connection.close()


def _normalize_code(value: object) -> str:
    return str(value).strip().casefold()


def _as_str(value: object) -> str | None:
    if isinstance(value, str):
        normalized = value.strip()
        return normalized or None
    return None


def _as_bool(value: object) -> bool:
    return value is True


def _as_int(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    return None


def _as_decimal(value: object) -> Decimal | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        return Decimal(str(value))
    except Exception:
        return None


_PRICE_LIMIT = Decimal("100000000")  # card_printings prices are Numeric(10, 2)


def _as_price(value: object) -> Decimal | None:
    """A price in cents-precision, or None for one the price columns can't hold."""
    price = _as_decimal(value)
    # In range before rounding, so quantize can't raise and no negative rounds to zero.
    if price is None or not price.is_finite() or not 0 <= price < _PRICE_LIMIT:
        return None
    # Rounded here, as the column would, so an unchanged price compares equal on the next sync.
    cents = price.quantize(Decimal("0.01"))
    # Rounding can carry up to the limit itself (99999999.999), which the column can't hold.
    return cents if cents < _PRICE_LIMIT else None


def _as_str_list(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str)]


def _as_json_object(value: object) -> dict[str, object]:
    if not isinstance(value, Mapping):
        return {}
    return {str(key): item for key, item in value.items()}


def _parse_uuid(value: object) -> uuid.UUID | None:
    if not isinstance(value, str):
        return None
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _parse_date(value: object) -> date | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _parse_datetime(value: object) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    normalized = value.removesuffix("Z")
    if normalized != value:
        normalized = f"{normalized}+00:00"
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)
    return parsed


def _is_allowed_set(raw_set: JsonMapping) -> bool:
    set_type = _normalize_code(raw_set.get("set_type"))
    return not _as_bool(raw_set.get("digital")) and set_type not in DISALLOWED_SET_TYPES


def _is_allowed_card(raw_card: JsonMapping, *, allowed_set_codes: set[str]) -> bool:
    set_code = _normalize_code(raw_card.get("set"))
    layout = _normalize_code(raw_card.get("layout"))
    set_type = _normalize_code(raw_card.get("set_type"))
    games = set(_as_str_list(raw_card.get("games")))
    return (
        set_code in allowed_set_codes
        and "paper" in games
        and not _as_bool(raw_card.get("digital"))
        and not _as_bool(raw_card.get("oversized"))
        and layout not in DISALLOWED_CARD_LAYOUTS
        and set_type not in DISALLOWED_SET_TYPES
    )


def _map_set_fields(
    raw_set: JsonMapping,
    raw_sets_by_code: Mapping[str, JsonMapping],
    *,
    is_allowed: bool,
) -> dict[str, object] | None:
    scryfall_id = _parse_uuid(raw_set.get("id"))
    code = _as_str(raw_set.get("code"))
    name = _as_str(raw_set.get("name"))
    set_type = _as_str(raw_set.get("set_type"))
    if scryfall_id is None or code is None or name is None or set_type is None:
        return None

    group = _top_level_parent_set(raw_set, raw_sets_by_code)
    return {
        "scryfall_id": scryfall_id,
        "code": _normalize_code(code),
        "mtgo_code": _as_str(raw_set.get("mtgo_code")),
        "arena_code": _as_str(raw_set.get("arena_code")),
        "name": name,
        "set_type": set_type,
        "released_at": _parse_date(raw_set.get("released_at")),
        "card_count": _as_int(raw_set.get("card_count")),
        "digital": _as_bool(raw_set.get("digital")),
        "icon_svg_uri": _as_str(raw_set.get("icon_svg_uri")),
        "scryfall_uri": _as_str(raw_set.get("scryfall_uri")),
        "search_uri": _as_str(raw_set.get("search_uri")),
        "group_code": _normalize_code(group.get("code")),
        "group_name": _as_str(group.get("name")),
        "is_allowed_for_beta": is_allowed,
    }


def _raw_sets_by_code(raw_sets: Sequence[JsonMapping]) -> dict[str, JsonMapping]:
    # Every set Scryfall lists, digital and disallowed ones too: a set's parent may be either.
    return {
        _normalize_code(code): raw_set
        for raw_set in raw_sets
        if (code := _as_str(raw_set.get("code"))) is not None
        and _as_str(raw_set.get("name")) is not None
    }


def _top_level_parent_set(
    raw_set: JsonMapping,
    raw_sets_by_code: Mapping[str, JsonMapping],
) -> JsonMapping:
    group = raw_set
    reached_codes = {_normalize_code(raw_set.get("code"))}
    while (parent_code := _as_str(group.get("parent_set_code"))) is not None:
        parent_code = _normalize_code(parent_code)
        parent = raw_sets_by_code.get(parent_code)
        # A parent Scryfall doesn't list, or a loop back to a set already reached, ends the chain.
        if parent is None or parent_code in reached_codes:
            break
        reached_codes.add(parent_code)
        group = parent
    return group


def _card_text_field(raw_card: JsonMapping, field_name: str) -> str | None:
    value = _as_str(raw_card.get(field_name))
    if value is not None:
        return value

    faces = raw_card.get("card_faces")
    if not isinstance(faces, list) or not faces:
        return None
    first_face = faces[0]
    if not isinstance(first_face, Mapping):
        return None
    return _as_str(first_face.get(field_name))


def _card_colors(raw_card: JsonMapping) -> list[str]:
    colors = raw_card.get("colors")
    faces = raw_card.get("card_faces")
    # A two-faced card has its colors on each face only, so it takes its front face's (#835).
    if colors is None and isinstance(faces, list) and faces and isinstance(faces[0], Mapping):
        colors = faces[0].get("colors")
    return _as_str_list(colors)


FACE_TEXT_FIELDS = ("name", "mana_cost", "type_line", "oracle_text", "power", "toughness")
FACE_LIST_FIELDS = ("colors", "color_identity", "keywords")


def _card_image_uris(raw_card: JsonMapping) -> dict[str, object]:
    face_images = _card_face_image_uris(raw_card)
    image_uris = _as_json_object(raw_card.get("image_uris")) or _first_face_image_uris(raw_card)
    if len(face_images) > 1:
        image_uris["faces"] = face_images
    elif not face_images and len(parts := _card_parts(raw_card)) > 1:
        # A split, adventure, flip or prepare card: one image, so its halves are kept apart from flippable faces (#838).
        image_uris["parts"] = parts
    return image_uris


def _first_face_image_uris(raw_card: JsonMapping) -> dict[str, object]:
    faces = raw_card.get("card_faces")
    if not isinstance(faces, list) or not faces:
        return {}
    return _as_json_object(faces[0].get("image_uris")) if isinstance(faces[0], Mapping) else {}


def _card_faces(raw_card: JsonMapping) -> list[JsonMapping]:
    faces = raw_card.get("card_faces")
    if not isinstance(faces, list):
        return []
    return [face for face in faces if isinstance(face, Mapping)]


def _card_face_fields(face: JsonMapping) -> dict[str, object]:
    fields: dict[str, object] = {}
    for field_name in FACE_TEXT_FIELDS:
        text_value = _as_str(face.get(field_name))
        if text_value is not None:
            fields[field_name] = text_value
    for field_name in FACE_LIST_FIELDS:
        list_value = _as_str_list(face.get(field_name))
        if list_value:
            fields[field_name] = list_value
    return fields


def _card_parts(raw_card: JsonMapping) -> list[dict[str, object]]:
    parts = [_card_face_fields(face) for face in _card_faces(raw_card)]
    # A half with no text at all is bad metadata; it must not hide the card's own text.
    return [part for part in parts if any(field_name in part for field_name in FACE_TEXT_FIELDS)]


def _card_face_image_uris(raw_card: JsonMapping) -> list[dict[str, object]]:
    face_images: list[dict[str, object]] = []
    for face in _card_faces(raw_card):
        image_uris = _as_json_object(face.get("image_uris"))
        if image_uris:
            face_images.append({**image_uris, **_card_face_fields(face)})
    return face_images


def _map_card_fields(
    raw_card: JsonMapping,
    *,
    set_by_code: Mapping[str, ScryfallSet],
    is_allowed: bool,
) -> dict[str, object] | None:
    scryfall_id = _parse_uuid(raw_card.get("id"))
    set_record = set_by_code.get(_normalize_code(raw_card.get("set")))
    name = _as_str(raw_card.get("name"))
    collector_number = _as_str(raw_card.get("collector_number"))
    if scryfall_id is None or set_record is None or name is None or collector_number is None:
        return None

    prices = _as_json_object(raw_card.get("prices"))
    return {
        "scryfall_id": scryfall_id,
        "oracle_id": _parse_uuid(raw_card.get("oracle_id")),
        "set_id": set_record.id,
        "name": name,
        "search_name": name.casefold(),
        "lang": _as_str(raw_card.get("lang")) or "en",
        "collector_number": collector_number,
        "rarity": _as_str(raw_card.get("rarity")),
        "mana_cost": _card_text_field(raw_card, "mana_cost"),
        "cmc": _as_decimal(raw_card.get("cmc")),
        "type_line": _card_text_field(raw_card, "type_line"),
        "oracle_text": _card_text_field(raw_card, "oracle_text"),
        "power": _card_text_field(raw_card, "power"),
        "toughness": _card_text_field(raw_card, "toughness"),
        "colors": _card_colors(raw_card),
        "color_identity": _as_str_list(raw_card.get("color_identity")),
        "keywords": _as_str_list(raw_card.get("keywords")),
        "layout": _as_str(raw_card.get("layout")),
        "image_uris": _card_image_uris(raw_card),
        "legalities": _as_json_object(raw_card.get("legalities")),
        "games": _as_str_list(raw_card.get("games")),
        "finishes": _as_str_list(raw_card.get("finishes")),
        "digital": _as_bool(raw_card.get("digital")),
        "oversized": _as_bool(raw_card.get("oversized")),
        "promo": _as_bool(raw_card.get("promo")),
        "is_allowed_for_beta": is_allowed,
        "price_usd": _as_price(prices.get("usd")),
        "price_usd_foil": _as_price(prices.get("usd_foil")),
        "price_usd_etched": _as_price(prices.get("usd_etched")),
        "price_eur": _as_price(prices.get("eur")),
        "price_eur_foil": _as_price(prices.get("eur_foil")),
        "price_eur_etched": _as_price(prices.get("eur_etched")),
        "scryfall_updated_at": _parse_datetime(raw_card.get("updated_at")),
    }


async def _load_sets_by_scryfall_id(
    db: ScryfallSyncDbSession,
    scryfall_ids: Sequence[uuid.UUID],
) -> dict[uuid.UUID, ScryfallSet]:
    if not scryfall_ids:
        return {}

    result = await db.execute(select(ScryfallSet).where(ScryfallSet.scryfall_id.in_(scryfall_ids)))
    sets = cast(list[ScryfallSet], result.scalars().all())
    return {item.scryfall_id: item for item in sets}


async def _load_cards_by_scryfall_id(
    db: ScryfallSyncDbSession,
    scryfall_ids: Sequence[uuid.UUID],
) -> dict[uuid.UUID, CardPrinting]:
    if not scryfall_ids:
        return {}

    result = await db.execute(
        select(CardPrinting).where(CardPrinting.scryfall_id.in_(scryfall_ids))
    )
    cards = cast(list[CardPrinting], result.scalars().all())
    return {item.scryfall_id: item for item in cards}


async def _upsert_card_batch(
    db: ScryfallSyncDbSession,
    *,
    sync_run: ScryfallSyncRun,
    mapped_cards: Sequence[dict[str, object]],
) -> None:
    if not mapped_cards:
        return

    card_ids = [cast(uuid.UUID, fields["scryfall_id"]) for fields in mapped_cards]
    existing_cards = await _load_cards_by_scryfall_id(db, card_ids)
    for fields in mapped_cards:
        scryfall_id = cast(uuid.UUID, fields["scryfall_id"])
        card_record = existing_cards.get(scryfall_id)
        if card_record is None:
            if not fields["is_allowed_for_beta"]:
                # A card the filters reject is only taken out of play, never stored new (#413).
                continue
            card_record = CardPrinting(id=uuid.uuid4(), **fields)
            db.add(card_record)
        elif not _apply_model_fields(card_record, fields):
            continue
        sync_run.cards_upserted_count += 1

    await db.flush()
    await db.commit()


def _apply_model_fields(model: object, fields: Mapping[str, object]) -> bool:
    """Sets the fields that differ and says whether any did, so unchanged rows aren't counted."""
    changed = False
    for field_name, value in fields.items():
        if getattr(model, field_name) != value:
            setattr(model, field_name, value)
            changed = True
    return changed


async def _last_successful_bulk_updated_at(db: ScryfallSyncDbSession) -> object:
    result = await db.execute(
        select(ScryfallSyncRun.metadata_json)
        .where(ScryfallSyncRun.status == ScryfallSyncRunStatus.SUCCEEDED)
        .order_by(ScryfallSyncRun.started_at.desc())
        .limit(1)
    )
    metadata = result.scalars().first()
    return metadata.get("card_bulk_updated_at") if isinstance(metadata, Mapping) else None


def _safe_error_summary(exc: BaseException) -> str:
    if not isinstance(exc, ScryfallClientError):
        return "Scryfall sync failed."

    message = str(exc).strip() or exc.__class__.__name__
    message = " ".join(message.split())
    if len(message) > SAFE_ERROR_MAX_LENGTH:
        return f"{message[: SAFE_ERROR_MAX_LENGTH - 3]}..."
    return message


async def sync_scryfall_cards(
    db: ScryfallSyncDbSession,
    *,
    client: ScryfallSyncClient,
    lock: ScryfallSyncLock,
    started_by_user_id: uuid.UUID | None = None,
    card_batch_size: int = DEFAULT_CARD_BATCH_SIZE,
) -> ScryfallSyncRun:
    if not await lock.acquire():
        raise ScryfallSyncAlreadyRunningError()

    try:
        sync_run = ScryfallSyncRun(
            id=uuid.uuid4(),
            status=ScryfallSyncRunStatus.RUNNING,
            started_by_user_id=started_by_user_id,
            started_at=utc_now(),
            sets_seen_count=0,
            sets_upserted_count=0,
            sets_failed_count=0,
            cards_seen_count=0,
            cards_upserted_count=0,
            cards_failed_count=0,
            metadata_json={
                "source": "scryfall",
                "card_bulk_type": "default_cards",
                "card_batch_size": max(1, card_batch_size),
            },
        )
        db.add(sync_run)
        await db.flush()

        async def record_failed_sync(safe_error_summary: str) -> None:
            await db.rollback()
            sync_run.status = ScryfallSyncRunStatus.FAILED
            sync_run.finished_at = utc_now()
            sync_run.safe_error_summary = safe_error_summary
            db.add(sync_run)
            await db.flush()
            await db.commit()

        try:
            last_bulk_updated_at = await _last_successful_bulk_updated_at(db)
            bulk_file = await client.fetch_default_cards_bulk()
            # A new dict, not an in-place change: the JSONB column only notices reassignment.
            sync_run.metadata_json = {
                **sync_run.metadata_json,
                "card_bulk_updated_at": bulk_file.updated_at,
                "card_bulk_download_uri": bulk_file.download_uri,
            }
            if bulk_file.updated_at is not None and bulk_file.updated_at == last_bulk_updated_at:
                # The last successful run already read this file, so there is nothing to write.
                sync_run.status = ScryfallSyncRunStatus.SUCCEEDED
                sync_run.finished_at = utc_now()
                await db.flush()
                await db.commit()
                return sync_run

            raw_sets = list(await client.fetch_sets())

            sync_run.sets_seen_count = len(raw_sets)

            raw_sets_by_code = _raw_sets_by_code(raw_sets)
            mapped_sets: list[dict[str, object]] = []
            for raw_set in raw_sets:
                is_allowed = _is_allowed_set(raw_set)
                mapped_set = _map_set_fields(raw_set, raw_sets_by_code, is_allowed=is_allowed)
                if mapped_set is None:
                    # A rejected set that can't be read was skipped before #413; it still is.
                    if is_allowed:
                        sync_run.sets_failed_count += 1
                    continue
                mapped_sets.append(mapped_set)

            set_ids = [cast(uuid.UUID, fields["scryfall_id"]) for fields in mapped_sets]
            existing_sets = await _load_sets_by_scryfall_id(db, set_ids)
            set_by_code: dict[str, ScryfallSet] = {}
            for fields in mapped_sets:
                scryfall_id = cast(uuid.UUID, fields["scryfall_id"])
                set_record = existing_sets.get(scryfall_id)
                if set_record is None:
                    if not fields["is_allowed_for_beta"]:
                        # A set the filters reject is only taken out of play, never stored new.
                        continue
                    set_record = ScryfallSet(id=uuid.uuid4(), **fields)
                    db.add(set_record)
                    sync_run.sets_upserted_count += 1
                elif _apply_model_fields(set_record, fields):
                    sync_run.sets_upserted_count += 1
                set_by_code[set_record.code] = set_record

            await db.flush()
            await db.commit()

            allowed_set_codes = {
                code for code, set_record in set_by_code.items() if set_record.is_allowed_for_beta
            }
            mapped_card_batch: list[dict[str, object]] = []
            normalized_batch_size = max(1, card_batch_size)
            async for raw_card in client.iter_default_cards(bulk_file.download_uri):
                sync_run.cards_seen_count += 1
                is_allowed = _is_allowed_card(raw_card, allowed_set_codes=allowed_set_codes)
                mapped_card = _map_card_fields(
                    raw_card, set_by_code=set_by_code, is_allowed=is_allowed
                )
                if mapped_card is None:
                    # Includes a rejected card whose set was never stored: still skipped.
                    if is_allowed:
                        sync_run.cards_failed_count += 1
                    continue
                mapped_card_batch.append(mapped_card)
                if len(mapped_card_batch) >= normalized_batch_size:
                    await _upsert_card_batch(
                        db,
                        sync_run=sync_run,
                        mapped_cards=mapped_card_batch,
                    )
                    mapped_card_batch = []

            await _upsert_card_batch(
                db,
                sync_run=sync_run,
                mapped_cards=mapped_card_batch,
            )

            sync_run.finished_at = utc_now()
            if sync_run.sets_failed_count or sync_run.cards_failed_count:
                sync_run.status = ScryfallSyncRunStatus.FAILED
                sync_run.safe_error_summary = "Some Scryfall records could not be imported."
            elif not sync_run.cards_seen_count:
                # A success would mark this file as read and skip a corrected one.
                sync_run.status = ScryfallSyncRunStatus.FAILED
                sync_run.safe_error_summary = "Scryfall sent a card file with no cards."
            else:
                sync_run.status = ScryfallSyncRunStatus.SUCCEEDED
                sync_run.safe_error_summary = None

            await db.flush()
            await db.commit()
        except asyncio.CancelledError:
            try:
                await record_failed_sync("Scryfall sync was cancelled.")
            except Exception:
                pass
            raise
        except Exception as exc:
            await record_failed_sync(_safe_error_summary(exc))

        return sync_run
    finally:
        await lock.release()


__all__ = [
    "PostgresScryfallSyncLock",
    "SCRYFALL_SYNC_LOCK_KEY",
    "ScryfallSyncAlreadyRunningError",
    "ScryfallSyncClient",
    "ScryfallSyncDbSession",
    "ScryfallSyncLock",
    "ScryfallSyncLockUnavailableError",
    "open_scryfall_sync_lock_connection",
    "scryfall_sync_is_running",
    "sync_scryfall_cards",
]
