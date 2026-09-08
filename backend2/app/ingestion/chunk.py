"""Recursive character splitting, 1000/200 by default (report section 3.3.2) —
overlap keeps a formula or claim from being sheared across two chunks."""

from __future__ import annotations

from langchain_core.documents import Document
from langchain_text_splitters import RecursiveCharacterTextSplitter

from app.config import settings


def chunk_text(text: str, paper_id: str, paper_title: str) -> list[Document]:
    splitter = RecursiveCharacterTextSplitter(
        chunk_size=settings.chunk_size,
        chunk_overlap=settings.chunk_overlap,
        separators=["\n\n", "\n", ". ", " ", ""],
    )
    chunks = splitter.split_text(text)
    return [
        Document(
            page_content=chunk,
            metadata={"paper_id": paper_id, "paper_title": paper_title, "chunk_index": i},
        )
        for i, chunk in enumerate(chunks)
    ]
