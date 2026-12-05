from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.db.models import Concept, Dimension, Edge, Node
from app.schemas import TimelineGranularity, TimelineResponse
from app.services.timeline_service import build_timeline

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


@router.get("/timeline", response_model=TimelineResponse)
def get_timeline_dashboard(
    granularity: TimelineGranularity = Query(default="month"),
    from_occurred: datetime | None = Query(default=None),
    to_occurred: datetime | None = Query(default=None),
    dimension_id: int | None = Query(default=None),
    concept_id: UUID | None = Query(default=None),
    exception_only: bool = Query(default=False),
    db: Session = Depends(get_db),
) -> TimelineResponse:
    """Return Jalali month/week trends and exception markers strictly grouped by occurred_at."""
    nodes = db.scalars(
        select(Node).where(Node.type == "note").order_by(Node.occurred_at.asc())
    ).all()
    edges = db.scalars(select(Edge).where(Edge.status == "accepted")).all()
    dimensions = {d.id: d for d in db.scalars(select(Dimension)).all()}
    concepts = {c.id: c for c in db.scalars(select(Concept)).all()}

    return build_timeline(
        list(nodes),
        list(edges),
        dimensions,
        concepts,
        granularity=granularity,
        from_occurred=from_occurred,
        to_occurred=to_occurred,
        dimension_id=dimension_id,
        concept_id=concept_id,
        exception_only=exception_only,
    )
