"""Add pg_trgm GIN index on nodes.title for fast bilingual lexical search.

Revision ID: 0005_title_trgm_index
Revises: 0004_chunk_to_chunk_view
Create Date: 2026-12-05
"""

from alembic import op

revision = "0005_title_trgm_index"
down_revision = "0004_chunk_to_chunk_view"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE INDEX IF NOT EXISTS idx_nodes_title_trgm ON nodes USING GIN (title gin_trgm_ops);")


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_nodes_title_trgm;")
