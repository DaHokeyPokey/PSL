from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

type ErrorDetail = dict[str, Any]
type ErrorDetails = ErrorDetail | list[ErrorDetail] | None


class ApiError(Exception):
    def __init__(
        self,
        *,
        status_code: int,
        code: str,
        message: str,
        details: ErrorDetails = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


def _request_id(request: Request) -> str | None:
    return request.headers.get("x-request-id")


def _error_response(
    *,
    request: Request,
    status_code: int,
    code: str,
    message: str,
    details: ErrorDetails = None,
) -> JSONResponse:
    error: ErrorDetail = {
        "code": code,
        "message": message,
    }
    request_id = _request_id(request)
    if request_id:
        error["request_id"] = request_id
    if details is not None:
        error["details"] = details

    return JSONResponse(status_code=status_code, content={"error": error})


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
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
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
