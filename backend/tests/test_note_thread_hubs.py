import json
import os
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import numpy as np
import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Concept, Node, NoteBundle, NoteThreadLink
from app.main import app

PREVIOUS_REVISION = "0005_title_trgm_index"


@pytest.fixture
def migration_database(monkeypatch):
    """Run migrations in a uniquely named database owned by the test."""
    database_url = os.environ.get("AENIMA_TEST_DATABASE_URL")
    if not database_url:
        pytest.skip("Set AENIMA_TEST_DATABASE_URL to a PostgreSQL server with pgvector and CREATEDB.")

    url = make_url(database_url)
    admin = create_engine(url, isolation_level="AUTOCOMMIT")
    database_name = f"aenima_test_{uuid4().hex}"
    with admin.connect() as connection:
        connection.exec_driver_sql(f"CREATE DATABASE {database_name}")

    test_url = url.set(database=database_name)
    engine = create_engine(test_url)
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("script_location", str(Path(config.config_file_name).parent / "alembic"))
    try:
        with monkeypatch.context() as environment:
            environment.setenv("DATABASE_URL", test_url.render_as_string(hide_password=False))
            get_settings.cache_clear()
            yield engine, config
    finally:
        get_settings.cache_clear()
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f"DROP DATABASE {database_name}")
        admin.dispose()


@pytest.fixture
def database(migration_database) -> Engine:
    engine, config = migration_database
    command.upgrade(config, "head")
    return engine


@pytest.fixture
def client(database: Engine, monkeypatch, authenticated_api):
    def database_session():
        with Session(database) as session:
            yield session

    monkeypatch.setitem(app.dependency_overrides, get_db, database_session)
    return TestClient(app)


def test_upgrade_with_existing_records_and_downgrade_preserves_original_data(migration_database):
    engine, config = migration_database
    command.upgrade(config, PREVIOUS_REVISION)
    with engine.begin() as connection:
        note_ids = connection.execute(
            text("INSERT INTO nodes (content) VALUES (:body), ('دیگر') RETURNING id"),
            {"body": " \te\u0301\r\nمتن \n"},
        ).scalars().all()
        concept_id = connection.execute(
            text("INSERT INTO concepts (name, description) VALUES ('تنهایی', 'شرح') RETURNING id")
        ).scalar_one()
        edge_id = connection.execute(
            text(
                "INSERT INTO edges (source_id, target_id, concept_id, origin, status)"
                " VALUES (:source, :target, :concept, 'manual', 'accepted') RETURNING id"
            ),
            {"source": note_ids[0], "target": note_ids[1], "concept": concept_id},
        ).scalar_one()

    command.upgrade(config, "head")
    with Session(engine) as session:
        note = session.get(Node, note_ids[0])
        assert note.content == " \te\u0301\r\nمتن \n"
        assert note.content_hash == sha256("é\nمتن".encode()).hexdigest()
        assert note.content_revision == 1
        assert session.get(Concept, concept_id).description == "شرح"
        assert session.scalars(select(NoteThreadLink)).all() == []

    command.downgrade(config, PREVIOUS_REVISION)
    assert "note_bundles" not in inspect(engine).get_table_names()
    with engine.connect() as connection:
        assert connection.execute(text("SELECT id FROM edges")).scalar_one() == edge_id
        assert connection.execute(text("SELECT id FROM concepts")).scalar_one() == concept_id
        assert set(connection.execute(text("SELECT id FROM nodes")).scalars()) == set(note_ids)
    command.upgrade(config, "head")


def test_bundles_allow_shared_lines_and_validate_evidence(database):
    with Session(database) as session:
        note = Node(content="اول\r\n روایت \r\nسوم\nچهارم")
        other = Node(content="دیگر")
        concept = Concept(name="تنهایی")
        session.add_all([note, other, concept])
        session.flush()
        core = NoteBundle(
            note_id=note.id,
            content_revision=1,
            spans=[[0, 0], [2, 3]],
            layer="core",
        )
        surface = NoteBundle(note_id=note.id, content_revision=1, spans=[[0, 1]], layer="surface")
        session.add_all([core, surface])
        session.flush()
        assert core.assembled_text == "اول\n...\nسوم\nچهارم"
        assert surface.assembled_text == "اول\n روایت "

        for invalid in ([[0, 4]], [[2, 1]], [[-1, 0]], [[0, 1.5]], [[True, 1]], []):
            with pytest.raises(IntegrityError), session.begin_nested():
                session.add(NoteBundle(note_id=note.id, content_revision=1, spans=invalid, layer="core"))
                session.flush()

        with pytest.raises(IntegrityError), session.begin_nested():
            session.add(NoteThreadLink(note_id=other.id, concept_id=concept.id, bundle_id=core.id, origin="manual"))
            session.flush()

        with pytest.raises(IntegrityError), session.begin_nested():
            session.add(
                NoteThreadLink(note_id=note.id, concept_id=concept.id, spans=[[0, 4]], content_revision=1, origin="manual")
            )
            session.flush()

        session.add(NoteThreadLink(note_id=note.id, concept_id=concept.id, bundle_id=core.id, origin="manual"))
        session.flush()
        with pytest.raises(IntegrityError), session.begin_nested():
            session.add(NoteThreadLink(note_id=note.id, concept_id=concept.id, origin="json_import"))
            session.flush()


def test_note_edits_keep_links_and_invalidate_old_evidence(database, client):
    body = "شب اول\nخط شاهد"
    response = client.post("/api/notes", json={"content": body})
    assert response.status_code == 201
    note_id = UUID(response.json()["id"])
    assert "content_hash" not in response.json()

    with Session(database) as session, session.begin():
        note = session.get(Node, note_id)
        assert note.content_hash == sha256(body.encode()).hexdigest()
        concept = Concept(name="تنهایی", embedding_model="test", desc_embedding=[1, 0], centroid_embedding=[0, 1])
        session.add(concept)
        session.flush()
        concept_id = concept.id
        bundle = NoteBundle(note_id=note_id, content_revision=1, spans=[[1, 1]], layer="core")
        session.add(bundle)
        session.flush()
        bundle_id = bundle.id
        session.add(NoteThreadLink(note_id=note_id, concept_id=concept_id, bundle_id=bundle_id, origin="manual"))

    assert client.patch(f"/api/notes/{note_id}", json={"title": "عنوان"}).status_code == 200
    with Session(database) as session:
        assert session.get(Node, note_id).content_revision == 1
        np.testing.assert_array_equal(session.get(Concept, concept_id).centroid_embedding, [0, 1])

    assert client.patch(f"/api/notes/{note_id}", json={"content": "خط تازه\n" + body}).status_code == 200
    assert client.patch(f"/api/notes/{note_id}", json={"content": body}).status_code == 200
    with Session(database) as session:
        assert session.get(Node, note_id).content_revision == 3
        assert session.get(Node, note_id).content_hash == sha256(body.encode()).hexdigest()
        assert session.get(NoteBundle, bundle_id).content_revision == 1
        assert session.get(NoteThreadLink, (note_id, concept_id)).bundle_id == bundle_id
        assert session.get(Concept, concept_id).centroid_embedding is None

        new_concept = Concept(name="دیده‌نشدن")
        session.add(new_concept)
        session.flush()
        with pytest.raises(IntegrityError), session.begin_nested():
            session.add(
                NoteThreadLink(
                    note_id=note_id, concept_id=new_concept.id, bundle_id=bundle_id, origin="manual"
                )
            )
            session.flush()
        with pytest.raises(IntegrityError), session.begin_nested():
            session.add(
                NoteThreadLink(
                    note_id=note_id, concept_id=new_concept.id, spans=[[1, 1]], content_revision=1, origin="manual"
                )
            )
            session.flush()

    assert client.delete(f"/api/notes/{note_id}").status_code == 204
    with Session(database) as session:
        assert session.get(NoteBundle, bundle_id) is None
        assert session.get(NoteThreadLink, (note_id, concept_id)) is None


def test_concept_merge_keeps_one_link_and_prefers_current_target_evidence(database, client):
    with Session(database) as session, session.begin():
        source = Concept(name="قدیمی")
        target = Concept(name="جدید", embedding_model="test", desc_embedding=[1, 0], centroid_embedding=[0, 1])
        notes = [Node(content="اول\nدوم") for _ in range(3)]
        session.add_all([source, target, *notes])
        session.flush()
        source_id, target_id = source.id, target.id
        first_id, second_id, third_id = (note.id for note in notes)
        session.add_all(
            [
                NoteThreadLink(note_id=note_id, concept_id=target_id, spans=[[0, 0]], content_revision=1, origin="manual")
                for note_id in (first_id, second_id)
            ]
        )

    with Session(database) as session, session.begin():
        session.get(Node, second_id).content = "خط تازه\nاول\nدوم"
        session.flush()
        for note_id, revision in ((first_id, 1), (second_id, 2)):
            session.add(
                NoteThreadLink(
                    note_id=note_id, concept_id=source_id, spans=[[1, 1]], content_revision=revision, origin="auto"
                )
            )
        session.add(NoteThreadLink(note_id=third_id, concept_id=source_id, origin="json_import"))
        session.get(Concept, target_id).centroid_embedding = [0, 1]

    response = client.post(
        "/api/concepts/merge", json={"source_concept_id": str(source_id), "target_concept_id": str(target_id)}
    )
    assert response.status_code == 200
    with Session(database) as session:
        assert session.get(Concept, source_id) is None
        first = session.get(NoteThreadLink, (first_id, target_id))
        second = session.get(NoteThreadLink, (second_id, target_id))
        third = session.get(NoteThreadLink, (third_id, target_id))
        assert (first.spans, first.origin) == ([[0, 0]], "manual")
        assert (second.spans, second.origin) == ([[1, 1]], "auto")
        assert (third.spans, third.origin) == (None, "json_import")
        target = session.get(Concept, target_id)
        assert target.centroid_embedding is None
        np.testing.assert_array_equal(target.desc_embedding, [1, 0])

    assert client.patch(f"/api/concepts/{target_id}", json={"description": "شرح تازه"}).status_code == 200
    with Session(database) as session:
        assert session.get(Concept, target_id).desc_embedding is None
    assert client.delete(f"/api/concepts/{target_id}").status_code == 204
    with Session(database) as session:
        assert session.scalars(select(NoteThreadLink)).all() == []


def test_manual_bundle_workflow_uses_exact_lines_and_confirms_links(database, client, monkeypatch):
    def fake_embedding(value: str) -> list[float]:
        return [0, 1] if value == "خط دور" else [1, 0]

    monkeypatch.setattr("app.routers.hubs.embed_text", fake_embedding)
    monkeypatch.setattr("app.services.thread_links.embed_text", fake_embedding)
    first = client.post("/api/notes", json={"content": "اول\nحاشیه\nآخر"}).json()["id"]
    second = client.post("/api/notes", json={"content": "خط دور"}).json()["id"]
    response = client.get(f"/api/notes/{first}/bundles")
    assert response.status_code == 200
    revision = response.json()["content_revision"]

    draft = {"name": "تنهایی", "description": "دیده نشدن"}
    assert client.post("/api/hubs/matches", json=draft).json() == []
    response = client.post(
        f"/api/notes/{first}/bundles",
        json={
            "content_revision": revision,
            "spans": [[0, 0], [2, 2]],
            "layer": "core",
            "concept": {"new_concept": draft},
        },
    )
    assert response.status_code == 200, response.text
    first_data = response.json()
    bundle = first_data["bundles"][0]
    link = first_data["links"][0]
    assert bundle["assembled_text"] == "اول\n...\nآخر"
    assert bundle["has_embedding"]
    assert link["spans"] == [[0, 0], [2, 2]]
    concept_id = link["concept_id"]

    matches = client.post("/api/hubs/matches", json=draft).json()
    assert [(match["id"], match["similarity"]) for match in matches] == [(concept_id, 1.0)]

    response = client.post(
        f"/api/notes/{second}/bundles",
        json={"content_revision": 1, "spans": [[0, 0]], "layer": "core"},
    )
    assert response.status_code == 200, response.text
    second_bundle = response.json()["bundles"][0]["id"]
    response = client.post(
        f"/api/notes/{second}/thread-links",
        json={"content_revision": 1, "bundle_id": second_bundle, "concept": {"concept_id": concept_id}},
    )
    assert response.status_code == 200, response.text
    with Session(database) as session:
        np.testing.assert_array_equal(session.get(Concept, UUID(concept_id)).centroid_embedding, [0.5, 0.5])

    assert client.patch(f"/api/notes/{first}", json={"content": "خط جدید\nاول\nحاشیه\nآخر"}).status_code == 200
    revised = client.get(f"/api/notes/{first}/bundles").json()
    assert revised["links"][0]["needs_review"]
    assert revised["links"][0]["spans"] == []
    stale = client.post(
        f"/api/notes/{first}/bundles", json={"content_revision": revision, "spans": [[0, 0]]}
    )
    assert stale.status_code == 409
    repaired = client.post(
        f"/api/notes/{first}/bundles",
        json={
            "content_revision": revised["content_revision"], "spans": [[1, 1], [3, 3]],
            "concept": {"concept_id": concept_id}, "replace_evidence": True,
        },
    )
    assert repaired.status_code == 200, repaired.text
    assert repaired.json()["links"][0]["spans"] == [[1, 1], [3, 3]]
    removed = client.delete(f"/api/notes/{second}/thread-links/{concept_id}")
    assert removed.status_code == 200
    assert removed.json()["links"] == []


def test_json_import_commits_notes_in_order_without_legacy_chunking(database, client, monkeypatch):
    def fake_embedding(_: str) -> list[float]:
        return [1, 0]

    def unexpected_chunking(*_):
        pytest.fail("JSON import must never queue legacy chunking.")

    monkeypatch.setattr("app.routers.note_import.embed_text", fake_embedding)
    monkeypatch.setattr("app.services.thread_links.embed_text", fake_embedding)
    monkeypatch.setattr("app.services.embeddings.embed_and_store_node", unexpected_chunking)
    first = {
        "title": "نوشتهٔ اول", "date": "۱۴۰۵-۰۹-۱۴", "body": "خط اول\nحاشیه\nخط سوم",
        "bundles": [{"spans": [[0, 0], [2, 2]], "layer": "core"}],
        "threads": [{"name": "تنهایی", "description": "دیده نشدن", "bundle_index": 0}],
    }
    proposal = {"name": "تنهایی", "description": "دیده نشدن"}
    preview = client.post("/api/import/note/preview", json=first)
    assert preview.status_code == 200, preview.text
    assert preview.json() == {"duplicates": [], "matches": [[]]}
    response = client.post(
        "/api/import/note/commit", json={"note": first, "decisions": [{"new_concept": proposal}]}
    )
    assert response.status_code == 200, response.text
    first_id = response.json()["id"]
    first_payload = client.get(f"/api/notes/{first_id}/bundles").json()
    assert first_payload["content"] == first["body"]
    assert first_payload["bundles"][0]["assembled_text"] == "خط اول\n...\nخط سوم"
    concept_id = first_payload["links"][0]["concept_id"]

    second = {"body": "نوشتهٔ دوم", "threads": [proposal, {"name": "حس ردشده"}]}
    preview = client.post("/api/import/note/preview", json=second)
    assert preview.json()["matches"][0][0]["id"] == concept_id
    response = client.post("/api/import/note/commit", json={
        "note": second, "decisions": [{"concept_id": concept_id}, None],
    })
    assert response.status_code == 200, response.text
    second_id = response.json()["id"]
    assert len(client.get(f"/api/notes/{second_id}/bundles").json()["links"]) == 1

    duplicate = {**first, "body": "\n خط اول\r\nحاشیه\r\nخط سوم\n",
                 "bundles": [{"spans": [[1, 1], [3, 3]], "layer": "core"}]}
    preview = client.post("/api/import/note/preview", json=duplicate)
    assert preview.json()["duplicates"][0]["id"] == first_id
    duplicate_payload = {"note": duplicate, "decisions": [{"concept_id": concept_id}]}
    assert client.post("/api/import/note/commit", json=duplicate_payload).status_code == 409
    response = client.post("/api/import/note/commit", json={**duplicate_payload, "existing_note_id": first_id})
    assert response.status_code == 200, response.text
    assert response.json() == {"id": first_id, "created": False}
    assert len(client.get(f"/api/notes/{first_id}/bundles").json()["bundles"]) == 1

    note = client.get(f"/api/notes/{first_id}").json()
    assert note["has_embedding"] is True
    assert note["embedding_chunk_count"] == 1
    assert note["occurred_precision"] == "day"
    with Session(database) as session:
        assert session.get(NoteThreadLink, (UUID(first_id), UUID(concept_id))).origin == "json_import"
    assert client.get("/api/health").json()["counts"]["missing_embeddings"] == 0
    assert client.get("/api/graph").json()["meta"]["missing_embeddings"] == 0
    assert client.patch(f"/api/notes/{first_id}", json={"content": "خط تازه"}).status_code == 200


def test_json_import_validates_dates_and_bundle_indices_before_writing(database, client, monkeypatch):
    monkeypatch.setattr("app.routers.note_import.embed_text", lambda _: [1, 0])
    bad_date = {"body": "بدون تاریخ معتبر", "date": "1405-07-31"}
    bad_index = {"body": "بدون بسته", "threads": [{"name": "حس", "bundle_index": 0}]}
    assert client.post("/api/import/note/preview", json=bad_date).status_code == 422
    assert client.post("/api/import/note/commit", json={"note": bad_index, "decisions": [None]}).status_code == 422
    bundle_note = {"body": "نوشتهٔ معتبر", "bundles": [{"spans": [[0, 0]]}], "threads": [{"name": "حس"}]}
    assert client.post("/api/import/note/commit", json={"note": bundle_note, "decisions": []}).status_code == 422
    with Session(database) as session:
        assert session.scalars(select(Node)).all() == []
    prompt = client.post("/api/import/prompt", json={"body": "اول\n\nآخر"}).json()["prompt"]
    assert "[0] اول\n[1] \n[2] آخر" in prompt


def test_hub_discovery_ranks_best_core_bundles_and_hides_echoes(database, client, monkeypatch):
    class FakeEmbeddingClient:
        def __init__(self, _settings):
            pass

        def embed_text(self, _query):
            return [0, 1]

    monkeypatch.setattr("app.routers.search.GeminiEmbeddingClient", FakeEmbeddingClient)
    model = get_settings().gemini_embedding_model
    with Session(database) as session, session.begin():
        source = Node(title="عضو حس", content="الف\nب\nج\nد")
        target = Node(title="پیشنهاد اصلی", content="اول\nدوم\nسوم\nچهارم")
        surface = Node(title="روایت حاشیه‌ای", content="فقط حاشیه")
        concept = Concept(
            name="تنهایی", description="دیده‌نشدن", desc_embedding=[1, 0],
            centroid_embedding=[0, 1], embedding_model=model,
        )
        session.add_all([source, target, surface, concept])
        session.flush()
        source_id, target_id, concept_id = source.id, target.id, concept.id
        bundles = [
            NoteBundle(note_id=source.id, content_revision=1, spans=[[0, 0], [2, 3]], layer="core",
                       embedding=[0, 1], embedding_model=model),
            NoteBundle(note_id=source.id, content_revision=1, spans=[[0, 3]], layer="core",
                       embedding=[0, 1], embedding_model=model),
            NoteBundle(note_id=target.id, content_revision=1, spans=[[0, 2]], layer="core",
                       embedding=[0.6, 0.8], embedding_model=model),
            NoteBundle(note_id=target.id, content_revision=1, spans=[[0, 3]], layer="core",
                       embedding=[0, 1], embedding_model=model),
            NoteBundle(note_id=surface.id, content_revision=1, spans=[[0, 0]], layer="surface",
                       embedding=[0, 1], embedding_model=model),
        ]
        session.add_all(bundles)
        session.flush()
        session.add(NoteThreadLink(note_id=source.id, concept_id=concept.id, bundle_id=bundles[0].id, origin="manual"))
        winning_bundle_id = bundles[3].id

    graph = client.get("/api/graph?view_mode=hubs").json()
    assert len(graph["edges"]) == 1
    assert graph["edges"][0]["graph_target_id"] == f"concept:{concept_id}"
    assert graph["edges"][0]["evidence"]["spans"] == [[0, 0], [2, 3]]
    focus = client.get(f"/api/graph?view_mode=hubs&focus_node_id=concept:{concept_id}").json()
    assert {node["id"] for node in focus["nodes"]} == {str(source_id), f"concept:{concept_id}"}

    suggestions = client.get(f"/api/hubs/{concept_id}/suggestions?min_similarity=0.7")
    assert suggestions.status_code == 200, suggestions.text
    assert [(row["note_id"], row["bundle_id"]) for row in suggestions.json()] == [(str(target_id), winning_bundle_id)]
    pairs = client.get(f"/api/notes/{source_id}/bundle-suggestions?min_similarity=0.7")
    assert pairs.status_code == 200, pairs.text
    assert len(pairs.json()) == 1
    assert pairs.json()[0]["source_spans"] == [[0, 0], [2, 3]]
    assert pairs.json()[0]["bundle_id"] == winning_bundle_id

    search = client.get("/api/search", params={"q": "معنایی", "mode": "semantic"})
    assert search.status_code == 200, search.text
    assert {item["node"]["id"] for item in search.json()["results"]} == {str(source_id), str(target_id)}
    assert all(item["matched_chunk"]["spans"] for item in search.json()["results"])

    assert client.patch(f"/api/notes/{source_id}", json={"content": "متن عوض شده"}).status_code == 200
    edge = client.get("/api/graph?view_mode=hubs").json()["edges"][0]
    assert edge["evidence"]["needs_review"]
    assert edge["evidence"]["spans"] == []
    assert client.get(f"/api/hubs/{concept_id}/suggestions?min_similarity=0.7").json() == []

    # Unified taxonomy & timeline reflect NoteThreadLink connections cleanly
    concept_detail = client.get(f"/api/concepts/{concept_id}").json()
    assert len(concept_detail["links"]) == 1
    assert concept_detail["links"][0]["needs_review"] is True
    tl = client.get("/api/dashboard/timeline").json()
    assert tl["summary"]["accepted_edges"] == 1
    assert len(tl["top_concepts"]) == 1
    split = client.post(
        "/api/concepts/split",
        json={"source_concept_id": str(concept_id), "note_ids": [str(source_id)], "new_name": "حس تفکیک‌شده"},
    )
    assert split.status_code == 200, split.text
    assert split.json()["moved_edges"] == 1
    assert client.get(f"/api/concepts/{concept_id}").json()["links"] == []


def test_automatic_proposals_are_only_editable_drafts_until_confirmed(database, client, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "llm_provider", "openai_compatible")
    monkeypatch.setattr(settings, "llm_base_url", "https://provider.test/v1/")
    monkeypatch.setattr(settings, "llm_api_key", "test-token")
    monkeypatch.setattr(settings, "llm_model", "test-model")
    monkeypatch.setattr("app.routers.hubs.embed_text", lambda _: [1, 0])
    monkeypatch.setattr("app.services.thread_links.embed_text", lambda _: [1, 0])
    response_body = {
        "bundles": [
            {"spans": [[3, 3], [0, 0]], "layer": "core"},
            {"spans": [[0, 0], [3, 3]], "layer": "core"},
            {"spans": [[0, 2]], "layer": "surface"},
        ]
    }

    def fake_post(url, *, headers, **options):
        body = options["json"]
        assert url == "https://provider.test/v1/chat/completions"
        assert headers == {"Authorization": "Bearer test-token"}
        assert body["model"] == "test-model"
        assert body["response_format"]["type"] == "json_object"
        assert '"1": "میانه"' in body["messages"][1]["content"]
        return httpx.Response(200, request=httpx.Request("POST", url), json={
            "choices": [{"message": {"content": json.dumps(response_body)}}]
        })

    monkeypatch.setattr("app.services.bundle_proposals.httpx.post", fake_post)
    note_id = client.post("/api/notes", json={"content": "اول\r\nمیانه\nحاشیه\nآخر"}).json()["id"]
    stored = client.get(f"/api/notes/{note_id}/bundles").json()
    assert stored["proposals_available"] is True
    proposed = client.post(f"/api/notes/{note_id}/bundle-proposals", json={"content_revision": 1})
    assert proposed.status_code == 200, proposed.text
    assert proposed.json()["bundles"] == [response_body["bundles"][1], response_body["bundles"][2]]
    with Session(database) as session:
        assert session.scalars(select(NoteBundle)).all() == []
        assert session.scalars(select(Concept)).all() == []

    response_body["bundles"] = [{"spans": [[0, 0]], "layer": "core", "score": 99}]
    malformed = client.post(f"/api/notes/{note_id}/bundle-proposals", json={"content_revision": 1})
    assert malformed.status_code == 502
    response_body["bundles"] = [{"spans": [[99, 99]], "layer": "core"}]
    invalid = client.post(f"/api/notes/{note_id}/bundle-proposals", json={"content_revision": 1})
    assert invalid.status_code == 502

    saved = client.post(f"/api/notes/{note_id}/bundles", json={
        "content_revision": 1, "spans": [[0, 1], [3, 3]], "layer": "core", "origin": "auto",
        "concept": {"new_concept": {"name": "نامی که کاربر انتخاب کرد"}},
    })
    assert saved.status_code == 200, saved.text
    assert saved.json()["links"][0]["spans"] == [[0, 1], [3, 3]]
    with Session(database) as session:
        assert session.scalars(select(NoteThreadLink)).one().origin == "auto"


def test_automatic_proposals_are_rejected_after_a_concurrent_note_edit(database, client, monkeypatch):
    note_id = client.post("/api/notes", json={"content": "نسخهٔ اول"}).json()["id"]

    def edit_during_proposal(*_):
        with Session(database) as session, session.begin():
            session.get(Node, UUID(note_id)).content = "نسخهٔ دوم"
        return []

    monkeypatch.setattr("app.routers.hubs.propose_bundles", edit_during_proposal)
    response = client.post(f"/api/notes/{note_id}/bundle-proposals", json={"content_revision": 1})
    assert response.status_code == 409
