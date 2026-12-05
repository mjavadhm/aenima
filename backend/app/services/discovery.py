from collections import defaultdict
from dataclasses import dataclass
import logging
from typing import Any
from uuid import UUID

import numpy as np
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.base import SessionLocal
from app.db.models import Edge, Node, NodeEmbedding
from app.services.embeddings import embed_and_store_node

logger = logging.getLogger(__name__)


@dataclass
class ChunkVectorItem:
    embedding_id: int
    node_id: UUID
    chunk_index: int
    start_line: int | None
    end_line: int | None
    text: str
    vec: np.ndarray


@dataclass
class DiscoveryAxis:
    seed: ChunkVectorItem
    members: list[tuple[ChunkVectorItem, float]]


def canonical_pair(first: UUID, second: UUID) -> tuple[UUID, UUID]:
    """Return UUID pair sorted identically to PostgreSQL LEAST/GREATEST."""
    return (first, second) if str(first) < str(second) else (second, first)


def _to_unit_array(vector: list[float]) -> np.ndarray:
    arr = np.asarray(vector, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm > 0.0:
        arr = arr / norm
    return arr


def compute_node_similarities(
    target_vectors: list[np.ndarray],
    candidates: dict[UUID, list[np.ndarray]],
) -> list[tuple[UUID, float]]:
    """Compute max cosine similarity across all chunk vector pairs per candidate node."""
    if not target_vectors or not candidates:
        return []

    target_matrix = np.vstack(target_vectors)
    results: list[tuple[UUID, float]] = []

    for candidate_id, cand_vectors in candidates.items():
        if not cand_vectors:
            continue
        cand_matrix = np.vstack(cand_vectors)
        sim_matrix = target_matrix @ cand_matrix.T
        max_sim = float(np.max(sim_matrix))
        clamped = min(1.0, max(0.0, max_sim))
        results.append((candidate_id, clamped))

    results.sort(key=lambda item: (-item[1], str(item[0])))
    return results


def build_deduplicated_axes(
    chunks: list[ChunkVectorItem],
    dedup_threshold: float,
) -> list[DiscoveryAxis]:
    """Group cross-note LLM chunks into stable, deduplicated axes without self-absorption."""
    axes: list[DiscoveryAxis] = []
    for chunk in chunks:
        best_axis: DiscoveryAxis | None = None
        best_sim = -1.0
        for axis in axes:
            if axis.seed.node_id == chunk.node_id:
                continue
            sim = float(np.dot(chunk.vec, axis.seed.vec))
            if sim >= dedup_threshold and sim > best_sim:
                best_sim = sim
                best_axis = axis

        if best_axis is not None:
            best_axis.members.append((chunk, best_sim))
        else:
            axes.append(DiscoveryAxis(seed=chunk, members=[(chunk, 1.0)]))
    return axes


def _load_existing_ai_edge_keys(
    db: Session,
    node_id: UUID,
) -> set[tuple[UUID, UUID, str, str]]:
    rows = db.execute(
        select(Edge.source_id, Edge.target_id, Edge.discovery_mode, Edge.axis_key).where(
            Edge.origin == "ai_suggested",
            or_(Edge.source_id == node_id, Edge.target_id == node_id),
        )
    ).all()
    keys: set[tuple[UUID, UUID, str, str]] = set()
    for src, dst, mode, axis_key in rows:
        c_src, c_dst = canonical_pair(src, dst)
        keys.add((c_src, c_dst, mode or "whole", axis_key or "whole"))
    return keys


def _insert_ai_edge(
    db: Session,
    existing_keys: set[tuple[UUID, UUID, str, str]],
    first_id: UUID,
    second_id: UUID,
    discovery_mode: str,
    axis_key: str,
    similarity: float,
    evidence: dict[str, Any],
) -> bool:
    src, dst = canonical_pair(first_id, second_id)
    key = (src, dst, discovery_mode, axis_key)
    if key in existing_keys:
        return False

    edge = Edge(
        source_id=src,
        target_id=dst,
        origin="ai_suggested",
        status="suggested",
        discovery_mode=discovery_mode,
        axis_key=axis_key,
        similarity=round(min(1.0, max(0.0, similarity)), 6),
        evidence=evidence,
    )
    try:
        with db.begin_nested():
            db.add(edge)
            db.flush()
        existing_keys.add(key)
        return True
    except IntegrityError:
        existing_keys.add(key)
        return False


def discover_suggested_edges(
    db: Session,
    node_id: UUID,
    model: str,
    base_floor: float,
    top_k: int,
) -> int:
    """Mode 1 (whole): Create raw whole-note AI-suggested edges without touching prior pairs."""
    rows = db.execute(
        select(NodeEmbedding.node_id, NodeEmbedding.vector).where(
            NodeEmbedding.model == model,
            NodeEmbedding.kind == "whole",
        )
    ).all()

    vectors_by_node: dict[UUID, list[np.ndarray]] = defaultdict(list)
    for row_node_id, vec in rows:
        vectors_by_node[row_node_id].append(_to_unit_array(vec))

    target_vectors = vectors_by_node.pop(node_id, None)
    if not target_vectors or not vectors_by_node:
        return 0

    ranked = compute_node_similarities(target_vectors, vectors_by_node)
    qualifying = [(nid, sim) for nid, sim in ranked if sim >= base_floor][:top_k]
    if not qualifying:
        return 0

    existing_keys = _load_existing_ai_edge_keys(db, node_id)
    created = 0
    for neighbor_id, sim in qualifying:
        if _insert_ai_edge(
            db=db,
            existing_keys=existing_keys,
            first_id=node_id,
            second_id=neighbor_id,
            discovery_mode="whole",
            axis_key="whole",
            similarity=sim,
            evidence={},
        ):
            created += 1

    db.commit()
    return created


def discover_axis_edges_for_node(
    db: Session,
    node_id: UUID,
    settings: Settings,
) -> int:
    """Modes 2 & 3: Build deduplicated LLM-chunk axes and create whole_on_axes + chunk_on_axes edges."""
    model = settings.gemini_embedding_model

    whole_rows = db.execute(
        select(NodeEmbedding.node_id, NodeEmbedding.vector).where(
            NodeEmbedding.model == model,
            NodeEmbedding.kind == "whole",
        )
    ).all()
    whole_by_node: dict[UUID, list[np.ndarray]] = defaultdict(list)
    for row_node_id, vec in whole_rows:
        whole_by_node[row_node_id].append(_to_unit_array(vec))

    chunk_rows = db.execute(
        select(
            NodeEmbedding.id,
            NodeEmbedding.node_id,
            NodeEmbedding.chunk_index,
            NodeEmbedding.start_line,
            NodeEmbedding.end_line,
            NodeEmbedding.chunk_text,
            NodeEmbedding.vector,
        )
        .join(Node, Node.id == NodeEmbedding.node_id)
        .where(
            NodeEmbedding.model == model,
            NodeEmbedding.kind == "llm_chunk",
        )
        .order_by(Node.created_at.asc(), Node.id.asc(), NodeEmbedding.chunk_index.asc())
    ).all()

    if not chunk_rows:
        return 0

    chunk_items = [
        ChunkVectorItem(
            embedding_id=int(r.id),
            node_id=r.node_id,
            chunk_index=int(r.chunk_index),
            start_line=r.start_line,
            end_line=r.end_line,
            text=r.chunk_text or "",
            vec=_to_unit_array(r.vector),
        )
        for r in chunk_rows
    ]

    axes = build_deduplicated_axes(chunk_items, settings.axis_dedup_threshold)
    existing_keys = _load_existing_ai_edge_keys(db, node_id)
    created = 0

    for axis in axes:
        axis_key = str(axis.seed.embedding_id)

        # Mode 2: whole_on_axes — test every whole-note vector against this chunk-derived axis
        target_whole = whole_by_node.get(node_id)
        if target_whole:
            target_whole_mat = np.vstack(target_whole)
            target_score = float(np.max(target_whole_mat @ axis.seed.vec))
            if target_score >= settings.axis_whole_floor:
                for other_id, other_vecs in whole_by_node.items():
                    if other_id == node_id or not other_vecs:
                        continue
                    other_score = float(np.max(np.vstack(other_vecs) @ axis.seed.vec))
                    if other_score < settings.axis_whole_floor:
                        continue
                    src, dst = canonical_pair(node_id, other_id)
                    src_score = target_score if src == node_id else other_score
                    dst_score = other_score if src == node_id else target_score
                    if _insert_ai_edge(
                        db=db,
                        existing_keys=existing_keys,
                        first_id=node_id,
                        second_id=other_id,
                        discovery_mode="whole_on_axes",
                        axis_key=axis_key,
                        similarity=min(target_score, other_score),
                        evidence={
                            "axis_text": axis.seed.text,
                            "axis_start_line": axis.seed.start_line,
                            "axis_end_line": axis.seed.end_line,
                            "source_score": round(src_score, 4),
                            "target_score": round(dst_score, 4),
                        },
                    ):
                        created += 1

        # Mode 3: chunk_on_axes — connect distinct notes sharing chunks in this axis
        best_chunk_by_note: dict[UUID, tuple[ChunkVectorItem, float]] = {}
        for member, score_to_seed in axis.members:
            if score_to_seed < settings.axis_chunk_floor:
                continue
            prev = best_chunk_by_note.get(member.node_id)
            if prev is None or score_to_seed > prev[1]:
                best_chunk_by_note[member.node_id] = (member, score_to_seed)

        target_chunk_entry = best_chunk_by_note.get(node_id)
        if target_chunk_entry is not None and len(best_chunk_by_note) >= 2:
            target_chunk = target_chunk_entry[0]
            for other_id, (other_chunk, _) in best_chunk_by_note.items():
                if other_id == node_id:
                    continue
                pair_sim = float(np.dot(target_chunk.vec, other_chunk.vec))
                if pair_sim < settings.axis_chunk_floor:
                    continue
                src, _ = canonical_pair(node_id, other_id)
                chunk_src = target_chunk if src == node_id else other_chunk
                chunk_dst = other_chunk if src == node_id else target_chunk
                if _insert_ai_edge(
                    db=db,
                    existing_keys=existing_keys,
                    first_id=node_id,
                    second_id=other_id,
                    discovery_mode="chunk_on_axes",
                    axis_key=axis_key,
                    similarity=pair_sim,
                    evidence={
                        "axis_text": axis.seed.text,
                        "chunk_source": {
                            "text": chunk_src.text,
                            "start_line": chunk_src.start_line,
                            "end_line": chunk_src.end_line,
                        },
                        "chunk_target": {
                            "text": chunk_dst.text,
                            "start_line": chunk_dst.start_line,
                            "end_line": chunk_dst.end_line,
                        },
                    },
                ):
                    created += 1

    db.commit()
    return created


def discover_all_modes(db: Session, node_id: UUID, settings: Settings) -> int:
    """Run all three discovery modes (whole, whole_on_axes, chunk_on_axes) for a node."""
    whole_created = discover_suggested_edges(
        db=db,
        node_id=node_id,
        model=settings.gemini_embedding_model,
        base_floor=settings.similarity_base_floor,
        top_k=settings.similarity_top_k,
    )
    axis_created = discover_axis_edges_for_node(db=db, node_id=node_id, settings=settings)
    return whole_created + axis_created


def process_node_embedding(node_id: UUID) -> None:
    """Background task entry point: embed whole + LLM chunks and run 3-mode discovery."""
    settings = get_settings()
    try:
        with SessionLocal() as db:
            node = db.get(Node, node_id)
            if node is None:
                logger.warning("Skipping embedding: node %s no longer exists.", node_id)
                return
            whole_count, llm_count = embed_and_store_node(db, node, settings)
            created_edges = discover_all_modes(db, node.id, settings)
            logger.info(
                "Node %s embedded (whole=%d, llm_chunks=%d); created %d suggested edge(s).",
                node_id,
                whole_count,
                llm_count,
                created_edges,
            )
    except Exception:
        logger.exception("Failed background embedding/discovery for node %s", node_id)
