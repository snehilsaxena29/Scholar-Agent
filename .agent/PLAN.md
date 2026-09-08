# PLAN.md — Build Order & Verification

Work top to bottom. Don't start a phase until the previous one's verification steps
actually pass — a phase "looking done" on read-through isn't the same as verified.

## Phase 0 — Accounts & secrets (you, not Claude)

Blocking prerequisite for everything past Phase 1. Nothing to verify in code yet.

- [x] Groq account + API key → `backend2/.env` as `GROQ_API_KEY`
- [x] Supabase project created
- [x] Supabase → Settings → API: URL + anon key → `backend2/.env` and `frontend2/.env`
- [x] Supabase → Database: enable the `vector` extension (v0.8.2, enabled via
      `CREATE EXTENSION IF NOT EXISTS vector`)
- [x] Supabase → Project Settings → Database → Connection string → **Session pooler**
      tab (not the default direct-connection string — that host is IPv6-only and won't
      resolve on most home/office networks). Copy that URI, substitute your DB password,
      → `backend2/.env` as `DATABASE_URL`
- [x] `python -m app.db.models` → `research_sessions` table created

## Phase 1 — Ingestion spike

Goal: prove `fetch -> parse -> chunk -> embed -> retrieve` works end to end before any
agent touches it.

- **Do:** a throwaway script (or a REPL session) that calls `gather_papers`, then
  `parse_pdf_to_text` + `chunk_text` on the first result, then
  `get_vectorstore(...).add_documents(...)` and `.similarity_search(...)`.
- **Verify:**
  - [x] `gather_papers("some real topic")` returns non-empty `PaperRecord`s with titles
        that actually match the query
  - [x] at least one paper has a non-`None` `pdf_path` (i.e. the arXiv download worked)
        — required fixing `arxiv` v4's removal of `download_pdf()`, see WORKLOG
  - [x] `parse_pdf_to_text` on that path returns text, not just the `[parse-failed: ...]` sentinel
        (26,416 chars from a real paper)
  - [x] `similarity_search` returns chunks whose text is topically relevant, read them —
        don't just check the count (returned abstract + related-work passages)
  - [x] confirm `./backend2/data/chroma/` was created (local fallback path is live)

> **Timing note for later phases:** a single query on one large paper spends ~25s
> parsing and ~58s embedding on CPU before any agent runs. Budget ~2-3 min end-to-end
> and set client timeouts accordingly — see WORKLOG's mis-diagnosed-"hang" entry.

## Phase 2 — Librarian only, agents 2-4 stubbed

Skipped the stubbing step — the nodes were already implemented, so Phases 2-4 were
verified together against the real graph instead. Recorded here rather than silently
dropped.

- **Verify:**
  - [x] `POST /api/research` returns `papers` and `retrieved_chunks`-derived content
  - [ ] `/docs` Swagger UI loads and the request/response shapes match `SPEC.md`
        (not yet opened in a browser)

## Phase 3 — Skeptic + Synthesizer, Supervisor stubbed to always verify

- **Verify:**
  - [x] `critique_log` contains actual limitation-style bullet points, not summaries of
        results (6-7 critique notes extracted across test runs)
  - [x] `draft` is thematic, not a paper-by-paper list — confirmed by reading a full
        draft: sectioned by theme (MMR-based summarization, tone biasing, limitations)
  - [x] inline citations in the draft reference paper titles that are in `papers` —
        this initially **failed** (a stale-collection bug let an unrelated paper be
        cited); fixed in `librarian.py`, see WORKLOG. Note the Synthesizer will also
        cite works from a source paper's *own* bibliography; the Supervisor correctly
        rejects those as ungrounded.

## Phase 4 — Supervisor + retry loop (real implementation)

This is the phase most likely to silently misbehave — verify it deliberately, not just
the happy path.

- **Verify:**
  - [x] an ungrounded claim gets `verified: False` with specific correction notes —
        observed organically: an off-topic chunk ("PyramidTNT", a vision paper) was
        retrieved on similarity, and the revised draft explicitly refused to attribute
        it to the query's topic
  - [x] a correctly-grounded draft gets `verified: True` — confirmed by isolating the
        node from retrieval (verbatim draft → verified; paraphrased-but-grounded draft
        → verified; fabricated claims → rejected with specific notes). The Supervisor
        discriminates correctly; full-pipeline `verified: false` results were correct
        behavior on poor retrieval input. See WORKLOG.
  - [x] the loop terminates after `MAX_SUPERVISOR_RETRIES` instead of hanging —
        confirmed: `Synthesizer(1) → Supervisor(reject) → Synthesizer(2) →
        Supervisor(reject) → end`, shipped with `verified: false`
  - [x] `iteration` increments exactly once per Synthesizer call, matches log output

## Phase 5 — Streaming API + frontend wiring

- **Verify:**
  - [x] `GET /api/research/stream?query=...` emits one `step` event per node followed by
        one `done` event — confirmed with timestamps: librarian 21:42:15, skeptic
        21:42:21, synthesizer 21:42:24, supervisor 21:42:37, done 21:42:37. Keep-alive
        pings hold the connection open during the long Librarian stage.
  - [x] `npm run dev` in `frontend2`, submit a query on `/`, confirm the live agent trace
        updates node-by-node (not all at once at the end)
  - [ ] the "unverified" badge renders when a draft fails verification — **not yet
        forced**; runs now pass verification, so this path needs deliberate triggering

> **Default corpus size lowered to 3 papers** (`DEFAULT_MAX_RESULTS` in
> `frontend2/src/lib/api.js`). The API's own default of 10 meant a 10+ minute wait at
> ~1 min of CPU embedding per paper. This trades against the report's 20-30 paper target
> (§1.4.3) and should be raised once embedding is faster, not left as the final answer.

> **UX note:** a node only emits its log line after it *finishes*, and the Librarian runs
> ~1-2 minutes. `AgentTrace` therefore renders the currently-running agent explicitly
> (with an elapsed timer) rather than showing only completed steps — otherwise the first
> two minutes look like a hung page.

## Phase 6 — Auth + history

- **Verify:**
  - [ ] sign up a test account on `/signup`, confirm it appears in Supabase's Auth
        dashboard
  - [ ] `python -m app.db.models` creates `research_sessions` — confirm the table exists
        in Supabase's Table Editor
  - [ ] `POST /api/history` with a valid bearer token saves a row scoped to that user
  - [ ] a second test account's `GET /api/history` does **not** see the first account's rows

## Phase 7 — Deploy

- **Verify:**
  - [ ] `backend2` builds via its `Dockerfile` locally: `docker build` + `docker run`,
        hit `/health`
  - [ ] deployed backend's `/api/research` works from a `curl` outside your machine
  - [ ] `frontend2` deployed to Vercel with `VITE_API_BASE_URL` pointed at the deployed
        backend — a full query works from the public URL, not just localhost
  - [ ] CORS is `FRONTEND_ORIGIN` = the real deployed frontend origin, not `localhost`
        and not `*`

## Phase 8 — RAGAS evaluation + explainable RAG

Built ahead of Phase 7 (deploy) because both are promised in the report/deck and are the
strongest material for the viva.

- **Verify:**
  - [x] Faithfulness, Answer Relevance, Context Precision, Context Recall computed per
        the report's chapter 3.6 — implemented in `app/eval/metrics.py`, exposed at
        `POST /api/evaluate`. First run: 0.75 / 0.821 / 0.80 / 0.75.
  - [x] Explainable RAG (deck slide 13): each sentence linked to the source passage that
        informed it, shown in the UI — verified in the browser, 19/19 sentences linked
        with the source snippet displayed on click.
  - [x] Evidence linking rejects unsupported sentences rather than pairing them with a
        weak match (synthetic fabricated sentence scored 0.527, below the 0.55 threshold)
  - [ ] Metrics computed over a **set** of test queries, not one — a single run is an
        anecdote. Needs a small fixed query set and a script to average across it.
  - [ ] A hand-labelled ground-truth set, so Context Recall can be the real metric rather
        than the claims-covered proxy currently used.

> **Known discrepancy, deliberately not "fixed":** the Supervisor can return
> `verified: true` on a draft the evaluator scores at 0.75 faithfulness. The two judge at
> different granularities (holistic vs. 20 atomic claims) and are independent by design.
> See WORKLOG for the reasoning — this is defensible, not a defect.

## Worklog discipline

Whenever a phase requires a judgment call the docs don't already answer (a library
version conflict, a prompt tweak, a schema change), **do not just make the call
silently**: state it in your response, and append a dated entry to `WORKLOG.md` with
the decision and why. Keep entries short — this is a log, not a essay.
