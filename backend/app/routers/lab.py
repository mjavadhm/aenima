import hashlib
import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
import httpx
import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Node, NodeEmbedding
from app.services.embeddings import EmbeddingError, GeminiEmbeddingClient, GEMINI_API_BASE

router = APIRouter(prefix="/api/lab", tags=["lab"])

LLM_CHUNK_MODEL = "gemini-3.5-flash-lite"

CHUNKING_SYSTEM_PROMPT = """You split a personal Persian journal note into cohesive thematic/emotional sections by line numbers.
Rules:
- Cover every non-empty line in order without skipping or overlapping.
- Keep lines that belong to the same continuous thought, feeling, or reference together (for example, if a sentence refers back to the previous sentence like "تو فیلم هم همینه", keep enough context or merge cleanly, and split only when a genuinely distinct topic, scene, or emotional thread begins).
- Do NOT rewrite, summarize, or label the text. Return ONLY JSON:
  {"sections": [{"start_line": 0, "end_line": 4}, ...]}"""

# Ephemeral in-memory cache so sliding thresholds or refreshing /lab.html never re-bills Gemini.
_CHUNKS_CACHE: dict[str, list[dict[str, Any]]] = {}


def _extract_llm_chunks(
    content: str,
    api_key: str,
    emb_client: GeminiEmbeddingClient,
    emb_model: str,
    timeout: float,
) -> list[dict[str, Any]]:
    cache_key = hashlib.sha256(
        f"{LLM_CHUNK_MODEL}:{emb_model}:{content}".encode("utf-8")
    ).hexdigest()
    cached = _CHUNKS_CACHE.get(cache_key)
    if cached is not None:
        return cached

    lines = content.splitlines()
    numbered = "\n".join(f"[{idx}] {line}" for idx, line in enumerate(lines))
    llm_url = f"{GEMINI_API_BASE}/models/{LLM_CHUNK_MODEL}:generateContent"

    with httpx.Client(timeout=timeout) as client:
        resp = client.post(
            llm_url,
            params={"key": api_key},
            json={
                "systemInstruction": {"parts": [{"text": CHUNKING_SYSTEM_PROMPT}]},
                "contents": [{"parts": [{"text": numbered}]}],
                "generationConfig": {
                    "temperature": 0.1,
                    "responseMimeType": "application/json",
                },
            },
        )
    if resp.status_code >= 400:
        raise EmbeddingError(
            f"Gemini chunking failed ({resp.status_code}): {resp.text[:300]}"
        )

    raw_json = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
    sections = json.loads(raw_json).get("sections", [])

    extracted: list[dict[str, Any]] = []
    for sec in sections:
        start_line = max(0, int(sec["start_line"]))
        end_line = min(len(lines) - 1, int(sec["end_line"]))
        chunk_text = "\n".join(lines[start_line : end_line + 1]).strip()
        if not chunk_text:
            continue
        vec = emb_client.embed_text(chunk_text)
        extracted.append(
            {
                "start_line": start_line,
                "end_line": end_line,
                "text": chunk_text,
                "vec": np.asarray(vec, dtype=np.float32),
            }
        )

    if not extracted and content.strip():
        vec = emb_client.embed_text(content.strip())
        extracted.append(
            {
                "start_line": 0,
                "end_line": max(0, len(lines) - 1),
                "text": content.strip(),
                "vec": np.asarray(vec, dtype=np.float32),
            }
        )

    _CHUNKS_CACHE[cache_key] = extracted
    return extracted


def _load_whole_note_vectors(db: Session, model: str) -> dict[str, np.ndarray]:
    rows = db.execute(
        select(NodeEmbedding.node_id, NodeEmbedding.vector)
        .where(NodeEmbedding.model == model)
        .order_by(NodeEmbedding.chunk_index.asc())
    ).all()
    vectors: dict[str, np.ndarray] = {}
    for node_id, vec in rows:
        key = str(node_id)
        if key not in vectors:
            arr = np.asarray(vec, dtype=np.float32)
            norm = float(np.linalg.norm(arr))
            vectors[key] = arr / norm if norm > 0.0 else arr
    return vectors


@router.get("/snapshot")
def get_lab_snapshot(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Return LLM-extracted chunks, chunk-to-chunk similarities, and whole-note-to-chunk similarities."""
    settings = get_settings()
    nodes = db.scalars(
        select(Node).order_by(Node.occurred_at.desc(), Node.created_at.desc())
    ).all()
    if not nodes:
        return {
            "notes": [],
            "chunks": [],
            "chunk_pairs": [],
            "note_chunk_scores": [],
            "models": {},
        }

    whole_vectors = _load_whole_note_vectors(db, settings.gemini_embedding_model)

    try:
        emb_client = GeminiEmbeddingClient(settings)
        note_payloads: list[dict[str, Any]] = []
        all_chunks: list[dict[str, Any]] = []

        for n_idx, node in enumerate(nodes, start=1):
            short_id = f"N{n_idx}"
            first_line = next((line.strip() for line in node.content.splitlines() if line.strip()), "")
            label = node.title or (first_line[:36] + ("…" if len(first_line) > 36 else ""))

            extracted = _extract_llm_chunks(
                content=node.content,
                api_key=settings.gemini_api_key,
                emb_client=emb_client,
                emb_model=settings.gemini_embedding_model,
                timeout=settings.gemini_timeout_seconds,
            )

            note_vec = whole_vectors.get(str(node.id))
            if note_vec is None and node.content.strip():
                note_vec = np.asarray(emb_client.embed_text(node.content), dtype=np.float32)
                whole_vectors[str(node.id)] = note_vec

            note_chunks: list[dict[str, Any]] = []
            for c_idx, ch in enumerate(extracted, start=1):
                cid = f"{short_id}.C{c_idx}"
                chunk_meta = {
                    "cid": cid,
                    "note_id": str(node.id),
                    "note_short": short_id,
                    "note_label": label,
                    "index": c_idx,
                    "start_line": ch["start_line"],
                    "end_line": ch["end_line"],
                    "text": ch["text"],
                }
                note_chunks.append(chunk_meta)
                all_chunks.append({**chunk_meta, "vec": ch["vec"]})

            note_payloads.append(
                {
                    "id": str(node.id),
                    "short_id": short_id,
                    "label": label,
                    "content": node.content,
                    "chunks": note_chunks,
                }
            )
    except (EmbeddingError, KeyError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    chunk_pairs: list[dict[str, Any]] = []
    note_chunk_scores: list[dict[str, Any]] = []

    if all_chunks:
        chunk_matrix = np.vstack([ch["vec"] for ch in all_chunks])
        if len(all_chunks) >= 2:
            sim_matrix = chunk_matrix @ chunk_matrix.T
            for i in range(len(all_chunks)):
                for j in range(i + 1, len(all_chunks)):
                    if all_chunks[i]["note_id"] == all_chunks[j]["note_id"]:
                        continue
                    score = float(sim_matrix[i, j])
                    if score >= 0.65:
                        chunk_pairs.append(
                            {
                                "a_cid": all_chunks[i]["cid"],
                                "b_cid": all_chunks[j]["cid"],
                                "a_note_id": all_chunks[i]["note_id"],
                                "b_note_id": all_chunks[j]["note_id"],
                                "similarity": round(score, 4),
                            }
                        )
            chunk_pairs.sort(key=lambda item: -item["similarity"])

        # Whole-note vector vs every chunk-axis vector
        for note_item in note_payloads:
            n_vec = whole_vectors.get(note_item["id"])
            if n_vec is None:
                continue
            dots = chunk_matrix @ n_vec
            for c_idx, ch in enumerate(all_chunks):
                score = float(dots[c_idx])
                if score >= 0.65:
                    note_chunk_scores.append(
                        {
                            "note_id": note_item["id"],
                            "cid": ch["cid"],
                            "similarity": round(score, 4),
                        }
                    )

    return {
        "models": {
            "chunking": LLM_CHUNK_MODEL,
            "embedding": settings.gemini_embedding_model,
        },
        "notes": note_payloads,
        "chunks": [{k: v for k, v in ch.items() if k != "vec"} for ch in all_chunks],
        "chunk_pairs": chunk_pairs,
        "note_chunk_scores": note_chunk_scores,
    }
