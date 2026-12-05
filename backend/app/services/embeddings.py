from collections.abc import Callable
import json
import logging
import time
from typing import Any

import httpx
import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import Node, NodeEmbedding

logger = logging.getLogger(__name__)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"

CHUNKING_SYSTEM_PROMPT = """You split a personal Persian journal note into cohesive thematic/emotional sections by line numbers.
Rules:
- Cover every non-empty line in order without skipping or overlapping.
- Keep lines that belong to the same continuous thought, feeling, or reference together (for example, if a sentence refers back to the previous sentence like "تو فیلم هم همینه", keep enough context or merge cleanly, and split only when a genuinely distinct topic, scene, or emotional thread begins).
- Do NOT rewrite, summarize, or label the text. Return ONLY JSON:
  {"sections": [{"start_line": 0, "end_line": 4}, ...]}"""


class EmbeddingError(RuntimeError):
    """Raised when Gemini embedding or chunking fails."""


def normalize_vector(values: list[float]) -> list[float]:
    """Return an L2-normalized float list for cosine similarity via dot product."""
    arr = np.asarray(values, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm > 0.0:
        arr = arr / norm
    return arr.tolist()


def _post_with_retry(
    url: str,
    params: dict[str, str],
    payload: dict[str, Any],
    timeout: float,
) -> httpx.Response:
    last_exc: Exception | None = None
    for attempt in range(3):
        try:
            with httpx.Client(timeout=timeout) as client:
                response = client.post(url, params=params, json=payload)
            if response.status_code not in {429, 500, 502, 503, 504}:
                return response
            if attempt < 2:
                time.sleep(0.8 * (attempt + 1))
                continue
            return response
        except httpx.HTTPError as exc:
            last_exc = exc
            if attempt < 2:
                time.sleep(0.8 * (attempt + 1))
                continue
            raise EmbeddingError(f"Gemini HTTP error: {exc}") from exc
    raise EmbeddingError(f"Gemini request failed: {last_exc}")


class GeminiEmbeddingClient:
    """Minimal REST client for Gemini countTokens, embedContent, and LLM chunking."""

    def __init__(self, settings: Settings) -> None:
        if not settings.gemini_api_key:
            raise EmbeddingError("GEMINI_API_KEY is not configured.")
        self.api_key = settings.gemini_api_key
        self.model = settings.gemini_embedding_model
        self.chunking_model = settings.gemini_chunking_model
        self.task_type = settings.gemini_embedding_task_type
        self.timeout = settings.gemini_timeout_seconds

    def count_tokens(self, text: str) -> int:
        url = f"{GEMINI_API_BASE}/models/{self.model}:countTokens"
        payload = {"contents": [{"parts": [{"text": text}]}]}
        response = _post_with_retry(url, {"key": self.api_key}, payload, self.timeout)
        if response.status_code >= 400:
            raise EmbeddingError(
                f"Gemini countTokens failed ({response.status_code}): {response.text[:300]}"
            )
        return int(response.json()["totalTokens"])

    def embed_text(self, text: str) -> list[float]:
        url = f"{GEMINI_API_BASE}/models/{self.model}:embedContent"
        payload: dict[str, Any] = {
            "model": f"models/{self.model}",
            "content": {"parts": [{"text": text}]},
        }
        if self.task_type:
            payload["taskType"] = self.task_type

        response = _post_with_retry(url, {"key": self.api_key}, payload, self.timeout)
        if response.status_code >= 400:
            raise EmbeddingError(
                f"Gemini embedContent failed ({response.status_code}): {response.text[:300]}"
            )
        values = response.json().get("embedding", {}).get("values")
        if not values:
            raise EmbeddingError("Gemini embedContent response did not include embedding values.")
        return normalize_vector(values)

    def extract_section_ranges(self, text: str) -> list[dict[str, Any]]:
        """Split note into verbatim line ranges without altering or labeling any words."""
        lines = text.splitlines()
        non_empty_indices = [idx for idx, line in enumerate(lines) if line.strip()]
        if not non_empty_indices:
            return []

        if len(non_empty_indices) <= 2 or len(text.strip()) <= 120:
            return [
                {
                    "start_line": non_empty_indices[0],
                    "end_line": non_empty_indices[-1],
                    "text": text.strip(),
                }
            ]

        numbered = "\n".join(f"[{idx}] {line}" for idx, line in enumerate(lines))
        url = f"{GEMINI_API_BASE}/models/{self.chunking_model}:generateContent"
        payload = {
            "systemInstruction": {"parts": [{"text": CHUNKING_SYSTEM_PROMPT}]},
            "contents": [{"parts": [{"text": numbered}]}],
            "generationConfig": {
                "temperature": 0.1,
                "responseMimeType": "application/json",
            },
        }
        response = _post_with_retry(url, {"key": self.api_key}, payload, self.timeout)
        if response.status_code >= 400:
            raise EmbeddingError(
                f"Gemini chunking failed ({response.status_code}): {response.text[:300]}"
            )

        try:
            raw_json = response.json()["candidates"][0]["content"]["parts"][0]["text"]
            sections = json.loads(raw_json).get("sections", [])
        except (KeyError, IndexError, json.JSONDecodeError) as exc:
            raise EmbeddingError(f"Invalid chunking JSON from Gemini: {exc}") from exc

        extracted: list[dict[str, Any]] = []
        for sec in sections:
            start_line = max(0, int(sec["start_line"]))
            end_line = min(len(lines) - 1, int(sec["end_line"]))
            if end_line < start_line:
                continue
            chunk_text = "\n".join(lines[start_line : end_line + 1]).strip()
            if chunk_text:
                extracted.append(
                    {
                        "start_line": start_line,
                        "end_line": end_line,
                        "text": chunk_text,
                    }
                )

        if not extracted:
            return [
                {
                    "start_line": non_empty_indices[0],
                    "end_line": non_empty_indices[-1],
                    "text": text.strip(),
                }
            ]
        return extracted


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
) -> tuple[int, int]:
    """Ensure both whole-note and LLM-chunk embeddings exist for a node and active model."""
    embed_client = client or GeminiEmbeddingClient(settings)
    model = settings.gemini_embedding_model

    existing_kinds = set(
        db.scalars(
            select(NodeEmbedding.kind).where(
                NodeEmbedding.node_id == node.id,
                NodeEmbedding.model == model,
            )
        ).all()
    )

    whole_count = 0
    if "whole" not in existing_kinds:
        whole_chunks = split_into_paragraph_chunks(
            node.content,
            embed_client.count_tokens,
            settings.gemini_embedding_max_tokens,
        )
        for chunk_idx, text_part in enumerate(whole_chunks):
            vec = embed_client.embed_text(text_part)
            db.add(
                NodeEmbedding(
                    node_id=node.id,
                    model=model,
                    kind="whole",
                    chunk_index=chunk_idx,
                    dimensions=len(vec),
                    vector=vec,
                )
            )
        if whole_chunks:
            db.commit()
        whole_count = len(whole_chunks)

    llm_chunk_count = 0
    if "llm_chunk" not in existing_kinds:
        sections = embed_client.extract_section_ranges(node.content)
        for chunk_idx, sec in enumerate(sections):
            vec = embed_client.embed_text(sec["text"])
            db.add(
                NodeEmbedding(
                    node_id=node.id,
                    model=model,
                    kind="llm_chunk",
                    chunk_index=chunk_idx,
                    start_line=sec["start_line"],
                    end_line=sec["end_line"],
                    chunk_text=sec["text"],
                    dimensions=len(vec),
                    vector=vec,
                )
            )
        if sections:
            db.commit()
        llm_chunk_count = len(sections)

    return whole_count, llm_chunk_count
