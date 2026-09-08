# 08 — Engineering Decisions

Every non-obvious choice, with the reasoning. Interviewers care far more about *why* than
*what* — this chapter is the highest-value-per-word in the set.

---

## Architecture decisions

### Why LangGraph and not a LangChain chain / plain function calls?

Because the pipeline **has a cycle**. `Supervisor → Synthesizer → Supervisor` is a loop
whose exit condition depends on runtime state (`verified`, `iteration`). A LangChain
sequential chain is a DAG — it can't express that. Writing it by hand as a Python `while`
loop is possible, but you would then rebuild, worse, what LangGraph gives you free:

- **typed shared state with merge semantics** (including the `operator.add` reducer that
  makes `logs` append rather than overwrite);
- **`astream(stream_mode="updates")`**, which is what makes the per-agent SSE trace a
  five-line handler instead of manual instrumentation at every call site;
- **conditional edges** as declarative routing, so the control flow is readable in one
  place (`build.py`) instead of scattered through function bodies.

### Why four agents instead of one well-prompted call?

One model doing all four jobs has to hold four conflicting objectives simultaneously —
*be critical* and *be readable* and *be creative* and *be strict*. Concretely:

- **Different temperatures.** The Synthesizer needs 0.7 for narrative flow; the Supervisor
  needs 0.2 to be deterministic. A single call can only have one temperature.
- **Different models.** The 8B model is fine at extraction and comparison; only the
  Synthesizer needs 70B. A single call pays 70B prices for everything.
- **Self-checking doesn't work.** A model asked to critique its own output in the same
  context is anchored on it. The Supervisor sees the draft and the sources — *not* the
  Synthesizer's reasoning — which is what makes the check independent.
- **Inspectability.** Four agents means four separately auditable outputs
  (`critique_log`, `draft`, `correction_notes`, `evidence`), which is what the UI surfaces.

### Why is the Librarian not an LLM agent?

Deliberate. Retrieval is a mechanical operation — search, download, parse, chunk, embed,
cosine-search. Adding an LLM there would introduce a hallucination surface into the
component whose entire job is to be the **ground truth everything else is checked
against**. If the Librarian could invent a paper, the Supervisor's verdict would be
meaningless.

(A future version could add an LLM *query-rewriting* step before the search — but that
would rewrite the query, not the retrieved content, so the ground truth stays clean.)

### Why is the Evidence node inside the graph rather than a post-processing step in `main.py`?

Two reasons:

1. It needs `retrieved_chunks` and the final `draft` together — both live in the graph
   state.
2. Putting it on the `"end"` branch of the conditional edge guarantees it runs **exactly
   once, on the draft that ships**, whether that draft was verified or exhausted its
   retries. A post-processing step in `main.py` would have to be duplicated across
   `/api/research`, `/api/research/stream` and `/api/evaluate`.

---

## Model & LLM decisions

### Why Groq rather than OpenAI / Anthropic / local Ollama?

| Option | Why not |
|---|---|
| **Local Ollama (the report's original choice)** | Most students have no GPU that runs a 70B model at usable speed. Groq's free tier is fast enough to *be* the product experience, not just a testing accelerant. |
| **OpenAI / Anthropic** | Both are excellent but neither has a free tier that supports a student project running dozens of multi-call queries. |
| **Groq (chosen)** | Free tier, extremely fast inference (LPU hardware), and open-weight Llama models — so nothing is locked to a proprietary model. |

The abstraction is one function (`get_llm`), so swapping providers is a single-file change.

### Why two different Groq models?

Not primarily cost — **Groq meters quota per model.** Routing the Skeptic and Supervisor
to `llama-3.1-8b-instant` moves two of the three calls per iteration onto a completely
separate daily budget:

| Model | Free-tier requests/day |
|---|---|
| `llama-3.3-70b-versatile` | 1,000 (and 100,000 tokens/day) |
| `llama-3.1-8b-instant` | 14,400, separate bucket |

At ~12k tokens/query the 70B daily cap allowed **~8 complete queries per day**. The split
raised that to **~24**, while leaving prose quality where it actually matters.

**And the risky part was tested, not assumed.** Downgrading the *verifier* was the real
risk in that change, so the Supervisor discrimination test (verbatim / paraphrased /
fabricated) was re-run on 8B before the change was trusted. All three cases still passed,
with correction notes as specific as on 70B.

### Why `lru_cache` on `get_llm`?

Constructing a `ChatGroq` client per call is wasteful — the client holds an HTTP
connection pool. Caching by `(temperature, model)` gives at most a handful of instances
per process. The same pattern is used for `get_embeddings()` (where the win is far
bigger — ~8 s of model loading) and `get_engine()` (~11 s of pool construction).

### Why `timeout=60.0, max_retries=2` on the LLM client?

Honest answer, and a good one: **it was added for the wrong reason and kept for the right
one.** It was introduced while mis-diagnosing a "hang" that turned out to be slow CPU
embedding — so it fixed nothing that was actually broken. It was kept because bounding a
load-bearing external call is correct regardless: without a timeout, one stalled HTTP call
hangs the entire graph run forever.

---

## Retrieval decisions

### Why local embeddings instead of an embedding API?

- **Free**, and embedding is the highest-volume operation (150+ vectors per run).
- **No rate limit** — the Groq quota is already binding; adding embedding calls to a
  metered budget would be self-defeating.
- **One secret to configure** (`GROQ_API_KEY`) for the whole system.
- **Privacy** — document text never leaves the machine during indexing.

The cost is that CPU embedding is the pipeline's dominant latency (~20 s/paper). That is a
known, measured trade-off, not an oversight.

### Why `bge-small` over `bge-base`?

**2.7× faster on CPU** (19.7 s vs 53.4 s for 147 chunks) at 384 dims instead of 768, for a
small retrieval-quality cost. It's an `EMBEDDING_MODEL` env var, so quality can be traded
back without a code change. Both beat the report's original `all-mpnet-base-v2` on
retrieval benchmarks at similar size.

### Why plain PyMuPDF over PyMuPDF4LLM?

**~50× faster (0.6 s vs 30.7 s per paper) for ~94% of the characters.** What's lost is
markdown structure — heading levels, table layout — which matters less than it sounds
here, because the text is chunked and embedded either way, and `strip_non_content()` was
extended to match bare headings as well as markdown ones. Across 25 papers, parsing went
from ~12 minutes to **3.6 s total**. Configurable via `PDF_PARSER`.

### Why a separate collection per query?

Isolation: unrelated searches cannot pollute each other's retrieval, and a run's corpus is
exactly what that run fetched — by construction. The cost is that similar queries re-embed
rather than sharing a corpus. Acceptable for v1 (the report frames the dataset as dynamic
and generated in real time); the v2 fix is one shared collection with per-paper dedup by
arXiv ID and metadata-filtered retrieval.

### Why 0.3 for `CITATION_WEIGHT`?

Below 0.5 on purpose, so **relevance stays dominant**: an influential paper that doesn't
address the question is useless in a literature review. Verified as a live signal rather
than an inert setting — at weight 0.8 a 34-citation paper ranked 7th by relevance enters
the top 3; at 0.3 it correctly does not.

---

## Infrastructure decisions

### Why Supabase for three things at once?

Supabase provides **Postgres + pgvector + Auth in one project**. That means one service to
provision, one connection string, one dashboard. The alternative was Postgres somewhere +
standalone Chroma + a separate auth provider — three services, three sets of credentials,
three failure modes.

### Why pgvector in production but Chroma locally?

Render / Railway / Fly free tiers **wipe local disk on redeploy**, so an on-disk Chroma
store loses its index constantly. Local dev gets Chroma with zero configuration; anything
deployed uses pgvector. One factory, two branches, selected by `VECTOR_BACKEND`.

**Caveat to state honestly:** the pgvector path is the least-exercised part of the system.
All end-to-end testing so far ran with local Chroma. It must be tested before deployment.

### Why `VECTOR_BACKEND` exists as a separate setting

Because `DATABASE_URL` was overloaded. Enabling history required setting it — which
silently moved every embedding insert over the network to a remote Supabase instance in
Tokyo. Two unrelated concerns (where *application data* lives vs where *embeddings* live)
were controlled by one switch. `VECTOR_BACKEND` decouples them; `auto` preserves the old
behaviour so nothing existing breaks.

### Why print-to-PDF instead of a PDF library?

| Option | Rejected because |
|---|---|
| Server-side (WeasyPrint, wkhtmltopdf) | native deps complicate the Docker image; outside the locked stack |
| Client-side (jsPDF, html2pdf) | rasterises or mishandles page breaks on multi-page prose; unselectable text |
| **`window.print()` + `@media print`** | **chosen** — selectable text, live hyperlinks, layout-engine page breaks, **zero dependencies** |

---

## Error-handling philosophy

The codebase applies a consistent rule, stated in `CONVENTIONS.md`:

> **Nice-to-have external calls fail soft. Load-bearing external calls fail loud.**

| Call | Failure mode | Why |
|---|---|---|
| Semantic Scholar enrichment | soft — return, leave `citation_count=None` | it's a *ranking signal*; the run works without it |
| One paper's PDF download | soft — keep the paper with a title-only chunk | the user should see it was found |
| PDF parsing | soft — return `[parse-failed: ...]` sentinel | one corrupt PDF must not kill a 3-paper run |
| Startup warm-up | soft — print and continue | a warm-up failure must never block startup |
| Saving to history (frontend) | soft — set a note | must never cost the user a result they waited minutes for |
| **Missing `GROQ_API_KEY`** | **loud** — `RuntimeError` with the signup URL | nothing works without it; failing early with a fix is kindest |
| **Malformed Supervisor response** | **never raises** — degrades to `verified: false` + raw body | a bad LLM response must not crash the graph, and "not verified" is the safe default |

### The counter-lesson, learned the hard way

A soft-fail `except` is the right shape for tolerable failures — **but it also hides
breaking API changes.** `arxiv` v4 removed `Result.download_pdf()`, and a broad
`except Exception: pdf_path = None` swallowed the resulting `AttributeError`. Every PDF
download silently failed for a whole phase, and "degraded" was indistinguishable from
"broken" from the outside.

> **Lesson:** where a fallback path exists, it needs an occasional *un-silenced* smoke
> test, or you will never notice the primary path died.

---

## Security decisions

| Rule | Implementation | Rationale |
|---|---|---|
| Never hand-roll auth | Supabase Auth client-side; backend only calls `supabase.auth.get_user()` | huge attack surface removed; the v1 scaffold's custom JWT/bcrypt was deliberately abandoned |
| Never trust a token without verifying | no local JWT decoding anywhere | a locally-decoded token proves nothing about revocation |
| CORS is exactly one origin | `allow_origins=[settings.frontend_origin]` | `"*"` is a security regression, not a CORS fix |
| Every history query filters on `user_id` | ownership is in the `WHERE` clause, not a post-fetch check | no window where the wrong row is in memory |
| Another user's session → 404, not 403 | `filter(id == ..., user_id == user.id).first()` → 404 | 403 would confirm the id exists, enabling enumeration |
| Backend secrets never reach the client | only `VITE_SUPABASE_ANON_KEY` is exposed | anon key is public by design; service-role key is not |
| `.env` never committed | gitignored in both apps | — |

---

## Documented drift between docs and code

Two places where the design docs and the implementation have diverged. **Know these — an
examiner who reads both will notice, and being the one to point it out is much better than
being caught by it.**

| Topic | Docs say | Code actually does | Why |
|---|---|---|---|
| **Embedding model** | `CLAUDE.md` and `WORKLOG` specify `BAAI/bge-base-en-v1.5` | `config.py` defaults to **`BAAI/bge-small-en-v1.5`** | Performance work (problem 10) switched it for a 2.7× speedup; `config.py` documents the trade-off inline but `CLAUDE.md` wasn't updated |
| **PDF parser** | `CLAUDE.md` names PyMuPDF4LLM as the parser | `config.py` defaults to **`pdf_parser="fast"`** (plain PyMuPDF) | Same performance work — 50× faster for 94% of the characters. PyMuPDF4LLM remains available via `PDF_PARSER=markdown` |

Both are env-var switchable, so the documented behaviour is one setting away — but the
*default* differs from the spec.

A third, smaller one worth knowing: `MAX_SUPERVISOR_RETRIES = 2` reads like "2 retries" but
the routing check (`iteration >= max_supervisor_retries`, where `iteration` counts drafts)
means **2 total drafts, i.e. 1 retry.** See
[03 — The Four Agents](03-the-four-agents.md#trace-the-retry-counter-precisely--you-will-be-asked).
