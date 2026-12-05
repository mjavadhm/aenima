import type {
  ConceptItem,
  CreateEdgePayload,
  CreateNotePayload,
  DimensionItem,
  DiscoveryMode,
  GraphEdge,
  GraphFilterState,
  GraphResponse,
  GraphViewMode,
  HealthResponse,
  NoteDetailItem,
  NoteItem,
  SyncEmbeddingsResponse,
  UpdateEdgePayload,
  UpdateNotePayload,
} from "../types";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
    ...init,
  });

  if (!response.ok) {
    let message = `درخواست با کد ${response.status} ناموفق بود.`;
    try {
      const body = (await response.json()) as { detail?: string };
      if (body.detail) {
        message = body.detail;
      }
    } catch {
      // Fall back to status-based error text.
    }
    throw new Error(message);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/health");
}

export function fetchNotes(isExceptionOnly = false): Promise<NoteItem[]> {
  const params = new URLSearchParams();
  if (isExceptionOnly) {
    params.set("is_exception", "true");
  }
  const query = params.toString();
  return requestJson<NoteItem[]>(`/api/notes${query ? `?${query}` : ""}`);
}

export function fetchNoteDetail(noteId: string): Promise<NoteDetailItem> {
  return requestJson<NoteDetailItem>(`/api/notes/${noteId}`);
}

export function createNote(payload: CreateNotePayload): Promise<NoteItem> {
  return requestJson<NoteItem>("/api/notes", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateNote(noteId: string, payload: UpdateNotePayload): Promise<NoteItem> {
  return requestJson<NoteItem>(`/api/notes/${noteId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function deleteNote(noteId: string): Promise<void> {
  return requestJson<void>(`/api/notes/${noteId}`, {
    method: "DELETE",
  });
}

export function fetchGraph(
  minSimilarity = 0.72,
  viewMode: GraphViewMode = "notes",
  discoveryMode: DiscoveryMode = "whole_on_axes",
  filters?: Partial<GraphFilterState>
): Promise<GraphResponse> {
  const isChunks = viewMode === "chunks";
  const params = new URLSearchParams({
    min_similarity: minSimilarity.toFixed(2),
    view_mode: viewMode,
    discovery_mode: discoveryMode,
    status: isChunks ? "suggested" : (filters?.status ?? "all"),
  });
  if (!isChunks) {
    if (filters?.filterLogic) {
      params.set("filter_logic", filters.filterLogic);
    }
    for (const dimId of filters?.dimensionIds ?? []) {
      params.append("dimension_ids", String(dimId));
    }
    for (const conceptId of filters?.conceptIds ?? []) {
      params.append("concept_ids", conceptId);
    }
  }
  if (filters?.fromOccurred) {
    params.set("from_occurred", filters.fromOccurred);
  }
  if (filters?.toOccurred) {
    params.set("to_occurred", filters.toOccurred);
  }
  if (filters?.exceptionOnly) {
    params.set("exception_only", "true");
  }
  if (filters?.hideIsolated) {
    params.set("hide_isolated", "true");
  }
  if (filters?.focusNodeId) {
    params.set("focus_node_id", filters.focusNodeId);
    params.set("depth", String(filters.focusDepth ?? 1));
  }
  return requestJson<GraphResponse>(`/api/graph?${params.toString()}`);
}

export function syncMissingEmbeddings(): Promise<SyncEmbeddingsResponse> {
  return requestJson<SyncEmbeddingsResponse>("/api/system/sync-embeddings", {
    method: "POST",
  });
}

export function fetchDimensions(): Promise<DimensionItem[]> {
  return requestJson<DimensionItem[]>("/api/dimensions");
}

export function createDimension(payload: {
  name: string;
  color: string;
  description?: string | null;
}): Promise<DimensionItem> {
  return requestJson<DimensionItem>("/api/dimensions", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateDimension(
  dimensionId: number,
  payload: {
    name?: string;
    color?: string;
    description?: string | null;
    sort_order?: number;
  }
): Promise<DimensionItem> {
  return requestJson<DimensionItem>(`/api/dimensions/${dimensionId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function deleteDimension(dimensionId: number): Promise<void> {
  return requestJson<void>(`/api/dimensions/${dimensionId}`, {
    method: "DELETE",
  });
}

export function fetchConcepts(): Promise<ConceptItem[]> {
  return requestJson<ConceptItem[]>("/api/concepts");
}

export function createManualEdge(payload: CreateEdgePayload): Promise<GraphEdge> {
  return requestJson<GraphEdge>("/api/edges", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateEdge(edgeId: string, payload: UpdateEdgePayload): Promise<GraphEdge> {
  return requestJson<GraphEdge>(`/api/edges/${edgeId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function deleteEdge(edgeId: string): Promise<void> {
  return requestJson<void>(`/api/edges/${edgeId}`, {
    method: "DELETE",
  });
}
