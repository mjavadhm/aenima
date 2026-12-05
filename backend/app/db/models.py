from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    ARRAY,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class Node(Base):
    """Core entry in the graph (notes in Phase 1, extensible to other types later)."""

    __tablename__ = "nodes"
    __table_args__ = (
        CheckConstraint(
            "occurred_precision IN ('exact', 'day', 'month', 'year')",
            name="ck_nodes_occurred_precision",
        ),
        CheckConstraint("impact BETWEEN 1 AND 5", name="ck_nodes_impact_range"),
        Index("idx_nodes_type", "type"),
        Index("idx_nodes_occurred_at", text("occurred_at DESC")),
        Index(
            "idx_nodes_title_trgm",
            "title",
            postgresql_using="gin",
            postgresql_ops={"title": "gin_trgm_ops"},
        ),
        Index(
            "idx_nodes_content_trgm",
            "content",
            postgresql_using="gin",
            postgresql_ops={"content": "gin_trgm_ops"},
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    type: Mapped[str] = mapped_column(String(50), nullable=False, server_default=text("'note'"))
    title: Mapped[str | None] = mapped_column(Text, nullable=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    occurred_precision: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        server_default=text("'exact'"),
    )
    impact: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    is_exception: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        server_default=text("false"),
    )
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata",
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    embeddings: Mapped[list["NodeEmbedding"]] = relationship(
        back_populates="node",
        cascade="all, delete-orphan",
    )


class NodeEmbedding(Base):
    """Embedding vector per node, embedding model, kind (whole or llm_chunk), and chunk index."""

    __tablename__ = "node_embeddings"
    __table_args__ = (
        CheckConstraint("kind IN ('whole', 'llm_chunk')", name="ck_node_embeddings_kind"),
        CheckConstraint("chunk_index >= 0", name="ck_node_embeddings_chunk_non_negative"),
        CheckConstraint("dimensions > 0", name="ck_node_embeddings_dimensions_positive"),
        UniqueConstraint(
            "node_id",
            "model",
            "kind",
            "chunk_index",
            name="uq_node_embeddings_node_model_kind_chunk",
        ),
        Index("idx_node_embeddings_model", "model"),
        Index("idx_node_embeddings_model_kind", "model", "kind"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    node_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("nodes.id", ondelete="CASCADE"),
        nullable=False,
    )
    model: Mapped[str] = mapped_column(String(100), nullable=False)
    kind: Mapped[str] = mapped_column(
        String(24),
        nullable=False,
        server_default=text("'whole'"),
    )
    chunk_index: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        server_default=text("0"),
    )
    start_line: Mapped[int | None] = mapped_column(Integer, nullable=True)
    end_line: Mapped[int | None] = mapped_column(Integer, nullable=True)
    chunk_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    dimensions: Mapped[int] = mapped_column(Integer, nullable=False)
    vector: Mapped[list[float]] = mapped_column(ARRAY(Float(precision=24)), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    node: Mapped[Node] = relationship(back_populates="embeddings")


class Dimension(Base):
    """User-defined connection dimensions (e.g. emotional, topical, somatic)."""

    __tablename__ = "dimensions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    color: Mapped[str] = mapped_column(String(16), nullable=False, server_default=text("'#64748B'"))
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class Concept(Base):
    """Personal named patterns/concepts assigned to edges."""

    __tablename__ = "concepts"
    __table_args__ = (
        Index(
            "idx_concepts_name_trgm",
            "name",
            postgresql_using="gin",
            postgresql_ops={"name": "gin_trgm_ops"},
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    name: Mapped[str] = mapped_column(String(150), nullable=False, unique=True)
    dimension_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("dimensions.id", ondelete="SET NULL"),
        nullable=True,
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )


class Edge(Base):
    """Connections between nodes (AI-suggested raw lines per mode/axis or user-accepted/manual lines)."""

    __tablename__ = "edges"
    __table_args__ = (
        CheckConstraint("origin IN ('ai_suggested', 'manual')", name="ck_edges_origin"),
        CheckConstraint("status IN ('suggested', 'accepted', 'rejected')", name="ck_edges_status"),
        CheckConstraint(
            "discovery_mode IN ('whole', 'whole_on_axes', 'chunk_on_axes', 'chunk_to_chunk') OR discovery_mode IS NULL",
            name="ck_edges_discovery_mode",
        ),
        CheckConstraint(
            "similarity >= 0.0 AND similarity <= 1.0",
            name="ck_edges_similarity_range",
        ),
        CheckConstraint("intensity BETWEEN 1 AND 5", name="ck_edges_intensity_range"),
        CheckConstraint("source_id <> target_id", name="ck_edges_no_self_loop"),
        Index(
            "uq_edges_ai_pair_mode_axis",
            func.least(text("source_id"), text("target_id")),
            func.greatest(text("source_id"), text("target_id")),
            func.coalesce(text("discovery_mode"), text("''")),
            func.coalesce(text("axis_key"), text("''")),
            unique=True,
            postgresql_where=text("origin = 'ai_suggested'"),
        ),
        Index("idx_edges_source", "source_id"),
        Index("idx_edges_target", "target_id"),
        Index("idx_edges_source_chunk", "source_chunk_id"),
        Index("idx_edges_target_chunk", "target_chunk_id"),
        Index("idx_edges_status", "status"),
        Index("idx_edges_dimension", "dimension_id"),
        Index("idx_edges_concept", "concept_id"),
        Index("idx_edges_discovery_mode", "discovery_mode"),
    )

    id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        primary_key=True,
        server_default=text("gen_random_uuid()"),
    )
    source_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("nodes.id", ondelete="CASCADE"),
        nullable=False,
    )
    target_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("nodes.id", ondelete="CASCADE"),
        nullable=False,
    )
    source_chunk_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("node_embeddings.id", ondelete="CASCADE"),
        nullable=True,
    )
    target_chunk_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("node_embeddings.id", ondelete="CASCADE"),
        nullable=True,
    )
    origin: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    discovery_mode: Mapped[str | None] = mapped_column(String(24), nullable=True)
    axis_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    evidence: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        server_default=text("'{}'::jsonb"),
    )
    similarity: Mapped[float | None] = mapped_column(Float(precision=24), nullable=True)
    dimension_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("dimensions.id", ondelete="SET NULL"),
        nullable=True,
    )
    concept_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("concepts.id", ondelete="SET NULL"),
        nullable=True,
    )
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    intensity: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
