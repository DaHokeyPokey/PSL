"""Import preview and commit API (#111, AID-051; #112, AID-056; #113, AID-066).

The preview routes parse and resolve pasted text or an uploaded file for a
destination and return the result. They never write: no Vault, deck, pool,
import-session or audit rows. One commit route adds reviewed rows to the caller's
own Profile Vault, all of them or none; the other creates one new Profile Deck for
the caller from reviewed rows, the deck and all its cards or nothing. Request bodies
are never logged.

A Weekly Add preview (#248) is matched to one season's sets and has no commit route:
its rows join the player's Weekly Add draft, and saving that draft is the only write.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable, Coroutine, Set
from typing import Any, Protocol

from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.types import Message

from app.core.config import Settings, get_settings
from app.core.errors import ApiError, request_id_from_request
from app.db.session import get_db_session
from app.modules.auth.dependencies import (
    AuthRateLimiterUnavailableError,
    consume_rate_limit,
    rate_limit_client_key,
    require_permission,
    require_verified_user,
)
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.services import SearchDbSession
from app.modules.decks import profile_decks
from app.modules.decks.schemas import ProfileDeckEnvelope
from app.modules.imports import limits
from app.modules.imports.dispatch import parse_import_source
from app.modules.imports.domain import ImportDestination, ImportKind
from app.modules.imports.resolution import resolve_for_destination
from app.modules.imports.schemas import (
    ImportCommitRequest,
    ImportDeckCommitRequest,
    ImportPreviewEnvelope,
    ImportPreviewResponse,
    ImportSourceFormat,
    ImportTextPreviewRequest,
)
from app.modules.imports.xlsx_parser import SheetChoice
from app.modules.profile.schemas import ProfileVaultEnvelope
from app.modules.vault import profile_vault
from app.modules.vault import services as card_pool_services

router = APIRouter(prefix="/imports", tags=["imports"])

_KINDS = {
    ImportDestination.PROFILE_VAULT: ImportKind.COLLECTION,
    ImportDestination.PROFILE_DECK: ImportKind.DECK,
    ImportDestination.SEASON_WEEKLY_ADD: ImportKind.COLLECTION,
}
# The permissions of the routes that will write the import (`save_profile_vault`,
# `create_profile_deck`, `upsert_weekly_submission`).
_WRITE_PERMISSIONS = {
    ImportDestination.PROFILE_VAULT: "profile_vault.write",
    ImportDestination.PROFILE_DECK: "profile_decks.write",
    ImportDestination.SEASON_WEEKLY_ADD: "season_vault.write",
}
_FILE_BODY = {
    "requestBody": {
        "required": True,
        "content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}},
    }
}


class ImportRateLimiter(Protocol):
    async def consume(self, *, scope: str, user_id: uuid.UUID, settings: Settings) -> bool:
        """Count one of the user's requests in `scope`; False once over the limit."""
        ...


class PostgresImportRateLimiter:
    """The auth limiter's shared PostgreSQL counters, keyed by an HMAC of the user ID."""

    async def consume(self, *, scope: str, user_id: uuid.UUID, settings: Settings) -> bool:
        client_key_hash = rate_limit_client_key(
            str(user_id), purpose=f"{scope}-rate-limit-user", settings=settings
        )
        return await consume_rate_limit(
            scope=scope,
            client_key_hash=client_key_hash,
            max_attempts=limits.RATE_LIMITS[scope],
            window_seconds=limits.RATE_LIMIT_WINDOW_SECONDS,
        )


def get_import_rate_limiter() -> ImportRateLimiter:
    return PostgresImportRateLimiter()


def _rate_limited(scope: str) -> Any:
    """A route dependency spending one request of the signed-in user's `scope` budget (#115).

    The user is resolved first, so an anonymous caller gets 401 and spends nothing. It
    runs before FastAPI validates the body, so an invalid import still spends budget.
    """

    async def _spend(
        context: AuthenticatedSessionContext = Depends(require_verified_user),
        settings: Settings = Depends(get_settings),
        limiter: ImportRateLimiter = Depends(get_import_rate_limiter),
        db: AsyncSession = Depends(get_db_session),
    ) -> None:
        # End auth's read transaction first, so a request never holds two pool connections.
        await db.commit()
        try:
            allowed = await limiter.consume(scope=scope, user_id=context.user.id, settings=settings)
        except AuthRateLimiterUnavailableError as exc:
            raise ApiError(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                code="import_rate_limiter_unavailable",
                message="Imports are temporarily unavailable.",
            ) from exc
        if not allowed:
            raise ApiError(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                code="rate_limit_exceeded",
                message="Too many requests. Please try again later.",
            )

    return Depends(_spend)


_PREVIEW_LIMIT = _rate_limited("import.preview")
_COMMIT_LIMIT = _rate_limited("import.commit")


@router.post("/preview", response_model=ImportPreviewEnvelope, dependencies=[_PREVIEW_LIMIT])
async def preview_text_import(
    payload: ImportTextPreviewRequest,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> ImportPreviewEnvelope:
    await require_permission(_WRITE_PERMISSIONS[payload.destination])(context)
    season_set_ids = await _season_set_ids(db, payload.destination, payload.season_id, context)
    return await _preview(db, payload.destination, text=payload.text, season_set_ids=season_set_ids)


@router.post(
    "/preview/file",
    response_model=ImportPreviewEnvelope,
    openapi_extra=_FILE_BODY,
    dependencies=[_PREVIEW_LIMIT],
)
async def preview_file_import(
    request: Request,
    destination: ImportDestination,
    filename: str = Query(min_length=1, max_length=limits.MAX_FIELD_CHARS),
    worksheet: int | None = Query(default=None, ge=0),
    season_id: uuid.UUID | None = None,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> ImportPreviewEnvelope:
    """Preview the raw file bytes in the request body; `filename`'s suffix picks the parser.

    `season_id` is required for `season_weekly_add`, whose rows are matched to that season's sets.
    """
    await require_permission(_WRITE_PERMISSIONS[destination])(context)
    season_set_ids = await _season_set_ids(db, destination, season_id, context)
    data = await _read_import_body(request)
    return await _preview(
        db,
        destination,
        data=data,
        filename=filename,
        worksheet=worksheet,
        season_set_ids=season_set_ids,
    )


async def _season_set_ids(
    db: card_pool_services.CardPoolDbSession,
    destination: ImportDestination,
    season_id: uuid.UUID | None,
    context: AuthenticatedSessionContext,
) -> set[uuid.UUID] | None:
    """A Weekly Add preview's season sets, for its members and admins only (D-040); else None."""
    if destination is not ImportDestination.SEASON_WEEKLY_ADD:
        return None
    if season_id is None:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_season_required",
            message="Choose a season to import into.",
        )
    try:
        return await card_pool_services.get_weekly_add_import_set_ids(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
        )
    except card_pool_services.CardPoolServiceError as exc:
        raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


class _CappedBodyRoute(APIRoute):
    """Reads the body under the import byte cap before FastAPI parses it (AID-060).

    FastAPI still parses and documents the JSON body itself; it only ever sees a body
    that passed the cap.
    """

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def capped_handler(request: Request) -> Response:
            try:
                declared = int(request.headers.get("content-length", ""))
            except ValueError:
                declared = 0  # No usable length; the streaming check still applies.
            limits.check_source_size(declared, limit=limits.MAX_FILE_BYTES)
            body = await _read_import_body(request)
            pending: list[Message] = [{"type": "http.request", "body": body}]

            async def replay() -> Message:
                # The read body once, then the real channel (for a disconnect).
                return pending.pop() if pending else await request.receive()

            return await handler(Request(request.scope, replay))

        return capped_handler


async def _body_row_count(request: Request) -> int | None:
    # Count the rows before FastAPI validates each one (AID-063), from the JSON FastAPI has
    # already decoded and cached. Malformed JSON or another shape is left to FastAPI's
    # own error response.
    try:
        document = await request.json()
    except ValueError, RecursionError:
        return None
    rows = document.get("rows") if isinstance(document, dict) else None
    return len(rows) if isinstance(rows, list) else None


# Route dependencies run in order, after the import limiter and before FastAPI validates
# the body, so an import over the row limit still spends budget (AID-074).
async def _check_vault_rows(request: Request) -> None:
    count = await _body_row_count(request)
    if count is not None:
        try:
            profile_vault.check_import_row_count(count)
        except profile_vault.ProfileVaultServiceError as exc:
            raise _api_error(exc) from exc


async def _check_deck_rows(request: Request) -> None:
    count = await _body_row_count(request)
    if count is not None:
        try:
            profile_decks.check_import_row_count(count)
        except profile_decks.ProfileDeckServiceError as exc:
            raise _api_error(exc) from exc


def _api_error(
    exc: profile_vault.ProfileVaultServiceError | profile_decks.ProfileDeckServiceError,
) -> ApiError:
    return ApiError(
        status_code=exc.status_code, code=exc.code, message=exc.message, details=exc.details
    )


async def commit_profile_vault_import(
    payload: ImportCommitRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(
        require_permission(_WRITE_PERMISSIONS[ImportDestination.PROFILE_VAULT])
    ),
    db: profile_vault.ProfileVaultDbSession = Depends(get_db_session),
) -> ProfileVaultEnvelope:
    """Add reviewed rows to the caller's own Profile Vault: every row, or none."""
    try:
        # Before a service item is built for every row; the service checks again.
        profile_vault.check_import_row_count(len(payload.rows))
        result = await profile_vault.import_profile_vault(
            db,
            user_id=context.user.id,
            items=[row.to_service_item() for row in payload.rows],
            request_id=request_id_from_request(request),
        )
    except profile_vault.ProfileVaultServiceError as exc:
        raise _api_error(exc) from exc
    return ProfileVaultEnvelope.from_result(result)


# `router.post` takes no route class, so this one route is added with its own.
router.add_api_route(
    "/commit/profile-vault",
    commit_profile_vault_import,
    methods=["POST"],
    response_model=ProfileVaultEnvelope,
    dependencies=[_COMMIT_LIMIT, Depends(_check_vault_rows)],
    route_class_override=_CappedBodyRoute,
)


async def commit_profile_deck_import(
    payload: ImportDeckCommitRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(
        require_permission(_WRITE_PERMISSIONS[ImportDestination.PROFILE_DECK])
    ),
    db: profile_decks.ProfileDeckDbSession = Depends(get_db_session),
) -> ProfileDeckEnvelope:
    """Create one Profile Deck for the caller from reviewed rows: the deck and every card, or none.

    Only `mainboard` and `commander` rows are accepted; PSL has no commander zone, so
    commander rows count toward the deck.
    A row from any other section rejects the whole import.
    """
    try:
        # Before a service item is built for every row; the service checks again.
        profile_decks.check_import_row_count(len(payload.rows))
        result = await profile_decks.import_profile_deck(
            db,
            user_id=context.user.id,
            name=payload.name,
            minimum_legal_card_count=payload.minimum_legal_card_count,
            items=[row.to_service_item() for row in payload.rows],
            request_id=request_id_from_request(request),
        )
    except profile_decks.ProfileDeckServiceError as exc:
        raise _api_error(exc) from exc
    return ProfileDeckEnvelope.from_result(result)


router.add_api_route(
    "/commit/profile-deck",
    commit_profile_deck_import,
    methods=["POST"],
    response_model=ProfileDeckEnvelope,
    status_code=status.HTTP_201_CREATED,
    dependencies=[_COMMIT_LIMIT, Depends(_check_deck_rows)],
    route_class_override=_CappedBodyRoute,
)


async def _read_import_body(request: Request) -> bytes:
    # The avatar upload's pattern: stop reading once the body passes the cap.
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        limits.check_source_size(total, limit=limits.MAX_FILE_BYTES)
        chunks.append(chunk)
    return b"".join(chunks)


async def _preview(
    db: SearchDbSession,
    destination: ImportDestination,
    *,
    text: str | None = None,
    data: bytes | None = None,
    filename: str | None = None,
    worksheet: int | None = None,
    season_set_ids: Set[uuid.UUID] | None = None,
) -> ImportPreviewEnvelope:
    # Parsing a large workbook is CPU-bound; keep it off the event loop.
    parsed = await asyncio.to_thread(
        parse_import_source,
        kind=_KINDS[destination],
        text=text,
        data=data,
        filename=filename,
        sheet_index=worksheet,
    )
    if isinstance(parsed, SheetChoice):
        preview = ImportPreviewResponse.worksheet_required(
            destination=destination, filename=filename, choice=parsed
        )
        return ImportPreviewEnvelope(preview=preview)
    # The parser accepted the file, so its suffix is one of the supported formats.
    source_format = (
        ImportSourceFormat.TEXT
        if filename is None
        else ImportSourceFormat(filename.rpartition(".")[2].lower())
    )
    resolutions = await resolve_for_destination(
        db, parsed.rows, destination, season_set_ids=season_set_ids
    )
    preview = ImportPreviewResponse.ready(
        destination=destination,
        source_format=source_format,
        filename=filename,
        parsed=parsed,
        resolutions=resolutions,
    )
    return ImportPreviewEnvelope(preview=preview)
