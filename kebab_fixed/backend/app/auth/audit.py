"""Middleware audytu — loguje żądania zmieniające stan (kto/co/kiedy).

Best-effort: zapis do `audit_log` NIGDY nie może wywrócić żądania użytkownika.
Loguje POST/PUT/PATCH/DELETE na /api/ (poza /health). Subject pochodzi z
sesji ustawionej przez auth_middleware (request.state.subject).
"""
from __future__ import annotations

from fastapi import FastAPI, HTTPException, Request
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.exceptions import RequestValidationError

from app.db import execute
from app.logging_config import get_logger

logger = get_logger(__name__)

_AUDITED_METHODS = ("POST", "PUT", "PATCH", "DELETE")


def _subject_label(subject) -> str | None:
    if isinstance(subject, dict):
        return (subject.get("login") or subject.get("subject")
                or subject.get("user_id") or subject.get("id"))
    return str(subject) if subject else None


def _powod(detail) -> str:
    if isinstance(detail, dict):
        detail = detail.get("message") or detail.get("code") or ""
    return str(detail)[:500]


def zapamietuj_powody(app: FastAPI) -> None:
    """Powód odmowy (400/409/422…) do dziennika. Sam numer błędu nie mówił, co system
    odrzucił: 17.12.2026 hala dostała 8 odmów palety mięsa i nie było wiadomo dlaczego."""

    @app.exception_handler(HTTPException)
    async def _http(request: Request, exc: HTTPException):
        request.state.powod = _powod(exc.detail)
        return await http_exception_handler(request, exc)

    @app.exception_handler(RequestValidationError)
    async def _walidacja(request: Request, exc: RequestValidationError):
        # Bez wartości z formularza: mógłby w nich być PIN.
        request.state.powod = _powod("; ".join(
            f"{'.'.join(str(x) for x in e.get('loc', ()))}: {e.get('type', '')}" for e in exc.errors()))
        return await request_validation_exception_handler(request, exc)


async def audit_middleware(request: Request, call_next):
    response = await call_next(request)
    try:
        method = request.method
        path = request.url.path
        if (method in _AUDITED_METHODS
                and path.startswith("/api/")
                and "/health" not in path):
            subject = getattr(request.state, "subject", None)
            ip = request.client.host if request.client else None
            execute(
                "INSERT INTO audit_log (subject, method, path, status, ip, powod) "
                "VALUES (%s,%s,%s,%s,%s,%s)",
                (_subject_label(subject), method, path,
                 getattr(response, "status_code", None), ip,
                 getattr(request.state, "powod", None)),
            )
    except Exception:
        logger.warning("audit.log.write_failed", exc_info=True)
    return response
