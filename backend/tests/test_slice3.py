from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.db.base import get_db
from app.db.models import Edge, Node, NodeEmbedding
from app.main import app
from app.services.graph_filters import (
    apply_graph_filters,
    extract_focus_subgraph,
    filter_by_time_window,
    filter_edges_by_taxonomy,
    filter_exception_neighborhood,
)

pytestmark = pytest.mark.usefixtures("authenticated_api")


def _node(days_ago: int = 0, *, is_exception: bool = False, title: str = "نوت") -> Node:
    ts = datetime(2026, 12, 5, tzinfo=timezone.utc) - timedelta(days=days_ago)
    return Node(
        id=uuid4(),
        type="note",
        title=title,
        content="متن آزمایشی",
        occurred_at=ts,
        occurred_precision="exact",
        impact=3,
        is_exception=is_exception,
        created_at=ts,
        updated_at=ts,
    )


def _edge(
    source_id,
    target_id,
    *,
    status: str = "accepted",
    dimension_id: int | None = None,
    concept_id=None,
) -> Edge:
    now = datetime.now(timezone.utc)
    return Edge(
        id=uuid4(),
        source_id=source_id,
        target_id=target_id,
        origin="manual" if status == "accepted" else "ai_suggested",
        status=status,
        similarity=0.82 if status == "suggested" else None,
        dimension_id=dimension_id,
        concept_id=concept_id,
        created_at=now,
        updated_at=now,
    )


def test_filter_edges_by_taxonomy_or_and_pair_intersection() -> None:
    n1, n2, n3 = _node(), _node(), _node()
    c1, c2 = uuid4(), uuid4()

    # Pair (n1, n2) has two multi-layer edges: dim=1 and dim=2
    e12_dim1 = _edge(n1.id, n2.id, dimension_id=1, concept_id=c1)
    e12_dim2 = _edge(n1.id, n2.id, dimension_id=2, concept_id=c2)
    # Pair (n2, n3) only has dim=1
    e23_dim1 = _edge(n2.id, n3.id, dimension_id=1, concept_id=c1)
    # Unannotated suggested edge should be excluded whenever taxonomy filters are active
    e13_raw = _edge(n1.id, n3.id, status="suggested")

    edges = [e12_dim1, e12_dim2, e23_dim1, e13_raw]

    or_result = filter_edges_by_taxonomy(edges, dimension_ids={1, 2}, concept_ids=None, filter_logic="or")
    assert {e.id for e in or_result} == {e12_dim1.id, e12_dim2.id, e23_dim1.id}

    and_result = filter_edges_by_taxonomy(edges, dimension_ids={1, 2}, concept_ids=None, filter_logic="and")
    assert {e.id for e in and_result} == {e12_dim1.id, e12_dim2.id}

    cross_and = filter_edges_by_taxonomy(edges, dimension_ids={1}, concept_ids={c2}, filter_logic="and")
    assert {e.id for e in cross_and} == {e12_dim1.id, e12_dim2.id}


def test_filter_by_time_window_keeps_nodes_and_induced_edges() -> None:
    n_old = _node(days_ago=30)
    n_mid = _node(days_ago=10)
    n_new = _node(days_ago=1)

    e_old_mid = _edge(n_old.id, n_mid.id, dimension_id=1)
    e_mid_new = _edge(n_mid.id, n_new.id, dimension_id=1)

    from_dt = datetime(2026, 12, 5, tzinfo=timezone.utc) - timedelta(days=15)
    nodes, edges = filter_by_time_window([n_old, n_mid, n_new], [e_old_mid, e_mid_new], from_dt, None)

    assert [n.id for n in nodes] == [n_mid.id, n_new.id]
    assert [e.id for e in edges] == [e_mid_new.id]


def test_filter_exception_neighborhood_keeps_direct_links_only() -> None:
    n_exc = _node(is_exception=True)
    n_a = _node(is_exception=False)
    n_b = _node(is_exception=False)
    n_far = _node(is_exception=False)

    e_exc_a = _edge(n_exc.id, n_a.id, dimension_id=1)
    e_exc_b = _edge(n_exc.id, n_b.id, dimension_id=1)
    e_a_b = _edge(n_a.id, n_b.id, dimension_id=1)
    e_a_far = _edge(n_a.id, n_far.id, dimension_id=1)

    nodes, edges = filter_exception_neighborhood(
        [n_exc, n_a, n_b, n_far],
        [e_exc_a, e_exc_b, e_a_b, e_a_far],
    )
    assert {n.id for n in nodes} == {n_exc.id, n_a.id, n_b.id}
    assert {e.id for e in edges} == {e_exc_a.id, e_exc_b.id}


def test_extract_focus_subgraph_depth_1_and_2() -> None:
    n0, n1, n2, n3 = _node(), _node(), _node(), _node()
    n4 = _node()
    e01 = _edge(n0.id, n1.id, dimension_id=1)
    e02 = _edge(n0.id, n2.id, dimension_id=1)
    e12 = _edge(n1.id, n2.id, dimension_id=1)  # chord between two 1-hop neighbors
    e23 = _edge(n2.id, n3.id, dimension_id=1)  # 2-hop edge
    e34 = _edge(n3.id, n4.id, dimension_id=1)  # outside 2-hop

    all_nodes = [n0, n1, n2, n3, n4]
    all_edges = [e01, e02, e12, e23, e34]

    d1_nodes, d1_edges = extract_focus_subgraph(all_nodes, all_edges, n0.id, depth=1)
    assert {n.id for n in d1_nodes} == {n0.id, n1.id, n2.id}
    assert {e.id for e in d1_edges} == {e01.id, e02.id}

    d2_nodes, d2_edges = extract_focus_subgraph(all_nodes, all_edges, n0.id, depth=2)
    assert {n.id for n in d2_nodes} == {n0.id, n1.id, n2.id, n3.id}
    assert {e.id for e in d2_edges} == {e01.id, e02.id, e12.id, e23.id}


def test_apply_graph_filters_hide_isolated_preserves_focus_node() -> None:
    n_focus, n_other = _node(), _node()
    nodes, edges = apply_graph_filters(
        [n_focus, n_other],
        [],
        hide_isolated=True,
        focus_node_id=n_focus.id,
        depth=1,
    )
    assert [n.id for n in nodes] == [n_focus.id]
    assert edges == []


def test_graph_endpoint_applies_slice3_filters() -> None:
    n1 = _node(days_ago=2, title="اول")
    n2 = _node(days_ago=1, title="دوم")
    n3 = _node(days_ago=0, is_exception=True, title="سوم")

    e12 = _edge(n1.id, n2.id, dimension_id=1)
    e23 = _edge(n2.id, n3.id, dimension_id=2)

    mock_db = MagicMock()
    mock_db.scalars.return_value.all.side_effect = [
        [n3, n2, n1],  # nodes
        [e12, e23],    # edges
        [],            # Dimension rows inside serialize_edges
    ]
    mock_db.execute.return_value.all.return_value = [
        (n1.id, "whole", 1),
        (n1.id, "llm_chunk", 2),
        (n2.id, "whole", 1),
        (n2.id, "llm_chunk", 1),
        (n3.id, "whole", 1),
        (n3.id, "llm_chunk", 1),
    ]

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)
        resp = client.get(
            f"/api/graph?dimension_ids=2&focus_node_id={n3.id}&depth=1&hide_isolated=true&exception_only=true"
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["meta"]["total_nodes"] == 3
        assert body["meta"]["filtered_nodes"] == 2
        assert body["meta"]["filtered_edges"] == 1
        assert {item["id"] for item in body["nodes"]} == {str(n2.id), str(n3.id)}
        assert [item["id"] for item in body["edges"]] == [str(e23.id)]
    finally:
        app.dependency_overrides.clear()


def test_graph_endpoint_chunks_view_returns_chunk_nodes_and_edges() -> None:
    n1 = _node(days_ago=1, title="نوشته اول")
    n2 = _node(days_ago=0, title="نوشته دوم")

    c1 = NodeEmbedding(
        id=101,
        node_id=n1.id,
        model="gemini-embedding-2",
        kind="llm_chunk",
        chunk_index=0,
        start_line=0,
        end_line=2,
        chunk_text="بخش اول نوشته اول",
        dimensions=3,
        vector=[1.0, 0.0, 0.0],
    )
    c2 = NodeEmbedding(
        id=102,
        node_id=n1.id,
        model="gemini-embedding-2",
        kind="llm_chunk",
        chunk_index=1,
        start_line=3,
        end_line=5,
        chunk_text="بخش دوم نوشته اول",
        dimensions=3,
        vector=[0.0, 1.0, 0.0],
    )
    c3 = NodeEmbedding(
        id=201,
        node_id=n2.id,
        model="gemini-embedding-2",
        kind="llm_chunk",
        chunk_index=0,
        start_line=0,
        end_line=2,
        chunk_text="بخش مشابه دوم",
        dimensions=3,
        vector=[0.95, 0.31, 0.0],
    )

    e_chunks = Edge(
        id=uuid4(),
        source_id=n1.id,
        target_id=n2.id,
        source_chunk_id=101,
        target_chunk_id=201,
        origin="ai_suggested",
        status="suggested",
        discovery_mode="chunk_to_chunk",
        axis_key="101:201",
        similarity=0.91,
        evidence={},
        created_at=n2.created_at,
        updated_at=n2.created_at,
    )

    mock_db = MagicMock()
    mock_db.scalars.return_value.all.side_effect = [
        [n2, n1],        # all_notes
        [c3, c1, c2],    # chunk_rows
        [e_chunks],      # raw_edges
    ]
    mock_db.execute.return_value.all.return_value = [
        (n1.id, "whole", 1),
        (n1.id, "llm_chunk", 2),
        (n2.id, "whole", 1),
        (n2.id, "llm_chunk", 1),
    ]

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)
        resp = client.get("/api/graph?view_mode=chunks&discovery_mode=chunk_to_chunk&min_similarity=0.72")
        assert resp.status_code == 200
        body = resp.json()
        assert body["meta"]["total_nodes"] == 2
        assert body["meta"]["filtered_nodes"] == 3
        assert body["meta"]["filtered_edges"] == 1
        assert {item["id"] for item in body["nodes"]} == {"chunk:101", "chunk:102", "chunk:201"}
        c101 = next(item for item in body["nodes"] if item["id"] == "chunk:101")
        assert c101["note_id"] == str(n1.id)
        assert c101["parent_title"] == "نوشته اول"
        assert c101["content"] == "بخش اول نوشته اول"
        edge_out = body["edges"][0]
        assert edge_out["graph_source_id"] == "chunk:101"
        assert edge_out["graph_target_id"] == "chunk:201"
    finally:
        app.dependency_overrides.clear()
