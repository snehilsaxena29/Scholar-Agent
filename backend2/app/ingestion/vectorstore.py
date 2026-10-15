"""Vector store factory with two backends behind one interface:

- DATABASE_URL set  -> PGVector (Supabase/Postgres). Use this for anything deployed —
  Render/Railway/Fly free tiers wipe local disk on redeploy, so an on-disk store loses
  its index constantly.
- DATABASE_URL unset -> local Chroma persisted to ./data/chroma. Zero setup for local dev.

Each research query gets its own collection (keyed by a slug of the query) so unrelated
searches don't pollute each other's retrieval.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

from langchain_core.vectorstores import VectorStore

from app.config import settings
from app.ingestion.embed import get_embeddings

# Overridable because the container runs as a non-root user with only $HOME writable —
# the repo-relative default is correct for local development but not inside an image.
CHROMA_DIR = Path(
    os.environ.get("CHROMA_DIR")
    or Path(__file__).resolve().parent.parent.parent / "data" / "chroma"
)


def _slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return (slug or "query")[:60]


def _use_pgvector() -> bool:
    backend = settings.vector_backend.lower()
    if backend == "pgvector":
        return True
    if backend == "chroma":
        return False
    return bool(settings.database_url)  # "auto"


def get_vectorstore(collection_key: str) -> VectorStore:
    embeddings = get_embeddings()
    collection_name = f"scholar_{_slugify(collection_key)}"

    if _use_pgvector():
        from langchain_postgres import PGVector

        return PGVector(
            embeddings=embeddings,
            collection_name=collection_name,
            connection=settings.database_url_psycopg,
            use_jsonb=True,
        )

    from langchain_chroma import Chroma

    CHROMA_DIR.mkdir(parents=True, exist_ok=True)
    return Chroma(
        collection_name=collection_name,
        embedding_function=embeddings,
        persist_directory=str(CHROMA_DIR),
    )
