# WORKLOG — Scholar-Agent

Dated log of judgment calls made outside what `SPEC.md` / `AGENTS.md` / `CONVENTIONS.md`
explicitly answer. Newest entries at the bottom. Keep entries short.

## 2026-08-06 — Initial architecture decisions (pre-Phase-0)

Made while scaffolding `backend2`/`frontend2` from the project report/deck, before any
accounts existed:

1. **Groq as primary LLM, not local Ollama.** The report treats Ollama-local Llama 3 as
   primary and Groq as a testing accelerant. Flipped this: most students don't have a
   GPU that runs a 70B model at usable speed, and Groq's free tier is fast enough to be
   the actual product experience. `get_llm()` only wraps ChatGroq for now — Ollama isn't
   wired in at all. If local/offline inference is needed later, add a second factory
   function rather than branching inside `get_llm`.
2. **pgvector (Supabase) over standalone ChromaDB, with local Chroma as a dev-only
   fallback.** The report specifies ChromaDB as the vector layer. Render/Railway/Fly
   free tiers wipe local disk on redeploy, so an on-disk Chroma store loses its index in
   production. Folding vectors into the same Postgres used for auth/history removes a
   whole service to provision. Local dev still gets Chroma with zero setup
   (`vectorstore.py`'s `DATABASE_URL`-unset branch).
3. **Dropped Marker, kept PyMuPDF4LLM only.** Marker pulls in a torch + OCR pipeline
   that's heavy to deploy for the report's stated goal (better table/formula fidelity).
   Revisit only if PyMuPDF4LLM's output quality turns out to be a real problem in Phase 1.
4. **React/Vite frontend instead of Streamlit/Chainlit.** The deck lists Streamlit/
   Chainlit as the frontend. Those are fast for a prototype but awkward once auth,
   per-user history, and custom UI are needed — and the user wants this actually
   deployed, not just demoed. Went with React + Tailwind + Vercel instead.
5. **Supabase Auth instead of hand-rolled JWT/bcrypt.** The original scaffold
   (`../backend/src/auth.py`) had custom JWT + bcrypt code. Supabase Auth gives us
   signup/login/session tokens for free and is the same project as the Postgres/pgvector
   instance, so it was adopted instead — see `CONVENTIONS.md`'s auth section.
6. **Embedding model: BAAI/bge-base-en-v1.5 instead of the report's all-mpnet-base-v2.**
   Similar size/CPU cost, slightly better retrieval benchmarks. Swap is low-risk; revisit
   if retrieval quality in Phase 1 doesn't hold up.

## 2026-08-06 — Phase 1 spike: arxiv v4 broke PDF downloads

`requirements.txt` pinned `arxiv>=2.1.0`; pip resolved `arxiv==4.0.1`, which **removed**
`Result.download_pdf()` entirely (`Result` now only exposes `pdf_url`, no download
helper). Every paper in the first spike run silently got `pdf_path=None` because
`fetch.py`'s `except Exception: pdf_path = None` swallowed the `AttributeError`.

Fix: `fetch.py` now downloads `result.pdf_url` itself via `httpx.stream` (already a
dependency). Bumped the requirements.txt floor to `arxiv>=4.0.0` so a fresh install
doesn't silently regress to the old API shape. Lesson for future phases: an
`except Exception: <fall back silently>` around a third-party call is the right shape
for "nice to have" failures (`CONVENTIONS.md`), but it also hides breaking API changes —
worth an occasional un-silenced smoke test rather than trusting the fallback path never
fires for the wrong reason.

## 2026-08-06 — Phase 1 spike: Supabase direct DB host is IPv6-only

The `DATABASE_URL` pasted from the Supabase dashboard uses the direct host
`db.<project-ref>.supabase.co`. Supabase's direct-connection host is IPv6-only by
default now (no free IPv4 add-on); on an IPv4-only network this fails DNS resolution
entirely (`getaddrinfo failed`), not just connection refused. This isn't fixable in our
code — it needs the **Session pooler** connection string instead (Supabase dashboard →
Project Settings → Database → Connection string → "Session pooler" tab), which resolves
over IPv4 via Supavisor. Documented as a required step, not fixed in code — see
`PLAN.md` Phase 0.

## 2026-08-06 - Phases 1-4 verified end-to-end against real Groq + local Chroma

Ran the actual server (`uvicorn app.main:app`, `DATABASE_URL` unset so it used the local
Chroma fallback) and hit `POST /api/research` for real, not stubbed nodes. Result: the
full loop worked as designed -
`Librarian (15 chunks) -> Skeptic (6 critique notes) -> Synthesizer (draft 1) ->
Supervisor (rejected, 5 issues) -> Synthesizer (draft 2) -> Supervisor (rejected, 5
issues) -> end (retry cap hit, MAX_SUPERVISOR_RETRIES=2)`. Shipped `verified: false`
rather than hanging - the retry cap in `AGENTS.md`/`route_after_supervisor` behaves
exactly as specified. The Supervisor also concretely worked: one retrieved chunk was
from an unrelated paper that matched on embedding similarity (a vision-transformer
paper, "PyramidTNT"), and the final draft explicitly refused to attribute it to text
summarization ("this claim should not be made without further evidence") - the
hallucination guard is doing real work, not just passing everything through.

**New finding - Groq free-tier TPM is a real constraint, not just a test artifact.**
`llama-3.3-70b-versatile` on the free/on-demand tier caps at **12,000 tokens/minute**.
Our design sends the full retrieved-chunk context (`RETRIEVAL_TOP_K=15` chunks) to
*three* separate LLM calls per iteration (Skeptic, Synthesizer, Supervisor), and the
Synthesizer's context grows further on a retry (draft + correction notes). Two
back-to-back multi-paper test requests were enough to 429. Not fixed in code - options
to revisit before a real deploy, not decided yet:
- Groq's paid Dev Tier (raises TPM substantially)
- a smaller/cheaper model for Skeptic/Supervisor (they don't need 70B's creativity -
  e.g. `llama-3.1-8b-instant` has a much higher free-tier TPM) while keeping 70B for
  the Synthesizer
- trimming/truncating chunk text before it goes into the Skeptic/Supervisor prompts
- request-level backoff/queueing if multiple users hit this concurrently in production

None of these are implemented - flagging for a decision before Phase 7 (deploy), since
a public demo hitting this on the first concurrent user would look like a bug.

**Also observed:** `/api/research`'s response doesn't currently surface
`correction_notes` or `critique_log` - so when `verified: false` ships, the caller sees
*that* it failed but not *why*. Worth exposing in the response for the frontend's
"unverified" state to be informative rather than just a red badge - not implemented,
flagging for a product decision.

**Also fixed:** the test run's draft cited "PyramidTNT" (a vision-transformer paper),
but the response's `papers` array only listed one paper ("Tone Biased MMR Text
Summarization") - a real bug, not a one-off. Cause: `get_vectorstore` keys collections
by query-text slug, and `add_documents` only appends; re-running the *same* query text
in an earlier failed test (max_results=2) had already ingested PyramidTNT's chunks into
that collection, so this run's retrieval pulled them back in even though this call's own
`gather_papers` only fetched 1 paper. `librarian_node` now calls `delete_collection()`
before ingesting each run, so a query's corpus is always exactly what that call fetched
- matches the report's "dynamic, real-time" dataset framing more literally than the
original code did, and keeps `papers` and `retrieved_chunks` consistent by construction.

## 2026-08-06 - A "hang" that was actually just slow ingestion (mis-diagnosis, corrected)

Two verification runs appeared to hang: 8+ minutes, zero new log lines past the
embedding model load, while `/health` stayed responsive. I concluded a Groq call was
stuck and added `timeout=60.0` / `max_retries=2` to `get_llm()`. **That diagnosis was
wrong.** Stage-by-stage instrumentation of the Librarian path showed it completing
normally in ~108s:

| stage | time |
|---|---|
| arXiv fetch + PDF download | 1.4s |
| `parse_pdf_to_text` (124,622-char paper) | **25.1s** |
| `get_vectorstore` (loads embedding model, first call only) | 8.1s |
| `delete_collection()` | 0.1s |
| `add_documents()` — embedding 179 chunks on CPU | **57.7s** |
| `similarity_search(k=15)` | 0.1s |

Nothing was stuck. Two things misled me: uvicorn's access log only prints on request
*completion*, so an in-progress request produces no output at all; and `/health` kept
answering because graph nodes run in a thread-pool executor, leaving the event loop
free. My 150s/200s client-side `curl -m` limits were simply shorter than a real run on
a large paper, and each abandoned curl left the server still working (and still
consuming Groq tokens).

The `timeout`/`max_retries` on `get_llm()` were kept anyway — bounding a load-bearing
external call is correct regardless, and `CONVENTIONS.md`'s "fail loud" rule previously
only covered the missing-API-key case. But it fixed nothing that was actually broken.

**Real finding this surfaced — CPU embedding is the pipeline's bottleneck, not the LLM.**
~110s of a single query is spent parsing + embedding before any agent reasoning starts.
Implications to weigh before Phase 7 (deploy), none decided yet:
- SSE streaming (`/api/research/stream`) stops being a nice-to-have and becomes the only
  sane UX — a user staring at a 2-4 minute blank POST will assume it's broken.
- Free-tier hosting request/proxy timeouts may be shorter than a full run.
- Chunk count scales with paper length (179 chunks from one 124k-char paper); `max_results`
  of 5-10 papers multiplies this substantially.
- Relatedly, 15 retrieved chunks x ~1k chars fed to 3 agents is roughly 12k tokens —
  i.e. a *single* query nearly exhausts Groq's free-tier 12k TPM budget on its own,
  which is why back-to-back tests 429'd.

## 2026-08-06 - Phase 0 completed: Supabase wired up

Pooler connection string works (`aws-0-ap-northeast-1.pooler.supabase.com:5432`,
Postgres 17.6) - confirming the IPv6 diagnosis above. Ran `CREATE EXTENSION IF NOT
EXISTS vector` (pgvector 0.8.2 now enabled) and `python -m app.db.models`, which created
`research_sessions` with the expected columns. `.env` files for both apps are populated
and gitignored.

Not yet exercised: no code path has actually *written* to pgvector or
`research_sessions` yet - all end-to-end testing so far ran with `DATABASE_URL` unset
(local Chroma). The pgvector write path and `/api/history` remain unverified.

**Open question flagged for Phase 4, not resolved:** every test run so far has ended
`verified: false`. The rejections have been legitimate each time, but a Supervisor that
*never* approves would make the `verified` flag meaningless. Needs a run with clean
retrieval to confirm it can pass a well-grounded draft; if it still can't, the
Supervisor's prompt is too strict and needs revisiting (a product decision - the prompt
is spec'd verbatim in `AGENTS.md`, so changing it requires asking first).

## 2026-08-06 - Supervisor RESOLVED: it discriminates correctly; retrieval is the problem

Tested `supervisor_node` in isolation (no Librarian, hand-built chunks) across three
controlled drafts against the same two source excerpts:

| case | draft | expected | got |
|---|---|---|---|
| A | near-verbatim restatement of the chunks | verified | **verified** |
| B | grounded but genuinely paraphrased/synthesized | verified | **verified** |
| C | grounded prose + 3 fabricated claims | rejected | **rejected** |

Case C's correction notes named each fabrication specifically ("claims BERT was trained
on exactly 4.7 trillion tokens, but this information is not present in the provided
source excerpts"), not vague hedging. So the Supervisor prompt as spec'd in `AGENTS.md`
is sound and needs no change - the `verified: false` outcomes in every full-pipeline run
were **correct behavior on bad input**.

**Root cause is retrieval quality in the Librarian, and it has two parts:**

1. *Corpus too small.* Test runs used `max_results` 1-3. With `RETRIEVAL_TOP_K=15`
   against a single paper's ~179 chunks, top-15 is forced to scrape the bottom of one
   document rather than selecting the best of many. The report's design assumes a corpus
   of 20-30 papers (section 1.4.3); we were feeding it one.
2. *Non-content chunks are indexed.* Chunks currently include title pages, author
   affiliations, and - most damagingly - the source paper's own **bibliography**. The
   Synthesizer then cites works it saw in a references list (observed: "P-nets: Deep
   polynomial neural networks", "Support-vector networks"), which the Supervisor
   correctly flags as ungrounded because those papers were never retrieved. `parse.py`
   does no section stripping, though the report explicitly calls for "Layout Analysis:
   stripping headers, footers and page numbers" (3.3.2) - so this is unimplemented spec,
   not a design change.

Neither is fixed yet. Fixing (2) is spec-aligned and cheap; fixing (1) costs embedding
time (~58s/paper on CPU) and Groq TPM, so it interacts with the model-tier decision
still open above.

## 2026-08-06 - Section stripping implemented (fixes the retrieval problem above)

`strip_non_content()` added to `app/ingestion/parse.py`, applied by
`parse_pdf_to_text()`. Implements the "Layout Analysis" step the report specifies in
3.3.2. Four position-guarded rules (tail truncation at References/Acknowledgments,
front-matter removal, scattered list-form bibliography entries, page numbers) plus a
safety guard that returns the original text if stripping would leave <500 chars or <30%
of the input.

The scattered-entry rule was not in the original design and was added after
investigating an outlier: one paper resisted tail truncation because it is two-column,
and PyMuPDF interleaves columns - so reference entries [6]-[13] appeared *earlier* in
the linear text stream than the `REFERENCES` heading itself.

Measured over 8 real arXiv papers: bibliography entries 522 -> 4 (99.2% removed), total
chunks down ~25%, every paper now ending on genuine content. Full table in
`PROBLEMS_FACED.md` problem 1.

**Confirmed end-to-end.** A 3-paper run afterwards returned `verified: true` on
iteration 1 (no retry) with 0 of 3 inline citations ungrounded, HTTP 200 in 153s. First
time any run has passed verification. Full write-up in `PROBLEMS_FACED.md` problem 1.

## 2026-08-08 - Export: PDF, Markdown, BibTeX

**Judgment call on the PDF approach.** Used the browser's own print pipeline
(`window.print()` plus an `@media print` stylesheet) rather than a JS PDF library or a
server-side renderer. Reasoning:

- Server-side (WeasyPrint, wkhtmltopdf) means native dependencies that complicate the
  Docker image, and sits outside the locked stack in CLAUDE.md.
- Client-side libraries (jsPDF, html2pdf) rasterise or mishandle page breaks on
  multi-page prose, producing PDFs with unselectable text.
- The print pipeline keeps text selectable and hyperlinks live, handles page breaks in
  the layout engine, and adds **no dependency at all**.

The cost is one extra step for the user: the browser's print dialog, where they choose
"Save as PDF". The document title is temporarily set to the query so that becomes the
default filename. Flagged in the UI so the dialog isn't a surprise.

The print stylesheet drops app chrome, the agent trace, and the interactive panels;
strips the sentence-level evidence underlines (a screen affordance, meaningless on
paper); prints source URLs after their link text; and adds a title block with the query,
date and verification status that appears only in the export.

Also added **Markdown** (for Overleaf/Pandoc workflows the report's Future Scope
mentions) and **BibTeX** (the format a thesis actually needs) — both trivial once the
data was in hand, and both usable from History as well as a fresh run.

Verified: export functions unit-checked in the browser against 4-author, 2-author and
no-author papers (an "et al.." double-period bug was found and fixed); print rules
confirmed present in the compiled CSS (`@page`, `.print-only`, `.print:hidden`).

**Not verified:** the rendered PDF's visual layout. That needs a real print preview,
which can't be driven headlessly — worth eyeballing once before relying on it for a
submission.

## 2026-08-08 - Citation-based ranking (report 3.3.1) + inline explainable RAG

**Citation enrichment was broken, not merely unused.** Two independent failures, both
silent:

1. The Semantic Scholar *search* endpoint was returning **429 Too Many Requests** (the
   public endpoint is aggressively rate-limited without a key), swallowed by
   `except httpx.HTTPError: return []`. Every paper carried `citation_count=None`.
2. The approach could not have worked regardless. It ran a *separate* Semantic Scholar
   search and matched results to arXiv papers by title. The two services rank
   differently, so they return different papers — measured title overlap on a real query
   was **zero**.

Rebuilt around the Semantic Scholar **batch endpoint keyed by arXiv ID**, which resolves
exactly and fetches the whole candidate set in one request. Verified working: *Attention
Is All You Need* returns 187,789 citations / 20,485 influential.

**Ranking** (`rank_papers`) blends arXiv relevance with impact. Two decisions worth
defending:

- *Citations per year, not raw counts.* A 2017 paper has had eight years to accumulate
  citations a 2025 preprint cannot have; raw counts would systematically bury recent
  work, which is the opposite of what a literature review needs.
- *Log compression.* Citation counts are heavily skewed — uncompressed, one canonical
  paper at ~188k citations would dominate every ranking it appeared in.

`CITATION_WEIGHT` defaults to **0.3**, keeping relevance dominant: an influential paper
that doesn't address the question is useless here. Verified the signal is live rather
than inert — at weight 0.8 a 34-citation paper ranked 7th by relevance enters the top 3;
at 0.3 it correctly does not.

Ranking runs on metadata *before* downloading, so over-fetching candidates
(`CANDIDATE_MULTIPLIER=3`) costs one extra API call rather than extra parse/embed work.

**Inline explainable RAG.** The evidence trail was a separate list; the review itself is
now annotated. Sourced sentences are underlined and reveal their passage on click,
ungrounded ones are highlighted. Implemented by overriding ReactMarkdown's `p`/`li`
renderers and matching sentences against the evidence map using the same split rule as
the backend.

Verified in the browser: 15 sentences annotated inline within the article, 21/21 linked
in the trail, clicking reveals the correct paper title and passage, and citation counts
render in the sources list.

**Known limitation:** inline annotation matched 15 of 21 sentences. The remainder sit in
elements that aren't wrapped (headings, nested structures) or were split differently by
the markdown renderer. They degrade to plain text rather than breaking, and the full
trail still lists them.

## 2026-08-08 - RAGAS metrics + evidence linking implemented

Both were promised by the report/deck but unimplemented, and both were verified against
real runs.

**Evidence linking (deck slide 13, "Explainable RAG").** New `evidence` graph node,
running after the Supervisor settles so it only ever explains the draft that ships. For
each sentence it finds the best-matching retrieved chunk by cosine similarity.

Judgment call: uses **embeddings, not another LLM pass**. It costs no tokens (the daily
Groq quota is the binding constraint) and reuses the representation retrieval itself
uses, so the evidence shown is what the system actually reasoned over rather than a
post-hoc rationalisation. Trade-off, stated in the module docstring: this demonstrates
*semantic support*, not entailment. Verifying entailment is the Supervisor's job; this
feature explains, it does not verify.

Sentences scoring below 0.55 are reported as "no clear source" rather than paired with a
weak match — verified with a synthetic draft where a fabricated sentence about quantum
entanglement correctly returned no source (0.527) while grounded sentences matched at
0.965 and 0.778.

**RAGAS metrics (report 2.5 / 3.6).** All four implemented in `app/eval/metrics.py`,
exposed via `POST /api/evaluate`. Deliberately implemented directly rather than via the
`ragas` package: it is outside the locked stack, token budget is the binding constraint
(this costs a fixed 4 LLM calls by batching each step into one prompt instead of one call
per claim), and the report states the formulas explicitly, so every number traces to a
prompt and a division.

First measured run (3 papers, "RAG hallucination in LLMs"): faithfulness 0.75,
answer relevance 0.821, context precision 0.80, context recall 0.75, over 20 extracted
claims and 15 chunks.

**Two caveats recorded deliberately, both viva-relevant:**

1. *Context Recall is a proxy.* The textbook metric needs human-authored ground-truth
   answers. Without those it is measured as the share of the draft's claims the retrieved
   context accounts for. Worth building a small hand-labelled test set to get the real
   metric.
2. *The Supervisor and the evaluator disagree.* The Supervisor returned
   `verified: true` while faithfulness scored 0.75. Not believed to be a bug in either:
   the Supervisor judges the draft holistically, while the evaluator decomposes it into
   20 atomic claims and judges each in isolation, so a well-grounded sentence can contain
   an unsupported sub-clause. The two are independent by design, which is what makes the
   metric a check rather than an echo. Tightening the agreement would mean making the
   Supervisor claim-by-claim, which multiplies its token cost.

Also fixed: plain-text section titles ("Static vs. Dynamic Retrieval Approaches") were
being treated as claims needing evidence. Sentences must now end in terminal punctuation.

## 2026-08-06 - Groq free tier is capped per DAY, not just per minute (blocking)

Previously recorded the 12k TPM limit. The harder limit is **100,000 tokens per day**.
At ~12k tokens/query (more with Supervisor retries, each of which re-runs the full
Synthesizer + Supervisor pass), that is roughly **8 complete queries per day** - and a
single day of development testing exhausted it (`Used 99,999 / Limit 100,000`).

This promotes the model-tier question from optimisation to blocking decision: a demo or
viva could run out of quota mid-presentation.

**Applied** (user approved proceeding): Skeptic and Supervisor now use
`llama-3.1-8b-instant` via a new `groq_model_fast` setting; the Synthesizer keeps 70B.
`get_llm()` gained an optional `model` argument and remains the single factory.
`AGENTS.md` gained a model-assignment table, since it previously pinned one model for
all agents.

Measured headroom on the same key: 8b-instant allows 14,400 requests/day vs 1,000 for
70b, on a separate quota bucket - so this roughly triples 70B capacity (~8 -> ~24 full
queries/day) while moving two of three calls off that budget entirely.

Verified before relying on it: the Supervisor discrimination test (verbatim /
paraphrased / fabricated) still passes all three cases on 8B, with correction notes as
specific as on 70B. Downgrading the *verifier* was the real risk in this change, so it
was tested rather than assumed.

A second Groq API key from a *different account* was offered to work around the daily
cap. Not adopted - multi-account quota circumvention breaches Groq's terms and is a poor
foundation for a system intended to be deployed and demoed publicly. It also proved
unnecessary: the model routing above unblocked same-day testing on the original key.


## Provider switch rebuilt, and the deploy target moved to Cloud Run

The Gemini migration was not present in the repository — not on disk, and
`git log --all -S "langchain_google_genai"` returned nothing. `.env` still carried
`LLM_PROVIDER`, `GOOGLE_API_KEY`, `GOOGLE_MODEL` and `langchain-google-genai` was present
in the virtualenv, but `config.py` declared no matching fields, so pydantic's
`extra="ignore"` dropped all four silently and the app ran on Groq. Rebuilt from the
`.env` contract that was still there.

Judgment calls made while rebuilding, none of which are covered by SPEC/AGENTS:

- **`get_llm(temperature, model=...)` → `get_llm(temperature, fast=...)`.** The old
  signature took a Groq-specific model name, so every call site had to know which
  provider was active. `fast=True` names the *role* (small extraction/comparison model)
  and lets the factory resolve it per provider. This is the signature CLAUDE.md already
  documented.
- **`message_text(response)` instead of `response.content`.** Groq returns a string,
  Gemini a list of content blocks. Without normalising, a provider switch turns a draft
  into a stringified list. All seven call sites go through it now.
- **Groq defaults moved from `llama-3.3-70b-versatile` / `llama-3.1-8b-instant` to
  `openai/gpt-oss-120b` / `-20b`.** The llama models were retired; the old defaults could
  only 404. `.env` already pointed at gpt-oss, so this just makes the checked-in default
  match reality.
- **New `thinking_budget` / `thinking_budget_fast` settings.** Not a retuning of the
  report's retrieval defaults (top-K, chunk size, temperature are untouched) — these
  exist because Gemini bills reasoning against `max_output_tokens`. See
  `PROBLEMS_FACED.md` problem 12 for the measurements.
- **Supervisor now reports an empty response instead of failing quietly.** Previously an
  empty response fell through to `verified: False` with zero notes, which is
  indistinguishable from a genuine rejection and burns a retry. It now says the draft was
  not actually checked.

**Known deviation, not fixed.** `gemini-3.5-flash-lite` warns
`uses fixed sampling defaults; temperature will be ignored`. The report specifies
temperature 0.2 for the Supervisor. The Skeptic and Supervisor do extraction and
comparison rather than generation, so fixed sampling is defensible — but it is a
deviation from the spec'd design and is recorded here rather than papered over. Switching
the fast tier to `gemini-3.5-flash` would restore temperature control at higher cost and
latency.

**Deploy target.** Hugging Face Spaces (Docker) went paid; the Dockerfile now targets
Google Cloud Run (`$PORT`, in-memory filesystem, `VECTOR_BACKEND=pgvector` mandatory).
Local `bge-small` embeddings are kept — Cloud Run allows 2 GiB, so the report's stated
embedding model survives the move. `DEPLOYMENT.md` rewritten accordingly.

Verified end to end on Gemini: 6 papers → 15 chunks → 9 critique notes → 6,785-char
review → `verified: true` → 24/24 sentences evidence-linked, 95.6s. Container contract
checked locally on `$PORT=8080`: `/health` 200, `/docs` 200, `/api/history` 401 without a
token, CORS refuses an unlisted origin. The image itself is unbuilt — Docker is not
installed on this machine.


## Auth failures now say what actually went wrong

Two infrastructure failures were being reported as something else entirely.

**A missing config surfaced as 500.** With `SUPABASE_URL` / `SUPABASE_ANON_KEY` unset,
`get_supabase()` raised a bare `RuntimeError`, which FastAPI turned into
`500 Internal Server Error` with the real cause buried in the server log. It is now a
503 naming the two variables. Safe as an `HTTPException` because `get_supabase()` has
exactly one caller, `current_user`, which is always inside a request.

**An unreachable Supabase surfaced as 401 "Invalid token".** `current_user` caught
bare `Exception` around `get_user()`, so a DNS failure became an authentication
failure - which would send a user into a re-login loop against a service that is
simply down. `httpx.TransportError` (ConnectError, timeouts) is now caught first and
returns 503; everything else still returns 401.

Verified: no token -> 401, token with Supabase unreachable -> 503, `/health` -> 200,
zero tracebacks in the server log.

**Blocked, not done:** the pgvector retrieval path and the history round-trip are still
unexercised. `SUPABASE_URL` / `SUPABASE_ANON_KEY` were recovered from `frontend2/.env`
(the anon key is public by design), but the project itself is gone -
`imphibifflnydgybvofc.supabase.co` returns NXDOMAIN while `supabase.com` resolves
normally, which means deleted rather than paused. `DATABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` are still empty and cannot be recovered from anywhere in
the repo. Everything verified so far has run on local Chroma; `VECTOR_BACKEND=pgvector`
remains untested and would first run in production.

## pgvector and history verified on the new Supabase project

Supersedes the "blocked" note above. New project `qsvlioanewxzuswzmvet`, Postgres 17.6,
pgvector 0.8.2, pooler in `ap-northeast-1`, 153 ms round-trip from here.

Found on arrival: one collection holding **0 chunks** - an earlier ingest into this
project had created the collection and then failed, consistent with the NUL-byte
batch failure now stripped in `parse.py`. So pgvector ingestion had never completed.

**Pipeline on `VECTOR_BACKEND=pgvector`:** 6 papers, 333 chunks stored at 384 dims, 15
retrieved, 9,024-char review, `verified: true`, 36/37 sentences evidence-linked.

**History round-trip, 8/8:** real endpoints and real Postgres, with only bearer-token
verification stubbed via `app.dependency_overrides` (no auth account was created for
testing). Save -> list -> open -> JSON round-trip; user B's list excludes user A's run
and B opening A's id returns 404; a forged token sent to the real Supabase returns
401 `invalid JWT`. Test rows deleted afterwards. The one path still unexercised is a
*valid* token being accepted, which needs a real sign-in through the frontend.

**Where pgvector's time goes** - the same 333 chunks replayed on both backends with
precomputed embeddings, so only the store is timed:

| step | Chroma | pgvector |
|---|---|---|
| construct store #1 | 3.04s | 5.91s |
| delete_collection | 0.02s | 0.76s |
| construct store #2 | 0.09s | 7.22s |
| insert 333 rows | 0.95s | 6.89s |
| similarity_search k=15 | 0.13s | 4.19s |
| **total** | **4.22s** | **24.98s** |

13.1s of pgvector's 21s premium is constructing the store twice: `get_vectorstore()`
hands `PGVector` a URL string, so every call builds a new engine and pays a fresh TLS
connection to the pooler. Not fixed yet. Note the full run (188.8s) is not comparable
with the earlier Chroma run (95.6s) - embedding these 333 chunks alone took 88-132s
on this machine, and the two runs retrieved different papers.

**Deploy region changed** from `asia-south1` to `asia-northeast1` in `DEPLOYMENT.md`, to
sit in the same region as the database: a run makes dozens of backend-to-database
round-trips but only one SSE stream to the browser.