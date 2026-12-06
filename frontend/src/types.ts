export type OccurredPrecision = "exact" | "day" | "month" | "year";
export type EdgeOrigin = "ai_suggested" | "manual";
export type EdgeStatus = "suggested" | "accepted" | "rejected";
export type GraphViewMode = "notes" | "chunks" | "hubs" | "shared";
export type DiscoveryMode = "whole" | "whole_on_axes" | "chunk_to_chunk";
export type GraphStatusFilter = "all" | "accepted" | "suggested";
export type GraphFilterLogic = "or" | "and";

export interface GraphFilterState {
  status: GraphStatusFilter;
  dimensionIds: number[];
  conceptIds: string[];
  filterLogic: GraphFilterLogic;
  fromOccurred: string | null;
  toOccurred: string | null;
  exceptionOnly: boolean;
  hideIsolated: boolean;
  focusNodeId: string | null;
  focusDepth: 1 | 2;
}

export interface NoteChunkItem {
  id: number;
  chunk_index: number;
  start_line: number | null;
  end_line: number | null;
  text: string;
}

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
  uses_legacy_discovery?: boolean;
  embedding_chunk_count: number;
}

export type LineSpan = [number, number];
export type BundleLayer = "core" | "surface";

export interface NoteBundle {
  id: number;
  layer: BundleLayer;
  spans: LineSpan[];
  assembled_text: string;
  is_current: boolean;
  has_embedding: boolean;
}

export interface ThreadLink {
  concept_id: string;
  name: string;
  bundle_id: number | null;
  spans: LineSpan[];
  needs_review: boolean;
}

export interface BundleSuggestion {
  note_id: string;
  title: string | null;
  bundle_id: number;
  content_revision: number;
  spans: LineSpan[];
  excerpt: string;
  similarity: number;
  source_bundle_id: number | null;
  source_spans: LineSpan[];
  source_excerpt: string | null;
}

export interface NoteBundles {
  content: string;
  content_revision: number;
  bundles: NoteBundle[];
  links: ThreadLink[];
  proposals_available?: boolean;
}

export interface BundleDraft {
  spans: LineSpan[];
  layer: BundleLayer;
}

export interface BundleProposals {
  content_revision: number;
  bundles: BundleDraft[];
}

export interface ConceptText {
  name: string;
  description: string | null;
}

export interface ConceptMatch extends ConceptText {
  id: string;
  similarity: number;
}

export type ConceptChoice = { concept_id: string } | { new_concept: ConceptText };

export interface CreateBundlePayload {
  content_revision: number;
  spans: LineSpan[];
  layer: BundleLayer;
  concept: ConceptChoice | null;
  replace_evidence: boolean;
  origin?: "manual" | "auto";
}

export interface CreateThreadLinkPayload {
  content_revision: number;
  bundle_id: number | null;
  concept: ConceptChoice;
  replace_evidence: boolean;
}

export interface ImportThread extends ConceptText {
  bundle_index?: number | null;
}

export interface ImportNote {
  title?: string | null;
  date?: string | null;
  body: string;
  bundles?: { spans: LineSpan[]; layer: BundleLayer }[];
  threads?: ImportThread[];
}

export interface ImportPreview {
  duplicates: { id: string; title: string | null; occurred_at: string }[];
  matches: ConceptMatch[][];
}

export interface ImportCommit {
  note: ImportNote;
  existing_note_id: string | null;
  decisions: (ConceptChoice | null)[];
}

export interface ImportResult {
  id: string;
  created: boolean;
}

export interface CreateNotePayload {
  title?: string | null;
  content: string;
  occurred_at?: string | null;
  occurred_precision?: OccurredPrecision;
  impact?: number | null;
  is_exception?: boolean;
}

export interface UpdateNotePayload {
  title?: string | null;
  content?: string;
  occurred_at?: string;
  occurred_precision?: OccurredPrecision;
  impact?: number | null;
  is_exception?: boolean;
}

export interface DimensionItem {
  id: number;
  name: string;
  color: string;
  description: string | null;
  sort_order: number;
  edge_count: number;
  created_at: string;
}

export interface ConceptItem {
  id: string;
  name: string;
  dimension_id: number | null;
  description: string | null;
  edge_count: number;
  created_at: string;
  updated_at: string;
}

export interface GraphNode {
  id: string;
  note_id?: string | null;
  concept_id?: string | null;
  chunk_id?: number | null;
  start_line?: number | null;
  end_line?: number | null;
  parent_title?: string | null;
  type: string;
  title: string | null;
  label: string;
  content: string;
  occurred_at: string;
  occurred_precision: OccurredPrecision;
  impact: number | null;
  is_exception: boolean;
  has_embedding: boolean;
  uses_legacy_discovery?: boolean;
  embedding_chunk_count: number;
  created_at: string;
}

export interface EdgeChunkEvidence {
  text: string;
  start_line?: number | null;
  end_line?: number | null;
}

export interface EdgeEvidence {
  spans?: LineSpan[];
  needs_review?: boolean;
  axis_text?: string;
  axis_start_line?: number | null;
  axis_end_line?: number | null;
  source_score?: number;
  target_score?: number;
  chunk_source?: EdgeChunkEvidence;
  chunk_target?: EdgeChunkEvidence;
  shared?: { source: ThreadWitness; target: ThreadWitness };
}

export interface ThreadWitness {
  spans: LineSpan[];
  needsReview: boolean;
}

export interface GraphEdge {
  id: string;
  source_id: string;
  target_id: string;
  source_chunk_id?: number | null;
  target_chunk_id?: number | null;
  graph_source_id?: string | null;
  graph_target_id?: string | null;
  origin: EdgeOrigin;
  status: EdgeStatus;
  discovery_mode: DiscoveryMode | null;
  axis_key: string | null;
  evidence: EdgeEvidence;
  similarity: number | null;
  dimension_id: number | null;
  dimension_name: string | null;
  dimension_color: string | null;
  display_color?: string;
  concept_id: string | null;
  concept_name: string | null;
  note: string | null;
  intensity: number | null;
  created_at: string;
}

export interface NoteDetailItem extends NoteItem {
  edges: GraphEdge[];
  chunks: NoteChunkItem[];
}

export interface EdgeDetailItem {
  edge: GraphEdge;
  source_node: GraphNode;
  target_node: GraphNode;
}

export interface CreateEdgePayload {
  source_id: string;
  target_id: string;
  source_chunk_id?: number | null;
  target_chunk_id?: number | null;
  dimension_id?: number | null;
  concept_id?: string | null;
  concept_name?: string | null;
  note?: string | null;
  intensity?: number | null;
}

export interface UpdateEdgePayload {
  status?: EdgeStatus;
  dimension_id?: number | null;
  clear_dimension?: boolean;
  concept_id?: string | null;
  concept_name?: string | null;
  clear_concept?: boolean;
  note?: string | null;
  intensity?: number | null;
}

export interface GraphMeta {
  total_nodes: number;
  embedded_nodes: number;
  missing_embeddings: number;
  filtered_nodes?: number | null;
  filtered_edges?: number | null;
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
  chunking_model?: string;
  counts: {
    nodes: number;
    edges: number;
    dimensions: number;
    concepts: number;
    missing_embeddings: number;
  };
}

export type SearchMode = "lexical" | "semantic" | "hybrid";
export type TimelineGranularity = "month" | "week";

export interface SearchMatchedChunk {
  chunk_id: number;
  chunk_index: number;
  start_line: number | null;
  end_line: number | null;
  spans?: LineSpan[];
  text: string;
  similarity: number;
}

export interface SearchResultItem {
  node: GraphNode;
  score: number;
  lexical_score: number;
  semantic_score: number;
  match_type: "lexical" | "semantic" | "both";
  matched_fields: string[];
  matched_snippet: string;
  matched_chunk: SearchMatchedChunk | null;
  concept_names: string[];
  dimension_names: string[];
}

export interface SearchResponse {
  query: string;
  mode: SearchMode;
  semantic_used: boolean;
  semantic_error: string | null;
  total: number;
  results: SearchResultItem[];
}

export interface ConceptUpdatePayload {
  name?: string;
  dimension_id?: number | null;
  clear_dimension?: boolean;
  description?: string | null;
}

export interface ConceptMergePayload {
  source_concept_id: string;
  target_concept_id: string;
}

export interface ConceptSplitPayload {
  source_concept_id: string;
  edge_ids: string[];
  target_concept_id?: string | null;
  new_name?: string | null;
  dimension_id?: number | null;
  description?: string | null;
}

export interface ConceptEdgeNodeBrief {
  id: string;
  title: string | null;
  label: string;
  occurred_at: string;
  occurred_precision: OccurredPrecision;
  is_exception: boolean;
}

export interface ConceptEdgeDetailItem {
  edge: GraphEdge;
  source: ConceptEdgeNodeBrief;
  target: ConceptEdgeNodeBrief;
}

export interface ConceptDetailItem {
  concept: ConceptItem;
  dimension_name: string | null;
  dimension_color: string | null;
  edges: ConceptEdgeDetailItem[];
  exception_nodes: ConceptEdgeNodeBrief[];
}

export interface ConceptMergeResponse {
  target: ConceptItem;
  moved_edges: number;
  deleted_concept_id: string;
}

export interface ConceptSplitResponse {
  source: ConceptItem;
  target: ConceptItem;
  moved_edges: number;
}

export interface TimelineBreakdownItem {
  id: string;
  name: string;
  color: string | null;
  count: number;
}

export interface TimelineBucket {
  period_key: string;
  label: string;
  start_at: string;
  end_at: string;
  note_count: number;
  exception_count: number;
  accepted_edge_count: number;
  dimensions: TimelineBreakdownItem[];
  concepts: TimelineBreakdownItem[];
}

export interface TimelineConceptTrend {
  id: string;
  name: string;
  dimension_id: number | null;
  dimension_name: string | null;
  dimension_color: string | null;
  count: number;
  exception_count: number;
}

export interface TimelineExceptionNote {
  id: string;
  title: string | null;
  label: string;
  excerpt: string;
  occurred_at: string;
  occurred_precision: OccurredPrecision;
  impact: number | null;
  concept_names: string[];
}

export interface TimelineSummary {
  total_notes: number;
  exception_notes: number;
  accepted_edges: number;
  active_concepts: number;
  granularity: TimelineGranularity;
}

export interface TimelineResponse {
  summary: TimelineSummary;
  buckets: TimelineBucket[];
  top_concepts: TimelineConceptTrend[];
  exception_notes: TimelineExceptionNote[];
}
