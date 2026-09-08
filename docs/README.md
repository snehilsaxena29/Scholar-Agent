# Scholar-Agent — Project Documentation

Complete technical documentation for **Scholar-Agent**, a multi-agent literature-review
system that turns a research question into a *verified*, cited literature review.

Final-year B.Tech project — MMMUT Gorakhpur, Dept. of IT & CA.

---

## How to read this

If you have **20 minutes** before an interview, read in this order:

1. [01 — Project Overview](01-project-overview.md) — what it does and why it exists
2. [03 — The Four Agents](03-the-four-agents.md) — the core of the system
3. [11 — Interview Prep](11-interview-prep.md) — the Q&A you will actually be asked

If you have **two hours**, read everything in order.

---

## Table of contents

| # | Document | What it covers |
|---|---|---|
| 01 | [Project Overview](01-project-overview.md) | Problem, solution, scope, elevator pitch, what makes it novel |
| 02 | [Architecture](02-architecture.md) | Three layers, the LangGraph state machine, request lifecycle, repo layout |
| 03 | [The Four Agents](03-the-four-agents.md) | Librarian / Skeptic / Synthesizer / Supervisor + the Evidence node, prompts, routing |
| 04 | [Ingestion & Retrieval](04-ingestion-and-retrieval.md) | fetch → parse → chunk → embed → vector store → retrieve, paper ranking |
| 05 | [Backend, API, Auth & Data](05-backend-api-auth-data.md) | FastAPI endpoints, SSE streaming, Supabase auth, Postgres schema |
| 06 | [Frontend](06-frontend.md) | React app, live agent trace, annotated report, export pipeline |
| 07 | [Evaluation & Explainability](07-evaluation-and-explainability.md) | RAGAS-style metrics, evidence linking, measured numbers |
| 08 | [Engineering Decisions](08-engineering-decisions.md) | Every non-obvious choice and the reasoning behind it |
| 09 | [Problems & Debugging](09-problems-and-debugging.md) | The 12 real bugs, how each was diagnosed, what was learned |
| 10 | [Setup, Run & Deploy](10-setup-run-deploy.md) | Local dev, env vars, Docker, Render/Vercel |
| 11 | [Interview Prep](11-interview-prep.md) | Likely questions with model answers, numbers to memorise, weak spots |

---

## The 30-second version

> A user asks a research question. Four LLM agents, wired as a **cyclic** LangGraph state
> machine, cooperate over a single shared state object:
>
> - **Librarian** fetches papers from arXiv (ranked by relevance *and* citation impact),
>   parses the PDFs, chunks and embeds them locally, and retrieves the top-15 most
>   relevant passages.
> - **Skeptic** reads those passages adversarially and extracts stated limitations, gaps
>   and threats to validity — not results.
> - **Synthesizer** drafts a thematic literature review from the passages plus the
>   critique.
> - **Supervisor** fact-checks every claim in the draft against the source passages. If a
>   claim isn't grounded, the draft is **sent back** to the Synthesizer with specific
>   correction notes.
>
> The loop is capped: after the retry budget is exhausted, the draft still ships — but
> flagged `verified: false`, with the Supervisor's objections shown to the user. A final
> non-LLM **Evidence** node links each sentence of the shipped draft back to the source
> passage that supports it.

The system's central claim is not "an LLM wrote a literature review". It is **"an LLM
wrote a literature review, and a second independent process checked it, and you can see
both."**

---

## Fast facts (memorise these)

| Fact | Value |
|---|---|
| Agents | 4 (+1 non-LLM evidence node) |
| Orchestration | LangGraph `StateGraph`, cyclic |
| LLM | Groq — `llama-3.3-70b-versatile` (Synthesizer), `llama-3.1-8b-instant` (Skeptic, Supervisor) |
| Embeddings | `BAAI/bge-small-en-v1.5`, local, CPU, 384-dim |
| Retrieval | top-K = 15, cosine similarity |
| Chunking | 1000 chars / 200 overlap, recursive character splitter |
| Vector store | local Chroma (dev) / pgvector on Supabase Postgres (prod) |
| Retry cap | `MAX_SUPERVISOR_RETRIES = 2` → at most 2 Synthesizer drafts per run |
| Run time | ~57 s for a 3-paper query (down from 153 s after optimisation) |
| Measured metrics | faithfulness 0.75, answer relevance 0.821, context precision 0.80 |
| Bibliography contamination removed | 522 → 4 entries across 8 papers (99.2%) |

---

## Source-of-truth files in the repo

This documentation is derived from, and consistent with, the project's own design docs:

- `CLAUDE.md` — hard constraints and locked stack
- `.agent/SPEC.md` — architecture, state schema, API surface
- `.agent/AGENTS.md` — exact agent contracts and prompts
- `.agent/CONVENTIONS.md` — coding and security rules
- `.agent/PLAN.md` — build order and per-phase verification
- `.agent/WORKLOG.md` — dated log of judgment calls
- `.agent/PROBLEMS_FACED.md` — problem write-ups with evidence

Where this documentation and the code disagree, **the code wins** — see
[08 — Engineering Decisions](08-engineering-decisions.md#documented-drift-between-docs-and-code)
for the two places where the design docs have drifted from the implementation.
