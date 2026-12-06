from collections import defaultdict
from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Concept, Dimension, Edge, Node, NoteThreadLink
from app.routers.notes import get_embedding_kind_counts
from app.schemas import SearchMode, SearchResponse
from app.services.bundle_discovery import search_core_bundles
from app.services.embeddings import EmbeddingError, GeminiEmbeddingClient
from app.services.graph_filters import _as_utc
from app.services.search_service import rank_search_results

router = APIRouter(prefix="/api/search", tags=["search"])


@router.get("", response_model=SearchResponse)
def search_notes(
    q: str = Query(..., min_length=1, max_length=500),
    mode: SearchMode = Query(default="hybrid"),
    exception_only: bool = Query(default=False),
    dimension_ids: list[int] | None = Query(default=None),
    concept_ids: list[UUID] | None = Query(default=None),
    from_occurred: datetime | None = Query(default=None),
    to_occurred: datetime | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=50),
    db: Session = Depends(get_db),
) -> SearchResponse:
    """Hybrid search combining Postgres pg_trgm lexical matching and transient semantic similarity."""
    clean_query = q.strip()
    if not clean_query:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Search query cannot be empty.",
        )

    settings = get_settings()
    all_notes = db.scalars(
        select(Node)
        .where(Node.type == "note")
        .order_by(Node.occurred_at.desc(), Node.created_at.desc())
    ).all()

    from_utc = _as_utc(from_occurred) if from_occurred is not None else None
    to_utc = _as_utc(to_occurred) if to_occurred is not None else None

    candidate_notes: list[Node] = []
    for note in all_notes:
        if exception_only and not note.is_exception:
            continue
        occ = _as_utc(note.occurred_at)
        if from_utc is not None and occ < from_utc:
            continue
        if to_utc is not None and occ > to_utc:
            continue
        candidate_notes.append(note)

    active_edges = db.scalars(select(Edge).where(Edge.status != "rejected")).all()
    dimensions = {d.id: d for d in db.scalars(select(Dimension)).all()}
    concepts = {c.id: c for c in db.scalars(select(Concept)).all()}

    req_dims = set(dimension_ids) if dimension_ids else set()
    req_concepts = set(concept_ids) if concept_ids else set()

    concept_names_by_node: dict[UUID, list[str]] = defaultdict(list)
    dimension_names_by_node: dict[UUID, list[str]] = defaultdict(list)
    edge_notes_by_node: dict[UUID, list[str]] = defaultdict(list)
    matching_taxonomy_node_ids: set[UUID] = set()

    for edge in active_edges:
        if edge.concept_id is not None and edge.concept_id in concepts:
            cname = concepts[edge.concept_id].name
            for nid in (edge.source_id, edge.target_id):
                if cname not in concept_names_by_node[nid]:
                    concept_names_by_node[nid].append(cname)
        if edge.dimension_id is not None and edge.dimension_id in dimensions:
            dname = dimensions[edge.dimension_id].name
            for nid in (edge.source_id, edge.target_id):
                if dname not in dimension_names_by_node[nid]:
                    dimension_names_by_node[nid].append(dname)
        if edge.note:
            for nid in (edge.source_id, edge.target_id):
                edge_notes_by_node[nid].append(edge.note)

        dim_ok = not req_dims or (edge.dimension_id in req_dims)
        con_ok = not req_concepts or (edge.concept_id in req_concepts)
        if (req_dims or req_concepts) and dim_ok and con_ok:
            matching_taxonomy_node_ids.add(edge.source_id)
            matching_taxonomy_node_ids.add(edge.target_id)

    for link in db.scalars(select(NoteThreadLink)).all():
        concept = concepts.get(link.concept_id)
        if concept is None:
            continue
        if concept.name not in concept_names_by_node[link.note_id]:
            concept_names_by_node[link.note_id].append(concept.name)
        dimension = dimensions.get(concept.dimension_id)
        if dimension and dimension.name not in dimension_names_by_node[link.note_id]:
            dimension_names_by_node[link.note_id].append(dimension.name)
        if (not req_concepts or concept.id in req_concepts) and (not req_dims or concept.dimension_id in req_dims):
            matching_taxonomy_node_ids.add(link.note_id)

    if req_dims or req_concepts:
        candidate_notes = [n for n in candidate_notes if n.id in matching_taxonomy_node_ids]

    allowed_ids = {n.id for n in candidate_notes}

    # Optional Postgres pg_trgm word_similarity scores
    trgm_scores: dict[UUID, float] = {}
    if mode in ("lexical", "hybrid") and allowed_ids:
        try:
            sim_expr = func.greatest(
                func.coalesce(func.word_similarity(clean_query, Node.content), 0.0),
                func.coalesce(
                    func.word_similarity(clean_query, func.coalesce(Node.title, "")),
                    0.0,
                ),
            )
            trgm_rows = db.execute(
                select(Node.id, sim_expr.label("sim")).where(
                    Node.id.in_(allowed_ids),
                    or_(
                        sim_expr >= 0.18,
                        Node.content.ilike(f"%{clean_query}%"),
                        Node.title.ilike(f"%{clean_query}%"),
                    ),
                )
            ).all()
            trgm_scores = {row[0]: float(row[1] or 0.0) for row in trgm_rows}
        except SQLAlchemyError:
            trgm_scores = {}

    semantic_scores: dict[UUID, float] = {}
    matched_chunks = {}
    semantic_used = False
    semantic_error: str | None = None

    if mode in ("semantic", "hybrid") and allowed_ids:
        try:
            embed_client = GeminiEmbeddingClient(settings)
            query_vector = embed_client.embed_text(clean_query)
            semantic_scores, matched_chunks = search_core_bundles(db, query_vector, allowed_ids)
            semantic_used = True
        except EmbeddingError as exc:
            if mode == "semantic":
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=f"Semantic search unavailable: {exc}",
                ) from exc
            semantic_error = str(exc)

    kind_counts = get_embedding_kind_counts(db, settings.gemini_embedding_model)
    results = rank_search_results(
        candidate_notes,
        kind_counts,
        clean_query,
        mode,
        concept_names_by_node=concept_names_by_node,
        dimension_names_by_node=dimension_names_by_node,
        edge_notes_by_node=edge_notes_by_node,
        trgm_scores=trgm_scores,
        semantic_scores=semantic_scores,
        matched_chunks=matched_chunks,
        limit=limit,
    )

    return SearchResponse(
        query=clean_query,
        mode=mode,
        semantic_used=semantic_used,
        semantic_error=semantic_error,
        total=len(results),
        results=results,
    )
