import { useCallback, useEffect, useMemo, useState } from "react";
import { DimensionManagerModal } from "./components/DimensionManagerModal";
import { InspectorPanel } from "./components/InspectorPanel";
import { MindGraph } from "./components/MindGraph";
import { NoteComposer } from "./components/NoteComposer";
import { NoteListPanel } from "./components/NoteListPanel";
import {
  fetchConcepts,
  fetchDimensions,
  fetchGraph,
  fetchHealth,
  fetchNotes,
  syncMissingEmbeddings,
} from "./lib/api";
import { toPersianDigits } from "./lib/jalali";
import type {
  ConceptItem,
  DimensionItem,
  DiscoveryMode,
  GraphFilterState,
  GraphResponse,
  HealthResponse,
  NoteItem,
} from "./types";

type DeskTab = "write" | "archive";
type MobileView = "graph" | "desk";

const DEFAULT_FILTERS: GraphFilterState = {
  status: "all",
  dimensionIds: [],
  conceptIds: [],
  filterLogic: "or",
  fromOccurred: null,
  toOccurred: null,
  exceptionOnly: false,
  hideIsolated: false,
  focusNodeId: null,
  focusDepth: 1,
};

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [dimensions, setDimensions] = useState<DimensionItem[]>([]);
  const [concepts, setConcepts] = useState<ConceptItem[]>([]);
  const [graph, setGraph] = useState<GraphResponse>({
    nodes: [],
    edges: [],
    meta: { total_nodes: 0, embedded_nodes: 0, missing_embeddings: 0 },
  });
  const [discoveryMode, setDiscoveryMode] = useState<DiscoveryMode>("chunk_on_axes");
  const [minSimilarity, setMinSimilarity] = useState(0.78);
  const [filters, setFilters] = useState<GraphFilterState>(DEFAULT_FILTERS);
  const [dimManagerOpen, setDimManagerOpen] = useState(false);
  const [deskTab, setDeskTab] = useState<DeskTab>("write");
  const [mobileView, setMobileView] = useState<MobileView>("graph");
  const [exceptionOnly, setExceptionOnly] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    try {
      const [healthData, notesData, graphData, dimsData, conceptsData] = await Promise.all([
        fetchHealth(),
        fetchNotes(false),
        fetchGraph(0.72, discoveryMode, filters),
        fetchDimensions(),
        fetchConcepts(),
      ]);
      setHealth(healthData);
      setNotes(notesData);
      setGraph(graphData);
      setDimensions(dimsData);
      setConcepts(conceptsData);
      // Drop any deleted dimension IDs from active lens state
      setFilters((prev) => {
        const validIds = new Set(dimsData.map((d) => d.id));
        const pruned = prev.dimensionIds.filter((id) => validIds.has(id));
        return pruned.length === prev.dimensionIds.length
          ? prev
          : { ...prev, dimensionIds: pruned };
      });
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "ارتباط با حافظهٔ آرشیو برقرار نشد.");
    } finally {
      setLoading(false);
    }
  }, [discoveryMode, filters]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const missingEmbeddings = graph.meta.missing_embeddings;

  useEffect(() => {
    if (missingEmbeddings === 0) return;
    const timer = window.setInterval(() => {
      void loadWorkspace();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [missingEmbeddings, loadWorkspace]);

  const nodeMap = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node])),
    [graph.nodes]
  );

  const visibleEdges = useMemo(
    () =>
      graph.edges.filter(
        (edge) =>
          edge.status === "accepted" ||
          ((edge.discovery_mode ?? "whole") === discoveryMode &&
            (edge.similarity ?? 0) >= minSimilarity)
      ),
    [graph.edges, discoveryMode, minSimilarity]
  );

  const handleChangeDiscoveryMode = useCallback((mode: DiscoveryMode) => {
    setDiscoveryMode(mode);
    setSelectedEdgeId(null);
    setMinSimilarity(mode === "chunk_on_axes" ? 0.78 : 0.75);
  }, []);

  const selectedNode = selectedNodeId ? nodeMap.get(selectedNodeId) ?? null : null;
  const selectedEdge = selectedEdgeId
    ? visibleEdges.find((edge) => edge.id === selectedEdgeId) ??
      graph.edges.find((edge) => edge.id === selectedEdgeId) ??
      null
    : null;

  const handleSelectNode = useCallback((id: string | null) => {
    setSelectedEdgeId(null);
    setSelectedNodeId(id);
    if (id) setMobileView("desk");
  }, []);

  const handleSelectEdge = useCallback((id: string | null) => {
    setSelectedNodeId(null);
    setSelectedEdgeId(id);
    if (id) setMobileView("desk");
  }, []);

  const handleNoteCreated = useCallback(
    (created: NoteItem) => {
      setNotes((prev) => [created, ...prev]);
      setSelectedEdgeId(null);
      setSelectedNodeId(created.id);
      void loadWorkspace();
    },
    [loadWorkspace]
  );

  const handleDimensionCreated = useCallback((dimension: DimensionItem) => {
    setDimensions((prev) => [...prev, dimension]);
  }, []);

  const handleToggleFocus = useCallback((nodeId: string) => {
    setFilters((prev) => {
      const isSame = prev.focusNodeId === nodeId;
      if (!isSame) {
        setMobileView("graph");
      }
      return {
        ...prev,
        focusNodeId: isSame ? null : nodeId,
        focusDepth: 1,
      };
    });
  }, []);

  const handleResetLenses = useCallback(() => {
    setFilters((prev) => ({
      ...DEFAULT_FILTERS,
      focusNodeId: prev.focusNodeId,
      focusDepth: prev.focusDepth,
    }));
  }, []);

  const focusNodeLabel = useMemo(() => {
    if (!filters.focusNodeId) return null;
    const matchedGraphNode = graph.nodes.find((n) => n.id === filters.focusNodeId);
    if (matchedGraphNode) return matchedGraphNode.title || matchedGraphNode.label;
    const matchedNote = notes.find((n) => n.id === filters.focusNodeId);
    return matchedNote?.title || matchedNote?.content.slice(0, 36) || null;
  }, [filters.focusNodeId, graph.nodes, notes]);

  const handleSyncEmbeddings = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      await syncMissingEmbeddings();
      await loadWorkspace();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "همگام‌سازی بردارها ناموفق بود.");
    } finally {
      setSyncing(false);
    }
  };

  const isConnected = health?.status === "ok" && health.database === "connected";
  const isInspecting = Boolean(selectedNode || selectedEdge);

  return (
    <div className="workspace-shell">
      <header className="topbar">
        <div className="wordmark">
          <h1 className="wordmark-title">Ænima</h1>
          <span className="wordmark-epigraph">Where is my mind?</span>
        </div>

        <div className="topbar-actions">
          {missingEmbeddings > 0 && (
            <button
              type="button"
              className="sync-btn"
              disabled={syncing}
              onClick={() => void handleSyncEmbeddings()}
            >
              {syncing
                ? "در حال ساخت بردار..."
                : `تکمیل ${toPersianDigits(missingEmbeddings)} بردار معلق`}
            </button>
          )}

          <div className="presence" aria-live="polite">
            <span
              className={`presence-dot ${loading ? "" : isConnected ? "is-ready" : "is-down"}`}
            />
            <span>
              {loading
                ? "در حال بررسی"
                : isConnected
                  ? missingEmbeddings > 0
                    ? "در حال پردازش بردار"
                    : "حافظه بیدار است"
                  : "حافظه در دسترس نیست"}
            </span>
          </div>
        </div>
      </header>

      {error && (
        <div className="global-error" role="alert">
          <span>{error}</span>
          <button type="button" className="ghost-btn" onClick={() => void loadWorkspace()}>
            تلاش دوباره
          </button>
        </div>
      )}

      <nav className="mobile-switcher" aria-label="تغییر نمای موبایل">
        <button
          type="button"
          className={`mobile-tab ${mobileView === "graph" ? "is-active" : ""}`}
          onClick={() => setMobileView("graph")}
        >
          بوم گراف
        </button>
        <button
          type="button"
          className={`mobile-tab ${mobileView === "desk" ? "is-active" : ""}`}
          onClick={() => setMobileView("desk")}
        >
          نگارش و آرشیو
        </button>
      </nav>

      <main className="studio-layout">
        <aside
          className={`desk-pane ${mobileView === "desk" ? "is-mobile-visible" : ""}`}
          aria-label="دفتر نوشته‌ها و بازبینی"
        >
          {isInspecting ? (
            <InspectorPanel
              selectedNode={selectedNode}
              selectedEdge={selectedEdge}
              allNodes={graph.nodes}
              nodeMap={nodeMap}
              edges={visibleEdges}
              dimensions={dimensions}
              concepts={concepts}
              onSelectNode={(id) => handleSelectNode(id)}
              onSelectEdge={(id) => handleSelectEdge(id)}
              onDimensionCreated={handleDimensionCreated}
              onRefresh={loadWorkspace}
              isFocused={Boolean(selectedNode && filters.focusNodeId === selectedNode.id)}
              onToggleFocus={handleToggleFocus}
              onClose={() => {
                setSelectedNodeId(null);
                setSelectedEdgeId(null);
              }}
            />
          ) : (
            <>
              <div className="desk-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={deskTab === "write"}
                  className={`desk-tab ${deskTab === "write" ? "is-active" : ""}`}
                  onClick={() => setDeskTab("write")}
                >
                  نگارش
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={deskTab === "archive"}
                  className={`desk-tab ${deskTab === "archive" ? "is-active" : ""}`}
                  onClick={() => setDeskTab("archive")}
                >
                  آرشیو ({toPersianDigits(notes.length)})
                </button>
              </div>

              <div className="desk-body">
                {deskTab === "write" ? (
                  <NoteComposer onCreated={handleNoteCreated} />
                ) : (
                  <NoteListPanel
                    notes={notes}
                    selectedNodeId={selectedNodeId}
                    exceptionOnly={exceptionOnly}
                    onToggleExceptionOnly={setExceptionOnly}
                    onSelectNode={(id) => handleSelectNode(id)}
                  />
                )}
              </div>
            </>
          )}
        </aside>

        <div className={`canvas-pane ${mobileView === "graph" ? "is-mobile-visible" : ""}`}>
          <MindGraph
            nodes={graph.nodes}
            edges={graph.edges}
            totalArchiveNodes={graph.meta.total_nodes}
            discoveryMode={discoveryMode}
            onChangeDiscoveryMode={handleChangeDiscoveryMode}
            minSimilarity={minSimilarity}
            onChangeMinSimilarity={setMinSimilarity}
            filters={filters}
            dimensions={dimensions}
            concepts={concepts}
            focusNodeLabel={focusNodeLabel}
            onChangeFilters={setFilters}
            onResetFilters={handleResetLenses}
            onOpenDimensionManager={() => setDimManagerOpen(true)}
            selectedNodeId={selectedNodeId}
            selectedEdgeId={selectedEdgeId}
            onSelectNode={handleSelectNode}
            onSelectEdge={handleSelectEdge}
            onStartWriting={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setDeskTab("write");
              setMobileView("desk");
            }}
          />
        </div>
      </main>

      <DimensionManagerModal
        open={dimManagerOpen}
        dimensions={dimensions}
        onClose={() => setDimManagerOpen(false)}
        onChanged={loadWorkspace}
      />
    </div>
  );
}

export default App;
