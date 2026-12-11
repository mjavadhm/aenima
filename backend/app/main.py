from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Concept, Dimension, Node, NoteBundle, NoteThreadLink
from app.routers import concepts, dashboard, dimensions, graph, hubs, note_import, notes, search

settings = get_settings()

app = FastAPI(
    title="Ænima API",
    version="0.5.0",
    description="Personal emotional-conceptual graph API.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(notes.router)
app.include_router(hubs.router)
app.include_router(note_import.router)
app.include_router(graph.router)
app.include_router(dimensions.router)
app.include_router(concepts.router)
app.include_router(search.router)
app.include_router(dashboard.router)


@app.get("/api/health")
def health(db: Session = Depends(get_db)) -> dict:
    """Verify PostgreSQL connectivity and return basic entity counts."""
    db.execute(text("SELECT 1"))
    node_count = db.scalar(select(func.count()).select_from(Node)) or 0
    counts = {
        "nodes": node_count,
        "edges": db.scalar(select(func.count()).select_from(NoteThreadLink)) or 0,
        "bundles": db.scalar(select(func.count()).select_from(NoteBundle)) or 0,
        "dimensions": db.scalar(select(func.count()).select_from(Dimension)) or 0,
        "concepts": db.scalar(select(func.count()).select_from(Concept)) or 0,
        "missing_embeddings": 0,
    }
    return {
        "status": "ok",
        "service": "aenima-backend",
        "env": settings.app_env,
        "database": "connected",
        "embedding_model": settings.gemini_embedding_model,
        "chunking_model": settings.gemini_chunking_model,
        "counts": counts,
    }
