import type { GraphEdge, GraphNode } from "../types";

export interface SimNode {
  id: string;
  label: string;
  isException: boolean;
  impact: number | null;
  degree: number;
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

export function computeNodeRadius(impact: number | null, degree: number): number {
  const impactBoost = impact ? impact * 0.45 : 0.6;
  const degreeBoost = Math.min(degree, 6) * 0.35;
  return 5.5 + impactBoost + degreeBoost;
}

export function buildSimNodes(
  nodes: GraphNode[],
  edges: GraphEdge[],
  previousMap: Map<string, SimNode>
): SimNode[] {
  const degreeMap = new Map<string, number>();
  for (const edge of edges) {
    degreeMap.set(edge.source_id, (degreeMap.get(edge.source_id) ?? 0) + 1);
    degreeMap.set(edge.target_id, (degreeMap.get(edge.target_id) ?? 0) + 1);
  }

  const spread = Math.max(125, 68 * Math.sqrt(Math.max(1, nodes.length)));
  const total = Math.max(1, nodes.length);

  return nodes.map((node, index) => {
    const prev = previousMap.get(node.id);
    const angle = (index / total) * Math.PI * 2 - Math.PI / 2;
    const degree = degreeMap.get(node.id) ?? 0;

    return {
      id: node.id,
      label: node.label,
      isException: node.is_exception,
      impact: node.impact,
      degree,
      x: prev ? prev.x : nodes.length === 1 ? 0 : Math.cos(angle) * spread,
      y: prev ? prev.y : nodes.length === 1 ? 0 : Math.sin(angle) * spread,
      vx: prev ? prev.vx : 0,
      vy: prev ? prev.vy : 0,
      phase: prev ? prev.phase : hashPhase(node.id),
      radius: computeNodeRadius(node.impact, degree),
    };
  });
}

export function stepForceSimulation(
  simNodes: SimNode[],
  edges: GraphEdge[],
  iterations = 1,
  pinnedNodeId: string | null = null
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

  for (let step = 0; step < iterations; step += 1) {
    // Repulsion & weak central gravity
    for (let i = 0; i < count; i += 1) {
      const a = simNodes[i];
      if (a.id !== pinnedNodeId) {
        a.vx += -a.x * 0.011;
        a.vy += -a.y * 0.011;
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
        const minGap = a.radius + b.radius + 78;
        const repulsion = 5800 / Math.max(distSq, 600);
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
    for (const edge of edges) {
      const src = nodeById.get(edge.source_id);
      const dst = nodeById.get(edge.target_id);
      if (!src || !dst || src === dst) continue;

      const dx = dst.x - src.x;
      const dy = dst.y - src.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const sim = edge.similarity ?? 0.8;
      const ideal = edge.status === "accepted" ? 150 : 170 + (1 - sim) * 90;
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
  nodeCoords: Map<string, { x: number; y: number }>
): EdgeCurveGeometry[] {
  const pairGroups = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const key =
      edge.source_id < edge.target_id
        ? `${edge.source_id}:${edge.target_id}`
        : `${edge.target_id}:${edge.source_id}`;
    const list = pairGroups.get(key) ?? [];
    list.push(edge);
    pairGroups.set(key, list);
  }

  const result: EdgeCurveGeometry[] = [];
  for (const group of pairGroups.values()) {
    const total = group.length;
    group.forEach((edge, idx) => {
      const src = nodeCoords.get(edge.source_id);
      const dst = nodeCoords.get(edge.target_id);
      if (!src || !dst) return;

      const sx = src.x;
      const sy = src.y;
      const tx = dst.x;
      const ty = dst.y;
      const dx = tx - sx;
      const dy = ty - sy;
      const len = Math.max(1, Math.hypot(dx, dy));

      // Use canonical orientation so parallel arcs spread evenly
      const canonFlip = edge.source_id < edge.target_id ? 1 : -1;
      const nx = (-dy / len) * canonFlip;
      const ny = (dx / len) * canonFlip;

      let offset = 0;
      if (total > 1) {
        const centeredIndex = idx - (total - 1) / 2;
        offset = centeredIndex * 38;
      }

      const cx = (sx + tx) / 2 + nx * offset;
      const cy = (sy + ty) / 2 + ny * offset;
      const midX = 0.25 * sx + 0.5 * cx + 0.25 * tx;
      const midY = 0.25 * sy + 0.5 * cy + 0.25 * ty;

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
        color: edge.dimension_color || "#00f0ff",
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
  bottomPad = 92
): CameraTransform {
  if (simNodes.length === 0 || width <= 0 || height <= 0) {
    return { x: width / 2, y: height / 2, scale: 1 };
  }
  if (simNodes.length === 1) {
    return {
      x: width / 2 - simNodes[0].x,
      y: (height - bottomPad + topPad) / 2 - simNodes[0].y,
      scale: 1.05,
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
  const scale = Math.max(0.45, Math.min(1.45, Math.min(availW / boxW, availH / boxH)));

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
