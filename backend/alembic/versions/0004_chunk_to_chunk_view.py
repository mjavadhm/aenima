"""Support chunk_to_chunk discovery mode and optional chunk endpoints on edges.

Revision ID: 0004_chunk_to_chunk_view
Revises: 0003_three_mode_discovery
Create Date: 2026-12-05
"""

from alembic import op

revision = "0004_chunk_to_chunk_view"
down_revision = "0003_three_mode_discovery"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE edges
            ADD COLUMN IF NOT EXISTS source_chunk_id BIGINT REFERENCES node_embeddings(id) ON DELETE CASCADE,
            ADD COLUMN IF NOT EXISTS target_chunk_id BIGINT REFERENCES node_embeddings(id) ON DELETE CASCADE;
        """
    )
    op.execute(
        """
        ALTER TABLE edges
            DROP CONSTRAINT IF EXISTS ck_edges_discovery_mode,
            ADD CONSTRAINT ck_edges_discovery_mode
            CHECK (discovery_mode IN ('whole', 'whole_on_axes', 'chunk_on_axes', 'chunk_to_chunk') OR discovery_mode IS NULL);
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS idx_edges_source_chunk ON edges (source_chunk_id);")
    op.execute("CREATE INDEX IF NOT EXISTS idx_edges_target_chunk ON edges (target_chunk_id);")


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_edges_target_chunk;")
    op.execute("DROP INDEX IF EXISTS idx_edges_source_chunk;")
    op.execute(
        """
        ALTER TABLE edges
            DROP CONSTRAINT IF EXISTS ck_edges_discovery_mode,
            ADD CONSTRAINT ck_edges_discovery_mode
            CHECK (discovery_mode IN ('whole', 'whole_on_axes', 'chunk_on_axes') OR discovery_mode IS NULL);
        """
    )
    op.execute(
        """
        ALTER TABLE edges
            DROP COLUMN IF EXISTS target_chunk_id,
            DROP COLUMN IF EXISTS source_chunk_id;
        """
    )
