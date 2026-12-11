import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.base import get_db
from app.db.models import AccessSession
from app.main import app
from app.routers import auth

SESSION_URL = "/api/auth/session"
PASSWORD = "test-only-workspace-password"


@pytest.fixture
def client(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'auth.db'}")
    AccessSession.__table__.create(engine)
    settings = Settings(aenima_access_password=SecretStr(PASSWORD), auth_cookie_secure=True)

    def db():
        with Session(engine) as session:
            yield session

    monkeypatch.setattr(auth, "_login_attempts", {})
    monkeypatch.setitem(app.dependency_overrides, get_settings, lambda: settings)
    monkeypatch.setitem(app.dependency_overrides, get_db, db)
    with TestClient(app, base_url="https://testserver") as test_client:
        yield test_client, settings
    engine.dispose()


def test_locked_workspace_blocks_data_routes(client):
    browser, _ = client
    paths = [
        "/api/notes", "/api/graph", "/api/search", "/api/dimensions",
        "/api/concepts", "/api/dashboard/timeline", "/api/health",
    ]
    for path in paths:
        response = browser.get(path)
        assert response.status_code == 401, path
        assert response.headers["cache-control"] == "no-store"
    assert browser.post("/api/import/prompt", json={"body": "private"}).status_code == 401
    assert browser.get(SESSION_URL).json() == {"expires_in": None}


def test_login_and_logout_revoke_the_cookie_on_the_server(client):
    browser, _ = client
    assert browser.post(SESSION_URL, json={"password": "invalid"}).status_code == 401
    result = browser.post(SESSION_URL, json={"password": PASSWORD})
    assert result.status_code == 200
    cookie = result.headers["set-cookie"].lower()
    for attribute in ("httponly", "secure", "samesite=strict", "path=/api"):
        assert attribute in cookie

    token = browser.cookies[auth.COOKIE_NAME]
    assert browser.get(SESSION_URL).json()["expires_in"] > 0
    assert browser.delete(SESSION_URL).status_code == 204
    browser.cookies.set(auth.COOKIE_NAME, token, path="/api")
    assert browser.get("/api/notes").status_code == 401


def test_expired_session_and_password_change_close_access(client, monkeypatch):
    browser, settings = client
    monkeypatch.setattr(auth, "time", lambda: 1_000)
    assert browser.post(SESSION_URL, json={"password": PASSWORD}).status_code == 200
    monkeypatch.setattr(auth, "time", lambda: 1_000 + auth.SESSION_SECONDS)
    assert browser.get(SESSION_URL).json() == {"expires_in": None}

    assert browser.post(SESSION_URL, json={"password": PASSWORD}).status_code == 200
    settings.aenima_access_password = SecretStr("another-test-only-password")
    assert browser.get("/api/notes").status_code == 401


def test_origin_and_login_rate_are_checked(client):
    browser, _ = client
    origin = {"Origin": "https://untrusted.example"}
    assert browser.post(SESSION_URL, json={"password": PASSWORD}, headers=origin).status_code == 403
    assert browser.delete("/api/notes/note", headers=origin).status_code == 403

    for _ in range(auth.LOGIN_ATTEMPTS_PER_WINDOW):
        assert browser.post(SESSION_URL, json={"password": "invalid"}).status_code == 401
    assert browser.post(SESSION_URL, json={"password": PASSWORD}).status_code == 429


def test_missing_password_fails_closed(client):
    browser, settings = client
    settings.aenima_access_password = SecretStr("")
    assert browser.post(SESSION_URL, json={"password": PASSWORD}).status_code == 503
    assert browser.get("/api/notes").status_code == 503
