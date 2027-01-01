"""Import preview and commit API (#111, AID-051; #112, AID-056; #113, AID-066).

The preview routes parse and resolve pasted text or an uploaded file for a
destination and return the result. They never write: no Vault, deck, pool,
import-session or audit rows. One commit route adds reviewed rows to the caller's
own Profile Vault, all of them or none; the other creates one new Profile Deck for
the caller from reviewed rows, the deck and all its cards or nothing. Request bodies
are never logged.

A Weekly Add preview (#248) is matched to one season's sets and has no commit route:
its rows join the player's Weekly Add draft, and saving that draft is the only write.

The export routes (#274) send the caller's own Vault, a deck or a Season Pool as a file
(`exports.py`). They only read the cards; each writes one audit entry.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable, Coroutine, Set
from typing import Annotated, Any, Protocol, Self

from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.types import Message

from app.core.config import Settings, get_settings
from app.core.errors import ApiError, request_id_from_request
from app.db.session import get_db_session
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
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
from app.modules.decks import services as deck_services
from app.modules.decks.schemas import ProfileDeckEnvelope
from app.modules.imports import limits
from app.modules.imports.dispatch import parse_import_source
from app.modules.imports.domain import ImportDestination, ImportKind
from app.modules.imports.exports import ExportFormat, ExportRow, build_export, deck_rows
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


def _rate_limited(
    scope: str,
    *,
    unavailable: tuple[str, str] = (
        "import_rate_limiter_unavailable",
        "Imports are temporarily unavailable.",
    ),
    exceeded: tuple[str, str] = (
        "rate_limit_exceeded",
        "Too many requests. Please try again later.",
    ),
) -> Any:
    """A route dependency spending one request of the signed-in user's `scope` budget (#115).

    `unavailable` and `exceeded` are the (code, message) of the 503 and the 429.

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
                code=unavailable[0],
                message=unavailable[1],
            ) from exc
        if not allowed:
            raise ApiError(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                code=exceeded[0],
                message=exceeded[1],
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
        set_ids = await card_pool_services.get_weekly_add_import_set_ids(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
        )
    except card_pool_services.CardPoolServiceError as exc:
        raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc
    # End the read transaction, so the preview waits for its import slot (and reads the
    # body) holding no pool connection (#923).
    await db.commit()
    return set_ids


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


# At most this many heavy import jobs run at once: a preview's parse, card lookup and answer
# build, or an export's file build (AID-997); others wait for a slot. One workbook at the
# limits peaks near 229 MiB, and the rate limit is per user (#584, #923).
IMPORT_PARSE_MAX_CONCURRENCY = 2
_import_parse_slots = asyncio.Semaphore(IMPORT_PARSE_MAX_CONCURRENCY)


def _release_import_parse_slot(task: asyncio.Task[Any]) -> None:
    try:
        task.exception()
    except asyncio.CancelledError:
        pass
    _import_parse_slots.release()


class _ImportSlot:
    """One import slot, held for a whole heavy job (#584, #923).

    Enter it with no read transaction open: a request must never wait for a slot while it
    holds a pool connection the slot holders need (slot, then connection). It frees once on
    leaving the block, or, if the job's thread is still running then (the request was
    cancelled), when that thread finishes: a thread cannot be stopped.
    """

    def __init__(self) -> None:
        self._thread: asyncio.Task[Any] | None = None

    async def __aenter__(self) -> Self:
        await _import_parse_slots.acquire()
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        if self._thread is None or self._thread.done():
            _import_parse_slots.release()
        else:
            self._thread.add_done_callback(_release_import_parse_slot)

    async def run_in_thread[**P, T](
        self, func: Callable[P, T], /, *args: P.args, **kwargs: P.kwargs
    ) -> T:
        """Run CPU-bound work off the event loop."""
        self._thread = asyncio.create_task(asyncio.to_thread(func, *args, **kwargs))
        return await asyncio.shield(self._thread)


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
    # The parse, card lookup and answer build are all heavy, so one slot covers them (#923).
    async with _ImportSlot() as slot:
        parsed = await slot.run_in_thread(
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


# Exports (#274, AID-490): each under its source's own path, so a router without the
# `/imports` prefix. `/download`, not `/export`: `POST /seasons/{season_id}/decks/{deck_id}/export`
# copies a season deck to the profile. The caller is always the owner: the reads are the view's own service
# calls with the caller as owner, so another player's Vault, deck or pool is never found.
# Included before the seasons router (`app/api/router.py`), whose
# `/{season_id}/decks/{owner_user_id}/{deck_id}` would otherwise take the season deck path.
export_router = APIRouter(tags=["exports"])

# One budget for every export (D-167, AID-491), on the import limiter's shared counters.
_EXPORT_LIMIT = _rate_limited(
    "export",
    unavailable=("export_rate_limiter_unavailable", "Exports are temporarily unavailable."),
    exceeded=("export_rate_limit_exceeded", "Too many exports. Wait a minute and try again."),
)
ExportFormatQuery = Annotated[
    ExportFormat,
    Query(alias="format", description="csv, xlsx (Excel), moxfield or archidekt."),
]
_EXPORT_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "The export file, as an attachment.",
        "content": {
            "text/csv": {"schema": {"type": "string"}},
            "text/plain": {"schema": {"type": "string"}},
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                "schema": {"type": "string", "format": "binary"}
            },
        },
    }
}
# The Season Pool is read in pages of this size until every row is in the file.
_POOL_EXPORT_PAGE = 500


@export_router.get(
    "/profile/me/vault/download",
    response_class=Response,
    responses=_EXPORT_RESPONSES,
    dependencies=[_EXPORT_LIMIT],
)
async def download_profile_vault(
    request: Request,
    export_format: ExportFormatQuery,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_vault.read")),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    """The caller's own Profile Vault, every card, as a file."""
    async with _ImportSlot() as slot:
        try:
            result = await profile_vault.get_profile_vault(db, user_id=context.user.id)
        except profile_vault.ProfileVaultServiceError as exc:
            raise _api_error(exc) from exc
        rows = [
            ExportRow.of(item.card, item.set_record, item.total_quantity, item.entry.finish)
            for item in result.items
        ]
        return await _export_file(
            slot,
            db,
            request,
            context,
            rows=rows,
            export_format=export_format,
            title="PSL Vault",
            deck=False,
            action="profile.vault_export",
            resource_type="user",
            resource_id=context.user.id,
        )


@export_router.get(
    "/profile/me/decks/{deck_id}/download",
    response_class=Response,
    responses=_EXPORT_RESPONSES,
    dependencies=[_EXPORT_LIMIT],
)
async def download_profile_deck(
    deck_id: uuid.UUID,
    request: Request,
    export_format: ExportFormatQuery,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.read")),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    """One of the caller's own profile decks as a file; a Collection as its Vault rows (#283)."""
    async with _ImportSlot() as slot:
        try:
            result = await profile_decks.get_profile_deck(
                db, user_id=context.user.id, deck_id=deck_id
            )
        except profile_decks.ProfileDeckServiceError as exc:
            raise _api_error(exc) from exc
        collection = result.collection
        return await _export_file(
            slot,
            db,
            request,
            context,
            rows=(
                deck_rows(result.groups)
                if collection is None
                else [
                    ExportRow.of(item.card, item.set_record, item.quantity, item.finish)
                    for item in collection.cards
                ]
            ),
            export_format=export_format,
            title=result.deck.name,
            deck=collection is None,
            action="profile_deck.export",
            resource_type="profile_deck",
            resource_id=result.deck.id,
            target={"deck_id": str(result.deck.id)},
        )


@export_router.get(
    "/seasons/{season_id}/card-pool/download",
    response_class=Response,
    responses=_EXPORT_RESPONSES,
    dependencies=[_EXPORT_LIMIT],
)
async def download_season_pool(
    season_id: uuid.UUID,
    request: Request,
    export_format: ExportFormatQuery,
    context: AuthenticatedSessionContext = Depends(require_permission("season_vault.read")),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    """The caller's own Season Pool, every row it shows (included basic lands too), as a file."""
    async with _ImportSlot() as slot:
        rows: list[ExportRow] = []
        offset = 0
        while True:
            try:
                page = await card_pool_services.list_card_pool(
                    db,
                    season_id=season_id,
                    owner_user_id=context.user.id,
                    actor_user_id=context.user.id,
                    actor_global_roles=context.global_roles,
                    limit=_POOL_EXPORT_PAGE,
                    offset=offset,
                )
            except card_pool_services.CardPoolServiceError as exc:
                raise _season_api_error(exc) from exc
            rows.extend(
                ExportRow.of(item.card, item.set_record, item.entry.quantity, item.entry.finish)
                for item in page.results
            )
            if not page.has_more:
                break
            offset += page.limit
        return await _export_file(
            slot,
            db,
            request,
            context,
            rows=rows,
            export_format=export_format,
            title=f"{page.season.name} season pool",
            deck=False,
            action="card_pool.export",
            resource_type="season",
            resource_id=page.season.id,
            season_id=page.season.id,
            target={"season_id": str(page.season.id)},
        )


@export_router.get(
    "/seasons/{season_id}/decks/{deck_id}/download",
    response_class=Response,
    responses=_EXPORT_RESPONSES,
    dependencies=[_EXPORT_LIMIT],
)
async def download_season_deck(
    season_id: uuid.UUID,
    deck_id: uuid.UUID,
    request: Request,
    export_format: ExportFormatQuery,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.read")),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    """One of the caller's own season decks as a file."""
    async with _ImportSlot() as slot:
        try:
            result = await deck_services.get_season_deck(
                db,
                season_id=season_id,
                owner_user_id=context.user.id,
                actor_user_id=context.user.id,
                deck_id=deck_id,
                actor_global_roles=context.global_roles,
            )
        except deck_services.SeasonDeckServiceError as exc:
            raise _season_api_error(exc) from exc
        return await _export_file(
            slot,
            db,
            request,
            context,
            rows=deck_rows(result.groups),
            export_format=export_format,
            title=result.deck.name,
            deck=True,
            action="season_deck.export",
            resource_type="season_deck",
            resource_id=result.deck.id,
            season_id=result.season.id,
            target={"season_id": str(result.season.id), "deck_id": str(result.deck.id)},
        )


def _season_api_error(
    exc: card_pool_services.CardPoolServiceError | deck_services.SeasonDeckServiceError,
) -> ApiError:
    return ApiError(status_code=exc.status_code, code=exc.code, message=exc.message)


async def _export_file(
    slot: _ImportSlot,
    db: AsyncSession,
    request: Request,
    context: AuthenticatedSessionContext,
    *,
    rows: list[ExportRow],
    export_format: ExportFormat,
    title: str,
    deck: bool,
    action: str,
    resource_type: str,
    resource_id: uuid.UUID,
    season_id: uuid.UUID | None = None,
    target: dict[str, str] | None = None,
) -> Response:
    """Build the file in the route's import slot, taken before it read the rows (AID-997,
    #923), audit the export (D-167) and send the file as an attachment."""
    exported = await slot.run_in_thread(
        build_export, rows, export_format=export_format, title=title, deck=deck
    )
    await write_audit_event(
        db,
        action=action,
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=context.user.id,
        resource_type=resource_type,
        resource_id=resource_id,
        season_id=season_id,
        request_id=request_id_from_request(request),
        # The format and size only: never card names or file content (AID-491).
        metadata={
            "format": export_format.value,
            "row_count": exported.row_count,
            **(target or {}),
        },
    )
    await db.commit()
    return Response(
        content=exported.content,
        media_type=exported.media_type,
        # build_export names files from [a-z0-9-.] only, so the name needs no quoting rules.
        headers={"Content-Disposition": f'attachment; filename="{exported.filename}"'},
    )
