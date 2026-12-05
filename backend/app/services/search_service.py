from collections.abc import Sequence
from typing import Any
from uuid import UUID

import numpy as np

from app.db.models import Node, NodeEmbedding
from app.schemas import (
    SearchMatchedChunkOut,
    SearchMode,
    SearchResultItemOut,
)
from app.services.edge_presenter import serialize_note_graph_node

SEMANTIC_SEARCH_FLOOR = 0.42
TRGM_SIMILARITY_FLOOR = 0.18


def _normalize_text(value: str) -> str:
    return " ".join(value.split()).casefold()


def build_matched_snippet(content: str, query: str, window: int = 170) -> str:
    """Extract an excerpt centered around the first query match in note content."""
    clean_content = " ".join(content.split())
    if len(clean_content) <= window:
        return clean_content

    q_norm = _normalize_text(query)
    haystack_norm = clean_content.casefold()
    pos = haystack_norm.find(q_norm) if q_norm else -1

    if pos < 0 and q_norm:
        for token in q_norm.split():
            if len(token) >= 2:
                pos = haystack_norm.find(token)
                if pos >= 0:
                    break

    if pos < 0:
        return f"{clean_content[: window - 1].rstrip()}…"

    half = window // 2
    start = max(0, pos - half)
    end = min(len(clean_content), start + window)
    if end - start < window and start > 0:
        start = max(0, end - window)

    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(clean_content) else ""
    return f"{prefix}{clean_content[start:end].strip()}{suffix}"


def score_lexical_match(
    title: str | None,
    content: str,
    concept_names: Sequence[str],
    edge_notes: Sequence[str],
    query: str,
    db_trgm_score: float = 0.0,
) -> tuple[float, list[str]]:
    """Compute lexical relevance across title, content, concepts, edge notes, and pg_trgm."""
    q_norm = _normalize_text(query)
    if not q_norm:
        return 0.0, []

    tokens = [tok for tok in q_norm.split(" ") if len(tok) >= 2]
    matched_fields: list[str] = []
    score = 0.0

    title_norm = _normalize_text(title or "")
    content_norm = _normalize_text(content)

    if title_norm and q_norm in title_norm:
        matched_fields.append("title")
        score = max(score, 0.96)
    elif title_norm and tokens and all(tok in title_norm for tok in tokens):
        matched_fields.append("title")
        score = max(score, 0.84)

    if q_norm in content_norm:
        matched_fields.append("content")
        score = max(score, 0.88)
    elif tokens:
        token_hits = sum(1 for tok in tokens if tok in content_norm)
        if token_hits > 0:
            matched_fields.append("content")
            ratio = token_hits / len(tokens)
            score = max(score, 0.52 + 0.28 * ratio)

    if any(q_norm in _normalize_text(name) for name in concept_names if name):
        matched_fields.append("concept")
        score = max(score, 0.92)
    elif tokens and any(
        all(tok in _normalize_text(name) for tok in tokens) for name in concept_names if name
    ):
        matched_fields.append("concept")
        score = max(score, 0.82)

    if any(q_norm in _normalize_text(note_txt) for note_txt in edge_notes if note_txt):
        matched_fields.append("edge_note")
        score = max(score, 0.78)

    if db_trgm_score >= TRGM_SIMILARITY_FLOOR:
        if "content" not in matched_fields and "title" not in matched_fields:
            matched_fields.append("content")
        score = max(score, min(0.85, float(db_trgm_score)))

    return min(1.0, round(score, 4)), matched_fields


def compute_semantic_scores(
    query_vector: list[float],
    embeddings: Sequence[NodeEmbedding],
    allowed_node_ids: set[UUID],
) -> tuple[dict[UUID, float], dict[UUID, SearchMatchedChunkOut]]:
    """Compute per-node max cosine similarity and best matching LLM chunk against query vector."""
    if not query_vector or not embeddings or not allowed_node_ids:
        return {}, {}

    q_arr = np.asarray(query_vector, dtype=np.float32)
    q_norm = float(np.linalg.norm(q_arr))
    if q_norm == 0.0:
        return {}, {}
    q_unit = q_arr / q_norm

    best_score: dict[UUID, float] = {}
    best_chunk_score: dict[UUID, float] = {}
    best_chunk: dict[UUID, SearchMatchedChunkOut] = {}

    for emb in embeddings:
        if emb.node_id not in allowed_node_ids or len(emb.vector) != len(q_unit):
            continue
        vec = np.asarray(emb.vector, dtype=np.float32)
        v_norm = float(np.linalg.norm(vec))
        if v_norm == 0.0:
            continue
        sim = float(np.dot(q_unit, vec / v_norm))
        sim = max(0.0, min(1.0, sim))

        if sim > best_score.get(emb.node_id, -1.0):
            best_score[emb.node_id] = sim

        if emb.kind == "llm_chunk" and emb.chunk_text:
            if sim > best_chunk_score.get(emb.node_id, -1.0):
                best_chunk_score[emb.node_id] = sim
                best_chunk[emb.node_id] = SearchMatchedChunkOut(
                    chunk_id=int(emb.id),
                    chunk_index=emb.chunk_index,
                    start_line=emb.start_line,
                    end_line=emb.end_line,
                    text=emb.chunk_text,
                    similarity=round(sim, 4),
                )

    return best_score, best_chunk


def rank_search_results(
    nodes: Sequence[Node],
    kind_counts: dict[UUID, tuple[int, int]],
    query: str,
    mode: SearchMode,
    *,
    concept_names_by_node: dict[UUID, list[str]],
    dimension_names_by_node: dict[UUID, list[str]],
    edge_notes_by_node: dict[UUID, list[str]],
    trgm_scores: dict[UUID, float] | None = None,
    semantic_scores: dict[UUID, float] | None = None,
    matched_chunks: dict[UUID, SearchMatchedChunkOut] | None = None,
    semantic_floor: float = SEMANTIC_SEARCH_FLOOR,
    limit: int = 25,
) -> list[SearchResultItemOut]:
    """Combine lexical and semantic scores into ordered SearchResultItemOut records."""
    trgm_map = trgm_scores or {}
    sem_map = semantic_scores or {}
    chunk_map = matched_chunks or {}
    results: list[SearchResultItemOut] = []

    for node in nodes:
        c_names = concept_names_by_node.get(node.id, [])
        d_names = dimension_names_by_node.get(node.id, [])
        e_notes = edge_notes_by_node.get(node.id, [])

        lex_score = 0.0
        matched_fields: list[str] = []
        if mode in ("lexical", "hybrid"):
            lex_score, matched_fields = score_lexical_match(
                node.title,
                node.content,
                c_names,
                e_notes,
                query,
                db_trgm_score=trgm_map.get(node.id, 0.0),
            )

        raw_sem = sem_map.get(node.id, 0.0) if mode in ("semantic", "hybrid") else 0.0
        sem_hit = raw_sem >= semantic_floor

        has_lex = lex_score > 0.0
        has_sem = mode in ("semantic", "hybrid") and sem_hit
        if not has_lex and not has_sem:
            continue

        if has_lex and has_sem:
            match_type: Any = "both"
            combined = max(lex_score, raw_sem) + 0.25 * min(lex_score, raw_sem)
        elif has_lex:
            match_type = "lexical"
            combined = lex_score
        else:
            match_type = "semantic"
            combined = raw_sem

        best_chunk = chunk_map.get(node.id)
        snippet = (
            build_matched_snippet(node.content, query)
            if has_lex
            else (best_chunk.text if best_chunk else build_matched_snippet(node.content, ""))
        )

        results.append(
            SearchResultItemOut(
                node=serialize_note_graph_node(node, kind_counts.get(node.id, (0, 0))),
                score=round(min(1.25, combined), 4),
                lexical_score=round(lex_score, 4),
                semantic_score=round(raw_sem if has_sem or mode == "semantic" else 0.0, 4),
                match_type=match_type,
                matched_fields=matched_fields,
                matched_snippet=snippet,
                matched_chunk=best_chunk if has_sem else None,
                concept_names=c_names,
                dimension_names=d_names,
            )
        )

    results.sort(
        key=lambda item: (item.score, item.node.occurred_at),
        reverse=True,
    )
    return results[:limit]
