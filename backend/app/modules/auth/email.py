from __future__ import annotations

import html
import logging
import re
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Protocol
from zoneinfo import ZoneInfo

import httpx

from app.modules.auth.models import AccountActionTokenType

logger = logging.getLogger("app.auth.email")

# The league's business timezone (BUSINESS_TIMEZONE in seasons/shared.py), for recipients with no
# profile timezone.
EMAIL_TIMEZONE = "America/New_York"


class EmailDeliveryError(Exception):
    def __init__(self) -> None:
        super().__init__("Email delivery failed.")


@dataclass(frozen=True)
class EmailPreview:
    recipient_email: str
    purpose: AccountActionTokenType
    subject: str
    action_url: str
    expires_at: datetime
    recipient_timezone: str | None = None


@dataclass(frozen=True)
class SeasonInviteEmailPreview:
    recipient_email: str
    subject: str
    action_url: str
    expires_at: datetime
    season_name: str
    invited_by_username: str
    recipient_timezone: str | None = None


class EmailSender(Protocol):
    async def send_account_action_email(self, preview: EmailPreview) -> None:
        raise NotImplementedError

    async def send_season_invite_email(self, preview: SeasonInviteEmailPreview) -> None:
        raise NotImplementedError


class ResendEmailSender:
    def __init__(
        self,
        *,
        api_key: str,
        from_email: str,
        reply_to: str | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._api_key = api_key
        self._from_email = from_email
        self._reply_to = reply_to
        self._http_client = http_client

    async def send_account_action_email(self, preview: EmailPreview) -> None:
        await self._send_email(
            to_email=preview.recipient_email,
            subject=preview.subject,
            html_body=_account_action_html(preview),
            text_body=_account_action_text(preview),
        )

    async def send_season_invite_email(self, preview: SeasonInviteEmailPreview) -> None:
        await self._send_email(
            to_email=preview.recipient_email,
            subject=preview.subject,
            html_body=_season_invite_html(preview),
            text_body=_season_invite_text(preview),
        )

    async def _send_email(
        self,
        *,
        to_email: str,
        subject: str,
        html_body: str,
        text_body: str,
    ) -> None:
        payload: dict[str, object] = {
            "from": self._from_email,
            "to": [to_email],
            "subject": subject,
            "html": html_body,
            "text": text_body,
        }
        if self._reply_to:
            payload["reply_to"] = self._reply_to

        try:
            if self._http_client is not None:
                response = await self._http_client.post(
                    "https://api.resend.com/emails",
                    headers={"Authorization": f"Bearer {self._api_key}"},
                    json=payload,
                )
            else:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    response = await client.post(
                        "https://api.resend.com/emails",
                        headers={"Authorization": f"Bearer {self._api_key}"},
                        json=payload,
                    )
        except httpx.HTTPError as exc:
            logger.warning("Resend email delivery failed: %s", exc.__class__.__name__)
            raise EmailDeliveryError() from exc

        if response.status_code < 200 or response.status_code >= 300:
            logger.warning("Resend email delivery failed with status=%s", response.status_code)
            raise EmailDeliveryError()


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
    return re.sub(r"([?#&]token=)[^&#]+", r"\1[REDACTED]", action_url)


def _format_expiry(expires_at: datetime, timezone: str | None) -> str:
    # The recipient's profile timezone, or the league's Eastern time without one, with its name:
    # "Mon, Nov 30, 2026, 10:15 PM EST". Built by hand because %-d and %-I fail on Windows.
    local = expires_at.astimezone(ZoneInfo(timezone or EMAIL_TIMEZONE))
    hour = local.hour % 12 or 12
    return (
        f"{local:%a}, {local:%b} {local.day}, {local.year}, "
        f"{hour}:{local:%M} {local:%p} {local.tzname()}"
    )


def _account_action_html(preview: EmailPreview) -> str:
    action_url = html.escape(preview.action_url, quote=True)
    return (
        f"<p>{html.escape(preview.subject)}</p>"
        f'<p><a href="{action_url}">Continue in PSL</a></p>'
        f"<p>This link expires {html.escape(_format_expiry(preview.expires_at, preview.recipient_timezone))}.</p>"
    )


def _account_action_text(preview: EmailPreview) -> str:
    return (
        f"{preview.subject}\n\n{preview.action_url}\n\n"
        f"This link expires {_format_expiry(preview.expires_at, preview.recipient_timezone)}."
    )


def _season_invite_html(preview: SeasonInviteEmailPreview) -> str:
    action_url = html.escape(preview.action_url, quote=True)
    return (
        f"<p>You were invited to {html.escape(preview.season_name)} by "
        f"{html.escape(preview.invited_by_username)}.</p>"
        f'<p><a href="{action_url}">View season invite</a></p>'
        f"<p>This invite expires {html.escape(_format_expiry(preview.expires_at, preview.recipient_timezone))}.</p>"
    )


def _season_invite_text(preview: SeasonInviteEmailPreview) -> str:
    return (
        f"You were invited to {preview.season_name} by {preview.invited_by_username}.\n\n"
        f"{preview.action_url}\n\nThis invite expires {_format_expiry(preview.expires_at, preview.recipient_timezone)}."
    )


def build_email_verification_preview(
    *,
    recipient_email: str,
    action_url: str,
    expires_at: datetime,
    recipient_timezone: str | None = None,
) -> EmailPreview:
    return EmailPreview(
        recipient_email=recipient_email,
        purpose=AccountActionTokenType.EMAIL_VERIFICATION,
        subject="Verify your PSL account",
        action_url=action_url,
        expires_at=expires_at,
        recipient_timezone=recipient_timezone,
    )


def build_signup_invite_preview(
    *,
    recipient_email: str,
    action_url: str,
    expires_at: datetime,
    recipient_timezone: str | None = None,
) -> EmailPreview:
    # The verification email but for its subject, which also opens the body (#752).
    preview = build_email_verification_preview(
        recipient_email=recipient_email,
        action_url=action_url,
        expires_at=expires_at,
        recipient_timezone=recipient_timezone,
    )
    return replace(preview, subject="You're invited to PSL")


def build_password_reset_preview(
    *,
    recipient_email: str,
    action_url: str,
    expires_at: datetime,
    recipient_timezone: str | None = None,
) -> EmailPreview:
    return EmailPreview(
        recipient_email=recipient_email,
        purpose=AccountActionTokenType.PASSWORD_RESET,
        subject="Reset your PSL password",
        action_url=action_url,
        expires_at=expires_at,
        recipient_timezone=recipient_timezone,
    )


def build_season_invite_preview(
    *,
    recipient_email: str,
    action_url: str,
    expires_at: datetime,
    season_name: str,
    invited_by_username: str,
    recipient_timezone: str | None = None,
) -> SeasonInviteEmailPreview:
    return SeasonInviteEmailPreview(
        recipient_email=recipient_email,
        subject=f"You were invited to {season_name}",
        action_url=action_url,
        expires_at=expires_at,
        season_name=season_name,
        invited_by_username=invited_by_username,
        recipient_timezone=recipient_timezone,
    )
