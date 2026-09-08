# SPEC.md — Scholar-Agent

Source of truth for scope and architecture. `AGENTS.md` implements the agent contracts
this file defines; `CONVENTIONS.md` and `PLAN.md` implement the process around it.

## Product scope (v1)

Given a natural-language research question, produce a themed, cited literature review
that has been checked claim-by-claim against the source papers it was built from, and
show the user the agent trace (not just the final answer) so the verification step is
visible, not a black box.

**In scope for v1:**
- arXiv + Semantic Scholar as sources (no paywalled APIs)
- Text-only PDFs (no figure/table/diagram understanding)
- Single-user-at-a-time research runs (no concurrent multi-agent fan-out beyond the 4 fixed agents)
- Email/password auth via Supabase; per-user history

**Explicitly out of scope for v1** (report's own "Future Scope" section — don't build
these unless asked):
- Multimodal RAG / Vision-Language Models for figures, diagrams, proofs
- Authenticated access to IEEE Xplore / Scopus / Web of Science
- Human-in-the-loop critique refinement / reward-model training
- Persistent background agents monitoring new pre-prints
- Zotero/Mendeley/Overleaf export integrations
- RAGAS evaluation harness (stretch goal, see PLAN.md Phase 8 — build only once the
  core pipeline in Phases 1-5 is stable)

## Architecture

Three layers, matching the report's Fig. 4 / Fig. 8:

```
┌─────────────────────────────────────────────────────────────┐
│  Ingestion Layer   (app/ingestion/)                          │
│  fetch.py -> parse.py -> chunk.py -> embed.py -> vectorstore │
├─────────────────────────────────────────────────────────────┤
│  Orchestration Layer   (app/graph/)                          │
│  LangGraph StateGraph — routes ResearchState between agents  │
├─────────────────────────────────────────────────────────────┤
│  Inference Layer   (app/graph/llm.py)                        │
│  Groq API (Llama 3.3 70B) — one factory, temperature-parameterized │
└─────────────────────────────────────────────────────────────┘
```

The Orchestration layer is a **cyclic graph**, not a pipeline: Supervisor can route back
to Synthesizer. See `AGENTS.md` for the exact routing condition.

## State schema (`app/graph/state.py`)

This is the "Project Memory" the report describes (2.4.3) — the one object every agent
reads from and writes into.

| Field | Type | Set by | Notes |
|---|---|---|---|
| `query` | `str` | caller | the user's research question, unmodified |
| `max_results` | `int` | caller | how many papers the Librarian fetches |
| `papers` | `list[dict]` | Librarian | `{id, title, authors, url, citation_count}` per paper |
| `retrieved_chunks` | `list[dict]` | Librarian | `{text, paper_id, paper_title}`, top-K by cosine similarity |
| `critique_log` | `list[str]` | Skeptic | bullet-point limitation/gap notes |
| `draft` | `str` | Synthesizer | the literature review, markdown, inline `(Paper Title)` citations |
| `verified` | `bool` | Supervisor | whether every claim traced to a source chunk |
| `correction_notes` | `list[str]` | Supervisor | only populated when `verified` is `False` |
| `iteration` | `int` | Synthesizer | increments each draft; caps the retry loop |
| `logs` | `list[str]` | every node | append-only (`operator.add` reducer) — this is what SSE streams to the frontend |

## API surface (`app/main.py`)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | none | liveness check |
| POST | `/api/research` | none | blocking: run the full graph, return final state |
| GET | `/api/research/stream` | none | SSE: one `step` event per agent, one final `done` event |
| POST | `/api/history` | Supabase bearer token | run research **and** persist it under the caller's `user_id` |
| GET | `/api/history` | Supabase bearer token | list the caller's past `research_sessions`, newest first |

`/api/research*` are intentionally anonymous — the core demo must work without an
account. Persistence is opt-in via the separate `/api/history` endpoints.

## Data model

**`research_sessions`** (Postgres, `app/db/models.py`) — one row per saved run:
`id (uuid pk)`, `user_id (Supabase auth uid, indexed)`, `query`, `draft`, `verified`,
`papers (jsonb)`, `created_at`.

**Vector store collections** (`app/ingestion/vectorstore.py`) — one Chroma/pgvector
collection per query, named `scholar_<slug(query)>`. This is a v1 simplification: it
means repeated similar queries re-embed rather than share a corpus. Acceptable for now
(the ingestion is "dynamic, generated in real-time" per the report, 3.3) — revisit only
if re-embedding cost becomes a real problem.
