from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from app.db.models import Concept, Dimension, Node, NoteThreadLink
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
from app.services.jalali import as_utc, get_jalali_period
from app.services.note_presenter import build_text_label


def _build_excerpt(content: str, limit: int = 140) -> str:
    clean = " ".join(content.split())
    return clean if len(clean) <= limit else f"{clean[: limit - 1].rstrip()}…"


def build_timeline(
    nodes: Sequence[Node],
    links: Sequence[NoteThreadLink],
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
    """Aggregate notes, exception moments, and note-thread concept links by occurred_at."""
    from_utc = as_utc(from_occurred) if from_occurred is not None else None
    to_utc = as_utc(to_occurred) if to_occurred is not None else None

    window_nodes: list[Node] = []
    for node in nodes:
        occ = as_utc(node.occurred_at)
        if from_utc is not None and occ < from_utc:
            continue
        if to_utc is not None and occ > to_utc:
            continue
        window_nodes.append(node)

    window_node_map: dict[UUID, Node] = {node.id: node for node in window_nodes}

    active_links: list[NoteThreadLink] = []
    for link in links:
        note = window_node_map.get(link.note_id)
        if note is None:
            continue
        concept = concepts_by_id.get(link.concept_id)
        if concept is None:
            continue
        if dimension_id is not None and concept.dimension_id != dimension_id:
            continue
        if concept_id is not None and link.concept_id != concept_id:
            continue
        if exception_only and not note.is_exception:
            continue
        active_links.append(link)

    has_taxonomy_filter = dimension_id is not None or concept_id is not None
    if has_taxonomy_filter:
        active_node_ids = {link.note_id for link in active_links}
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
    link_counts: dict[str, int] = defaultdict(int)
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

    for link in active_links:
        note = window_node_map[link.note_id]
        concept = concepts_by_id[link.concept_id]
        period = get_jalali_period(note.occurred_at, granularity)
        period_meta[period.key] = period
        link_counts[period.key] += 1

        if concept.dimension_id is not None:
            dim_bucket_counts[period.key][concept.dimension_id] += 1

        concept_bucket_counts[period.key][concept.id] += 1
        concept_totals[concept.id] += 1
        if note.is_exception:
            concept_exc_nodes[concept.id].add(note.id)
        node_concepts[note.id].add(concept.name)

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
                accepted_edge_count=link_counts[period.key],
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
        key=lambda n: (as_utc(n.occurred_at), as_utc(n.created_at)),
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
        accepted_edges=len(active_links),
        active_concepts=len(top_concepts),
        granularity=granularity,
    )

    return TimelineResponse(
        summary=summary,
        buckets=buckets,
        top_concepts=top_concepts,
        exception_notes=exception_notes,
    )
