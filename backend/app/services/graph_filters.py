from collections import defaultdict, deque
from collections.abc import Sequence
from datetime import datetime, timezone
from uuid import UUID

from app.db.models import Edge, Node
from app.services.discovery import canonical_pair


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def filter_by_time_window(
    nodes: Sequence[Node],
    edges: Sequence[Edge],
    from_occurred: datetime | None,
    to_occurred: datetime | None,
) -> tuple[list[Node], list[Edge]]:
    """Restrict nodes and induced edges to the occurred_at time interval."""
    if from_occurred is None and to_occurred is None:
        return list(nodes), list(edges)

    from_utc = _as_utc(from_occurred) if from_occurred is not None else None
    to_utc = _as_utc(to_occurred) if to_occurred is not None else None

    kept_nodes: list[Node] = []
    kept_ids: set[UUID] = set()
    for node in nodes:
        occ = _as_utc(node.occurred_at)
        if from_utc is not None and occ < from_utc:
            continue
        if to_utc is not None and occ > to_utc:
            continue
        kept_nodes.append(node)
        kept_ids.add(node.id)

    kept_edges = [
        edge for edge in edges if edge.source_id in kept_ids and edge.target_id in kept_ids
    ]
    return kept_nodes, kept_edges


def filter_edges_by_taxonomy(
    edges: Sequence[Edge],
    dimension_ids: set[int] | None,
    concept_ids: set[UUID] | None,
    filter_logic: str = "or",
) -> list[Edge]:
    """Filter edges by dimension and concept selections using union ('or') or pair intersection ('and')."""
    dims = dimension_ids or set()
    concepts = concept_ids or set()
    if not dims and not concepts:
        return list(edges)

    if filter_logic != "and":
        return [
            edge
            for edge in edges
            if (not dims or edge.dimension_id in dims)
            and (not concepts or edge.concept_id in concepts)
        ]

    # In cross-filter ('and') mode, a node pair must cover ALL requested dims and concepts
    # across its multi-layer edges.
    pair_edges: dict[tuple[UUID, UUID], list[Edge]] = defaultdict(list)
    pair_dims: dict[tuple[UUID, UUID], set[int]] = defaultdict(set)
    pair_concepts: dict[tuple[UUID, UUID], set[UUID]] = defaultdict(set)

    for edge in edges:
        pair = canonical_pair(edge.source_id, edge.target_id)
        if edge.dimension_id is not None:
            pair_dims[pair].add(edge.dimension_id)
        if edge.concept_id is not None:
            pair_concepts[pair].add(edge.concept_id)
        matches_dim = bool(dims and edge.dimension_id in dims)
        matches_concept = bool(concepts and edge.concept_id in concepts)
        if matches_dim or matches_concept:
            pair_edges[pair].append(edge)

    qualifying_edges: list[Edge] = []
    for pair, candidate_edges in pair_edges.items():
        if dims and not dims.issubset(pair_dims[pair]):
            continue
        if concepts and not concepts.issubset(pair_concepts[pair]):
            continue
        qualifying_edges.extend(candidate_edges)
    return qualifying_edges


def filter_exception_neighborhood(
    nodes: Sequence[Node],
    edges: Sequence[Edge],
) -> tuple[list[Node], list[Edge]]:
    """Retain exception nodes together with their directly connected neighbors."""
    node_ids = {node.id for node in nodes}
    exc_ids = {node.id for node in nodes if node.is_exception}
    if not exc_ids:
        return [], []

    kept_edges = [
        edge
        for edge in edges
        if edge.source_id in node_ids
        and edge.target_id in node_ids
        and (edge.source_id in exc_ids or edge.target_id in exc_ids)
    ]
    kept_node_ids = set(exc_ids)
    for edge in kept_edges:
        kept_node_ids.add(edge.source_id)
        kept_node_ids.add(edge.target_id)

    kept_nodes = [node for node in nodes if node.id in kept_node_ids]
    return kept_nodes, kept_edges


def extract_focus_subgraph(
    nodes: Sequence[Node],
    edges: Sequence[Edge],
    focus_node_id: UUID,
    depth: int = 1,
) -> tuple[list[Node], list[Edge]]:
    """Extract the 1-hop or 2-hop neighborhood around a focal node."""
    node_ids = {node.id for node in nodes}
    if focus_node_id not in node_ids:
        return [], []

    adjacency: dict[UUID, set[UUID]] = defaultdict(set)
    valid_edges: list[Edge] = []
    for edge in edges:
        if edge.source_id in node_ids and edge.target_id in node_ids:
            adjacency[edge.source_id].add(edge.target_id)
            adjacency[edge.target_id].add(edge.source_id)
            valid_edges.append(edge)

    distances: dict[UUID, int] = {focus_node_id: 0}
    queue: deque[UUID] = deque([focus_node_id])
    while queue:
        current = queue.popleft()
        cur_dist = distances[current]
        if cur_dist >= depth:
            continue
        for neighbor in adjacency.get(current, ()):
            if neighbor not in distances:
                distances[neighbor] = cur_dist + 1
                queue.append(neighbor)

    kept_nodes = [node for node in nodes if node.id in distances]
    kept_edges: list[Edge] = []
    for edge in valid_edges:
        d_src = distances.get(edge.source_id)
        d_dst = distances.get(edge.target_id)
        if d_src is None or d_dst is None:
            continue
        # At depth=1 keep only direct edges from focus; at depth=2 keep edges reaching <=1 hop.
        if min(d_src, d_dst) <= depth - 1:
            kept_edges.append(edge)

    return kept_nodes, kept_edges


def apply_graph_filters(
    nodes: Sequence[Node],
    edges: Sequence[Edge],
    *,
    dimension_ids: set[int] | None = None,
    concept_ids: set[UUID] | None = None,
    filter_logic: str = "or",
    from_occurred: datetime | None = None,
    to_occurred: datetime | None = None,
    exception_only: bool = False,
    hide_isolated: bool = False,
    focus_node_id: UUID | None = None,
    depth: int = 1,
) -> tuple[list[Node], list[Edge]]:
    """Apply all Slice 3 graph lenses and focus extraction in deterministic order."""
    cur_nodes, cur_edges = filter_by_time_window(nodes, edges, from_occurred, to_occurred)
    cur_edges = filter_edges_by_taxonomy(
        cur_edges,
        dimension_ids=dimension_ids,
        concept_ids=concept_ids,
        filter_logic=filter_logic,
    )

    if exception_only:
        cur_nodes, cur_edges = filter_exception_neighborhood(cur_nodes, cur_edges)

    if focus_node_id is not None:
        cur_nodes, cur_edges = extract_focus_subgraph(
            cur_nodes,
            cur_edges,
            focus_node_id=focus_node_id,
            depth=depth,
        )

    if hide_isolated:
        connected_ids = {edge.source_id for edge in cur_edges} | {
            edge.target_id for edge in cur_edges
        }
        if focus_node_id is not None:
            connected_ids.add(focus_node_id)
        cur_nodes = [node for node in cur_nodes if node.id in connected_ids]

    return cur_nodes, cur_edges
