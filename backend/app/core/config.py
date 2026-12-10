from functools import lru_cache
from pathlib import Path

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables or .env."""

    app_env: str = "development"
    app_host: str = "127.0.0.1"
    app_port: int = 8140
    database_url: str = "postgresql+psycopg://aenima:aenima@127.0.0.1:5432/aenima"
    gemini_api_key: str = ""
    gemini_embedding_model: str = "gemini-embedding-2"
    gemini_embedding_task_type: str = "SEMANTIC_SIMILARITY"
    gemini_embedding_max_tokens: int = 7800
    gemini_chunking_model: str = "gemini-3.5-flash-lite"
    gemini_timeout_seconds: float = 25.0
    llm_provider: str = ""
    llm_base_url: str = ""
    llm_api_key: str = ""
    llm_model: str = ""
    llm_timeout_seconds: float = 45.0
    similarity_base_floor: float = 0.55
    similarity_top_k: int = 15
    axis_dedup_threshold: float = 0.78
    axis_whole_floor: float = 0.74
    axis_chunk_floor: float = 0.74
    chunk_to_chunk_floor: float = 0.72
    chunk_to_chunk_top_k: int = 8
    max_suggested_edges_per_pair: int = 2
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173,https://aenima.room237.site"
    aenima_access_password: SecretStr = SecretStr("")
    auth_cookie_secure: bool = True

    model_config = SettingsConfigDict(
        env_file=(
            str(Path(__file__).resolve().parents[3] / ".env"),
            str(Path(__file__).resolve().parents[2] / ".env"),
        ),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def bundle_proposals_enabled(self) -> bool:
        return (
            self.llm_provider == "openai_compatible"
            and bool(self.llm_base_url.strip())
            and bool(self.llm_model.strip())
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
