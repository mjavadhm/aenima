import type {
  CreateNotePayload,
  GraphResponse,
  HealthResponse,
  NoteItem,
  SyncEmbeddingsResponse,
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

export function createNote(payload: CreateNotePayload): Promise<NoteItem> {
  return requestJson<NoteItem>("/api/notes", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchGraph(minSimilarity = 0.45): Promise<GraphResponse> {
  const params = new URLSearchParams({
    min_similarity: minSimilarity.toFixed(2),
    status: "all",
  });
  return requestJson<GraphResponse>(`/api/graph?${params.toString()}`);
}

export function syncMissingEmbeddings(): Promise<SyncEmbeddingsResponse> {
  return requestJson<SyncEmbeddingsResponse>("/api/system/sync-embeddings", {
    method: "POST",
  });
}
