import logging

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Edge, Node
from app.routers.notes import get_embedding_chunk_counts
from app.schemas import (
    GraphMetaOut,
    GraphNodeOut,
    GraphResponse,
    GraphStatusFilter,
    SyncEmbeddingsOut,
)
from app.services.discovery import discover_suggested_edges
from app.services.edge_presenter import serialize_edges
from app.services.embeddings import embed_and_store_node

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
    min_similarity: float = Query(default=0.75, ge=0.0, le=1.0),
    status: GraphStatusFilter = Query(default="all"),
    db: Session = Depends(get_db),
) -> GraphResponse:
    """Return graph nodes and active edges filtered by similarity threshold and status."""
    settings = get_settings()
    nodes = db.scalars(
        select(Node).order_by(Node.occurred_at.desc(), Node.created_at.desc())
    ).all()
    chunk_counts = get_embedding_chunk_counts(db, settings.gemini_embedding_model)

    suggested_clause = and_(
        Edge.status == "suggested",
        Edge.similarity.is_not(None),
        Edge.similarity >= min_similarity,
    )
    if status == "accepted":
        edge_filter = Edge.status == "accepted"
    elif status == "suggested":
        edge_filter = suggested_clause
    else:
        edge_filter = or_(Edge.status == "accepted", suggested_clause)

    edges = db.scalars(
        select(Edge)
        .where(edge_filter)
        .order_by(Edge.similarity.desc().nullslast(), Edge.created_at.desc())
    ).all()

    graph_nodes: list[GraphNodeOut] = []
    embedded_nodes = 0
    for node in nodes:
        chunks = chunk_counts.get(node.id, 0)
        has_emb = chunks > 0
        if has_emb:
            embedded_nodes += 1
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
                embedding_chunk_count=chunks,
                created_at=node.created_at,
            )
        )

    total_nodes = len(graph_nodes)
    return GraphResponse(
        nodes=graph_nodes,
        edges=serialize_edges(db, list(edges)),
        meta=GraphMetaOut(
            total_nodes=total_nodes,
            embedded_nodes=embedded_nodes,
            missing_embeddings=total_nodes - embedded_nodes,
        ),
    )


@router.post("/api/system/sync-embeddings", response_model=SyncEmbeddingsOut)
def sync_missing_embeddings(db: Session = Depends(get_db)) -> SyncEmbeddingsOut:
    """Backfill embeddings and suggested edges for any nodes missing vectors for the active model."""
    settings = get_settings()
    chunk_counts = get_embedding_chunk_counts(db, settings.gemini_embedding_model)
    all_nodes = db.scalars(select(Node).order_by(Node.created_at.asc())).all()
    missing_nodes = [node for node in all_nodes if chunk_counts.get(node.id, 0) == 0]

    succeeded = 0
    failed = 0
    for node in missing_nodes:
        try:
            chunks = embed_and_store_node(db, node, settings)
            if chunks > 0:
                discover_suggested_edges(
                    db=db,
                    node_id=node.id,
                    model=settings.gemini_embedding_model,
                    base_floor=settings.similarity_base_floor,
                    top_k=settings.similarity_top_k,
                )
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
