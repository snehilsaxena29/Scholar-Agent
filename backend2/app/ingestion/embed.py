"""Local embedding model — CPU-friendly, no API key, no per-call cost.
bge-base outperforms the report's mpnet on most retrieval benchmarks at a similar size."""

from __future__ import annotations

from functools import lru_cache

from langchain_huggingface import HuggingFaceEmbeddings

from app.config import settings


@lru_cache(maxsize=2)
def get_embeddings() -> HuggingFaceEmbeddings:
    # Cached: loading the model is the slow part, do it once per process.
    # Model choice (and the speed/quality trade-off behind it) lives in config.py.
    return HuggingFaceEmbeddings(
        model_name=settings.embedding_model,
        encode_kwargs={"batch_size": 32},
    )
