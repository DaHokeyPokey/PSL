from __future__ import annotations

import logging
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


class EmailSender(Protocol):
    async def send_account_action_email(self, preview: EmailPreview) -> None:
        raise NotImplementedError


class LocalEmailPreviewSender:
    async def send_account_action_email(self, preview: EmailPreview) -> None:
        logger.info(
            "Local account email preview: recipient=%s purpose=%s subject=%s "
            "action_url=%s expires_at=%s",
            preview.recipient_email,
            preview.purpose.value,
            preview.subject,
            preview.action_url,
            preview.expires_at.isoformat(),
        )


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
