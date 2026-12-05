import { useEffect, useState } from "react";
import type { GraphViewMode } from "../types";

export type DeskTab = "write" | "archive" | "dimensions";
export type AppPage = "graph" | DeskTab | "note" | "edge";

export interface GraphQueryOptions {
  viewMode: GraphViewMode;
  notesDiscoveryMode: "whole" | "whole_on_axes";
  focusNodeId: string | null;
  focusDepth: 1 | 2;
  inspectNodeId: string | null;
  inspectEdgeId: string | null;
}

export interface AppRoute {
  page: AppPage;
  noteId: string | null;
  edgeId: string | null;
  archiveExceptionOnly: boolean;
  graphQuery: GraphQueryOptions;
  fromApp: boolean;
}

const NAV_EVENT = "aenima:navigate";

function normalizePathname(pathname: string): string {
  if (!pathname || pathname === "/") return "/";
  return pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

export function parseLocation(
  pathname = window.location.pathname,
  search = window.location.search,
  historyState: unknown = window.history.state
): AppRoute {
  const cleanPath = normalizePathname(pathname);
  const params = new URLSearchParams(search);

  const viewMode: GraphViewMode = params.get("view") === "chunks" ? "chunks" : "notes";
  const notesDiscoveryMode = params.get("mode") === "whole" ? "whole" : "whole_on_axes";
  const focusNodeId = params.get("focus") || null;
  const focusDepth: 1 | 2 = params.get("depth") === "2" ? 2 : 1;
  const inspectNodeId = params.get("node") || null;
  const inspectEdgeId = params.get("edge") || null;
  const archiveExceptionOnly = params.get("exception") === "1";
  const fromApp = Boolean((historyState as { fromApp?: boolean } | null)?.fromApp);

  const graphQuery: GraphQueryOptions = {
    viewMode,
    notesDiscoveryMode,
    focusNodeId,
    focusDepth,
    inspectNodeId,
    inspectEdgeId,
  };

  if (cleanPath === "/write") {
    return { page: "write", noteId: null, edgeId: null, archiveExceptionOnly: false, graphQuery, fromApp };
  }
  if (cleanPath === "/archive") {
    return { page: "archive", noteId: null, edgeId: null, archiveExceptionOnly, graphQuery, fromApp };
  }
  if (cleanPath === "/dimensions") {
    return {
      page: "dimensions",
      noteId: null,
      edgeId: null,
      archiveExceptionOnly: false,
      graphQuery,
      fromApp,
    };
  }

  const noteMatch = cleanPath.match(/^\/notes\/([^/]+)$/);
  if (noteMatch) {
    return {
      page: "note",
      noteId: decodeURIComponent(noteMatch[1]),
      edgeId: null,
      archiveExceptionOnly: false,
      graphQuery,
      fromApp,
    };
  }

  const edgeMatch = cleanPath.match(/^\/edges\/([^/]+)$/);
  if (edgeMatch) {
    return {
      page: "edge",
      noteId: null,
      edgeId: decodeURIComponent(edgeMatch[1]),
      archiveExceptionOnly: false,
      graphQuery,
      fromApp,
    };
  }

  return {
    page: "graph",
    noteId: null,
    edgeId: null,
    archiveExceptionOnly: false,
    graphQuery,
    fromApp,
  };
}

export function buildGraphHref(options?: Partial<GraphQueryOptions>): string {
  const params = new URLSearchParams();
  if (options?.viewMode === "chunks") {
    params.set("view", "chunks");
  }
  if (options?.viewMode !== "chunks" && options?.notesDiscoveryMode === "whole") {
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
  const query = params.toString();
  return query ? `/?${query}` : "/";
}

export function buildArchiveHref(exceptionOnly = false): string {
  return exceptionOnly ? "/archive?exception=1" : "/archive";
}

export function buildNoteHref(noteId: string): string {
  return `/notes/${encodeURIComponent(noteId)}`;
}

export function buildEdgeHref(edgeId: string): string {
  return `/edges/${encodeURIComponent(edgeId)}`;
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
