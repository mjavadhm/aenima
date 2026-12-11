from collections.abc import Sequence
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import Concept, Node, NoteBundle, NoteThreadLink
from app.hub_schemas import BundleInput, ConceptChoice, ConceptMatch, ConceptText
from app.services.embeddings import EmbeddingError, GeminiEmbeddingClient


def assemble_bundle(body: str, bundle: BundleInput) -> str:
    """Assemble inclusive spans with the same line numbering as PostgreSQL."""
    lines = body.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    if any(start < 0 or start > end or end >= len(lines) for start, end in bundle.spans):
        raise HTTPException(422, "بازهٔ انتخاب‌شده خارج از خط‌های نوشته است.")
    parts = ["\n".join(lines[start : end + 1]) for start, end in bundle.spans]
    if not any(part.strip() for part in parts):
        raise HTTPException(422, "حداقل یک خط دارای متن انتخاب کن.")
    return "\n...\n".join(parts)


def embed_text(value: str) -> list[float]:
    try:
        return GeminiEmbeddingClient(get_settings()).embed_text(value)
    except EmbeddingError as exc:
        raise HTTPException(503, "سرویس امبدینگ در دسترس نیست یا متن را نپذیرفت.") from exc


def concept_text(data: ConceptText | Concept) -> str:
    return "\n".join(part for part in (data.name, (data.description or "").strip()) if part)


def find_similar_concepts(db: Session, candidate: ConceptText) -> list[ConceptMatch]:
    model = get_settings().gemini_embedding_model
    vector = embed_text(concept_text(candidate))
    # Existing concepts may predate hub embeddings. Index them as they are first needed.
    missing = db.scalars(
        select(Concept)
        .where(
            (Concept.desc_embedding.is_(None)) | (Concept.embedding_model.is_distinct_from(model))
        )
        .order_by(Concept.id)
    ).all()
    for concept in missing:
        original_text = concept_text(concept)
        embedding = embed_text(original_text)
        with db.no_autoflush:
            current = db.get(Concept, concept.id, with_for_update=True, populate_existing=True)
        if current is None or concept_text(current) != original_text:
            continue
        store_concept_embedding(current, model, embedding)
    db.flush()
    distance = Concept.desc_embedding.cosine_distance(vector)
    rows = db.execute(
        select(Concept, distance.label("distance"))
        .where(
            Concept.embedding_model == model,
            func.vector_dims(Concept.desc_embedding) == len(vector),
        )
        .order_by(distance, Concept.name)
        .limit(8)
    ).all()
    return [
        ConceptMatch(id=item.id, name=item.name, description=item.description, similarity=max(0.0, min(1.0, 1 - score)))
        for item, score in rows
        if score is not None
    ]


def store_concept_embedding(concept: Concept, model: str, embedding: list[float]) -> None:
    centroid = concept.centroid_embedding
    if concept.embedding_model != model or (centroid is not None and len(centroid) != len(embedding)):
        concept.centroid_embedding = None
    concept.embedding_model = model
    concept.desc_embedding = embedding


def resolve_concept(
    db: Session, choice: ConceptChoice, new_embedding: list[float] | None = None
) -> Concept:
    model = get_settings().gemini_embedding_model
    if choice.concept_id is not None:
        concept = db.get(Concept, choice.concept_id, with_for_update=True)
        if concept is None:
            raise HTTPException(404, "این مفهوم پیدا نشد.")
        if concept.desc_embedding is None or concept.embedding_model != model:
            store_concept_embedding(concept, model, embed_text(concept_text(concept)))
        return concept

    assert choice.new_concept is not None
    data = choice.new_concept
    exists = db.scalar(select(Concept.id).where(Concept.name == data.name))
    if exists is not None:
        raise HTTPException(409, "این اسم قبلاً ثبت شده. همان مفهوم را انتخاب کن.")
    concept = Concept(name=data.name, description=(data.description or "").strip() or None)
    store_concept_embedding(concept, model, new_embedding or embed_text(concept_text(data)))
    db.add(concept)
    db.flush()
    return concept


def refresh_centroid(db: Session, concept: Concept) -> None:
    db.flush()
    if concept.desc_embedding is None:
        concept.centroid_embedding = None
        return
    concept.centroid_embedding = db.scalar(
        select(func.avg(NoteBundle.embedding, type_=NoteBundle.embedding.type))
        .select_from(NoteThreadLink)
        .join(NoteBundle, and_(
            NoteBundle.id == NoteThreadLink.bundle_id, NoteBundle.note_id == NoteThreadLink.note_id
        ))
        .join(Node, Node.id == NoteThreadLink.note_id)
        .where(
            NoteThreadLink.concept_id == concept.id,
            NoteBundle.content_revision == Node.content_revision,
            NoteBundle.layer == "core",
            NoteBundle.embedding_model == concept.embedding_model,
            func.vector_dims(NoteBundle.embedding) == len(concept.desc_embedding),
        )
    )


def attach_bundle(
    db: Session,
    note_id: UUID,
    concept: Concept,
    bundle: NoteBundle | None,
    origin: str,
    replace: bool = False,
) -> None:
    existing = db.get(NoteThreadLink, (note_id, concept.id))
    if existing is None:
        db.add(NoteThreadLink(
            note_id=note_id, concept_id=concept.id, bundle_id=bundle.id if bundle else None, origin=origin
        ))
    elif replace:
        existing.bundle_id = bundle.id if bundle else None
        existing.spans = None
        existing.content_revision = None
        existing.origin = origin
    else:
        return
    refresh_centroid(db, concept)


def merge_thread_links(
    db: Session,
    source_id: UUID,
    target_id: UUID,
    *,
    note_ids: Sequence[UUID] | None = None,
    delete_unmoved: bool = False,
) -> int:
    """Move source links to target within the caller's concept transaction."""
    filters = [NoteThreadLink.concept_id.in_((source_id, target_id))]
    if note_ids is not None:
        filters.append(NoteThreadLink.note_id.in_(note_ids))

    rows = db.execute(
        select(NoteThreadLink, Node.content_revision, NoteBundle.content_revision)
        .join(Node, Node.id == NoteThreadLink.note_id)
        .outerjoin(
            NoteBundle,
            and_(
                NoteBundle.note_id == NoteThreadLink.note_id,
                NoteBundle.id == NoteThreadLink.bundle_id,
            ),
        )
        .where(*filters)
        .order_by(NoteThreadLink.note_id, NoteThreadLink.concept_id)
        .with_for_update(of=NoteThreadLink)
    ).all()

    source_links: list[tuple[NoteThreadLink, bool]] = []
    target_links: dict[UUID, tuple[NoteThreadLink, bool]] = {}
    for link, note_revision, bundle_revision in rows:
        evidence_revision = bundle_revision if link.bundle_id is not None else link.content_revision
        is_current = evidence_revision == note_revision
        if link.concept_id == source_id:
            source_links.append((link, is_current))
        else:
            target_links[link.note_id] = (link, is_current)

    links_to_move: list[NoteThreadLink] = []
    for link, is_current in source_links:
        target = target_links.get(link.note_id)
        if target is None:
            links_to_move.append(link)
        elif is_current and not target[1]:
            db.delete(target[0])
            links_to_move.append(link)
        elif delete_unmoved:
            db.delete(link)

    db.flush()
    for link in links_to_move:
        link.concept_id = target_id
    db.flush()
    return len(source_links) if delete_unmoved else len(links_to_move)
