"""Agent A: The Librarian — gatekeeper + retriever (report 2.3.1, 3.4.1).

Fetches candidate papers, parses + chunks + embeds them, then retrieves the
top-K (default 15) chunks most relevant to the query via cosine similarity.
"""

from __future__ import annotations

from app.config import settings
from app.graph.state import ResearchState
from app.ingestion.chunk import chunk_text
from app.ingestion.fetch import gather_papers
from app.ingestion.parse import parse_pdf_to_text
from app.ingestion.vectorstore import get_vectorstore


def librarian_node(state: ResearchState) -> dict:
    query = state["query"]
    max_results = state.get("max_results", 10)

    papers = gather_papers(query, max_results=max_results)

    docs = []
    paper_summaries = []
    for paper in papers:
        text = parse_pdf_to_text(paper.pdf_path) if paper.pdf_path else paper.title
        docs.extend(chunk_text(text, paper_id=paper.id, paper_title=paper.title))
        paper_summaries.append(
            {
                "id": paper.id,
                "title": paper.title,
                "authors": paper.authors,
                "url": paper.url,
                "citation_count": paper.citation_count,
                "influential_citation_count": paper.influential_citation_count,
                "year": paper.year,
                "venue": paper.venue,
                "score": round(paper.score, 3),
            }
        )

    # Each research run re-fetches its own corpus fresh (report 3.3: the "dataset" is
    # dynamic, generated in real-time per query) — so the collection for this exact
    # query text is reset before ingesting. Without this, re-running the same query
    # (e.g. with a different max_results, or just twice) accumulates chunks from
    # earlier calls into the same collection, and the Synthesizer can end up citing a
    # paper that isn't in *this* call's `papers` list — a real bug caught in Phase 1
    # end-to-end testing, see WORKLOG.
    store = get_vectorstore(collection_key=query)
    if docs:
        try:
            store.delete_collection()
        except Exception:
            pass  # collection didn't exist yet — nothing to clear
        store = get_vectorstore(collection_key=query)
        store.add_documents(docs)

    top_k = settings.retrieval_top_k
    results = store.similarity_search(query, k=top_k) if docs else []

    retrieved_chunks = [
        {
            "text": d.page_content,
            "paper_id": d.metadata.get("paper_id", ""),
            "paper_title": d.metadata.get("paper_title", ""),
        }
        for d in results
    ]

    return {
        "papers": paper_summaries,
        "retrieved_chunks": retrieved_chunks,
        "logs": [f"Librarian: fetched {len(papers)} papers, retrieved {len(retrieved_chunks)} chunks"],
    }
