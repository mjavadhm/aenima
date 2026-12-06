import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type CameraTransform,
  type EdgeCurveGeometry,
  type SimNode,
  buildSimNodes,
  computeFitTransform,
  computeParallelEdgeGeometries,
  edgeSourceKey,
  edgeTargetKey,
  hitTestEdge,
  hitTestNode,
  stepForceSimulation,
  wrapPersianLabel,
} from "../lib/graphPhysics";
import { toPersianDigits } from "../lib/jalali";
import { hitTestGraphLabel, placeGraphLabels, type LabelMarker, type PlacedGraphLabel } from "../lib/graphLabels";
import { buildGraphHref } from "../lib/router";
import type {
  ConceptItem,
  DimensionItem,
  DiscoveryMode,
  GraphEdge,
  GraphFilterState,
  GraphNode,
  GraphViewMode,
} from "../types";
import { AppLink } from "./AppLink";
import { GraphLensBar, countActiveLenses } from "./GraphLensBar";

interface MindGraphProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  totalArchiveNodes: number;
  viewMode: GraphViewMode;
  onChangeViewMode: (mode: GraphViewMode) => void;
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
}

const NOTES_DISCOVERY_MODES: Array<{ value: DiscoveryMode; label: string }> = [
  { value: "whole_on_axes", label: "کل به محور" },
  { value: "whole", label: "کل به کل" },
];

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(56, 189, 248, ${alpha})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return `rgba(56, 189, 248, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function zoomAt(camera: CameraTransform, factor: number, x: number, y: number, isConceptGraph: boolean) {
  const scale = Math.max(isConceptGraph ? 0.16 : 0.35, Math.min(isConceptGraph ? 4 : 2.6, camera.scale * factor));
  const ratio = scale / camera.scale;
  camera.x = x - (x - camera.x) * ratio;
  camera.y = y - (y - camera.y) * ratio;
  camera.scale = scale;
}

export function MindGraph({
  nodes,
  edges,
  totalArchiveNodes,
  viewMode,
  onChangeViewMode,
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
}: MindGraphProps) {
  const [controlsOpen, setControlsOpen] = useState(false);
  const isConceptGraph = viewMode === "hubs" || viewMode === "shared";

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const topControlsRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const sizeRef = useRef({ width: 0, height: 0, topPad: 56, bottomPad: 92, verticalStretch: 1 });
  const conceptViewRef = useRef(isConceptGraph);

  const simNodesRef = useRef<SimNode[]>([]);
  const edgesRef = useRef<GraphEdge[]>([]);
  const edgeGeomsRef = useRef<EdgeCurveGeometry[]>([]);
  const displayCoordsRef = useRef<Array<{ node: SimNode; x: number; y: number }>>([]);
  const graphLabelsRef = useRef<PlacedGraphLabel[]>([]);
  const labelWidthsRef = useRef(new Map<string, number>());
  const prevNodeSignatureRef = useRef<string>("");

  const cameraRef = useRef<CameraTransform>({ x: 0, y: 0, scale: 1 });
  const targetCameraRef = useRef<CameraTransform | null>(null);
  const hasCenteredRef = useRef(false);

  const selectedNodeIdRef = useRef<string | null>(selectedNodeId);
  const selectedEdgeIdRef = useRef<string | null>(selectedEdgeId);
  const focusNodeIdRef = useRef<string | null>(filters.focusNodeId);
  const draggedNodeIdRef = useRef<string | null>(null);
  const rafIdRef = useRef<number>(0);

  const onSelectNodeRef = useRef(onSelectNode);
  const onSelectEdgeRef = useRef(onSelectEdge);

  const visibleEdges = useMemo(
    () =>
      edges.filter((edge) =>
        isConceptGraph
          ? true
          : viewMode === "chunks"
          ? edge.discovery_mode === "chunk_to_chunk" && (edge.similarity ?? 0) >= minSimilarity
          : edge.status === "accepted" ||
            ((edge.discovery_mode ?? "whole") === discoveryMode &&
              (edge.similarity ?? 0) >= minSimilarity)
      ),
    [edges, isConceptGraph, viewMode, discoveryMode, minSimilarity]
  );

  const acceptedCount = useMemo(
    () => visibleEdges.filter((edge) => edge.status === "accepted").length,
    [visibleEdges]
  );
  const suggestedCount = visibleEdges.length - acceptedCount;
  const activeLensCount = countActiveLenses(filters, viewMode);
  const hasActiveLenses = activeLensCount > 0 || Boolean(filters.focusNodeId);
  const activeModeLabel =
    viewMode === "shared"
      ? "پیوند مستقیم"
      : viewMode === "hubs"
      ? "هاب حس‌ها"
      : viewMode === "chunks"
      ? "چانک به چانک"
      : NOTES_DISCOVERY_MODES.find((item) => item.value === discoveryMode)?.label ?? "کل به محور";

  const fitToStage = useCallback((simNodes: SimNode[]) => {
    const { width, height, topPad, bottomPad, verticalStretch } = sizeRef.current;
    const projected = verticalStretch === 1 ? simNodes : simNodes.map((node) => ({
      ...node, y: node.y * verticalStretch,
    }));
    return conceptViewRef.current
      ? computeFitTransform(projected, width, height, topPad, bottomPad, 0.16)
      : computeFitTransform(simNodes, width, height);
  }, []);

  const drawGraph = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { width, height, topPad, bottomPad, verticalStretch } = sizeRef.current;
    if (width <= 0 || height <= 0) return;

    const dpr = canvas.width / Math.max(1, width);
    const cam = cameraRef.current;
    const simNodes = simNodesRef.current;
    const currentEdges = edgesRef.current;
    const isConceptGraph = conceptViewRef.current;
    const labelMarkers: LabelMarker[] = [];

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Pure #000000 background — clean, crisp, distraction-free
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);

    const displayCoords: Array<{ node: SimNode; x: number; y: number }> = [];
    const coordMap = new Map<string, { x: number; y: number }>();
    const hueMap = new Map<string, string>();
    for (const node of simNodes) {
      const y = isConceptGraph ? node.y * verticalStretch : node.y;
      displayCoords.push({ node, x: node.x, y });
      coordMap.set(node.id, { x: node.x, y });
      hueMap.set(node.id, node.hue);
    }
    displayCoordsRef.current = displayCoords;

    const geoms = computeParallelEdgeGeometries(currentEdges, coordMap, hueMap);
    edgeGeomsRef.current = geoms;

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
        litNodes.add(edgeSourceKey(target.edge));
        litNodes.add(edgeTargetKey(target.edge));
      }
    } else if (selNodeId) {
      litNodes.add(selNodeId);
      for (const g of geoms) {
        const sKey = edgeSourceKey(g.edge);
        const tKey = edgeTargetKey(g.edge);
        if (sKey === selNodeId || tKey === selNodeId) {
          litEdges.add(g.edge.id);
          litNodes.add(sKey);
          litNodes.add(tKey);
        }
      }
      const adjacentHubs = new Set(
        simNodes.filter((node) => node.isConcept && litNodes.has(node.id)).map((node) => node.id)
      );
      if (adjacentHubs.size > 0) {
        for (const g of geoms) {
          const source = edgeSourceKey(g.edge);
          const target = edgeTargetKey(g.edge);
          if (adjacentHubs.has(source) || adjacentHubs.has(target)) {
            litEdges.add(g.edge.id);
            litNodes.add(source);
            litNodes.add(target);
          }
        }
      }
    }

    ctx.translate(cam.x, cam.y);
    ctx.scale(cam.scale, cam.scale);

    // 1. Edges: ultra-thin solid curved gradient filaments (inspired by Gephi constellations)
    for (const geom of geoms) {
      const isAccepted = geom.edge.status === "accepted";
      const isSelected = selEdgeId === geom.edge.id;
      const isLit = !hasHighlight || litEdges.has(geom.edge.id);
      const simNorm = Math.min(1, Math.max(0, (geom.similarity - 0.72) / 0.2));

      const baseAlpha = !isLit ? 0.12 : isSelected ? 0.98
        : isConceptGraph ? (hasHighlight ? 0.74 : 0.48) : isAccepted ? 0.88 : 0.34 + simNorm * 0.36;
      const lineWidth = isConceptGraph
        ? (isSelected ? 2.2 : 1.15) / cam.scale
        : isSelected ? 2.1 : isAccepted ? 1.45 : 0.85 + simNorm * 0.5;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(geom.sx, geom.sy);
      ctx.quadraticCurveTo(geom.cx, geom.cy, geom.tx, geom.ty);

      if (isAccepted || isSelected) {
        const solidColor = isSelected ? "#ffffff" : geom.color;
        if (!isConceptGraph || isSelected) {
          ctx.strokeStyle = hexToRgba(solidColor, baseAlpha * 0.2);
          ctx.lineWidth = lineWidth + (isConceptGraph ? 3 / cam.scale : 3);
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.moveTo(geom.sx, geom.sy);
        ctx.quadraticCurveTo(geom.cx, geom.cy, geom.tx, geom.ty);
        ctx.strokeStyle = hexToRgba(solidColor, baseAlpha);
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      } else {
        const grad = ctx.createLinearGradient(geom.sx, geom.sy, geom.tx, geom.ty);
        grad.addColorStop(0, hexToRgba(geom.sourceHue, baseAlpha));
        grad.addColorStop(1, hexToRgba(geom.targetHue, baseAlpha));
        ctx.strokeStyle = grad;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      }
      ctx.restore();

      if (!isConceptGraph && isAccepted && geom.label && isLit) {
        ctx.save();
        ctx.direction = "rtl";
        ctx.font = '500 10px "Vazirmatn", sans-serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const metrics = ctx.measureText(geom.label);
        const padX = 6;
        const pillW = metrics.width + padX * 2;
        const pillH = 18;

        ctx.fillStyle = "rgba(0, 0, 0, 0.86)";
        ctx.strokeStyle = hexToRgba(geom.color, 0.52);
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.roundRect(geom.midX - pillW / 2, geom.midY - pillH / 2, pillW, pillH, 6);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#f4f4f5";
        ctx.fillText(geom.label, geom.midX, geom.midY + 0.5);
        ctx.restore();
      }
    }

    // 2. Nodes: tiny luminous pinpoint stars with bright core and clean color halo
    for (const item of displayCoords) {
      const { node, x, y } = item;
      const isSelected = selNodeId === node.id;
      const isFocused = focNodeId === node.id;
      const isLit = !hasHighlight || litNodes.has(node.id);
      const alpha = isLit ? 1 : 0.2;

      const markerRadius = isConceptGraph
        ? Math.min(11, Math.max(node.isConcept ? 5.5 : 4.5, node.radius * cam.scale)) / cam.scale
        : node.radius;
      const r = markerRadius * (isSelected || isFocused ? 1.25 : 1);
      const hue = node.hue;

      ctx.save();
      ctx.globalAlpha = alpha;

      // Soft pinpoint bloom directly into black void (threads meet nodes cleanly)
      const bloomRadius = r * (isSelected ? 3.8 : 3.0);
      const bloom = ctx.createRadialGradient(x, y, 0, x, y, bloomRadius);
      bloom.addColorStop(0, hexToRgba(hue, isSelected ? 0.55 : 0.36));
      bloom.addColorStop(0.5, hexToRgba(hue, 0.1));
      bloom.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = bloom;
      ctx.beginPath();
      ctx.arc(x, y, bloomRadius, 0, Math.PI * 2);
      ctx.fill();

      // Jewel body + crisp pinpoint core
      ctx.fillStyle = isSelected ? "#ffffff" : hue;
      ctx.beginPath();
      if (node.isConcept) {
        ctx.moveTo(x, y - r * 1.35);
        ctx.lineTo(x + r * 1.35, y);
        ctx.lineTo(x, y + r * 1.35);
        ctx.lineTo(x - r * 1.35, y);
        ctx.closePath();
      } else {
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();

      ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
      ctx.beginPath();
      ctx.arc(x, y, Math.max(isConceptGraph ? 1.3 / cam.scale : 1.5, r * 0.42), 0, Math.PI * 2);
      ctx.fill();

      // Thin accent ring for exceptions or selection/focus
      if (node.isException) {
        ctx.strokeStyle = hexToRgba("#fbbf24", 0.88);
        ctx.lineWidth = isConceptGraph ? 1.1 / cam.scale : 1.1;
        ctx.beginPath();
        ctx.arc(x, y, r + (isConceptGraph ? 3 / cam.scale : 3), 0, Math.PI * 2);
        ctx.stroke();
      }
      if (isSelected || isFocused) {
        ctx.strokeStyle = isSelected ? "#ffffff" : hexToRgba(hue, 0.9);
        ctx.lineWidth = isConceptGraph ? 1.2 / cam.scale : 1.2;
        ctx.beginPath();
        ctx.arc(x, y, r + (node.isException ? 5.5 : 3.8) / (isConceptGraph ? cam.scale : 1), 0, Math.PI * 2);
        ctx.stroke();
      }

      // Quiet clean Persian micro-label
      if (isConceptGraph) {
        labelMarkers.push({
          id: node.id,
          text: node.label,
          x: cam.x + x * cam.scale,
          y: cam.y + y * cam.scale,
          radius: r * cam.scale * (node.isConcept ? 1.35 : 1) + (isSelected || isFocused ? 4 : 1),
          color: node.hue,
          degree: node.degree,
          isConcept: node.isConcept,
          priority: isSelected || isFocused ? 2 : hasHighlight ? (isLit ? 1 : -1) : 0,
        });
      } else {
        const lines = wrapPersianLabel(node.label, 16);
        ctx.direction = "rtl";
        ctx.font = '400 10.5px "Vazirmatn", sans-serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillStyle = isSelected ? "#ffffff" : isLit && hasHighlight ? "#e4e4e7" : "#9ca3af";
        const labelTop = y + r + 8;
        lines.forEach((line, lineIdx) => {
          ctx.fillText(line, x, labelTop + lineIdx * 15);
        });
      }

      ctx.restore();
    }

    ctx.restore();
    graphLabelsRef.current = [];
    if (!isConceptGraph) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.direction = "rtl";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const cache = labelWidthsRef.current;
    const labels = placeGraphLabels(
      labelMarkers,
      { x: 8, y: topPad, width: width - 16, height: height - topPad - bottomPad },
      cam.scale >= 0.75,
      (font, text) => {
        const key = `${font}\u0000${text}`;
        const cached = cache.get(key);
        if (cached !== undefined) return cached;
        ctx.font = font;
        const measured = ctx.measureText(text).width;
        cache.set(key, measured);
        return measured;
      },
    );
    graphLabelsRef.current = labels;
    for (const label of labels) {
      const { marker } = label;
      const toX = Math.max(label.x, Math.min(marker.x, label.x + label.width));
      const toY = Math.max(label.y, Math.min(marker.y, label.y + label.height));
      const dx = toX - marker.x;
      const dy = toY - marker.y;
      const length = Math.hypot(dx, dy);
      if (length > marker.radius) {
        ctx.beginPath();
        ctx.moveTo(marker.x + dx * marker.radius / length, marker.y + dy * marker.radius / length);
        ctx.lineTo(toX, toY);
        ctx.strokeStyle = hexToRgba(marker.color, label.primary ? 0.85 : 0.48);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.roundRect(label.x, label.y, label.width, label.height, 5);
      ctx.fillStyle = label.primary ? "#16121c" : "rgba(5, 5, 8, 0.92)";
      ctx.fill();
      if (label.primary) {
        ctx.strokeStyle = "rgba(192, 132, 252, 0.55)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.fillStyle = label.primary ? "#ffffff" : marker.isConcept ? "#f4f4f5" : "#c3c6cf";
      ctx.font = label.font;
      label.lines.forEach((line, index) => ctx.fillText(
        line, label.x + label.width / 2, label.y + 3 + (index + 0.5) * label.lineHeight,
      ));
    }
    ctx.restore();
  }, []);

  const scheduleMotionLoop = useCallback(() => {
    if (rafIdRef.current) return;

    const tick = () => {
      const simNodes = simNodesRef.current;
      const dragging = draggedNodeIdRef.current;
      const hasVelocity = simNodes.some(
        (n) => Math.abs(n.vx) > 0.04 || Math.abs(n.vy) > 0.04
      );

      if (dragging || hasVelocity) {
        stepForceSimulation(simNodes, edgesRef.current, 1, dragging, conceptViewRef.current);
      }

      const targetCam = targetCameraRef.current;
      let camMoving = false;
      if (targetCam) {
        const cam = cameraRef.current;
        cam.x += (targetCam.x - cam.x) * 0.18;
        cam.y += (targetCam.y - cam.y) * 0.18;
        cam.scale += (targetCam.scale - cam.scale) * 0.18;
        if (
          Math.abs(targetCam.x - cam.x) < 0.5 &&
          Math.abs(targetCam.y - cam.y) < 0.5 &&
          Math.abs(targetCam.scale - cam.scale) < 0.004
        ) {
          cameraRef.current = { ...targetCam };
          targetCameraRef.current = null;
        } else {
          camMoving = true;
        }
      }

      drawGraph();

      if (
        dragging ||
        camMoving ||
        simNodes.some((n) => Math.abs(n.vx) > 0.04 || Math.abs(n.vy) > 0.04)
      ) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        rafIdRef.current = 0;
      }
    };

    rafIdRef.current = requestAnimationFrame(tick);
  }, [drawGraph]);

  useEffect(() => {
    selectedNodeIdRef.current = selectedNodeId;
    drawGraph();
  }, [selectedNodeId, drawGraph]);

  useEffect(() => {
    selectedEdgeIdRef.current = selectedEdgeId;
    drawGraph();
  }, [selectedEdgeId, drawGraph]);

  useEffect(() => {
    focusNodeIdRef.current = filters.focusNodeId;
    drawGraph();
  }, [filters.focusNodeId, drawGraph]);

  useEffect(() => {
    onSelectNodeRef.current = onSelectNode;
  }, [onSelectNode]);

  useEffect(() => {
    onSelectEdgeRef.current = onSelectEdge;
  }, [onSelectEdge]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    void document.fonts.ready.then(() => {
      if (active) {
        labelWidthsRef.current.clear();
        drawGraph();
      }
    });
    return () => { active = false; };
  }, [drawGraph]);

  // Rebuild simulation nodes & warm-start when data changes
  useEffect(() => {
    const viewChanged = conceptViewRef.current !== isConceptGraph;
    conceptViewRef.current = isConceptGraph;
    if (viewChanged) {
      hasCenteredRef.current = false;
      targetCameraRef.current = null;
    }
    edgesRef.current = visibleEdges;
    if (nodes.length === 0) {
      simNodesRef.current = [];
      edgeGeomsRef.current = [];
      graphLabelsRef.current = [];
      prevNodeSignatureRef.current = "";
      hasCenteredRef.current = false;
      return;
    }

    const prevMap = new Map(viewChanged ? [] : simNodesRef.current.map((n) => [n.id, n]));
    const nextSimNodes = buildSimNodes(nodes, visibleEdges, prevMap, isConceptGraph);
    const nodeSignature = JSON.stringify([
      viewMode,
      nodes.map((n) => [n.id, n.is_exception, n.impact]),
      isConceptGraph ? visibleEdges.map((edge) => edge.id).sort() : [],
    ]);
    const structureChanged = viewChanged || nodeSignature !== prevNodeSignatureRef.current;

    if (structureChanged) {
      prevNodeSignatureRef.current = nodeSignature;
      stepForceSimulation(nextSimNodes, visibleEdges, 140, null, isConceptGraph);
      nextSimNodes.forEach((n) => {
        n.vx = 0;
        n.vy = 0;
      });
      const { width, height } = sizeRef.current;
      if (width > 0 && height > 0) {
        const fit = fitToStage(nextSimNodes);
        if (!hasCenteredRef.current) {
          cameraRef.current = fit;
          targetCameraRef.current = null;
          hasCenteredRef.current = true;
        } else {
          targetCameraRef.current = fit;
          scheduleMotionLoop();
        }
      }
    } else if (!isConceptGraph) {
      stepForceSimulation(nextSimNodes, visibleEdges, 28);
      nextSimNodes.forEach((n) => {
        n.vx = 0;
        n.vy = 0;
      });
    }

    simNodesRef.current = nextSimNodes;
    drawGraph();
  }, [nodes, visibleEdges, viewMode, isConceptGraph, drawGraph, fitToStage, scheduleMotionLoop]);

  // Observe canvas container resize cleanly
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const canvas = canvasRef.current;
    if (!wrapper || !canvas || nodes.length === 0) return;

    const updateSize = () => {
      const rect = wrapper.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const previous = sizeRef.current;
      const headerBottom = topControlsRef.current?.getBoundingClientRect().bottom ?? rect.top + 48;
      const dockTop = dockRef.current?.getBoundingClientRect().top ?? rect.bottom - 56;
      const topPad = Math.max(56, headerBottom - rect.top + 8);
      const bottomPad = Math.max(56, rect.bottom - dockTop + 8);
      const verticalStretch = conceptViewRef.current && rect.width > 0
        ? Math.min(1.85, Math.max(1, (rect.height - topPad - bottomPad) / rect.width))
        : 1;
      sizeRef.current = { width: rect.width, height: rect.height, topPad, bottomPad, verticalStretch };
      const nextWidth = Math.max(1, Math.floor(rect.width * dpr));
      const nextHeight = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== nextWidth) canvas.width = nextWidth;
      if (canvas.height !== nextHeight) canvas.height = nextHeight;

      if (
        (!hasCenteredRef.current || Math.abs(verticalStretch - previous.verticalStretch) > 0.08)
        && simNodesRef.current.length > 0 && rect.width > 0
      ) {
        cameraRef.current = fitToStage(simNodesRef.current);
        targetCameraRef.current = null;
        hasCenteredRef.current = true;
      } else if (conceptViewRef.current && previous.width > 0 && rect.width > 0) {
        const dx = (rect.width - previous.width) / 2;
        const dy = (rect.height + topPad - bottomPad - previous.height - previous.topPad + previous.bottomPad) / 2;
        cameraRef.current.x += dx;
        cameraRef.current.y += dy;
        if (targetCameraRef.current) {
          targetCameraRef.current.x += dx;
          targetCameraRef.current.y += dy;
        }
      }
      drawGraph();
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(wrapper);
    if (topControlsRef.current) observer.observe(topControlsRef.current);
    if (dockRef.current) observer.observe(dockRef.current);
    return () => observer.disconnect();
  }, [nodes.length, viewMode, drawGraph, fitToStage]);

  // Multi-touch Pinch + Pan + Drag + Generous Tap Hit-Testing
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
    let didPinch = false;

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
        didPinch = true;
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
        didPinch = false;

        const world = toWorld(local.x, local.y);
        const hitNode = hitTestNode(
          world.x,
          world.y,
          displayCoordsRef.current,
          cameraRef.current.scale
        );
        if (hitNode && !hitTestGraphLabel(local.x, local.y, graphLabelsRef.current)) {
          draggedNodeIdRef.current = hitNode.id;
          gestureMode = "node";
          scheduleMotionLoop();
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
          zoomAt(cam, zoomFactor, center.x, center.y, conceptViewRef.current);
          cam.x += center.x - pinchLastCenter.x;
          cam.y += center.y - pinchLastCenter.y;
          drawGraph();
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
          target.y += dy / cameraRef.current.scale / sizeRef.current.verticalStretch;
          scheduleMotionLoop();
        }
      } else if (gestureMode === "pan") {
        cameraRef.current.x += dx;
        cameraRef.current.y += dy;
        drawGraph();
      }
    };

    const handlePointerUpOrCancel = (e: PointerEvent) => {
      const local = toLocal(e.clientX, e.clientY);
      const wasTap =
        e.type === "pointerup" && !didPinch &&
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
          const hitLabel = hitTestGraphLabel(local.x, local.y, graphLabelsRef.current);
          const hitNode =
            (clickedNodeId
              ? simNodesRef.current.find((n) => n.id === clickedNodeId) ?? null
              : null) ??
            hitTestNode(world.x, world.y, displayCoordsRef.current, cameraRef.current.scale);

          if (hitLabel || hitNode) {
            onSelectNodeRef.current(hitLabel?.marker.id ?? hitNode?.id ?? null);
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
      zoomAt(cam, zoomFactor, local.x, local.y, conceptViewRef.current);
      drawGraph();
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
  }, [nodes.length, drawGraph, scheduleMotionLoop]);

  const handleRelayout = () => {
    const simNodes = simNodesRef.current;
    if (simNodes.length === 0) return;

    simNodes.forEach((n, idx) => {
      const a = (idx / simNodes.length) * Math.PI * 2 + 0.4;
      n.vx += Math.cos(a) * 10;
      n.vy += Math.sin(a) * 10;
    });
    stepForceSimulation(simNodes, edgesRef.current, 60, null, conceptViewRef.current);

    const { width, height } = sizeRef.current;
    if (width > 0 && height > 0) {
      targetCameraRef.current = fitToStage(simNodes);
    }
    scheduleMotionLoop();
  };

  function handleZoom(factor: number) {
    const { width, height, topPad, bottomPad } = sizeRef.current;
    targetCameraRef.current = null;
    zoomAt(cameraRef.current, factor, width / 2, (height + topPad - bottomPad) / 2, conceptViewRef.current);
    drawGraph();
  }

  function handleFit() {
    cameraRef.current = fitToStage(simNodesRef.current);
    targetCameraRef.current = null;
    drawGraph();
  }

  const notesDiscoveryMode = discoveryMode === "whole" ? "whole" : "whole_on_axes";

  return (
    <section className={`graph-stage${isConceptGraph ? " hub-graph-stage" : ""}`} aria-label="بوم گراف ذهن">
      <div ref={topControlsRef} className="graph-floating-top">
        <div className="graph-top-row">
          <AppLink
            to={buildGraphHref({ viewMode, notesDiscoveryMode })}
            className="graph-brand-minimal graph-brand-link"
          >
            <span className="graph-brand-name">Ænima</span>
            {totalArchiveNodes > 0 && (
              <span className="graph-brand-meta">
                {toPersianDigits(nodes.length)} {viewMode === "chunks" ? "تکه" : viewMode === "hubs" ? "گره" : "نوشته"} ·{" "}
                {toPersianDigits(acceptedCount + suggestedCount)} خط
              </span>
            )}
          </AppLink>

          <div className="view-switch-floating" role="group" aria-label="نمای گره‌های گراف">
            <AppLink
              to={buildGraphHref({ viewMode: "hubs" })}
              className={`view-switch-btn ${viewMode === "hubs" ? "is-active" : ""}`}
              onNavigate={() => onChangeViewMode("hubs")}
            >
              هاب حس‌ها
            </AppLink>
            <AppLink
              to={buildGraphHref({ viewMode: "shared" })}
              className={`view-switch-btn ${viewMode === "shared" ? "is-active" : ""}`}
              onNavigate={() => onChangeViewMode("shared")}
            >
              پیوند مستقیم
            </AppLink>
            <select
              aria-label="نماهای قدیمی"
              className={`view-switch-btn graph-archive-view${isConceptGraph ? "" : " is-active"}`}
              value={isConceptGraph ? "" : viewMode}
              onChange={(event) => {
                const next = event.target.value;
                if (next === "notes" || next === "chunks") onChangeViewMode(next);
              }}
            >
              <option value="" disabled>قدیمی</option>
              <option value="notes">گراف قدیمی</option>
              <option value="chunks">تکه‌های قدیمی</option>
            </select>
          </div>
        </div>

        {isConceptGraph && nodes.length > 0 && (
          <select
            className="graph-hub-picker select-input" aria-label="باز کردن گره"
            value="" onChange={(event) => {
              if (event.target.value) onSelectNode(event.target.value);
            }}
          >
            <option value="">{viewMode === "shared" ? "باز کردن نوشته" : "باز کردن حس یا نوشته"}</option>
            {viewMode === "hubs" && (
              <optgroup label="حس‌ها">
                {nodes.filter((node) => node.type === "concept").map((node) =>
                  <option key={node.id} value={node.id}>{node.label}</option>
                )}
              </optgroup>
            )}
            <optgroup label="نوشته‌ها">
              {nodes.filter((node) => node.type !== "concept").map((node) =>
                <option key={node.id} value={node.id}>{node.label}</option>
              )}
            </optgroup>
          </select>
        )}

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
                {isConceptGraph
                  ? "یک نوشته ثبت کن، خط‌های مربوط رو بسته کن و بسته رو به یک حس وصل کن."
                  : "این نما پیوندهای ذخیره‌شدهٔ گراف قدیمی رو نشون می‌ده."}
              </p>
              <AppLink to="/write" className="primary-btn">
                نوشتن اولین دل‌نوشته
              </AppLink>
            </>
          )}
        </div>
      ) : (
        <div ref={wrapperRef} className="cy-wrapper">
          <canvas ref={canvasRef} className="cy-canvas" aria-label="گره‌ها و اتصال‌های گراف" />
          {isConceptGraph && acceptedCount === 0 && (
            <p className="single-node-caption">
              {viewMode === "shared"
                ? "پیوند مستقیم وقتی ظاهر می‌شه که دو نوشته به یک حس مشترک وصل باشن."
                : "برای ساخت اولین پیوند، یک نوشته رو باز کن و بسته‌ای از خط‌هاش رو به یک حس وصل کن."}
            </p>
          )}
        </div>
      )}

      <div ref={dockRef} className="graph-floating-dock">
        <button
          type="button"
          className={`dock-pill ${controlsOpen || activeLensCount > 0 ? "is-active" : ""}`}
          onClick={() => setControlsOpen((prev) => !prev)}
        >
          <span>{activeModeLabel}</span>
          {viewMode !== "shared" && (
            <>
              <span className="dock-sep">·</span>
              <span>{toPersianDigits(Math.round(minSimilarity * 100))}٪</span>
            </>
          )}
          {activeLensCount > 0 && (
            <span className="dock-lens-badge">{toPersianDigits(activeLensCount)} لنز</span>
          )}
        </button>

        {nodes.length > 1 && (
          <button type="button" className="dock-pill" onClick={handleRelayout}>
            چیدمان
          </button>
        )}
        {isConceptGraph && nodes.length > 0 && (
          <div className="graph-zoom" role="group" aria-label="بزرگ‌نمایی گراف">
            <button type="button" aria-label="بزرگ‌نمایی" title="بزرگ‌نمایی" onClick={() => handleZoom(1.3)}>+</button>
            <button type="button" aria-label="کوچک‌نمایی" title="کوچک‌نمایی" onClick={() => handleZoom(1 / 1.3)}>−</button>
            <button type="button" aria-label="نمای کلی گراف" title="نمای کلی گراف" onClick={handleFit}>◎</button>
          </div>
        )}
      </div>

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
                  {isConceptGraph
                    ? `${toPersianDigits(nodes.length)} ${viewMode === "shared" ? "نوشته" : "گره"} · ${toPersianDigits(acceptedCount)} اتصال تأییدشده`
                    : viewMode === "chunks"
                    ? `${toPersianDigits(nodes.length)} تکه · ${toPersianDigits(visibleEdges.length)} پیوند معنایی`
                    : `${toPersianDigits(nodes.length)} نوشته · ${toPersianDigits(acceptedCount)} خط معنادار · ${toPersianDigits(suggestedCount)} خط خام`}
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
              {isConceptGraph ? null : viewMode === "notes" ? (
                <div className="lens-group">
                  <span className="lens-heading">نمایش پیوندهای قدیمی</span>
                  <div className="mode-switch mode-switch-two" role="group" aria-label="نوع پیوندهای قدیمی">
                    {NOTES_DISCOVERY_MODES.map((item) => (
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
              ) : (
                <div className="lens-group">
                  <span className="lens-heading">تکه‌های قدیمی</span>
                  <p className="lens-muted-copy">
                    هر تکه یک گره است و خط‌ها پیشنهادهای ذخیره‌شدهٔ چانک به چانک‌اند.
                  </p>
                </div>
              )}

              <div className="lens-group">
                <div className="lens-heading-row">
                  <label htmlFor="similarity-slider" className="lens-heading">
                    {isConceptGraph ? "حساسیت پیشنهادها" : "حساسیت شباهت"}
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
                    min={isConceptGraph ? 0.55 : 0.72}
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
                viewMode={viewMode}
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
