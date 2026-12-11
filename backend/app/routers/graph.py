from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.db.base import get_db
from app.schemas import GraphFilterLogic, GraphResponse, GraphViewMode
from app.services.hub_graph import build_hub_graph

router = APIRouter(tags=["graph"])


@router.get("/api/graph", response_model=GraphResponse)
def get_graph(
    view_mode: GraphViewMode = Query(default="hubs"),
    dimension_ids: list[int] | None = Query(default=None),
    concept_ids: list[UUID] | None = Query(default=None),
    filter_logic: GraphFilterLogic = Query(default="or"),
    from_occurred: datetime | None = Query(default=None),
    to_occurred: datetime | None = Query(default=None),
    exception_only: bool = Query(default=False),
    hide_isolated: bool = Query(default=False),
    focus_node_id: str | None = Query(default=None),
    depth: int = Query(default=1, ge=1, le=2),
    db: Session = Depends(get_db),
) -> GraphResponse:
    """Return the note <-> concept bipartite hub graph."""
    _ = view_mode
    return build_hub_graph(
        db,
        concept_ids=set(concept_ids or []),
        dimension_ids=set(dimension_ids or []),
        filter_logic=filter_logic,
        from_occurred=from_occurred,
        to_occurred=to_occurred,
        exception_only=exception_only,
        hide_isolated=hide_isolated,
        focus_node_id=focus_node_id,
        depth=depth,
    )
