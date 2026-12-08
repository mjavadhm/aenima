from uuid import UUID

from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import Concept, Node, NoteBundle, NoteThreadLink
from app.hub_schemas import BundleSuggestion, LineSpan
from app.schemas import SearchMatchedChunkOut


def _core_bundles():
    return (
        select(
            NoteBundle.id.label("bundle_id"), NoteBundle.note_id, NoteBundle.content_revision,
            NoteBundle.spans, NoteBundle.assembled_text.label("excerpt"), NoteBundle.embedding,
            Node.title, func.vector_dims(NoteBundle.embedding).label("dimensions"),
        )
        .join(Node, Node.id == NoteBundle.note_id)
        .where(
            Node.type == "note", NoteBundle.layer == "core", NoteBundle.embedding.is_not(None),
            NoteBundle.content_revision == Node.content_revision,
            NoteBundle.embedding_model == get_settings().gemini_embedding_model,
            func.vector_norm(NoteBundle.embedding) > 0,
        )
        .cte("current_core_bundles")
    )


def _distance(vector, dimensions, reference, expected_dimensions):
    return case((dimensions == expected_dimensions, vector.cosine_distance(reference)))


def search_core_bundles(
    db: Session, vector: list[float], note_ids: set[UUID]
) -> tuple[dict[UUID, float], dict[UUID, SearchMatchedChunkOut]]:
    core = _core_bundles()
    if not any(vector):
        return {}, {}
    similarity = (1 - _distance(core.c.embedding, core.c.dimensions, vector, len(vector))).label("similarity")
    ranked = (
        select(
            core.c.note_id, core.c.bundle_id, core.c.excerpt, core.c.spans, similarity,
            func.row_number().over(
                partition_by=core.c.note_id, order_by=(similarity.desc().nullslast(), core.c.bundle_id),
            ).label("rank"),
        )
        .where(core.c.note_id.in_(note_ids))
        .subquery()
    )
    rows = db.execute(select(ranked).where(ranked.c.rank == 1, ranked.c.similarity > 0))
    scores = {}
    witnesses = {}
    for row in rows:
        score = min(1.0, row.similarity)
        scores[row.note_id] = score
        witnesses[row.note_id] = SearchMatchedChunkOut(
            chunk_id=row.bundle_id, chunk_index=0, spans=row.spans,
            text=row.excerpt, similarity=round(score, 4),
        )
    return scores, witnesses


def suggest_for_concept(
    db: Session,
    concept: Concept,
    threshold: float,
    limit: int,
    description_embedding: list[float] | None = None,
) -> list[BundleSuggestion]:
    core = _core_bundles()
    members = select(NoteThreadLink.note_id).where(NoteThreadLink.concept_id == concept.id)
    matches_model = concept.embedding_model == get_settings().gemini_embedding_model
    description = description_embedding if description_embedding is not None else (
        concept.desc_embedding if matches_model else None
    )
    cached_centroid = concept.centroid_embedding if matches_model else None
    centroid = cached_centroid
    if centroid is None:
        # A note edit can invalidate the cached centroid while other witnesses remain current.
        statement = (
            select(func.avg(core.c.embedding, type_=NoteBundle.embedding.type))
            .select_from(core)
            .join(NoteThreadLink, and_(
                NoteThreadLink.note_id == core.c.note_id,
                NoteThreadLink.bundle_id == core.c.bundle_id,
                NoteThreadLink.concept_id == concept.id,
            ))
            .group_by(core.c.dimensions)
            .order_by(func.count().desc(), core.c.dimensions.desc())
            .limit(1)
        )
        if description is not None:
            statement = statement.where(core.c.dimensions == len(description))
        centroid = db.scalar(statement)

    distances = [
        _distance(core.c.embedding, core.c.dimensions, vector, len(vector))
        for vector in (description, centroid)
        if vector is not None and any(vector)
    ]
    if not distances:
        return []
    similarity = (1 - func.least(*distances)).label("similarity")
    ranked = (
        select(
            core.c.note_id, core.c.title, core.c.bundle_id, core.c.content_revision,
            core.c.spans, core.c.excerpt, similarity,
            func.row_number().over(
                partition_by=core.c.note_id, order_by=(similarity.desc().nullslast(), core.c.bundle_id),
            ).label("rank"),
        )
        .where(core.c.note_id.not_in(members))
        .subquery()
    )
    rows = db.execute(
        select(ranked).where(ranked.c.rank == 1, ranked.c.similarity >= threshold)
        .order_by(ranked.c.similarity.desc(), ranked.c.bundle_id).limit(limit)
    ).mappings()
    return [BundleSuggestion.model_validate(row) for row in rows]


def _line_set(spans: list[LineSpan]) -> set[int]:
    return {line for start, end in spans for line in range(start, end + 1)}


def _high_overlap(first: set[int], second: set[int]) -> bool:
    return len(first & second) > 0.6 * len(first | second)


def suggest_for_note(db: Session, note_id: UUID, threshold: float, limit: int) -> list[BundleSuggestion]:
    core = _core_bundles()
    source = core.alias("source_bundle")
    target = core.alias("target_bundle")
    similarity = (
        1 - case((
            source.c.dimensions == target.c.dimensions,
            source.c.embedding.cosine_distance(target.c.embedding),
        ))
    ).label("similarity")
    rows = db.execute(
        select(
            target.c.note_id, target.c.title, target.c.bundle_id, target.c.content_revision,
            target.c.spans, target.c.excerpt, similarity,
            source.c.bundle_id.label("source_bundle_id"), source.c.spans.label("source_spans"),
            source.c.excerpt.label("source_excerpt"),
        )
        .select_from(source.join(target, target.c.note_id != source.c.note_id))
        .where(source.c.note_id == note_id, similarity >= threshold)
        .order_by(similarity.desc(), target.c.bundle_id, source.c.bundle_id)
    ).mappings()
    per_note: dict[UUID, list[tuple[set[int], set[int]]]] = {}
    found: list[BundleSuggestion] = []
    for row in rows:
        first = _line_set(row["source_spans"])
        second = _line_set(row["spans"])
        seen = per_note.setdefault(row["note_id"], [])
        if any(_high_overlap(first, a) and _high_overlap(second, b) for a, b in seen):
            continue
        seen.append((first, second))
        found.append(BundleSuggestion.model_validate(row))
        if len(found) == limit:
            break
    return found
