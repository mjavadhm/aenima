from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Concept, Dimension, Edge, Node, NodeEmbedding
from app.schemas import EdgeSummaryOut, GraphNodeOut


def build_text_label(title: str | None, content: str) -> str:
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


def serialize_note_graph_node(node: Node, counts: tuple[int, int]) -> GraphNodeOut:
    """Serialize a full note node for Graph / Edge detail views."""
    whole_count, llm_count = counts
    return GraphNodeOut(
        id=str(node.id),
        note_id=node.id,
        chunk_id=None,
        parent_title=None,
        type=node.type,
        title=node.title,
        label=build_text_label(node.title, node.content),
        content=node.content,
        occurred_at=node.occurred_at,
        occurred_precision=node.occurred_precision,  # type: ignore[arg-type]
        impact=node.impact,
        is_exception=node.is_exception,
        has_embedding=whole_count > 0 and llm_count > 0,
        embedding_chunk_count=llm_count,
        created_at=node.created_at,
    )


def serialize_chunk_graph_node(
    emb: NodeEmbedding,
    parent: Node,
    counts: tuple[int, int],
) -> GraphNodeOut:
    """Serialize an LLM-extracted chunk node for chunk-level graph / edge detail views."""
    whole_count, llm_count = counts
    chunk_text = emb.chunk_text or ""
    return GraphNodeOut(
        id=f"chunk:{emb.id}",
        note_id=parent.id,
        chunk_id=int(emb.id),
        start_line=emb.start_line,
        end_line=emb.end_line,
        parent_title=parent.title or build_text_label(None, parent.content),
        type="chunk",
        title=None,
        label=build_text_label(None, chunk_text),
        content=chunk_text,
        occurred_at=parent.occurred_at,
        occurred_precision=parent.occurred_precision,  # type: ignore[arg-type]
        impact=parent.impact,
        is_exception=parent.is_exception,
        has_embedding=whole_count > 0 and llm_count > 0,
        embedding_chunk_count=llm_count,
        created_at=parent.created_at,
    )


def serialize_edges(
    db: Session,
    edges: list[Edge],
    graph_view: str = "notes",
) -> list[EdgeSummaryOut]:
    """Attach dimension name/color, concept name, and view endpoints to serialized edges."""
    if not edges:
        return []

    dim_ids = {edge.dimension_id for edge in edges if edge.dimension_id is not None}
    concept_ids = {edge.concept_id for edge in edges if edge.concept_id is not None}

    dimensions: dict[int, Dimension] = {}
    if dim_ids:
        dim_rows = db.scalars(select(Dimension).where(Dimension.id.in_(dim_ids))).all()
        dimensions = {dim.id: dim for dim in dim_rows}

    concepts: dict[UUID, Concept] = {}
    if concept_ids:
        concept_rows = db.scalars(select(Concept).where(Concept.id.in_(concept_ids))).all()
        concepts = {concept.id: concept for concept in concept_rows}

    result: list[EdgeSummaryOut] = []
    for edge in edges:
        dim = dimensions.get(edge.dimension_id) if edge.dimension_id is not None else None
        concept = concepts.get(edge.concept_id) if edge.concept_id is not None else None
        src_chunk = getattr(edge, "source_chunk_id", None)
        dst_chunk = getattr(edge, "target_chunk_id", None)
        if graph_view == "chunks" and src_chunk is not None and dst_chunk is not None:
            g_src = f"chunk:{src_chunk}"
            g_dst = f"chunk:{dst_chunk}"
        else:
            g_src = str(edge.source_id)
            g_dst = str(edge.target_id)
        result.append(
            EdgeSummaryOut(
                id=edge.id,
                source_id=edge.source_id,
                target_id=edge.target_id,
                source_chunk_id=src_chunk,
                target_chunk_id=dst_chunk,
                graph_source_id=g_src,
                graph_target_id=g_dst,
                origin=edge.origin,  # type: ignore[arg-type]
                status=edge.status,  # type: ignore[arg-type]
                discovery_mode=edge.discovery_mode,
                axis_key=edge.axis_key,
                evidence=edge.evidence or {},
                similarity=edge.similarity,
                dimension_id=edge.dimension_id,
                dimension_name=dim.name if dim else None,
                dimension_color=dim.color if dim else None,
                concept_id=edge.concept_id,
                concept_name=concept.name if concept else None,
                note=edge.note,
                intensity=edge.intensity,
                created_at=edge.created_at,
            )
        )
    return result


def resolve_dimension_id(db: Session, dimension_id: int | None) -> int | None:
    """Validate an optional dimension ID exists."""
    if dimension_id is None:
        return None
    dim = db.get(Dimension, dimension_id)
    if dim is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Dimension not found.",
        )
    return dim.id


def resolve_concept_id(
    db: Session,
    concept_id: UUID | None,
    concept_name: str | None,
    default_dimension_id: int | None,
) -> UUID | None:
    """Resolve an explicit concept_id or get-or-create by concept_name."""
    if concept_id is not None:
        concept = db.get(Concept, concept_id)
        if concept is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Concept not found.",
            )
        return concept.id

    if concept_name:
        existing = db.scalar(select(Concept).where(Concept.name == concept_name))
        if existing is not None:
            return existing.id
        created = Concept(name=concept_name, dimension_id=default_dimension_id)
        db.add(created)
        db.flush()
        return created.id

    return None
