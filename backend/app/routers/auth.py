from hashlib import sha256
from hmac import compare_digest, digest
from secrets import token_urlsafe
from threading import Lock
from time import monotonic, time
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, SecretStr
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.base import get_db
from app.db.models import AccessSession

router = APIRouter(prefix="/api/auth", tags=["auth"])
COOKIE_NAME = "aenima_session"
SESSION_SECONDS = 8 * 60 * 60
LOGIN_WINDOW_SECONDS = 60
LOGIN_ATTEMPTS_PER_WINDOW = 8
MAX_TRACKED_ADDRESSES = 1024

_login_attempts: dict[str, tuple[float, int]] = {}
_login_attempts_lock = Lock()

Database = Annotated[Session, Depends(get_db)]
AuthSettings = Annotated[Settings, Depends(get_settings)]


class LoginRequest(BaseModel):
    password: SecretStr


class SessionStatus(BaseModel):
    expires_in: int | None = None


def check_request_origin(request: Request, settings: AuthSettings) -> None:
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    origin = request.headers.get("origin")
    trusted_origins = [str(request.base_url).rstrip("/"), *settings.cors_origin_list]
    if origin is not None and origin not in trusted_origins:
        raise HTTPException(status_code=403, detail="مبدأ درخواست مجاز نیست.")


def configured_password(settings: Settings) -> bytes:
    password = settings.aenima_access_password.get_secret_value()
    if not 16 <= len(password) <= 256 or len(password.strip()) < 16:
        raise HTTPException(status_code=503, detail="رمز ورود روی سرور تنظیم نشده است.")
    return password.encode("utf-8")


def check_login_limit(request: Request) -> None:
    address = request.client.host if request.client else "unknown"
    now = monotonic()
    with _login_attempts_lock:
        if len(_login_attempts) >= MAX_TRACKED_ADDRESSES:
            expired = [key for key, (deadline, _) in _login_attempts.items() if deadline <= now]
            for key in expired:
                del _login_attempts[key]

        deadline, attempts = _login_attempts.get(address, (0.0, 0))
        if deadline <= now:
            deadline, attempts = now + LOGIN_WINDOW_SECONDS, 0

        if attempts >= LOGIN_ATTEMPTS_PER_WINDOW or (
            address not in _login_attempts and len(_login_attempts) >= MAX_TRACKED_ADDRESSES
        ):
            raise HTTPException(
                status_code=429,
                detail="تعداد تلاش‌ها زیاد است. یک دقیقه دیگر امتحان کن.",
                headers={"Retry-After": str(LOGIN_WINDOW_SECONDS)},
            )
        _login_attempts[address] = (deadline, attempts + 1)


def cookie_digest(request: Request, password: bytes) -> str | None:
    token = request.cookies.get(COOKIE_NAME, "")
    if len(token) != 43 or not token.isascii():
        return None
    return digest(password, token.encode("ascii"), "sha256").hex()


def get_session_seconds(request: Request, db: Database, settings: AuthSettings) -> int | None:
    password = configured_password(settings)
    token_digest = cookie_digest(request, password)
    if token_digest is None:
        return None
    now = int(time())
    expires_at = db.scalar(
        select(AccessSession.expires_at).where(
            AccessSession.token_digest == token_digest,
            AccessSession.expires_at > now,
        )
    )
    return expires_at - now if expires_at is not None else None


def require_session(expires_in: Annotated[int | None, Depends(get_session_seconds)]) -> None:
    if expires_in is None:
        raise HTTPException(status_code=401, detail="برای دسترسی وارد شو.")


@router.get("/session")
def session_status(expires_in: Annotated[int | None, Depends(get_session_seconds)]) -> SessionStatus:
    return SessionStatus(expires_in=expires_in)


@router.post("/session", dependencies=[Depends(check_request_origin)])
def login(
    payload: LoginRequest, request: Request, response: Response, db: Database, settings: AuthSettings
) -> SessionStatus:
    password = configured_password(settings)
    check_login_limit(request)
    supplied = payload.password.get_secret_value()
    if len(supplied) > 256 or not compare_digest(
        sha256(supplied.encode("utf-8", errors="surrogatepass")).digest(), sha256(password).digest()
    ):
        raise HTTPException(status_code=401, detail="رمز ورود اشتباه است.")

    now = int(time())
    previous_digest = cookie_digest(request, password)
    db.execute(delete(AccessSession).where(AccessSession.expires_at <= now))
    if previous_digest is not None:
        db.execute(delete(AccessSession).where(AccessSession.token_digest == previous_digest))

    token = token_urlsafe(32)
    db.add(
        AccessSession(
            token_digest=digest(password, token.encode("ascii"), "sha256").hex(),
            expires_at=now + SESSION_SECONDS,
        )
    )
    db.commit()
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=SESSION_SECONDS,
        path="/api",
        httponly=True,
        secure=settings.auth_cookie_secure,
        samesite="strict",
    )
    return SessionStatus(expires_in=SESSION_SECONDS)


@router.delete("/session", status_code=204, dependencies=[Depends(check_request_origin)])
def logout(request: Request, response: Response, db: Database, settings: AuthSettings) -> None:
    token_digest = cookie_digest(request, configured_password(settings))
    if token_digest is not None:
        db.execute(delete(AccessSession).where(AccessSession.token_digest == token_digest))
        db.commit()
    response.delete_cookie(
        COOKIE_NAME, path="/api", secure=settings.auth_cookie_secure, httponly=True, samesite="strict",
    )
