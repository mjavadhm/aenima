from collections import defaultdict
import logging
from uuid import UUID

import numpy as np
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import SessionLocal
from app.db.models import Edge, Node, NodeEmbedding
from app.services.embeddings import embed_and_store_node

logger = logging.getLogger(__name__)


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


def discover_suggested_edges(
    db: Session,
    node_id: UUID,
    model: str,
    base_floor: float,
    top_k: int,
) -> int:
    """Create raw AI-suggested edges for a newly embedded node without touching prior AI pairs."""
    rows = db.execute(
        select(NodeEmbedding.node_id, NodeEmbedding.vector).where(NodeEmbedding.model == model)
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

    existing_edges = db.execute(
        select(Edge.source_id, Edge.target_id).where(
            Edge.origin == "ai_suggested",
            or_(Edge.source_id == node_id, Edge.target_id == node_id),
        )
    ).all()

    existing_neighbors: set[UUID] = set()
    for src, dst in existing_edges:
        existing_neighbors.add(dst if src == node_id else src)

    created = 0
    for neighbor_id, sim in qualifying:
        if neighbor_id in existing_neighbors:
            continue
        src, dst = canonical_pair(node_id, neighbor_id)
        edge = Edge(
            source_id=src,
            target_id=dst,
            origin="ai_suggested",
            status="suggested",
            similarity=round(sim, 6),
        )
        try:
            with db.begin_nested():
                db.add(edge)
                db.flush()
            created += 1
        except IntegrityError:
            # Concurrent background worker inserted the same canonical pair first.
            continue

    db.commit()
    return created


def process_node_embedding(node_id: UUID) -> None:
    """Background task entry point: embed note chunks and discover suggested edges."""
    settings = get_settings()
    try:
        with SessionLocal() as db:
            node = db.get(Node, node_id)
            if node is None:
                logger.warning("Skipping embedding: node %s no longer exists.", node_id)
                return
            chunk_count = embed_and_store_node(db, node, settings)
            if chunk_count == 0:
                return
            created_edges = discover_suggested_edges(
                db=db,
                node_id=node.id,
                model=settings.gemini_embedding_model,
                base_floor=settings.similarity_base_floor,
                top_k=settings.similarity_top_k,
            )
            logger.info(
                "Node %s embedded in %d chunk(s); created %d suggested edge(s).",
                node_id,
                chunk_count,
                created_edges,
            )
    except Exception:
        logger.exception("Failed background embedding/discovery for node %s", node_id)
