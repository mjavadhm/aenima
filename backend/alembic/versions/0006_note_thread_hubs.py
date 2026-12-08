"""Store note bundles and confirmed links to existing concepts.

Revision ID: 0006_note_thread_hubs
Revises: 0005_title_trgm_index
"""

from alembic import op

revision = "0006_note_thread_hubs"
down_revision = "0005_title_trgm_index"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS vector;")
    op.execute(
        r"""
        CREATE FUNCTION aenima_note_content_hash(body text) RETURNS text
        LANGUAGE sql IMMUTABLE STRICT AS $$
            SELECT encode(sha256(convert_to(
                btrim(normalize(replace(replace(body, E'\r\n', E'\n'), E'\r', E'\n'), NFC),
                      E' \t\n'),
                'UTF8'
            )), 'hex')
        $$;
        ALTER TABLE nodes
            ADD COLUMN content_hash VARCHAR(64)
                GENERATED ALWAYS AS (aenima_note_content_hash(content)) STORED NOT NULL,
            ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1
                CONSTRAINT ck_nodes_content_revision CHECK (content_revision > 0);
        CREATE INDEX idx_nodes_content_hash ON nodes (content_hash);

        ALTER TABLE concepts
            ADD COLUMN desc_embedding vector,
            ADD COLUMN centroid_embedding vector,
            ADD COLUMN embedding_model VARCHAR(100),
            ADD CONSTRAINT ck_concepts_embedding_model CHECK (
                (desc_embedding IS NULL AND centroid_embedding IS NULL) OR embedding_model IS NOT NULL
            ),
            ADD CONSTRAINT ck_concepts_embedding_dimensions CHECK (
                vector_dims(desc_embedding) = vector_dims(centroid_embedding)
            );
        """
    )
    op.execute(
        """
        CREATE TABLE note_bundles (
            id BIGSERIAL PRIMARY KEY,
            note_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
            content_revision INTEGER NOT NULL
                CONSTRAINT ck_note_bundles_content_revision CHECK (content_revision > 0),
            spans JSONB NOT NULL,
            layer VARCHAR(10) NOT NULL
                CONSTRAINT ck_note_bundles_layer CHECK (layer IN ('core', 'surface')),
            assembled_text TEXT NOT NULL,
            embedding vector,
            embedding_model VARCHAR(100),
            CONSTRAINT ck_note_bundles_embedding_model
                CHECK ((embedding IS NULL) = (embedding_model IS NULL)),
            CONSTRAINT uq_note_bundles_note_id_id UNIQUE (note_id, id)
        );
        CREATE TABLE note_thread_links (
            note_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
            concept_id UUID NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
            bundle_id BIGINT,
            spans JSONB,
            content_revision INTEGER,
            origin VARCHAR(16) NOT NULL
                CONSTRAINT ck_note_thread_links_origin CHECK (origin IN ('manual', 'json_import', 'auto')),
            PRIMARY KEY (note_id, concept_id),
            CONSTRAINT fk_note_thread_links_note_bundle
                FOREIGN KEY (note_id, bundle_id) REFERENCES note_bundles(note_id, id),
            CONSTRAINT ck_note_thread_links_evidence CHECK (
                (spans IS NULL AND content_revision IS NULL) OR
                (spans IS NOT NULL AND content_revision IS NOT NULL AND content_revision > 0 AND bundle_id IS NULL)
            )
        );
        CREATE INDEX idx_note_thread_links_concept_id ON note_thread_links (concept_id);
        CREATE INDEX idx_note_thread_links_note_bundle ON note_thread_links (note_id, bundle_id);
        """
    )
    op.execute(
        r"""
        CREATE FUNCTION aenima_assemble_spans(
            evidence_note_id uuid, evidence_revision integer, evidence_spans jsonb
        ) RETURNS text LANGUAGE plpgsql AS $$
        DECLARE
            body text;
            current_revision integer;
            lines text[];
            line_range jsonb;
            start_line integer;
            end_line integer;
            snippets text[] := ARRAY[]::text[];
        BEGIN
            SELECT content, content_revision INTO body, current_revision
                FROM nodes WHERE id = evidence_note_id FOR SHARE;
            IF NOT FOUND OR current_revision IS DISTINCT FROM evidence_revision THEN
                RAISE EXCEPTION 'Evidence must reference the current note revision' USING ERRCODE = '23514';
            END IF;
            IF jsonb_typeof(evidence_spans) IS DISTINCT FROM 'array' THEN
                RAISE EXCEPTION 'Spans must be an array' USING ERRCODE = '23514';
            END IF;
            IF jsonb_array_length(evidence_spans) = 0 THEN
                RAISE EXCEPTION 'Spans must contain at least one range' USING ERRCODE = '23514';
            END IF;

            lines := string_to_array(replace(replace(body, E'\r\n', E'\n'), E'\r', E'\n'), E'\n');
            FOR line_range IN SELECT value FROM jsonb_array_elements(evidence_spans) LOOP
                IF jsonb_typeof(line_range) IS DISTINCT FROM 'array' THEN
                    RAISE EXCEPTION 'Each span must be an array' USING ERRCODE = '23514';
                END IF;
                IF jsonb_array_length(line_range) <> 2
                    OR jsonb_typeof(line_range -> 0) IS DISTINCT FROM 'number'
                    OR jsonb_typeof(line_range -> 1) IS DISTINCT FROM 'number'
                    OR line_range ->> 0 !~ '^[0-9]+$'
                    OR line_range ->> 1 !~ '^[0-9]+$'
                THEN
                    RAISE EXCEPTION 'A span needs two nonnegative line numbers' USING ERRCODE = '23514';
                END IF;
                IF (line_range ->> 0)::numeric > (line_range ->> 1)::numeric
                    OR (line_range ->> 1)::numeric >= cardinality(lines)
                THEN
                    RAISE EXCEPTION 'Span is outside the note or reversed' USING ERRCODE = '23514';
                END IF;
                start_line := (line_range ->> 0)::integer + 1;
                end_line := (line_range ->> 1)::integer + 1;
                snippets := array_append(snippets, array_to_string(lines[start_line:end_line], E'\n'));
            END LOOP;
            RETURN array_to_string(snippets, E'\n...\n');
        END
        $$;

        CREATE FUNCTION aenima_prepare_note_bundle() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            NEW.assembled_text := aenima_assemble_spans(NEW.note_id, NEW.content_revision, NEW.spans);
            IF TG_OP = 'UPDATE' AND NEW.assembled_text IS DISTINCT FROM OLD.assembled_text THEN
                NEW.embedding := NULL;
                NEW.embedding_model := NULL;
            END IF;
            RETURN NEW;
        END
        $$;
        CREATE TRIGGER aenima_prepare_note_bundle
            BEFORE INSERT OR UPDATE OF note_id, content_revision, spans, assembled_text ON note_bundles
            FOR EACH ROW EXECUTE FUNCTION aenima_prepare_note_bundle();

        CREATE FUNCTION aenima_validate_thread_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE
            note_revision integer;
            bundle_revision integer;
        BEGIN
            IF NEW.spans IS NOT NULL THEN
                PERFORM aenima_assemble_spans(NEW.note_id, NEW.content_revision, NEW.spans);
            ELSIF NEW.bundle_id IS NOT NULL THEN
                SELECT content_revision INTO note_revision FROM nodes WHERE id = NEW.note_id FOR SHARE;
                SELECT content_revision INTO bundle_revision
                    FROM note_bundles WHERE id = NEW.bundle_id AND note_id = NEW.note_id;
                IF NOT FOUND OR bundle_revision IS DISTINCT FROM note_revision THEN
                    RAISE EXCEPTION 'Bundle must belong to the current revision of the linked note'
                        USING ERRCODE = '23514';
                END IF;
            END IF;
            RETURN NEW;
        END
        $$;
        CREATE TRIGGER aenima_validate_thread_evidence
            BEFORE INSERT OR UPDATE OF note_id, bundle_id, spans, content_revision ON note_thread_links
            FOR EACH ROW EXECUTE FUNCTION aenima_validate_thread_evidence();
        """
    )
    op.execute(
        """
        CREATE FUNCTION aenima_invalidate_note_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF TG_OP = 'UPDATE' AND NEW.content IS NOT DISTINCT FROM OLD.content THEN
                RETURN NEW;
            END IF;

            UPDATE concepts SET centroid_embedding = NULL
                WHERE centroid_embedding IS NOT NULL AND id IN (
                    SELECT concept_id FROM note_thread_links WHERE note_id = OLD.id
                );

            IF TG_OP = 'DELETE' THEN
                RETURN OLD;
            END IF;
            NEW.content_revision := OLD.content_revision + 1;
            RETURN NEW;
        END
        $$;
        CREATE TRIGGER aenima_invalidate_note_evidence
            BEFORE UPDATE OF content OR DELETE ON nodes
            FOR EACH ROW EXECUTE FUNCTION aenima_invalidate_note_evidence();

        CREATE FUNCTION aenima_invalidate_concept_description() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.name IS DISTINCT FROM OLD.name OR NEW.description IS DISTINCT FROM OLD.description THEN
                NEW.desc_embedding := NULL;
            END IF;
            RETURN NEW;
        END
        $$;
        CREATE TRIGGER aenima_invalidate_concept_description
            BEFORE UPDATE OF name, description ON concepts
            FOR EACH ROW EXECUTE FUNCTION aenima_invalidate_concept_description();
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP TRIGGER aenima_invalidate_concept_description ON concepts;
        DROP TRIGGER aenima_invalidate_note_evidence ON nodes;
        DROP TABLE note_thread_links;
        DROP TABLE note_bundles;
        DROP FUNCTION aenima_invalidate_concept_description();
        DROP FUNCTION aenima_invalidate_note_evidence();
        DROP FUNCTION aenima_validate_thread_evidence();
        DROP FUNCTION aenima_prepare_note_bundle();
        DROP FUNCTION aenima_assemble_spans(uuid, integer, jsonb);
        ALTER TABLE concepts
            DROP COLUMN embedding_model,
            DROP COLUMN centroid_embedding,
            DROP COLUMN desc_embedding;
        ALTER TABLE nodes DROP COLUMN content_revision, DROP COLUMN content_hash;
        DROP FUNCTION aenima_note_content_hash(text);
        """
    )
