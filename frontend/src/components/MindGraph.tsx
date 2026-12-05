import cytoscape, { type Core, type EdgeSingular } from "cytoscape";
import { useEffect, useMemo, useRef } from "react";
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
            "background-color": "#050910",
            "border-color": "#38e8ff",
            "border-width": 1.8,
            "underlay-color": "#00f0ff",
            "underlay-padding": 3,
            "underlay-opacity": 0.08,
            width: 24,
            height: 24,
            label: "data(label)",
            color: "#f2f6ff",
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
            "background-color": "#1a1102",
            "border-color": "#ffbe3b",
            "border-width": 2.4,
            "underlay-color": "#ffbe3b",
            "underlay-padding": 4,
            "underlay-opacity": 0.16,
            width: 27,
            height: 27,
          },
        },
        {
          selector: "node.is-selected",
          style: {
            "background-color": "#00f0ff",
            "border-color": "#ffffff",
            "border-width": 2.5,
            "underlay-color": "#00f0ff",
            "underlay-padding": 7,
            "underlay-opacity": 0.3,
            width: 30,
            height: 30,
          },
        },
        {
          selector: "node.is-focused",
          style: {
            "background-color": "#071b24",
            "border-color": "#00f0ff",
            "border-width": 3.2,
            "underlay-color": "#00f0ff",
            "underlay-padding": 9,
            "underlay-opacity": 0.34,
            width: 32,
            height: 32,
          },
        },
        {
          selector: "node.is-dimmed",
          style: {
            opacity: 0.24,
          },
        },
        {
          selector: "edge",
          style: {
            "curve-style": "bezier",
            "control-point-step-size": 36,
            width: (edge: EdgeSingular) => {
              const sim = Number(edge.data("similarity") ?? 0.78);
              const ratio = Math.min(1, Math.max(0, (sim - 0.72) / 0.2));
              return 1.3 + ratio * 1.9;
            },
            "line-color": "#00f0ff",
            "line-style": "dashed",
            "line-dash-pattern": [5, 5],
            opacity: (edge: EdgeSingular) => {
              const sim = Number(edge.data("similarity") ?? 0.78);
              const ratio = Math.min(1, Math.max(0, (sim - 0.72) / 0.2));
              return 0.35 + ratio * 0.55;
            },
          },
        },
        {
          selector: "edge[status = 'accepted']",
          style: {
            "line-style": "solid",
            "line-color": "data(color)",
            "underlay-color": "data(color)",
            "underlay-padding": 2,
            "underlay-opacity": 0.16,
            width: 2.5,
            opacity: 0.95,
            label: "data(edgeLabel)",
            color: "#f2f6ff",
            "font-family": "Vazirmatn, sans-serif",
            "font-size": 10,
            "text-background-color": "#000000",
            "text-background-opacity": 0.88,
            "text-background-padding": "3px",
            "text-background-shape": "roundrectangle",
            "text-rotation": "none",
          },
        },
        {
          selector: "edge.is-selected",
          style: {
            "line-color": "#00f0ff",
            "underlay-color": "#00f0ff",
            "underlay-padding": 4,
            "underlay-opacity": 0.28,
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
        color: edge.dimension_color || "#00f0ff",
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
      cy.elements().removeClass("is-selected is-dimmed is-focused");

      if (filters.focusNodeId) {
        const focusEl = cy.getElementById(filters.focusNodeId);
        if (focusEl.nonempty()) {
          focusEl.addClass("is-focused");
        }
      }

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
  }, [selectedNodeId, selectedEdgeId, filters.focusNodeId, visibleEdges]);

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

  const hasActiveLenses = countActiveLenses(filters) > 0 || Boolean(filters.focusNodeId);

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

          <div className="slider-row">
            <label htmlFor="similarity-slider" className="slider-label">
              حساسیت ({toPersianDigits(Math.round(minSimilarity * 100))}٪)
            </label>
            <div className="slider-track-wrap">
              <span className="slider-end">ظریف</span>
              <input
                id="similarity-slider"
                type="range"
                min={0.72}
                max={0.92}
                step={0.01}
                value={minSimilarity}
                onChange={(e) => onChangeMinSimilarity(Number(e.target.value))}
              />
              <span className="slider-end">قوی</span>
            </div>
          </div>
        </div>

        <div className="graph-toolbar-meta">
          <span className="graph-summary">
            {totalArchiveNodes === 0
              ? "حافظه هنوز خالی است"
              : nodes.length === 0
                ? "موردی با لنز فعلی پیدا نشد"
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

      <GraphLensBar
        filters={filters}
        dimensions={dimensions}
        concepts={concepts}
        focusNodeLabel={focusNodeLabel}
        onChangeFilters={onChangeFilters}
        onResetFilters={onResetFilters}
        onOpenDimensionManager={onOpenDimensionManager}
      />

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
                خام نشان می‌دهد.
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
