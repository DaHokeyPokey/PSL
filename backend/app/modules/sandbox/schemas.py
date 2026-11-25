from __future__ import annotations

import uuid
from datetime import date

from pydantic import BaseModel

from app.modules.seasons.models import SeasonStatus


class SandboxJumpTarget(BaseModel):
    key: str
    label: str
    target_date: date


class SandboxSeasonSummary(BaseModel):
    id: uuid.UUID
    name: str
    status: SeasonStatus
    phase: str
    current_week: int | None
    active_participant_count: int
    open_regular_match_count: int
    ready_playoff_match_count: int
    season_start_date: date | None
    season_end_date: date | None
    playoff_start_date: date | None
    playoff_end_date: date | None
    playoff_slots: int
    jump_targets: list[SandboxJumpTarget]


class SandboxUserSummary(BaseModel):
    id: uuid.UUID
    username: str
    display_name: str | None
    role_slugs: list[str]


class SandboxSwitchUserRequest(BaseModel):
    user_id: uuid.UUID


class SandboxStatusResponse(BaseModel):
    # Later sandbox issues add optional sections here (clock, seasons, users).
    enabled: bool
    current_user_id: uuid.UUID
    seasons: list[SandboxSeasonSummary] = []
    users: list[SandboxUserSummary] = []
