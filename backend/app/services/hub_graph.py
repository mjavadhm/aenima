from collections import defaultdict
from datetime import datetime
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from app.db.models import Concept, Dimension, Node, NoteBundle, NoteThreadLink
from app.schemas import EdgeSummaryOut, GraphMetaOut, GraphNodeOut, GraphResponse
from app.services.edge_presenter import serialize_note_graph_node
from app.services.graph_filters import _as_utc


def _concept_key(concept_id: UUID) -> str:
    return f"concept:{concept_id}"


def _focus_keys(edges: list[EdgeSummaryOut], key: str, depth: int) -> set[str]:
    neighbors: dict[str, set[str]] = defaultdict(set)
    for edge in edges:
        if edge.graph_source_id is not None and edge.graph_target_id is not None:
            neighbors[edge.graph_source_id].add(edge.graph_target_id)
            neighbors[edge.graph_target_id].add(edge.graph_source_id)
    seen = {key}
    frontier = {key}
    for _ in range(depth):
        frontier = {neighbor for item in frontier for neighbor in neighbors[item]} - seen
        seen.update(frontier)
    return seen


def build_hub_graph(
    db: Session,
    *,
    concept_ids: set[UUID],
    dimension_ids: set[int],
    filter_logic: str,
    from_occurred: datetime | None,
    to_occurred: datetime | None,
    exception_only: bool,
    hide_isolated: bool,
    focus_node_id: str | None,
    depth: int,
) -> GraphResponse:
    from_utc = _as_utc(from_occurred) if from_occurred is not None else None
    to_utc = _as_utc(to_occurred) if to_occurred is not None else None
    all_notes = db.scalars(
        select(Node).where(Node.type == "note").order_by(Node.occurred_at.desc(), Node.id)
    ).all()
    notes = {
        note.id: note for note in all_notes if
        (not exception_only or note.is_exception)
        and (from_utc is None or _as_utc(note.occurred_at) >= from_utc)
        and (to_utc is None or _as_utc(note.occurred_at) <= to_utc)
    }

    concepts: dict[UUID, tuple[Concept, Dimension | None]] = {}
    for concept, dimension in db.execute(
        select(Concept, Dimension).outerjoin(Dimension, Dimension.id == Concept.dimension_id)
        .order_by(Concept.name)
    ):
        active_matches = []
        if concept_ids:
            active_matches.append(concept.id in concept_ids)
        if dimension_ids:
            active_matches.append(concept.dimension_id in dimension_ids)
        if not active_matches or (any(active_matches) if filter_logic == "or" else all(active_matches)):
            concepts[concept.id] = (concept, dimension)

    edges = []
    rows = db.execute(
        select(NoteThreadLink, NoteBundle)
        .outerjoin(NoteBundle, and_(
            NoteBundle.note_id == NoteThreadLink.note_id, NoteBundle.id == NoteThreadLink.bundle_id,
        ))
        .order_by(NoteThreadLink.note_id, NoteThreadLink.concept_id)
    )
    for link, bundle in rows:
        if link.note_id not in notes or link.concept_id not in concepts:
            continue
        note = notes[link.note_id]
        concept, dimension = concepts[link.concept_id]
        revision = bundle.content_revision if bundle else link.content_revision
        stale = revision is not None and revision != note.content_revision
        spans = bundle.spans if bundle else link.spans
        edges.append(EdgeSummaryOut(
            id=uuid5(NAMESPACE_URL, f"aenima:{note.id}:{concept.id}"),
            source_id=note.id, target_id=concept.id,
            graph_source_id=str(note.id), graph_target_id=_concept_key(concept.id),
            origin="manual", status="accepted", concept_id=concept.id, concept_name=concept.name,
            dimension_id=concept.dimension_id,
            dimension_name=dimension.name if dimension else None,
            dimension_color=dimension.color if dimension else None,
            created_at=concept.created_at,
            evidence={"spans": [] if stale else spans or [], "needs_review": stale, "origin": link.origin},
        ))

    nodes = [serialize_note_graph_node(note, (0, 0)) for note in notes.values()]
    nodes.extend(
        GraphNodeOut(
            id=_concept_key(concept.id), concept_id=concept.id, type="concept", title=concept.name,
            label=concept.name, content=concept.description or "", is_exception=False,
            occurred_at=concept.created_at, occurred_precision="exact", created_at=concept.created_at,
            has_embedding=concept.desc_embedding is not None, embedding_chunk_count=0,
        )
        for concept, _ in concepts.values()
    )
    if hide_isolated or concept_ids or dimension_ids or exception_only or from_occurred or to_occurred:
        connected = {key for edge in edges for key in (edge.graph_source_id, edge.graph_target_id)}
        nodes = [node for node in nodes if node.id in connected or node.id == focus_node_id]
    if focus_node_id is not None:
        reachable = _focus_keys(edges, focus_node_id, depth)
        nodes = [node for node in nodes if node.id in reachable]
        edges = [
            edge for edge in edges if edge.graph_source_id in reachable and edge.graph_target_id in reachable
        ]
    return GraphResponse(
        nodes=nodes, edges=edges,
        meta=GraphMetaOut(
            total_nodes=len(all_notes), embedded_nodes=0, missing_embeddings=0,
            filtered_nodes=len(nodes), filtered_edges=len(edges),
        ),
    )
