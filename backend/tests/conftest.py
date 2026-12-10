import pytest

from app.main import app
from app.routers.auth import require_session


@pytest.fixture
def authenticated_api(monkeypatch):
    """Exercise data handlers independently of the authentication tests."""
    monkeypatch.setitem(app.dependency_overrides, require_session, lambda: None)
