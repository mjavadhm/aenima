import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppLink } from "./components/AppLink";
import { DimensionManagerModal } from "./components/DimensionManagerModal";
import { DimensionManagerPanel } from "./components/DimensionManagerPanel";
import { InspectorPanel } from "./components/InspectorPanel";
import { MindGraph } from "./components/MindGraph";
import { NoteComposer } from "./components/NoteComposer";
import { NoteListPanel } from "./components/NoteListPanel";
import {
  fetchConcepts,
  fetchDimensions,
  fetchEdgeDetail,
  fetchGraph,
  fetchHealth,
  fetchNoteDetail,
  fetchNotes,
  syncMissingEmbeddings,
} from "./lib/api";
import { toPersianDigits } from "./lib/jalali";
import {
  type DeskTab,
  buildArchiveHref,
  buildEdgeHref,
  buildGraphHref,
  buildNoteHref,
  goBackOr,
  navigateTo,
  useAppRoute,
} from "./lib/router";
import { subscribeWorkspaceSync } from "./lib/tabSync";
import type {
  ConceptItem,
  DimensionItem,
  DiscoveryMode,
  EdgeDetailItem,
  GraphFilterState,
  GraphNode,
  GraphResponse,
  GraphViewMode,
  HealthResponse,
  NoteDetailItem,
  NoteItem,
} from "./types";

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
  const route = useAppRoute();
  const { viewMode, notesDiscoveryMode, focusNodeId, focusDepth, inspectNodeId, inspectEdgeId } =
    route.graphQuery;

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [dimensions, setDimensions] = useState<DimensionItem[]>([]);
  const [concepts, setConcepts] = useState<ConceptItem[]>([]);
  const [graph, setGraph] = useState<GraphResponse>({
    nodes: [],
    edges: [],
    meta: { total_nodes: 0, embedded_nodes: 0, missing_embeddings: 0 },
  });
  const [minSimilarity, setMinSimilarity] = useState(() => (viewMode === "chunks" ? 0.74 : 0.75));
  const discoveryMode: DiscoveryMode = viewMode === "chunks" ? "chunk_to_chunk" : notesDiscoveryMode;
  const [lensFilters, setLensFilters] = useState<Omit<GraphFilterState, "focusNodeId" | "focusDepth">>(
    () => ({
      status: DEFAULT_FILTERS.status,
      dimensionIds: DEFAULT_FILTERS.dimensionIds,
      conceptIds: DEFAULT_FILTERS.conceptIds,
      filterLogic: DEFAULT_FILTERS.filterLogic,
      fromOccurred: DEFAULT_FILTERS.fromOccurred,
      toOccurred: DEFAULT_FILTERS.toOccurred,
      exceptionOnly: DEFAULT_FILTERS.exceptionOnly,
      hideIsolated: DEFAULT_FILTERS.hideIsolated,
    })
  );

  const [lastDeskTab, setLastDeskTab] = useState<DeskTab>("write");
  const [dimManagerOpen, setDimManagerOpen] = useState(false);

  const [standaloneNoteDetail, setStandaloneNoteDetail] = useState<NoteDetailItem | null>(null);
  const [standaloneEdgeDetail, setStandaloneEdgeDetail] = useState<EdgeDetailItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prevViewModeRef = useRef<GraphViewMode>(viewMode);
  useEffect(() => {
    if (prevViewModeRef.current !== viewMode) {
      prevViewModeRef.current = viewMode;
      setMinSimilarity(viewMode === "chunks" ? 0.74 : 0.75);
    }
  }, [viewMode]);

  useEffect(() => {
    if (route.page === "write" || route.page === "archive" || route.page === "dimensions") {
      setLastDeskTab(route.page);
    } else if (route.page === "note") {
      setLastDeskTab("archive");
    }
  }, [route.page]);

  const effectiveFilters: GraphFilterState = useMemo(
    () => ({
      ...lensFilters,
      focusNodeId: route.page === "graph" ? focusNodeId : null,
      focusDepth: route.page === "graph" ? focusDepth : 1,
    }),
    [lensFilters, route.page, focusNodeId, focusDepth]
  );

  const loadWorkspace = useCallback(async () => {
    try {
      const [healthData, notesData, graphData, dimsData, conceptsData] = await Promise.all([
        fetchHealth(),
        fetchNotes(false),
        fetchGraph(0.72, viewMode, discoveryMode, effectiveFilters),
        fetchDimensions(),
        fetchConcepts(),
      ]);
      setHealth(healthData);
      setNotes(notesData);
      setGraph(graphData);
      setDimensions(dimsData);
      setConcepts(conceptsData);
      setLensFilters((prev) => {
        const validIds = new Set(dimsData.map((d) => d.id));
        const pruned = prev.dimensionIds.filter((id) => validIds.has(id));
        return pruned.length === prev.dimensionIds.length ? prev : { ...prev, dimensionIds: pruned };
      });
      setWorkspaceRevision((rev) => rev + 1);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "ارتباط با حافظهٔ آرشیو برقرار نشد.");
    } finally {
      setLoading(false);
    }
  }, [viewMode, discoveryMode, effectiveFilters]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // Real-time multitasking sync across open browser tabs
  useEffect(() => {
    return subscribeWorkspaceSync(() => {
      void loadWorkspace();
    });
  }, [loadWorkspace]);

  // Dedicated fetch when opening /notes/:id or /edges/:id directly in a new tab
  useEffect(() => {
    let cancelled = false;
    if (route.page === "note" && route.noteId) {
      setDetailError(null);
      setDetailLoading(true);
      void fetchNoteDetail(route.noteId)
        .then((detail) => {
          if (!cancelled) {
            setStandaloneNoteDetail(detail);
            setStandaloneEdgeDetail(null);
            setDetailError(null);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setStandaloneNoteDetail(null);
            setDetailError(err instanceof Error ? err.message : "این نوشته پیدا نشد یا حذف شده است.");
          }
        })
        .finally(() => {
          if (!cancelled) setDetailLoading(false);
        });
    } else if (route.page === "edge" && route.edgeId) {
      setDetailError(null);
      setDetailLoading(true);
      void fetchEdgeDetail(route.edgeId)
        .then((detail) => {
          if (!cancelled) {
            setStandaloneEdgeDetail(detail);
            setStandaloneNoteDetail(null);
            setDetailError(null);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setStandaloneEdgeDetail(null);
            setDetailError(err instanceof Error ? err.message : "این پیوند پیدا نشد یا حذف شده است.");
          }
        })
        .finally(() => {
          if (!cancelled) setDetailLoading(false);
        });
    } else {
      setStandaloneNoteDetail(null);
      setStandaloneEdgeDetail(null);
      setDetailError(null);
      setDetailLoading(false);
    }

    return () => {
      cancelled = true;
    };
  }, [route.page, route.noteId, route.edgeId, workspaceRevision]);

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
    if (standaloneNoteDetail) {
      map.set(standaloneNoteDetail.id, noteToGraphNode(standaloneNoteDetail));
    }
    if (standaloneEdgeDetail) {
      map.set(standaloneEdgeDetail.source_node.id, standaloneEdgeDetail.source_node);
      map.set(standaloneEdgeDetail.target_node.id, standaloneEdgeDetail.target_node);
    }
    return map;
  }, [notes, graph.nodes, standaloneNoteDetail, standaloneEdgeDetail]);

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

  const selectedNodeId =
    route.page === "note"
      ? route.noteId
      : route.page === "graph"
        ? inspectNodeId
        : null;

  const selectedEdgeId =
    route.page === "edge"
      ? route.edgeId
      : route.page === "graph"
        ? inspectEdgeId
        : null;

  const selectedNode = useMemo(() => {
    if (!selectedNodeId) return null;
    if (route.page === "note" && standaloneNoteDetail?.id === selectedNodeId) {
      return noteToGraphNode(standaloneNoteDetail);
    }
    return nodeMap.get(selectedNodeId) ?? null;
  }, [selectedNodeId, route.page, standaloneNoteDetail, nodeMap]);

  const selectedEdge = useMemo(() => {
    if (!selectedEdgeId) return null;
    if (route.page === "edge" && standaloneEdgeDetail?.edge.id === selectedEdgeId) {
      return standaloneEdgeDetail.edge;
    }
    return (
      visibleEdges.find((edge) => edge.id === selectedEdgeId) ??
      graph.edges.find((edge) => edge.id === selectedEdgeId) ??
      null
    );
  }, [selectedEdgeId, route.page, standaloneEdgeDetail, visibleEdges, graph.edges]);

  // Keep browser tab titles descriptive for easy multitasking across open tabs
  useEffect(() => {
    let title = "Ænima";
    if (route.page === "write") {
      title = "نگارش · Ænima";
    } else if (route.page === "archive") {
      title = route.archiveExceptionOnly ? "لحظه‌های استثنا · آرشیو · Ænima" : "آرشیو · Ænima";
    } else if (route.page === "dimensions") {
      title = "ابعاد ارتباط · Ænima";
    } else if (route.page === "note") {
      const label = selectedNode?.title || selectedNode?.label || "نوشته";
      title = `${label} · Ænima`;
    } else if (route.page === "edge") {
      title = "بررسی پیوند · Ænima";
    } else if (inspectNodeId && selectedNode) {
      const label = selectedNode.parent_title || selectedNode.title || selectedNode.label;
      title = `${label} · گراف · Ænima`;
    } else if (inspectEdgeId) {
      title = "بررسی پیوند · گراف · Ænima";
    } else if (viewMode === "chunks") {
      title = "تکه‌ها · گراف · Ænima";
    } else {
      title = "گراف · Ænima";
    }
    document.title = title;
  }, [route.page, route.archiveExceptionOnly, inspectNodeId, inspectEdgeId, selectedNode, viewMode]);

  const handleChangeDiscoveryMode = useCallback(
    (mode: DiscoveryMode) => {
      if (mode === "chunk_to_chunk") return;
      setMinSimilarity(0.75);
      navigateTo(
        buildGraphHref({
          ...route.graphQuery,
          viewMode: "notes",
          notesDiscoveryMode: mode,
          inspectEdgeId: null,
        }),
        { replace: true }
      );
    },
    [route.graphQuery]
  );

  const handleChangeViewMode = useCallback(
    (nextView: GraphViewMode) => {
      navigateTo(
        buildGraphHref({
          viewMode: nextView,
          notesDiscoveryMode,
          focusNodeId: null,
          focusDepth: 1,
          inspectNodeId: null,
          inspectEdgeId: null,
        })
      );
    },
    [notesDiscoveryMode]
  );

  const handleChangeFilters = useCallback(
    (next: GraphFilterState) => {
      setLensFilters({
        status: next.status,
        dimensionIds: next.dimensionIds,
        conceptIds: next.conceptIds,
        filterLogic: next.filterLogic,
        fromOccurred: next.fromOccurred,
        toOccurred: next.toOccurred,
        exceptionOnly: next.exceptionOnly,
        hideIsolated: next.hideIsolated,
      });
      if (
        next.focusNodeId !== focusNodeId ||
        next.focusDepth !== focusDepth
      ) {
        navigateTo(
          buildGraphHref({
            ...route.graphQuery,
            focusNodeId: next.focusNodeId,
            focusDepth: next.focusDepth,
          }),
          { replace: true }
        );
      }
    },
    [focusNodeId, focusDepth, route.graphQuery]
  );

  const handleSelectNode = useCallback(
    (id: string | null) => {
      if (!id) {
        navigateTo(
          buildGraphHref({ ...route.graphQuery, inspectNodeId: null, inspectEdgeId: null })
        );
        return;
      }
      if (route.page === "graph") {
        navigateTo(
          buildGraphHref({ ...route.graphQuery, inspectNodeId: id, inspectEdgeId: null })
        );
      } else {
        navigateTo(buildNoteHref(id));
      }
    },
    [route.page, route.graphQuery]
  );

  const handleSelectEdge = useCallback(
    (id: string | null) => {
      if (!id) {
        navigateTo(
          buildGraphHref({ ...route.graphQuery, inspectNodeId: null, inspectEdgeId: null })
        );
        return;
      }
      if (route.page === "graph") {
        navigateTo(
          buildGraphHref({ ...route.graphQuery, inspectNodeId: null, inspectEdgeId: id })
        );
      } else {
        navigateTo(buildEdgeHref(id));
      }
    },
    [route.page, route.graphQuery]
  );

  const handleCloseInspector = useCallback(() => {
    if (route.page === "note") {
      goBackOr(buildArchiveHref(route.archiveExceptionOnly));
      return;
    }
    if (route.page === "edge") {
      goBackOr(buildGraphHref(route.graphQuery));
      return;
    }
    if (route.fromApp && (inspectNodeId || inspectEdgeId)) {
      goBackOr(
        buildGraphHref({
          ...route.graphQuery,
          inspectNodeId: null,
          inspectEdgeId: null,
        })
      );
      return;
    }
    navigateTo(
      buildGraphHref({
        ...route.graphQuery,
        inspectNodeId: null,
        inspectEdgeId: null,
      })
    );
  }, [
    route.page,
    route.archiveExceptionOnly,
    route.fromApp,
    route.graphQuery,
    inspectNodeId,
    inspectEdgeId,
  ]);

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

  const handleToggleFocus = useCallback(
    (nodeId: string) => {
      const isSame = route.page === "graph" && focusNodeId === nodeId;
      navigateTo(
        buildGraphHref({
          viewMode,
          notesDiscoveryMode,
          focusNodeId: isSame ? null : nodeId,
          focusDepth: 1,
          inspectNodeId: null,
          inspectEdgeId: null,
        })
      );
    },
    [route.page, focusNodeId, viewMode, notesDiscoveryMode]
  );

  const handleResetLenses = useCallback(() => {
    setLensFilters({
      status: DEFAULT_FILTERS.status,
      dimensionIds: DEFAULT_FILTERS.dimensionIds,
      conceptIds: DEFAULT_FILTERS.conceptIds,
      filterLogic: DEFAULT_FILTERS.filterLogic,
      fromOccurred: DEFAULT_FILTERS.fromOccurred,
      toOccurred: DEFAULT_FILTERS.toOccurred,
      exceptionOnly: DEFAULT_FILTERS.exceptionOnly,
      hideIsolated: DEFAULT_FILTERS.hideIsolated,
    });
  }, []);

  const focusNodeLabel = useMemo(() => {
    if (!effectiveFilters.focusNodeId) return null;
    const matchedGraphNode = graph.nodes.find((n) => n.id === effectiveFilters.focusNodeId);
    if (matchedGraphNode) return matchedGraphNode.title || matchedGraphNode.label;
    const matchedNote = notes.find((n) => n.id === effectiveFilters.focusNodeId);
    return matchedNote?.title || matchedNote?.content.slice(0, 36) || null;
  }, [effectiveFilters.focusNodeId, graph.nodes, notes]);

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
  const isStandaloneDetailPage = route.page === "note" || route.page === "edge";
  const isInspecting = Boolean(selectedNode || selectedEdge) || isStandaloneDetailPage;
  const hasSystemNotice = Boolean(error) || (!loading && !isConnected) || missingEmbeddings > 0;

  const currentDeskTab: DeskTab =
    route.page === "write" || route.page === "archive" || route.page === "dimensions"
      ? route.page
      : lastDeskTab;

  const inspectorEdges =
    route.page === "note" && standaloneNoteDetail ? standaloneNoteDetail.edges : visibleEdges;

  const activeGraphHref = buildGraphHref({
    viewMode,
    notesDiscoveryMode,
    focusNodeId,
    focusDepth,
  });

  const renderInspector = () => {
    if (isStandaloneDetailPage && !selectedNode && !selectedEdge) {
      if (detailLoading || loading) {
        return (
          <div className="inspector">
            <div className="inspector-header">
              <h3 className="inspector-title">در حال بارگذاری...</h3>
              <button type="button" className="ghost-btn" onClick={handleCloseInspector}>
                بازگشت
              </button>
            </div>
            <p className="empty-copy">در حال دریافت اطلاعات از حافظه...</p>
          </div>
        );
      }

      if (detailError) {
        return (
          <div className="inspector">
            <div className="inspector-header">
              <h3 className="inspector-title">یافت نشد</h3>
              <button type="button" className="ghost-btn" onClick={handleCloseInspector}>
                بازگشت
              </button>
            </div>
            <div className="inline-error" role="alert">
              {detailError}
            </div>
            <AppLink to="/archive" className="ghost-btn">
              رفتن به آرشیو
            </AppLink>
          </div>
        );
      }
    }

    const standaloneGraphHref = selectedEdge
      ? buildGraphHref({
          viewMode: selectedEdge.discovery_mode === "chunk_to_chunk" ? "chunks" : "notes",
          notesDiscoveryMode,
          inspectEdgeId: selectedEdge.id,
        })
      : selectedNode
        ? buildGraphHref({
            viewMode: selectedNode.chunk_id != null ? "chunks" : "notes",
            notesDiscoveryMode,
            inspectNodeId: selectedNode.id,
          })
        : "/";

    const newTabHref = selectedEdge
      ? buildEdgeHref(selectedEdge.id)
      : selectedNode
        ? selectedNode.chunk_id != null
          ? buildGraphHref({
              viewMode: "chunks",
              inspectNodeId: selectedNode.id,
            })
          : buildNoteHref(selectedNode.note_id ?? selectedNode.id)
        : undefined;

    return (
      <InspectorPanel
        selectedNode={selectedNode}
        selectedEdge={selectedEdge}
        allNodes={viewMode === "chunks" ? graph.nodes : archiveNodes}
        nodeMap={nodeMap}
        edges={inspectorEdges}
        dimensions={dimensions}
        concepts={concepts}
        isStandalone={isStandaloneDetailPage}
        standaloneGraphHref={standaloneGraphHref}
        newTabHref={newTabHref}
        onSelectNode={(id) => handleSelectNode(id)}
        onSelectEdge={(id) => handleSelectEdge(id)}
        onDimensionCreated={handleDimensionCreated}
        onRefresh={loadWorkspace}
        isFocused={Boolean(
          selectedNode && route.page === "graph" && focusNodeId === selectedNode.id
        )}
        onToggleFocus={handleToggleFocus}
        onClose={handleCloseInspector}
      />
    );
  };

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
          className={`desk-pane ${route.page !== "graph" ? "is-mobile-visible" : ""}`}
          aria-label="دفتر نوشته‌ها و بازبینی"
        >
          <div className="desk-brand">
            <AppLink to="/" className="desk-brand-link">
              <span className="wordmark-title">Ænima</span>
              <span className="wordmark-epigraph">Where is my mind?</span>
            </AppLink>
          </div>

          <nav className="desk-tabs" aria-label="بخش‌های میز کار">
            <AppLink
              to="/write"
              className={`desk-tab ${currentDeskTab === "write" && !isInspecting ? "is-active" : ""}`}
            >
              نگارش
            </AppLink>
            <AppLink
              to={buildArchiveHref(route.archiveExceptionOnly)}
              className={`desk-tab ${(currentDeskTab === "archive" && !isInspecting) || route.page === "note" ? "is-active" : ""}`}
            >
              آرشیو ({toPersianDigits(notes.length)})
            </AppLink>
            <AppLink
              to="/dimensions"
              className={`desk-tab ${currentDeskTab === "dimensions" && !isInspecting ? "is-active" : ""}`}
            >
              ابعاد ({toPersianDigits(dimensions.length)})
            </AppLink>
          </nav>

          {isInspecting ? (
            renderInspector()
          ) : (
            <div className="desk-body">
              {currentDeskTab === "write" ? (
                <>
                  <div className="page-title-row">
                    <h2 className="page-heading">نگارش دل‌نوشته</h2>
                  </div>
                  <NoteComposer onCreated={handleNoteCreated} />
                </>
              ) : currentDeskTab === "archive" ? (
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
                    exceptionOnly={route.archiveExceptionOnly}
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
          )}
        </aside>

        <div className={`canvas-pane ${route.page === "graph" ? "is-mobile-visible" : ""}`}>
          <MindGraph
            nodes={graph.nodes}
            edges={graph.edges}
            totalArchiveNodes={graph.meta.total_nodes}
            viewMode={viewMode}
            discoveryMode={discoveryMode}
            minSimilarity={minSimilarity}
            onChangeMinSimilarity={setMinSimilarity}
            onChangeViewMode={handleChangeViewMode}
            onChangeDiscoveryMode={handleChangeDiscoveryMode}
            filters={effectiveFilters}
            dimensions={dimensions}
            concepts={concepts}
            focusNodeLabel={focusNodeLabel}
            onChangeFilters={handleChangeFilters}
            onResetFilters={handleResetLenses}
            onOpenDimensionManager={() => setDimManagerOpen(true)}
            selectedNodeId={selectedNodeId}
            selectedEdgeId={selectedEdgeId}
            onSelectNode={handleSelectNode}
            onSelectEdge={handleSelectEdge}
          />
        </div>
      </main>

      {route.page === "graph" && isInspecting && (
        <div
          className="mobile-inspector-overlay"
          role="presentation"
          onClick={handleCloseInspector}
        >
          <div className="mobile-inspector-sheet" onClick={(e) => e.stopPropagation()}>
            {renderInspector()}
          </div>
        </div>
      )}

      <nav className="bottom-nav" aria-label="ناوبری اصلی موبایل">
        <AppLink
          to={activeGraphHref}
          className={`bottom-tab-btn ${route.page === "graph" ? "is-active" : ""}`}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="6" cy="7" r="2.5" />
            <circle cx="18" cy="6" r="2.5" />
            <circle cx="12" cy="18" r="2.5" />
            <path d="M8.2 6.8L15.5 6.2M7.3 9.1L10.7 15.8M16.7 8.1L13.3 15.8" />
          </svg>
          <span>گراف</span>
        </AppLink>

        <AppLink
          to="/write"
          className={`bottom-tab-btn ${route.page === "write" ? "is-active" : ""}`}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
          <span>نگارش</span>
        </AppLink>

        <AppLink
          to={buildArchiveHref(route.archiveExceptionOnly)}
          className={`bottom-tab-btn ${route.page === "archive" || route.page === "note" ? "is-active" : ""}`}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 6h16M4 12h16M4 18h10" />
          </svg>
          <span>آرشیو</span>
        </AppLink>

        <AppLink
          to="/dimensions"
          className={`bottom-tab-btn ${route.page === "dimensions" ? "is-active" : ""}`}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="9" cy="9" r="3.5" />
            <circle cx="15" cy="15" r="3.5" />
          </svg>
          <span>ابعاد</span>
        </AppLink>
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
