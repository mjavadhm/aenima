"""Support 3-mode discovery (whole, whole_on_axes, chunk_on_axes) with LLM chunks.

Revision ID: 0003_three_mode_discovery
Revises: 0002_chunked_embeddings
Create Date: 2026-12-05
"""

from alembic import op

revision = "0003_three_mode_discovery"
down_revision = "0002_chunked_embeddings"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE node_embeddings
            ADD COLUMN IF NOT EXISTS kind VARCHAR(24) NOT NULL DEFAULT 'whole',
            ADD COLUMN IF NOT EXISTS start_line INTEGER,
            ADD COLUMN IF NOT EXISTS end_line INTEGER,
            ADD COLUMN IF NOT EXISTS chunk_text TEXT;
        """
    )
    op.execute(
        """
        ALTER TABLE node_embeddings
            DROP CONSTRAINT IF EXISTS uq_node_embeddings_node_model_chunk,
            ADD CONSTRAINT ck_node_embeddings_kind CHECK (kind IN ('whole', 'llm_chunk')),
            ADD CONSTRAINT uq_node_embeddings_node_model_kind_chunk UNIQUE (node_id, model, kind, chunk_index);
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_node_embeddings_model_kind ON node_embeddings (model, kind);"
    )

    op.execute(
        """
        ALTER TABLE edges
            ADD COLUMN IF NOT EXISTS discovery_mode VARCHAR(24),
            ADD COLUMN IF NOT EXISTS axis_key VARCHAR(64),
            ADD COLUMN IF NOT EXISTS evidence JSONB NOT NULL DEFAULT '{}'::jsonb;
        """
    )
    op.execute(
        """
        ALTER TABLE edges
            ADD CONSTRAINT ck_edges_discovery_mode
            CHECK (discovery_mode IN ('whole', 'whole_on_axes', 'chunk_on_axes') OR discovery_mode IS NULL);
        """
    )
    op.execute(
        """
        UPDATE edges
        SET discovery_mode = 'whole', axis_key = 'whole'
        WHERE origin = 'ai_suggested' AND discovery_mode IS NULL;
        """
    )
    op.execute("DROP INDEX IF EXISTS uq_edges_ai_pair;")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_edges_ai_pair_mode_axis
            ON edges (
                LEAST(source_id, target_id),
                GREATEST(source_id, target_id),
                COALESCE(discovery_mode, ''),
                COALESCE(axis_key, '')
            )
            WHERE origin = 'ai_suggested';
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_edges_discovery_mode ON edges (discovery_mode);"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_edges_discovery_mode;")
    op.execute("DROP INDEX IF EXISTS uq_edges_ai_pair_mode_axis;")
    op.execute("DELETE FROM edges WHERE origin = 'ai_suggested' AND discovery_mode <> 'whole';")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_edges_ai_pair
            ON edges (LEAST(source_id, target_id), GREATEST(source_id, target_id))
            WHERE origin = 'ai_suggested';
        """
    )
    op.execute(
        """
        ALTER TABLE edges
            DROP CONSTRAINT IF EXISTS ck_edges_discovery_mode,
            DROP COLUMN IF EXISTS evidence,
            DROP COLUMN IF EXISTS axis_key,
            DROP COLUMN IF EXISTS discovery_mode;
        """
    )

    op.execute("DROP INDEX IF EXISTS idx_node_embeddings_model_kind;")
    op.execute("DELETE FROM node_embeddings WHERE kind <> 'whole';")
    op.execute(
        """
        ALTER TABLE node_embeddings
            DROP CONSTRAINT IF EXISTS uq_node_embeddings_node_model_kind_chunk,
            DROP CONSTRAINT IF EXISTS ck_node_embeddings_kind,
            DROP COLUMN IF EXISTS chunk_text,
            DROP COLUMN IF EXISTS end_line,
            DROP COLUMN IF EXISTS start_line,
            DROP COLUMN IF EXISTS kind,
            ADD CONSTRAINT uq_node_embeddings_node_model_chunk UNIQUE (node_id, model, chunk_index);
        """
    )
