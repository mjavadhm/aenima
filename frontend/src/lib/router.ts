import { useEffect, useState } from "react";
import type {
  GraphFilterLogic,
  GraphStatusFilter,
  GraphViewMode,
  SearchMode,
  TimelineGranularity,
} from "../types";

export type DeskTab = "write" | "archive" | "search" | "timeline" | "dimensions" | "concepts";
export type AppPage = "graph" | DeskTab | "note" | "edge" | "concept";

export interface GraphQueryOptions {
  viewMode: GraphViewMode;
  notesDiscoveryMode: "whole" | "whole_on_axes";
  focusNodeId: string | null;
  focusDepth: 1 | 2;
  inspectNodeId: string | null;
  inspectEdgeId: string | null;
  status?: GraphStatusFilter;
  dimensionIds?: number[];
  conceptIds?: string[];
  filterLogic?: GraphFilterLogic;
  fromOccurred?: string | null;
  toOccurred?: string | null;
  exceptionOnly?: boolean;
  hideIsolated?: boolean;
}

export interface SearchQueryOptions {
  q: string;
  mode: SearchMode;
  exceptionOnly: boolean;
}

export interface TimelineQueryOptions {
  granularity: TimelineGranularity;
  dimensionId: number | null;
  conceptId: string | null;
  exceptionOnly: boolean;
}

export interface AppRoute {
  page: AppPage;
  noteId: string | null;
  edgeId: string | null;
  conceptId: string | null;
  archiveExceptionOnly: boolean;
  searchQuery: SearchQueryOptions;
  timelineQuery: TimelineQueryOptions;
  graphQuery: GraphQueryOptions;
  fromApp: boolean;
}

const NAV_EVENT = "aenima:navigate";

function normalizePathname(pathname: string): string {
  if (!pathname || pathname === "/") return "/";
  return pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

function parseIntList(raw: string | null): number[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((num) => Number.isFinite(num) && num > 0);
}

function parseStringList(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function parseLocation(
  pathname = window.location.pathname,
  search = window.location.search,
  historyState: unknown = window.history.state
): AppRoute {
  const cleanPath = normalizePathname(pathname);
  const params = new URLSearchParams(search);

  const view = params.get("view");
  const viewMode: GraphViewMode = view === "chunks" || view === "notes" || view === "hubs" || view === "shared"
    ? view
    : cleanPath === "/" && (params.has("mode") || params.has("edge")) ? "notes" : "hubs";
  const notesDiscoveryMode = params.get("mode") === "whole" ? "whole" : "whole_on_axes";
  const focusNodeId = params.get("focus") || null;
  const focusDepth: 1 | 2 = params.get("depth") === "2" ? 2 : 1;
  const inspectNodeId = params.get("node") || null;
  const inspectEdgeId = params.get("edge") || null;

  const statusParam = params.get("status");
  const status: GraphStatusFilter =
    statusParam === "accepted" || statusParam === "suggested" ? statusParam : "all";
  const dimensionIds = parseIntList(params.get("dims"));
  const conceptIds = parseStringList(params.get("concepts"));
  const filterLogic: GraphFilterLogic = params.get("logic") === "and" ? "and" : "or";
  const fromOccurred = params.get("from") || null;
  const toOccurred = params.get("to") || null;
  const exceptionOnly = params.get("exc") === "1";
  const hideIsolated = params.get("iso") === "1";

  const archiveExceptionOnly = params.get("exception") === "1";
  const fromApp = Boolean((historyState as { fromApp?: boolean } | null)?.fromApp);

  const searchModeParam = params.get("mode");
  const searchMode: SearchMode =
    searchModeParam === "lexical" || searchModeParam === "semantic"
      ? searchModeParam
      : "hybrid";

  const searchQuery: SearchQueryOptions = {
    q: params.get("q") ?? "",
    mode: searchMode,
    exceptionOnly: params.get("exception") === "1",
  };

  const dimIdParsed = params.get("dimension")
    ? Number.parseInt(params.get("dimension") as string, 10)
    : Number.NaN;
  const timelineQuery: TimelineQueryOptions = {
    granularity: params.get("granularity") === "week" ? "week" : "month",
    dimensionId: Number.isFinite(dimIdParsed) ? dimIdParsed : null,
    conceptId: params.get("concept") || null,
    exceptionOnly: params.get("exception") === "1",
  };

  const graphQuery: GraphQueryOptions = {
    viewMode,
    notesDiscoveryMode,
    focusNodeId,
    focusDepth,
    inspectNodeId,
    inspectEdgeId,
    status,
    dimensionIds,
    conceptIds,
    filterLogic,
    fromOccurred,
    toOccurred,
    exceptionOnly,
    hideIsolated,
  };

  const baseRoute = {
    noteId: null,
    edgeId: null,
    conceptId: null,
    archiveExceptionOnly: false,
    searchQuery,
    timelineQuery,
    graphQuery,
    fromApp,
  };

  if (cleanPath === "/write") {
    return { ...baseRoute, page: "write" };
  }
  if (cleanPath === "/archive") {
    return { ...baseRoute, page: "archive", archiveExceptionOnly };
  }
  if (cleanPath === "/search") {
    return { ...baseRoute, page: "search" };
  }
  if (cleanPath === "/timeline") {
    return { ...baseRoute, page: "timeline" };
  }
  if (cleanPath === "/dimensions") {
    return { ...baseRoute, page: "dimensions" };
  }
  if (cleanPath === "/concepts") {
    return { ...baseRoute, page: "concepts" };
  }

  const conceptMatch = cleanPath.match(/^\/concepts\/([^/]+)$/);
  if (conceptMatch) {
    return {
      ...baseRoute,
      page: "concept",
      conceptId: decodeURIComponent(conceptMatch[1]),
    };
  }

  const noteMatch = cleanPath.match(/^\/notes\/([^/]+)$/);
  if (noteMatch) {
    return {
      ...baseRoute,
      page: "note",
      noteId: decodeURIComponent(noteMatch[1]),
    };
  }

  const edgeMatch = cleanPath.match(/^\/edges\/([^/]+)$/);
  if (edgeMatch) {
    return {
      ...baseRoute,
      page: "edge",
      edgeId: decodeURIComponent(edgeMatch[1]),
    };
  }

  return {
    ...baseRoute,
    page: "graph",
  };
}

export function buildGraphHref(options?: Partial<GraphQueryOptions>): string {
  const params = new URLSearchParams();
  if (options?.viewMode === "chunks" || options?.viewMode === "notes" || options?.viewMode === "shared") {
    params.set("view", options.viewMode);
  }
  if (options?.viewMode === "hubs" && options.inspectEdgeId) {
    params.set("view", "hubs");
  }
  if (options?.viewMode === "notes" && options?.notesDiscoveryMode === "whole") {
    params.set("mode", "whole");
  }
  if (options?.focusNodeId) {
    params.set("focus", options.focusNodeId);
    if (options.focusDepth === 2) {
      params.set("depth", "2");
    }
  }
  if (options?.inspectNodeId) {
    params.set("node", options.inspectNodeId);
  }
  if (options?.inspectEdgeId) {
    params.set("edge", options.inspectEdgeId);
  }
  if (options?.status && options.status !== "all") {
    params.set("status", options.status);
  }
  if (options?.dimensionIds && options.dimensionIds.length > 0) {
    params.set("dims", options.dimensionIds.join(","));
  }
  if (options?.conceptIds && options.conceptIds.length > 0) {
    params.set("concepts", options.conceptIds.join(","));
  }
  if (options?.filterLogic === "and") {
    params.set("logic", "and");
  }
  if (options?.fromOccurred) {
    params.set("from", options.fromOccurred);
  }
  if (options?.toOccurred) {
    params.set("to", options.toOccurred);
  }
  if (options?.exceptionOnly) {
    params.set("exc", "1");
  }
  if (options?.hideIsolated) {
    params.set("iso", "1");
  }
  const query = params.toString();
  return query ? `/?${query}` : "/";
}

export function buildArchiveHref(exceptionOnly = false): string {
  return exceptionOnly ? "/archive?exception=1" : "/archive";
}

export function buildSearchHref(options?: Partial<SearchQueryOptions>): string {
  const params = new URLSearchParams();
  if (options?.q?.trim()) {
    params.set("q", options.q.trim());
  }
  if (options?.mode && options.mode !== "hybrid") {
    params.set("mode", options.mode);
  }
  if (options?.exceptionOnly) {
    params.set("exception", "1");
  }
  const query = params.toString();
  return query ? `/search?${query}` : "/search";
}

export function buildTimelineHref(options?: Partial<TimelineQueryOptions>): string {
  const params = new URLSearchParams();
  if (options?.granularity === "week") {
    params.set("granularity", "week");
  }
  if (options?.dimensionId !== undefined && options.dimensionId !== null) {
    params.set("dimension", String(options.dimensionId));
  }
  if (options?.conceptId) {
    params.set("concept", options.conceptId);
  }
  if (options?.exceptionOnly) {
    params.set("exception", "1");
  }
  const query = params.toString();
  return query ? `/timeline?${query}` : "/timeline";
}

export function buildNoteHref(noteId: string): string {
  return `/notes/${encodeURIComponent(noteId)}`;
}

export function buildEdgeHref(edgeId: string): string {
  return `/edges/${encodeURIComponent(edgeId)}`;
}

export function buildConceptHref(conceptId: string): string {
  return `/concepts/${encodeURIComponent(conceptId)}`;
}

export function navigateTo(to: string, options?: { replace?: boolean }): void {
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === to) return;
  const state = { fromApp: true };
  if (options?.replace) {
    window.history.replaceState(state, "", to);
  } else {
    window.history.pushState(state, "", to);
  }
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function goBackOr(fallbackTo: string): void {
  const state = window.history.state as { fromApp?: boolean } | null;
  if (state?.fromApp && window.history.length > 1) {
    window.history.back();
    return;
  }
  navigateTo(fallbackTo);
}

export function useAppRoute(): AppRoute {
  const [route, setRoute] = useState<AppRoute>(() => parseLocation());

  useEffect(() => {
    const sync = () => {
      setRoute(parseLocation());
    };
    window.addEventListener("popstate", sync);
    window.addEventListener(NAV_EVENT, sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener(NAV_EVENT, sync);
    };
  }, []);

  return route;
}
