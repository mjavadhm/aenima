from collections.abc import Callable
import logging

import httpx
import numpy as np
from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import Node, NodeEmbedding

logger = logging.getLogger(__name__)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"


class EmbeddingError(RuntimeError):
    """Raised when Gemini embedding generation fails."""


def normalize_vector(values: list[float]) -> list[float]:
    """Return an L2-normalized float list for cosine similarity via dot product."""
    arr = np.asarray(values, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm > 0.0:
        arr = arr / norm
    return arr.tolist()


class GeminiEmbeddingClient:
    """Minimal REST client for Gemini countTokens and embedContent endpoints."""

    def __init__(self, settings: Settings) -> None:
        if not settings.gemini_api_key:
            raise EmbeddingError("GEMINI_API_KEY is not configured.")
        self.api_key = settings.gemini_api_key
        self.model = settings.gemini_embedding_model
        self.task_type = settings.gemini_embedding_task_type
        self.timeout = settings.gemini_timeout_seconds

    def count_tokens(self, text: str) -> int:
        url = f"{GEMINI_API_BASE}/models/{self.model}:countTokens"
        payload = {"contents": [{"parts": [{"text": text}]}]}
        with httpx.Client(timeout=self.timeout) as client:
            response = client.post(url, params={"key": self.api_key}, json=payload)
        if response.status_code >= 400:
            raise EmbeddingError(
                f"Gemini countTokens failed ({response.status_code}): {response.text[:300]}"
            )
        data = response.json()
        return int(data["totalTokens"])

    def embed_text(self, text: str) -> list[float]:
        url = f"{GEMINI_API_BASE}/models/{self.model}:embedContent"
        payload: dict[str, object] = {
            "model": f"models/{self.model}",
            "content": {"parts": [{"text": text}]},
        }
        if self.task_type:
            payload["taskType"] = self.task_type

        with httpx.Client(timeout=self.timeout) as client:
            response = client.post(url, params={"key": self.api_key}, json=payload)
        if response.status_code >= 400:
            raise EmbeddingError(
                f"Gemini embedContent failed ({response.status_code}): {response.text[:300]}"
            )
        values = response.json().get("embedding", {}).get("values")
        if not values:
            raise EmbeddingError("Gemini embedContent response did not include embedding values.")
        return normalize_vector(values)


def _split_oversized_segment(
    segment: str,
    count_tokens_fn: Callable[[str], int],
    max_tokens: int,
) -> list[str]:
    """Fallback splitter when a single paragraph with no newlines exceeds max_tokens."""
    words = segment.split(" ")
    if len(words) > 1:
        parts: list[str] = []
        idx = 0
        while idx < len(words):
            if count_tokens_fn(" ".join(words[idx:])) <= max_tokens:
                tail = " ".join(words[idx:]).strip()
                if tail:
                    parts.append(tail)
                break

            low, high = idx + 1, len(words)
            best = idx
            while low <= high:
                mid = (low + high) // 2
                candidate = " ".join(words[idx:mid])
                if count_tokens_fn(candidate) <= max_tokens:
                    best = mid
                    low = mid + 1
                else:
                    high = mid - 1

            if best == idx:
                parts.extend(_split_by_chars(words[idx], count_tokens_fn, max_tokens))
                idx += 1
            else:
                chunk = " ".join(words[idx:best]).strip()
                if chunk:
                    parts.append(chunk)
                idx = best
        return parts

    return _split_by_chars(segment, count_tokens_fn, max_tokens)


def _split_by_chars(
    token: str,
    count_tokens_fn: Callable[[str], int],
    max_tokens: int,
) -> list[str]:
    """Last-resort character splitter for unbroken strings exceeding max_tokens."""
    parts: list[str] = []
    idx = 0
    while idx < len(token):
        low, high = idx + 1, len(token)
        best = idx + 1
        while low <= high:
            mid = (low + high) // 2
            if count_tokens_fn(token[idx:mid]) <= max_tokens:
                best = mid
                low = mid + 1
            else:
                high = mid - 1
        parts.append(token[idx:best])
        idx = best
    return parts


# TODO: Initial v1 chunking heuristic — splits at the last newline/paragraph boundary before
# hitting the model's context window. Should be improved later (e.g. overlapping semantic windows
# or multi-scale aggregation) while still preserving whole-note storage in `nodes.content`.
def split_into_paragraph_chunks(
    text: str,
    count_tokens_fn: Callable[[str], int],
    max_tokens: int,
) -> list[str]:
    """Split text at the last newline boundary before exceeding max_tokens."""
    if not text.strip():
        return []

    if len(text) * 2 <= max_tokens:
        return [text]

    if count_tokens_fn(text) <= max_tokens:
        return [text]

    lines = text.split("\n")
    chunks: list[str] = []
    idx = 0

    while idx < len(lines):
        remaining = "\n".join(lines[idx:])
        if count_tokens_fn(remaining) <= max_tokens:
            if remaining.strip():
                chunks.append(remaining)
            break

        low, high = idx + 1, len(lines)
        best = idx
        while low <= high:
            mid = (low + high) // 2
            candidate = "\n".join(lines[idx:mid])
            if count_tokens_fn(candidate) <= max_tokens:
                best = mid
                low = mid + 1
            else:
                high = mid - 1

        if best == idx:
            oversized = lines[idx].strip()
            if oversized:
                chunks.extend(_split_oversized_segment(oversized, count_tokens_fn, max_tokens))
            idx += 1
        else:
            chunk = "\n".join(lines[idx:best])
            if chunk.strip():
                chunks.append(chunk)
            idx = best

    return chunks


def embed_and_store_node(
    db: Session,
    node: Node,
    settings: Settings,
    client: GeminiEmbeddingClient | None = None,
) -> int:
    """Generate and persist chunked embeddings for a node, replacing any prior chunks for the model."""
    embed_client = client or GeminiEmbeddingClient(settings)
    chunks = split_into_paragraph_chunks(
        node.content,
        embed_client.count_tokens,
        settings.gemini_embedding_max_tokens,
    )
    if not chunks:
        return 0

    vectors = [embed_client.embed_text(chunk) for chunk in chunks]

    db.execute(
        delete(NodeEmbedding).where(
            NodeEmbedding.node_id == node.id,
            NodeEmbedding.model == settings.gemini_embedding_model,
        )
    )
    for chunk_idx, vec in enumerate(vectors):
        db.add(
            NodeEmbedding(
                node_id=node.id,
                model=settings.gemini_embedding_model,
                chunk_index=chunk_idx,
                dimensions=len(vec),
                vector=vec,
            )
        )
    db.commit()
    return len(vectors)
