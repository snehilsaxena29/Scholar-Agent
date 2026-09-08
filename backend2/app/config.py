"""Central settings object. Everything configurable lives here so nodes/services
never read `os.environ` directly — makes it obvious what the app depends on."""

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # LLM
    groq_api_key: str = ""
    # The Synthesizer writes the user-facing prose and keeps the large model.
    groq_model: str = "llama-3.3-70b-versatile"
    # The Skeptic extracts stated limitations and the Supervisor checks claims against
    # supplied text — extraction and comparison, not generation. A smaller model handles
    # both, and Groq meters quota per model, so this also moves two of the three calls
    # per iteration off the 70B daily budget. See .agent/PROBLEMS_FACED.md problem 4.
    groq_model_fast: str = "llama-3.1-8b-instant"

    # Data sources
    semantic_scholar_api_key: str = ""

    # Postgres connection, used for both app data (research_sessions) and — by default —
    # the vector store.
    database_url: str = ""

    # Which vector backend to use: "auto" (pgvector when DATABASE_URL is set, else local
    # Chroma), or force "chroma" / "pgvector".
    #
    # Exists because the two concerns are otherwise coupled: enabling history requires
    # DATABASE_URL, which would also push every embedding insert over the network to a
    # remote Supabase instance. A run indexes 150+ chunks, so local Chroma is markedly
    # faster for development while history still persists to Postgres.
    vector_backend: str = "auto"

    # Auth
    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""

    # Embedding model. bge-small is ~2.7x faster than bge-base on CPU (19.7s vs 53.4s for
    # 147 chunks) at 384 dims instead of 768, for a small retrieval-quality cost. Set to
    # "BAAI/bge-base-en-v1.5" to trade speed back for quality.
    embedding_model: str = "BAAI/bge-small-en-v1.5"

    # PDF text extraction: "fast" (plain PyMuPDF, ~0.6s/paper) or "markdown"
    # (PyMuPDF4LLM, ~30s/paper but preserves markdown headings and table structure).
    # See app/ingestion/parse.py — section stripping handles both.
    pdf_parser: str = "fast"

    # Paper ranking (report 3.3.1 — Semantic Scholar metrics used to rank importance).
    # How much citation impact counts against arXiv's relevance ordering, 0.0-1.0.
    # Kept below 0.5 on purpose: an influential paper that doesn't address the question is
    # useless in a literature review, so relevance must stay dominant.
    citation_weight: float = 0.3
    # Candidates fetched per requested paper, so ranking has something to choose between.
    # Costs one extra metadata request, not extra downloads — losers are discarded before
    # the expensive parse/embed stage.
    candidate_multiplier: int = 3

    # Retrieval tuning (defaults match the project report)
    retrieval_top_k: int = 15
    chunk_size: int = 1000
    chunk_overlap: int = 200
    max_supervisor_retries: int = 2

    # CORS
    frontend_origin: str = "http://localhost:5173"

    @property
    def database_url_psycopg(self) -> str:
        """SQLAlchemy/langchain-postgres need the driver dialect in the scheme.
        We only install psycopg (v3), not psycopg2 — so a plain `postgresql://` or
        `postgres://` string (e.g. pasted straight from the Supabase dashboard) has to
        be rewritten to `postgresql+psycopg://` or SQLAlchemy defaults to psycopg2 and
        errors with "no module named psycopg2"."""
        url = self.database_url
        if url.startswith("postgresql+"):
            return url
        if url.startswith("postgresql://"):
            return url.replace("postgresql://", "postgresql+psycopg://", 1)
        if url.startswith("postgres://"):
            return url.replace("postgres://", "postgresql+psycopg://", 1)
        return url


settings = Settings()
