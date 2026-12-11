import type { GraphEdge, GraphFilterState, GraphResponse, ThreadWitness } from "../types";
import { CONSTELLATION_PALETTE } from "./graphPhysics";

function witness(edge: GraphEdge): ThreadWitness {
  return { spans: edge.evidence.spans ?? [], needsReview: edge.evidence.needs_review ?? false };
}

function stableConceptColor(conceptId: string, dimensionColor: string | null): string {
  if (dimensionColor) return dimensionColor;
  let hash = 2166136261;
  for (let i = 0; i < conceptId.length; i += 1) {
    hash ^= conceptId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return CONSTELLATION_PALETTE[(hash >>> 0) % CONSTELLATION_PALETTE.length];
}

export function projectSharedGraph(
  graph: GraphResponse,
  { hideIsolated, focusNodeId, focusDepth }: Pick<GraphFilterState, "hideIsolated" | "focusNodeId" | "focusDepth">
): GraphResponse {
  const notes = graph.nodes.filter((node) => node.type === "note");
  const noteIds = new Set(notes.map((node) => node.id));
  const hubIds = new Set(graph.nodes.filter((node) => node.type === "concept").map((node) => node.concept_id));
  const memberships = new Map<string, Map<string, GraphEdge>>();
  for (const link of graph.edges) {
    if (link.status !== "accepted" || !link.concept_id || !hubIds.has(link.concept_id)
      || !link.graph_target_id?.startsWith("concept:") || !noteIds.has(link.source_id)) continue;
    const members = memberships.get(link.concept_id) ?? new Map<string, GraphEdge>();
    members.set(link.source_id, link);
    memberships.set(link.concept_id, members);
  }

  const edges: GraphEdge[] = [];
  const sharedMemberships = [...memberships].filter(([, links]) => links.size >= 2)
    .sort(([left], [right]) => left.localeCompare(right));
  for (const [conceptId, links] of sharedMemberships) {
    const members = [...links.values()].sort(
      (left, right) => left.source_id.localeCompare(right.source_id),
    );
    const dimColor = members.find((item) => item.dimension_color)?.dimension_color ?? null;
    const color = stableConceptColor(conceptId, dimColor);
    for (const [index, left] of members.entries()) {
      for (let next = index + 1; next < members.length; next += 1) {
        const right = members[next];
        const shared = { source: witness(left), target: witness(right) };
        edges.push({
          ...left,
          id: `shared:${conceptId}:${left.source_id}:${right.source_id}`,
          target_id: right.source_id,
          graph_source_id: left.source_id,
          graph_target_id: right.source_id,
          display_color: color,
          evidence: { shared, needs_review: shared.source.needsReview || shared.target.needsReview },
        });
      }
    }
  }

  const neighbors = new Map<string, Set<string>>();
  for (const edge of edges) {
    for (const [from, to] of [[edge.source_id, edge.target_id], [edge.target_id, edge.source_id]]) {
      const connected = neighbors.get(from) ?? new Set<string>();
      connected.add(to);
      neighbors.set(from, connected);
    }
  }
  let focused: Set<string> | null = null;
  if (focusNodeId) {
    focused = new Set([focusNodeId]);
    let frontier = [focusNodeId];
    for (let depth = 0; depth < focusDepth && frontier.length > 0; depth += 1) {
      const next: string[] = [];
      for (const noteId of frontier) {
        for (const adjacent of neighbors.get(noteId) ?? []) {
          if (focused.has(adjacent)) continue;
          focused.add(adjacent);
          next.push(adjacent);
        }
      }
      frontier = next;
    }
  }

  const nodes = notes.filter((note) => (!focused || focused.has(note.id))
    && (!hideIsolated || neighbors.has(note.id) || note.id === focusNodeId));
  const visibleEdges = focused
    ? edges.filter((edge) => focused.has(edge.source_id) && focused.has(edge.target_id))
    : edges;
  return {
    nodes,
    edges: visibleEdges,
    meta: { ...graph.meta, filtered_nodes: nodes.length, filtered_edges: visibleEdges.length },
  };
}
