from dataclasses import dataclass
from datetime import datetime
import logging
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Edge, Node, NodeEmbedding
from app.routers.notes import get_embedding_kind_counts
from app.schemas import (
    DiscoveryModeType,
    GraphFilterLogic,
    GraphMetaOut,
    GraphNodeOut,
    GraphResponse,
    GraphStatusFilter,
    GraphViewMode,
    SyncEmbeddingsOut,
)
from app.services.discovery import discover_all_modes
from app.services.edge_presenter import serialize_edges
from app.services.embeddings import embed_and_store_node
from app.services.graph_filters import apply_graph_filters

logger = logging.getLogger(__name__)

router = APIRouter(tags=["graph"])


@dataclass
class ChunkGraphItem:
    """Adapter exposing chunk embeddings to generic graph filter helpers."""

    graph_key: str
    embedding: NodeEmbedding
    parent: Node
    occurred_at: datetime
    is_exception: bool


def _build_text_label(title: str | None, content: str) -> str:
    """Build a concise graph label from optional title or leading words of text."""
    if title:
        clean = " ".join(title.split())
        return clean if len(clean) <= 42 else f"{clean[:39].rstrip()}…"

    first_line = next((line.strip() for line in content.splitlines() if line.strip()), "")
    words = first_line.split()
    preview = " ".join(words[:6])
    if len(preview) > 40:
        return f"{preview[:37].rstrip()}…"
    if len(words) > 6 or len(content.strip()) > len(preview):
        return f"{preview}…"
    return preview or "بدون عنوان"


def _build_node_label(node: Node) -> str:
    return _build_text_label(node.title, node.content)


@router.get("/api/graph", response_model=GraphResponse)
def get_graph(
    min_similarity: float = Query(default=0.75, ge=0.0, le=1.0),
    view_mode: GraphViewMode = Query(default="notes"),
    discovery_mode: DiscoveryModeType = Query(default="whole"),
    status: GraphStatusFilter = Query(default="all"),
    dimension_ids: list[int] | None = Query(default=None),
    concept_ids: list[UUID] | None = Query(default=None),
    filter_logic: GraphFilterLogic = Query(default="or"),
    from_occurred: datetime | None = Query(default=None),
    to_occurred: datetime | None = Query(default=None),
    exception_only: bool = Query(default=False),
    hide_isolated: bool = Query(default=False),
    focus_node_id: str | None = Query(default=None),
    depth: int = Query(default=1, ge=1, le=2),
    db: Session = Depends(get_db),
) -> GraphResponse:
    """Return graph nodes (full notes or extracted chunks) and filtered edges."""
    settings = get_settings()
    all_notes = db.scalars(
        select(Node).order_by(Node.occurred_at.desc(), Node.created_at.desc())
    ).all()
    kind_counts = get_embedding_kind_counts(db, settings.gemini_embedding_model)

    total_notes = len(all_notes)
    embedded_notes = sum(
        1
        for node in all_notes
        if kind_counts.get(node.id, (0, 0))[0] > 0 and kind_counts.get(node.id, (0, 0))[1] > 0
    )

    effective_view: GraphViewMode = (
        "chunks" if (view_mode == "chunks" or discovery_mode == "chunk_to_chunk") else "notes"
    )

    if effective_view == "chunks":
        note_by_id = {note.id: note for note in all_notes}
        chunk_rows = db.scalars(
            select(NodeEmbedding)
            .join(Node, Node.id == NodeEmbedding.node_id)
            .where(
                NodeEmbedding.model == settings.gemini_embedding_model,
                NodeEmbedding.kind == "llm_chunk",
            )
            .order_by(Node.occurred_at.desc(), NodeEmbedding.chunk_index.asc())
        ).all()

        graph_items: list[ChunkGraphItem | Node] = []
        for emb in chunk_rows:
            parent = note_by_id.get(emb.node_id)
            if parent is None:
                continue
            graph_items.append(
                ChunkGraphItem(
                    graph_key=f"chunk:{emb.id}",
                    embedding=emb,
                    parent=parent,
                    occurred_at=parent.occurred_at,
                    is_exception=parent.is_exception,
                )
            )

        suggested_clause = and_(
            Edge.status == "suggested",
            Edge.discovery_mode == "chunk_to_chunk",
            Edge.source_chunk_id.is_not(None),
            Edge.target_chunk_id.is_not(None),
            Edge.similarity.is_not(None),
            Edge.similarity >= min_similarity,
        )
        accepted_clause = and_(
            Edge.status == "accepted",
            Edge.source_chunk_id.is_not(None),
            Edge.target_chunk_id.is_not(None),
        )
    else:
        graph_items = list(all_notes)
        effective_mode = (
            discovery_mode if discovery_mode in ("whole", "whole_on_axes") else "whole_on_axes"
        )
        suggested_clause = and_(
            Edge.status == "suggested",
            Edge.discovery_mode == effective_mode,
            Edge.similarity.is_not(None),
            Edge.similarity >= min_similarity,
        )
        accepted_clause = Edge.status == "accepted"

    if status == "accepted":
        edge_filter = accepted_clause
    elif status == "suggested":
        edge_filter = suggested_clause
    else:
        edge_filter = or_(accepted_clause, suggested_clause)

    raw_edges = db.scalars(
        select(Edge)
        .where(edge_filter)
        .order_by(Edge.similarity.desc().nullslast(), Edge.created_at.desc())
    ).all()

    filtered_items, filtered_edges = apply_graph_filters(
        graph_items,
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
        chunk_view=(effective_view == "chunks"),
    )

    graph_nodes: list[GraphNodeOut] = []
    if effective_view == "chunks":
        for item in filtered_items:
            assert isinstance(item, ChunkGraphItem)
            emb = item.embedding
            parent = item.parent
            whole_count, llm_count = kind_counts.get(parent.id, (0, 0))
            chunk_text = emb.chunk_text or ""
            graph_nodes.append(
                GraphNodeOut(
                    id=item.graph_key,
                    note_id=parent.id,
                    chunk_id=int(emb.id),
                    start_line=emb.start_line,
                    end_line=emb.end_line,
                    parent_title=parent.title or _build_node_label(parent),
                    type="chunk",
                    title=None,
                    label=_build_text_label(None, chunk_text),
                    content=chunk_text,
                    occurred_at=parent.occurred_at,
                    occurred_precision=parent.occurred_precision,  # type: ignore[arg-type]
                    impact=parent.impact,
                    is_exception=parent.is_exception,
                    has_embedding=whole_count > 0 and llm_count > 0,
                    embedding_chunk_count=llm_count,
                    created_at=parent.created_at,
                )
            )
    else:
        for node in filtered_items:
            assert isinstance(node, Node)
            whole_count, llm_count = kind_counts.get(node.id, (0, 0))
            graph_nodes.append(
                GraphNodeOut(
                    id=str(node.id),
                    note_id=node.id,
                    chunk_id=None,
                    parent_title=None,
                    type=node.type,
                    title=node.title,
                    label=_build_node_label(node),
                    content=node.content,
                    occurred_at=node.occurred_at,
                    occurred_precision=node.occurred_precision,  # type: ignore[arg-type]
                    impact=node.impact,
                    is_exception=node.is_exception,
                    has_embedding=whole_count > 0 and llm_count > 0,
                    embedding_chunk_count=llm_count,
                    created_at=node.created_at,
                )
            )

    serialized_edges = serialize_edges(db, list(filtered_edges), graph_view=effective_view)
    return GraphResponse(
        nodes=graph_nodes,
        edges=serialized_edges,
        meta=GraphMetaOut(
            total_nodes=total_notes,
            embedded_nodes=embedded_notes,
            missing_embeddings=total_notes - embedded_notes,
            filtered_nodes=len(graph_nodes),
            filtered_edges=len(serialized_edges),
        ),
    )


@router.post("/api/system/sync-embeddings", response_model=SyncEmbeddingsOut)
def sync_missing_embeddings(db: Session = Depends(get_db)) -> SyncEmbeddingsOut:
    """Backfill whole + LLM-chunk embeddings and discovery edges for notes missing either kind."""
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
