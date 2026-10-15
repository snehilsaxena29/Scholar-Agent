# PROBLEMS_FACED.md — Scholar-Agent

Problems hit while building the system, why they happened, how they were diagnosed, and
how they were resolved. Written up in enough detail to be reusable in the project report
and defensible in a viva — each entry records the *evidence*, not just the conclusion.

`WORKLOG.md` is the running log of decisions; this file is the narrative of what went
wrong and what was learned.

## Summary — problem and solution at a glance

| # | Problem | Cause | Solution |
|---|---|---|---|
| 1 | Synthesizer cited papers that were never retrieved; every run failed verification | Each paper's own bibliography was being indexed and retrieved as if it were findings | Strip references/acknowledgments, author front matter, and stray reference entries before chunking (`strip_non_content()` in `parse.py`) — **confirmed: runs now reach `verified: true`** |
| 2 | Every PDF download silently failed | `arxiv` v4 removed `Result.download_pdf()`; a broad `except` hid the error | Download `result.pdf_url` directly via `httpx.stream`; pin `arxiv>=4.0.0` |
| 3 | Requests appeared to hang for 8+ minutes | Not a hang — uvicorn only logs on completion, and the run genuinely took ~155 s | Raise client timeouts to match real runtime; added an LLM timeout as defence (it fixed nothing) |
| 4 | HTTP 429s (~8 queries/day max), and ~110 s before any agent runs | CPU embedding is the bottleneck; one query ≈ 12k tokens against Groq free-tier caps of 12k/min **and 100k/day** | **Undecided, and blocking** — recommended: route Skeptic + Supervisor to `llama-3.1-8b-instant` (a separate quota bucket), keep 70B for the Synthesizer |
| 5 | `getaddrinfo failed` connecting to Supabase | The dashboard's default DB host is IPv6-only | Use the **Session pooler** connection string; rewrite scheme to `postgresql+psycopg://` |
| 6 | A draft cited a paper from an *earlier* test run | Collections are keyed by query text and `add_documents()` only appends | `delete_collection()` before ingesting, so each run's corpus is exactly what it fetched |
| 7 | History page always empty | Research runs stream from an anonymous endpoint that never persists; nothing ever called the save endpoint | Save endpoint now takes a *finished* run (no re-execution); frontend saves from the stream's `done` handler when signed in |
| 8 | History still empty even after rows were saved | The empty state rendered while the request was still in flight, so "nothing saved" and "not loaded yet" looked identical | Added a `loading` state defaulting to `true`; depend on the token string, not the session object |
| 9 | Enabling history forced embeddings onto remote pgvector | One setting (`DATABASE_URL`) controlled both app data and vector storage | Added `VECTOR_BACKEND` (`auto`/`chroma`/`pgvector`) to decouple them |
| 10 | Slow research runs (~2.5 min) and a sluggish History page | A new DB connection pool was built per request (11.4s); the list endpoint shipped every full draft; PDF parsing cost 30s/paper and embedding 53s/paper | Cache the SQLAlchemy engine; select only listed columns (+ a detail endpoint); switch to plain-text PDF extraction (50x) and `bge-small` (2.7x) — **run time 153s → 57s, quality unchanged** |
| 11 | Citation counts were always `None`, so impact ranking was impossible | Semantic Scholar *search* was returning 429 (swallowed silently); and it matched papers to arXiv results **by title**, where measured overlap was zero | Look papers up by **arXiv ID** via the batch endpoint; rank on citations-per-year, log-compressed |
| 12 | `npm install` failed with `ERESOLVE` | `eslint-plugin-react-hooks@4` requires ESLint ≤8; project uses ESLint 9 | Upgrade to `eslint-plugin-react-hooks@^5.1.0` (don't paper over it with `--force`) |

Problem 4 is the only one still open — it needs a deliberate decision, not a fix.
Detailed write-ups follow.

---

## 1. Bibliography contamination — the Synthesizer citing papers it never retrieved

**Severity:** high — it attacked the project's central claim (verified, grounded output).

### Symptom

Every full-pipeline run ended with `verified: false`. The Supervisor kept rejecting the
Synthesizer's drafts. Inspecting a rejected draft showed it citing papers such as
*"P-nets: Deep polynomial neural networks"* and *"Support-vector networks"* — neither of
which appeared anywhere in that run's `papers` array.

Two competing explanations, with opposite fixes:

- **(a)** The Supervisor is broken or impossibly strict, so `verified` can never be true
  and the flag is meaningless.
- **(b)** The Supervisor is correct and something upstream is feeding it bad material.

### Diagnosis

Rather than guess, the Supervisor was tested **in isolation** — hand-written source
chunks, hand-written drafts, no Librarian involved, so retrieval quality could not be a
confound. Three controlled cases against the same two source excerpts:

| Case | Draft | Expected | Result |
|---|---|---|---|
| A | Near-verbatim restatement of the chunks | verified | **verified** |
| B | Grounded but genuinely paraphrased/synthesised | verified | **verified** |
| C | Grounded prose + 3 fabricated claims | rejected | **rejected** |

Case C's correction notes named each fabrication specifically — e.g. *"claims BERT was
trained on exactly 4.7 trillion tokens, but this information is not present in the
provided source excerpts"* — rather than hedging vaguely.

**Conclusion: explanation (b).** The Supervisor discriminates correctly; the prompt
specified in `AGENTS.md` needed no change. The rejections had been *correct behaviour on
bad input* the whole time.

### Root cause

The Librarian indexes the **entire** parsed PDF, including each paper's own
bibliography. A reference list is prose-like enough to survive chunking and to score
respectably on embedding similarity, so reference-list chunks were being retrieved into
the top-K context. The Synthesizer, seeing plausible paper titles in its context,
naturally cited them — and the Supervisor then (rightly) refused to verify claims
attributed to papers that were never actually retrieved or read.

The report already anticipated this: §3.3.2 specifies *"Layout Analysis: stripping
headers, footers, and page numbers."* It simply had not been implemented, so this was
**unimplemented spec rather than a design flaw**.

A second contributing factor: test runs used only 1–3 papers while `RETRIEVAL_TOP_K=15`.
Selecting 15 chunks from a single ~179-chunk paper does not *select* the best material,
it scrapes the bottom of one document — pulling in title pages, affiliations, and
references. The report's design assumes a corpus of 20–30 papers (§1.4.3).

### Fix

Implemented `strip_non_content()` in `app/ingestion/parse.py`, applied automatically by
`parse_pdf_to_text()`. Four rules, each deliberately conservative:

1. **Tail truncation** — cut at the earliest `References` / `Bibliography` /
   `Acknowledgments` heading occurring in the latter part of the document. Position-
   guarded (`>= 40%`) so a passing mention of "references" in prose cannot decapitate
   the paper. Real bibliographies were measured to start at 72–96% of document length.
2. **Front-matter removal** — drop the author/affiliation block preceding the Abstract
   or Introduction, while preserving the title line (still needed for citation).
   Position-guarded to the first 25%.
3. **Scattered bibliography entries** — remove individual entries in list form
   (`- [7] Author. Title. Journal. 2022.`) anywhere in the text. Necessary because in
   two-column PDFs PyMuPDF interleaves the columns, so reference entries can appear
   *earlier* in the linear text stream than the `REFERENCES` heading — tail truncation
   alone cannot catch them. Requires the list-item form, a minimum length, and a
   year/DOI/URL, so ordinary prose that merely cites "[7]" is untouched.
4. **Page-number lines** — remove stray standalone numbers left between pages.

**Safety guard:** if stripping would leave under 500 characters or under 30% of the
original, the original text is returned unchanged. A heuristic misfire that silently
discarded a paper's findings would be far worse than leaving some boilerplate in.

### Evidence (8 real arXiv papers)

| Paper | Chars before → after | Chunks | Bibliography entries left |
|---|---|---|---|
| 1802.09426 (Tone Biased MMR) | 17,685 → 15,418 | 23 → 21 | 8 → **0** |
| 2201.00978 (PyramidTNT) | 28,153 → 20,293 | 43 → 31 | 42 → **1** |
| 2306.14753 (DaPC NN) | 124,622 → 98,958 | 179 → 147 | 123 → **0** |
| 2411.18583 (Automated Lit Review) | 26,416 → 24,446 | 36 → 34 | 13 → **3** |
| 2504.13684 (Cognitive Augmentation) | 27,280 → 18,742 | 40 → 27 | 20 → **0** |
| 2504.17204 (Factually) | 18,566 → 14,003 | 26 → 20 | 12 → **0** |
| 2506.06962 (AR-RAG) | 74,317 → 34,661 | 111 → 56 | 49 → **0** |
| 2601.05264 (Engineering the RAG Stack) | 162,984 → 121,212 | 220 → 167 | 235 → **0** |

Bibliography entries across the corpus: **522 → 4 (99.2% removed).** Every paper now
ends on genuine content (conclusions/discussion) instead of a reference list. As a
side benefit, total chunks fell by ~25%, which cuts both CPU embedding time and the
tokens sent to each agent.

### Outcome — confirmed end-to-end

A 3-paper run after the fix (query: *"retrieval augmented generation hallucination in
large language models"*):

```
Librarian:   fetched 3 papers, retrieved 15 chunks
Skeptic:     extracted 6 critique notes
Synthesizer: drafted review (iteration 1)
Supervisor:  verified draft
-> verified: TRUE   (HTTP 200 in 153 s)
```

**`verified: true` on the first iteration, with 0 of 3 inline citations ungrounded** —
every cited title maps to a paper actually present in that run's `papers` array. Before
the fix, every run had ended `verified: false` with citations pointing at papers that
had only ever appeared inside another paper's reference list.

This is the strongest evidence for the diagnosis: the Supervisor was never the problem,
and removing bibliography contamination was sufficient to let a grounded draft pass. It
also retires the earlier concern that a strict Supervisor might be unable to approve
anything in practice.

### Residual risk

- 4 bibliography entries still survive corpus-wide (entries lacking a year, or not in
  list form). Judged not worth further tuning against the risk of over-matching.
- The small-corpus factor was **not** separately fixed — the passing run used only 3
  papers, so stripping alone proved sufficient at this scale. Whether retrieval quality
  holds at 20-30 papers (the report's §1.4.3 target) is untested.
- A single passing run is not a guarantee: verification depends on how cleanly a given
  query's papers match it. Expect some legitimate `verified: false` outcomes, which is
  the system working, not failing.

---

## 2. `arxiv` v4 silently broke every PDF download

**Symptom.** The first ingestion spike reported 5 papers found but `pdf_path=None` for
all of them — no error, no traceback.

**Cause.** `requirements.txt` specified `arxiv>=2.1.0`; pip resolved `arxiv==4.0.1`,
which **removed `Result.download_pdf()`** entirely (v4 exposes only a `pdf_url`
attribute). The resulting `AttributeError` was swallowed by a deliberately broad
`except Exception: pdf_path = None` intended to tolerate an occasional failed download.

**Fix.** `fetch.py` now downloads `result.pdf_url` itself via `httpx.stream`, and the
requirement floor was raised to `arxiv>=4.0.0` so a fresh install cannot silently
regress to the old API shape.

**Lesson.** A soft-fail `except` around a third-party call is the right shape for
"nice to have" failures — but it also hides breaking API changes. Where a fallback path
exists, it needs an occasional un-silenced smoke test, otherwise "degraded" and "broken"
look identical from the outside.

---

## 3. A "hang" that was never a hang (a mis-diagnosis, recorded deliberately)

**Symptom.** Two verification runs appeared frozen: 8+ minutes, no new log lines past
the embedding-model load, while `GET /health` kept returning 200 throughout.

**Initial (wrong) conclusion.** A Groq API call was stuck. `timeout=60.0` and
`max_retries=2` were added to `get_llm()` in response.

**Actual cause.** Nothing was stuck. Stage-by-stage instrumentation of the Librarian
showed it completing normally in ~108 s:

| Stage | Time |
|---|---|
| arXiv fetch + PDF download | 1.4 s |
| `parse_pdf_to_text` (124,622-char paper) | **25.1 s** |
| `get_vectorstore` (loads embedding model, first call only) | 8.1 s |
| `delete_collection()` | 0.1 s |
| `add_documents()` — embedding 179 chunks on CPU | **57.7 s** |
| `similarity_search(k=15)` | 0.1 s |

Two things created the illusion: uvicorn's access log only prints on request
*completion*, so an in-progress request produces no output at all; and `/health` stayed
responsive because graph nodes run in a thread-pool executor, leaving the event loop
free. The client-side `curl -m 150` limit was simply shorter than a genuine run, and
each abandoned request left the server still working (and still consuming Groq tokens).
A later run with a generous timeout returned **HTTP 200 in 155 s**.

The timeout added to `get_llm()` was kept — bounding a load-bearing external call is
correct regardless — but it is recorded honestly as having fixed nothing that was
actually broken.

**Lesson.** "No output" is not evidence of a hang; it is evidence of no *logging*. The
instrumented rerun took minutes and replaced a confident wrong answer with a measured
right one. It also surfaced the genuinely important finding below.

---

## 4. CPU embedding is the pipeline bottleneck, and it collides with the Groq free tier

Two constraints discovered together, both of which shape deployment:

**Latency.** ~110 s of a single query is spent parsing and embedding *before any agent
reasoning begins*. Chunk count scales with paper length (179 chunks from one
124k-character paper), and `max_results` multiplies it. Implications:
- The SSE endpoint (`/api/research/stream`) stops being a nice-to-have — a user staring
  at a blank 2–4 minute POST will assume the app is broken.
- Free-tier hosting request/proxy timeouts may be shorter than a full run.

**Token budget.** Groq's free tier limits `llama-3.3-70b-versatile` on *two* axes, and
the second one is the real problem:

- **12,000 tokens per minute (TPM).** Fifteen retrieved chunks of ~1,000 characters fed
  to three agents is roughly 12,000 tokens, so a *single* query nearly exhausts the
  per-minute budget on its own. This is survivable — it just serialises requests.
- **100,000 tokens per day (TPD).** This one is not survivable as-is. At roughly
  12,000 tokens per query (more when the Supervisor triggers a retry, since the
  Synthesizer is re-run with the full context plus correction notes), the free tier
  affords only **~8 complete research queries per day**. A day of development testing
  exhausted it: a 4-paper verification run failed at the Supervisor node with
  `Used 99,999 / Limit 100,000`, after the Librarian, Skeptic and Synthesizer had all
  completed successfully.

This makes the model choice a **blocking decision rather than an optimisation** — a live
demo or viva could plausibly run out of daily quota mid-presentation.

Options, **not yet decided**:
- **Route the Skeptic and Supervisor to `llama-3.1-8b-instant`, keeping 70B only for the
  Synthesizer** (recommended). Groq meters quota *per model*, so this does not merely
  reduce consumption — it moves two of the three calls into an entirely separate, much
  larger quota bucket, while leaving prose quality where it actually matters. The
  Skeptic extracts stated limitations and the Supervisor checks claims against supplied
  text; neither needs 70B's generative ability.
- Groq's paid Dev tier.
- Trimming chunk text before it enters the Skeptic/Supervisor prompts.
- Request-level backoff/queueing for concurrent users.

Note this interacts with `MAX_SUPERVISOR_RETRIES`: every retry costs a further full
Synthesizer + Supervisor pass, so a strict Supervisor is directly expensive.

Note that the fix for problem 1 helps here too: ~25% fewer chunks means less embedding
time and fewer tokens per agent call.

---

## 5. Supabase's direct database host is IPv6-only

**Symptom.** `psycopg.OperationalError: failed to resolve host
'db.<project-ref>.supabase.co': [Errno 11001] getaddrinfo failed` — DNS resolution
failure, not a refused connection.

**Cause.** The connection string offered by default in the Supabase dashboard uses the
direct-connection host, which is IPv6-only unless the paid IPv4 add-on is enabled. On an
IPv4-only network it cannot resolve at all.

**Fix.** Use the **Session pooler** string instead (Project Settings → Database →
Connection string → Session pooler), which resolves over IPv4 via Supavisor. Confirmed
working against PostgreSQL 17.6. Not a code fix — recorded as a required setup step in
`PLAN.md` Phase 0, since it is entirely non-obvious from the error message.

A related detail: the pasted URI uses the `postgresql://` scheme, but the project
installs `psycopg` (v3) rather than `psycopg2`. SQLAlchemy defaults to psycopg2 for that
scheme and fails with a confusing "no module named psycopg2". `config.py` exposes a
`database_url_psycopg` property that rewrites the scheme to `postgresql+psycopg://`, so
a string pasted straight from the dashboard works unmodified.

---

## 6. Stale vector-store collections leaking across runs

**Symptom.** A draft cited *"PyramidTNT"*, a paper that had been fetched in an *earlier*
test run using a different `max_results` — it was absent from the current run's `papers`
array entirely.

**Cause.** `get_vectorstore()` keys collections by a slug of the query text, and
`add_documents()` only ever appends. Re-running the same query therefore accumulated
chunks from every previous run into one collection, so retrieval could return material
the current run had never fetched.

**Fix.** `librarian_node` now calls `delete_collection()` before ingesting, so a query's
corpus is always exactly what that invocation fetched. This also matches the report's
framing of the dataset as dynamic and generated in real time (§3.3) more literally than
the original code did, and keeps `papers` and `retrieved_chunks` consistent by
construction.

**Lesson.** This bug was only visible because the response exposed both the citations and
the paper list, making the contradiction checkable. It would have been invisible in a
UI that only rendered the draft.

---

## 7. History was permanently empty — nothing ever wrote to it

**Symptom.** The History page showed no past research, however many queries were run.
`select count(*) from research_sessions` returned 0.

**Cause.** A gap in the design rather than a bug in any one function. The Research page
streams results from `/api/research/stream`, which is anonymous and never persists
anything. The only endpoint that wrote to `research_sessions` was `POST /api/history` —
and **nothing in the frontend ever called it**. History could therefore never populate.

Compounding this, `POST /api/history` had been written to *re-run the entire graph* and
save the result. Calling it from the frontend after a completed run would have repeated
several minutes of work and a full round of LLM tokens to save something already in hand.

**Fix.**
- `POST /api/history` now accepts a **finished** run (`SaveSessionRequest`: query, draft,
  verified, papers) and simply persists it. No graph execution.
- The frontend calls it from the stream's `done` handler, but only when signed in, and
  treats failure as non-fatal — a save error must never cost the user a result they
  waited minutes for. The UI states plainly when a result is *not* being saved because
  nobody is signed in, rather than silently discarding it.
- Both history endpoints now return a clear 503 when `DATABASE_URL` is unset, instead of
  failing deep inside SQLAlchemy.

**Verified.** Direct round-trip against Supabase: rows persist with JSON `papers` intact,
and a query scoped to one `user_id` does not return another user's rows — the isolation
requirement in `CLAUDE.md`. Test rows were removed afterwards.

**Still untested:** the authenticated path end-to-end, because Supabase requires email
confirmation before login and no account has been confirmed yet.

**Lesson.** Every individual piece worked — the table, the endpoints, the page, the auth
dependency. Nothing connected them. Component-level checks would all have passed;
only asking "has a row ever actually been written?" exposed it.

---

## 8. History still looked empty after saving started working

**Symptom.** Even once rows were being saved (problem 7), the History page continued to
show "No past research yet."

**Diagnosis.** Worth recording, because every server-side check passed and the temptation
was to keep re-checking the backend:

1. Database contained the row, scoped to the correct `user_id`.
2. `POST /api/history` → 200; `GET /api/history` → 200, ten times.
3. Calling the API directly with a real access token returned the row correctly.
4. Inspecting the browser's own network response showed the row **arriving in the page**.

So the data reached the browser and was still not displayed. Instrumenting the component
with a render log gave the answer immediately:

```
render, sessions = 1     <- data arrived and rendered
received true 1 {0: Object}
render, sessions = 1
render, sessions = 0     <- state reset
render, sessions = 0
```

**Cause.** Two compounding issues:

- The effect depended on the whole `session` **object**. `supabase-js` emits a new
  session object on every auth event, so the effect re-ran repeatedly, refetching each
  time (3+ requests for a single visit) and resetting component state.
- More importantly, the empty state was rendered whenever `sessions.length === 0` —
  **including while a request was still in flight**. "Nothing saved" and "not loaded yet"
  were visually identical, so every refetch window displayed "No past research yet."

**Fix.** In `History.jsx`: an explicit `loading` state initialised to `true`, so the empty
message can only appear after a response has actually landed; depend on
`session?.access_token` (a stable string) rather than the session object; and an `ignore`
flag so a superseded response cannot overwrite newer state. Also fixed the timestamp,
which rendered naive UTC as local time (`created_at + "Z"`).

**Lesson.** "No results" is a claim about data, and a UI should only make it once it has
data to speak for. Defaulting a loading flag to `false` — or omitting it — turns every
slow response into a confident lie. Note also that the bug was invisible from the server:
four consecutive 200s with correct bodies, while the user saw nothing.

---

## 9. Vector store and application database were coupled to one setting

**Symptom.** Enabling history required setting `DATABASE_URL` — which also silently moved
every embedding insert from local Chroma to remote Supabase pgvector.

**Cause.** `get_vectorstore()` chose its backend purely from whether `DATABASE_URL` was
set, conflating two unrelated concerns: where *application data* lives, and where
*embeddings* live. A single run indexes 150+ chunks, so pushing those inserts over the
network to a remote instance is markedly slower than writing to local disk — but there
was no way to have Postgres history and local vectors at once.

**Fix.** Added a `VECTOR_BACKEND` setting (`auto` | `chroma` | `pgvector`). `auto`
preserves the previous behaviour, so nothing changes for existing configs; development
can now set `chroma` to keep embeddings local while history persists to Postgres.

**Note.** This means the pgvector path remains the least-exercised part of the system —
it is exercised only when explicitly selected or when `VECTOR_BACKEND=auto` with a
database configured. It must be tested before deployment.

---

## 10. Everything was slow — research runs and the History page alike

**Symptom.** A research query took ~2.5 minutes, and the History page felt sluggish on
every visit.

**Approach.** Measured before changing anything; the intuitive culprit (the LLM calls)
turned out to be almost irrelevant.

### History: a fresh connection pool on every request

| Operation | Time |
|---|---|
| `select 1` round-trip to Supabase | 1.8s |
| History query *without* drafts (2 rows) | 0.16s |
| History query *with* drafts (2 rows) | 0.87s |
| **SQLAlchemy first engine connection** | **11.4s** |

`get_session_factory()` called `create_engine()` per request, so **every** history call
built a new connection pool and paid a full TLS handshake to a remote instance. Fixed by
caching the engine per URL (`lru_cache`) with `pool_pre_ping` so pooler-dropped
connections are recycled rather than served dead. Result: 9.4s on the first call, then
~1.3–2.1s.

Separately, the list endpoint selected `draft` — a full literature review — for every
row, purely to render a list of titles. It now selects only the displayed columns, with
a new `GET /api/history/{id}` fetching the draft when an entry is opened.

A startup warm-up now opens the first pooled connection and loads the embedding model at
boot, so the first user request doesn't absorb ~20s of one-time cost.

### Research runs: PDF parsing, not the LLM

| Stage (one 124k-char paper) | Before | After |
|---|---|---|
| PDF parse | **30.7s** (PyMuPDF4LLM) | **0.6s** (plain PyMuPDF) |
| Embedding 147 chunks | **53.4s** (bge-base, 768d) | **19.7s** (bge-small, 384d) |

PyMuPDF4LLM performs layout analysis and table detection to produce markdown. Plain text
extraction is ~50x faster and yields 94% of the characters. The markdown structure it
discards matters less than it appears: the text is chunked and embedded either way, and
section stripping was extended to match bare headings as well as markdown ones. Across 25
papers, parsing now takes **3.6s total** rather than roughly twelve minutes.

Both choices are configurable (`PDF_PARSER`, `EMBEDDING_MODEL`) so quality can be traded
back for speed with an env var rather than a code change.

**Result.** A 3-paper run went from **153s to 57s (2.7x)** with quality unchanged:
`verified: true` on the first iteration, 0 of 3 citations ungrounded.

**Not fixable in code:** the Supabase project is in `ap-northeast-1` (Tokyo) while the
user is in India, making a bare round-trip cost ~1.8s. Recreating the project in
`ap-south-1` (Mumbai) would cut this substantially; region cannot be changed after
creation.

**Lesson.** The suspected bottleneck (LLM inference) was a minor share of total time.
Parsing and embedding — steps that feel like preprocessing rather than work — dominated.
Timing each stage took a few minutes and redirected the effort entirely.

---

## 11. Minor: npm peer-dependency conflict

`npm install` failed with `ERESOLVE` — `eslint-plugin-react-hooks@^4.6.2` declares a peer
dependency on ESLint ≤8, while the project uses ESLint 9. Resolved by moving to
`eslint-plugin-react-hooks@^5.1.0`, which supports ESLint 9. Recorded only because
`--force` / `--legacy-peer-deps` is the tempting shortcut here and would have left a
genuinely broken lint setup in place.

---

## 12. Gemini's thinking tokens silently truncated every literature review

After moving the default provider to Gemini, runs completed green — `verified: true`, no
errors — but the "review" was 521 characters and the evidence linker found 2 sentences to
link. Nothing in the logs said anything was wrong.

Gemini 3.x is a reasoning model, and its internal thinking is billed against the same
`max_output_tokens` budget as the visible answer. Dumping the raw response on a real
Synthesizer prompt made it obvious:

| | value |
|---|---|
| input | 16,304 chars / 3,990 tokens |
| `output_tokens` | 2,496 |
| of which reasoning | **2,401** |
| `finish_reason` | **MAX_TOKENS** |

95 tokens of actual prose. The draft stopped mid-sentence.

The trap is that a short prompt hides it — a 9-token question spent 642 reasoning tokens
and still finished with `STOP`, so the factory looked fine in isolation. Only a
realistically-sized prompt reproduced it.

**Fix.** Raise the budget *and* cap the thinking, measured on the real prompt:

| config | time | draft | finish |
|---|---|---|---|
| `max=2500` (was) | 9.8s | 572 c | MAX_TOKENS |
| `max=8000` | 22.2s | 10,693 c | STOP |
| **`max=8000` + `thinking_budget=1024`** | **13.3s** | **10,898 c** | **STOP** |
| `max=8000` + `thinking_budget=0` | 9.5s | 10,262 c | STOP |

Capping thinking was both *more* output and 40% faster than leaving it unbounded.
`gemini-3.5-flash-lite` rejects `thinking_budget=0` outright (400 INVALID_ARGUMENT), so
the fast tier keeps a small non-zero allowance (512).

End to end: draft 521 → **6,785 chars**, evidence 2/2 → **24/24 sentences**, run 137s →
**95.6s**.

**Lesson.** "Completed without error" is not "worked". The run was green the whole time;
only the *size* of the output gave it away.

---

## 13. Hugging Face Spaces stopped being free mid-project

The backend was containerised and documented for Hugging Face Spaces (Docker SDK). Around
8 July 2026 HF moved both the Docker and Gradio SDKs behind a PRO subscription, leaving
only Static Spaces on the free tier — with no announcement, and with the public pricing
page still advertising free CPU Basic.

The obvious substitute was a 512 MB free tier (Render, Koyeb). Measuring first showed that
would not have worked either: the backend peaks at **687.7 MB** — 497 MB of it torch,
imported before any model is loaded.

A detail worth keeping: torch is pulled in by `langchain-text-splitters`, whose
`__init__.py` eagerly imports `SentenceTransformersTokenTextSplitter` — a splitter this
project never uses. That import is a `try/except ImportError`, so *not installing*
`sentence-transformers` removes ~370 MB cleanly, with no code change. Without torch the
app measures ~170 MB and would fit a 512 MB box, at the cost of moving embeddings to an
API.

**Resolved** by deploying to Google Cloud Run with `--memory 2Gi`, which keeps the local
`bge-small` embeddings the project report specifies. See `DEPLOYMENT.md`.

**Lesson.** A free tier is a dependency like any other, and it can be withdrawn without
warning. Worth knowing which constraint actually binds (here: RAM, not price) before
shopping for a replacement.
