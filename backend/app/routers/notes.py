from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import Node, NoteBundle
from app.schemas import NoteCreate, NoteDetailOut, NoteOut, NoteUpdate

router = APIRouter(prefix="/api/notes", tags=["notes"])


def get_note_bundle_counts(db: Session) -> dict[UUID, tuple[int, int]]:
    """Return mapping of note_id -> (0, bundle_count) for the hub architecture."""
    rows = db.execute(
        select(NoteBundle.note_id, func.count(NoteBundle.id)).group_by(NoteBundle.note_id)
    ).all()
    return {note_id: (0, int(count)) for note_id, count in rows}


def get_single_note_bundle_count(db: Session, note_id: UUID) -> tuple[int, int]:
    """Return (0, bundle_count) for one note."""
    cnt = db.scalar(
        select(func.count(NoteBundle.id)).where(NoteBundle.note_id == note_id)
    )
    return 0, int(cnt or 0)


def _to_note_out(node: Node, counts: tuple[int, int]) -> NoteOut:
    _, bundle_count = counts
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
        has_embedding=bundle_count > 0,
        embedding_chunk_count=bundle_count,
    )


@router.post("", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
def create_note(
    payload: NoteCreate,
    db: Session = Depends(get_db),
) -> NoteOut:
    """Persist the note as written so the user can add evidence bundles."""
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

    return _to_note_out(node, counts=(0, 0))


@router.get("", response_model=list[NoteOut])
def list_notes(
    is_exception: bool | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> list[NoteOut]:
    """List notes ordered by occurred_at descending."""
    stmt = select(Node).where(Node.type == "note")
    if is_exception is not None:
        stmt = stmt.where(Node.is_exception.is_(is_exception))
    stmt = stmt.order_by(Node.occurred_at.desc(), Node.created_at.desc()).limit(limit).offset(offset)

    nodes = db.scalars(stmt).all()
    bundle_counts = get_note_bundle_counts(db)
    return [_to_note_out(node, bundle_counts.get(node.id, (0, 0))) for node in nodes]


@router.get("/{note_id}", response_model=NoteDetailOut)
def get_note(note_id: UUID, db: Session = Depends(get_db)) -> NoteDetailOut:
    """Return full note metadata."""
    node = db.get(Node, note_id)
    if node is None or node.type != "note":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found.")

    counts = get_single_note_bundle_count(db, node.id)
    base_note = _to_note_out(node, counts)
    return NoteDetailOut(**base_note.model_dump())


@router.patch("/{note_id}", response_model=NoteOut)
def update_note(
    note_id: UUID,
    payload: NoteUpdate,
    db: Session = Depends(get_db),
) -> NoteOut:
    """Edit note metadata or content (DB triggers handle content_revision bumps)."""
    node = db.get(Node, note_id)
    if node is None or node.type != "note":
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

    if "content" in fields and payload.content is not None:
        node.content = payload.content

    db.commit()
    db.refresh(node)

    counts = get_single_note_bundle_count(db, node.id)
    return _to_note_out(node, counts=counts)


@router.delete("/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_note(note_id: UUID, db: Session = Depends(get_db)) -> Response:
    """Delete a note and cascade-remove its bundles and concept links."""
    node = db.get(Node, note_id)
    if node is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found.")
    db.delete(node)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
