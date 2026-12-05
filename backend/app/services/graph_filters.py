from collections import defaultdict, deque
from collections.abc import Sequence
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from app.db.models import Edge


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _node_key(node: Any) -> str:
    custom = getattr(node, "graph_key", None)
    return str(custom) if custom is not None else str(node.id)


def _edge_endpoints(edge: Edge, chunk_view: bool = False) -> tuple[str, str] | None:
    if chunk_view:
        if edge.source_chunk_id is None or edge.target_chunk_id is None:
            return None
        return (f"chunk:{edge.source_chunk_id}", f"chunk:{edge.target_chunk_id}")
    return (str(edge.source_id), str(edge.target_id))


def _canonical_str_pair(a: str, b: str) -> tuple[str, str]:
    return (a, b) if a < b else (b, a)


def filter_by_time_window(
    nodes: Sequence[Any],
    edges: Sequence[Edge],
    from_occurred: datetime | None,
    to_occurred: datetime | None,
    *,
    chunk_view: bool = False,
) -> tuple[list[Any], list[Edge]]:
    """Restrict nodes (or chunk items) and induced edges to the occurred_at time interval."""
    if from_occurred is None and to_occurred is None:
        return list(nodes), list(edges)

    from_utc = _as_utc(from_occurred) if from_occurred is not None else None
    to_utc = _as_utc(to_occurred) if to_occurred is not None else None

    kept_nodes: list[Any] = []
    kept_keys: set[str] = set()
    for node in nodes:
        occ = _as_utc(node.occurred_at)
        if from_utc is not None and occ < from_utc:
            continue
        if to_utc is not None and occ > to_utc:
            continue
        kept_nodes.append(node)
        kept_keys.add(_node_key(node))

    kept_edges: list[Edge] = []
    for edge in edges:
        pair = _edge_endpoints(edge, chunk_view=chunk_view)
        if pair and pair[0] in kept_keys and pair[1] in kept_keys:
            kept_edges.append(edge)
    return kept_nodes, kept_edges


def filter_edges_by_taxonomy(
    edges: Sequence[Edge],
    dimension_ids: set[int] | None,
    concept_ids: set[UUID] | None,
    filter_logic: str = "or",
    *,
    chunk_view: bool = False,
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

    # Cross-filter ('and'): node/chunk pair must cover ALL requested dims and concepts
    pair_edges: dict[tuple[str, str], list[Edge]] = defaultdict(list)
    pair_dims: dict[tuple[str, str], set[int]] = defaultdict(set)
    pair_concepts: dict[tuple[str, str], set[UUID]] = defaultdict(set)

    for edge in edges:
        ep = _edge_endpoints(edge, chunk_view=chunk_view)
        if ep is None:
            continue
        pair = _canonical_str_pair(ep[0], ep[1])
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
    nodes: Sequence[Any],
    edges: Sequence[Edge],
    *,
    chunk_view: bool = False,
) -> tuple[list[Any], list[Edge]]:
    """Retain exception nodes/chunks together with their directly connected neighbors."""
    node_keys = {_node_key(node) for node in nodes}
    exc_keys = {_node_key(node) for node in nodes if node.is_exception}
    if not exc_keys:
        return [], []

    kept_edges: list[Edge] = []
    kept_keys = set(exc_keys)
    for edge in edges:
        ep = _edge_endpoints(edge, chunk_view=chunk_view)
        if ep is None:
            continue
        if ep[0] in node_keys and ep[1] in node_keys and (ep[0] in exc_keys or ep[1] in exc_keys):
            kept_edges.append(edge)
            kept_keys.add(ep[0])
            kept_keys.add(ep[1])

    kept_nodes = [node for node in nodes if _node_key(node) in kept_keys]
    return kept_nodes, kept_edges


def extract_focus_subgraph(
    nodes: Sequence[Any],
    edges: Sequence[Edge],
    focus_node_id: UUID | str,
    depth: int = 1,
    *,
    chunk_view: bool = False,
) -> tuple[list[Any], list[Edge]]:
    """Extract the 1-hop or 2-hop neighborhood around a focal note or chunk."""
    focus_key = str(focus_node_id)
    node_keys = {_node_key(node) for node in nodes}
    if focus_key not in node_keys:
        return [], []

    adjacency: dict[str, set[str]] = defaultdict(set)
    valid_edges: list[tuple[Edge, str, str]] = []
    for edge in edges:
        ep = _edge_endpoints(edge, chunk_view=chunk_view)
        if ep and ep[0] in node_keys and ep[1] in node_keys:
            adjacency[ep[0]].add(ep[1])
            adjacency[ep[1]].add(ep[0])
            valid_edges.append((edge, ep[0], ep[1]))

    distances: dict[str, int] = {focus_key: 0}
    queue: deque[str] = deque([focus_key])
    while queue:
        current = queue.popleft()
        cur_dist = distances[current]
        if cur_dist >= depth:
            continue
        for neighbor in adjacency.get(current, ()):
            if neighbor not in distances:
                distances[neighbor] = cur_dist + 1
                queue.append(neighbor)

    kept_nodes = [node for node in nodes if _node_key(node) in distances]
    kept_edges: list[Edge] = []
    for edge, src, dst in valid_edges:
        d_src = distances.get(src)
        d_dst = distances.get(dst)
        if d_src is None or d_dst is None:
            continue
        if min(d_src, d_dst) <= depth - 1:
            kept_edges.append(edge)

    return kept_nodes, kept_edges


def apply_graph_filters(
    nodes: Sequence[Any],
    edges: Sequence[Edge],
    *,
    dimension_ids: set[int] | None = None,
    concept_ids: set[UUID] | None = None,
    filter_logic: str = "or",
    from_occurred: datetime | None = None,
    to_occurred: datetime | None = None,
    exception_only: bool = False,
    hide_isolated: bool = False,
    focus_node_id: UUID | str | None = None,
    depth: int = 1,
    chunk_view: bool = False,
) -> tuple[list[Any], list[Edge]]:
    """Apply all Slice 3 graph lenses and focus extraction across Notes or Chunks views."""
    cur_nodes, cur_edges = filter_by_time_window(
        nodes, edges, from_occurred, to_occurred, chunk_view=chunk_view
    )
    cur_edges = filter_edges_by_taxonomy(
        cur_edges,
        dimension_ids=dimension_ids,
        concept_ids=concept_ids,
        filter_logic=filter_logic,
        chunk_view=chunk_view,
    )

    if exception_only:
        cur_nodes, cur_edges = filter_exception_neighborhood(
            cur_nodes, cur_edges, chunk_view=chunk_view
        )

    if focus_node_id is not None:
        cur_nodes, cur_edges = extract_focus_subgraph(
            cur_nodes,
            cur_edges,
            focus_node_id=focus_node_id,
            depth=depth,
            chunk_view=chunk_view,
        )

    if hide_isolated:
        connected_keys: set[str] = set()
        for edge in cur_edges:
            ep = _edge_endpoints(edge, chunk_view=chunk_view)
            if ep:
                connected_keys.add(ep[0])
                connected_keys.add(ep[1])
        if focus_node_id is not None:
            connected_keys.add(str(focus_node_id))
        cur_nodes = [node for node in cur_nodes if _node_key(node) in connected_keys]

    return cur_nodes, cur_edges
