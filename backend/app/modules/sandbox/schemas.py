from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Literal, Self

from pydantic import AwareDatetime, BaseModel, model_validator

from app.modules.sandbox.services import SandboxClockState
from app.modules.seasons.models import SeasonStatus


class SandboxClockResponse(BaseModel):
    now: datetime
    real_now: datetime
    offset_seconds: int
    business_today: date

    @classmethod
    def from_state(cls, state: SandboxClockState) -> Self:
        return cls(
            now=state.now,
            real_now=state.real_now,
            offset_seconds=state.offset_seconds,
            business_today=state.business_today,
        )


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
    # Later sandbox issues add optional sections here.
    enabled: bool
    current_user_id: uuid.UUID
    clock: SandboxClockResponse | None = None
    seasons: list[SandboxSeasonSummary] = []
    users: list[SandboxUserSummary] = []


class SandboxClockUpdateRequest(BaseModel):
    reset: Literal[True] | None = None
    advance_days: int | None = None
    target_date: date | None = None
    target_now: AwareDatetime | None = None

    @model_validator(mode="after")
    def require_exactly_one_choice(self) -> Self:
        choices = (self.reset, self.advance_days, self.target_date, self.target_now)
        if sum(choice is not None for choice in choices) != 1:
            raise ValueError(
                "Choose exactly one of reset, advance_days, target_date, or target_now."
            )
        return self


class SandboxCompleteWeekRequest(BaseModel):
    include_current_user: bool = False


class SandboxCompletedPlayer(BaseModel):
    user_id: uuid.UUID
    username: str
    cards_added: int
    # Null in the playoffs, which have no weekly adds or deck step.
    remaining_allowance: int | None
    # The Sandbox Deck's size; null when it was not saved (see errors, e.g. not_enough_cards).
    deck_card_count: int | None
    matches_reported: int
    errors: list[str]


class SandboxOpenMatch(BaseModel):
    match_id: uuid.UUID
    # no_sandbox_deck: a player's deck step failed in this run (error_code says why) or did not
    # run for them. A player short of cards (not_enough_cards) plays without a deck instead.
    reason: Literal["excluded_player", "no_sandbox_deck", "disputed", "error"]
    error_code: str | None


class SandboxCompleteWeekResponse(BaseModel):
    phase: str
    # The regular-season week; null in the playoffs.
    week_completed: int | None
    sandbox_date: date
    # False when failed work held the clock (see errors; a retry runs the same week).
    clock_advanced: bool
    playoffs_finalized: bool
    players: list[SandboxCompletedPlayer]
    open_matches: list[SandboxOpenMatch]
