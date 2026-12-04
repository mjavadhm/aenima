"""Support chunked embeddings per node and model.

Revision ID: 0002_chunked_embeddings
Revises: 0001_initial_schema
Create Date: 2026-12-04
"""

from alembic import op

revision = "0002_chunked_embeddings"
down_revision = "0001_initial_schema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE node_embeddings
            ADD COLUMN IF NOT EXISTS chunk_index INTEGER NOT NULL DEFAULT 0;
        """
    )
    op.execute(
        """
        DO $$
        DECLARE
            constraint_name TEXT;
        BEGIN
            SELECT con.conname
            INTO constraint_name
            FROM pg_constraint con
            JOIN pg_class rel ON rel.oid = con.conrelid
            WHERE rel.relname = 'node_embeddings'
              AND con.contype = 'u'
              AND array_length(con.conkey, 1) = 2;

            IF constraint_name IS NOT NULL THEN
                EXECUTE format('ALTER TABLE node_embeddings DROP CONSTRAINT %I', constraint_name);
            END IF;
        END $$;
        """
    )
    op.execute(
        """
        ALTER TABLE node_embeddings
            ADD CONSTRAINT ck_node_embeddings_chunk_non_negative CHECK (chunk_index >= 0),
            ADD CONSTRAINT uq_node_embeddings_node_model_chunk UNIQUE (node_id, model, chunk_index);
        """
    )


def downgrade() -> None:
    op.execute("DELETE FROM node_embeddings WHERE chunk_index > 0;")
    op.execute(
        """
        ALTER TABLE node_embeddings
            DROP CONSTRAINT IF EXISTS uq_node_embeddings_node_model_chunk,
            DROP CONSTRAINT IF EXISTS ck_node_embeddings_chunk_non_negative,
            DROP COLUMN IF EXISTS chunk_index,
            ADD CONSTRAINT uq_node_embeddings_node_model UNIQUE (node_id, model);
        """
    )
