import asyncio
import re
from collections.abc import Awaitable, Callable
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, status
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from starlette.convertors import PathConvertor, register_url_convertor

from app.api.router import api_router
from app.core.config import get_settings
from app.core.errors import API_ERROR_RESPONSES, register_exception_handlers
from app.db.session import get_sessionmaker
from app.modules.sandbox.middleware import SandboxClockMiddleware
from app.modules.sandbox.routes import router as sandbox_router
from app.modules.sandbox.services import sandbox_is_enabled

_DEFAULT_FRONTEND_DIST = Path(__file__).resolve().parents[3] / "frontend" / "dist"
_LOCAL_ENVIRONMENTS = frozenset({"local", "development", "test"})
_UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_DATABASE_READINESS_TIMEOUT_SECONDS = 1.0


def _normalized_origin(value: str) -> str | None:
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
    if ":" in host:
        host = f"[{host}]"
    default_port = 80 if parsed.scheme == "http" else 443
    suffix = f":{port}" if port is not None and port != default_port else ""
    return f"{parsed.scheme}://{host}{suffix}"


def _normalized_referer_origin(value: str) -> str | None:
    try:
        parsed = urlsplit(value.strip())
        if parsed.hostname is None:
            return None
        return _normalized_origin(f"{parsed.scheme}://{parsed.netloc}")
    except ValueError:
        return None


def create_app(frontend_dist: Path = _DEFAULT_FRONTEND_DIST) -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        debug=settings.debug,
    )

    register_exception_handlers(app)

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
                _normalized_origin(settings.frontend_base_url),
                _normalized_origin(str(request.base_url)),
            )
            if value is not None
        }
        if request.method in _UNSAFE_METHODS and request.cookies.get(settings.session_cookie_name):
            if origin is not None:
                browser_origin = _normalized_origin(origin)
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
        if settings.environment.strip().casefold() not in _LOCAL_ENVIRONMENTS:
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
            app.mount("/assets", StaticFiles(directory=assets_dir), name="frontend-assets")

        class _NonApiPathConvertor(PathConvertor):
            # An API path matching this GET-only route would get 405 instead of 404.
            regex = f"(?!{re.escape(settings.api_v1_prefix.strip('/') + '/')}).*"

        register_url_convertor("non_api_path", _NonApiPathConvertor())

        @app.get("/{full_path:non_api_path}", include_in_schema=False)
        async def frontend_spa(full_path: str) -> FileResponse:
            requested_file = (frontend_dist / full_path).resolve()
            try:
                requested_file.relative_to(frontend_dist.resolve())
            except ValueError:
                requested_file = index_html
            if requested_file.is_file():
                return FileResponse(requested_file)
            return FileResponse(index_html)

    return app


app = create_app()
