from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import Concept, Dimension, Node, NoteBundle, NoteThreadLink
from app.schemas import (
    ConceptCreate,
    ConceptDetailOut,
    ConceptEdgeNodeBrief,
    ConceptMergeOut,
    ConceptMergeRequest,
    ConceptNoteLinkOut,
    ConceptOut,
    ConceptSplitOut,
    ConceptSplitRequest,
    ConceptUpdate,
)
from app.services.note_presenter import build_text_label, resolve_dimension_id
from app.services.thread_links import merge_thread_links, refresh_centroid

router = APIRouter(prefix="/api/concepts", tags=["concepts"])


def _get_concept_link_counts(db: Session) -> dict[UUID, int]:
    rows = db.execute(
        select(NoteThreadLink.concept_id, func.count(NoteThreadLink.note_id)).group_by(
            NoteThreadLink.concept_id
        )
    ).all()
    return {concept_id: int(count) for concept_id, count in rows if concept_id is not None}


def _get_single_concept_link_count(db: Session, concept_id: UUID) -> int:
    cnt = db.scalar(
        select(func.count(NoteThreadLink.note_id)).where(NoteThreadLink.concept_id == concept_id)
    )
    return int(cnt or 0)


def _to_concept_out(concept: Concept, edge_count: int) -> ConceptOut:
    return ConceptOut(
        id=concept.id,
        name=concept.name,
        dimension_id=concept.dimension_id,
        description=concept.description,
        edge_count=edge_count,
        created_at=concept.created_at,
        updated_at=concept.updated_at,
    )


def _to_node_brief(node: Node) -> ConceptEdgeNodeBrief:
    return ConceptEdgeNodeBrief(
        id=node.id,
        title=node.title,
        label=build_text_label(node.title, node.content),
        occurred_at=node.occurred_at,
        occurred_precision=node.occurred_precision,  # type: ignore[arg-type]
        is_exception=node.is_exception,
    )


@router.get("", response_model=list[ConceptOut])
def list_concepts(db: Session = Depends(get_db)) -> list[ConceptOut]:
    """List personal concepts ordered alphabetically."""
    concepts = db.scalars(select(Concept).order_by(Concept.name.asc())).all()
    counts = _get_concept_link_counts(db)
    return [_to_concept_out(concept, counts.get(concept.id, 0)) for concept in concepts]


@router.post("", response_model=ConceptOut, status_code=status.HTTP_201_CREATED)
def create_concept(payload: ConceptCreate, db: Session = Depends(get_db)) -> ConceptOut:
    """Create a new named concept."""
    existing = db.scalar(select(Concept).where(Concept.name == payload.name))
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A concept with this name already exists.",
        )

    dim_id = resolve_dimension_id(db, payload.dimension_id)
    concept = Concept(
        name=payload.name,
        dimension_id=dim_id,
        description=payload.description,
    )
    db.add(concept)
    db.commit()
    db.refresh(concept)
    return _to_concept_out(concept, edge_count=0)


@router.get("/{concept_id}", response_model=ConceptDetailOut)
def get_concept_detail(concept_id: UUID, db: Session = Depends(get_db)) -> ConceptDetailOut:
    """Return concept metadata, attached note links with bundle spans, and exception notes."""
    concept = db.get(Concept, concept_id)
    if concept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Concept not found.")

    dim = db.get(Dimension, concept.dimension_id) if concept.dimension_id is not None else None
    rows = db.execute(
        select(NoteThreadLink, Node, NoteBundle)
        .join(Node, Node.id == NoteThreadLink.note_id)
        .outerjoin(
            NoteBundle,
            and_(
                NoteBundle.note_id == NoteThreadLink.note_id,
                NoteBundle.id == NoteThreadLink.bundle_id,
            ),
        )
        .where(NoteThreadLink.concept_id == concept.id, Node.type == "note")
        .order_by(Node.occurred_at.desc(), Node.created_at.desc())
    ).all()

    links: list[ConceptNoteLinkOut] = []
    exception_nodes: list[ConceptEdgeNodeBrief] = []
    for link, node, bundle in rows:
        revision = bundle.content_revision if bundle else link.content_revision
        needs_review = revision is not None and revision != node.content_revision
        spans = [] if needs_review else ((bundle.spans if bundle else link.spans) or [])
        excerpt = bundle.assembled_text if bundle and not needs_review else None
        brief = _to_node_brief(node)
        links.append(
            ConceptNoteLinkOut(
                note=brief,
                bundle_id=link.bundle_id,
                spans=spans,
                origin=link.origin,
                needs_review=needs_review,
                excerpt=excerpt,
            )
        )
        if node.is_exception:
            exception_nodes.append(brief)

    return ConceptDetailOut(
        concept=_to_concept_out(concept, len(links)),
        dimension_name=dim.name if dim else None,
        dimension_color=dim.color if dim else None,
        links=links,
        exception_nodes=exception_nodes,
    )


@router.patch("/{concept_id}", response_model=ConceptOut)
def update_concept(
    concept_id: UUID,
    payload: ConceptUpdate,
    db: Session = Depends(get_db),
) -> ConceptOut:
    """Rename or update a concept's default dimension or description."""
    concept = db.get(Concept, concept_id)
    if concept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Concept not found.")

    fields = payload.model_fields_set
    if payload.name is not None and payload.name != concept.name:
        conflict = db.scalar(
            select(Concept).where(Concept.name == payload.name, Concept.id != concept.id)
        )
        if conflict is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A concept with this name already exists.",
            )
        concept.name = payload.name

    if payload.clear_dimension:
        concept.dimension_id = None
    elif "dimension_id" in fields:
        concept.dimension_id = resolve_dimension_id(db, payload.dimension_id)

    if "description" in fields:
        concept.description = payload.description

    db.commit()
    db.refresh(concept)
    return _to_concept_out(concept, _get_single_concept_link_count(db, concept.id))


@router.delete("/{concept_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_concept(concept_id: UUID, db: Session = Depends(get_db)) -> Response:
    """Delete a concept and cascade-remove its thread links."""
    concept = db.get(Concept, concept_id)
    if concept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Concept not found.")

    db.delete(concept)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/merge", response_model=ConceptMergeOut)
def merge_concepts(payload: ConceptMergeRequest, db: Session = Depends(get_db)) -> ConceptMergeOut:
    """Move note links to the target concept, refresh its centroid, and delete the source."""
    if payload.source_concept_id == payload.target_concept_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Source and target concepts must be different.",
        )

    concepts = db.scalars(
        select(Concept)
        .where(Concept.id.in_((payload.source_concept_id, payload.target_concept_id)))
        .order_by(Concept.id)
        .with_for_update()
    ).all()
    by_id = {concept.id: concept for concept in concepts}
    source = by_id.get(payload.source_concept_id)
    target = by_id.get(payload.target_concept_id)
    if source is None or target is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Source or target concept was not found.",
        )

    moved_count = merge_thread_links(db, source.id, target.id)
    refresh_centroid(db, target)

    db.delete(source)
    db.commit()
    db.refresh(target)
    return ConceptMergeOut(
        target=_to_concept_out(target, _get_single_concept_link_count(db, target.id)),
        moved_edges=moved_count,
        deleted_concept_id=payload.source_concept_id,
    )


@router.post("/split", response_model=ConceptSplitOut)
def split_concept(payload: ConceptSplitRequest, db: Session = Depends(get_db)) -> ConceptSplitOut:
    """Move selected note links from source_concept_id to a new or existing concept atomically."""
    source = db.get(Concept, payload.source_concept_id, with_for_update=True)
    if source is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source concept not found.")

    if payload.target_concept_id is None and not payload.new_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide either target_concept_id or new_name.",
        )

    selected_note_ids = list(dict.fromkeys(payload.note_ids))

    if payload.target_concept_id is not None:
        if payload.target_concept_id == source.id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Target concept must differ from source concept.",
            )
        target = db.get(Concept, payload.target_concept_id, with_for_update=True)
        if target is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Target concept not found.",
            )
    else:
        assert payload.new_name is not None
        conflict = db.scalar(select(Concept).where(Concept.name == payload.new_name))
        if conflict is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A concept with this name already exists.",
            )
        dim_id = (
            resolve_dimension_id(db, payload.dimension_id)
            if payload.dimension_id is not None
            else source.dimension_id
        )
        target = Concept(
            name=payload.new_name,
            dimension_id=dim_id,
            description=payload.description,
        )
        db.add(target)
        db.flush()

    moved_count = merge_thread_links(
        db,
        source.id,
        target.id,
        note_ids=selected_note_ids,
        delete_unmoved=True,
    )
    if moved_count == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="None of the selected notes belong to the source concept.",
        )

    refresh_centroid(db, source)
    refresh_centroid(db, target)

    db.commit()
    db.refresh(source)
    db.refresh(target)
    return ConceptSplitOut(
        source=_to_concept_out(source, _get_single_concept_link_count(db, source.id)),
        target=_to_concept_out(target, _get_single_concept_link_count(db, target.id)),
        moved_edges=moved_count,
    )
