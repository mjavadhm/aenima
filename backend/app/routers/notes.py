from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Edge, Node, NodeEmbedding
from app.schemas import NoteCreate, NoteDetailOut, NoteOut, NoteUpdate
from app.services.discovery import process_node_embedding
from app.services.edge_presenter import serialize_edges

router = APIRouter(prefix="/api/notes", tags=["notes"])


def get_embedding_chunk_counts(db: Session, model: str) -> dict[UUID, int]:
    """Return mapping of node_id -> stored chunk count for the active model."""
    rows = db.execute(
        select(NodeEmbedding.node_id, func.count(NodeEmbedding.id))
        .where(NodeEmbedding.model == model)
        .group_by(NodeEmbedding.node_id)
    ).all()
    return {node_id: int(count) for node_id, count in rows}


def _get_node_chunk_count(db: Session, node_id: UUID, model: str) -> int:
    count = db.scalar(
        select(func.count(NodeEmbedding.id)).where(
            NodeEmbedding.node_id == node_id,
            NodeEmbedding.model == model,
        )
    )
    return int(count or 0)


def _to_note_out(node: Node, chunk_count: int) -> NoteOut:
    return NoteOut(
        id=node.id,
        type=node.type,
        title=node.title,
        content=node.content,
        occurred_at=node.occurred_at,
        occurred_precision=node.occurred_precision,  # type: ignore[arg-type]
        impact=node.impact,
        is_exception=node.is_exception,
        created_at=node.created_at,
        updated_at=node.updated_at,
        has_embedding=chunk_count > 0,
        embedding_chunk_count=chunk_count,
    )


@router.post("", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
def create_note(
    payload: NoteCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> NoteOut:
    """Persist a note immediately and queue embedding + edge discovery in the background."""
    node = Node(
        type="note",
        title=payload.title,
        content=payload.content,
        occurred_at=payload.occurred_at or datetime.now(timezone.utc),
        occurred_precision=payload.occurred_precision,
        impact=payload.impact,
        is_exception=payload.is_exception,
    )
    db.add(node)
    db.commit()
    db.refresh(node)

    background_tasks.add_task(process_node_embedding, node.id)
    return _to_note_out(node, chunk_count=0)


@router.get("", response_model=list[NoteOut])
def list_notes(
    is_exception: bool | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> list[NoteOut]:
    """List notes ordered by occurred_at descending."""
    settings = get_settings()
    stmt = select(Node).where(Node.type == "note")
    if is_exception is not None:
        stmt = stmt.where(Node.is_exception.is_(is_exception))
    stmt = stmt.order_by(Node.occurred_at.desc(), Node.created_at.desc()).limit(limit).offset(offset)

    nodes = db.scalars(stmt).all()
    chunk_counts = get_embedding_chunk_counts(db, settings.gemini_embedding_model)
    return [_to_note_out(node, chunk_counts.get(node.id, 0)) for node in nodes]


@router.get("/{note_id}", response_model=NoteDetailOut)
def get_note(note_id: UUID, db: Session = Depends(get_db)) -> NoteDetailOut:
    """Return full note text and its active (non-rejected) edges."""
    settings = get_settings()
    node = db.get(Node, note_id)
    if node is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found.")

    chunk_count = _get_node_chunk_count(db, node.id, settings.gemini_embedding_model)
    edges = db.scalars(
        select(Edge)
        .where(
            Edge.status != "rejected",
            or_(Edge.source_id == node.id, Edge.target_id == node.id),
        )
        .order_by(Edge.similarity.desc().nullslast(), Edge.created_at.desc())
    ).all()

    base_note = _to_note_out(node, chunk_count)
    return NoteDetailOut(
        **base_note.model_dump(),
        edges=serialize_edges(db, list(edges)),
    )


@router.patch("/{note_id}", response_model=NoteOut)
def update_note(
    note_id: UUID,
    payload: NoteUpdate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> NoteOut:
    """Edit note metadata or content while preserving accepted/rejected/manual edges."""
    settings = get_settings()
    node = db.get(Node, note_id)
    if node is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found.")

    fields = payload.model_fields_set
    if "title" in fields:
        node.title = payload.title
    if "occurred_at" in fields and payload.occurred_at is not None:
        node.occurred_at = payload.occurred_at
    if "occurred_precision" in fields and payload.occurred_precision is not None:
        node.occurred_precision = payload.occurred_precision
    if "impact" in fields:
        node.impact = payload.impact
    if "is_exception" in fields and payload.is_exception is not None:
        node.is_exception = payload.is_exception

    content_changed = (
        "content" in fields
        and payload.content is not None
        and payload.content != node.content
    )
    if content_changed and payload.content is not None:
        node.content = payload.content
        # Invalidate old embeddings and unreviewed suggested edges only; keep user decisions intact.
        db.execute(
            delete(NodeEmbedding).where(
                NodeEmbedding.node_id == node.id,
                NodeEmbedding.model == settings.gemini_embedding_model,
            )
        )
        db.execute(
            delete(Edge).where(
                Edge.origin == "ai_suggested",
                Edge.status == "suggested",
                or_(Edge.source_id == node.id, Edge.target_id == node.id),
            )
        )

    db.commit()
    db.refresh(node)

    if content_changed:
        background_tasks.add_task(process_node_embedding, node.id)
        return _to_note_out(node, chunk_count=0)

    chunk_count = _get_node_chunk_count(db, node.id, settings.gemini_embedding_model)
    return _to_note_out(node, chunk_count=chunk_count)


@router.delete("/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_note(note_id: UUID, db: Session = Depends(get_db)) -> Response:
    """Delete a note and cascade-remove its embeddings and connected edges."""
    node = db.get(Node, note_id)
    if node is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found.")
    db.delete(node)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
