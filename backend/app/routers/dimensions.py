from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import Concept, Dimension, NoteThreadLink
from app.schemas import DimensionCreate, DimensionOut, DimensionUpdate

router = APIRouter(prefix="/api/dimensions", tags=["dimensions"])


def _get_dimension_edge_counts(db: Session) -> dict[int, int]:
    rows = db.execute(
        select(Concept.dimension_id, func.count(NoteThreadLink.note_id))
        .select_from(NoteThreadLink)
        .join(Concept, Concept.id == NoteThreadLink.concept_id)
        .where(Concept.dimension_id.is_not(None))
        .group_by(Concept.dimension_id)
    ).all()
    return {int(dim_id): int(count) for dim_id, count in rows if dim_id is not None}


def _to_dimension_out(dim: Dimension, edge_count: int) -> DimensionOut:
    return DimensionOut(
        id=dim.id,
        name=dim.name,
        color=dim.color,
        description=dim.description,
        sort_order=dim.sort_order,
        edge_count=edge_count,
        created_at=dim.created_at,
    )


@router.get("", response_model=list[DimensionOut])
def list_dimensions(db: Session = Depends(get_db)) -> list[DimensionOut]:
    """List all connection dimensions ordered by sort_order."""
    dims = db.scalars(select(Dimension).order_by(Dimension.sort_order.asc(), Dimension.id.asc())).all()
    counts = _get_dimension_edge_counts(db)
    return [_to_dimension_out(dim, counts.get(dim.id, 0)) for dim in dims]


@router.post("", response_model=DimensionOut, status_code=status.HTTP_201_CREATED)
def create_dimension(payload: DimensionCreate, db: Session = Depends(get_db)) -> DimensionOut:
    """Create a new user-defined connection dimension."""
    existing = db.scalar(select(Dimension).where(Dimension.name == payload.name))
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A dimension with this name already exists.",
        )

    max_order = db.scalar(select(func.max(Dimension.sort_order))) or 0
    dim = Dimension(
        name=payload.name,
        color=payload.color,
        description=payload.description,
        sort_order=int(max_order) + 1,
    )
    db.add(dim)
    db.commit()
    db.refresh(dim)
    return _to_dimension_out(dim, edge_count=0)


@router.patch("/{dimension_id}", response_model=DimensionOut)
def update_dimension(
    dimension_id: int,
    payload: DimensionUpdate,
    db: Session = Depends(get_db),
) -> DimensionOut:
    """Update a dimension's name, color, description, or sort order."""
    dim = db.get(Dimension, dimension_id)
    if dim is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dimension not found.")

    fields = payload.model_fields_set
    if "name" in fields and payload.name is not None and payload.name != dim.name:
        conflict = db.scalar(select(Dimension).where(Dimension.name == payload.name))
        if conflict is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A dimension with this name already exists.",
            )
        dim.name = payload.name
    if "color" in fields and payload.color is not None:
        dim.color = payload.color
    if "description" in fields:
        dim.description = payload.description
    if "sort_order" in fields and payload.sort_order is not None:
        dim.sort_order = payload.sort_order

    db.commit()
    db.refresh(dim)
    counts = _get_dimension_edge_counts(db)
    return _to_dimension_out(dim, counts.get(dim.id, 0))


@router.delete("/{dimension_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_dimension(dimension_id: int, db: Session = Depends(get_db)) -> Response:
    """Delete a dimension; connected edges retain their link with dimension_id set to NULL."""
    dim = db.get(Dimension, dimension_id)
    if dim is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dimension not found.")
    db.delete(dim)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
