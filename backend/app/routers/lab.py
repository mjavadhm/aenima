import hashlib
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
import numpy as np
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Node, NodeEmbedding
from app.services.embeddings import EmbeddingError, GeminiEmbeddingClient

router = APIRouter(prefix="/api/lab", tags=["lab"])

# Ephemeral in-memory cache for raw paragraph/query vectors (read-only lab, no DB writes).
_VECTOR_CACHE: dict[str, list[float]] = {}


class LabProjectRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=500)


def _split_blank_line_paragraphs(text: str) -> list[str]:
    parts = [part.strip() for part in re.split(r"\n\s*\n+", text.strip()) if part.strip()]
    return parts or ([text.strip()] if text.strip() else [])


def _get_or_embed(text: str, client: GeminiEmbeddingClient, model: str) -> np.ndarray:
    key = hashlib.sha256(f"{model}:{text}".encode("utf-8")).hexdigest()
    cached = _VECTOR_CACHE.get(key)
    if cached is None:
        cached = client.embed_text(text)
        _VECTOR_CACHE[key] = cached
    arr = np.asarray(cached, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    return arr / norm if norm > 0.0 else arr


def _load_note_vectors(db: Session, model: str) -> list[dict[str, Any]]:
    nodes = db.scalars(
        select(Node).order_by(Node.occurred_at.desc(), Node.created_at.desc())
    ).all()
    emb_rows = db.execute(
        select(NodeEmbedding.node_id, NodeEmbedding.vector)
        .where(NodeEmbedding.model == model)
        .order_by(NodeEmbedding.chunk_index.asc())
    ).all()

    first_vec_by_node: dict[str, np.ndarray] = {}
    for node_id, vec in emb_rows:
        key = str(node_id)
        if key not in first_vec_by_node:
            arr = np.asarray(vec, dtype=np.float32)
            norm = float(np.linalg.norm(arr))
            first_vec_by_node[key] = arr / norm if norm > 0.0 else arr

    items: list[dict[str, Any]] = []
    for idx, node in enumerate(nodes, start=1):
        vec = first_vec_by_node.get(str(node.id))
        if vec is None:
            continue
        first_line = next((line.strip() for line in node.content.splitlines() if line.strip()), "")
        label = node.title or (first_line[:38] + ("…" if len(first_line) > 38 else ""))
        items.append(
            {
                "short_id": f"N{idx}",
                "id": str(node.id),
                "label": label,
                "content": node.content,
                "vec": vec,
            }
        )
    return items


def _ensure_paragraph_items(
    notes: list[dict[str, Any]],
    client: GeminiEmbeddingClient,
    model: str,
) -> list[dict[str, Any]]:
    paragraphs: list[dict[str, Any]] = []
    for note in notes:
        parts = _split_blank_line_paragraphs(note["content"])
        if len(parts) == 1:
            paragraphs.append(
                {
                    "id": f"{note['id']}#p0",
                    "note_id": note["id"],
                    "note_short": note["short_id"],
                    "note_label": note["label"],
                    "index": 0,
                    "text": parts[0],
                    "vec": note["vec"],
                }
            )
            continue

        for p_idx, part in enumerate(parts):
            vec = _get_or_embed(part, client, model)
            paragraphs.append(
                {
                    "id": f"{note['id']}#p{p_idx}",
                    "note_id": note["id"],
                    "note_short": note["short_id"],
                    "note_label": note["label"],
                    "index": p_idx,
                    "text": part,
                    "vec": vec,
                }
            )
    return paragraphs


def _centered_matrix(matrix: np.ndarray) -> np.ndarray:
    if matrix.shape[0] < 2:
        return matrix
    centered = matrix - matrix.mean(axis=0, keepdims=True)
    norms = np.linalg.norm(centered, axis=1, keepdims=True)
    safe_norms = np.where(norms > 1e-8, norms, 1.0)
    return centered / safe_norms


@router.get("/snapshot")
def get_lab_snapshot(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Return raw 3072-dim vectors, unsupervised SVD axes, and raw paragraph comparisons."""
    settings = get_settings()
    notes = _load_note_vectors(db, settings.gemini_embedding_model)
    if not notes:
        return {"notes": [], "pca": None, "whole_pairs": [], "paragraphs": [], "paragraph_pairs": []}

    try:
        client = GeminiEmbeddingClient(settings)
        paragraphs = _ensure_paragraph_items(notes, client, settings.gemini_embedding_model)
    except EmbeddingError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    N = np.vstack([item["vec"] for item in notes])
    raw_sim = N @ N.T

    whole_pairs: list[dict[str, Any]] = []
    for i in range(len(notes)):
        for j in range(i + 1, len(notes)):
            whole_pairs.append(
                {
                    "a": notes[i]["short_id"],
                    "b": notes[j]["short_id"],
                    "a_label": notes[i]["label"],
                    "b_label": notes[j]["label"],
                    "similarity": round(float(raw_sim[i, j]), 4),
                }
            )
    whole_pairs.sort(key=lambda item: -item["similarity"])

    pca_data: dict[str, Any] | None = None
    if len(notes) >= 2:
        N_mean_centered = N - N.mean(axis=0, keepdims=True)
        u, s, _ = np.linalg.svd(N_mean_centered, full_matrices=False)
        coords = u * s
        variances = s ** 2
        total_var = float(np.sum(variances)) or 1.0
        axes_count = min(3, coords.shape[1])
        pca_data = {
            "explained_ratio": [round(float(variances[k] / total_var), 4) for k in range(axes_count)],
            "points": [
                {
                    "short_id": notes[i]["short_id"],
                    "label": notes[i]["label"],
                    "coords": [round(float(coords[i, k]), 4) for k in range(axes_count)],
                }
                for i in range(len(notes))
            ],
        }

    P = np.vstack([p["vec"] for p in paragraphs])
    p_sim = P @ P.T
    paragraph_pairs: list[dict[str, Any]] = []
    for i in range(len(paragraphs)):
        for j in range(i + 1, len(paragraphs)):
            if paragraphs[i]["note_id"] == paragraphs[j]["note_id"]:
                continue
            score = float(p_sim[i, j])
            if score >= 0.65:
                paragraph_pairs.append(
                    {
                        "a_id": paragraphs[i]["id"],
                        "b_id": paragraphs[j]["id"],
                        "a_short": f"{paragraphs[i]['note_short']}·بخش{paragraphs[i]['index'] + 1}",
                        "b_short": f"{paragraphs[j]['note_short']}·بخش{paragraphs[j]['index'] + 1}",
                        "a_note": paragraphs[i]["note_short"],
                        "b_note": paragraphs[j]["note_short"],
                        "a_text": paragraphs[i]["text"],
                        "b_text": paragraphs[j]["text"],
                        "similarity": round(score, 4),
                    }
                )
    paragraph_pairs.sort(key=lambda item: -item["similarity"])

    return {
        "notes": [
            {
                "short_id": item["short_id"],
                "id": item["id"],
                "label": item["label"],
                "content": item["content"],
                "vector": [round(float(x), 4) for x in item["vec"].tolist()],
            }
            for item in notes
        ],
        "pca": pca_data,
        "whole_pairs": whole_pairs,
        "paragraphs": [
            {
                "id": p["id"],
                "note_short": p["note_short"],
                "index": p["index"],
                "text": p["text"],
            }
            for p in paragraphs
        ],
        "paragraph_pairs": paragraph_pairs,
    }


@router.post("/project")
def project_query(payload: LabProjectRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Project any user-supplied query text onto stored whole-note and paragraph vectors."""
    settings = get_settings()
    clean_query = payload.query.strip()
    if not clean_query:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Query cannot be empty.")

    notes = _load_note_vectors(db, settings.gemini_embedding_model)
    if not notes:
        return {"query": clean_query, "notes": [], "paragraphs": []}

    try:
        client = GeminiEmbeddingClient(settings)
        q_vec = _get_or_embed(clean_query, client, settings.gemini_embedding_model)
        paragraphs = _ensure_paragraph_items(notes, client, settings.gemini_embedding_model)
    except EmbeddingError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    N = np.vstack([item["vec"] for item in notes])
    N_c = _centered_matrix(N)
    raw_note_scores = N @ q_vec
    centered_note_scores = N_c @ q_vec

    P = np.vstack([p["vec"] for p in paragraphs])
    P_c = _centered_matrix(P)
    raw_p_scores = P @ q_vec
    centered_p_scores = P_c @ q_vec

    note_results = [
        {
            "short_id": notes[i]["short_id"],
            "label": notes[i]["label"],
            "raw_cosine": round(float(raw_note_scores[i]), 4),
            "centered": round(float(centered_note_scores[i]), 4),
        }
        for i in range(len(notes))
    ]
    note_results.sort(key=lambda item: -item["centered"])

    para_results = [
        {
            "id": paragraphs[i]["id"],
            "short": f"{paragraphs[i]['note_short']} بخش {paragraphs[i]['index'] + 1}",
            "note_label": paragraphs[i]["note_label"],
            "text": paragraphs[i]["text"],
            "raw_cosine": round(float(raw_p_scores[i]), 4),
            "centered": round(float(centered_p_scores[i]), 4),
        }
        for i in range(len(paragraphs))
    ]
    para_results.sort(key=lambda item: -item["raw_cosine"])

    return {
        "query": clean_query,
        "notes": note_results,
        "paragraphs": para_results,
    }
