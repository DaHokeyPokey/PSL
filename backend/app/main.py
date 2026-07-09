from collections.abc import Awaitable, Callable
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from app.api.router import api_router
from app.core.config import get_settings
from app.core.errors import register_exception_handlers

_DEFAULT_FRONTEND_DIST = Path(__file__).resolve().parents[3] / "frontend" / "dist"


def create_app(frontend_dist: Path = _DEFAULT_FRONTEND_DIST) -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        debug=settings.debug,
    )

    register_exception_handlers(app)

    @app.middleware("http")
    async def add_security_headers(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault(
            "Permissions-Policy",
            "geolocation=(), microphone=(), camera=()",
        )
        return response

    app.include_router(api_router, prefix=settings.api_v1_prefix)

    @app.get("/healthz", tags=["system"])
    async def healthz() -> dict[str, str]:
        return {"status": "ok", "service": settings.app_name}

    index_html = frontend_dist / "index.html"
    if index_html.is_file():
        assets_dir = frontend_dist / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="frontend-assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def frontend_spa(full_path: str) -> FileResponse:
            if full_path.startswith(settings.api_v1_prefix.strip("/") + "/"):
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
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
