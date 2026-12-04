from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


PrecisionType = Literal["exact", "day", "month", "year"]
EdgeOriginType = Literal["ai_suggested", "manual"]
EdgeStatusType = Literal["suggested", "accepted", "rejected"]
GraphStatusFilter = Literal["all", "suggested", "accepted"]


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
        stripped = value.strip()
        if not stripped:
            raise ValueError("Note content cannot be empty.")
        return value

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None


class EdgeSummaryOut(BaseModel):
    """Serialized edge returned by graph and note detail endpoints."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    source_id: UUID
    target_id: UUID
    origin: EdgeOriginType
    status: EdgeStatusType
    similarity: float | None = None
    dimension_id: int | None = None
    concept_id: UUID | None = None
    note: str | None = None
    intensity: int | None = None
    created_at: datetime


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
    embedding_chunk_count: int = 0


class NoteDetailOut(NoteOut):
    """Full note details including directly connected edges."""

    edges: list[EdgeSummaryOut] = Field(default_factory=list)


class GraphNodeOut(BaseModel):
    """Graph node representation for Cytoscape rendering."""

    id: UUID
    type: str
    title: str | None = None
    label: str
    content: str
    occurred_at: datetime
    occurred_precision: PrecisionType
    impact: int | None = None
    is_exception: bool
    has_embedding: bool
    embedding_chunk_count: int
    created_at: datetime


class GraphMetaOut(BaseModel):
    """Aggregate embedding health counters returned alongside graph data."""

    total_nodes: int
    embedded_nodes: int
    missing_embeddings: int


class GraphResponse(BaseModel):
    """Payload returned by GET /api/graph."""

    nodes: list[GraphNodeOut]
    edges: list[EdgeSummaryOut]
    meta: GraphMetaOut


class SyncEmbeddingsOut(BaseModel):
    """Result summary for backfilling missing note embeddings."""

    processed: int
    succeeded: int
    failed: int
