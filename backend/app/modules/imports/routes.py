"""Import preview and commit API (#111, AID-051; #112, AID-056).

The preview routes parse and resolve pasted text or an uploaded file for a
destination and return the result. They never write: no Vault, deck, pool,
import-session or audit rows. The commit route adds reviewed rows to the caller's
own Profile Vault, all of them or none. Request bodies are never logged.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, Query, Request

from app.core.errors import ApiError, request_id_from_request
from app.db.session import get_db_session
from app.modules.auth.dependencies import require_permission, require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.services import SearchDbSession
from app.modules.imports import limits
from app.modules.imports.dispatch import parse_import_source
from app.modules.imports.domain import ImportDestination, ImportKind
from app.modules.imports.resolution import resolve_for_destination
from app.modules.imports.schemas import (
    ImportCommitRequest,
    ImportPreviewEnvelope,
    ImportPreviewResponse,
    ImportSourceFormat,
    ImportTextPreviewRequest,
)
from app.modules.imports.xlsx_parser import SheetChoice
from app.modules.profile.schemas import ProfileVaultEnvelope
from app.modules.vault import profile_vault

router = APIRouter(prefix="/imports", tags=["imports"])

_KINDS = {
    ImportDestination.PROFILE_VAULT: ImportKind.COLLECTION,
    ImportDestination.PROFILE_DECK: ImportKind.DECK,
}
# The permissions of the routes that will write the import (`save_profile_vault`,
# `create_profile_deck`).
_WRITE_PERMISSIONS = {
    ImportDestination.PROFILE_VAULT: "profile_vault.write",
    ImportDestination.PROFILE_DECK: "profile_decks.write",
}
_FILE_BODY = {
    "requestBody": {
        "required": True,
        "content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}},
    }
}


@router.post("/preview", response_model=ImportPreviewEnvelope)
async def preview_text_import(
    payload: ImportTextPreviewRequest,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: SearchDbSession = Depends(get_db_session),
) -> ImportPreviewEnvelope:
    await require_permission(_WRITE_PERMISSIONS[payload.destination])(context)
    return await _preview(db, payload.destination, text=payload.text)


@router.post("/preview/file", response_model=ImportPreviewEnvelope, openapi_extra=_FILE_BODY)
async def preview_file_import(
    request: Request,
    destination: ImportDestination,
    filename: str = Query(min_length=1, max_length=limits.MAX_FIELD_CHARS),
    worksheet: int | None = Query(default=None, ge=0),
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: SearchDbSession = Depends(get_db_session),
) -> ImportPreviewEnvelope:
    """Preview the raw file bytes in the request body; `filename`'s suffix picks the parser."""
    await require_permission(_WRITE_PERMISSIONS[destination])(context)
    data = await _read_import_body(request)
    return await _preview(db, destination, data=data, filename=filename, worksheet=worksheet)


@router.post("/commit/profile-vault", response_model=ProfileVaultEnvelope)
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
        result = await profile_vault.import_profile_vault(
            db,
            user_id=context.user.id,
            items=[row.to_service_item() for row in payload.rows],
            request_id=request_id_from_request(request),
        )
    except profile_vault.ProfileVaultServiceError as exc:
        raise ApiError(
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
            details=exc.details,
        ) from exc
    return ProfileVaultEnvelope.from_result(result)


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
    resolutions = await resolve_for_destination(db, parsed.rows, destination)
    preview = ImportPreviewResponse.ready(
        destination=destination,
        source_format=source_format,
        filename=filename,
        parsed=parsed,
        resolutions=resolutions,
    )
    return ImportPreviewEnvelope(preview=preview)
