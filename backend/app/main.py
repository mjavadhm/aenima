from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import get_db
from app.db.models import Concept, Dimension, Edge, Node

settings = get_settings()

app = FastAPI(
    title="Ænima API",
    version="0.1.0",
    description="Personal emotional-conceptual graph API.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health(db: Session = Depends(get_db)) -> dict:
    """Verify PostgreSQL connectivity and return basic entity counts."""
    db.execute(text("SELECT 1"))
    counts = {
        "nodes": db.scalar(select(func.count()).select_from(Node)) or 0,
        "edges": db.scalar(select(func.count()).select_from(Edge)) or 0,
        "dimensions": db.scalar(select(func.count()).select_from(Dimension)) or 0,
        "concepts": db.scalar(select(func.count()).select_from(Concept)) or 0,
    }
    return {
        "status": "ok",
        "service": "aenima-backend",
        "env": settings.app_env,
        "database": "connected",
        "embedding_model": settings.gemini_embedding_model,
        "counts": counts,
    }
