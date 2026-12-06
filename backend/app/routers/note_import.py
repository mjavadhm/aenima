import re
from datetime import date, datetime, time, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StrictInt, StringConstraints, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Node, NoteBundle
from app.hub_schemas import BundleInput, ConceptChoice, ConceptMatch, ConceptText
from app.services.jalali import TEHRAN_TZ, jalali_month_length, jalali_to_gregorian
from app.services.thread_links import assemble_bundle, attach_bundle, embed_text, find_similar_concepts, resolve_concept

router = APIRouter(prefix="/api/import", tags=["note import"])
_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")


class ImportThread(ConceptText):
    bundle_index: Annotated[StrictInt, Field(ge=0)] | None = None


class ImportNote(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=250)] | None = None
    date: str | None = None
    body: str = Field(min_length=1)
    bundles: list[BundleInput] = Field(default_factory=list)
    threads: list[ImportThread] = Field(default_factory=list)

    @field_validator("bundles", "threads", mode="before")
    @classmethod
    def empty_list_for_null(cls, value):
        return [] if value is None else value


class ImportPrompt(BaseModel):
    body: str = ""


class DuplicateNote(BaseModel):
    id: UUID
    title: str | None
    occurred_at: datetime


class ImportPreview(BaseModel):
    duplicates: list[DuplicateNote]
    matches: list[list[ConceptMatch]]


class ImportCommit(BaseModel):
    note: ImportNote
    existing_note_id: UUID | None = None
    decisions: list[ConceptChoice | None]


class ImportResult(BaseModel):
    id: UUID
    created: bool


def _occurred_at(value: str | None) -> tuple[datetime, Literal["day", "exact"]]:
    if not value:
        return datetime.now(timezone.utc), "exact"
    value = value.strip().translate(_DIGITS)
    try:
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            raise ValueError
        year, month, day = map(int, value.split("-"))
        if year >= 1700:
            day_value = date(year, month, day)
        else:
            if year == 0 or not 1 <= month <= 12 or not 1 <= day <= jalali_month_length(year, month):
                raise ValueError
            day_value = jalali_to_gregorian(year, month, day)
    except ValueError as exc:
        raise HTTPException(422, "تاریخ معتبر نیست. از قالب سال-ماه-روز مثل ۱۴۰۵-۰۹-۱۴ استفاده کن.") from exc
    return datetime.combine(day_value, time.min, tzinfo=TEHRAN_TZ).astimezone(timezone.utc), "day"


def _validate_note(note: ImportNote) -> tuple[datetime, Literal["day", "exact"]]:
    if not note.body.strip():
        raise HTTPException(422, "متن نوشته خالی است.")
    if any(thread.bundle_index is not None and thread.bundle_index >= len(note.bundles) for thread in note.threads):
        raise HTTPException(422, "شمارهٔ بستهٔ یکی از حس‌ها در همین نوشته وجود ندارد.")
    for bundle in note.bundles:
        assemble_bundle(note.body, bundle)
    return _occurred_at(note.date)


def _duplicate_query(content_hash: str):
    return select(Node).where(Node.type == "note", Node.content_hash == content_hash).order_by(Node.created_at, Node.id)


def _bundle_for_existing_note(bundle: BundleInput, source: str, target: str) -> BundleInput:
    """Translate line references after trimming the outer whitespace ignored by the hash."""
    source = source.replace("\r\n", "\n").replace("\r", "\n")
    target = target.replace("\r\n", "\n").replace("\r", "\n")
    if source == target:
        return bundle
    source_first = source[:len(source) - len(source.lstrip(" \t\n"))].count("\n")
    target_first = target[:len(target) - len(target.lstrip(" \t\n"))].count("\n")
    source_last = source.rstrip(" \t\n").count("\n")
    offset = target_first - source_first
    spans = [
        (max(source_first, start) + offset, min(source_last, end) + offset)
        for start, end in bundle.spans
        if end >= source_first and start <= source_last
    ]
    return BundleInput(spans=spans, layer=bundle.layer)


@router.post("/prompt")
def import_prompt(payload: ImportPrompt) -> dict[str, str]:
    body = payload.body.replace("\r\n", "\n").replace("\r", "\n")
    numbered = "\n".join(f"[{number}] {line}" for number, line in enumerate(body.split("\n")))
    prompt = """خروجی فقط JSON معتبر باشد. برای هر نوشته body را عیناً و بدون شمارهٔ خط و بدون بازنویسی نگه دار.
هر بسته یک یا چند بازهٔ پراکندهٔ خط دارد. شماره‌ها از صفر شروع می‌شوند و هر دو سر بازه شامل می‌شوند.
یک خط می‌تواند در بیش از یک بسته باشد. برای هستهٔ نوشته از core و برای روایت حاشیه‌ای از surface استفاده کن.
اگر حس پیشنهاد می‌دهی، نام و توضیح کوتاهش را بده و bundle_index را از آرایهٔ همان نوشته انتخاب کن.
هیچ نمره، وزن یا شناسهٔ سروری تولید نکن. عنوان، تاریخ، بسته‌ها و حس‌ها اختیاری‌اند.
قالب: {"notes":[{"title":"عنوان","date":"1405-09-14","body":"متن اصلی","bundles":[{"spans":[[0,0],[2,3]],"layer":"core"}],"threads":[{"name":"نام حس","description":"معنای دقیق حس","bundle_index":0}]}]}"""
    if body:
        prompt += f"\n\nنوشته با شمارهٔ خط:\n{numbered}"
    return {"prompt": prompt}


@router.post("/note/preview", response_model=ImportPreview)
def preview_note(note: ImportNote, db: Session = Depends(get_db)) -> ImportPreview:
    _validate_note(note)
    content_hash = db.scalar(select(func.aenima_note_content_hash(note.body)))
    duplicates = db.scalars(_duplicate_query(content_hash)).all()
    matches = [find_similar_concepts(db, thread) for thread in note.threads]
    db.commit()
    return ImportPreview(
        duplicates=[DuplicateNote(id=entry.id, title=entry.title, occurred_at=entry.occurred_at) for entry in duplicates],
        matches=matches,
    )


@router.post("/note/commit", response_model=ImportResult)
def commit_note(payload: ImportCommit, db: Session = Depends(get_db)) -> ImportResult:
    note_data = payload.note
    occurred_at, precision = _validate_note(note_data)
    if len(payload.decisions) != len(note_data.threads):
        raise HTTPException(422, "برای هر حس یک انتخاب ثبت کن یا آن را رد کن.")

    content_hash = db.scalar(select(func.aenima_note_content_hash(note_data.body)))
    db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(content_hash, 0))))
    created = payload.existing_note_id is None
    if created:
        if db.scalar(_duplicate_query(content_hash).limit(1)) is not None:
            raise HTTPException(409, "این متن قبلاً ثبت شده. پیش‌نمایش را تازه‌سازی کن.")
        note = Node(
            type="note", content=note_data.body, title=note_data.title or None,
            occurred_at=occurred_at, occurred_precision=precision, metadata_json={"ingest_source": "json_import"},
        )
        db.add(note)
        db.flush()
    else:
        note = db.get(Node, payload.existing_note_id, with_for_update=True)
        if note is None or note.type != "note" or note.content_hash != content_hash:
            raise HTTPException(409, "متن نوشتهٔ موجود عوض شده. پیش‌نمایش را تازه‌سازی کن.")

    current_bundles = db.scalars(select(NoteBundle).where(
        NoteBundle.note_id == note.id, NoteBundle.content_revision == note.content_revision
    )).all()
    by_spans = {(item.layer, tuple(map(tuple, item.spans))): item for item in current_bundles}
    bundles: list[NoteBundle] = []
    model = get_settings().gemini_embedding_model
    try:
        for source_bundle in note_data.bundles:
            selected = _bundle_for_existing_note(source_bundle, note_data.body, note.content) if not created else source_bundle
            key = (selected.layer, tuple(selected.spans))
            stored = by_spans.get(key)
            if stored is None:
                embedding = embed_text(assemble_bundle(note.content, selected))
                stored = NoteBundle(
                    note_id=note.id, content_revision=note.content_revision,
                    spans=[list(span) for span in selected.spans], layer=selected.layer,
                    embedding=embedding, embedding_model=model,
                )
                db.add(stored)
                by_spans[key] = stored
            bundles.append(stored)
        db.flush()
        for thread, choice in zip(note_data.threads, payload.decisions, strict=True):
            if choice is None:
                continue
            concept = resolve_concept(db, choice)
            evidence = bundles[thread.bundle_index] if thread.bundle_index is not None else None
            attach_bundle(db, note.id, concept, evidence, "json_import")
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "هم‌زمان داده‌ها عوض شدند. پیش‌نمایش را تازه‌سازی کن.") from exc
    return ImportResult(id=note.id, created=created)
