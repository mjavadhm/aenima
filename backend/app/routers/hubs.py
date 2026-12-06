from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Concept, Node, NoteBundle, NoteThreadLink
from app.hub_schemas import (
    BundleCreate,
    BundleItem,
    BundleProposalRequest,
    BundleProposalResponse,
    BundleSuggestion,
    ConceptMatch,
    ConceptText,
    NoteBundles,
    ThreadLinkCreate,
    ThreadLinkItem,
)
from app.services.bundle_discovery import suggest_for_concept, suggest_for_note
from app.services.bundle_proposals import propose_bundles
from app.services.thread_links import (
    assemble_bundle,
    attach_bundle,
    concept_text,
    embed_text,
    find_similar_concepts,
    refresh_centroid,
    resolve_concept,
)

router = APIRouter(prefix="/api", tags=["hubs"])


def _note(db: Session, note_id: UUID, *, lock: bool = False) -> Node:
    note = db.get(Node, note_id, with_for_update=lock, populate_existing=lock)
    if note is None or note.type != "note":
        raise HTTPException(404, "نوشته پیدا نشد.")
    return note


def _check_revision(note: Node, revision: int) -> None:
    if note.content_revision != revision:
        raise HTTPException(409, "متن عوض شده. بسته‌ها را تازه‌سازی کن و خط‌ها را دوباره انتخاب کن.")


def _list_bundles(db: Session, note: Node) -> NoteBundles:
    bundles = db.scalars(select(NoteBundle).where(NoteBundle.note_id == note.id).order_by(NoteBundle.id)).all()
    bundle_by_id = {bundle.id: bundle for bundle in bundles}
    rows = db.execute(
        select(NoteThreadLink, Concept.name)
        .join(Concept, Concept.id == NoteThreadLink.concept_id)
        .where(NoteThreadLink.note_id == note.id)
        .order_by(Concept.name)
    ).all()
    links = []
    for link, name in rows:
        evidence = bundle_by_id.get(link.bundle_id)
        revision = evidence.content_revision if evidence else link.content_revision
        needs_review = revision is not None and revision != note.content_revision
        spans = evidence.spans if evidence else link.spans
        links.append(ThreadLinkItem(
            concept_id=link.concept_id, name=name, bundle_id=link.bundle_id,
            spans=[] if needs_review else spans or [], needs_review=needs_review,
        ))
    return NoteBundles(
        content=note.content, content_revision=note.content_revision, links=links,
        proposals_available=get_settings().bundle_proposals_enabled,
        bundles=[
            BundleItem(
                id=bundle.id, spans=bundle.spans, layer=bundle.layer, assembled_text=bundle.assembled_text,
                is_current=bundle.content_revision == note.content_revision, has_embedding=bundle.embedding is not None,
            )
            for bundle in bundles
        ],
    )


@router.get("/notes/{note_id}/bundles", response_model=NoteBundles)
def list_bundles(note_id: UUID, db: Session = Depends(get_db)) -> NoteBundles:
    return _list_bundles(db, _note(db, note_id))


@router.post("/notes/{note_id}/bundle-proposals", response_model=BundleProposalResponse)
def request_bundle_proposals(
    note_id: UUID, payload: BundleProposalRequest, db: Session = Depends(get_db),
) -> BundleProposalResponse:
    note = _note(db, note_id)
    _check_revision(note, payload.content_revision)
    body = note.content
    db.rollback()
    bundles = propose_bundles(body, get_settings())
    current_revision = db.scalar(select(Node.content_revision).where(Node.id == note_id))
    if current_revision is None:
        raise HTTPException(404, "نوشته پیدا نشد.")
    if current_revision != payload.content_revision:
        raise HTTPException(409, "متن عوض شده. قبل از گرفتن پیشنهاد دوباره، نوشته را تازه‌سازی کن.")
    return BundleProposalResponse(content_revision=current_revision, bundles=bundles)


@router.post("/notes/{note_id}/bundles", response_model=NoteBundles)
def create_bundle(note_id: UUID, payload: BundleCreate, db: Session = Depends(get_db)) -> NoteBundles:
    note = _note(db, note_id)
    _check_revision(note, payload.content_revision)
    embedding = embed_text(assemble_bundle(note.content, payload))
    note = _note(db, note_id, lock=True)
    _check_revision(note, payload.content_revision)
    try:
        bundle = NoteBundle(
            note_id=note_id, content_revision=note.content_revision,
            spans=[list(span) for span in payload.spans], layer=payload.layer,
            embedding=embedding, embedding_model=get_settings().gemini_embedding_model,
        )
        db.add(bundle)
        db.flush()
        if payload.concept is not None:
            concept = resolve_concept(db, payload.concept)
            attach_bundle(db, note_id, concept, bundle, payload.origin, replace=payload.replace_evidence)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "بسته یا اتصال هم‌زمان تغییر کرد. دوباره تلاش کن.") from exc
    return _list_bundles(db, note)


@router.post("/notes/{note_id}/thread-links", response_model=NoteBundles)
def create_thread_link(note_id: UUID, payload: ThreadLinkCreate, db: Session = Depends(get_db)) -> NoteBundles:
    note = _note(db, note_id, lock=True)
    _check_revision(note, payload.content_revision)
    bundle = None
    if payload.bundle_id is not None:
        bundle = db.get(NoteBundle, payload.bundle_id)
        if bundle is None or bundle.note_id != note.id:
            raise HTTPException(404, "بستهٔ این نوشته پیدا نشد.")
        if bundle.content_revision != note.content_revision:
            raise HTTPException(409, "این بسته برای نسخهٔ قبلی نوشته است.")

    try:
        concept = resolve_concept(db, payload.concept)
        attach_bundle(db, note_id, concept, bundle, "manual", replace=payload.replace_evidence)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "اتصال هم‌زمان تغییر کرد. دوباره تلاش کن.") from exc
    return _list_bundles(db, note)


@router.delete("/notes/{note_id}/thread-links/{concept_id}", response_model=NoteBundles)
def delete_thread_link(note_id: UUID, concept_id: UUID, db: Session = Depends(get_db)) -> NoteBundles:
    note = _note(db, note_id, lock=True)
    concept = db.get(Concept, concept_id, with_for_update=True)
    link = db.get(NoteThreadLink, (note_id, concept_id))
    if concept is None or link is None:
        raise HTTPException(404, "اتصال پیدا نشد.")
    db.delete(link)
    refresh_centroid(db, concept)
    db.commit()
    return _list_bundles(db, note)


@router.post("/hubs/matches", response_model=list[ConceptMatch])
def match_concepts(payload: ConceptText, db: Session = Depends(get_db)) -> list[ConceptMatch]:
    matches = find_similar_concepts(db, payload)
    db.commit()
    return matches


@router.get("/hubs/{concept_id}/suggestions", response_model=list[BundleSuggestion])
def concept_suggestions(
    concept_id: UUID,
    min_similarity: float = Query(0.55, ge=0, le=1),
    limit: int = Query(30, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[BundleSuggestion]:
    concept = db.get(Concept, concept_id)
    if concept is None:
        raise HTTPException(404, "این مفهوم پیدا نشد.")
    description = None
    if concept.desc_embedding is None or concept.embedding_model != get_settings().gemini_embedding_model:
        description = embed_text(concept_text(concept))
    return suggest_for_concept(db, concept, min_similarity, limit, description)


@router.get("/notes/{note_id}/bundle-suggestions", response_model=list[BundleSuggestion])
def bundle_suggestions(
    note_id: UUID,
    min_similarity: float = Query(0.55, ge=0, le=1),
    limit: int = Query(30, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[BundleSuggestion]:
    _note(db, note_id)
    return suggest_for_note(db, note_id, min_similarity, limit)
