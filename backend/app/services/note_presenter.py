from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.db.models import Dimension, Node
from app.schemas import GraphNodeOut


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


def serialize_note_graph_node(
    node: Node,
    counts: tuple[int, int] = (0, 0),
) -> GraphNodeOut:
    """Serialize a full note node for Graph and Search views."""
    whole_count, bundle_count = counts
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
        has_embedding=bundle_count > 0 or whole_count > 0,
        embedding_chunk_count=bundle_count,
        created_at=node.created_at,
    )


def resolve_dimension_id(db: Session, dimension_id: int | None) -> int | None:
    """Validate that an optional dimension ID exists."""
    if dimension_id is None:
        return None
    dim = db.get(Dimension, dimension_id)
    if dim is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Dimension not found.",
        )
    return dim.id
