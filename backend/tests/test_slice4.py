from datetime import datetime, timezone
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.db.base import get_db
from app.db.models import Concept, Dimension, Node, NoteBundle, NoteThreadLink
from app.main import app
from app.schemas import SearchMatchedChunkOut
from app.services.embeddings import EmbeddingError
from app.services.jalali import get_jalali_period, gregorian_to_jalali, jalali_to_gregorian
from app.services.search_service import rank_search_results
from app.services.timeline_service import build_timeline

pytestmark = pytest.mark.usefixtures("authenticated_api")


def _make_note(
    content: str,
    *,
    title: str | None = None,
    occurred_at: datetime | None = None,
    created_at: datetime | None = None,
    is_exception: bool = False,
) -> Node:
    occ = occurred_at or datetime(2026, 5, 1, 10, 0, tzinfo=timezone.utc)
    cre = created_at or occ
    return Node(
        id=uuid4(),
        type="note",
        title=title,
        content=content,
        occurred_at=occ,
        occurred_precision="exact",
        impact=4 if is_exception else 2,
        is_exception=is_exception,
        content_revision=1,
        created_at=cre,
        updated_at=cre,
    )


def test_jalali_calendar_conversion_and_week_bounds() -> None:
    norooz_noon = datetime(2026, 3, 21, 8, 30, tzinfo=timezone.utc)
    month_period = get_jalali_period(norooz_noon, "month")
    assert month_period.key == "1405-01"
    assert "فروردین ۱۴۰۵" == month_period.label

    # 21:00 UTC on March 20 == 00:30 Tehran on March 21 (Norooz 1405-01-01)
    tehran_midnight = datetime(2026, 3, 20, 21, 0, tzinfo=timezone.utc)
    assert get_jalali_period(tehran_midnight, "month").key == "1405-01"

    # Saturday-to-Friday Persian week bounds
    tuesday = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
    week_period = get_jalali_period(tuesday, "week")
    assert week_period.key.startswith("W:")
    assert week_period.end_at > week_period.start_at
    assert 6 <= (week_period.end_at - week_period.start_at).days <= 7

    assert gregorian_to_jalali(jalali_to_gregorian(1403, 12, 30)) == (1403, 12, 30)  # 1403 is leap


def test_concept_rename_merge_split_delete_and_detail() -> None:
    now = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
    dim = Dimension(id=1, name="حسی", color="#EC4899", sort_order=1, created_at=now)
    c_src = Concept(id=uuid4(), name="فشار بیرون", dimension_id=1, created_at=now, updated_at=now)
    c_dst = Concept(id=uuid4(), name="فشار مقایسه", dimension_id=1, created_at=now, updated_at=now)
    c_new_id = uuid4()

    n_exc = _make_note("روز خروج از الگو", title="استثنا", occurred_at=now, is_exception=True)
    n_reg = _make_note("روز عادی", title="عادی", occurred_at=now, is_exception=False)

    b1 = NoteBundle(
        id=10,
        note_id=n_exc.id,
        content_revision=1,
        spans=[[0, 0]],
        layer="core",
        assembled_text="روز خروج از الگو",
    )
    l1 = NoteThreadLink(note_id=n_exc.id, concept_id=c_src.id, bundle_id=10, origin="manual")
    l2 = NoteThreadLink(note_id=n_reg.id, concept_id=c_src.id, spans=[[0, 0]], content_revision=1, origin="manual")

    mock_db = MagicMock()
    mock_db.get.side_effect = lambda cls, ident, **kwargs: (
        c_src
        if cls is Concept and ident == c_src.id
        else c_dst
        if cls is Concept and ident == c_dst.id
        else dim
        if cls is Dimension and ident == 1
        else None
    )

    def _scalar_dispatch(stmt):
        sql = str(stmt)
        if "count" in sql.lower():
            return 1
        return None

    mock_db.scalar.side_effect = _scalar_dispatch

    def _execute_dispatch(stmt):
        res = MagicMock()
        sql = str(stmt)
        if "note_thread_links" in sql:
            if "nodes.id" in sql:
                res.all.return_value = [(l1, n_exc, b1), (l2, n_reg, None)]
            else:
                res.all.return_value = [(l1, 1, 1), (l2, 1, None)]
        else:
            res.all.return_value = []
        return res

    mock_db.execute.side_effect = _execute_dispatch

    def _scalars_dispatch(stmt):
        res = MagicMock()
        sql = str(stmt)
        if "FROM concepts" in sql:
            res.all.return_value = [c_src, c_dst]
        else:
            res.all.return_value = []
        return res

    mock_db.scalars.side_effect = _scalars_dispatch

    def _flush_dispatch():
        for call in mock_db.add.call_args_list:
            obj = call.args[0]
            if isinstance(obj, Concept) and obj.id is None:
                obj.id = c_new_id
                obj.created_at = now
                obj.updated_at = now

    mock_db.flush.side_effect = _flush_dispatch

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)

        # Detail endpoint returns note links AND exception_nodes
        detail_resp = client.get(f"/api/concepts/{c_src.id}")
        assert detail_resp.status_code == 200
        detail_body = detail_resp.json()
        assert len(detail_body["links"]) == 2
        assert detail_body["links"][0]["spans"] == [[0, 0]]
        assert len(detail_body["exception_nodes"]) == 1
        assert detail_body["exception_nodes"][0]["id"] == str(n_exc.id)

        # Split selected notes into a brand new concept
        split_resp = client.post(
            "/api/concepts/split",
            json={
                "source_concept_id": str(c_src.id),
                "note_ids": [str(n_exc.id), str(n_reg.id)],
                "new_name": "الگوی جدید",
            },
        )
        assert split_resp.status_code == 200
        assert split_resp.json()["moved_edges"] == 2
        assert l1.concept_id == c_new_id
        assert l2.concept_id == c_new_id

        # Rename source concept
        patch_resp = client.patch(
            f"/api/concepts/{c_src.id}",
            json={"name": "فشار کاری"},
        )
        assert patch_resp.status_code == 200
        assert patch_resp.json()["name"] == "فشار کاری"

        # Self-merge rejected with 400
        bad_merge = client.post(
            "/api/concepts/merge",
            json={"source_concept_id": str(c_src.id), "target_concept_id": str(c_src.id)},
        )
        assert bad_merge.status_code == 400

        # Valid merge moves links and deletes source
        merge_resp = client.post(
            "/api/concepts/merge",
            json={"source_concept_id": str(c_src.id), "target_concept_id": str(c_dst.id)},
        )
        assert merge_resp.status_code == 200
        assert merge_resp.json()["deleted_concept_id"] == str(c_src.id)
        mock_db.delete.assert_any_call(c_src)

        # Delete concept returns 204
        del_resp = client.delete(f"/api/concepts/{c_dst.id}")
        assert del_resp.status_code == 204
    finally:
        app.dependency_overrides.clear()


def test_dimension_counts_use_thread_links() -> None:
    now = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
    dim = Dimension(id=1, name="حسی", color="#EC4899", sort_order=1, created_at=now)
    mock_db = MagicMock()
    mock_db.scalars.return_value.all.return_value = [dim]
    mock_db.execute.return_value.all.return_value = [(1, 4)]

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        resp = TestClient(app).get("/api/dimensions")
        assert resp.status_code == 200
        assert resp.json()[0]["edge_count"] == 4
    finally:
        app.dependency_overrides.clear()


def test_search_ranking_and_api_hybrid_fallback(monkeypatch) -> None:
    now = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
    n1 = _make_note("دیشب موقع برگشت زیر باران حس غریبی داشتم", title="باران پاییزی", occurred_at=now)
    n2 = _make_note("جلسه امروز خیلی شلوغ و سنگین بود", title="جلسه", occurred_at=now)

    ranked = rank_search_results(
        [n1, n2],
        {n1.id: (0, 1), n2.id: (0, 0)},
        "باران",
        "hybrid",
        concept_names_by_node={n1.id: ["دلتنگی"]},
        dimension_names_by_node={n1.id: ["حسی"]},
        edge_notes_by_node={},
        semantic_scores={n1.id: 0.91},
        matched_chunks={
            n1.id: SearchMatchedChunkOut(
                chunk_id=10,
                chunk_index=0,
                start_line=0,
                end_line=0,
                spans=[[0, 0]],
                text="زیر باران حس غریبی داشتم",
                similarity=0.91,
            )
        },
    )
    assert len(ranked) == 1
    assert ranked[0].node.id == str(n1.id)
    assert ranked[0].match_type == "both"
    assert ranked[0].matched_chunk is not None
    assert ranked[0].matched_chunk.spans == [(0, 0)]

    # API test: hybrid safely degrades to lexical when Gemini key/client errors
    class FailingClient:
        def __init__(self, settings):
            pass

        def embed_text(self, text: str):
            raise EmbeddingError("API key missing")

    monkeypatch.setattr("app.routers.search.GeminiEmbeddingClient", FailingClient)

    mock_db = MagicMock()
    mock_db.scalars.side_effect = lambda stmt: MagicMock(
        all=lambda: [n1, n2] if "FROM nodes" in str(stmt) else []
    )
    mock_db.execute.return_value.all.return_value = []

    app.dependency_overrides[get_db] = lambda: mock_db
    try:
        client = TestClient(app)
        hybrid_resp = client.get("/api/search", params={"q": "باران", "mode": "hybrid"})
        assert hybrid_resp.status_code == 200
        body = hybrid_resp.json()
        assert body["semantic_used"] is False
        assert body["total"] == 1
        assert body["results"][0]["match_type"] == "lexical"

        sem_fail = client.get("/api/search", params={"q": "باران", "mode": "semantic"})
        assert sem_fail.status_code == 503
    finally:
        app.dependency_overrides.clear()


def test_timeline_groups_strictly_by_occurred_at_and_tracks_exceptions() -> None:
    created_today = datetime(2026, 12, 5, 10, 0, tzinfo=timezone.utc)
    old_occ = datetime(2023, 5, 10, 12, 0, tzinfo=timezone.utc)  # Ordibehesht 1402
    recent_occ = datetime(2026, 11, 25, 12, 0, tzinfo=timezone.utc)  # Azar 1405

    n_old = _make_note("خاطره قدیمی", occurred_at=old_occ, created_at=created_today, is_exception=False)
    n_recent = _make_note("امروز از الگو بیرون زدم", occurred_at=recent_occ, created_at=created_today, is_exception=True)

    dim = Dimension(id=1, name="حسی", color="#EC4899", sort_order=1, created_at=created_today)
    concept = Concept(id=uuid4(), name="تغییر مسیر", dimension_id=1, created_at=created_today, updated_at=created_today)

    l_recent = NoteThreadLink(note_id=n_recent.id, concept_id=concept.id, origin="manual")

    tl = build_timeline(
        [n_old, n_recent],
        [l_recent],
        {1: dim},
        {concept.id: concept},
        granularity="month",
    )

    assert tl.summary.total_notes == 2
    assert tl.summary.exception_notes == 1
    assert tl.summary.accepted_edges == 1
    assert [b.period_key for b in tl.buckets] == ["1402-02", "1405-09"]
    assert tl.buckets[0].accepted_edge_count == 0
    assert tl.buckets[1].accepted_edge_count == 1
    assert tl.buckets[1].exception_count == 1
    assert len(tl.top_concepts) == 1
    assert tl.top_concepts[0].exception_count == 1
    assert tl.exception_notes[0].id == n_recent.id
