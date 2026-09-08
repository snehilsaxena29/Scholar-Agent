# 01 — Project Overview

## The problem

Writing a literature review is the most labour-intensive, least intellectually rewarding
part of research. A researcher must:

1. Find the relevant papers among millions of candidates.
2. Read each one and extract not just what it claims, but what it *fails* to establish.
3. Synthesise them into a themed narrative rather than a paper-by-paper list.
4. Ensure every sentence is actually supported by a real source.

Step 4 is where naïve LLM tools break. A general-purpose chatbot asked for a literature
review will produce fluent, well-structured, **confidently fabricated** prose: invented
paper titles, invented statistics, invented findings. This is not a prompt-engineering
failure — it is what a next-token predictor does when it has no grounding and no checker.

Retrieval-Augmented Generation (RAG) improves this by putting real source text into the
prompt. It does not solve it. A single-shot RAG system still:

- **cannot detect its own hallucinations** — nothing checks the output against the input;
- **is uncritically positive** — it summarises what papers claim, not what they admit
  they failed to show;
- **is a black box** — the user sees a finished answer, not the reasoning that produced
  it, and has no way to audit any individual sentence.

## The solution

Scholar-Agent replaces one LLM call with **a small society of specialised agents that
check each other's work**, wired as a *cyclic* graph rather than a linear pipeline.

```
                 ┌──────────────────────────────────────────┐
                 │                                          │
  question ──► Librarian ──► Skeptic ──► Synthesizer ──► Supervisor ──► Evidence ──► review
                                             ▲                │
                                             │   not grounded │
                                             └────────────────┘
                                              (capped at 2 drafts)
```

Four distinct roles, each with its own prompt, temperature and model:

| Agent | Role | Why it exists |
|---|---|---|
| **Librarian** | Gatekeeper + retriever | Nothing enters the system that wasn't actually fetched and read |
| **Skeptic** | Adversarial reviewer | Forces a *critical* review, not a promotional summary |
| **Synthesizer** | Lead author | The only agent that writes user-facing prose |
| **Supervisor** | Fact-checker | The gate the draft must pass before it ships |

Plus a fifth, non-LLM node:

| **Evidence** | Explainability | Links every shipped sentence to the passage that supports it |

## What makes it defensible (the "novelty")

Four things, in order of how much they matter in a viva:

### 1. The verification loop is a real control-flow cycle, not a prompt

The Supervisor doesn't append a disclaimer — it returns a routing decision. When it
rejects a draft, LangGraph's conditional edge sends execution *back* to the Synthesizer
with the specific unsupported claims attached. The Synthesizer then rewrites the whole
review. This is a state machine, and it is the thing a linear RAG chain fundamentally
cannot do.

### 2. Failure is a first-class outcome

The loop is capped at `MAX_SUPERVISOR_RETRIES`. When the cap is hit, the system **does
not hang, does not error, and does not pretend**. It ships the draft with
`verified: false`, plus the Supervisor's specific objections, and the UI renders an amber
warning listing them. Honest degradation was designed in, not bolted on.

### 3. Adversarial critique is a separate agent, not a bullet in the writer's prompt

Asking one model to "write a balanced review including limitations" gets you a token
paragraph of hedging. Running a dedicated agent at temperature 0.2 whose *only*
instruction is "do NOT summarize results — hunt for admitted weaknesses" produces
material the writing agent then has to incorporate. Separation of concerns applied to
prompting.

### 4. Explainable RAG

Every substantive sentence in the final review is matched (by embedding cosine
similarity) to the retrieved passage that best supports it, and shown inline: grounded
sentences are underlined and reveal their source passage on click; sentences with no
sufficiently similar passage are highlighted amber. The claim "this is grounded" becomes
checkable rather than something the user takes on trust.

## Scope

### In scope (v1 — built)

- arXiv + Semantic Scholar as sources (no paywalled APIs)
- Text-only PDFs
- Single research run at a time; exactly four fixed agents (no dynamic fan-out)
- Email/password auth via Supabase, per-user saved history
- PDF / Markdown / BibTeX export
- RAGAS-style evaluation harness (`POST /api/evaluate`)
- Explainable RAG evidence trail

### Explicitly out of scope (v1)

Deliberately deferred — these are the report's own "Future Scope" items:

- Multimodal RAG / vision-language understanding of figures, diagrams, proofs
- Authenticated access to IEEE Xplore / Scopus / Web of Science
- Human-in-the-loop critique refinement / reward-model training
- Persistent background agents monitoring new pre-prints
- Zotero / Mendeley / Overleaf integrations

Knowing what you *chose not to build*, and why, is worth as much in an interview as what
you built.

## Locked technology stack

The stack is fixed by `CLAUDE.md` — substitutions require an explicit decision.

**Backend:** Python 3.11+ · FastAPI · LangGraph · `langchain-groq` · `sentence-transformers`
· PyMuPDF / PyMuPDF4LLM · pgvector (Supabase Postgres) with local Chroma fallback ·
SQLAlchemy · Supabase Auth

**Frontend:** React 18 · Vite · Tailwind CSS · `react-markdown` · `supabase-js` ·
React Router

**Deployment:** Vercel (frontend) + Render or Fly.io via Docker (backend) + Supabase
(Postgres, pgvector, Auth)

**Deliberately not used:**

| Rejected | Why |
|---|---|
| Marker (PDF parsing) | Pulls a full torch + OCR pipeline; heavy to deploy for marginal fidelity gain over PyMuPDF |
| Streamlit / Chainlit | Fast to prototype, awkward once auth + per-user history + custom UI are needed |
| Hand-rolled JWT/bcrypt auth | The v1 scaffold did this; Supabase Auth is the same project as the DB and removes a whole attack surface |
| `ragas` pip package | Outside the locked stack; brings its own LLM/embedding adapters and would cost far more tokens than the batched direct implementation |
| Local Ollama as primary LLM | Most students have no GPU that runs a 70B model usably; Groq's free tier is fast enough to *be* the product |

## Repository layout

```
FY-Proj/
├── backend/        ← FROZEN v1 scaffold. Never edited, never imported from.
├── frontend/       ← FROZEN v1 scaffold.
├── backend2/       ← the real backend
├── frontend2/      ← the real frontend
├── .agent/         ← design docs (SPEC, AGENTS, CONVENTIONS, PLAN, WORKLOG, PROBLEMS_FACED)
├── docs/           ← this documentation
└── CLAUDE.md       ← hard constraints + locked stack
```

`backend/` and `frontend/` are the abandoned first attempt (custom JWT auth, SQLite,
a different graph). They are kept for history and are intentionally frozen. **All real
work is in `backend2/` and `frontend2/`.** If asked why there are two of each, that's the
answer: the v1 approach to auth and persistence was wrong, and it was cleaner to rebuild
than to salvage.
