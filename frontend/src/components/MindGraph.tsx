import cytoscape, { type Core, type EdgeSingular } from "cytoscape";
import { useEffect, useMemo, useRef } from "react";
import { toPersianDigits } from "../lib/jalali";
import type { DiscoveryMode, GraphEdge, GraphNode } from "../types";

interface MindGraphProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  discoveryMode: DiscoveryMode;
  onChangeDiscoveryMode: (mode: DiscoveryMode) => void;
  minSimilarity: number;
  onChangeMinSimilarity: (value: number) => void;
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

export function MindGraph({
  nodes,
  edges,
  discoveryMode,
  onChangeDiscoveryMode,
  minSimilarity,
  onChangeMinSimilarity,
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  onStartWriting,
}: MindGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const previousNodeSignatureRef = useRef<string>("");
  const onSelectNodeRef = useRef(onSelectNode);
  const onSelectEdgeRef = useRef(onSelectEdge);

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

  const hasNodes = nodes.length > 0;

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !hasNodes) {
      if (cyRef.current) {
        cyRef.current.destroy();
        cyRef.current = null;
        previousNodeSignatureRef.current = "";
      }
      return;
    }

    if (cyRef.current) return;

    const cy = cytoscape({
      container,
      minZoom: 0.35,
      maxZoom: 2.2,
      wheelSensitivity: 0.25,
      style: [
        {
          selector: "node",
          style: {
            "background-color": "#263044",
            "border-color": "#eae5dc",
            "border-width": 1.6,
            width: 24,
            height: 24,
            label: "data(label)",
            color: "#eae5dc",
            "font-family": "Vazirmatn, sans-serif",
            "font-size": 11,
            "text-valign": "bottom",
            "text-margin-y": 8,
            "text-wrap": "wrap",
            "text-max-width": "120px",
          },
        },
        {
          selector: "node[isException = 'true']",
          style: {
            "background-color": "#382f22",
            "border-color": "#d4a359",
            "border-width": 2.4,
            width: 27,
            height: 27,
          },
        },
        {
          selector: "node.is-selected",
          style: {
            "background-color": "#d4a359",
            "border-color": "#eae5dc",
            "border-width": 2.5,
            width: 30,
            height: 30,
          },
        },
        {
          selector: "node.is-dimmed",
          style: {
            opacity: 0.28,
          },
        },
        {
          selector: "edge",
          style: {
            "curve-style": "bezier",
            "control-point-step-size": 36,
            width: (edge: EdgeSingular) => {
              const sim = Number(edge.data("similarity") ?? 0.78);
              const ratio = Math.min(1, Math.max(0, (sim - 0.65) / 0.3));
              return 1.3 + ratio * 1.9;
            },
            "line-color": "#949ba8",
            "line-style": "dashed",
            "line-dash-pattern": [5, 5],
            opacity: (edge: EdgeSingular) => {
              const sim = Number(edge.data("similarity") ?? 0.78);
              const ratio = Math.min(1, Math.max(0, (sim - 0.65) / 0.3));
              return 0.4 + ratio * 0.45;
            },
          },
        },
        {
          selector: "edge[status = 'accepted']",
          style: {
            "line-style": "solid",
            "line-color": "data(color)",
            width: 2.5,
            opacity: 0.92,
            label: "data(edgeLabel)",
            color: "#eae5dc",
            "font-family": "Vazirmatn, sans-serif",
            "font-size": 10,
            "text-background-color": "#141923",
            "text-background-opacity": 0.85,
            "text-background-padding": "3px",
            "text-background-shape": "roundrectangle",
            "text-rotation": "none",
          },
        },
        {
          selector: "edge.is-selected",
          style: {
            "line-color": "#d4a359",
            width: 3.4,
            opacity: 1,
          },
        },
        {
          selector: "edge.is-dimmed",
          style: {
            opacity: 0.1,
          },
        },
      ],
    });

    cy.on("tap", "node", (event) => {
      onSelectNodeRef.current(event.target.id());
    });

    cy.on("tap", "edge", (event) => {
      onSelectEdgeRef.current(event.target.id());
    });

    cy.on("tap", (event) => {
      if (event.target === cy) {
        onSelectNodeRef.current(null);
        onSelectEdgeRef.current(null);
      }
    });

    cyRef.current = cy;
    return () => {
      cy.destroy();
      cyRef.current = null;
      previousNodeSignatureRef.current = "";
    };
  }, [hasNodes]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || nodes.length === 0) return;

    const nodeSignature = nodes.map((node) => `${node.id}:${node.label}:${node.is_exception}`).join("|");
    const structureChanged = nodeSignature !== previousNodeSignatureRef.current;

    const existingPositions = new Map<string, { x: number; y: number }>();
    cy.nodes().forEach((el) => {
      existingPositions.set(el.id(), el.position());
    });

    const nodeElements = nodes.map((node) => ({
      group: "nodes" as const,
      data: {
        id: node.id,
        label: node.label,
        isException: node.is_exception ? "true" : "false",
      },
      position: existingPositions.get(node.id),
    }));

    const edgeElements = visibleEdges.map((edge) => ({
      group: "edges" as const,
      data: {
        id: edge.id,
        source: edge.source_id,
        target: edge.target_id,
        status: edge.status,
        similarity: edge.similarity ?? 0.8,
        color: edge.dimension_color || "#d4a359",
        edgeLabel: edge.concept_name || edge.dimension_name || "",
      },
    }));

    cy.batch(() => {
      cy.elements().remove();
      cy.add([...nodeElements, ...edgeElements]);
    });

    if (structureChanged) {
      previousNodeSignatureRef.current = nodeSignature;
      const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (nodes.length === 1) {
        cy.layout({ name: "grid", rows: 1, fit: true, padding: 80 }).run();
        if (cy.zoom() > 1.2) cy.zoom(1.2);
        cy.center();
      } else {
        cy.layout({
          name: "cose",
          animate: !prefersReducedMotion,
          animationDuration: 450,
          nodeRepulsion: () => 9500,
          idealEdgeLength: () => 135,
          padding: 48,
          fit: true,
        }).run();
      }
    }
  }, [nodes, visibleEdges]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    cy.batch(() => {
      cy.elements().removeClass("is-selected is-dimmed");

      if (selectedEdgeId) {
        const edgeEl = cy.getElementById(selectedEdgeId);
        if (edgeEl.nonempty()) {
          cy.elements().addClass("is-dimmed");
          edgeEl.removeClass("is-dimmed").addClass("is-selected");
          edgeEl.connectedNodes().removeClass("is-dimmed").addClass("is-selected");
        }
        return;
      }

      if (selectedNodeId) {
        const nodeEl = cy.getElementById(selectedNodeId);
        if (nodeEl.nonempty()) {
          cy.elements().addClass("is-dimmed");
          nodeEl.removeClass("is-dimmed").addClass("is-selected");
          nodeEl.connectedEdges().removeClass("is-dimmed").addClass("is-selected");
          nodeEl.neighborhood("node").removeClass("is-dimmed");
        }
      }
    });
  }, [selectedNodeId, selectedEdgeId, visibleEdges]);

  const handleRelayout = () => {
    const cy = cyRef.current;
    if (!cy || nodes.length === 0) return;
    if (nodes.length === 1) {
      cy.center();
      return;
    }
    cy.layout({
      name: "cose",
      animate: true,
      animationDuration: 400,
      nodeRepulsion: () => 9500,
      idealEdgeLength: () => 135,
      padding: 48,
      fit: true,
    }).run();
  };

  return (
    <section className="graph-stage" aria-label="بوم گراف ذهن">
      <div className="graph-toolbar">
        <div className="slider-group">
          <div className="mode-switch" role="group" aria-label="روش کشف پیوندها">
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

          <label htmlFor="similarity-slider" className="slider-label">
            حساسیت ({toPersianDigits(Math.round(minSimilarity * 100))}٪)
          </label>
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

        <div className="graph-toolbar-meta">
          <span className="graph-summary">
            {nodes.length === 0
              ? "حافظه هنوز خالی است"
              : nodes.length === 1
                ? "۱ نوشته در بوم"
                : `${toPersianDigits(nodes.length)} نوشته، ${toPersianDigits(acceptedCount)} خط معنادار و ${toPersianDigits(suggestedCount)} خط خام`}
          </span>
          {nodes.length > 1 && (
            <button type="button" className="ghost-btn" onClick={handleRelayout}>
              چیدمان دوباره
            </button>
          )}
        </div>
      </div>

      {nodes.length === 0 ? (
        <div className="graph-empty">
          <p className="graph-empty-title">بوم آمادهٔ اولین گره است</p>
          <p className="graph-empty-copy">
            اولین دل‌نوشته‌ات را بنویس. از دومین نوشته به بعد، سیستم شباهت‌های پنهان را با خط‌های
            خام نشان می‌دهد.
          </p>
          {onStartWriting && (
            <button type="button" className="primary-btn" onClick={onStartWriting}>
              نوشتن اولین دل‌نوشته
            </button>
          )}
        </div>
      ) : (
        <div className="cy-wrapper">
          <div ref={containerRef} className="cy-canvas" />
          {nodes.length === 1 && (
            <p className="single-node-caption">
              اولین گره ثبت شد؛ با ثبت دومین دل‌نوشته، اولین رشته‌های شباهت پدیدار می‌شوند.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
