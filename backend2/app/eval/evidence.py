"""Explainable RAG — link each sentence of the final review back to the source chunk
that best supports it (deck slide 13: "shows the exact snippet of the source paper that
informed each sentence").

Uses embedding similarity rather than another LLM pass. Two reasons: it costs no tokens
(the Groq daily quota is already the binding constraint — see PROBLEMS_FACED.md problem
4), and it reuses the same representation retrieval itself uses, so the evidence shown is
the evidence the system actually reasoned over rather than a post-hoc rationalisation.

The trade-off is that this shows *semantic* support, not proof of entailment — a sentence
can resemble a chunk without being entailed by it. That distinction is exactly the
Supervisor's job, which runs separately; this feature explains, it does not verify.
"""

from __future__ import annotations

import re

import numpy as np

from app.graph.state import RetrievedChunk
from app.ingestion.embed import get_embeddings

# Sentences below this cosine similarity to their best chunk are reported without
# evidence rather than paired with something irrelevant — an unhelpful citation is worse
# than an honest "no clear source".
_MIN_SIMILARITY = 0.55

# Markdown structure and very short fragments carry no claims worth sourcing.
_SKIP_LINE = re.compile(r"^\s*(#{1,6}\s|[-*+]\s*$|\|)")
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z(])")


def _sentences(draft: str) -> list[str]:
    out: list[str] = []
    for block in draft.split("\n"):
        line = block.strip()
        if not line or _SKIP_LINE.match(line):
            continue
        line = re.sub(r"^[-*+]\s+", "", line)  # strip list markers, keep the content
        for sentence in _SENTENCE_SPLIT.split(line):
            s = sentence.strip()
            if len(s) < 40:  # labels and stubs aren't claims
                continue
            # Section titles the Synthesizer writes as plain text rather than markdown
            # headings ("Static vs. Dynamic Retrieval Approaches") reach here looking like
            # sentences. A claim ends in terminal punctuation; a heading does not.
            if not s.endswith((".", "!", "?", '."', ".'", ".)")):
                continue
            out.append(s)
    return out


def link_evidence(draft: str, chunks: list[RetrievedChunk]) -> list[dict]:
    """For each substantive sentence, the best-matching source chunk (or none)."""
    if not draft or not chunks:
        return []

    sentences = _sentences(draft)
    if not sentences:
        return []

    embeddings = get_embeddings()
    chunk_texts = [c["text"] for c in chunks]

    chunk_vecs = np.asarray(embeddings.embed_documents(chunk_texts), dtype=np.float32)
    sent_vecs = np.asarray(embeddings.embed_documents(sentences), dtype=np.float32)

    # Cosine similarity, the same measure the Librarian retrieves with (report 2.4.2).
    chunk_vecs /= np.linalg.norm(chunk_vecs, axis=1, keepdims=True) + 1e-9
    sent_vecs /= np.linalg.norm(sent_vecs, axis=1, keepdims=True) + 1e-9
    sims = sent_vecs @ chunk_vecs.T

    results: list[dict] = []
    for i, sentence in enumerate(sentences):
        best = int(np.argmax(sims[i]))
        score = float(sims[i][best])
        if score < _MIN_SIMILARITY:
            results.append({"sentence": sentence, "score": round(score, 3), "source": None})
            continue
        chunk = chunks[best]
        results.append(
            {
                "sentence": sentence,
                "score": round(score, 3),
                "source": {
                    "paper_id": chunk.get("paper_id", ""),
                    "paper_title": chunk.get("paper_title", ""),
                    "snippet": _snippet(chunk["text"]),
                },
            }
        )
    return results


def _snippet(text: str, limit: int = 420) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit].rsplit(" ", 1)[0] + "…"
