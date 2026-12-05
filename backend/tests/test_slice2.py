from datetime import datetime, timezone
from unittest.mock import MagicMock
from uuid import uuid4

from fastapi.testclient import TestClient

from app.db.base import get_db
from app.db.models import Concept, Dimension, Edge, Node, NodeEmbedding
from app.main import app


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


def test_patch_note_metadata_only_does_not_reembed(monkeypatch) -> None:
    node = _make_node(content="متن ثابت", title="قبلی")
    queued: list[object] = []
    monkeypatch.setattr("app.routers.notes.process_node_embedding", lambda nid: queued.append(nid))

    mock_db = MagicMock()
    mock_db.get.return_value = node
    mock_db.execute.return_value.all.return_value = [("whole", 1), ("llm_chunk", 2)]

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
        assert queued == []
        mock_db.execute.assert_called_once()  # only reads kind counts, no delete queries!
    finally:
        app.dependency_overrides.clear()


def test_patch_note_content_invalidates_embeddings_and_queues_reembed(monkeypatch) -> None:
    node = _make_node(content="متن قدیمی")
    queued: list[object] = []
    monkeypatch.setattr("app.routers.notes.process_node_embedding", lambda nid: queued.append(nid))

    mock_db = MagicMock()
    mock_db.get.return_value = node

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
        assert queued == [node.id]
        # Two deletes executed: NodeEmbedding for active model + suggested AI edges only.
        assert mock_db.execute.call_count == 2
        delete_sql = " ".join(str(c.args[0]) for c in mock_db.execute.call_args_list)
        assert "node_embeddings" in delete_sql
        assert "edges" in delete_sql
        assert "edges.status" in delete_sql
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


def test_create_manual_edge_validations_and_concept_creation() -> None:
    n1 = _make_node("یک")
    n2 = _make_node("دو")
    dim = Dimension(id=1, name="حسی", color="#EC4899", sort_order=1, created_at=datetime.now(timezone.utc))

    mock_db = MagicMock()

    def fake_get(model_cls, ident):
        if model_cls is Node and ident == n1.id:
            return n1
        if model_cls is Node and ident == n2.id:
            return n2
        if model_cls is Dimension and ident == 1:
            return dim
        return None

    mock_db.get.side_effect = fake_get
    mock_db.scalar.return_value = None  # concept_name doesn't exist yet

    def fake_refresh(obj):
        if getattr(obj, "id", None) is None:
            obj.id = uuid4()
        if getattr(obj, "created_at", None) is None:
            obj.created_at = datetime.now(timezone.utc)

    def fake_flush():
        for call in mock_db.add.call_args_list:
            obj = call.args[0]
            if isinstance(obj, Concept) and obj.id is None:
                obj.id = uuid4()

    mock_db.refresh.side_effect = fake_refresh
    mock_db.flush.side_effect = fake_flush
    mock_db.scalars.return_value.all.side_effect = [
        [dim],
        [],  # populated below once concept exists
    ]

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)

        self_loop = client.post(
            "/api/edges",
            json={"source_id": str(n1.id), "target_id": str(n1.id), "dimension_id": 1},
        )
        assert self_loop.status_code == 400

        empty_edge = client.post(
            "/api/edges",
            json={"source_id": str(n1.id), "target_id": str(n2.id)},
        )
        assert empty_edge.status_code == 400

        # Ensure serialize_edges gets the newly created concept
        created_concept = Concept(
            id=uuid4(),
            name="فشار مقایسه",
            dimension_id=1,
            created_at=datetime.now(timezone.utc),
            updated_at=datetime.now(timezone.utc),
        )
        mock_db.scalars.return_value.all.side_effect = None

        def scalars_side_effect(stmt):
            res = MagicMock()
            if "dimensions" in str(stmt):
                res.all.return_value = [dim]
            else:
                res.all.return_value = [created_concept]
            return res

        mock_db.scalars.side_effect = scalars_side_effect

        ok = client.post(
            "/api/edges",
            json={
                "source_id": str(n1.id),
                "target_id": str(n2.id),
                "dimension_id": 1,
                "concept_name": "فشار مقایسه",
                "intensity": 4,
            },
        )
        assert ok.status_code == 201
        body = ok.json()
        assert body["origin"] == "manual"
        assert body["status"] == "accepted"
        assert body["dimension_name"] == "حسی"
        assert body["dimension_color"] == "#EC4899"
        assert body["intensity"] == 4
    finally:
        app.dependency_overrides.clear()


def test_patch_edge_accept_and_reject_and_delete_behavior() -> None:
    now = datetime.now(timezone.utc)
    ai_edge = Edge(
        id=uuid4(),
        source_id=uuid4(),
        target_id=uuid4(),
        origin="ai_suggested",
        status="suggested",
        similarity=0.85,
        created_at=now,
        updated_at=now,
    )
    manual_edge = Edge(
        id=uuid4(),
        source_id=uuid4(),
        target_id=uuid4(),
        origin="manual",
        status="accepted",
        dimension_id=1,
        created_at=now,
        updated_at=now,
    )
    dim = Dimension(id=1, name="حسی", color="#EC4899", sort_order=1, created_at=now)
    concept = Concept(id=uuid4(), name="موسیقی و رهایی", dimension_id=1, created_at=now, updated_at=now)

    mock_db = MagicMock()
    mock_db.get.side_effect = lambda cls, ident: (
        ai_edge
        if cls is Edge and ident == ai_edge.id
        else manual_edge
        if cls is Edge and ident == manual_edge.id
        else dim
        if cls is Dimension and ident == 1
        else concept
        if cls is Concept and ident == concept.id
        else None
    )

    def scalars_side_effect(stmt):
        res = MagicMock()
        if "dimensions" in str(stmt):
            res.all.return_value = [dim]
        elif "concepts" in str(stmt):
            res.all.return_value = [concept]
        else:
            res.all.return_value = []
        return res

    mock_db.scalars.side_effect = scalars_side_effect

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)

        # Accepting suggested edge with dimension + concept_id
        accept_resp = client.patch(
            f"/api/edges/{ai_edge.id}",
            json={
                "status": "accepted",
                "dimension_id": 1,
                "concept_id": str(concept.id),
                "intensity": 5,
                "note": "هر دو درباره پناه به موسیقی هستن",
            },
        )
        assert accept_resp.status_code == 200
        accepted = accept_resp.json()
        assert accepted["status"] == "accepted"
        assert accepted["dimension_name"] == "حسی"
        assert accepted["concept_name"] == "موسیقی و رهایی"

        # Rejecting clears annotations
        reject_resp = client.patch(
            f"/api/edges/{ai_edge.id}",
            json={"status": "rejected"},
        )
        assert reject_resp.status_code == 200
        rejected = reject_resp.json()
        assert rejected["status"] == "rejected"
        assert rejected["dimension_id"] is None
        assert rejected["concept_id"] is None

        # Deleting AI edge marks rejected; deleting manual edge deletes row
        ai_edge.status = "accepted"
        del_ai = client.delete(f"/api/edges/{ai_edge.id}")
        assert del_ai.status_code == 204
        assert ai_edge.status == "rejected"
        mock_db.delete.assert_not_called()

        del_manual = client.delete(f"/api/edges/{manual_edge.id}")
        assert del_manual.status_code == 204
        mock_db.delete.assert_called_once_with(manual_edge)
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


def test_get_edge_detail_supports_note_and_chunk_edges_and_404() -> None:
    now = datetime.now(timezone.utc)
    n1 = _make_node("متن اول", "عنوان اول")
    n2 = _make_node("متن دوم", "عنوان دوم")
    chunk_edge_id = uuid4()
    note_edge_id = uuid4()

    note_edge = Edge(
        id=note_edge_id,
        source_id=n1.id,
        target_id=n2.id,
        origin="ai_suggested",
        status="suggested",
        discovery_mode="whole_on_axes",
        similarity=0.81,
        created_at=now,
        updated_at=now,
    )
    chunk_edge = Edge(
        id=chunk_edge_id,
        source_id=n1.id,
        target_id=n2.id,
        source_chunk_id=11,
        target_chunk_id=22,
        origin="ai_suggested",
        status="suggested",
        discovery_mode="chunk_to_chunk",
        similarity=0.79,
        created_at=now,
        updated_at=now,
    )
    c1 = NodeEmbedding(
        id=11,
        node_id=n1.id,
        model="gemini-embedding-2",
        kind="llm_chunk",
        chunk_index=0,
        start_line=0,
        end_line=1,
        chunk_text="تکه اول",
        dimensions=3,
        vector=[1.0, 0.0, 0.0],
        created_at=now,
    )
    c2 = NodeEmbedding(
        id=22,
        node_id=n2.id,
        model="gemini-embedding-2",
        kind="llm_chunk",
        chunk_index=0,
        start_line=2,
        end_line=3,
        chunk_text="تکه دوم",
        dimensions=3,
        vector=[0.0, 1.0, 0.0],
        created_at=now,
    )

    mock_db = MagicMock()
    mock_db.get.side_effect = lambda cls, ident: (
        note_edge
        if cls is Edge and ident == note_edge_id
        else chunk_edge
        if cls is Edge and ident == chunk_edge_id
        else n1
        if cls is Node and ident == n1.id
        else n2
        if cls is Node and ident == n2.id
        else c1
        if cls is NodeEmbedding and ident == 11
        else c2
        if cls is NodeEmbedding and ident == 22
        else None
    )
    mock_db.execute.return_value.all.return_value = [("whole", 1), ("llm_chunk", 1)]

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)

        note_resp = client.get(f"/api/edges/{note_edge_id}")
        assert note_resp.status_code == 200
        note_body = note_resp.json()
        assert note_body["edge"]["id"] == str(note_edge_id)
        assert note_body["source_node"]["id"] == str(n1.id)
        assert note_body["target_node"]["id"] == str(n2.id)

        chunk_resp = client.get(f"/api/edges/{chunk_edge_id}")
        assert chunk_resp.status_code == 200
        chunk_body = chunk_resp.json()
        assert chunk_body["edge"]["graph_source_id"] == "chunk:11"
        assert chunk_body["edge"]["graph_target_id"] == "chunk:22"
        assert chunk_body["source_node"]["id"] == "chunk:11"
        assert chunk_body["source_node"]["content"] == "تکه اول"
        assert chunk_body["target_node"]["content"] == "تکه دوم"

        missing_resp = client.get(f"/api/edges/{uuid4()}")
        assert missing_resp.status_code == 404
    finally:
        app.dependency_overrides.clear()
