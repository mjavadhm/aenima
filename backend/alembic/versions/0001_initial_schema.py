"""Initial Ænima Phase 1 schema.

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-12-04
"""

from alembic import op

revision = "0001_initial_schema"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm;")

    op.execute(
        """
        CREATE TABLE nodes (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            type VARCHAR(50) NOT NULL DEFAULT 'note',
            title TEXT,
            content TEXT NOT NULL,
            occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            occurred_precision VARCHAR(16) NOT NULL DEFAULT 'exact'
                CHECK (occurred_precision IN ('exact', 'day', 'month', 'year')),
            impact SMALLINT CHECK (impact BETWEEN 1 AND 5),
            is_exception BOOLEAN NOT NULL DEFAULT FALSE,
            metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )
    op.execute("CREATE INDEX idx_nodes_type ON nodes (type);")
    op.execute("CREATE INDEX idx_nodes_occurred_at ON nodes (occurred_at DESC);")
    op.execute("CREATE INDEX idx_nodes_content_trgm ON nodes USING GIN (content gin_trgm_ops);")

    op.execute(
        """
        CREATE TABLE node_embeddings (
            id BIGSERIAL PRIMARY KEY,
            node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
            model VARCHAR(100) NOT NULL,
            dimensions INTEGER NOT NULL CHECK (dimensions > 0),
            vector REAL[] NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (node_id, model)
        );
        """
    )
    op.execute("CREATE INDEX idx_node_embeddings_model ON node_embeddings (model);")

    op.execute(
        """
        CREATE TABLE dimensions (
            id SERIAL PRIMARY KEY,
            name VARCHAR(100) NOT NULL UNIQUE,
            color VARCHAR(16) NOT NULL DEFAULT '#64748B',
            description TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )

    op.execute(
        """
        CREATE TABLE concepts (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            name VARCHAR(150) NOT NULL UNIQUE,
            dimension_id INTEGER REFERENCES dimensions(id) ON DELETE SET NULL,
            description TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )
    op.execute("CREATE INDEX idx_concepts_name_trgm ON concepts USING GIN (name gin_trgm_ops);")

    op.execute(
        """
        CREATE TABLE edges (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            source_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
            target_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
            origin VARCHAR(20) NOT NULL CHECK (origin IN ('ai_suggested', 'manual')),
            status VARCHAR(20) NOT NULL CHECK (status IN ('suggested', 'accepted', 'rejected')),
            similarity REAL CHECK (similarity >= 0.0 AND similarity <= 1.0),
            dimension_id INTEGER REFERENCES dimensions(id) ON DELETE SET NULL,
            concept_id UUID REFERENCES concepts(id) ON DELETE SET NULL,
            note TEXT,
            intensity SMALLINT CHECK (intensity BETWEEN 1 AND 5),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CHECK (source_id <> target_id)
        );
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX uq_edges_ai_pair
            ON edges (LEAST(source_id, target_id), GREATEST(source_id, target_id))
            WHERE origin = 'ai_suggested';
        """
    )
    op.execute("CREATE INDEX idx_edges_source ON edges (source_id);")
    op.execute("CREATE INDEX idx_edges_target ON edges (target_id);")
    op.execute("CREATE INDEX idx_edges_status ON edges (status);")
    op.execute("CREATE INDEX idx_edges_dimension ON edges (dimension_id);")
    op.execute("CREATE INDEX idx_edges_concept ON edges (concept_id);")

    op.execute(
        """
        INSERT INTO dimensions (name, color, sort_order) VALUES
            ('حسی', '#EC4899', 1),
            ('موضوعی', '#3B82F6', 2),
            ('جسمی', '#10B981', 3),
            ('رفتاری', '#F59E0B', 4),
            ('زمانی', '#8B5CF6', 5)
        ON CONFLICT (name) DO NOTHING;
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS edges;")
    op.execute("DROP TABLE IF EXISTS concepts;")
    op.execute("DROP TABLE IF EXISTS dimensions;")
    op.execute("DROP TABLE IF EXISTS node_embeddings;")
    op.execute("DROP TABLE IF EXISTS nodes;")
