from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.security import generate_request_id, normalize_request_id

type ErrorDetail = dict[str, Any]
type ErrorDetails = ErrorDetail | list[ErrorDetail] | None
REQUEST_ID_STATE_ATTR = "psl_request_id"


class ApiErrorDetail(BaseModel):
    code: str
    message: str
    request_id: str | None = None
    details: Any | None = None


class ApiErrorResponse(BaseModel):
    error: ApiErrorDetail


API_ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    status_code: {
        "model": ApiErrorResponse,
        "description": "PSL error envelope.",
    }
    for status_code in (
        status.HTTP_400_BAD_REQUEST,
        status.HTTP_401_UNAUTHORIZED,
        status.HTTP_403_FORBIDDEN,
        status.HTTP_404_NOT_FOUND,
        status.HTTP_409_CONFLICT,
        status.HTTP_413_CONTENT_TOO_LARGE,
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        status.HTTP_429_TOO_MANY_REQUESTS,
        status.HTTP_500_INTERNAL_SERVER_ERROR,
        status.HTTP_502_BAD_GATEWAY,
        status.HTTP_503_SERVICE_UNAVAILABLE,
    )
}


class ApiError(Exception):
    def __init__(
        self,
        *,
        status_code: int,
        code: str,
        message: str,
        details: ErrorDetails = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        # Copied onto the error response, which is built fresh and drops a dependency's Response.
        self.headers = headers


def request_id_from_request(request: Request) -> str:
    cached_request_id = getattr(request.state, REQUEST_ID_STATE_ATTR, None)
    if isinstance(cached_request_id, str):
        return cached_request_id

    # With no header the server makes one, so audit rows and error bodies can still be traced.
    request_id = normalize_request_id(request.headers.get("x-request-id")) or generate_request_id()
    setattr(request.state, REQUEST_ID_STATE_ATTR, request_id)
    return request_id


def _error_response(
    *,
    request: Request,
    status_code: int,
    code: str,
    message: str,
    details: ErrorDetails = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    error: ErrorDetail = {
        "code": code,
        "message": message,
        "request_id": request_id_from_request(request),
    }
    if details is not None:
        error["details"] = details

    return JSONResponse(status_code=status_code, content={"error": error}, headers=headers)


def _safe_validation_errors(exc: RequestValidationError) -> list[ErrorDetail]:
    safe_errors: list[ErrorDetail] = []
    for error in exc.errors():
        safe_errors.append(
            {
                "loc": error.get("loc", []),
                "msg": error.get("msg", "Invalid input."),
                "type": error.get("type", "value_error"),
            }
        )
    return safe_errors


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def api_error_handler(request: Request, exc: ApiError) -> JSONResponse:
        return _error_response(
            request=request,
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
            details=exc.details,
            headers=exc.headers,
        )

    @app.exception_handler(StarletteHTTPException)
    async def http_error_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        status_code = exc.status_code
        if status_code == status.HTTP_404_NOT_FOUND:
            code = "not_found"
            message = "Not found."
        else:
            code = "request_failed"
            message = exc.detail if isinstance(exc.detail, str) else "Request failed."

        return _error_response(
            request=request,
            status_code=status_code,
            code=code,
            message=message,
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(
        request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        return _error_response(
            request=request,
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="validation_error",
            message="Request validation failed.",
            details=_safe_validation_errors(exc),
        )

    @app.exception_handler(Exception)
    async def unhandled_error_handler(request: Request, exc: Exception) -> JSONResponse:
        return _error_response(
            request=request,
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            code="internal_error",
            message="Internal server error.",
        )
