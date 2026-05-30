from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from app.modules.auth.models import AccountActionTokenType

logger = logging.getLogger("app.auth.email")


@dataclass(frozen=True)
class EmailPreview:
    recipient_email: str
    purpose: AccountActionTokenType
    subject: str
    action_url: str
    expires_at: datetime


@dataclass(frozen=True)
class SeasonInviteEmailPreview:
    recipient_email: str
    subject: str
    action_url: str
    expires_at: datetime
    season_name: str
    invited_by_username: str


class EmailSender(Protocol):
    async def send_account_action_email(self, preview: EmailPreview) -> None:
        raise NotImplementedError

    async def send_season_invite_email(self, preview: SeasonInviteEmailPreview) -> None:
        raise NotImplementedError


class LocalEmailPreviewSender:
    async def send_account_action_email(self, preview: EmailPreview) -> None:
        logger.info(
            "Local account email preview: recipient=%s purpose=%s subject=%s "
            "action_url=%s expires_at=%s",
            preview.recipient_email,
            preview.purpose.value,
            preview.subject,
            _redact_token_query_value(preview.action_url),
            preview.expires_at.isoformat(),
        )

    async def send_season_invite_email(self, preview: SeasonInviteEmailPreview) -> None:
        logger.info(
            "Local season invite email preview: recipient=%s season=%s "
            "invited_by=%s subject=%s action_url=%s expires_at=%s",
            preview.recipient_email,
            preview.season_name,
            preview.invited_by_username,
            preview.subject,
            _redact_token_query_value(preview.action_url),
            preview.expires_at.isoformat(),
        )


def _redact_token_query_value(action_url: str) -> str:
    return re.sub(r"([?&]token=)[^&]+", r"\1[REDACTED]", action_url)


def build_email_verification_preview(
    *,
    recipient_email: str,
    action_url: str,
    expires_at: datetime,
) -> EmailPreview:
    return EmailPreview(
        recipient_email=recipient_email,
        purpose=AccountActionTokenType.EMAIL_VERIFICATION,
        subject="Verify your PSL account",
        action_url=action_url,
        expires_at=expires_at,
    )


def build_password_reset_preview(
    *,
    recipient_email: str,
    action_url: str,
    expires_at: datetime,
) -> EmailPreview:
    return EmailPreview(
        recipient_email=recipient_email,
        purpose=AccountActionTokenType.PASSWORD_RESET,
        subject="Reset your PSL password",
        action_url=action_url,
        expires_at=expires_at,
    )


def build_season_invite_preview(
    *,
    recipient_email: str,
    action_url: str,
    expires_at: datetime,
    season_name: str,
    invited_by_username: str,
) -> SeasonInviteEmailPreview:
    return SeasonInviteEmailPreview(
        recipient_email=recipient_email,
        subject=f"You were invited to {season_name}",
        action_url=action_url,
        expires_at=expires_at,
        season_name=season_name,
        invited_by_username=invited_by_username,
    )
