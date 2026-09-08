"""Source acquisition: arXiv for full text, Semantic Scholar for impact metrics.

Papers are looked up in Semantic Scholar **by arXiv ID**, not by title search. The
earlier title-matching approach could never work: the two services rank differently, so
a separate Semantic Scholar search returns a different set of papers, and measured title
overlap with the arXiv results was zero. The batch endpoint resolves arXiv IDs exactly,
in a single request for the whole candidate set.
"""

from __future__ import annotations

import math
import tempfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import arxiv
import httpx

from app.config import settings

SEMANTIC_SCHOLAR_BATCH_URL = "https://api.semanticscholar.org/graph/v1/paper/batch"


@dataclass
class PaperRecord:
    id: str
    title: str
    authors: list[str]
    url: str
    pdf_path: str | None = None
    source: str = "arxiv"
    citation_count: int | None = None
    influential_citation_count: int | None = None
    year: int | None = None
    venue: str | None = None
    relevance_rank: int = 0
    score: float = 0.0
    chunks: list[str] = field(default_factory=list)


def _download_pdf(url: str, dest: Path) -> bool:
    """arxiv>=4 dropped Result.download_pdf() — it only exposes `pdf_url` now, so we
    fetch it ourselves. Returns False (non-fatal) on any failure."""
    try:
        with httpx.stream("GET", url, follow_redirects=True, timeout=30.0) as resp:
            resp.raise_for_status()
            with open(dest, "wb") as f:
                for chunk in resp.iter_bytes():
                    f.write(chunk)
        return True
    except httpx.HTTPError:
        return False


def search_arxiv(query: str, max_results: int) -> list[PaperRecord]:
    """Metadata only — no PDFs yet, so ranking can discard candidates before the
    expensive download/parse/embed work begins."""
    client = arxiv.Client()
    search = arxiv.Search(
        query=query, max_results=max_results, sort_by=arxiv.SortCriterion.Relevance
    )
    records: list[PaperRecord] = []
    for rank, result in enumerate(client.results(search)):
        records.append(
            PaperRecord(
                id=result.get_short_id().replace("/", "_"),
                title=result.title,
                authors=[a.name for a in result.authors],
                url=result.entry_id,
                relevance_rank=rank,
                year=result.published.year if result.published else None,
            )
        )
    return records


def enrich_with_citations(papers: list[PaperRecord]) -> None:
    """Attach Semantic Scholar impact metrics in place. Best-effort: the public endpoint
    is aggressively rate-limited (429s are routine without a key), and impact data is a
    ranking signal rather than a requirement, so failure leaves the papers untouched."""
    if not papers:
        return

    # Strip the arXiv version suffix ("2506.06962v3" -> "2506.06962"); the API rejects it.
    ids = [f"arXiv:{p.id.split('v')[0]}" for p in papers]
    headers = {}
    if settings.semantic_scholar_api_key:
        headers["x-api-key"] = settings.semantic_scholar_api_key

    try:
        resp = httpx.post(
            SEMANTIC_SCHOLAR_BATCH_URL,
            params={"fields": "title,citationCount,influentialCitationCount,year,venue"},
            json={"ids": ids},
            headers=headers,
            timeout=30.0,
        )
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError):
        return

    if not isinstance(data, list):
        return

    # The response is positional and may contain nulls for papers Semantic Scholar
    # doesn't know about — a very new preprint, typically.
    for paper, item in zip(papers, data):
        if not item:
            continue
        paper.citation_count = item.get("citationCount")
        paper.influential_citation_count = item.get("influentialCitationCount")
        paper.year = item.get("year") or paper.year
        paper.venue = item.get("venue") or None


def _impact_score(paper: PaperRecord) -> float:
    """Citations per year, log-compressed into roughly 0-1.

    Per *year* rather than raw count, because raw counts systematically favour older
    work: a 2017 paper has had eight years to accumulate citations that a 2025 preprint
    on the same topic cannot have. Log compression because citation counts are heavily
    skewed — without it a single canonical paper (Attention Is All You Need, ~188k
    citations) would dominate every ranking it appeared in.
    """
    if not paper.citation_count:
        return 0.0
    current_year = datetime.now(timezone.utc).year
    age = max(1, current_year - (paper.year or current_year) + 1)
    per_year = paper.citation_count / age
    return min(1.0, math.log1p(per_year) / math.log1p(100))


def rank_papers(papers: list[PaperRecord]) -> list[PaperRecord]:
    """Blend arXiv's semantic relevance with Semantic Scholar's impact signal.

    Relevance alone ignores quality; impact alone would return famous but off-topic
    work. `CITATION_WEIGHT` controls the balance and defaults to 0.3 — relevance stays
    dominant, since an influential paper that doesn't address the question is useless
    for a literature review.
    """
    if not papers:
        return papers

    n = len(papers)
    weight = max(0.0, min(1.0, settings.citation_weight))
    for paper in papers:
        relevance = 1.0 - (paper.relevance_rank / max(1, n - 1)) if n > 1 else 1.0
        paper.score = (1 - weight) * relevance + weight * _impact_score(paper)

    return sorted(papers, key=lambda p: p.score, reverse=True)


def gather_papers(query: str, max_results: int = 10) -> list[PaperRecord]:
    """Search, rank by relevance + impact, then download only the winners.

    Deliberately over-fetches candidates and discards the losers *before* downloading, so
    ranking costs one metadata request rather than the parse/embed work that dominates
    runtime.
    """
    candidates = search_arxiv(query, max_results * settings.candidate_multiplier)
    enrich_with_citations(candidates)
    chosen = rank_papers(candidates)[:max_results]

    tmp_dir = Path(tempfile.gettempdir()) / "scholar-agent-pdfs"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    client = arxiv.Client()
    for paper in chosen:
        pdf_path = tmp_dir / f"{paper.id}.pdf"
        if pdf_path.exists() and pdf_path.stat().st_size > 0:
            paper.pdf_path = str(pdf_path)  # already fetched by an earlier run
            continue
        try:
            result = next(client.results(arxiv.Search(id_list=[paper.id])))
        except Exception:
            continue
        if result.pdf_url and _download_pdf(result.pdf_url, pdf_path):
            paper.pdf_path = str(pdf_path)

    return chosen
