from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, Field, StrictInt, StringConstraints, model_validator

LineSpan = tuple[StrictInt, StrictInt]
Spans = Annotated[list[LineSpan], Field(min_length=1)]
Layer = Literal["core", "surface"]
ConceptName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]


class BundleInput(BaseModel):
    spans: Spans
    layer: Layer = "core"


class ConceptText(BaseModel):
    name: ConceptName
    description: str | None = None


class ConceptChoice(BaseModel):
    concept_id: UUID | None = None
    new_concept: ConceptText | None = None

    @model_validator(mode="after")
    def choose_one(self) -> "ConceptChoice":
        if (self.concept_id is None) == (self.new_concept is None):
            raise ValueError("یک مفهوم موجود یا یک مفهوم تازه انتخاب کن.")
        return self


class BundleCreate(BundleInput):
    content_revision: int = Field(ge=1)
    concept: ConceptChoice | None = None
    replace_evidence: bool = False
    origin: Literal["manual", "auto"] = "manual"


class ThreadLinkCreate(BaseModel):
    content_revision: int = Field(ge=1)
    bundle_id: int | None = Field(default=None, ge=1)
    concept: ConceptChoice
    replace_evidence: bool = False


class BundleItem(BaseModel):
    id: int
    layer: Layer
    spans: list[LineSpan]
    assembled_text: str
    is_current: bool
    has_embedding: bool


class ThreadLinkItem(BaseModel):
    concept_id: UUID
    name: str
    bundle_id: int | None
    spans: list[LineSpan]
    needs_review: bool


class NoteBundles(BaseModel):
    content: str
    content_revision: int
    bundles: list[BundleItem]
    links: list[ThreadLinkItem]
    proposals_available: bool = False


class BundleProposalRequest(BaseModel):
    content_revision: int = Field(ge=1)


class BundleProposalResponse(BaseModel):
    content_revision: int
    bundles: list[BundleInput]


class ConceptMatch(BaseModel):
    id: UUID
    name: str
    description: str | None
    similarity: float


class BundleSuggestion(BaseModel):
    note_id: UUID
    title: str | None
    bundle_id: int
    content_revision: int
    spans: list[LineSpan]
    excerpt: str
    similarity: float
    source_bundle_id: int | None = None
    source_spans: list[LineSpan] = Field(default_factory=list)
    source_excerpt: str | None = None
