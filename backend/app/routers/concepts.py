from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import Concept, Dimension, Edge, Node
from app.schemas import (
    ConceptCreate,
    ConceptDetailOut,
    ConceptEdgeDetailOut,
    ConceptEdgeNodeBrief,
    ConceptMergeOut,
    ConceptMergeRequest,
    ConceptOut,
    ConceptSplitOut,
    ConceptSplitRequest,
    ConceptUpdate,
    PrecisionType,
)
from app.services.edge_presenter import build_text_label, resolve_dimension_id, serialize_edges
from app.services.thread_links import merge_thread_links

router = APIRouter(prefix="/api/concepts", tags=["concepts"])


def _get_concept_edge_counts(db: Session) -> dict[UUID, int]:
    rows = db.execute(
        select(Edge.concept_id, func.count(Edge.id))
        .where(Edge.status == "accepted", Edge.concept_id.is_not(None))
        .group_by(Edge.concept_id)
    ).all()
    return {concept_id: int(count) for concept_id, count in rows if concept_id is not None}


def _get_single_concept_edge_count(db: Session, concept_id: UUID) -> int:
    cnt = db.scalar(
        select(func.count(Edge.id)).where(
            Edge.status == "accepted",
            Edge.concept_id == concept_id,
        )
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
    counts = _get_concept_edge_counts(db)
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
    """Return concept metadata, connected accepted edges, and related exception nodes."""
    concept = db.get(Concept, concept_id)
    if concept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Concept not found.")

    dim = db.get(Dimension, concept.dimension_id) if concept.dimension_id is not None else None
    concept_edges = db.scalars(
        select(Edge)
        .where(Edge.concept_id == concept.id, Edge.status == "accepted")
        .order_by(Edge.created_at.desc())
    ).all()

    node_ids: set[UUID] = set()
    for edge in concept_edges:
        node_ids.add(edge.source_id)
        node_ids.add(edge.target_id)

    nodes_by_id: dict[UUID, Node] = {}
    if node_ids:
        node_rows = db.scalars(select(Node).where(Node.id.in_(node_ids))).all()
        nodes_by_id = {n.id: n for n in node_rows}

    serialized_edges = serialize_edges(db, list(concept_edges))
    edge_details: list[ConceptEdgeDetailOut] = []
    exception_map: dict[UUID, Node] = {}

    for edge_out in serialized_edges:
        src = nodes_by_id.get(edge_out.source_id)
        dst = nodes_by_id.get(edge_out.target_id)
        if src is None or dst is None:
            continue
        edge_details.append(
            ConceptEdgeDetailOut(
                edge=edge_out,
                source=_to_node_brief(src),
                target=_to_node_brief(dst),
            )
        )
        if src.is_exception:
            exception_map[src.id] = src
        if dst.is_exception:
            exception_map[dst.id] = dst

    exception_nodes = [
        _to_node_brief(node)
        for node in sorted(exception_map.values(), key=lambda n: n.occurred_at, reverse=True)
    ]

    return ConceptDetailOut(
        concept=_to_concept_out(concept, len(edge_details)),
        dimension_name=dim.name if dim else None,
        dimension_color=dim.color if dim else None,
        edges=edge_details,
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
    return _to_concept_out(concept, _get_single_concept_edge_count(db, concept.id))


@router.delete("/{concept_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_concept(concept_id: UUID, db: Session = Depends(get_db)) -> Response:
    """Delete a concept while leaving previously annotated edges intact with concept_id=NULL."""
    concept = db.get(Concept, concept_id)
    if concept is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Concept not found.")

    db.execute(update(Edge).where(Edge.concept_id == concept.id).values(concept_id=None))
    db.delete(concept)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/merge", response_model=ConceptMergeOut)
def merge_concepts(payload: ConceptMergeRequest, db: Session = Depends(get_db)) -> ConceptMergeOut:
    """Move edges and note links to the target, then delete the source."""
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

    edges_to_move = db.scalars(
        select(Edge).where(Edge.concept_id == source.id)
    ).all()
    for edge in edges_to_move:
        edge.concept_id = target.id

    merge_thread_links(db, source.id, target.id)
    if target.centroid_embedding is not None:
        target.centroid_embedding = None

    db.delete(source)
    db.commit()
    db.refresh(target)
    return ConceptMergeOut(
        target=_to_concept_out(target, _get_single_concept_edge_count(db, target.id)),
        moved_edges=len(edges_to_move),
        deleted_concept_id=payload.source_concept_id,
    )


@router.post("/split", response_model=ConceptSplitOut)
def split_concept(payload: ConceptSplitRequest, db: Session = Depends(get_db)) -> ConceptSplitOut:
    """Move selected edges from source_concept_id to a new or existing concept atomically."""
    source = db.get(Concept, payload.source_concept_id)
    if source is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source concept not found.")

    if payload.target_concept_id is None and not payload.new_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide either target_concept_id or new_name.",
        )

    selected_edges = db.scalars(
        select(Edge).where(
            Edge.concept_id == source.id,
            Edge.id.in_(payload.edge_ids),
        )
    ).all()
    if not selected_edges:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="None of the selected edges belong to the source concept.",
        )

    if payload.target_concept_id is not None:
        if payload.target_concept_id == source.id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Target concept must differ from source concept.",
            )
        target = db.get(Concept, payload.target_concept_id)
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

    for edge in selected_edges:
        edge.concept_id = target.id

    db.commit()
    db.refresh(source)
    db.refresh(target)
    return ConceptSplitOut(
        source=_to_concept_out(source, _get_single_concept_edge_count(db, source.id)),
        target=_to_concept_out(target, _get_single_concept_edge_count(db, target.id)),
        moved_edges=len(selected_edges),
    )
