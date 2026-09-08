# 04 — Ingestion & Retrieval Pipeline

Everything in `backend2/app/ingestion/`. This layer is what makes the Supervisor's verdict
mean anything: it defines the "source of truth" the whole system is checked against.

```
gather_papers()  →  parse_pdf_to_text()  →  chunk_text()  →  add_documents()  →  similarity_search()
   fetch.py            parse.py              chunk.py         vectorstore.py      vectorstore.py
                                                              + embed.py
```

---

## 1. `fetch.py` — source acquisition and ranking

### Two sources, two jobs

| Source | Provides | Required? |
|---|---|---|
| **arXiv** | full text (PDFs), titles, authors, relevance ordering | yes |
| **Semantic Scholar** | citation counts, influential citations, year, venue | no — best-effort |

Semantic Scholar has no full text; arXiv has no impact metrics. Using both gives
"relevant **and** important" instead of just "relevant".

### The over-fetch-then-rank strategy

```python
def gather_papers(query, max_results=10):
    candidates = search_arxiv(query, max_results * settings.candidate_multiplier)  # 3×
    enrich_with_citations(candidates)          # one batch API call
    chosen = rank_papers(candidates)[:max_results]
    # ...only NOW download the PDFs of the winners
```

Ranking runs on **metadata only, before any download**. Over-fetching 3× therefore costs
one extra API call, not 3× the parse/embed work — and parse/embed is what dominates
runtime. Losers are discarded before the expensive stage. This is the single best
"how did you think about cost?" example in the codebase.

### Semantic Scholar lookup — by arXiv ID, not by title

```python
ids = [f"arXiv:{p.id.split('v')[0]}" for p in papers]     # strip the version suffix
httpx.post(SEMANTIC_SCHOLAR_BATCH_URL, json={"ids": ids}, ...)
```

The original implementation ran a *separate* Semantic Scholar keyword search and matched
results to arXiv papers by title. **That could never have worked** — the two services rank
differently, so they return different papers. Measured title overlap on a real query was
**zero**. The batch endpoint keyed by arXiv ID resolves exactly, for the whole candidate
set, in one request.

Two smaller details:

- The version suffix must be stripped (`2506.06962v3` → `2506.06962`) or the API rejects
  the ID.
- The response is **positional** and may contain `null`s for papers Semantic Scholar
  doesn't know about (typically very new preprints), so it's zipped positionally with
  null-guarding.

The whole call is wrapped in `except (httpx.HTTPError, ValueError): return` — impact data
is a *ranking signal*, not a requirement, and the public endpoint 429s routinely without
an API key. Failure leaves papers untouched with `citation_count=None`.

### The ranking formula

```python
relevance = 1.0 - (paper.relevance_rank / (n - 1))          # 1.0 for arXiv's top hit → 0.0 for last
score     = (1 - w) * relevance + w * impact_score(paper)   # w = CITATION_WEIGHT = 0.3
```

with

```python
def _impact_score(paper):
    age      = max(1, current_year - paper.year + 1)
    per_year = paper.citation_count / age
    return min(1.0, math.log1p(per_year) / math.log1p(100))
```

**Three decisions to defend:**

| Decision | Why |
|---|---|
| **Citations per *year*, not raw count** | A 2017 paper has had eight years to accumulate citations a 2025 preprint cannot have. Raw counts would systematically bury recent work — the opposite of what a literature review needs. |
| **Log compression** | Citation counts are heavily skewed. Uncompressed, one canonical paper (*Attention Is All You Need*, ~188k citations) would dominate every ranking it appeared in. `log1p(x)/log1p(100)` maps ~100 citations/year to 1.0 and compresses the tail. |
| **`CITATION_WEIGHT = 0.3`, deliberately < 0.5** | Relevance must stay dominant. An influential paper that doesn't address the question is *useless* in a literature review. |

**The weight was verified to be live rather than inert**: at weight 0.8, a 34-citation
paper ranked 7th by relevance enters the top 3; at 0.3 it correctly does not. That is the
right way to test a tuning parameter — show it changes behaviour in the expected direction
at an extreme, then show the chosen value doesn't.

### PDF download

`arxiv` v4 **removed** `Result.download_pdf()`; it now only exposes `pdf_url`. So the
download is done directly:

```python
with httpx.stream("GET", url, follow_redirects=True, timeout=30.0) as resp:
    resp.raise_for_status()
    with open(dest, "wb") as f:
        for chunk in resp.iter_bytes():
            f.write(chunk)
```

Streamed rather than loaded into memory, and PDFs are cached in
`<tmp>/scholar-agent-pdfs/` so a repeated query doesn't re-download.

---

## 2. `parse.py` — PDF → text, plus layout analysis

### Two extraction modes

| Mode | Library | Speed | Output |
|---|---|---|---|
| `fast` **(default)** | plain PyMuPDF | ~0.6 s/paper | plain text |
| `markdown` | PyMuPDF4LLM | ~30 s/paper | markdown with headings, table structure |

`PDF_PARSER=fast` is the default because the markdown path is **~50× slower for ~94% of
the characters**. What's lost is markdown structure — which matters less than it sounds:
the text is chunked and embedded either way, and section stripping was extended to match
bare headings as well as markdown ones. Across 25 papers, parsing went from roughly twelve
minutes to **3.6 s total**.

Both are configurable, so quality can be traded back for speed with an env var rather than
a code change.

### `strip_non_content()` — the most important function in the ingestion layer

This implements the report's §3.3.2 "Layout Analysis" step, and it exists because of the
project's worst bug.

**The problem it solves:** the Librarian indexes the *entire* parsed PDF — including each
paper's own **bibliography**. A reference list is prose-like enough to survive chunking and
score respectably on embedding similarity, so reference-list chunks were being retrieved
into the top-15 context. The Synthesizer, seeing plausible paper titles in its context,
naturally cited them — and the Supervisor then correctly refused to verify claims
attributed to papers that were never actually retrieved or read. **Every run failed
verification.**

**Four rules, each position-guarded:**

| # | Rule | Guard |
|---|---|---|
| 1 | **Tail truncation** — cut at the earliest `References` / `Bibliography` / `Works Cited` / `Acknowledgments` heading | must occur at ≥ 40% of document length, so "see references" in prose can't decapitate the paper. Real bibliographies were measured to start at 72–96%. |
| 2 | **Front-matter removal** — drop the author/affiliation block before `Abstract`/`Introduction`, **keeping the title line** (still needed for citation) | only if the marker sits within the first 25% |
| 3 | **Scattered bibliography entries** — remove list-form entries like `- [7] Yuan W, Liu P. Can we automate scientific reviewing?. 2022.` anywhere in the text | requires the `[n]` form, ≥ 30 chars, **and** a year/DOI/arXiv/URL — so ordinary prose citing "[7]" mid-sentence is untouched |
| 4 | **Page-number lines** — remove stray standalone numbers left between pages | must be alone on a line |

**Why rule 3 was needed at all** (a great detail to volunteer): in **two-column PDFs,
PyMuPDF interleaves the columns**, so reference entries can land *earlier* in the linear
text stream than the `REFERENCES` heading itself. Tail truncation alone cannot catch them.
That was found by investigating a single outlier paper that resisted rule 1.

**The safety guard:**

```python
if len(text) < 500 or len(text) < 0.30 * length:
    return original    # a heuristic misfired — better to keep noise than lose content
```

If stripping would leave under 500 characters or under 30% of the original, the original
is returned unchanged. Losing some boilerplate is worth far less than accidentally
discarding a paper's findings. **Every heuristic in this file is conservative by design,
and there is an explicit escape hatch.** That framing — "I built a heuristic and then
built a guard against my own heuristic" — is exactly what an interviewer wants to hear.

### Measured impact (8 real arXiv papers)

| Paper | Chars before → after | Chunks | Bibliography entries left |
|---|---|---|---|
| 1802.09426 | 17,685 → 15,418 | 23 → 21 | 8 → **0** |
| 2201.00978 | 28,153 → 20,293 | 43 → 31 | 42 → **1** |
| 2306.14753 | 124,622 → 98,958 | 179 → 147 | 123 → **0** |
| 2411.18583 | 26,416 → 24,446 | 36 → 34 | 13 → **3** |
| 2504.13684 | 27,280 → 18,742 | 40 → 27 | 20 → **0** |
| 2504.17204 | 18,566 → 14,003 | 26 → 20 | 12 → **0** |
| 2506.06962 | 74,317 → 34,661 | 111 → 56 | 49 → **0** |
| 2601.05264 | 162,984 → 121,212 | 220 → 167 | 235 → **0** |

**522 → 4 bibliography entries corpus-wide (99.2% removed).** Total chunks fell ~25%,
which is a free secondary win: less CPU embedding time *and* fewer tokens per agent call.

### Error handling

```python
except Exception as exc:      # corrupt download, scanned image-only PDF, etc.
    return f"[parse-failed: {exc}]"
```

A single unparseable PDF returns a sentinel string rather than crashing the run. The paper
still appears in `papers`; it just contributes nothing useful to retrieval.

---

## 3. `chunk.py` — splitting

```python
RecursiveCharacterTextSplitter(
    chunk_size=1000,
    chunk_overlap=200,
    separators=["\n\n", "\n", ". ", " ", ""],
)
```

**Why *recursive*?** It tries the separators in order, preferring paragraph breaks, then
line breaks, then sentence boundaries, then words, and only splits mid-word as a last
resort. A naïve fixed-window splitter would routinely cut sentences in half.

**Why 1000/200?** These match the project report's specification and are a standard
starting point:

- 1000 characters ≈ 150–250 tokens — large enough to hold a complete argument, small
  enough that 15 of them fit comfortably in context alongside a prompt.
- 200-character (20%) overlap prevents a claim or formula that straddles a boundary from
  being sheared in half and lost from both chunks.

Each chunk carries metadata `{paper_id, paper_title, chunk_index}` — `paper_title` is what
lets every downstream prompt label its context as `[Paper Title]: text…`, which in turn is
what lets the Synthesizer cite inline and the Supervisor check attribution.

**These are locked values.** `CLAUDE.md` classifies changing them as a product decision
requiring sign-off, not a tuning knob.

---

## 4. `embed.py` — local embeddings

```python
@lru_cache(maxsize=2)
def get_embeddings():
    return HuggingFaceEmbeddings(
        model_name=settings.embedding_model,      # BAAI/bge-small-en-v1.5
        encode_kwargs={"batch_size": 32},
    )
```

**Default model: `BAAI/bge-small-en-v1.5`** (384 dimensions).

| Model | Dims | Time for 147 chunks (CPU) |
|---|---|---|
| `BAAI/bge-base-en-v1.5` | 768 | 53.4 s |
| `BAAI/bge-small-en-v1.5` **(default)** | 384 | **19.7 s** |

2.7× faster for a small retrieval-quality cost, swappable via `EMBEDDING_MODEL`.

**Why local embeddings at all?**

- **Free** — no per-call cost, and embedding is the highest-volume operation (150+ vectors
  per run).
- **No rate limit** — the Groq quota is already the binding constraint; adding embedding
  calls to it would be self-defeating.
- **No API key** — the project runs end-to-end with a single secret (`GROQ_API_KEY`).
- **Privacy** — document text never leaves the machine during indexing.

**The trade-off, stated honestly:** CPU embedding is the pipeline's dominant cost
(~20 s/paper). The obvious fix is a GPU or a hosted embedding API. That is the top item on
the "what would you do next" list.

`lru_cache` matters: loading the model takes ~8 s, so it is done **once per process**. A
startup warm-up in `main.py` pays that cost at boot rather than on the first user request.

---

## 5. `vectorstore.py` — two backends, one interface

```python
def get_vectorstore(collection_key: str) -> VectorStore:
    collection_name = f"scholar_{_slugify(collection_key)}"
    if _use_pgvector():
        return PGVector(embeddings=..., collection_name=..., connection=..., use_jsonb=True)
    return Chroma(collection_name=..., embedding_function=..., persist_directory=CHROMA_DIR)
```

### Backend selection — `VECTOR_BACKEND`

| Value | Behaviour |
|---|---|
| `auto` **(default)** | pgvector when `DATABASE_URL` is set, else local Chroma |
| `chroma` | force local on-disk Chroma |
| `pgvector` | force Postgres |

**Why this setting exists** is itself an interview-worthy story. Originally the backend was
chosen purely from whether `DATABASE_URL` was set — which conflated two unrelated concerns:
*where application data lives* and *where embeddings live*. Enabling history (which
requires `DATABASE_URL`) silently pushed every embedding insert over the network to a
remote Supabase instance in Tokyo. A run indexes 150+ chunks, so that was dramatically
slower. `VECTOR_BACKEND` decouples them: development can keep vectors local while history
still persists to Postgres. `auto` preserves the old behaviour so no existing config
breaks.

### Why pgvector for production

Render / Railway / Fly free tiers **wipe local disk on redeploy**, so an on-disk Chroma
store loses its index constantly. Folding vectors into the same Postgres already used for
auth and history also removes a whole service to provision. Local Chroma stays as the
zero-config dev fallback.

### One collection per query

```python
collection_name = f"scholar_{_slugify(query)}"      # slug truncated to 60 chars
```

**Pro:** unrelated searches cannot pollute each other's retrieval. The corpus for a run is
exactly what that run fetched.

**Con (acknowledge this):** repeated similar queries re-embed from scratch rather than
sharing a corpus. It's a v1 simplification, consistent with the report's framing of the
dataset as "dynamic, generated in real-time", and acceptable until re-embedding cost
becomes a real problem. The natural v2 is a single shared collection with per-paper
deduplication by arXiv ID and metadata-filtered retrieval.

---

## Retrieval

```python
results = store.similarity_search(query, k=settings.retrieval_top_k)   # k = 15
```

Plain **cosine similarity** between the query embedding and every chunk embedding, top-15
returned. No re-ranker, no MMR, no hybrid BM25.

**Why top-K = 15?** It matches the report and balances two pressures: enough context for a
genuine synthesis across papers, but 15 × ~1000 chars ≈ 12k tokens — which is already at
Groq's free-tier per-minute ceiling when fed to three agents.

### The known interaction between K and corpus size — be ready for this

With `max_results = 3` and `top_k = 15`, you are selecting 15 chunks from roughly
150–500 candidates. That is genuine selection. But early testing ran with **1 paper** and
`top_k = 15`, which means selecting 15 chunks from one paper's ~179 — that doesn't
*select* the best material, it scrapes the bottom of a single document, pulling in title
pages, affiliations and references.

The report's design assumes a corpus of 20–30 papers (§1.4.3). The frontend currently
defaults to **3** (`DEFAULT_MAX_RESULTS` in `frontend2/src/lib/api.js`) purely because CPU
embedding costs ~20 s per paper — 10 papers would mean a 3–4 minute wait. **This is a
known, documented compromise, not an oversight**, and it should be raised once embedding is
faster rather than left as the final answer.

If asked "what's the weakest part of your retrieval?", this is the honest answer.
