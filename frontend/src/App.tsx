import { useCallback, useEffect, useMemo, useState } from "react";
import { DimensionManagerModal } from "./components/DimensionManagerModal";
import { DimensionManagerPanel } from "./components/DimensionManagerPanel";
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
  GraphNode,
  GraphResponse,
  GraphViewMode,
  HealthResponse,
  NoteItem,
} from "./types";

type DeskTab = "write" | "archive" | "dimensions";
type MobilePage = "graph" | DeskTab;

function noteToGraphNode(note: NoteItem): GraphNode {
  const firstLine = note.content.split("\n").find((line) => line.trim())?.trim() ?? "";
  const fallbackLabel = firstLine.length > 36 ? `${firstLine.slice(0, 35)}…` : firstLine || "بدون عنوان";
  return {
    id: note.id,
    note_id: note.id,
    type: note.type,
    title: note.title,
    label: note.title || fallbackLabel,
    content: note.content,
    occurred_at: note.occurred_at,
    occurred_precision: note.occurred_precision,
    impact: note.impact,
    is_exception: note.is_exception,
    has_embedding: note.has_embedding,
    embedding_chunk_count: note.embedding_chunk_count,
    created_at: note.created_at,
  };
}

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
  const [viewMode, setViewMode] = useState<GraphViewMode>("notes");
  const [notesDiscoveryMode, setNotesDiscoveryMode] = useState<"whole" | "whole_on_axes">("whole_on_axes");
  const [minSimilarity, setMinSimilarity] = useState(0.75);
  const discoveryMode: DiscoveryMode = viewMode === "chunks" ? "chunk_to_chunk" : notesDiscoveryMode;
  const [filters, setFilters] = useState<GraphFilterState>(DEFAULT_FILTERS);
  const [dimManagerOpen, setDimManagerOpen] = useState(false);
  const [deskTab, setDeskTab] = useState<DeskTab>("write");
  const [mobilePage, setMobilePage] = useState<MobilePage>("graph");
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
        fetchGraph(0.72, viewMode, discoveryMode, filters),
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
  }, [viewMode, discoveryMode, filters]);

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

  const nodeMap = useMemo(() => {
    const map = new Map<string, GraphNode>();
    for (const note of notes) {
      map.set(note.id, noteToGraphNode(note));
    }
    for (const node of graph.nodes) {
      map.set(node.id, node);
    }
    return map;
  }, [notes, graph.nodes]);

  const archiveNodes = useMemo(() => notes.map(noteToGraphNode), [notes]);

  const visibleEdges = useMemo(
    () =>
      graph.edges.filter((edge) =>
        viewMode === "chunks"
          ? edge.discovery_mode === "chunk_to_chunk" && (edge.similarity ?? 0) >= minSimilarity
          : edge.status === "accepted" ||
            ((edge.discovery_mode ?? "whole") === discoveryMode &&
              (edge.similarity ?? 0) >= minSimilarity)
      ),
    [graph.edges, viewMode, discoveryMode, minSimilarity]
  );

  const handleChangeDiscoveryMode = useCallback((mode: DiscoveryMode) => {
    if (mode === "chunk_to_chunk") return;
    setNotesDiscoveryMode(mode);
    setSelectedEdgeId(null);
    setMinSimilarity(0.75);
  }, []);

  const handleChangeViewMode = useCallback((nextView: GraphViewMode) => {
    setViewMode(nextView);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setFilters((prev) => ({ ...prev, focusNodeId: null, focusDepth: 1 }));
    setMinSimilarity(nextView === "chunks" ? 0.74 : 0.75);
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
  }, []);

  const handleSelectEdge = useCallback((id: string | null) => {
    setSelectedNodeId(null);
    setSelectedEdgeId(id);
  }, []);

  const handleNoteCreated = useCallback(
    (created: NoteItem) => {
      setNotes((prev) => [created, ...prev]);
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
        setMobilePage("graph");
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
      }
      return {
        ...prev,
        focusNodeId: isSame ? null : nodeId,
        focusDepth: 1,
      };
    });
  }, []);

  const handleSelectMobilePage = (page: MobilePage) => {
    setMobilePage(page);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    if (page !== "graph") {
      setDeskTab(page);
    }
  };

  const handleSelectDeskTab = (tab: DeskTab) => {
    setDeskTab(tab);
    setMobilePage(tab);
  };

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
  const hasSystemNotice =
    Boolean(error) || (!loading && !isConnected) || missingEmbeddings > 0;

  const renderInspector = () => (
    <InspectorPanel
      selectedNode={selectedNode}
      selectedEdge={selectedEdge}
      allNodes={viewMode === "chunks" ? graph.nodes : archiveNodes}
      nodeMap={nodeMap}
      edges={visibleEdges}
      dimensions={dimensions}
      concepts={concepts}
      onSelectNode={handleSelectNode}
      onSelectEdge={handleSelectEdge}
      onDimensionCreated={handleDimensionCreated}
      onRefresh={loadWorkspace}
      isFocused={Boolean(selectedNode && filters.focusNodeId === selectedNode.id)}
      onToggleFocus={handleToggleFocus}
      onClose={() => {
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
      }}
    />
  );

  return (
    <div className="workspace-shell">
      {hasSystemNotice && (
        <div className="system-toast" role="status" aria-live="polite">
          {error ? (
            <>
              <span className="system-toast-error">{error}</span>
              <button type="button" className="ghost-btn" onClick={() => void loadWorkspace()}>
                تلاش دوباره
              </button>
            </>
          ) : !loading && !isConnected ? (
            <>
              <span className="system-toast-error">ارتباط با حافظه برقرار نیست</span>
              <button type="button" className="ghost-btn" onClick={() => void loadWorkspace()}>
                تلاش دوباره
              </button>
            </>
          ) : (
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
        </div>
      )}

      <main className="studio-layout">
        <aside
          className={`desk-pane ${mobilePage !== "graph" ? "is-mobile-visible" : ""}`}
          aria-label="دفتر نوشته‌ها و بازبینی"
        >
          <div className="desk-brand">
            <span className="wordmark-title">Ænima</span>
            <span className="wordmark-epigraph">Where is my mind?</span>
          </div>
          {isInspecting ? (
            renderInspector()
          ) : (
            <>
              <div className="desk-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={deskTab === "write"}
                  className={`desk-tab ${deskTab === "write" ? "is-active" : ""}`}
                  onClick={() => handleSelectDeskTab("write")}
                >
                  نگارش
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={deskTab === "archive"}
                  className={`desk-tab ${deskTab === "archive" ? "is-active" : ""}`}
                  onClick={() => handleSelectDeskTab("archive")}
                >
                  آرشیو ({toPersianDigits(notes.length)})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={deskTab === "dimensions"}
                  className={`desk-tab ${deskTab === "dimensions" ? "is-active" : ""}`}
                  onClick={() => handleSelectDeskTab("dimensions")}
                >
                  ابعاد ({toPersianDigits(dimensions.length)})
                </button>
              </div>

              <div className="desk-body">
                {deskTab === "write" ? (
                  <>
                    <div className="page-title-row">
                      <h2 className="page-heading">نگارش دل‌نوشته</h2>
                    </div>
                    <NoteComposer onCreated={handleNoteCreated} />
                  </>
                ) : deskTab === "archive" ? (
                  <>
                    <div className="page-title-row">
                      <h2 className="page-heading">آرشیو نوشته‌ها</h2>
                      <span className="page-count-badge">
                        {toPersianDigits(notes.length)} نوشته
                      </span>
                    </div>
                    <NoteListPanel
                      notes={notes}
                      selectedNodeId={selectedNodeId}
                      exceptionOnly={exceptionOnly}
                      onToggleExceptionOnly={setExceptionOnly}
                      onSelectNode={(id) => handleSelectNode(id)}
                    />
                  </>
                ) : (
                  <>
                    <div className="page-title-row">
                      <h2 className="page-heading">ابعاد ارتباط</h2>
                      <span className="page-count-badge">
                        {toPersianDigits(dimensions.length)} بُعد
                      </span>
                    </div>
                    <DimensionManagerPanel dimensions={dimensions} onChanged={loadWorkspace} />
                  </>
                )}
              </div>
            </>
          )}
        </aside>

        <div className={`canvas-pane ${mobilePage === "graph" ? "is-mobile-visible" : ""}`}>
          <MindGraph
            nodes={graph.nodes}
            edges={graph.edges}
            totalArchiveNodes={graph.meta.total_nodes}
            viewMode={viewMode}
            onChangeViewMode={handleChangeViewMode}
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
            onStartWriting={() => handleSelectMobilePage("write")}
          />
        </div>
      </main>

      {mobilePage === "graph" && isInspecting && (
        <div
          className="mobile-inspector-overlay"
          role="presentation"
          onClick={() => {
            setSelectedNodeId(null);
            setSelectedEdgeId(null);
          }}
        >
          <div className="mobile-inspector-sheet" onClick={(e) => e.stopPropagation()}>
            {renderInspector()}
          </div>
        </div>
      )}

      <nav className="bottom-nav" aria-label="ناوبری اصلی موبایل">
        <button
          type="button"
          className={`bottom-tab-btn ${mobilePage === "graph" ? "is-active" : ""}`}
          onClick={() => handleSelectMobilePage("graph")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="6" cy="7" r="2.5" />
            <circle cx="18" cy="6" r="2.5" />
            <circle cx="12" cy="18" r="2.5" />
            <path d="M8.2 6.8L15.5 6.2M7.3 9.1L10.7 15.8M16.7 8.1L13.3 15.8" />
          </svg>
          <span>گراف</span>
        </button>

        <button
          type="button"
          className={`bottom-tab-btn ${mobilePage === "write" ? "is-active" : ""}`}
          onClick={() => handleSelectMobilePage("write")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
          <span>نگارش</span>
        </button>

        <button
          type="button"
          className={`bottom-tab-btn ${mobilePage === "archive" ? "is-active" : ""}`}
          onClick={() => handleSelectMobilePage("archive")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 6h16M4 12h16M4 18h10" />
          </svg>
          <span>آرشیو</span>
        </button>

        <button
          type="button"
          className={`bottom-tab-btn ${mobilePage === "dimensions" ? "is-active" : ""}`}
          onClick={() => handleSelectMobilePage("dimensions")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="9" cy="9" r="3.5" />
            <circle cx="15" cy="15" r="3.5" />
          </svg>
          <span>ابعاد</span>
        </button>
      </nav>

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
