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
    first_chunk_id: int | None = None,
    second_chunk_id: int | None = None,
) -> bool:
    src, dst = canonical_pair(first_id, second_id)
    key = (src, dst, discovery_mode, axis_key)
    if key in existing_keys:
        return False

    src_chunk = first_chunk_id if src == first_id else second_chunk_id
    dst_chunk = second_chunk_id if src == first_id else first_chunk_id

    edge = Edge(
        source_id=src,
        target_id=dst,
        source_chunk_id=src_chunk,
        target_chunk_id=dst_chunk,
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
    """Whole-to-Axis mode: build deduplicated LLM-chunk axes and connect matching whole notes."""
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

    # Track current count of AI edges per (src, dst, mode) to cap parallel clutter.
    pair_mode_counts: dict[tuple[UUID, UUID, str], int] = defaultdict(int)
    for src, dst, mode, _ in existing_keys:
        pair_mode_counts[(src, dst, mode)] += 1

    # Hub-star topology per axis (O(k) instead of O(k^2)), strongest first.
    candidates: list[tuple[float, UUID, UUID, str, str, dict[str, Any]]] = []

    for axis in axes:
        axis_key = str(axis.seed.embedding_id)

        matched_whole: list[tuple[UUID, float]] = []
        for candidate_id, whole_vecs in whole_by_node.items():
            if not whole_vecs:
                continue
            score = float(np.max(np.vstack(whole_vecs) @ axis.seed.vec))
            if score >= settings.axis_whole_floor:
                matched_whole.append((candidate_id, score))

        if len(matched_whole) >= 2 and any(nid == node_id for nid, _ in matched_whole):
            matched_whole.sort(key=lambda item: (-item[1], str(item[0])))
            hub_id, hub_score = matched_whole[0]
            for other_id, other_score in matched_whole[1:]:
                if node_id not in (hub_id, other_id):
                    continue
                src, dst = canonical_pair(hub_id, other_id)
                src_score = hub_score if src == hub_id else other_score
                dst_score = other_score if src == hub_id else hub_score
                candidates.append(
                    (
                        min(hub_score, other_score),
                        hub_id,
                        other_id,
                        "whole_on_axes",
                        axis_key,
                        {
                            "axis_text": axis.seed.text,
                            "axis_start_line": axis.seed.start_line,
                            "axis_end_line": axis.seed.end_line,
                            "source_score": round(src_score, 4),
                            "target_score": round(dst_score, 4),
                        },
                    )
                )

    candidates.sort(key=lambda item: -item[0])
    created = 0
    for sim, first_id, second_id, mode, axis_key, evidence in candidates:
        src, dst = canonical_pair(first_id, second_id)
        pm_key = (src, dst, mode)
        if pair_mode_counts[pm_key] >= settings.max_suggested_edges_per_pair:
            continue
        if _insert_ai_edge(
            db=db,
            existing_keys=existing_keys,
            first_id=first_id,
            second_id=second_id,
            discovery_mode=mode,
            axis_key=axis_key,
            similarity=sim,
            evidence=evidence,
        ):
            pair_mode_counts[pm_key] += 1
            created += 1

    db.commit()
    return created


def discover_chunk_to_chunk_edges(
    db: Session,
    node_id: UUID,
    settings: Settings,
) -> int:
    """Chunk-to-Chunk mode: connect semantically similar individual chunks across different notes."""
    model = settings.gemini_embedding_model
    chunk_rows = db.execute(
        select(
            NodeEmbedding.id,
            NodeEmbedding.node_id,
            NodeEmbedding.chunk_index,
            NodeEmbedding.start_line,
            NodeEmbedding.end_line,
            NodeEmbedding.chunk_text,
            NodeEmbedding.vector,
        ).where(
            NodeEmbedding.model == model,
            NodeEmbedding.kind == "llm_chunk",
        )
    ).all()

    if not chunk_rows:
        return 0

    my_chunks: list[ChunkVectorItem] = []
    other_chunks: list[ChunkVectorItem] = []
    for r in chunk_rows:
        item = ChunkVectorItem(
            embedding_id=int(r.id),
            node_id=r.node_id,
            chunk_index=int(r.chunk_index),
            start_line=r.start_line,
            end_line=r.end_line,
            text=r.chunk_text or "",
            vec=_to_unit_array(r.vector),
        )
        if item.node_id == node_id:
            my_chunks.append(item)
        else:
            other_chunks.append(item)

    if not my_chunks or not other_chunks:
        return 0

    existing_keys = _load_existing_ai_edge_keys(db, node_id)
    my_matrix = np.vstack([c.vec for c in my_chunks])
    other_matrix = np.vstack([c.vec for c in other_chunks])
    sim_matrix = my_matrix @ other_matrix.T

    created = 0
    for i, my_chunk in enumerate(my_chunks):
        scored = [
            (other_chunks[j], min(1.0, max(0.0, float(sim_matrix[i, j]))))
            for j in range(len(other_chunks))
        ]
        qualifying = [item for item in scored if item[1] >= settings.chunk_to_chunk_floor]
        qualifying.sort(key=lambda item: (-item[1], item[0].embedding_id))

        for other_chunk, sim in qualifying[: settings.chunk_to_chunk_top_k]:
            lo_id = min(my_chunk.embedding_id, other_chunk.embedding_id)
            hi_id = max(my_chunk.embedding_id, other_chunk.embedding_id)
            axis_key = f"{lo_id}:{hi_id}"

            src, _ = canonical_pair(my_chunk.node_id, other_chunk.node_id)
            chunk_src = my_chunk if src == my_chunk.node_id else other_chunk
            chunk_dst = other_chunk if src == my_chunk.node_id else my_chunk

            if _insert_ai_edge(
                db=db,
                existing_keys=existing_keys,
                first_id=my_chunk.node_id,
                second_id=other_chunk.node_id,
                discovery_mode="chunk_to_chunk",
                axis_key=axis_key,
                similarity=sim,
                evidence={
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
                first_chunk_id=my_chunk.embedding_id,
                second_chunk_id=other_chunk.embedding_id,
            ):
                created += 1

    db.commit()
    return created


def discover_all_modes(db: Session, node_id: UUID, settings: Settings) -> int:
    """Run all active discovery modes: whole, whole_on_axes (Notes view) and chunk_to_chunk (Chunks view)."""
    whole_created = discover_suggested_edges(
        db=db,
        node_id=node_id,
        model=settings.gemini_embedding_model,
        base_floor=settings.similarity_base_floor,
        top_k=settings.similarity_top_k,
    )
    axis_created = discover_axis_edges_for_node(db=db, node_id=node_id, settings=settings)
    chunk_created = discover_chunk_to_chunk_edges(db=db, node_id=node_id, settings=settings)
    return whole_created + axis_created + chunk_created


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
