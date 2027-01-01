import ipaddress
import re
import secrets
from functools import lru_cache
from os import environ
from pathlib import Path
from typing import Any, Literal, cast
from urllib.parse import urlsplit

from pydantic import Field, PrivateAttr, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_LOCAL_ENV_FILE = Path(__file__).resolve().parents[2] / ".env"
_LOCAL_ENVIRONMENTS = frozenset({"local", "development", "test"})
# Set to 1/true/yes/on to stop local environments from reading backend/.env. Isolated
# test topologies (the multi-worker rate-limit harness) use it so spawned processes can
# only see the settings handed to them explicitly.
IGNORE_LOCAL_ENV_FILE_VARIABLE = "PSL_IGNORE_LOCAL_ENV_FILE"
_TRUTHY_VALUES = frozenset({"1", "true", "yes", "on"})
_POSTGRES_IDENTIFIER_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
# Hostnames and IPv4 literals, after case-folding; IPv6 literals are checked with ipaddress.
_ORIGIN_HOSTNAME_PATTERN = re.compile(r"[a-z0-9.-]+")
_IPV4_LAST_LABEL_PATTERN = re.compile(r"[0-9]+|0x[0-9a-f]*")


def normalized_origin(value: str) -> str | None:
    """The http(s) origin a value names, or None. Shared by the CSRF check and settings validation."""
    # Browsers send ASCII origins (IDNs as xn-- punycode); checked before urlsplit lowercases the host.
    if not value.isascii():
        return None
    try:
        parsed = urlsplit(value.strip())
        if parsed.scheme not in {"http", "https"} or parsed.hostname is None:
            return None
        if (
            parsed.username is not None
            or parsed.password is not None
            or parsed.path not in {"", "/"}
            or parsed.query
            or parsed.fragment
        ):
            return None
        port = parsed.port
    except ValueError:
        return None

    host = parsed.hostname.casefold()
    if "[" in parsed.netloc:
        try:
            ipaddress.IPv6Address(host)
        except ValueError:
            return None
        host = f"[{host}]"
    elif _ORIGIN_HOSTNAME_PATTERN.fullmatch(host) is None:
        return None
    default_port = 80 if parsed.scheme == "http" else 443
    suffix = f":{port}" if port is not None and port != default_port else ""
    return f"{parsed.scheme}://{host}{suffix}"


def _is_loopback_url(value: str) -> bool:
    """True when the URL's host is localhost, a *.localhost name, or a loopback IP literal."""
    try:
        parsed = urlsplit(value.strip())
    except ValueError:
        return False
    # Origin rules on the authority only (a path is fine here): urlsplit and browsers disagree
    # on hosts with "\" or userinfo, e.g. https://psl.example\@localhost goes to psl.example.
    if normalized_origin(f"{parsed.scheme}://{parsed.netloc}") is None:
        return False
    host = parsed.hostname or ""
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


class Settings(BaseSettings):
    # hide_input_in_errors: a failed check must not print setting values (secrets) to logs.
    model_config = SettingsConfigDict(env_prefix="PSL_", extra="ignore", hide_input_in_errors=True)

    app_name: str = "Progressive Sealed League API"
    environment: str = "local"
    debug: bool = False
    api_v1_prefix: str = "/api/v1"
    frontend_base_url: str = "http://localhost:5173"
    session_cookie_name: str = "psl_session"
    auth_rate_limit_max_attempts: int = Field(default=10, ge=1)
    auth_rate_limit_window_seconds: float = Field(default=60.0, gt=0)
    auth_rate_limit_key: str | None = Field(
        default=None,
        min_length=1,
        repr=False,
        description="Stable HMAC key for distributed authentication rate-limit client keys.",
    )
    audit_correlation_key: SecretStr | None = Field(
        default=None,
        repr=False,
        description="Dedicated stable HMAC key for persisted audit IP and user-agent correlation.",
    )
    _ephemeral_audit_correlation_key: str = PrivateAttr(
        default_factory=lambda: secrets.token_urlsafe(32),
    )
    profile_avatar_storage_dir: Path = _LOCAL_ENV_FILE.parent / "profile-uploads" / "avatars"
    database_url: str | None = Field(
        default=None,
        repr=False,
        description="PostgreSQL URL. Set PSL_DATABASE_URL when database access is needed.",
    )
    database_schema: str = Field(
        default="psl",
        description="PostgreSQL schema used for application tables and Alembic migrations.",
        pattern=_POSTGRES_IDENTIFIER_PATTERN.pattern,
    )
    sql_echo: bool = False
    sandbox_enabled: bool = False
    scryfall_sync_mode: Literal["manual", "worker"] = Field(
        default="manual",
        description="Scryfall sync execution mode. manual: syncs run only from the Admin Sync button. worker: the app also syncs at startup and every 6 hours.",
    )
    email_provider: str = Field(
        default="local",
        description="Email delivery provider. Use 'local' for previews or 'resend' for beta delivery.",
    )
    email_from: str | None = Field(
        default=None,
        description="Sender address for production-like email delivery.",
    )
    email_reply_to: str | None = Field(
        default=None,
        description="Optional reply-to address for production-like email delivery.",
    )
    resend_api_key: str | None = Field(
        default=None,
        repr=False,
        description="Resend API key. Must be provided by environment/secret manager, never committed.",
    )
    bootstrap_admin_email: str | None = Field(
        default=None,
        description="Initial admin email for Docker/production bootstrap. Use secrets, never commit real values.",
    )
    bootstrap_admin_username: str | None = Field(
        default=None,
        description="Initial admin username for Docker/production bootstrap.",
    )
    bootstrap_admin_password: str | None = Field(
        default=None,
        repr=False,
        description="Initial admin password for Docker/production bootstrap. Use secrets, never commit real values.",
    )
    bootstrap_admin_display_name: str | None = Field(
        default=None,
        description="Optional initial admin display name for Docker/production bootstrap.",
    )

    @model_validator(mode="after")
    def reject_unsafe_environment_settings(self) -> Settings:
        environment = self.environment.strip().casefold()
        # Local mode drops Secure cookies and HSTS, so a real deployment must not land in it by accident.
        if environment in _LOCAL_ENVIRONMENTS and not _is_loopback_url(self.frontend_base_url):
            raise ValueError(
                "PSL_FRONTEND_BASE_URL must use a loopback host (localhost, *.localhost, "
                "127.0.0.0/8 or [::1]) in local environments; set PSL_ENVIRONMENT=production "
                "for a real deployment."
            )
        if environment not in _LOCAL_ENVIRONMENTS and (self.debug or self.sql_echo):
            raise ValueError("Debug and SQL echo are allowed only in local environments.")
        if environment not in _LOCAL_ENVIRONMENTS and self.sandbox_enabled:
            raise ValueError("PSL_SANDBOX_ENABLED is allowed only in local environments.")
        # Outside local environments it is the only trusted CSRF origin, so a bad value would 403 every write.
        if (
            environment not in _LOCAL_ENVIRONMENTS
            and normalized_origin(self.frontend_base_url) is None
        ):
            raise ValueError(
                "PSL_FRONTEND_BASE_URL must be an http(s) origin outside local environments."
            )

        configured_key = (
            self.audit_correlation_key.get_secret_value()
            if self.audit_correlation_key is not None
            else None
        )
        if configured_key is not None and not configured_key.strip():
            raise ValueError("PSL_AUDIT_CORRELATION_KEY must not be blank.")
        if environment not in _LOCAL_ENVIRONMENTS and configured_key is None:
            raise ValueError("PSL_AUDIT_CORRELATION_KEY is required outside local environments.")
        return self

    @property
    def resolved_audit_correlation_key(self) -> str:
        if self.audit_correlation_key is not None:
            return self.audit_correlation_key.get_secret_value()
        if self.environment.strip().casefold() in _LOCAL_ENVIRONMENTS:
            return self._ephemeral_audit_correlation_key
        raise RuntimeError("PSL_AUDIT_CORRELATION_KEY is not configured.")


def _may_be_loopback_url(value: str) -> bool:
    """_is_loopback_url plus the spellings a browser may still read as loopback, for the web start check.

    Kept apart so local environments accept no more than before: a trailing-dot localhost name, and
    an IPv4 host that is not a canonical dotted quad (127.1, 2130706433, 0x7f.0.0.1, 0177.0.0.1).
    """
    if _is_loopback_url(value):
        return True
    host = (urlsplit(value.strip()).hostname or "").removesuffix(".")
    if host == "localhost" or host.endswith(".localhost"):
        return True
    # WHATWG URL: a host whose last label is decimal digits or 0x hex is an IPv4 address.
    if ":" not in host and _IPV4_LAST_LABEL_PATTERN.fullmatch(host.rsplit(".", 1)[-1]):
        try:
            return ipaddress.IPv4Address(host).is_loopback
        except ValueError:
            return True  # a spelling ipaddress refuses; browsers may read it as 127.0.0.1
    return False


def reject_unsafe_web_start_settings(settings: Settings) -> None:
    """Outside local environments, refuse to start the web app with a setting every player would hit.

    Called from create_app() only, so the migrate and bootstrap-admin commands need none of these (#904).
    """
    if settings.environment.strip().casefold() in _LOCAL_ENVIRONMENTS:
        return
    # Without these, sign-in, sign-up, reset, import and export answer 503, and every reset and invite 500.
    for name, value in (
        ("PSL_AUTH_RATE_LIMIT_KEY", settings.auth_rate_limit_key),
        ("PSL_RESEND_API_KEY", settings.resend_api_key),
        ("PSL_EMAIL_FROM", settings.email_from),
    ):
        if not (value or "").strip():
            raise ValueError(f"{name} is required outside local environments.")
    if settings.email_provider.strip().casefold() != "resend":
        raise ValueError("PSL_EMAIL_PROVIDER must be resend outside local environments.")
    # It is the only trusted CSRF origin here, so the localhost default would 403 every signed-in change.
    if _may_be_loopback_url(settings.frontend_base_url):
        raise ValueError(
            "PSL_FRONTEND_BASE_URL must be the public site address, not a loopback host, "
            "outside local environments."
        )
    # Uvicorn reads it from the environment: unset trusts only 127.0.0.1 (every player gets the
    # proxy's address), and * trusts the client-written X-Forwarded-For, so sign-in limits miscount.
    forwarded_allow_ips = environ.get("FORWARDED_ALLOW_IPS", "").strip()
    if forwarded_allow_ips in {"", "*"}:
        raise ValueError(
            "FORWARDED_ALLOW_IPS must name the reverse proxy's address or network (not blank or *) "
            "outside local environments."
        )


def _should_load_local_env_file() -> bool:
    if environ.get(IGNORE_LOCAL_ENV_FILE_VARIABLE, "").strip().casefold() in _TRUTHY_VALUES:
        return False
    environment = environ.get("PSL_ENVIRONMENT", "local").strip().casefold()
    return environment in _LOCAL_ENVIRONMENTS


@lru_cache
def get_settings() -> Settings:
    if _should_load_local_env_file():
        settings_factory = cast(Any, Settings)
        return cast(Settings, settings_factory(_env_file=_LOCAL_ENV_FILE))
    return Settings()


def quote_postgres_identifier(identifier: str) -> str:
    if not _POSTGRES_IDENTIFIER_PATTERN.fullmatch(identifier):
        raise ValueError(
            "PostgreSQL identifier must contain only letters, numbers, and underscores."
        )
    return f'"{identifier}"'
