from datetime import datetime, timezone
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.db.base import get_db
from app.db.models import Dimension, Node
from app.main import app

pytestmark = pytest.mark.usefixtures("authenticated_api")


def _make_node(content: str = "متن آزمایشی", title: str | None = "تیتر") -> Node:
    now = datetime.now(timezone.utc)
    return Node(
        id=uuid4(),
        type="note",
        title=title,
        content=content,
        occurred_at=now,
        occurred_precision="exact",
        impact=3,
        is_exception=False,
        created_at=now,
        updated_at=now,
    )


def test_patch_note_metadata_only_preserves_content_and_counts() -> None:
    node = _make_node(content="متن ثابت", title="قبلی")

    mock_db = MagicMock()
    mock_db.get.return_value = node
    mock_db.scalar.return_value = 2

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)
        resp = client.patch(
            f"/api/notes/{node.id}",
            json={"title": "عنوان تازه", "is_exception": True},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["title"] == "عنوان تازه"
        assert body["is_exception"] is True
        assert body["has_embedding"] is True
        assert body["embedding_chunk_count"] == 2
        mock_db.scalar.assert_called_once()
    finally:
        app.dependency_overrides.clear()


def test_patch_note_content_updates_text_without_legacy_delete() -> None:
    node = _make_node(content="متن قدیمی")

    mock_db = MagicMock()
    mock_db.get.return_value = node
    mock_db.scalar.return_value = 0

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)
        resp = client.patch(
            f"/api/notes/{node.id}",
            json={"content": "متن جدید و تغییریافته"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["content"] == "متن جدید و تغییریافته"
        assert body["has_embedding"] is False
        mock_db.scalar.assert_called_once()
        assert str(mock_db.scalar.call_args.args[0]).startswith("SELECT")
    finally:
        app.dependency_overrides.clear()


def test_delete_note_returns_204_and_404_when_missing() -> None:
    node = _make_node()
    mock_db = MagicMock()
    mock_db.get.side_effect = [node, None]

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)
        ok_resp = client.delete(f"/api/notes/{node.id}")
        assert ok_resp.status_code == 204
        mock_db.delete.assert_called_once_with(node)

        missing_resp = client.delete(f"/api/notes/{uuid4()}")
        assert missing_resp.status_code == 404
    finally:
        app.dependency_overrides.clear()


def test_create_dimension_conflict_and_success() -> None:
    now = datetime.now(timezone.utc)
    existing_dim = Dimension(id=1, name="حسی", color="#EC4899", sort_order=1, created_at=now)
    mock_db = MagicMock()

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)

        mock_db.scalar.return_value = existing_dim
        conflict = client.post("/api/dimensions", json={"name": "حسی", "color": "#112233"})
        assert conflict.status_code == 409

        mock_db.scalar.side_effect = [None, 5]

        def fake_refresh(obj):
            obj.id = 6
            obj.created_at = now

        mock_db.refresh.side_effect = fake_refresh
        created = client.post("/api/dimensions", json={"name": "فلسفی", "color": "#38BDF8"})
        assert created.status_code == 201
        assert created.json()["name"] == "فلسفی"
        assert created.json()["sort_order"] == 6
    finally:
        app.dependency_overrides.clear()
