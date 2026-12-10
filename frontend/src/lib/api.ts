import type {
  BundleSuggestion,
  BundleProposals,
  ConceptDetailItem,
  ConceptMatch,
  ConceptItem,
  ConceptMergePayload,
  ConceptMergeResponse,
  ConceptSplitPayload,
  ConceptSplitResponse,
  ConceptText,
  ConceptUpdatePayload,
  CreateBundlePayload,
  CreateEdgePayload,
  CreateNotePayload,
  CreateThreadLinkPayload,
  DimensionItem,
  DiscoveryMode,
  EdgeDetailItem,
  GraphEdge,
  GraphFilterState,
  GraphResponse,
  GraphViewMode,
  HealthResponse,
  ImportCommit,
  ImportNote,
  ImportPreview,
  ImportResult,
  NoteBundles,
  NoteDetailItem,
  NoteItem,
  SearchMode,
  SearchResponse,
  TimelineGranularity,
  TimelineResponse,
  UpdateEdgePayload,
  UpdateNotePayload,
} from "../types";
import { notifyWorkspaceChanged } from "./tabSync";

const SESSION_URL = "/api/auth/session";
export const SESSION_EXPIRED_EVENT = "aenima:session-expired";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
    ...init,
  });

  if (!response.ok) {
    if (response.status === 401 && url !== SESSION_URL) {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    }
    let message = `درخواست با کد ${response.status} ناموفق بود.`;
    try {
      const body = (await response.json()) as { detail?: string | { msg: string }[] };
      if (typeof body.detail === "string" && body.detail) {
        message = body.detail;
      } else if (Array.isArray(body.detail) && body.detail[0]?.msg) {
        message = body.detail[0].msg;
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

export function fetchSession(signal: AbortSignal): Promise<{ expires_in: number | null }> {
  return requestJson(SESSION_URL, { signal });
}

export function unlockWorkspace(password: string): Promise<{ expires_in: number }> {
  return requestJson(SESSION_URL, { method: "POST", body: JSON.stringify({ password }) });
}

export function lockWorkspace(): Promise<void> {
  return requestJson(SESSION_URL, { method: "DELETE" });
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

export function fetchNoteBundles(noteId: string): Promise<NoteBundles> {
  return requestJson<NoteBundles>(`/api/notes/${noteId}/bundles`);
}

export function requestBundleProposals(noteId: string, revision: number): Promise<BundleProposals> {
  return requestJson(`/api/notes/${noteId}/bundle-proposals`, {
    method: "POST",
    body: JSON.stringify({ content_revision: revision }),
  });
}

export function fetchBundleSuggestions(noteId: string): Promise<BundleSuggestion[]> {
  return requestJson(`/api/notes/${noteId}/bundle-suggestions`);
}

export function fetchConceptSuggestions(conceptId: string): Promise<BundleSuggestion[]> {
  return requestJson(`/api/hubs/${conceptId}/suggestions`);
}

export function fetchImportPrompt(body: string): Promise<{ prompt: string }> {
  return requestJson("/api/import/prompt", { method: "POST", body: JSON.stringify({ body }) });
}

export function previewImportedNote(note: ImportNote): Promise<ImportPreview> {
  return requestJson("/api/import/note/preview", { method: "POST", body: JSON.stringify(note) });
}

export async function commitImportedNote(payload: ImportCommit): Promise<ImportResult> {
  const result = await requestJson<ImportResult>("/api/import/note/commit", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("note-imported");
  return result;
}

export function findConceptMatches(concept: ConceptText): Promise<ConceptMatch[]> {
  return requestJson<ConceptMatch[]>("/api/hubs/matches", {
    method: "POST",
    body: JSON.stringify(concept),
  });
}

export function createNoteBundle(noteId: string, payload: CreateBundlePayload): Promise<NoteBundles> {
  return requestJson<NoteBundles>(`/api/notes/${noteId}/bundles`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function createThreadLink(noteId: string, payload: CreateThreadLinkPayload): Promise<NoteBundles> {
  return requestJson<NoteBundles>(`/api/notes/${noteId}/thread-links`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function deleteThreadLink(noteId: string, conceptId: string): Promise<NoteBundles> {
  return requestJson<NoteBundles>(`/api/notes/${noteId}/thread-links/${conceptId}`, { method: "DELETE" });
}

export function fetchEdgeDetail(edgeId: string): Promise<EdgeDetailItem> {
  return requestJson<EdgeDetailItem>(`/api/edges/${edgeId}`);
}

export async function createNote(payload: CreateNotePayload): Promise<NoteItem> {
  const created = await requestJson<NoteItem>("/api/notes", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("note-created");
  return created;
}

export async function updateNote(noteId: string, payload: UpdateNotePayload): Promise<NoteItem> {
  const updated = await requestJson<NoteItem>(`/api/notes/${noteId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("note-updated");
  return updated;
}

export async function deleteNote(noteId: string): Promise<void> {
  await requestJson<void>(`/api/notes/${noteId}`, {
    method: "DELETE",
  });
  notifyWorkspaceChanged("note-deleted");
}

export function fetchGraph(
  minSimilarity = 0.72,
  viewMode: GraphViewMode = "notes",
  discoveryMode: DiscoveryMode = "whole_on_axes",
  filters?: Partial<GraphFilterState>
): Promise<GraphResponse> {
  const isChunks = viewMode === "chunks";
  const isShared = viewMode === "shared";
  const params = new URLSearchParams({
    min_similarity: minSimilarity.toFixed(2),
    view_mode: isShared ? "hubs" : viewMode,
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
  if (!isShared && filters?.hideIsolated) {
    params.set("hide_isolated", "true");
  }
  if (!isShared && filters?.focusNodeId) {
    params.set("focus_node_id", filters.focusNodeId);
    params.set("depth", String(filters.focusDepth ?? 1));
  }
  return requestJson<GraphResponse>(`/api/graph?${params.toString()}`);
}

export function fetchDimensions(): Promise<DimensionItem[]> {
  return requestJson<DimensionItem[]>("/api/dimensions");
}

export async function createDimension(payload: {
  name: string;
  color: string;
  description?: string | null;
}): Promise<DimensionItem> {
  const created = await requestJson<DimensionItem>("/api/dimensions", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("dimension-created");
  return created;
}

export async function updateDimension(
  dimensionId: number,
  payload: {
    name?: string;
    color?: string;
    description?: string | null;
    sort_order?: number;
  }
): Promise<DimensionItem> {
  const updated = await requestJson<DimensionItem>(`/api/dimensions/${dimensionId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("dimension-updated");
  return updated;
}

export async function deleteDimension(dimensionId: number): Promise<void> {
  await requestJson<void>(`/api/dimensions/${dimensionId}`, {
    method: "DELETE",
  });
  notifyWorkspaceChanged("dimension-deleted");
}

export function fetchConcepts(): Promise<ConceptItem[]> {
  return requestJson<ConceptItem[]>("/api/concepts");
}

export function fetchConceptDetail(conceptId: string): Promise<ConceptDetailItem> {
  return requestJson<ConceptDetailItem>(`/api/concepts/${conceptId}`);
}

export async function createConcept(payload: {
  name: string;
  dimension_id?: number | null;
  description?: string | null;
}): Promise<ConceptItem> {
  const created = await requestJson<ConceptItem>("/api/concepts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("concept-created");
  return created;
}

export async function updateConcept(
  conceptId: string,
  payload: ConceptUpdatePayload
): Promise<ConceptItem> {
  const updated = await requestJson<ConceptItem>(`/api/concepts/${conceptId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("concept-updated");
  return updated;
}

export async function deleteConcept(conceptId: string): Promise<void> {
  await requestJson<void>(`/api/concepts/${conceptId}`, {
    method: "DELETE",
  });
  notifyWorkspaceChanged("concept-deleted");
}

export async function mergeConcepts(payload: ConceptMergePayload): Promise<ConceptMergeResponse> {
  const res = await requestJson<ConceptMergeResponse>("/api/concepts/merge", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("concepts-merged");
  return res;
}

export async function splitConcept(payload: ConceptSplitPayload): Promise<ConceptSplitResponse> {
  const res = await requestJson<ConceptSplitResponse>("/api/concepts/split", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("concept-split");
  return res;
}

export function searchNotes(options: {
  q: string;
  mode?: SearchMode;
  exceptionOnly?: boolean;
  dimensionIds?: number[];
  conceptIds?: string[];
  fromOccurred?: string | null;
  toOccurred?: string | null;
  limit?: number;
}): Promise<SearchResponse> {
  const params = new URLSearchParams({
    q: options.q,
    mode: options.mode ?? "hybrid",
  });
  if (options.exceptionOnly) {
    params.set("exception_only", "true");
  }
  for (const dimId of options.dimensionIds ?? []) {
    params.append("dimension_ids", String(dimId));
  }
  for (const cid of options.conceptIds ?? []) {
    params.append("concept_ids", cid);
  }
  if (options.fromOccurred) {
    params.set("from_occurred", options.fromOccurred);
  }
  if (options.toOccurred) {
    params.set("to_occurred", options.toOccurred);
  }
  if (options.limit) {
    params.set("limit", String(options.limit));
  }
  return requestJson<SearchResponse>(`/api/search?${params.toString()}`);
}

export function fetchTimeline(options?: {
  granularity?: TimelineGranularity;
  fromOccurred?: string | null;
  toOccurred?: string | null;
  dimensionId?: number | null;
  conceptId?: string | null;
  exceptionOnly?: boolean;
}): Promise<TimelineResponse> {
  const params = new URLSearchParams({
    granularity: options?.granularity ?? "month",
  });
  if (options?.fromOccurred) {
    params.set("from_occurred", options.fromOccurred);
  }
  if (options?.toOccurred) {
    params.set("to_occurred", options.toOccurred);
  }
  if (options?.dimensionId !== undefined && options.dimensionId !== null) {
    params.set("dimension_id", String(options.dimensionId));
  }
  if (options?.conceptId) {
    params.set("concept_id", options.conceptId);
  }
  if (options?.exceptionOnly) {
    params.set("exception_only", "true");
  }
  return requestJson<TimelineResponse>(`/api/dashboard/timeline?${params.toString()}`);
}

export async function createManualEdge(payload: CreateEdgePayload): Promise<GraphEdge> {
  const created = await requestJson<GraphEdge>("/api/edges", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("edge-created");
  return created;
}

export async function updateEdge(edgeId: string, payload: UpdateEdgePayload): Promise<GraphEdge> {
  const updated = await requestJson<GraphEdge>(`/api/edges/${edgeId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  notifyWorkspaceChanged("edge-updated");
  return updated;
}

export async function deleteEdge(edgeId: string): Promise<void> {
  await requestJson<void>(`/api/edges/${edgeId}`, {
    method: "DELETE",
  });
  notifyWorkspaceChanged("edge-deleted");
}
