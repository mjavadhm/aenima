from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from app.db.models import Concept, Dimension, Edge, Node
from app.schemas import (
    PrecisionType,
    TimelineBreakdownItem,
    TimelineBucketOut,
    TimelineConceptTrendOut,
    TimelineExceptionNoteOut,
    TimelineGranularity,
    TimelineResponse,
    TimelineSummaryOut,
)
from app.services.edge_presenter import build_text_label
from app.services.graph_filters import _as_utc
from app.services.jalali import get_jalali_period


def _build_excerpt(content: str, limit: int = 140) -> str:
    clean = " ".join(content.split())
    return clean if len(clean) <= limit else f"{clean[: limit - 1].rstrip()}…"


def build_timeline(
    nodes: Sequence[Node],
    edges: Sequence[Edge],
    dimensions_by_id: dict[int, Dimension],
    concepts_by_id: dict[UUID, Concept],
    *,
    granularity: TimelineGranularity = "month",
    from_occurred: datetime | None = None,
    to_occurred: datetime | None = None,
    dimension_id: int | None = None,
    concept_id: UUID | None = None,
    exception_only: bool = False,
) -> TimelineResponse:
    """Aggregate notes, exception moments, and accepted edges exclusively by occurred_at."""
    from_utc = _as_utc(from_occurred) if from_occurred is not None else None
    to_utc = _as_utc(to_occurred) if to_occurred is not None else None

    window_nodes: list[Node] = []
    for node in nodes:
        occ = _as_utc(node.occurred_at)
        if from_utc is not None and occ < from_utc:
            continue
        if to_utc is not None and occ > to_utc:
            continue
        window_nodes.append(node)

    window_node_map: dict[UUID, Node] = {node.id: node for node in window_nodes}

    # Only accepted edges contribute to emotional/conceptual pattern trends.
    accepted_edges: list[Edge] = []
    for edge in edges:
        if edge.status != "accepted":
            continue
        if edge.source_id not in window_node_map or edge.target_id not in window_node_map:
            continue
        if dimension_id is not None and edge.dimension_id != dimension_id:
            continue
        if concept_id is not None and edge.concept_id != concept_id:
            continue
        if exception_only and not (
            window_node_map[edge.source_id].is_exception
            or window_node_map[edge.target_id].is_exception
        ):
            continue
        accepted_edges.append(edge)

    has_taxonomy_filter = dimension_id is not None or concept_id is not None
    active_node_ids: set[UUID] = set()
    if has_taxonomy_filter:
        for edge in accepted_edges:
            active_node_ids.add(edge.source_id)
            active_node_ids.add(edge.target_id)
        filtered_nodes = [
            node
            for node in window_nodes
            if node.id in active_node_ids and (not exception_only or node.is_exception)
        ]
    elif exception_only:
        filtered_nodes = [node for node in window_nodes if node.is_exception]
    else:
        filtered_nodes = window_nodes

    period_meta = {}
    note_counts: dict[str, int] = defaultdict(int)
    exc_counts: dict[str, int] = defaultdict(int)
    edge_counts: dict[str, int] = defaultdict(int)
    dim_bucket_counts: dict[str, dict[int, int]] = defaultdict(lambda: defaultdict(int))
    concept_bucket_counts: dict[str, dict[UUID, int]] = defaultdict(lambda: defaultdict(int))

    for node in filtered_nodes:
        period = get_jalali_period(node.occurred_at, granularity)
        period_meta[period.key] = period
        note_counts[period.key] += 1
        if node.is_exception:
            exc_counts[period.key] += 1

    concept_totals: dict[UUID, int] = defaultdict(int)
    concept_exc_nodes: dict[UUID, set[UUID]] = defaultdict(set)
    node_concepts: dict[UUID, set[str]] = defaultdict(set)

    for edge in accepted_edges:
        src = window_node_map[edge.source_id]
        dst = window_node_map[edge.target_id]
        # Anchor each edge to the latest occurred_at of its pair to avoid double-counting.
        anchor_ts = max(_as_utc(src.occurred_at), _as_utc(dst.occurred_at))
        period = get_jalali_period(anchor_ts, granularity)
        period_meta[period.key] = period
        edge_counts[period.key] += 1

        if edge.dimension_id is not None:
            dim_bucket_counts[period.key][edge.dimension_id] += 1

        if edge.concept_id is not None:
            concept_bucket_counts[period.key][edge.concept_id] += 1
            concept_totals[edge.concept_id] += 1
            if src.is_exception:
                concept_exc_nodes[edge.concept_id].add(src.id)
            if dst.is_exception:
                concept_exc_nodes[edge.concept_id].add(dst.id)

            c_obj = concepts_by_id.get(edge.concept_id)
            if c_obj is not None:
                node_concepts[src.id].add(c_obj.name)
                node_concepts[dst.id].add(c_obj.name)

    sorted_periods = sorted(period_meta.values(), key=lambda p: p.sort_value)
    buckets: list[TimelineBucketOut] = []
    for period in sorted_periods:
        dims_list = [
            TimelineBreakdownItem(
                id=str(dim_id),
                name=dimensions_by_id[dim_id].name,
                color=dimensions_by_id[dim_id].color,
                count=cnt,
            )
            for dim_id, cnt in sorted(
                dim_bucket_counts[period.key].items(), key=lambda kv: kv[1], reverse=True
            )
            if dim_id in dimensions_by_id
        ]
        concepts_list = [
            TimelineBreakdownItem(
                id=str(cid),
                name=concepts_by_id[cid].name,
                color=(
                    dimensions_by_id[concepts_by_id[cid].dimension_id].color
                    if concepts_by_id[cid].dimension_id in dimensions_by_id
                    else None
                ),
                count=cnt,
            )
            for cid, cnt in sorted(
                concept_bucket_counts[period.key].items(), key=lambda kv: kv[1], reverse=True
            )
            if cid in concepts_by_id
        ]
        buckets.append(
            TimelineBucketOut(
                period_key=period.key,
                label=period.label,
                start_at=period.start_at,
                end_at=period.end_at,
                note_count=note_counts[period.key],
                exception_count=exc_counts[period.key],
                accepted_edge_count=edge_counts[period.key],
                dimensions=dims_list,
                concepts=concepts_list,
            )
        )

    top_concepts: list[TimelineConceptTrendOut] = []
    for cid, cnt in sorted(concept_totals.items(), key=lambda kv: kv[1], reverse=True):
        c_obj = concepts_by_id.get(cid)
        if c_obj is None:
            continue
        dim_obj = dimensions_by_id.get(c_obj.dimension_id) if c_obj.dimension_id is not None else None
        top_concepts.append(
            TimelineConceptTrendOut(
                id=c_obj.id,
                name=c_obj.name,
                dimension_id=c_obj.dimension_id,
                dimension_name=dim_obj.name if dim_obj else None,
                dimension_color=dim_obj.color if dim_obj else None,
                count=cnt,
                exception_count=len(concept_exc_nodes.get(cid, set())),
            )
        )

    exc_note_items = sorted(
        (node for node in filtered_nodes if node.is_exception),
        key=lambda n: (_as_utc(n.occurred_at), _as_utc(n.created_at)),
        reverse=True,
    )
    exception_notes = [
        TimelineExceptionNoteOut(
            id=node.id,
            title=node.title,
            label=build_text_label(node.title, node.content),
            excerpt=_build_excerpt(node.content),
            occurred_at=node.occurred_at,
            occurred_precision=node.occurred_precision,  # type: ignore[arg-type]
            impact=node.impact,
            concept_names=sorted(node_concepts.get(node.id, set())),
        )
        for node in exc_note_items
    ]

    summary = TimelineSummaryOut(
        total_notes=len(filtered_nodes),
        exception_notes=len(exception_notes),
        accepted_edges=len(accepted_edges),
        active_concepts=len(top_concepts),
        granularity=granularity,
    )

    return TimelineResponse(
        summary=summary,
        buckets=buckets,
        top_concepts=top_concepts,
        exception_notes=exception_notes,
    )
