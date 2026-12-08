from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


PrecisionType = Literal["exact", "day", "month", "year"]
EdgeOriginType = Literal["ai_suggested", "manual"]
EdgeStatusType = Literal["suggested", "accepted", "rejected"]
DiscoveryModeType = Literal["whole", "whole_on_axes", "chunk_to_chunk"]
GraphViewMode = Literal["notes", "chunks", "hubs"]
GraphStatusFilter = Literal["all", "suggested", "accepted"]
GraphFilterLogic = Literal["or", "and"]
SearchMode = Literal["lexical", "semantic", "hybrid"]
TimelineGranularity = Literal["month", "week"]


def _strip_optional_text(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


class NoteCreate(BaseModel):
    """Request payload for creating a new note node."""

    title: str | None = Field(default=None, max_length=250)
    content: str = Field(..., min_length=1)
    occurred_at: datetime | None = None
    occurred_precision: PrecisionType = "exact"
    impact: int | None = Field(default=None, ge=1, le=5)
    is_exception: bool = False

    @field_validator("content")
    @classmethod
    def validate_content_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Note content cannot be empty.")
        return value

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str | None) -> str | None:
        return _strip_optional_text(value)


class NoteUpdate(BaseModel):
    """Request payload for editing an existing note."""

    title: str | None = Field(default=None, max_length=250)
    content: str | None = None
    occurred_at: datetime | None = None
    occurred_precision: PrecisionType | None = None
    impact: int | None = Field(default=None, ge=1, le=5)
    is_exception: bool | None = None

    @field_validator("content")
    @classmethod
    def validate_optional_content(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("Note content cannot be empty.")
        return value

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str | None) -> str | None:
        return _strip_optional_text(value)


class DimensionCreate(BaseModel):
    """Payload for creating a connection dimension."""

    name: str = Field(..., min_length=1, max_length=100)
    color: str = Field(default="#64748B", pattern=r"^#[0-9A-Fa-f]{6}$")
    description: str | None = None

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Dimension name cannot be empty.")
        return stripped

    @field_validator("description")
    @classmethod
    def normalize_description(cls, value: str | None) -> str | None:
        return _strip_optional_text(value)


class DimensionUpdate(BaseModel):
    """Payload for editing an existing dimension."""

    name: str | None = Field(default=None, min_length=1, max_length=100)
    color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    description: str | None = None
    sort_order: int | None = None

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("Dimension name cannot be empty.")
        return value.strip() if value is not None else None

    @field_validator("description")
    @classmethod
    def normalize_description(cls, value: str | None) -> str | None:
        return _strip_optional_text(value)


class DimensionOut(BaseModel):
    """Serialized connection dimension."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    color: str
    description: str | None = None
    sort_order: int
    edge_count: int = 0
    created_at: datetime


class ConceptCreate(BaseModel):
    """Payload for creating a named pattern/concept."""

    name: str = Field(..., min_length=1, max_length=150)
    dimension_id: int | None = None
    description: str | None = None

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Concept name cannot be empty.")
        return stripped

    @field_validator("description")
    @classmethod
    def normalize_description(cls, value: str | None) -> str | None:
        return _strip_optional_text(value)


class ConceptOut(BaseModel):
    """Serialized personal concept."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    dimension_id: int | None = None
    description: str | None = None
    edge_count: int = 0
    created_at: datetime
    updated_at: datetime


class ConceptUpdate(BaseModel):
    """Payload for renaming or editing an existing concept."""

    name: str | None = Field(default=None, min_length=1, max_length=150)
    dimension_id: int | None = None
    clear_dimension: bool = False
    description: str | None = None

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("Concept name cannot be empty.")
        return value.strip() if value is not None else None

    @field_validator("description")
    @classmethod
    def normalize_description(cls, value: str | None) -> str | None:
        return _strip_optional_text(value)


class ConceptMergeRequest(BaseModel):
    """Payload for merging source concept edges into target concept."""

    source_concept_id: UUID
    target_concept_id: UUID


class ConceptSplitRequest(BaseModel):
    """Payload for moving a subset of edges from a concept into a new or existing concept."""

    source_concept_id: UUID
    edge_ids: list[UUID] = Field(..., min_length=1)
    target_concept_id: UUID | None = None
    new_name: str | None = Field(default=None, min_length=1, max_length=150)
    dimension_id: int | None = None
    description: str | None = None

    @field_validator("new_name")
    @classmethod
    def normalize_new_name(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("New concept name cannot be empty.")
        return value.strip() if value is not None else None

    @field_validator("description")
    @classmethod
    def normalize_description(cls, value: str | None) -> str | None:
        return _strip_optional_text(value)


class ConceptEdgeNodeBrief(BaseModel):
    """Compact note summary used in concept evolution and exception inspection."""

    id: UUID
    title: str | None = None
    label: str
    occurred_at: datetime
    occurred_precision: PrecisionType
    is_exception: bool


class ConceptEdgeDetailOut(BaseModel):
    """Accepted edge belonging to a concept along with both endpoint note briefs."""

    edge: "EdgeSummaryOut"
    source: ConceptEdgeNodeBrief
    target: ConceptEdgeNodeBrief


class ConceptDetailOut(BaseModel):
    """Full concept profile with connected edges and related exception notes."""

    concept: ConceptOut
    dimension_name: str | None = None
    dimension_color: str | None = None
    edges: list[ConceptEdgeDetailOut] = Field(default_factory=list)
    exception_nodes: list[ConceptEdgeNodeBrief] = Field(default_factory=list)


class ConceptMergeOut(BaseModel):
    """Result of merging one concept into another."""

    target: ConceptOut
    moved_edges: int
    deleted_concept_id: UUID


class ConceptSplitOut(BaseModel):
    """Result of splitting selected edges off into a target/new concept."""

    source: ConceptOut
    target: ConceptOut
    moved_edges: int


class EdgeCreate(BaseModel):
    """Payload for creating a manual connection between two nodes or two chunks."""

    source_id: UUID
    target_id: UUID
    source_chunk_id: int | None = None
    target_chunk_id: int | None = None
    dimension_id: int | None = None
    concept_id: UUID | None = None
    concept_name: str | None = Field(default=None, max_length=150)
    note: str | None = None
    intensity: int | None = Field(default=None, ge=1, le=5)

    @field_validator("concept_name", "note")
    @classmethod
    def normalize_text_fields(cls, value: str | None) -> str | None:
        return _strip_optional_text(value)


class EdgeUpdate(BaseModel):
    """Payload for accepting, annotating, or rejecting an edge."""

    status: EdgeStatusType | None = None
    dimension_id: int | None = None
    clear_dimension: bool = False
    concept_id: UUID | None = None
    concept_name: str | None = Field(default=None, max_length=150)
    clear_concept: bool = False
    note: str | None = None
    intensity: int | None = Field(default=None, ge=1, le=5)

    @field_validator("concept_name", "note")
    @classmethod
    def normalize_text_fields(cls, value: str | None) -> str | None:
        return _strip_optional_text(value)


class EdgeSummaryOut(BaseModel):
    """Serialized edge returned by graph, edge, and note detail endpoints."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    source_id: UUID
    target_id: UUID
    source_chunk_id: int | None = None
    target_chunk_id: int | None = None
    graph_source_id: str | None = None
    graph_target_id: str | None = None
    origin: EdgeOriginType
    status: EdgeStatusType
    discovery_mode: str | None = None
    axis_key: str | None = None
    evidence: dict[str, Any] = Field(default_factory=dict)
    similarity: float | None = None
    dimension_id: int | None = None
    dimension_name: str | None = None
    dimension_color: str | None = None
    concept_id: UUID | None = None
    concept_name: str | None = None
    note: str | None = None
    intensity: int | None = None
    created_at: datetime


class NoteChunkOut(BaseModel):
    """LLM-extracted cohesive section of a note."""

    id: int
    chunk_index: int
    start_line: int | None = None
    end_line: int | None = None
    text: str


class NoteOut(BaseModel):
    """Serialized note summary for list and creation responses."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    type: str
    title: str | None = None
    content: str
    occurred_at: datetime
    occurred_precision: PrecisionType
    impact: int | None = None
    is_exception: bool
    created_at: datetime
    updated_at: datetime
    has_embedding: bool = False
    uses_legacy_discovery: bool = False
    embedding_chunk_count: int = 0


class NoteDetailOut(NoteOut):
    """Full note details including directly connected edges and extracted chunks."""

    edges: list[EdgeSummaryOut] = Field(default_factory=list)
    chunks: list[NoteChunkOut] = Field(default_factory=list)


class GraphNodeOut(BaseModel):
    """Graph node representation (a full note in Notes view or an LLM chunk in Chunks view)."""

    id: str
    note_id: UUID | None = None
    concept_id: UUID | None = None
    chunk_id: int | None = None
    start_line: int | None = None
    end_line: int | None = None
    parent_title: str | None = None
    type: str
    title: str | None = None
    label: str
    content: str
    occurred_at: datetime
    occurred_precision: PrecisionType
    impact: int | None = None
    is_exception: bool
    has_embedding: bool
    uses_legacy_discovery: bool = False
    embedding_chunk_count: int
    created_at: datetime


class GraphMetaOut(BaseModel):
    """Aggregate embedding health and view counters returned alongside graph data."""

    total_nodes: int
    embedded_nodes: int
    missing_embeddings: int
    filtered_nodes: int | None = None
    filtered_edges: int | None = None


class GraphResponse(BaseModel):
    """Payload returned by GET /api/graph."""

    nodes: list[GraphNodeOut]
    edges: list[EdgeSummaryOut]
    meta: GraphMetaOut


class EdgeDetailOut(BaseModel):
    """Single edge payload with both endpoint graph nodes (note or chunk level)."""

    edge: EdgeSummaryOut
    source_node: GraphNodeOut
    target_node: GraphNodeOut


class SyncEmbeddingsOut(BaseModel):
    """Result summary for backfilling missing note embeddings."""

    processed: int
    succeeded: int
    failed: int


class SearchMatchedChunkOut(BaseModel):
    """Best semantically matching LLM chunk for a search hit."""

    chunk_id: int
    chunk_index: int
    start_line: int | None = None
    end_line: int | None = None
    spans: list[tuple[int, int]] = Field(default_factory=list)
    text: str
    similarity: float


class SearchResultItemOut(BaseModel):
    """Ranked note result returned by GET /api/search."""

    node: GraphNodeOut
    score: float
    lexical_score: float
    semantic_score: float
    match_type: Literal["lexical", "semantic", "both"]
    matched_fields: list[str] = Field(default_factory=list)
    matched_snippet: str
    matched_chunk: SearchMatchedChunkOut | None = None
    concept_names: list[str] = Field(default_factory=list)
    dimension_names: list[str] = Field(default_factory=list)


class SearchResponse(BaseModel):
    """Payload returned by GET /api/search."""

    query: str
    mode: SearchMode
    semantic_used: bool
    semantic_error: str | None = None
    total: int
    results: list[SearchResultItemOut]


class TimelineBreakdownItem(BaseModel):
    """Dimension or concept frequency inside a timeline period."""

    id: str
    name: str
    color: str | None = None
    count: int


class TimelineBucketOut(BaseModel):
    """Single Jalali month/week bucket aggregated strictly by occurred_at."""

    period_key: str
    label: str
    start_at: datetime
    end_at: datetime
    note_count: int
    exception_count: int
    accepted_edge_count: int
    dimensions: list[TimelineBreakdownItem] = Field(default_factory=list)
    concepts: list[TimelineBreakdownItem] = Field(default_factory=list)


class TimelineConceptTrendOut(BaseModel):
    """Concept ranking across the selected timeline window."""

    id: UUID
    name: str
    dimension_id: int | None = None
    dimension_name: str | None = None
    dimension_color: str | None = None
    count: int
    exception_count: int


class TimelineExceptionNoteOut(BaseModel):
    """Summary of an exception note appearing inside the timeline window."""

    id: UUID
    title: str | None = None
    label: str
    excerpt: str
    occurred_at: datetime
    occurred_precision: PrecisionType
    impact: int | None = None
    concept_names: list[str] = Field(default_factory=list)


class TimelineSummaryOut(BaseModel):
    """Aggregate KPIs for the timeline window."""

    total_notes: int
    exception_notes: int
    accepted_edges: int
    active_concepts: int
    granularity: TimelineGranularity


class TimelineResponse(BaseModel):
    """Payload returned by GET /api/dashboard/timeline."""

    summary: TimelineSummaryOut
    buckets: list[TimelineBucketOut]
    top_concepts: list[TimelineConceptTrendOut]
    exception_notes: list[TimelineExceptionNoteOut]
