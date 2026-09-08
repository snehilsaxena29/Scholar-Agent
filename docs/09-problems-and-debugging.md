# 09 — Problems Faced & How They Were Debugged

**This is your best interview material.** Anyone can describe what they built. Describing
how you diagnosed a bug that had two plausible explanations with opposite fixes — and how
you designed an experiment to distinguish them — is what separates candidates.

Pick **three** to know cold: #1 (scientific debugging), #3 (a mis-diagnosis you corrected),
and #10 (measure before optimising). Together they show rigour, humility and engineering
judgement.

## Summary table

| # | Problem | Root cause | Fix |
|---|---|---|---|
| 1 | Synthesizer cited papers never retrieved; **every** run failed verification | Each paper's own bibliography was indexed and retrieved as if it were findings | `strip_non_content()` in `parse.py` — **confirmed: runs now reach `verified: true`** |
| 2 | Every PDF download silently failed | `arxiv` v4 removed `Result.download_pdf()`; a broad `except` hid it | Download `result.pdf_url` via `httpx.stream`; pin `arxiv>=4.0.0` |
| 3 | Requests appeared to hang for 8+ minutes | **Not a hang** — uvicorn only logs on completion; the run genuinely took ~155 s | Raise client timeouts; added an LLM timeout as defence (it fixed nothing) |
| 4 | HTTP 429s, only ~8 queries/day possible | CPU embedding bottleneck + Groq free tier is capped **per day**, not just per minute | Route Skeptic + Supervisor to `llama-3.1-8b-instant` (separate quota bucket) |
| 5 | `getaddrinfo failed` connecting to Supabase | The dashboard's default DB host is **IPv6-only** | Use the Session pooler string; rewrite scheme to `postgresql+psycopg://` |
| 6 | A draft cited a paper from an *earlier* run | Collections keyed by query text; `add_documents()` only appends | `delete_collection()` before ingesting |
| 7 | History page permanently empty | Nothing in the frontend ever called the save endpoint | Save endpoint takes a *finished* run; frontend saves from the stream's `done` handler |
| 8 | History *still* empty after rows existed | Empty state rendered while the request was in flight | `loading` state defaulting to `true`; depend on the token string, not the session object |
| 9 | Enabling history forced embeddings onto remote pgvector | One setting controlled two unrelated concerns | Added `VECTOR_BACKEND` (`auto`/`chroma`/`pgvector`) |
| 10 | Everything slow — 2.5 min runs, sluggish History | A new DB pool per request (11.4 s); list endpoint shipped every draft; PDF parse 30 s/paper; embed 53 s/paper | Cache the engine; select only listed columns; plain-text PDF extraction; `bge-small` — **153 s → 57 s** |
| 11 | Citation counts always `None` | Semantic Scholar *search* 429'd silently, and matched by **title** where overlap was zero | Look up by **arXiv ID** via the batch endpoint; rank on citations-per-year, log-compressed |
| 12 | `npm install` failed with `ERESOLVE` | `eslint-plugin-react-hooks@4` requires ESLint ≤ 8; project uses ESLint 9 | Upgrade to `@^5.1.0` (**not** `--force`) |

---

## 1. Bibliography contamination

**The flagship debugging story. Learn this one properly.**

### Symptom

Every full-pipeline run ended `verified: false`. Inspecting a rejected draft showed it
citing papers like *"P-nets: Deep polynomial neural networks"* and *"Support-vector
networks"* — **neither of which appeared anywhere in that run's `papers` array.**

### Two competing explanations, with opposite fixes

- **(a)** The Supervisor is broken or impossibly strict → the `verified` flag is
  meaningless → *loosen the Supervisor's prompt*.
- **(b)** The Supervisor is correct and something upstream is feeding it bad material →
  *fix retrieval, leave the prompt alone*.

Guessing wrong here would have been catastrophic: loosening the Supervisor's prompt would
have destroyed the project's central claim while appearing to "fix" the problem — every
run would suddenly pass, and the verification would mean nothing.

### The experiment

The Supervisor was tested **in isolation** — hand-written source chunks, hand-written
drafts, no Librarian involved, so retrieval quality could not be a confound. Three
controlled cases against the same two source excerpts:

| Case | Draft | Expected | Result |
|---|---|---|---|
| A | Near-verbatim restatement of the chunks | verified | **verified** ✓ |
| B | Grounded but genuinely paraphrased/synthesised | verified | **verified** ✓ |
| C | Grounded prose + 3 fabricated claims | rejected | **rejected** ✓ |

Case C's notes named each fabrication specifically — *"claims BERT was trained on exactly
4.7 trillion tokens, but this information is not present in the provided source
excerpts"* — rather than hedging vaguely.

**Conclusion: explanation (b).** The Supervisor discriminates correctly. The prompt needed
no change. The rejections had been **correct behaviour on bad input** all along.

> **Why this design is good:** case A tests the trivial pass, case C tests the trivial
> fail, and **case B is the one that matters** — a checker that only passes verbatim
> copies would be useless for a synthesis system. Testing all three rules out both
> "always passes" and "always fails".

### Root cause

The Librarian indexes the **entire** parsed PDF, including each paper's own bibliography.
A reference list is prose-like enough to survive chunking and score respectably on
embedding similarity, so reference-list chunks reached the top-15 context. The Synthesizer,
seeing plausible paper titles in its context, naturally cited them — and the Supervisor
rightly refused to verify claims attributed to papers that were never retrieved.

**The report had already anticipated this.** §3.3.2 specifies *"Layout Analysis: stripping
headers, footers, and page numbers."* It simply hadn't been implemented. **Unimplemented
spec, not a design flaw** — a meaningful distinction.

A second contributing factor: tests used 1–3 papers with `RETRIEVAL_TOP_K=15`. Selecting
15 chunks from a single ~179-chunk paper doesn't *select* the best material, it scrapes
the bottom of one document.

### Fix and evidence

Four conservative, position-guarded rules in `strip_non_content()` plus a safety guard
(see [04 — Ingestion](04-ingestion-and-retrieval.md#strip_non_content--the-most-important-function-in-the-ingestion-layer)).

Measured over 8 real arXiv papers: **bibliography entries 522 → 4 (99.2% removed)**, total
chunks down ~25%, every paper now ending on genuine content.

### Outcome — confirmed end-to-end

```
Librarian:   fetched 3 papers, retrieved 15 chunks
Skeptic:     extracted 6 critique notes
Synthesizer: drafted review (iteration 1)
Supervisor:  verified draft
→ verified: TRUE   (HTTP 200 in 153 s)
```

**`verified: true` on the first iteration, with 0 of 3 inline citations ungrounded.** First
time any run had passed. This retired the fear that a strict Supervisor might never approve
anything.

### Residual risk (state it — don't oversell the fix)

- 4 bibliography entries still survive corpus-wide (entries lacking a year, or not in list
  form). Judged not worth further tuning against the risk of over-matching real prose.
- The small-corpus factor was **not** separately fixed — stripping alone proved sufficient
  at 3 papers. Whether retrieval quality holds at 20–30 papers is **untested**.
- One passing run is not a guarantee. Expect some legitimate `verified: false` outcomes —
  that is the system working, not failing.

---

## 2. `arxiv` v4 silently broke every PDF download

**Symptom.** The first ingestion spike reported 5 papers found but `pdf_path=None` for all
of them — no error, no traceback.

**Cause.** `requirements.txt` said `arxiv>=2.1.0`; pip resolved `4.0.1`, which **removed
`Result.download_pdf()`** entirely. The resulting `AttributeError` was swallowed by a
deliberately broad `except Exception: pdf_path = None` intended to tolerate an occasional
failed download.

**Fix.** Download `result.pdf_url` directly via `httpx.stream`, and raise the requirement
floor to `arxiv>=4.0.0` so a fresh install can't silently regress.

> **Lesson:** a soft-fail `except` around a third-party call is the right shape for
> "nice to have" failures — but it also **hides breaking API changes**. Where a fallback
> path exists, it needs an occasional un-silenced smoke test, otherwise "degraded" and
> "broken" look identical from the outside.

---

## 3. A "hang" that was never a hang

**Recorded deliberately as a mis-diagnosis.** This is a great story because it shows you
correct yourself with evidence.

**Symptom.** Two verification runs appeared frozen: 8+ minutes, no new log lines past the
embedding-model load, while `GET /health` kept returning 200 throughout.

**Initial (wrong) conclusion.** A Groq API call is stuck. `timeout=60.0` and
`max_retries=2` were added to `get_llm()` in response.

**Actual cause.** Nothing was stuck. Stage-by-stage instrumentation showed the Librarian
completing normally in ~108 s:

| Stage | Time |
|---|---|
| arXiv fetch + PDF download | 1.4 s |
| `parse_pdf_to_text` (124,622-char paper) | **25.1 s** |
| `get_vectorstore` (loads embedding model, first call only) | 8.1 s |
| `delete_collection()` | 0.1 s |
| `add_documents()` — embedding 179 chunks on CPU | **57.7 s** |
| `similarity_search(k=15)` | 0.1 s |

**Two things created the illusion:**

1. **uvicorn's access log only prints on request *completion***, so an in-progress request
   produces no output at all.
2. **`/health` stayed responsive** because graph nodes run in a thread-pool executor,
   leaving the async event loop free.

The client-side `curl -m 150` limit was simply shorter than a genuine run — and each
abandoned request left the server still working, **still consuming Groq tokens**. A later
run with a generous timeout returned HTTP 200 in **155 s**.

The `timeout` on `get_llm()` was kept — bounding a load-bearing external call is correct
regardless — but it is **recorded honestly as having fixed nothing that was actually
broken.**

> **Lesson:** "no output" is not evidence of a hang; it is evidence of no *logging*. The
> instrumented rerun replaced a confident wrong answer with a measured right one — and
> surfaced the genuinely important finding below.

---

## 4. CPU embedding collides with the Groq free tier

Two constraints discovered together, both of which shape deployment.

**Latency.** ~110 s of a single query is spent parsing and embedding **before any agent
reasoning begins**. Implications: the SSE endpoint stops being a nice-to-have (a user
staring at a blank 2–4 minute POST assumes the app is broken), and free-tier hosting
proxy timeouts may be shorter than a full run.

**Token budget.** Groq's free tier limits `llama-3.3-70b-versatile` on two axes:

- **12,000 tokens/minute.** 15 chunks × ~1000 chars fed to three agents ≈ 12,000 tokens —
  a *single* query nearly exhausts the per-minute budget. Survivable; it just serialises
  requests.
- **100,000 tokens/day.** **Not survivable as-is.** At ~12k tokens/query (more with
  retries), the free tier affords **~8 complete queries per day**. A single day of
  development testing exhausted it: a 4-paper run failed at the Supervisor with
  `Used 99,999 / Limit 100,000`, after the other three agents had all completed.

This promoted the model choice from *optimisation* to **blocking decision** — a live demo
could plausibly run out of quota mid-presentation.

**Applied fix:** Skeptic and Supervisor → `llama-3.1-8b-instant` via a new
`groq_model_fast` setting; Synthesizer keeps 70B. Measured headroom: 8B allows 14,400
requests/day vs 1,000 for 70B, **on a separate quota bucket** — roughly tripling 70B
capacity (~8 → ~24 full queries/day) while moving two of three calls off that budget
entirely.

**An option deliberately rejected:** a second Groq API key from a *different account* was
offered to work around the daily cap. Not adopted — multi-account quota circumvention
breaches Groq's terms and is a poor foundation for a system intended to be deployed
publicly. It also proved unnecessary. **Mention this if asked about constraints; turning
down the easy-but-wrong workaround is a good signal.**

---

## 5. Supabase's direct database host is IPv6-only

**Symptom.** `psycopg.OperationalError: failed to resolve host 'db.<ref>.supabase.co':
[Errno 11001] getaddrinfo failed` — DNS *resolution* failure, not a refused connection.

**Cause.** The connection string offered by default in the Supabase dashboard uses the
direct-connection host, which is **IPv6-only** unless the paid IPv4 add-on is enabled. On
an IPv4-only network it cannot resolve at all.

**Fix.** Use the **Session pooler** string instead (Project Settings → Database →
Connection string → Session pooler), which resolves over IPv4 via Supavisor. Confirmed
against PostgreSQL 17.6. Not a code fix — a documented setup step, because it is entirely
non-obvious from the error message.

**Related.** The pasted URI uses `postgresql://`, but the project installs `psycopg` (v3),
not `psycopg2`. SQLAlchemy defaults to psycopg2 for that scheme and fails with a confusing
*"no module named psycopg2"*. `config.database_url_psycopg` rewrites the scheme so a string
pasted straight from the dashboard works unmodified.

> **Reading the error carefully mattered:** "failed to resolve" is a DNS problem, which
> pointed at the *host*, not at credentials, firewall or SSL. Most people would have
> started by re-checking the password.

---

## 6. Stale vector-store collections leaking across runs

**Symptom.** A draft cited *"PyramidTNT"* — a paper fetched in an *earlier* test run with a
different `max_results`, absent from the current run's `papers` array entirely.

**Cause.** Collections are keyed by a slug of the query text, and `add_documents()` only
appends. Re-running the same query accumulated chunks from every previous run.

**Fix.** `librarian_node` calls `delete_collection()` before ingesting, so a query's corpus
is always exactly what that invocation fetched — keeping `papers` and `retrieved_chunks`
consistent **by construction**.

> **Lesson:** this bug was only visible because the API response exposed **both** the
> citations and the paper list, making the contradiction checkable. **It would have been
> invisible in a UI that only rendered the draft.** Designing the response so
> inconsistencies are *detectable* is a real engineering practice.

---

## 7. History was permanently empty — nothing ever wrote to it

**Symptom.** `select count(*) from research_sessions` returned 0, however many queries were
run.

**Cause.** A gap in the *design*, not a bug in any function. The Research page streams from
`/api/research/stream`, which is anonymous and never persists. The only endpoint that wrote
to the table was `POST /api/history` — and **nothing in the frontend ever called it.**

Compounding it, that endpoint had been written to **re-run the entire graph** and save the
result. Calling it after a completed run would have repeated several minutes of work and a
full round of LLM tokens to save something already in hand.

**Fix.** `POST /api/history` now accepts a **finished** run and just persists it. The
frontend calls it from the stream's `done` handler, only when signed in, treating failure
as non-fatal. The UI states plainly when a result is *not* being saved.

**Verified** by direct round-trip against Supabase: rows persist with JSON `papers` intact,
and a query scoped to one `user_id` does not return another user's rows.

> **Lesson:** every individual piece worked — the table, the endpoints, the page, the auth
> dependency. **Nothing connected them.** Component-level checks would all have passed;
> only asking *"has a row ever actually been written?"* exposed it. This is the argument
> for end-to-end tests in one sentence.

---

## 8. History *still* looked empty after saving started working

**Diagnosis worth recording**, because every server-side check passed:

1. Database contained the row, scoped to the correct `user_id`. ✓
2. `POST /api/history` → 200; `GET /api/history` → 200, ten times. ✓
3. Calling the API directly with a real access token returned the row. ✓
4. The browser's own network tab showed the row **arriving in the page**. ✓

So the data reached the browser and still wasn't displayed. Instrumenting the component
with a render log answered it immediately:

```
render, sessions = 1     ← data arrived and rendered
received true 1 {0: Object}
render, sessions = 1
render, sessions = 0     ← state reset
render, sessions = 0
```

**Two compounding causes:**

- The effect depended on the whole `session` **object**. `supabase-js` emits a new session
  object on every auth event, so the effect re-ran repeatedly, refetching (3+ requests per
  visit) and resetting state.
- More importantly, the empty state rendered whenever `sessions.length === 0` — **including
  while a request was in flight**. "Nothing saved" and "not loaded yet" were visually
  identical.

**Fix.** A `loading` state initialised to `true`; depend on `session?.access_token` (a
stable string); an `ignore` flag so a superseded response can't overwrite newer state. Also
fixed a timezone bug (`created_at + "Z"`).

> **Lesson:** *"No results" is a claim about data, and a UI should only make it once it has
> data to speak for.* Note also that the bug was **invisible from the server** — four
> consecutive 200s with correct bodies, while the user saw nothing.

---

## 10. Everything was slow — and the suspected cause was wrong

**The best "measure, don't guess" story in the project.**

**Approach: measured before changing anything.** The intuitive culprit — the LLM calls —
turned out to be almost irrelevant.

### History page: a fresh connection pool on every request

| Operation | Time |
|---|---|
| `select 1` round-trip to Supabase | 1.8 s |
| History query *without* drafts (2 rows) | 0.16 s |
| History query *with* drafts (2 rows) | 0.87 s |
| **SQLAlchemy first engine connection** | **11.4 s** |

`get_session_factory()` called `create_engine()` per request, so **every** history call
built a new connection pool and paid a full TLS handshake to a remote instance. Fixed by
caching the engine per URL with `pool_pre_ping`. Result: 9.4 s on the first call, then
~1.3–2.1 s.

Separately, the list endpoint selected `draft` — a full literature review — for every row,
purely to render a list of titles. Now it selects only displayed columns, with
`GET /api/history/{id}` fetching the draft on demand.

### Research runs: PDF parsing, not the LLM

| Stage (one 124k-char paper) | Before | After |
|---|---|---|
| PDF parse | **30.7 s** (PyMuPDF4LLM) | **0.6 s** (plain PyMuPDF) |
| Embedding 147 chunks | **53.4 s** (bge-base, 768d) | **19.7 s** (bge-small, 384d) |

Across 25 papers, parsing went from roughly twelve minutes to **3.6 s total**.

**Result: a 3-paper run went from 153 s to 57 s (2.7×) with quality unchanged** —
`verified: true` on the first iteration, 0 of 3 citations ungrounded.

**Not fixable in code:** the Supabase project is in `ap-northeast-1` (Tokyo) while the user
is in India, making a bare round-trip cost ~1.8 s. Recreating in `ap-south-1` (Mumbai)
would cut this substantially; **region cannot be changed after creation.** A deployment
lesson learned the expensive way.

> **Lesson:** the suspected bottleneck (LLM inference) was a minor share of total time.
> Parsing and embedding — steps that *feel* like preprocessing rather than work —
> dominated. Timing each stage took a few minutes and redirected the entire effort.

---

## 11. Citation ranking was broken in two independent ways

**Both failures were silent.**

1. The Semantic Scholar **search** endpoint returned **429 Too Many Requests** (the public
   endpoint is aggressively rate-limited without a key), swallowed by
   `except httpx.HTTPError: return []`. Every paper carried `citation_count=None`.
2. **The approach could not have worked regardless.** It ran a *separate* Semantic Scholar
   search and matched results to arXiv papers **by title**. The two services rank
   differently, so they return different papers — measured title overlap on a real query
   was **zero**.

The second point is the interesting one: fixing only the 429 would have produced a system
that appeared to work while attaching essentially random citation counts.

**Fix.** Rebuilt around the Semantic Scholar **batch endpoint keyed by arXiv ID**, which
resolves exactly and fetches the whole candidate set in one request. Verified: *Attention
Is All You Need* returns 187,789 citations / 20,485 influential.

---

## 12. npm peer-dependency conflict

`npm install` failed with `ERESOLVE` — `eslint-plugin-react-hooks@^4.6.2` declares a peer
dependency on ESLint ≤ 8, while the project uses ESLint 9. Resolved by moving to
`eslint-plugin-react-hooks@^5.1.0`.

Recorded only because `--force` / `--legacy-peer-deps` is the tempting shortcut here and
would have left a **genuinely broken lint setup** in place — the plugin would install but
not work against ESLint 9's flat config.

---

## The meta-lessons

If you remember nothing else from this chapter, remember these five:

1. **When two explanations imply opposite fixes, design an experiment that distinguishes
   them.** Don't guess. (#1)
2. **"No output" means no logging, not no progress.** Instrument before concluding. (#3)
3. **Measure before optimising.** The suspected bottleneck was wrong by an order of
   magnitude. (#10)
4. **Soft-fail `except` blocks hide breaking changes.** "Degraded" and "broken" look
   identical from outside. (#2, #11)
5. **Component tests all passing doesn't mean the system works.** Nothing connected the
   pieces. (#7)
