import type { GraphEdge, GraphNode } from "../types";

export const CONSTELLATION_PALETTE = [
  "#c084fc", // luminous violet
  "#f43f8e", // electric magenta
  "#38bdf8", // sky cyan
  "#fbbf24", // warm gold
  "#34d399", // emerald mint
  "#818cf8", // cobalt indigo
  "#fb7185", // coral rose
] as const;

export interface SimNode {
  id: string;
  label: string;
  isException: boolean;
  isConcept: boolean;
  impact: number | null;
  degree: number;
  hue: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  radius: number;
}

export interface EdgeCurveGeometry {
  edge: GraphEdge;
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  midX: number;
  midY: number;
  color: string;
  sourceHue: string;
  targetHue: string;
  label: string;
  similarity: number;
}

export interface CameraTransform {
  x: number;
  y: number;
  scale: number;
}

function hashPhase(id: string): number {
  let acc = 0;
  for (let i = 0; i < id.length; i += 1) {
    acc = (acc * 31 + id.charCodeAt(i)) % 6283;
  }
  return acc / 1000;
}

export function edgeSourceKey(edge: GraphEdge): string {
  return edge.graph_source_id ?? edge.source_id;
}

export function edgeTargetKey(edge: GraphEdge): string {
  return edge.graph_target_id ?? edge.target_id;
}

export function computeNodeRadius(impact: number | null, degree: number): number {
  const impactBoost = impact ? impact * 0.36 : 0.4;
  const degreeBoost = Math.min(degree, 8) * 0.42;
  return 3.8 + impactBoost + degreeBoost;
}

function assignNodeHues(nodes: GraphNode[], edges: GraphEdge[]): Map<string, string> {
  const hues = new Map<string, string>();
  const sortedIds = [...nodes].map((n) => n.id).sort();
  const baseRank = new Map<string, number>();
  sortedIds.forEach((id, idx) => baseRank.set(id, idx));

  // Prefer explicit accepted dimension color when present on a node
  const dimColorCounts = new Map<string, Map<string, number>>();
  for (const edge of edges) {
    if (edge.status === "accepted" && edge.dimension_color) {
      for (const nid of [edgeSourceKey(edge), edgeTargetKey(edge)]) {
        const counts = dimColorCounts.get(nid) ?? new Map<string, number>();
        counts.set(edge.dimension_color, (counts.get(edge.dimension_color) ?? 0) + 1);
        dimColorCounts.set(nid, counts);
      }
    }
  }

  for (const node of nodes) {
    const counts = dimColorCounts.get(node.id);
    if (counts && counts.size > 0) {
      let bestColor: string = CONSTELLATION_PALETTE[0];
      let bestCount = -1;
      for (const [col, cnt] of counts.entries()) {
        if (cnt > bestCount) {
          bestColor = col;
          bestCount = cnt;
        }
      }
      hues.set(node.id, bestColor);
      continue;
    }

    const rank = baseRank.get(node.id) ?? 0;
    hues.set(node.id, CONSTELLATION_PALETTE[rank % CONSTELLATION_PALETTE.length]);
  }

  // When the archive grows larger (>12 nodes), propagate hub hues into tight clusters
  if (nodes.length > 12) {
    const adj = new Map<string, Array<{ id: string; w: number }>>();
    for (const edge of edges) {
      const srcKey = edgeSourceKey(edge);
      const dstKey = edgeTargetKey(edge);
      const w = edge.status === "accepted" ? 1.5 : edge.similarity ?? 0.75;
      const listA = adj.get(srcKey) ?? [];
      listA.push({ id: dstKey, w });
      adj.set(srcKey, listA);

      const listB = adj.get(dstKey) ?? [];
      listB.push({ id: srcKey, w });
      adj.set(dstKey, listB);
    }

    for (let iter = 0; iter < 3; iter += 1) {
      const next = new Map(hues);
      for (const node of nodes) {
        if (dimColorCounts.has(node.id)) continue;
        const neighbors = adj.get(node.id);
        if (!neighbors || neighbors.length === 0) continue;
        const scoreByHue = new Map<string, number>();
        for (const nb of neighbors) {
          const nbHue = hues.get(nb.id);
          if (!nbHue) continue;
          scoreByHue.set(nbHue, (scoreByHue.get(nbHue) ?? 0) + nb.w);
        }
        let topHue = hues.get(node.id)!;
        let topScore = 0;
        for (const [h, s] of scoreByHue.entries()) {
          if (s > topScore) {
            topHue = h;
            topScore = s;
          }
        }
        next.set(node.id, topHue);
      }
      for (const [id, h] of next.entries()) hues.set(id, h);
    }
  }

  return hues;
}

export function buildSimNodes(
  nodes: GraphNode[],
  edges: GraphEdge[],
  previousMap: Map<string, SimNode>,
  spacious = false
): SimNode[] {
  const degreeMap = new Map<string, number>();
  for (const edge of edges) {
    const srcKey = edgeSourceKey(edge);
    const dstKey = edgeTargetKey(edge);
    degreeMap.set(srcKey, (degreeMap.get(srcKey) ?? 0) + 1);
    degreeMap.set(dstKey, (degreeMap.get(dstKey) ?? 0) + 1);
  }

  const nodeHues = assignNodeHues(nodes, edges);
  const spread = Math.max(125, (spacious ? 94 : 68) * Math.sqrt(Math.max(1, nodes.length)));
  const total = Math.max(1, nodes.length);

  return nodes.map((node, index) => {
    const prev = previousMap.get(node.id);
    const angle = (index / total) * Math.PI * 2 - Math.PI / 2;
    const degree = degreeMap.get(node.id) ?? 0;

    return {
      id: node.id,
      label: node.label,
      isException: node.is_exception,
      isConcept: node.type === "concept",
      impact: node.impact,
      degree,
      hue: nodeHues.get(node.id) ?? CONSTELLATION_PALETTE[0],
      x: prev ? prev.x : nodes.length === 1 ? 0 : Math.cos(angle) * spread,
      y: prev ? prev.y : nodes.length === 1 ? 0 : Math.sin(angle) * spread,
      vx: prev ? prev.vx : 0,
      vy: prev ? prev.vy : 0,
      phase: prev ? prev.phase : hashPhase(node.id),
      radius: computeNodeRadius(node.impact, degree) + (node.type === "concept" ? 2 : 0),
    };
  });
}

export function stepForceSimulation(
  simNodes: SimNode[],
  edges: GraphEdge[],
  iterations = 1,
  pinnedNodeId: string | null = null,
  spacious = false
): void {
  const count = simNodes.length;
  if (count <= 1) {
    if (count === 1 && pinnedNodeId !== simNodes[0].id) {
      simNodes[0].x *= 0.85;
      simNodes[0].y *= 0.85;
    }
    return;
  }

  const nodeById = new Map(simNodes.map((node) => [node.id, node]));
  const gravity = spacious ? 0.0075 : 0.011;
  const repulsionStrength = spacious ? 9700 : 5800;
  const restingGap = spacious ? 115 : 78;
  const sharedPairs = new Set<string>();
  const springs = edges.filter((edge) => {
    if (!edge.evidence.shared) return true;
    const pair = `${edge.source_id}:${edge.target_id}`;
    if (sharedPairs.has(pair)) return false;
    sharedPairs.add(pair);
    return true;
  });

  for (let step = 0; step < iterations; step += 1) {
    // Repulsion & weak central gravity
    for (let i = 0; i < count; i += 1) {
      const a = simNodes[i];
      if (a.id !== pinnedNodeId) {
        a.vx += -a.x * gravity;
        a.vy += -a.y * gravity;
      }

      for (let j = i + 1; j < count; j += 1) {
        const b = simNodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distSq = dx * dx + dy * dy;
        if (distSq < 1) {
          dx = 1;
          dy = 0;
          distSq = 1;
        }
        const dist = Math.sqrt(distSq);
        const minGap = a.radius + b.radius + restingGap;
        const repulsion = repulsionStrength / Math.max(distSq, 600);
        const overlapPush = dist < minGap ? (minGap - dist) * 0.14 : 0;
        const force = repulsion + overlapPush;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;

        if (a.id !== pinnedNodeId) {
          a.vx -= fx;
          a.vy -= fy;
        }
        if (b.id !== pinnedNodeId) {
          b.vx += fx;
          b.vy += fy;
        }
      }
    }

    // Spring attraction along active edges
    for (const edge of springs) {
      const src = nodeById.get(edgeSourceKey(edge));
      const dst = nodeById.get(edgeTargetKey(edge));
      if (!src || !dst || src === dst) continue;

      const dx = dst.x - src.x;
      const dy = dst.y - src.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const sim = edge.similarity ?? 0.8;
      const ideal = spacious ? 228 : edge.status === "accepted" ? 150 : 170 + (1 - sim) * 90;
      const spring = (dist - ideal) * 0.032;
      const fx = (dx / dist) * spring;
      const fy = (dy / dist) * spring;

      if (src.id !== pinnedNodeId) {
        src.vx += fx;
        src.vy += fy;
      }
      if (dst.id !== pinnedNodeId) {
        dst.vx -= fx;
        dst.vy -= fy;
      }
    }

    // Integrate & damp velocities
    for (const node of simNodes) {
      if (node.id === pinnedNodeId) {
        node.vx = 0;
        node.vy = 0;
        continue;
      }
      node.vx = Math.max(-18, Math.min(18, node.vx * 0.82));
      node.vy = Math.max(-18, Math.min(18, node.vy * 0.82));
      node.x += node.vx;
      node.y += node.vy;
    }
  }
}

export function computeParallelEdgeGeometries(
  edges: GraphEdge[],
  nodeCoords: Map<string, { x: number; y: number }>,
  nodeHues?: Map<string, string>
): EdgeCurveGeometry[] {
  const pairGroups = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const sKey = edgeSourceKey(edge);
    const tKey = edgeTargetKey(edge);
    const key = sKey < tKey ? `${sKey}:${tKey}` : `${tKey}:${sKey}`;
    const list = pairGroups.get(key) ?? [];
    list.push(edge);
    pairGroups.set(key, list);
  }

  const result: EdgeCurveGeometry[] = [];
  for (const group of pairGroups.values()) {
    const total = group.length;
    group.forEach((edge, idx) => {
      const sKey = edgeSourceKey(edge);
      const tKey = edgeTargetKey(edge);
      const src = nodeCoords.get(sKey);
      const dst = nodeCoords.get(tKey);
      if (!src || !dst) return;

      const sx = src.x;
      const sy = src.y;
      const tx = dst.x;
      const ty = dst.y;
      const dx = tx - sx;
      const dy = ty - sy;
      const len = Math.max(1, Math.hypot(dx, dy));

      // Canonical perpendicular orientation for smooth organic Gephi-like sweeping arcs
      const canonFlip = sKey < tKey ? 1 : -1;
      const nx = (-dy / len) * canonFlip;
      const ny = (dx / len) * canonFlip;

      const baseSweep = Math.min(44, Math.max(18, len * 0.14));
      let offset = baseSweep;
      if (edge.evidence.shared) {
        offset = (idx - (total - 1) / 2) * 58;
      } else if (total > 1) {
        const centeredIndex = idx - (total - 1) / 2;
        offset = centeredIndex * 36 + baseSweep * 0.4;
      }

      const cx = (sx + tx) / 2 + nx * offset;
      const cy = (sy + ty) / 2 + ny * offset;
      const midX = 0.25 * sx + 0.5 * cx + 0.25 * tx;
      const midY = 0.25 * sy + 0.5 * cy + 0.25 * ty;

      const sourceHue = nodeHues?.get(sKey) ?? CONSTELLATION_PALETTE[0];
      const targetHue = nodeHues?.get(tKey) ?? CONSTELLATION_PALETTE[2];

      result.push({
        edge,
        sx,
        sy,
        cx,
        cy,
        tx,
        ty,
        midX,
        midY,
        color: edge.display_color || edge.dimension_color || sourceHue,
        sourceHue,
        targetHue,
        label: edge.concept_name || edge.dimension_name || "",
        similarity: edge.similarity ?? 0.8,
      });
    });
  }

  return result;
}

export function computeFitTransform(
  simNodes: SimNode[],
  width: number,
  height: number,
  topPad = 56,
  bottomPad = 92,
  minimumScale = 0.45
): CameraTransform {
  if (simNodes.length === 0 || width <= 0 || height <= 0) {
    return { x: width / 2, y: height / 2, scale: 1 };
  }
  if (simNodes.length === 1) {
    const scale = 1.05;
    return {
      x: width / 2 - simNodes[0].x * scale,
      y: (height - bottomPad + topPad) / 2 - simNodes[0].y * scale,
      scale,
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const node of simNodes) {
    const pad = node.radius + 42;
    minX = Math.min(minX, node.x - pad);
    maxX = Math.max(maxX, node.x + pad);
    minY = Math.min(minY, node.y - pad);
    maxY = Math.max(maxY, node.y + pad);
  }

  const boxW = Math.max(120, maxX - minX);
  const boxH = Math.max(120, maxY - minY);
  const availW = Math.max(160, width - 36);
  const availH = Math.max(160, height - topPad - bottomPad);
  const scale = Math.max(minimumScale, Math.min(1.45, Math.min(availW / boxW, availH / boxH)));

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const viewCenterY = topPad + availH / 2;

  return {
    x: width / 2 - centerX * scale,
    y: viewCenterY - centerY * scale,
    scale,
  };
}

export function hitTestNode(
  wx: number,
  wy: number,
  displayCoords: Array<{ node: SimNode; x: number; y: number }>,
  scale: number
): SimNode | null {
  let best: SimNode | null = null;
  let bestDist = Infinity;
  const tolerance = 18 / Math.max(0.4, scale);

  for (const item of displayCoords) {
    const d = Math.hypot(wx - item.x, wy - item.y);
    if (d <= item.node.radius + tolerance && d < bestDist) {
      best = item.node;
      bestDist = d;
    }
  }
  return best;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

export function hitTestEdge(
  wx: number,
  wy: number,
  geometries: EdgeCurveGeometry[],
  scale: number
): GraphEdge | null {
  const maxDistSq = (22 / Math.max(0.4, scale)) ** 2;
  let bestEdge: GraphEdge | null = null;
  let bestDistSq = maxDistSq;

  const samples = 14;
  for (const geom of geometries) {
    let prevX = geom.sx;
    let prevY = geom.sy;
    for (let i = 1; i <= samples; i += 1) {
      const t = i / samples;
      const omt = 1 - t;
      const qx = omt * omt * geom.sx + 2 * omt * t * geom.cx + t * t * geom.tx;
      const qy = omt * omt * geom.sy + 2 * omt * t * geom.cy + t * t * geom.ty;
      const dSq = pointToSegmentDistSq(wx, wy, prevX, prevY, qx, qy);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestEdge = geom.edge;
      }
      prevX = qx;
      prevY = qy;
    }
  }
  return bestEdge;
}

export function wrapPersianLabel(text: string, maxCharsPerLine = 17): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxCharsPerLine) return [clean];

  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else if (!current) {
      lines.push(`${word.slice(0, maxCharsPerLine - 1)}…`);
    } else {
      lines.push(current);
      current = word;
      if (lines.length === 1 && word.length > maxCharsPerLine) {
        current = `${word.slice(0, maxCharsPerLine - 1)}…`;
      }
    }
    if (lines.length >= 2) break;
  }

  if (lines.length < 2 && current) {
    lines.push(current);
  }
  return lines.slice(0, 2);
}
