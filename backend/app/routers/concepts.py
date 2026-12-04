from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import Concept, Edge
from app.schemas import ConceptCreate, ConceptOut
from app.services.edge_presenter import resolve_dimension_id

router = APIRouter(prefix="/api/concepts", tags=["concepts"])


def _get_concept_edge_counts(db: Session) -> dict:
    rows = db.execute(
        select(Edge.concept_id, func.count(Edge.id))
        .where(Edge.status == "accepted", Edge.concept_id.is_not(None))
        .group_by(Edge.concept_id)
    ).all()
    return {concept_id: int(count) for concept_id, count in rows if concept_id is not None}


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
