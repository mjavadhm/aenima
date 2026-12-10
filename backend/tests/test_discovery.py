from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
import numpy as np
import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.db.base import get_db
from app.db.models import Edge, Node
from app.main import app
from app.routers.graph import _build_node_label
from app.schemas import NoteCreate
from app.services.discovery import (
    ChunkVectorItem,
    build_deduplicated_axes,
    canonical_pair,
    compute_node_similarities,
    discover_axis_edges_for_node,
    discover_chunk_to_chunk_edges,
    discover_suggested_edges,
)
from app.services.embeddings import normalize_vector, split_into_paragraph_chunks

pytestmark = pytest.mark.usefixtures("authenticated_api")


def _word_token_counter(text: str) -> int:
    """Deterministic fake token counter: 1 token per whitespace-separated word + 1 per newline."""
    if not text:
        return 0
    return len(text.split()) + text.count("\n")


def test_split_into_paragraph_chunks_keeps_short_text_intact() -> None:
    text = "پاراگراف اول کوتاه است.\nپاراگراف دوم هم کوتاه است."
    chunks = split_into_paragraph_chunks(text, _word_token_counter, max_tokens=200)
    assert chunks == [text]


def test_split_into_paragraph_chunks_breaks_at_last_newline_before_limit() -> None:
    p1 = " ".join(["کلمه"] * 6)
    p2 = " ".join(["جمله"] * 6)
    p3 = " ".join(["احساس"] * 6)
    text = f"{p1}\n{p2}\n{p3}"

    # Limit of 15 fits p1 + "\n" + p2 (6 + 6 + 1 = 13 <= 15), not all three (20 > 15).
    chunks = split_into_paragraph_chunks(text, _word_token_counter, max_tokens=15)
    assert chunks == [f"{p1}\n{p2}", p3]
    for chunk in chunks:
        assert _word_token_counter(chunk) <= 15


def test_split_into_paragraph_chunks_handles_oversized_single_paragraph() -> None:
    oversized = " ".join(f"واژه{i}" for i in range(25))
    chunks = split_into_paragraph_chunks(oversized, _word_token_counter, max_tokens=10)
    assert len(chunks) == 3
    assert " ".join(chunks) == oversized
    assert all(_word_token_counter(chunk) <= 10 for chunk in chunks)


def test_compute_node_similarities_takes_max_across_multiple_chunks() -> None:
    target_id = uuid4()
    match_id = uuid4()
    other_id = uuid4()
    assert target_id != match_id != other_id

    # Target node has 2 chunks: chunk 0 = [1,0,0], chunk 1 = [0,1,0]
    target_vecs = [np.array([1.0, 0.0, 0.0], dtype=np.float32), np.array([0.0, 1.0, 0.0], dtype=np.float32)]
    candidates = {
        # Matches chunk 1 strongly (0.95) even though orthogonal to chunk 0
        match_id: [np.array([0.0, 0.95, float(np.sqrt(1 - 0.95**2))], dtype=np.float32)],
        other_id: [np.array([0.0, 0.0, 1.0], dtype=np.float32)],
    }

    ranked = compute_node_similarities(target_vecs, candidates)
    assert ranked[0][0] == match_id
    assert ranked[0][1] == pytest.approx(0.95, abs=1e-4)
    assert ranked[1][0] == other_id
    assert ranked[1][1] == pytest.approx(0.0, abs=1e-4)


def test_discover_suggested_edges_respects_floor_top_k_and_existing_pairs() -> None:
    n_target = UUID("00000000-0000-0000-0000-000000000001")
    n_already_rejected = UUID("00000000-0000-0000-0000-000000000002")
    n_best_new = UUID("00000000-0000-0000-0000-000000000003")
    n_second_new = UUID("00000000-0000-0000-0000-000000000004")
    n_below_floor = UUID("00000000-0000-0000-0000-000000000005")

    embedding_rows = [
        (n_target, [1.0, 0.0]),
        (n_target, [0.0, 1.0]),  # second chunk of target node
        (n_already_rejected, [0.99, 0.14]),
        (n_best_new, [0.9, 0.43589]),
        (n_second_new, [0.6, 0.8]),
        (n_below_floor, [0.2, 0.9798]),
    ]
    # Note: since target also has [0, 1], make n_below_floor orthogonal to both in 3D:
    embedding_rows = [
        (n_target, [1.0, 0.0, 0.0]),
        (n_target, [0.0, 1.0, 0.0]),
        (n_already_rejected, [0.99, 0.0, 0.141]),
        (n_best_new, [0.0, 0.92, 0.3919]),  # matches chunk 1 of n_target strongly!
        (n_second_new, [0.7, 0.0, 0.7141]),
        (n_below_floor, [0.1, 0.1, 0.9899]),
    ]
    existing_ai_edges = [(n_target, n_already_rejected, "whole", "whole")]

    mock_db = MagicMock()
    mock_db.execute.return_value.all.side_effect = [embedding_rows, existing_ai_edges]

    created = discover_suggested_edges(
        db=mock_db,
        node_id=n_target,
        model="gemini-embedding-001",
        base_floor=0.45,
        top_k=5,
    )

    # n_already_rejected is skipped; n_below_floor is < 0.45; only 2 new edges created (one per neighbor node!)
    assert created == 2
    added_edges = [call.args[0] for call in mock_db.add.call_args_list]
    assert len(added_edges) == 2
    pairs = {(e.source_id, e.target_id) for e in added_edges}
    assert pairs == {
        canonical_pair(n_target, n_best_new),
        canonical_pair(n_target, n_second_new),
    }
    assert all(e.origin == "ai_suggested" and e.status == "suggested" for e in added_edges)
    mock_db.commit.assert_called_once()


def test_note_create_validation_and_label_builder() -> None:
    with pytest.raises(ValidationError):
        NoteCreate(content="   \n\t ")

    valid = NoteCreate(title="   ", content="امروز توی دفتر حس غریبی داشتم\nبعد رفتم قدم زدم.")
    assert valid.title is None

    node_without_title = SimpleNamespace(
        title=None,
        content="یک متن ساده برای تست برچسب کوتاه روی گراف ذهن",
    )
    label = _build_node_label(node_without_title)  # type: ignore[arg-type]
    assert label.endswith("…")
    assert len(label) <= 42


def test_normalize_vector_unit_length() -> None:
    normed = normalize_vector([3.0, 4.0])
    assert normed[0] == pytest.approx(0.6, abs=1e-5)
    assert normed[1] == pytest.approx(0.8, abs=1e-5)


def test_notes_and_graph_endpoints_smoke(monkeypatch: pytest.MonkeyPatch) -> None:
    node_id = uuid4()
    now = datetime.now(timezone.utc)
    fake_node = Node(
        id=node_id,
        type="note",
        title="شب بارانی",
        content="متن نمونه",
        occurred_at=now,
        occurred_precision="exact",
        impact=3,
        is_exception=True,
        created_at=now,
        updated_at=now,
    )
    fake_edge = Edge(
        id=uuid4(),
        source_id=node_id,
        target_id=uuid4(),
        origin="ai_suggested",
        status="suggested",
        discovery_mode="whole_on_axes",
        axis_key="1",
        evidence={"axis_text": "متن محور"},
        similarity=0.83,
        created_at=now,
        updated_at=now,
    )

    mock_db = MagicMock()
    mock_db.scalars.return_value.all.side_effect = [
        [fake_node],  # GET /api/graph nodes
        [fake_edge],  # GET /api/graph edges
    ]
    mock_db.execute.return_value.all.return_value = [
        (node_id, "whole", 1),
        (node_id, "llm_chunk", 2),
    ]

    def override_get_db():
        yield mock_db

    app.dependency_overrides[get_db] = override_get_db
    try:
        client = TestClient(app)
        resp = client.get("/api/graph?min_similarity=0.60&view_mode=notes&discovery_mode=whole_on_axes")
        assert resp.status_code == 200
        body = resp.json()
        assert body["meta"] == {
            "total_nodes": 1,
            "embedded_nodes": 1,
            "missing_embeddings": 0,
            "filtered_nodes": 1,
            "filtered_edges": 1,
        }
        assert body["nodes"][0]["embedding_chunk_count"] == 2
        assert body["nodes"][0]["is_exception"] is True
        assert len(body["edges"]) == 1
        assert body["edges"][0]["similarity"] == pytest.approx(0.83, abs=1e-4)
        assert body["edges"][0]["discovery_mode"] == "whole_on_axes"
        assert body["edges"][0]["evidence"] == {"axis_text": "متن محور"}
    finally:
        app.dependency_overrides.clear()
        _ = Settings()  # keep import checked


def test_build_deduplicated_axes_avoids_self_absorption_and_merges_cross_note() -> None:
    n1 = UUID("00000000-0000-0000-0000-000000000001")
    n2 = UUID("00000000-0000-0000-0000-000000000002")

    # Even though N1's two chunks have cosine 0.80 (>= 0.78), they belong to the same note
    # so they stay separate seeds; N2's chunk matches N1.C2 at 0.90 and joins that axis.
    v1 = np.array([1.0, 0.0, 0.0], dtype=np.float32)
    v2 = np.array([0.80, 0.60, 0.0], dtype=np.float32)
    v3 = np.array([0.52, 0.854, 0.0], dtype=np.float32)
    v3 = v3 / np.linalg.norm(v3)  # dot(v2, v3) ~ 0.928

    chunks = [
        ChunkVectorItem(1, n1, 0, 0, 2, "بخش اول", v1),
        ChunkVectorItem(2, n1, 1, 3, 5, "بخش موسیقی", v2),
        ChunkVectorItem(3, n2, 0, 0, 3, "بخش موسیقی دو", v3),
    ]
    axes = build_deduplicated_axes(chunks, dedup_threshold=0.78)
    assert len(axes) == 2
    assert axes[0].seed.embedding_id == 1
    assert len(axes[0].members) == 1
    assert axes[1].seed.embedding_id == 2
    assert [m[0].embedding_id for m in axes[1].members] == [2, 3]


def test_discover_axis_edges_creates_whole_on_axes_edges() -> None:
    n1 = UUID("00000000-0000-0000-0000-000000000001")
    n2 = UUID("00000000-0000-0000-0000-000000000002")

    whole_rows = [
        (n1, [1.0, 0.0, 0.0]),
        (n2, [0.9, 0.43589, 0.0]),
    ]
    chunk_rows = [
        SimpleNamespace(id=10, node_id=n1, chunk_index=0, start_line=0, end_line=2, chunk_text="پاراگراف الف", vector=[1.0, 0.0, 0.0]),
        SimpleNamespace(id=11, node_id=n2, chunk_index=0, start_line=0, end_line=2, chunk_text="پاراگراف ب", vector=[0.95, 0.31225, 0.0]),
    ]

    mock_db = MagicMock()
    mock_db.execute.return_value.all.side_effect = [
        whole_rows,
        chunk_rows,
        [],  # existing AI edge keys
    ]

    settings = Settings(
        axis_dedup_threshold=0.78,
        axis_whole_floor=0.68,
    )
    created = discover_axis_edges_for_node(mock_db, n2, settings)
    assert created == 1
    added = [c.args[0] for c in mock_db.add.call_args_list]
    assert added[0].discovery_mode == "whole_on_axes"
    assert added[0].evidence["axis_text"] == "پاراگراف الف"


def test_discover_axis_edges_uses_hub_star_topology() -> None:
    n1 = UUID("00000000-0000-0000-0000-000000000001")
    n2 = UUID("00000000-0000-0000-0000-000000000002")
    n3 = UUID("00000000-0000-0000-0000-000000000003")

    whole_rows = [
        (n1, [1.0, 0.0, 0.0]),
        (n2, [0.85, 0.52678, 0.0]),
        (n3, [0.80, 0.6, 0.0]),
    ]
    chunk_rows = [
        SimpleNamespace(id=10, node_id=n1, chunk_index=0, start_line=0, end_line=1, chunk_text="محور اول", vector=[1.0, 0.0, 0.0]),
    ]

    mock_db = MagicMock()
    mock_db.execute.return_value.all.side_effect = [
        whole_rows,
        chunk_rows,
        [],  # existing AI edge keys when discovering for n1
    ]

    settings = Settings(
        axis_dedup_threshold=0.78,
        axis_whole_floor=0.74,
        max_suggested_edges_per_pair=5,
    )
    created = discover_axis_edges_for_node(mock_db, n1, settings)
    assert created == 2
    added = [c.args[0] for c in mock_db.add.call_args_list]
    pairs_by_mode = {(e.discovery_mode, e.source_id, e.target_id) for e in added}
    assert pairs_by_mode == {
        ("whole_on_axes", n1, n2),
        ("whole_on_axes", n1, n3),
    }

    # Calling again for non-hub n2 must NOT connect n2 <-> n3
    mock_db_n2 = MagicMock()
    mock_db_n2.execute.return_value.all.side_effect = [
        whole_rows,
        chunk_rows,
        [(n1, n2, "whole_on_axes", "10")],
    ]
    assert discover_axis_edges_for_node(mock_db_n2, n2, settings) == 0


def test_discover_axis_edges_caps_parallel_edges_per_pair() -> None:
    n1 = UUID("00000000-0000-0000-0000-000000000001")
    n2 = UUID("00000000-0000-0000-0000-000000000002")

    # Notes align strongly across 3 distinct axes, capped at max_suggested_edges_per_pair=2
    whole_rows = [
        (n1, [0.6, 0.6, 0.52915]),
        (n2, [0.6, 0.6, 0.52915]),
    ]
    chunk_rows = [
        SimpleNamespace(id=10, node_id=n1, chunk_index=0, start_line=0, end_line=1, chunk_text="الف", vector=[0.6, 0.8, 0.0]),
        SimpleNamespace(id=11, node_id=n1, chunk_index=1, start_line=1, end_line=2, chunk_text="ب", vector=[0.85, 0.35, 0.39]),
        SimpleNamespace(id=12, node_id=n1, chunk_index=2, start_line=2, end_line=3, chunk_text="ج", vector=[0.2, 0.95, 0.24]),
    ]

    mock_db = MagicMock()
    mock_db.execute.return_value.all.side_effect = [
        whole_rows,
        chunk_rows,
        [],  # existing AI edge keys
    ]

    settings = Settings(
        axis_dedup_threshold=0.95,
        axis_whole_floor=0.74,
        max_suggested_edges_per_pair=2,
    )
    created = discover_axis_edges_for_node(mock_db, n2, settings)
    assert created == 2


def test_discover_chunk_to_chunk_edges_connects_specific_chunks() -> None:
    n1 = UUID("00000000-0000-0000-0000-000000000001")
    n2 = UUID("00000000-0000-0000-0000-000000000002")

    chunk_rows = [
        SimpleNamespace(id=101, node_id=n1, chunk_index=0, start_line=0, end_line=2, chunk_text="خاطره مدرسه", vector=[1.0, 0.0, 0.0]),
        SimpleNamespace(id=102, node_id=n1, chunk_index=1, start_line=3, end_line=5, chunk_text="استرس کار", vector=[0.0, 1.0, 0.0]),
        SimpleNamespace(id=201, node_id=n2, chunk_index=0, start_line=0, end_line=2, chunk_text="معلم قدیمی", vector=[0.95, 0.31225, 0.0]),
        SimpleNamespace(id=202, node_id=n2, chunk_index=1, start_line=3, end_line=4, chunk_text="بی‌خوابی پروژه", vector=[0.0, 0.90, 0.43589]),
    ]

    mock_db = MagicMock()
    mock_db.execute.return_value.all.side_effect = [
        chunk_rows,
        [],  # existing AI edge keys
    ]

    settings = Settings(chunk_to_chunk_floor=0.72, chunk_to_chunk_top_k=5)
    created = discover_chunk_to_chunk_edges(mock_db, n2, settings)
    assert created == 2
    added = [c.args[0] for c in mock_db.add.call_args_list]
    assert all(e.discovery_mode == "chunk_to_chunk" for e in added)
    chunk_pairs = {(e.source_chunk_id, e.target_chunk_id, e.axis_key) for e in added}
    assert chunk_pairs == {
        (101, 201, "101:201"),
        (102, 202, "102:202"),
    }

