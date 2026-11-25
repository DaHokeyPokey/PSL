from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Literal, Self

from pydantic import AwareDatetime, BaseModel, model_validator

from app.modules.sandbox.services import SandboxClockState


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


class SandboxStatusResponse(BaseModel):
    # Later sandbox issues add optional sections here (seasons, users).
    enabled: bool
    current_user_id: uuid.UUID
    clock: SandboxClockResponse | None = None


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
