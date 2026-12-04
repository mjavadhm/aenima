export type OccurredPrecision = "exact" | "day" | "month" | "year";
export type EdgeOrigin = "ai_suggested" | "manual";
export type EdgeStatus = "suggested" | "accepted" | "rejected";

export interface NoteItem {
  id: string;
  type: string;
  title: string | null;
  content: string;
  occurred_at: string;
  occurred_precision: OccurredPrecision;
  impact: number | null;
  is_exception: boolean;
  created_at: string;
  updated_at: string;
  has_embedding: boolean;
  embedding_chunk_count: number;
}

export interface CreateNotePayload {
  title?: string | null;
  content: string;
  occurred_at?: string | null;
  occurred_precision?: OccurredPrecision;
  impact?: number | null;
  is_exception?: boolean;
}

export interface GraphNode {
  id: string;
  type: string;
  title: string | null;
  label: string;
  content: string;
  occurred_at: string;
  occurred_precision: OccurredPrecision;
  impact: number | null;
  is_exception: boolean;
  has_embedding: boolean;
  embedding_chunk_count: number;
  created_at: string;
}

export interface GraphEdge {
  id: string;
  source_id: string;
  target_id: string;
  origin: EdgeOrigin;
  status: EdgeStatus;
  similarity: number | null;
  dimension_id: number | null;
  concept_id: string | null;
  note: string | null;
  intensity: number | null;
  created_at: string;
}

export interface GraphMeta {
  total_nodes: number;
  embedded_nodes: number;
  missing_embeddings: number;
}

export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
  meta: GraphMeta;
}

export interface HealthResponse {
  status: string;
  database: string;
  embedding_model: string;
  counts: {
    nodes: number;
    edges: number;
    dimensions: number;
    concepts: number;
    missing_embeddings: number;
  };
}

export interface SyncEmbeddingsResponse {
  processed: number;
  succeeded: number;
  failed: number;
}
