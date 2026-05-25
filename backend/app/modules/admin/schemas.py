from __future__ import annotations

import uuid
from datetime import datetime
from typing import Self

from pydantic import BaseModel, ConfigDict

from app.modules.cards.models import ScryfallSyncRun, ScryfallSyncRunStatus


class AdminScryfallSyncRunResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    status: ScryfallSyncRunStatus
    started_at: datetime
    finished_at: datetime | None
    sets_seen_count: int
    sets_upserted_count: int
    sets_failed_count: int
    cards_seen_count: int
    cards_upserted_count: int
    cards_failed_count: int
    safe_error_summary: str | None

    @classmethod
    def from_run(cls, sync_run: ScryfallSyncRun) -> Self:
        return cls(
            id=sync_run.id,
            status=sync_run.status,
            started_at=sync_run.started_at,
            finished_at=sync_run.finished_at,
            sets_seen_count=sync_run.sets_seen_count,
            sets_upserted_count=sync_run.sets_upserted_count,
            sets_failed_count=sync_run.sets_failed_count,
            cards_seen_count=sync_run.cards_seen_count,
            cards_upserted_count=sync_run.cards_upserted_count,
            cards_failed_count=sync_run.cards_failed_count,
            safe_error_summary=sync_run.safe_error_summary,
        )


class AdminScryfallSyncStatusResponse(BaseModel):
    is_running: bool
    latest_run: AdminScryfallSyncRunResponse | None


class AdminScryfallSyncRunEnvelope(BaseModel):
    run: AdminScryfallSyncRunResponse


__all__ = [
    "AdminScryfallSyncRunEnvelope",
    "AdminScryfallSyncRunResponse",
    "AdminScryfallSyncStatusResponse",
]
