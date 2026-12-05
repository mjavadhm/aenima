import { useEffect, useMemo, useRef, useState } from "react";
import {
  type CameraTransform,
  type EdgeCurveGeometry,
  type SimNode,
  buildSimNodes,
  computeFitTransform,
  computeParallelEdgeGeometries,
  hitTestEdge,
  hitTestNode,
  stepForceSimulation,
  wrapPersianLabel,
} from "../lib/graphPhysics";
import { toPersianDigits } from "../lib/jalali";
import type {
  ConceptItem,
  DimensionItem,
  DiscoveryMode,
  GraphEdge,
  GraphFilterState,
  GraphNode,
} from "../types";
import { GraphLensBar, countActiveLenses } from "./GraphLensBar";

interface MindGraphProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  totalArchiveNodes: number;
  discoveryMode: DiscoveryMode;
  onChangeDiscoveryMode: (mode: DiscoveryMode) => void;
  minSimilarity: number;
  onChangeMinSimilarity: (value: number) => void;
  filters: GraphFilterState;
  dimensions: DimensionItem[];
  concepts: ConceptItem[];
  focusNodeLabel?: string | null;
  onChangeFilters: (next: GraphFilterState) => void;
  onResetFilters: () => void;
  onOpenDimensionManager: () => void;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (id: string | null) => void;
  onStartWriting?: () => void;
}

const DISCOVERY_MODES: Array<{ value: DiscoveryMode; label: string }> = [
  { value: "chunk_on_axes", label: "چانک × محور" },
  { value: "whole_on_axes", label: "کل نود × محور" },
  { value: "whole", label: "کل به کل" },
];

interface StarMote {
  x: number;
  y: number;
  r: number;
  alpha: number;
  speed: number;
  phase: number;
}

function createStarfield(count: number): StarMote[] {
  const motes: StarMote[] = [];
  for (let i = 0; i < count; i += 1) {
    // Deterministic spread across [-900, 900] world space
    const s1 = Math.sin(i * 12.9898) * 43758.5453;
    const s2 = Math.sin(i * 78.233) * 19341.123;
    const rx = s1 - Math.floor(s1);
    const ry = s2 - Math.floor(s2);
    motes.push({
      x: (rx - 0.5) * 1600,
      y: (ry - 0.5) * 1600,
      r: 0.8 + (i % 3) * 0.55,
      alpha: 0.08 + (i % 5) * 0.035,
      speed: 0.35 + (i % 4) * 0.18,
      phase: i * 0.7,
    });
  }
  return motes;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(0, 240, 255, ${alpha})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return `rgba(0, 240, 255, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function MindGraph({
  nodes,
  edges,
  totalArchiveNodes,
  discoveryMode,
  onChangeDiscoveryMode,
  minSimilarity,
  onChangeMinSimilarity,
  filters,
  dimensions,
  concepts,
  focusNodeLabel,
  onChangeFilters,
  onResetFilters,
  onOpenDimensionManager,
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  onStartWriting,
}: MindGraphProps) {
  const [controlsOpen, setControlsOpen] = useState(false);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });

  const simNodesRef = useRef<SimNode[]>([]);
  const edgesRef = useRef<GraphEdge[]>([]);
  const edgeGeomsRef = useRef<EdgeCurveGeometry[]>([]);
  const displayCoordsRef = useRef<Array<{ node: SimNode; x: number; y: number }>>([]);
  const prevNodeSignatureRef = useRef<string>("");

  const cameraRef = useRef<CameraTransform>({ x: 0, y: 0, scale: 1 });
  const targetCameraRef = useRef<CameraTransform | null>(null);
  const hasCenteredRef = useRef(false);

  const selectedNodeIdRef = useRef<string | null>(selectedNodeId);
  const selectedEdgeIdRef = useRef<string | null>(selectedEdgeId);
  const focusNodeIdRef = useRef<string | null>(filters.focusNodeId);
  const draggedNodeIdRef = useRef<string | null>(null);
  const starfieldRef = useRef<StarMote[]>(createStarfield(52));

  const onSelectNodeRef = useRef(onSelectNode);
  const onSelectEdgeRef = useRef(onSelectEdge);

  useEffect(() => {
    selectedNodeIdRef.current = selectedNodeId;
  }, [selectedNodeId]);

  useEffect(() => {
    selectedEdgeIdRef.current = selectedEdgeId;
  }, [selectedEdgeId]);

  useEffect(() => {
    focusNodeIdRef.current = filters.focusNodeId;
  }, [filters.focusNodeId]);

  useEffect(() => {
    onSelectNodeRef.current = onSelectNode;
  }, [onSelectNode]);

  useEffect(() => {
    onSelectEdgeRef.current = onSelectEdge;
  }, [onSelectEdge]);

  const visibleEdges = useMemo(
    () =>
      edges.filter(
        (edge) =>
          edge.status === "accepted" ||
          ((edge.discovery_mode ?? "whole") === discoveryMode &&
            (edge.similarity ?? 0) >= minSimilarity)
      ),
    [edges, discoveryMode, minSimilarity]
  );

  const acceptedCount = useMemo(
    () => visibleEdges.filter((edge) => edge.status === "accepted").length,
    [visibleEdges]
  );
  const suggestedCount = visibleEdges.length - acceptedCount;
  const activeLensCount = countActiveLenses(filters);
  const hasActiveLenses = activeLensCount > 0 || Boolean(filters.focusNodeId);
  const activeModeLabel =
    DISCOVERY_MODES.find((item) => item.value === discoveryMode)?.label ?? "چانک × محور";

  // Rebuild simulation nodes & warm-start when data changes
  useEffect(() => {
    edgesRef.current = visibleEdges;
    if (nodes.length === 0) {
      simNodesRef.current = [];
      edgeGeomsRef.current = [];
      prevNodeSignatureRef.current = "";
      hasCenteredRef.current = false;
      return;
    }

    const prevMap = new Map(simNodesRef.current.map((n) => [n.id, n]));
    const nextSimNodes = buildSimNodes(nodes, visibleEdges, prevMap);
    const nodeSignature = nodes
      .map((n) => `${n.id}:${n.is_exception}:${n.impact ?? ""}`)
      .join("|");
    const structureChanged = nodeSignature !== prevNodeSignatureRef.current;

    if (structureChanged) {
      prevNodeSignatureRef.current = nodeSignature;
      stepForceSimulation(nextSimNodes, visibleEdges, 140);
      const { width, height } = sizeRef.current;
      if (width > 0 && height > 0) {
        const fit = computeFitTransform(nextSimNodes, width, height);
        if (!hasCenteredRef.current) {
          cameraRef.current = fit;
          targetCameraRef.current = null;
          hasCenteredRef.current = true;
        } else {
          targetCameraRef.current = fit;
        }
      }
    } else {
      stepForceSimulation(nextSimNodes, visibleEdges, 28);
    }

    simNodesRef.current = nextSimNodes;
  }, [nodes, visibleEdges]);

  // Observe canvas container resize cleanly
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const canvas = canvasRef.current;
    if (!wrapper || !canvas || nodes.length === 0) return;

    const updateSize = () => {
      const rect = wrapper.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      sizeRef.current = { width: rect.width, height: rect.height };
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));

      if (!hasCenteredRef.current && simNodesRef.current.length > 0 && rect.width > 0) {
        cameraRef.current = computeFitTransform(simNodesRef.current, rect.width, rect.height);
        hasCenteredRef.current = true;
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [nodes.length]);

  // 60fps Animated 2.5D Neon Constellation Renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || nodes.length === 0) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frameId = 0;

    const renderFrame = (nowMs: number) => {
      const t = reducedMotion ? 0 : nowMs * 0.001;
      const { width, height } = sizeRef.current;
      if (width <= 0 || height <= 0) {
        frameId = requestAnimationFrame(renderFrame);
        return;
      }

      const dpr = canvas.width / Math.max(1, width);

      // Gentle live spring relaxation while dragging or after relayout
      const simNodes = simNodesRef.current;
      const currentEdges = edgesRef.current;
      if (!reducedMotion && (draggedNodeIdRef.current || simNodes.some((n) => Math.abs(n.vx) > 0.05 || Math.abs(n.vy) > 0.05))) {
        stepForceSimulation(simNodes, currentEdges, 1, draggedNodeIdRef.current);
      }

      // Smooth camera tween when fitting/centering
      const targetCam = targetCameraRef.current;
      if (targetCam) {
        const cam = cameraRef.current;
        cam.x += (targetCam.x - cam.x) * 0.14;
        cam.y += (targetCam.y - cam.y) * 0.14;
        cam.scale += (targetCam.scale - cam.scale) * 0.14;
        if (
          Math.abs(targetCam.x - cam.x) < 0.6 &&
          Math.abs(targetCam.y - cam.y) < 0.6 &&
          Math.abs(targetCam.scale - cam.scale) < 0.005
        ) {
          cameraRef.current = { ...targetCam };
          targetCameraRef.current = null;
        }
      }

      const cam = cameraRef.current;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 1. Pure OLED #000000 void + subtle core aura
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, width, height);

      const nebula = ctx.createRadialGradient(
        width * 0.5,
        height * 0.46,
        10,
        width * 0.5,
        height * 0.46,
        Math.max(width, height) * 0.62
      );
      nebula.addColorStop(0, "rgba(0, 240, 255, 0.065)");
      nebula.addColorStop(0.55, "rgba(25, 110, 160, 0.025)");
      nebula.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = nebula;
      ctx.fillRect(0, 0, width, height);

      // 2. Parallax cosmic micro-stars for spatial depth
      for (const mote of starfieldRef.current) {
        const sx = (mote.x * 0.35 + cam.x * 0.25 + width * 2) % width;
        const sy = (mote.y * 0.35 + cam.y * 0.25 + height * 2) % height;
        const twinkle = 0.6 + 0.4 * Math.sin(t * mote.speed + mote.phase);
        ctx.fillStyle = `rgba(170, 235, 255, ${mote.alpha * twinkle})`;
        ctx.beginPath();
        ctx.arc(sx, sy, mote.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Compute organic floating display coordinates
      const displayCoords: Array<{ node: SimNode; x: number; y: number }> = [];
      const coordMap = new Map<string, { x: number; y: number }>();
      for (const node of simNodes) {
        const isDragged = draggedNodeIdRef.current === node.id;
        const bobX = isDragged || reducedMotion ? 0 : Math.cos(t * 0.85 + node.phase) * 2.4;
        const bobY = isDragged || reducedMotion ? 0 : Math.sin(t * 1.1 + node.phase * 1.3) * 2.8;
        const dx = node.x + bobX;
        const dy = node.y + bobY;
        displayCoords.push({ node, x: dx, y: dy });
        coordMap.set(node.id, { x: dx, y: dy });
      }
      displayCoordsRef.current = displayCoords;

      const geoms = computeParallelEdgeGeometries(currentEdges, coordMap);
      edgeGeomsRef.current = geoms;

      // Determine active highlight sets for depth separation
      const selNodeId = selectedNodeIdRef.current;
      const selEdgeId = selectedEdgeIdRef.current;
      const focNodeId = focusNodeIdRef.current;
      const hasHighlight = Boolean(selNodeId || selEdgeId);

      const litNodes = new Set<string>();
      const litEdges = new Set<string>();
      if (selEdgeId) {
        const target = geoms.find((g) => g.edge.id === selEdgeId);
        if (target) {
          litEdges.add(target.edge.id);
          litNodes.add(target.edge.source_id);
          litNodes.add(target.edge.target_id);
        }
      } else if (selNodeId) {
        litNodes.add(selNodeId);
        for (const g of geoms) {
          if (g.edge.source_id === selNodeId || g.edge.target_id === selNodeId) {
            litEdges.add(g.edge.id);
            litNodes.add(g.edge.source_id);
            litNodes.add(g.edge.target_id);
          }
        }
      }

      // Enter world space
      ctx.translate(cam.x, cam.y);
      ctx.scale(cam.scale, cam.scale);

      // 3. Draw Curved Neon Links & Energy Pulses
      for (let idx = 0; idx < geoms.length; idx += 1) {
        const geom = geoms[idx];
        const isAccepted = geom.edge.status === "accepted";
        const isSelected = selEdgeId === geom.edge.id;
        const isLit = !hasHighlight || litEdges.has(geom.edge.id);

        const simNorm = Math.min(1, Math.max(0, (geom.similarity - 0.72) / 0.2));
        const baseAlpha = !isLit ? 0.14 : isSelected ? 1 : isAccepted ? 0.94 : 0.38 + simNorm * 0.45;
        const strokeColor = isSelected ? "#00f0ff" : geom.color;
        const lineWidth = isSelected
          ? 3.2
          : isAccepted
            ? 2.4
            : 1.2 + simNorm * 1.3;

        // Soft outer luminous glow
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(geom.sx, geom.sy);
        ctx.quadraticCurveTo(geom.cx, geom.cy, geom.tx, geom.ty);

        if (isAccepted || isSelected) {
          ctx.strokeStyle = hexToRgba(strokeColor, baseAlpha * 0.26);
          ctx.lineWidth = lineWidth + 5;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(geom.sx, geom.sy);
          ctx.quadraticCurveTo(geom.cx, geom.cy, geom.tx, geom.ty);
          ctx.strokeStyle = hexToRgba(strokeColor, baseAlpha);
          ctx.lineWidth = lineWidth;
          ctx.stroke();
        } else {
          ctx.setLineDash([5, 6]);
          ctx.lineDashOffset = reducedMotion ? 0 : -t * 14;
          ctx.strokeStyle = hexToRgba("#00f0ff", baseAlpha);
          ctx.lineWidth = lineWidth;
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();

        // Living light particles drifting along edges
        if (!reducedMotion && isLit) {
          const particleCount = isAccepted ? 2 : 1;
          const speed = isAccepted ? 0.28 : 0.18 + simNorm * 0.14;
          for (let p = 0; p < particleCount; p += 1) {
            const pt = (t * speed + idx * 0.23 + p * 0.5) % 1;
            const omt = 1 - pt;
            const px = omt * omt * geom.sx + 2 * omt * pt * geom.cx + pt * pt * geom.tx;
            const py = omt * omt * geom.sy + 2 * omt * pt * geom.cy + pt * pt * geom.ty;

            ctx.fillStyle = hexToRgba(isAccepted ? strokeColor : "#7af7ff", isAccepted ? 0.92 : 0.72);
            ctx.beginPath();
            ctx.arc(px, py, isAccepted ? 2.5 : 1.9, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Concept / dimension pill label on accepted edges
        if (isAccepted && geom.label && isLit) {
          ctx.save();
          ctx.direction = "rtl";
          ctx.font = '500 10.5px "Vazirmatn", sans-serif';
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const metrics = ctx.measureText(geom.label);
          const padX = 7;
          const pillW = metrics.width + padX * 2;
          const pillH = 20;

          ctx.fillStyle = "rgba(0, 0, 0, 0.88)";
          ctx.strokeStyle = hexToRgba(strokeColor, 0.6);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(geom.midX - pillW / 2, geom.midY - pillH / 2, pillW, pillH, 6);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = "#f2f6ff";
          ctx.fillText(geom.label, geom.midX, geom.midY + 0.5);
          ctx.restore();
        }
      }

      // 4. Draw 3D-Shaded Glowing Crystal Spheres & Crisp Persian Labels
      for (const item of displayCoords) {
        const { node, x, y } = item;
        const isSelected = selNodeId === node.id;
        const isFocused = focNodeId === node.id;
        const isLit = !hasHighlight || litNodes.has(node.id);
        const alpha = isLit ? 1 : 0.22;

        const baseHue = node.isException ? "#ffbe3b" : "#00f0ff";
        const breath = reducedMotion ? 0 : Math.sin(t * 2.1 + node.phase) * 0.08;
        const r = node.radius * (isSelected ? 1.18 : isFocused ? 1.15 : 1) * (1 + breath);

        ctx.save();
        ctx.globalAlpha = alpha;

        // Expanding pulse halo for Focus Mode or selected node
        if (isFocused || isSelected) {
          const pulsePhase = reducedMotion ? 0.5 : (t * 0.85) % 1;
          ctx.strokeStyle = hexToRgba(baseHue, (1 - pulsePhase) * 0.55);
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(x, y, r + 5 + pulsePhase * 16, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Outer ambient sphere glow
        const halo = ctx.createRadialGradient(x, y, r * 0.4, x, y, r * 2.35);
        halo.addColorStop(0, hexToRgba(baseHue, isSelected ? 0.45 : 0.24));
        halo.addColorStop(0.55, hexToRgba(baseHue, 0.07));
        halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(x, y, r * 2.35, 0, Math.PI * 2);
        ctx.fill();

        // 3D Spherical Body (upper-left key light + deep obsidian underside)
        const sphereGrad = ctx.createRadialGradient(
          x - r * 0.34,
          y - r * 0.34,
          r * 0.1,
          x,
          y,
          r
        );
        if (isSelected) {
          sphereGrad.addColorStop(0, "#ffffff");
          sphereGrad.addColorStop(0.35, baseHue);
          sphereGrad.addColorStop(0.85, "#062c38");
          sphereGrad.addColorStop(1, "#02080d");
        } else if (node.isException) {
          sphereGrad.addColorStop(0, "#fff2c2");
          sphereGrad.addColorStop(0.28, "#ffbe3b");
          sphereGrad.addColorStop(0.75, "#3d2604");
          sphereGrad.addColorStop(1, "#0b0702");
        } else {
          sphereGrad.addColorStop(0, "#d8fbff");
          sphereGrad.addColorStop(0.28, "#16b8d4");
          sphereGrad.addColorStop(0.78, "#051926");
          sphereGrad.addColorStop(1, "#01050a");
        }

        ctx.fillStyle = sphereGrad;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();

        // Crisp luminous rim border
        ctx.strokeStyle = hexToRgba(isSelected ? "#ffffff" : baseHue, isSelected ? 0.95 : 0.72);
        ctx.lineWidth = isSelected || isFocused ? 2.2 : 1.35;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.stroke();

        // Specular catchlight crescent for tactile glass depth
        ctx.fillStyle = "rgba(255, 255, 255, 0.58)";
        ctx.beginPath();
        ctx.ellipse(x - r * 0.33, y - r * 0.33, r * 0.22, r * 0.12, -Math.PI / 4, 0, Math.PI * 2);
        ctx.fill();

        // Bottom-right subtle bounce rim arc
        ctx.strokeStyle = hexToRgba(baseHue, 0.38);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(x, y, r - 2.2, 0.2, 1.35);
        ctx.stroke();

        // Crisp Persian label below orb
        const lines = wrapPersianLabel(node.label);
        if (lines.length > 0) {
          ctx.direction = "rtl";
          ctx.font = '500 11.5px "Vazirmatn", sans-serif';
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.shadowColor = "rgba(0, 0, 0, 0.95)";
          ctx.shadowBlur = 7;
          ctx.fillStyle = isSelected ? "#ffffff" : "#eef3ff";
          const labelTop = y + r + 8;
          lines.forEach((line, lineIdx) => {
            ctx.fillText(line, x, labelTop + lineIdx * 16);
          });
        }

        ctx.restore();
      }

      ctx.restore();
      frameId = requestAnimationFrame(renderFrame);
    };

    frameId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(frameId);
  }, [nodes.length]);

  // Unified Multi-Touch Pinch + Pan + Drag + Generous Mobile Tap Handler
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || nodes.length === 0) return;

    const activePointers = new Map<number, { x: number; y: number }>();
    let downX = 0;
    let downY = 0;
    let downTime = 0;
    let totalMove = 0;
    let gestureMode: "none" | "pan" | "node" | "pinch" = "none";
    let pinchLastDist = 0;
    let pinchLastCenter = { x: 0, y: 0 };

    const toLocal = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    const toWorld = (lx: number, ly: number) => {
      const cam = cameraRef.current;
      return {
        x: (lx - cam.x) / cam.scale,
        y: (ly - cam.y) / cam.scale,
      };
    };

    const getTwoPointers = () => {
      const pts = Array.from(activePointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const center = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      return { dist, center };
    };

    const handlePointerDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      const local = toLocal(e.clientX, e.clientY);
      activePointers.set(e.pointerId, local);
      targetCameraRef.current = null;

      if (activePointers.size === 2) {
        draggedNodeIdRef.current = null;
        gestureMode = "pinch";
        const { dist, center } = getTwoPointers();
        pinchLastDist = dist;
        pinchLastCenter = center;
        return;
      }

      if (activePointers.size === 1) {
        downX = local.x;
        downY = local.y;
        downTime = performance.now();
        totalMove = 0;

        const world = toWorld(local.x, local.y);
        const hitNode = hitTestNode(
          world.x,
          world.y,
          displayCoordsRef.current,
          cameraRef.current.scale
        );
        if (hitNode) {
          draggedNodeIdRef.current = hitNode.id;
          gestureMode = "node";
        } else {
          gestureMode = "pan";
        }
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (!activePointers.has(e.pointerId)) return;
      const prev = activePointers.get(e.pointerId)!;
      const local = toLocal(e.clientX, e.clientY);
      activePointers.set(e.pointerId, local);

      if (activePointers.size === 2 && gestureMode === "pinch") {
        const { dist, center } = getTwoPointers();
        if (pinchLastDist > 10) {
          const cam = cameraRef.current;
          const zoomFactor = dist / pinchLastDist;
          const nextScale = Math.max(0.35, Math.min(2.6, cam.scale * zoomFactor));
          const ratio = nextScale / cam.scale;

          cam.x = center.x - (center.x - cam.x) * ratio + (center.x - pinchLastCenter.x);
          cam.y = center.y - (center.y - cam.y) * ratio + (center.y - pinchLastCenter.y);
          cam.scale = nextScale;
        }
        pinchLastDist = dist;
        pinchLastCenter = center;
        return;
      }

      const dx = local.x - prev.x;
      const dy = local.y - prev.y;
      totalMove += Math.hypot(dx, dy);

      if (gestureMode === "node" && draggedNodeIdRef.current) {
        const target = simNodesRef.current.find((n) => n.id === draggedNodeIdRef.current);
        if (target) {
          target.x += dx / cameraRef.current.scale;
          target.y += dy / cameraRef.current.scale;
        }
      } else if (gestureMode === "pan") {
        cameraRef.current.x += dx;
        cameraRef.current.y += dy;
      }
    };

    const handlePointerUpOrCancel = (e: PointerEvent) => {
      const local = toLocal(e.clientX, e.clientY);
      const wasTap =
        activePointers.size === 1 &&
        totalMove < 10 &&
        performance.now() - downTime < 380 &&
        Math.hypot(local.x - downX, local.y - downY) < 12;

      activePointers.delete(e.pointerId);
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }

      if (activePointers.size === 0) {
        const clickedNodeId = draggedNodeIdRef.current;
        draggedNodeIdRef.current = null;

        if (wasTap) {
          const world = toWorld(local.x, local.y);
          const hitNode =
            (clickedNodeId
              ? simNodesRef.current.find((n) => n.id === clickedNodeId) ?? null
              : null) ??
            hitTestNode(world.x, world.y, displayCoordsRef.current, cameraRef.current.scale);

          if (hitNode) {
            onSelectNodeRef.current(hitNode.id);
          } else {
            const hitEdge = hitTestEdge(
              world.x,
              world.y,
              edgeGeomsRef.current,
              cameraRef.current.scale
            );
            if (hitEdge) {
              onSelectEdgeRef.current(hitEdge.id);
            } else {
              onSelectNodeRef.current(null);
              onSelectEdgeRef.current(null);
            }
          }
        }
        gestureMode = "none";
      } else if (activePointers.size === 1) {
        gestureMode = "pan";
      }
    };

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      targetCameraRef.current = null;
      const local = toLocal(e.clientX, e.clientY);
      const cam = cameraRef.current;
      const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextScale = Math.max(0.35, Math.min(2.6, cam.scale * zoomFactor));
      const ratio = nextScale / cam.scale;
      cam.x = local.x - (local.x - cam.x) * ratio;
      cam.y = local.y - (local.y - cam.y) * ratio;
      cam.scale = nextScale;
    };

    canvas.addEventListener("pointerdown", handlePointerDown);
    canvas.addEventListener("pointermove", handlePointerMove);
    canvas.addEventListener("pointerup", handlePointerUpOrCancel);
    canvas.addEventListener("pointercancel", handlePointerUpOrCancel);
    canvas.addEventListener("wheel", handleWheel, { passive: false });

    return () => {
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerup", handlePointerUpOrCancel);
      canvas.removeEventListener("pointercancel", handlePointerUpOrCancel);
      canvas.removeEventListener("wheel", handleWheel);
    };
  }, [nodes.length]);

  const handleRelayout = () => {
    const simNodes = simNodesRef.current;
    if (simNodes.length === 0) return;

    // Gentle outward jitter + spring settle
    simNodes.forEach((n, idx) => {
      const a = (idx / simNodes.length) * Math.PI * 2 + 0.4;
      n.vx += Math.cos(a) * 10;
      n.vy += Math.sin(a) * 10;
    });
    stepForceSimulation(simNodes, edgesRef.current, 60);

    const { width, height } = sizeRef.current;
    if (width > 0 && height > 0) {
      targetCameraRef.current = computeFitTransform(simNodes, width, height);
    }
  };

  return (
    <section className="graph-stage" aria-label="بوم گراف ذهن">
      {/* Minimal edge-less floating status overlay */}
      <div className="graph-floating-top">
        <div className="graph-brand-chip">
          <span className="graph-brand-name">Ænima</span>
          {totalArchiveNodes > 0 && (
            <span className="graph-brand-meta">
              {nodes.length === 1
                ? "۱ نوشته"
                : `${toPersianDigits(nodes.length)} گره · ${toPersianDigits(acceptedCount + suggestedCount)} خط`}
            </span>
          )}
        </div>

        {filters.focusNodeId && (
          <div className="focus-pill-floating" role="region" aria-label="حالت تمرکز">
            <span className="focus-badge">تمرکز</span>
            <span className="focus-target">{focusNodeLabel || "نوشته"}</span>
            <div className="mode-switch" role="group" aria-label="عمق همسایگی">
              <button
                type="button"
                className={`mode-btn ${filters.focusDepth === 1 ? "is-active" : ""}`}
                onClick={() => onChangeFilters({ ...filters, focusDepth: 1 })}
              >
                ۱ گام
              </button>
              <button
                type="button"
                className={`mode-btn ${filters.focusDepth === 2 ? "is-active" : ""}`}
                onClick={() => onChangeFilters({ ...filters, focusDepth: 2 })}
              >
                ۲ گام
              </button>
            </div>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => onChangeFilters({ ...filters, focusNodeId: null, focusDepth: 1 })}
            >
              خروج
            </button>
          </div>
        )}
      </div>

      {nodes.length === 0 ? (
        <div className="graph-empty">
          {totalArchiveNodes > 0 && hasActiveLenses ? (
            <>
              <p className="graph-empty-title">در این لنز نوشته‌ای دیده نمی‌شود</p>
              <p className="graph-empty-copy">
                ترکیب فیلترهای فعلی یا بازهٔ زمانی هیچ گره‌ای را دربرنمی‌گیرد.
              </p>
              <button
                type="button"
                className="primary-btn"
                onClick={() =>
                  onChangeFilters({
                    ...filters,
                    status: "all",
                    dimensionIds: [],
                    conceptIds: [],
                    fromOccurred: null,
                    toOccurred: null,
                    exceptionOnly: false,
                    hideIsolated: false,
                    focusNodeId: null,
                    focusDepth: 1,
                  })
                }
              >
                بازگرداندن همهٔ گراف
              </button>
            </>
          ) : (
            <>
              <p className="graph-empty-title">بوم آمادهٔ اولین گره است</p>
              <p className="graph-empty-copy">
                اولین دل‌نوشته‌ات را بنویس. از دومین نوشته به بعد، سیستم شباهت‌های پنهان را با خط‌های
                نورانی نشان می‌دهد.
              </p>
              {onStartWriting && (
                <button type="button" className="primary-btn" onClick={onStartWriting}>
                  نوشتن اولین دل‌نوشته
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <div ref={wrapperRef} className="cy-wrapper">
          <canvas ref={canvasRef} className="cy-canvas" />
          {nodes.length === 1 && (
            <p className="single-node-caption">
              اولین گره ثبت شد؛ با ثبت دومین دل‌نوشته، اولین رشته‌های شباهت پدیدار می‌شوند.
            </p>
          )}
        </div>
      )}

      {/* Sleek floating control dock at bottom of graph */}
      <div className="graph-floating-dock">
        <button
          type="button"
          className={`dock-pill ${controlsOpen || activeLensCount > 0 ? "is-active" : ""}`}
          onClick={() => setControlsOpen((prev) => !prev)}
        >
          <span>{activeModeLabel}</span>
          <span className="dock-sep">·</span>
          <span>{toPersianDigits(Math.round(minSimilarity * 100))}٪</span>
          {activeLensCount > 0 && (
            <span className="dock-lens-badge">{toPersianDigits(activeLensCount)} لنز</span>
          )}
        </button>

        {nodes.length > 1 && (
          <button type="button" className="dock-pill" onClick={handleRelayout}>
            چیدمان
          </button>
        )}
      </div>

      {/* Expandable Bottom Controls & Lenses Sheet */}
      {controlsOpen && (
        <div
          className="controls-sheet-backdrop"
          role="presentation"
          onClick={() => setControlsOpen(false)}
        >
          <section
            className="controls-sheet"
            aria-label="تنظیمات و لنزهای گراف"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="controls-sheet-head">
              <div>
                <h3 className="controls-sheet-title">تنظیمات و لنزهای گراف</h3>
                <p className="controls-sheet-meta">
                  {toPersianDigits(nodes.length)} نوشته · {toPersianDigits(acceptedCount)} خط معنادار ·{" "}
                  {toPersianDigits(suggestedCount)} خط خام
                </p>
              </div>
              <div className="header-btn-group">
                {activeLensCount > 0 && (
                  <button type="button" className="ghost-btn lens-clear-btn" onClick={onResetFilters}>
                    بازنشانی لنز
                  </button>
                )}
                <button type="button" className="ghost-btn" onClick={() => setControlsOpen(false)}>
                  بستن
                </button>
              </div>
            </div>

            <div className="controls-sheet-body">
              <div className="lens-group">
                <span className="lens-heading">حالت کشف پیوندها</span>
                <div className="mode-switch mode-switch-full" role="group" aria-label="روش کشف پیوندها">
                  {DISCOVERY_MODES.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className={`mode-btn ${discoveryMode === item.value ? "is-active" : ""}`}
                      onClick={() => onChangeDiscoveryMode(item.value)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="lens-group">
                <div className="lens-heading-row">
                  <label htmlFor="similarity-slider" className="lens-heading">
                    حساسیت شباهت
                  </label>
                  <span className="slider-value-neon">
                    {toPersianDigits(Math.round(minSimilarity * 100))}٪
                  </span>
                </div>
                <div className="slider-track-wrap">
                  <span className="slider-end">ظریف‌تر</span>
                  <input
                    id="similarity-slider"
                    type="range"
                    min={0.72}
                    max={0.92}
                    step={0.01}
                    value={minSimilarity}
                    onChange={(e) => onChangeMinSimilarity(Number(e.target.value))}
                  />
                  <span className="slider-end">قوی‌تر</span>
                </div>
              </div>

              <GraphLensBar
                embedded
                filters={filters}
                dimensions={dimensions}
                concepts={concepts}
                focusNodeLabel={focusNodeLabel}
                onChangeFilters={onChangeFilters}
                onResetFilters={onResetFilters}
                onOpenDimensionManager={() => {
                  setControlsOpen(false);
                  onOpenDimensionManager();
                }}
              />
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
