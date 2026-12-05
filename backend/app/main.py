import asyncio
import os
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, status
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from starlette.convertors import PathConvertor, register_url_convertor
from starlette.staticfiles import PathLike
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.router import api_router
from app.core.config import get_settings, normalized_origin
from app.core.errors import (
    API_ERROR_RESPONSES,
    _error_response,
    register_exception_handlers,
    request_id_from_request,
)
from app.db.session import get_sessionmaker
from app.jobs.result_auto_confirm import run_result_auto_confirm_loop
from app.jobs.scryfall_sync import run_scryfall_sync_loop
from app.modules.sandbox.middleware import SandboxClockMiddleware
from app.modules.sandbox.routes import router as sandbox_router
from app.modules.sandbox.services import sandbox_is_enabled

_DEFAULT_FRONTEND_DIST = Path(__file__).resolve().parents[3] / "frontend" / "dist"
_LOCAL_ENVIRONMENTS = frozenset({"local", "development", "test"})
_UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_DATABASE_READINESS_TIMEOUT_SECONDS = 1.0
# Request body limits (#388). Paths are under the API prefix; a new large-upload route adds its
# path here.
_MAX_REQUEST_BODY_BYTES = 1024 * 1024  # Every other route (D-091).
# Above the 5 MiB import/avatar caps; those apply when reached first (D-052). The Vault save
# sends the whole Vault, about 85 bytes per printing, with no length cap (D-091).
_MAX_LARGE_REQUEST_BODY_BYTES = 6 * 1024 * 1024
_LARGE_BODY_PATH_PREFIXES = ("/imports/",)
_LARGE_BODY_ROUTES = frozenset({("PUT", "/profile/me/avatar"), ("PUT", "/profile/me/vault")})
_MAX_AUTH_REQUEST_BODY_BYTES = 16 * 1024  # Sign-in and the other auth forms (D-092).
_AUTH_BODY_PATH_PREFIX = "/auth/"


class _RequestBodyTooLarge(Exception):
    pass


class _RequestBodyCapMiddleware:
    """413 for a declared length over the cap, or once reads pass it before the response starts."""

    def __init__(self, app: ASGIApp, *, api_prefix: str) -> None:
        self.app = app
        self.api_prefix = api_prefix.rstrip("/")

    def _body_cap(self, scope: Scope) -> int:
        path: str = scope["path"]
        if path.startswith(self.api_prefix):
            # The sub-paths start with "/", so only whole path segments match.
            route_path = path[len(self.api_prefix) :]
            if route_path.startswith(_AUTH_BODY_PATH_PREFIX):
                return _MAX_AUTH_REQUEST_BODY_BYTES
            if (
                route_path.startswith(_LARGE_BODY_PATH_PREFIXES)
                or (scope["method"], route_path) in _LARGE_BODY_ROUTES
            ):
                return _MAX_LARGE_REQUEST_BODY_BYTES
        return _MAX_REQUEST_BODY_BYTES

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        cap = self._body_cap(scope)
        request = Request(scope)
        try:
            declared = int(request.headers.get("content-length", ""))
        except ValueError:
            declared = 0  # No usable length; the streaming count still applies.
        if declared > cap:
            await _request_body_too_large(request)(scope, receive, send)
            return

        received = 0
        too_large = False
        response_started = False

        async def capped_receive() -> Message:
            nonlocal received, too_large
            if too_large:
                raise _RequestBodyTooLarge
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > cap:
                    too_large = True
                    raise _RequestBodyTooLarge
            return message

        async def capped_send(message: Message) -> None:
            nonlocal response_started
            if too_large and not response_started:
                return  # The app's answer to the cut-off body (e.g. FastAPI's 400); the 413 replaces it.
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, capped_receive, capped_send)
        except _RequestBodyTooLarge:
            if response_started:
                raise  # Too late for a 413; the server drops the connection.
        if too_large and not response_started:
            await _request_body_too_large(request)(scope, receive, send)


def _request_body_too_large(request: Request) -> Response:
    return _error_response(
        request=request,
        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
        code="request_body_too_large",
        message="Request body is too large.",
    )


def _normalized_referer_origin(value: str) -> str | None:
    try:
        parsed = urlsplit(value.strip())
        if parsed.hostname is None:
            return None
        return normalized_origin(f"{parsed.scheme}://{parsed.netloc}")
    except ValueError:
        return None


class _CacheControlStaticFiles(StaticFiles):
    """StaticFiles that also sends Cache-Control, on 304 answers too."""

    def __init__(self, *, directory: Path, cache_control: str) -> None:
        super().__init__(directory=directory)
        self.cache_control = cache_control

    def file_response(
        self,
        full_path: PathLike,
        stat_result: os.stat_result,
        scope: Scope,
        status_code: int = 200,
    ) -> Response:
        response = super().file_response(full_path, stat_result, scope, status_code)
        response.headers["Cache-Control"] = self.cache_control
        return response


def create_app(frontend_dist: Path = _DEFAULT_FRONTEND_DIST) -> FastAPI:
    settings = get_settings()
    is_local_environment = settings.environment.strip().casefold() in _LOCAL_ENVIRONMENTS

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        # Worker mode syncs Scryfall in the background; startup never waits for it (D-121).
        sync_loop = (
            asyncio.create_task(run_scryfall_sync_loop())
            if settings.scryfall_sync_mode == "worker"
            else None
        )
        # Unanswered match results confirm at their deadline, whatever the sync mode (D-137).
        auto_confirm_loop = asyncio.create_task(run_result_auto_confirm_loop())
        try:
            yield
        finally:
            for loop in (sync_loop, auto_confirm_loop):
                if loop is not None:
                    loop.cancel()
                    with suppress(asyncio.CancelledError):
                        await loop

    app = FastAPI(
        title=settings.app_name,
        lifespan=lifespan,
        debug=settings.debug,
        # The docs and schema are for local development only; elsewhere these paths fall through.
        docs_url="/docs" if is_local_environment else None,
        redoc_url="/redoc" if is_local_environment else None,
        openapi_url="/openapi.json" if is_local_environment else None,
    )

    register_exception_handlers(app)
    # Added before the middleware below, so it runs inside it and its 413 gets the same headers.
    app.add_middleware(_RequestBodyCapMiddleware, api_prefix=settings.api_v1_prefix)

    @app.middleware("http")
    async def enforce_browser_security(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        origin = request.headers.get("origin")
        referer = request.headers.get("referer")
        trusted_origins = {
            value
            for value in (
                normalized_origin(settings.frontend_base_url),
                # The Host header is client-controlled, so the request's own host is trusted only locally.
                normalized_origin(str(request.base_url)) if is_local_environment else None,
            )
            if value is not None
        }
        if request.method in _UNSAFE_METHODS and request.cookies.get(settings.session_cookie_name):
            if origin is not None:
                browser_origin = normalized_origin(origin)
            elif referer is not None:
                browser_origin = _normalized_referer_origin(referer)
            else:
                browser_origin = None
            if browser_origin not in trusted_origins:
                response: Response = JSONResponse(
                    status_code=status.HTTP_403_FORBIDDEN,
                    content={
                        "error": {
                            "code": "csrf_origin_forbidden",
                            "message": "Request origin or referer is not allowed.",
                            "request_id": request_id_from_request(request),
                        }
                    },
                )
            else:
                response = await call_next(request)
        else:
            response = await call_next(request)

        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault(
            "Permissions-Policy",
            "geolocation=(), microphone=(), camera=()",
        )
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; base-uri 'self'; object-src 'none'; "
            "frame-ancestors 'none'; form-action 'self'; script-src 'self'; "
            "script-src-attr 'none'; style-src 'self'; style-src-attr 'unsafe-inline'; "
            "img-src 'self' data: https://cards.scryfall.io https://svgs.scryfall.io; "
            "font-src 'self'; connect-src 'self'; frame-src 'none'",
        )
        if not is_local_environment:
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
        return response

    app.include_router(api_router, prefix=settings.api_v1_prefix)
    if sandbox_is_enabled(settings):
        app.include_router(
            sandbox_router,
            prefix=settings.api_v1_prefix,
            responses=API_ERROR_RESPONSES,
        )
        app.add_middleware(SandboxClockMiddleware, api_prefix=settings.api_v1_prefix)

    @app.get("/healthz", tags=["system"])
    async def healthz() -> dict[str, str]:
        return {"status": "ok", "service": settings.app_name}

    @app.get("/readyz", tags=["system"])
    async def readyz() -> JSONResponse:
        try:
            async with asyncio.timeout(_DATABASE_READINESS_TIMEOUT_SECONDS):
                async with get_sessionmaker()() as session:
                    await session.execute(select(1))
        except Exception:
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content={"status": "not_ready"},
            )
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content={"status": "ready"},
        )

    index_html = frontend_dist / "index.html"
    if index_html.is_file():
        assets_dir = frontend_dist / "assets"
        if assets_dir.is_dir():
            # Asset names carry a content hash, so a cached copy never goes stale.
            hashed_assets = _CacheControlStaticFiles(
                directory=assets_dir, cache_control="public, max-age=31536000, immutable"
            )
            app.mount("/assets", hashed_assets, name="frontend-assets")
        # index.html and the other unhashed files are rechecked on every visit, so updates show at once.
        build_root_files = _CacheControlStaticFiles(
            directory=frontend_dist, cache_control="no-cache"
        )

        class _NonApiPathConvertor(PathConvertor):
            # An API path matching this GET-only route would get 405 instead of 404.
            regex = f"(?!{re.escape(settings.api_v1_prefix.strip('/') + '/')}).*"

        register_url_convertor("non_api_path", _NonApiPathConvertor())

        @app.get("/{full_path:non_api_path}", include_in_schema=False)
        async def frontend_spa(full_path: str, request: Request) -> Response:
            requested_file = (frontend_dist / full_path).resolve()
            try:
                requested_file.relative_to(frontend_dist.resolve())
            except ValueError:
                requested_file = index_html
            if not requested_file.is_file():
                requested_file = index_html
            return build_root_files.file_response(
                requested_file, requested_file.stat(), request.scope
            )

    return app


app = create_app()
