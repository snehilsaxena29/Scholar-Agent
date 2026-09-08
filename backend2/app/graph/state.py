"""Shared state object passed between all four agents. This is the 'Project Memory'
the report describes in 2.4.3 — every node reads from and writes back into this dict."""

from __future__ import annotations

from typing import Annotated, TypedDict
import operator


class RetrievedChunk(TypedDict):
    text: str
    paper_id: str
    paper_title: str


class ResearchState(TypedDict):
    query: str
    max_results: int

    # Librarian output
    papers: list[dict]
    retrieved_chunks: list[RetrievedChunk]

    # Skeptic output
    critique_log: list[str]

    # Synthesizer output
    draft: str

    # Supervisor output / control flow
    verified: bool
    correction_notes: list[str]
    iteration: int

    # Per-sentence links back to the source chunk that supports them (explainable RAG).
    # Produced once at the end of the run, after the draft has settled.
    evidence: list[dict]

    # Appended to by every node — this is what the frontend streams to the user.
    logs: Annotated[list[str], operator.add]
