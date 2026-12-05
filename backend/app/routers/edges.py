from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Edge, Node, NodeEmbedding
from app.routers.notes import get_node_kind_counts
from app.schemas import EdgeCreate, EdgeDetailOut, EdgeSummaryOut, EdgeUpdate
from app.services.edge_presenter import (
    resolve_concept_id,
    resolve_dimension_id,
    serialize_chunk_graph_node,
    serialize_edges,
    serialize_note_graph_node,
)

router = APIRouter(prefix="/api/edges", tags=["edges"])


@router.get("/{edge_id}", response_model=EdgeDetailOut)
def get_edge(edge_id: UUID, db: Session = Depends(get_db)) -> EdgeDetailOut:
    """Return an edge together with both endpoint graph nodes (note or chunk level)."""
    edge = db.get(Edge, edge_id)
    if edge is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Edge not found.")

    source = db.get(Node, edge.source_id)
    target = db.get(Node, edge.target_id)
    if source is None or target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Connected note not found.")

    settings = get_settings()
    src_counts = get_node_kind_counts(db, source.id, settings.gemini_embedding_model)
    dst_counts = get_node_kind_counts(db, target.id, settings.gemini_embedding_model)

    is_chunk_edge = (
        edge.discovery_mode == "chunk_to_chunk"
        and edge.source_chunk_id is not None
        and edge.target_chunk_id is not None
    )
    if is_chunk_edge:
        src_chunk = db.get(NodeEmbedding, edge.source_chunk_id)
        dst_chunk = db.get(NodeEmbedding, edge.target_chunk_id)
        if src_chunk is not None and dst_chunk is not None:
            return EdgeDetailOut(
                edge=serialize_edges(db, [edge], graph_view="chunks")[0],
                source_node=serialize_chunk_graph_node(src_chunk, source, src_counts),
                target_node=serialize_chunk_graph_node(dst_chunk, target, dst_counts),
            )

    return EdgeDetailOut(
        edge=serialize_edges(db, [edge], graph_view="notes")[0],
        source_node=serialize_note_graph_node(source, src_counts),
        target_node=serialize_note_graph_node(target, dst_counts),
    )


@router.post("", response_model=EdgeSummaryOut, status_code=status.HTTP_201_CREATED)
def create_manual_edge(payload: EdgeCreate, db: Session = Depends(get_db)) -> EdgeSummaryOut:
    """Create a manual accepted edge between two distinct nodes (allows parallel multi-edges)."""
    if payload.source_id == payload.target_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot connect a note to itself.",
        )

    if db.get(Node, payload.source_id) is None or db.get(Node, payload.target_id) is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="One or both connected notes were not found.",
        )

    if payload.source_chunk_id is not None or payload.target_chunk_id is not None:
        if payload.source_chunk_id is None or payload.target_chunk_id is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Both source_chunk_id and target_chunk_id must be provided together.",
            )
        src_chunk = db.get(NodeEmbedding, payload.source_chunk_id)
        dst_chunk = db.get(NodeEmbedding, payload.target_chunk_id)
        if (
            src_chunk is None
            or dst_chunk is None
            or src_chunk.node_id != payload.source_id
            or dst_chunk.node_id != payload.target_id
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Chunk endpoints do not match the selected notes.",
            )

    dim_id = resolve_dimension_id(db, payload.dimension_id)
    concept_id = resolve_concept_id(db, payload.concept_id, payload.concept_name, dim_id)

    if dim_id is None and concept_id is None and payload.note is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide at least a dimension, concept name, or note for a manual connection.",
        )

    edge = Edge(
        source_id=payload.source_id,
        target_id=payload.target_id,
        source_chunk_id=payload.source_chunk_id,
        target_chunk_id=payload.target_chunk_id,
        origin="manual",
        status="accepted",
        dimension_id=dim_id,
        concept_id=concept_id,
        note=payload.note,
        intensity=payload.intensity,
    )
    db.add(edge)
    db.commit()
    db.refresh(edge)
    return serialize_edges(db, [edge])[0]


@router.patch("/{edge_id}", response_model=EdgeSummaryOut)
def update_edge(
    edge_id: UUID,
    payload: EdgeUpdate,
    db: Session = Depends(get_db),
) -> EdgeSummaryOut:
    """Accept, annotate, edit, or reject an edge."""
    edge = db.get(Edge, edge_id)
    if edge is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Edge not found.")

    fields = payload.model_fields_set
    if payload.status == "rejected":
        edge.status = "rejected"
        edge.dimension_id = None
        edge.concept_id = None
        edge.note = None
        edge.intensity = None
        db.commit()
        db.refresh(edge)
        return serialize_edges(db, [edge])[0]

    if payload.clear_dimension:
        edge.dimension_id = None
    elif "dimension_id" in fields:
        edge.dimension_id = resolve_dimension_id(db, payload.dimension_id)

    if payload.clear_concept:
        edge.concept_id = None
    elif payload.concept_id is not None or payload.concept_name is not None:
        edge.concept_id = resolve_concept_id(
            db,
            payload.concept_id,
            payload.concept_name,
            edge.dimension_id,
        )

    if "note" in fields:
        edge.note = payload.note
    if "intensity" in fields:
        edge.intensity = payload.intensity

    if "status" in fields and payload.status is not None:
        edge.status = payload.status
    elif edge.status == "suggested" and (
        edge.dimension_id is not None
        or edge.concept_id is not None
        or edge.note is not None
        or edge.intensity is not None
    ):
        edge.status = "accepted"

    db.commit()
    db.refresh(edge)
    return serialize_edges(db, [edge])[0]


@router.delete("/{edge_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_edge(edge_id: UUID, db: Session = Depends(get_db)) -> Response:
    """Remove a manual edge, or reject an AI-suggested edge so it is not re-suggested."""
    edge = db.get(Edge, edge_id)
    if edge is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Edge not found.")

    if edge.origin == "manual":
        db.delete(edge)
    else:
        edge.status = "rejected"
        edge.dimension_id = None
        edge.concept_id = None
        edge.note = None
        edge.intensity = None

    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
