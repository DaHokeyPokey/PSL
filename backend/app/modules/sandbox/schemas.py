from __future__ import annotations

import uuid

from pydantic import BaseModel


class SandboxStatusResponse(BaseModel):
    # Later sandbox issues add optional sections here (clock, seasons, users).
    enabled: bool
    current_user_id: uuid.UUID
