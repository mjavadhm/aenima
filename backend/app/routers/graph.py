from datetime import datetime
import logging
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Edge, Node
from app.routers.notes import get_embedding_kind_counts
from app.schemas import (
    DiscoveryModeType,
    GraphFilterLogic,
    GraphMetaOut,
    GraphNodeOut,
    GraphResponse,
    GraphStatusFilter,
    SyncEmbeddingsOut,
)
from app.services.discovery import discover_all_modes
from app.services.edge_presenter import serialize_edges
from app.services.embeddings import embed_and_store_node
from app.services.graph_filters import apply_graph_filters

logger = logging.getLogger(__name__)

router = APIRouter(tags=["graph"])


def _build_node_label(node: Node) -> str:
    """Build a concise graph label from title or leading words of note content."""
    if node.title:
        clean = " ".join(node.title.split())
        return clean if len(clean) <= 42 else f"{clean[:39].rstrip()}…"

    first_line = next((line.strip() for line in node.content.splitlines() if line.strip()), "")
    words = first_line.split()
    preview = " ".join(words[:6])
    if len(preview) > 40:
        return f"{preview[:37].rstrip()}…"
    if len(words) > 6 or len(node.content.strip()) > len(preview):
        return f"{preview}…"
    return preview or "بدون عنوان"


@router.get("/api/graph", response_model=GraphResponse)
def get_graph(
    min_similarity: float = Query(default=0.78, ge=0.0, le=1.0),
    discovery_mode: DiscoveryModeType = Query(default="chunk_on_axes"),
    status: GraphStatusFilter = Query(default="all"),
    dimension_ids: list[int] | None = Query(default=None),
    concept_ids: list[UUID] | None = Query(default=None),
    filter_logic: GraphFilterLogic = Query(default="or"),
    from_occurred: datetime | None = Query(default=None),
    to_occurred: datetime | None = Query(default=None),
    exception_only: bool = Query(default=False),
    hide_isolated: bool = Query(default=False),
    focus_node_id: UUID | None = Query(default=None),
    depth: int = Query(default=1, ge=1, le=2),
    db: Session = Depends(get_db),
) -> GraphResponse:
    """Return graph nodes and active edges filtered by lenses, similarity, time, and focus mode."""
    settings = get_settings()
    all_nodes = db.scalars(
        select(Node).order_by(Node.occurred_at.desc(), Node.created_at.desc())
    ).all()
    kind_counts = get_embedding_kind_counts(db, settings.gemini_embedding_model)

    suggested_clause = and_(
        Edge.status == "suggested",
        Edge.discovery_mode == discovery_mode,
        Edge.similarity.is_not(None),
        Edge.similarity >= min_similarity,
    )
    if status == "accepted":
        edge_filter = Edge.status == "accepted"
    elif status == "suggested":
        edge_filter = suggested_clause
    else:
        edge_filter = or_(Edge.status == "accepted", suggested_clause)

    raw_edges = db.scalars(
        select(Edge)
        .where(edge_filter)
        .order_by(Edge.similarity.desc().nullslast(), Edge.created_at.desc())
    ).all()

    total_nodes = len(all_nodes)
    embedded_nodes = sum(
        1
        for node in all_nodes
        if kind_counts.get(node.id, (0, 0))[0] > 0 and kind_counts.get(node.id, (0, 0))[1] > 0
    )

    filtered_nodes, filtered_edges = apply_graph_filters(
        all_nodes,
        raw_edges,
        dimension_ids=set(dimension_ids) if dimension_ids else None,
        concept_ids=set(concept_ids) if concept_ids else None,
        filter_logic=filter_logic,
        from_occurred=from_occurred,
        to_occurred=to_occurred,
        exception_only=exception_only,
        hide_isolated=hide_isolated,
        focus_node_id=focus_node_id,
        depth=depth,
    )

    graph_nodes: list[GraphNodeOut] = []
    for node in filtered_nodes:
        whole_count, llm_count = kind_counts.get(node.id, (0, 0))
        has_emb = whole_count > 0 and llm_count > 0
        graph_nodes.append(
            GraphNodeOut(
                id=node.id,
                type=node.type,
                title=node.title,
                label=_build_node_label(node),
                content=node.content,
                occurred_at=node.occurred_at,
                occurred_precision=node.occurred_precision,  # type: ignore[arg-type]
                impact=node.impact,
                is_exception=node.is_exception,
                has_embedding=has_emb,
                embedding_chunk_count=llm_count,
                created_at=node.created_at,
            )
        )

    serialized_edges = serialize_edges(db, list(filtered_edges))
    return GraphResponse(
        nodes=graph_nodes,
        edges=serialized_edges,
        meta=GraphMetaOut(
            total_nodes=total_nodes,
            embedded_nodes=embedded_nodes,
            missing_embeddings=total_nodes - embedded_nodes,
            filtered_nodes=len(graph_nodes),
            filtered_edges=len(serialized_edges),
        ),
    )


@router.post("/api/system/sync-embeddings", response_model=SyncEmbeddingsOut)
def sync_missing_embeddings(db: Session = Depends(get_db)) -> SyncEmbeddingsOut:
    """Backfill whole + LLM-chunk embeddings and 3-mode edges for notes missing either kind."""
    settings = get_settings()
    kind_counts = get_embedding_kind_counts(db, settings.gemini_embedding_model)
    all_nodes = db.scalars(select(Node).order_by(Node.created_at.asc())).all()
    missing_nodes = [
        node
        for node in all_nodes
        if kind_counts.get(node.id, (0, 0))[0] == 0 or kind_counts.get(node.id, (0, 0))[1] == 0
    ]

    succeeded = 0
    failed = 0
    for node in missing_nodes:
        try:
            embed_and_store_node(db, node, settings)
            discover_all_modes(db, node.id, settings)
            succeeded += 1
        except Exception:
            db.rollback()
            failed += 1
            logger.exception("Failed embedding sync for node %s", node.id)

    return SyncEmbeddingsOut(
        processed=len(missing_nodes),
        succeeded=succeeded,
        failed=failed,
    )
