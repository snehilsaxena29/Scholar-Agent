# 02 — Architecture

## Three layers

```
┌───────────────────────────────────────────────────────────────────────┐
│  INGESTION LAYER          backend2/app/ingestion/                     │
│  fetch.py → parse.py → chunk.py → embed.py → vectorstore.py           │
│  arXiv + Semantic Scholar → PDF text → chunks → vectors → retrieval   │
├───────────────────────────────────────────────────────────────────────┤
│  ORCHESTRATION LAYER      backend2/app/graph/                          │
│  LangGraph StateGraph — routes one ResearchState between five nodes    │
│  This layer is CYCLIC. Supervisor can route back to Synthesizer.       │
├───────────────────────────────────────────────────────────────────────┤
│  INFERENCE LAYER          backend2/app/graph/llm.py                    │
│  get_llm(temperature, model) — the single ChatGroq factory             │
└───────────────────────────────────────────────────────────────────────┘
```

Each layer has exactly one entry point, enforced by convention:

- Every LLM client comes from `get_llm()` — [`app/graph/llm.py:18`](../backend2/app/graph/llm.py)
- Every vector-store handle comes from `get_vectorstore()` — [`app/ingestion/vectorstore.py:39`](../backend2/app/ingestion/vectorstore.py)
- Every environment variable is read once, in `Settings` — [`app/config.py:7`](../backend2/app/config.py)

That last rule is why you can answer "where is X configured?" for any X with a single
file. It's also what made the model-split fix (routing two agents to a smaller model) a
two-line change instead of a refactor.

## The state graph

```mermaid
flowchart LR
    START([START]) --> L[Librarian]
    L --> K[Skeptic]
    K --> S[Synthesizer]
    S --> V[Supervisor]
    V -->|verified OR retries exhausted| E[Evidence]
    V -->|not grounded, retries left| S
    E --> END([END])
```

Wired in [`app/graph/build.py:16-40`](../backend2/app/graph/build.py):

```python
graph.add_edge(START, "librarian")
graph.add_edge("librarian", "skeptic")
graph.add_edge("skeptic", "synthesizer")
graph.add_edge("synthesizer", "supervisor")

graph.add_conditional_edges(
    "supervisor",
    route_after_supervisor,
    {"retry": "synthesizer", "end": "evidence"},
)
graph.add_edge("evidence", END)
```

**Two design points worth stating explicitly in an interview:**

1. The `"end"` branch routes to the **Evidence** node, not to `END`. That guarantees the
   sentence→source links are always built against the draft that actually ships — never
   against an intermediate draft that is about to be revised.
2. The graph is compiled **once per process** (`research_graph = build_graph()`).
   LangGraph compiled graphs are stateless and reentrant across invocations; all
   per-request state lives in the `ResearchState` dict passed into `ainvoke`/`astream`.

## The shared state — "Project Memory"

Defined in [`app/graph/state.py`](../backend2/app/graph/state.py). This single `TypedDict`
is the only thing the five nodes share. There is no other channel between them.

| Field | Type | Written by | Purpose |
|---|---|---|---|
| `query` | `str` | caller | the user's question, unmodified |
| `max_results` | `int` | caller | how many papers the Librarian fetches |
| `papers` | `list[dict]` | Librarian | `{id, title, authors, url, citation_count, influential_citation_count, year, venue, score}` |
| `retrieved_chunks` | `list[RetrievedChunk]` | Librarian | `{text, paper_id, paper_title}` — top-K by cosine similarity |
| `critique_log` | `list[str]` | Skeptic | bullet-point limitation/gap notes |
| `draft` | `str` | Synthesizer | the review, markdown, inline `(Paper Title)` citations |
| `verified` | `bool` | Supervisor | did every claim trace to a source chunk |
| `correction_notes` | `list[str]` | Supervisor | populated only when `verified` is false |
| `iteration` | `int` | Synthesizer | increments per draft; caps the retry loop |
| `evidence` | `list[dict]` | Evidence | per-sentence `{sentence, score, source}` |
| `logs` | `Annotated[list[str], operator.add]` | **every** node | append-only; this is what SSE streams |

### The one clever bit: the `logs` reducer

```python
logs: Annotated[list[str], operator.add]
```

Every other field follows LangGraph's default **last-write-wins** semantics: when a node
returns `{"draft": "..."}`, that value replaces whatever was there.

`logs` is annotated with `operator.add`, which tells LangGraph to **merge by
concatenation** instead. So when the Skeptic returns
`{"logs": ["Skeptic: extracted 6 critique notes"]}`, that line is *appended* to the
existing list rather than replacing it.

Without the reducer, each node would wipe the previous node's log line and the frontend's
agent trace would only ever show the last step. This is the single most likely
"do you actually understand LangGraph?" question you will be asked.

### Node return contract

A node returns a **partial dict**, not the whole state. LangGraph merges it in. This is
why nodes are trivially testable — each one is a pure-ish `dict → dict` function:

```python
def skeptic_node(state: ResearchState) -> dict:
    ...
    return {
        "critique_log": critique_lines,
        "logs": [f"Skeptic: extracted {len(critique_lines)} critique notes"],
    }
```

## Request lifecycle — what actually happens

Take `GET /api/research/stream?query=RAG+hallucination&max_results=3`:

| # | Stage | Where | Approx. cost |
|---|---|---|---|
| 1 | Build `initial_state(query, max_results)` | `build.py:47` | instant |
| 2 | arXiv metadata search for `3 × 3 = 9` candidates | `fetch.py:57` | ~1 s |
| 3 | Semantic Scholar batch lookup by arXiv ID (impact metrics) | `fetch.py:79` | ~0.5 s, best-effort |
| 4 | Rank candidates (`0.7 × relevance + 0.3 × impact`), keep top 3 | `fetch.py:136` | instant |
| 5 | Download 3 PDFs (cached on disk between runs) | `fetch.py:43` | ~1 s |
| 6 | Parse each PDF → text, strip references/front-matter/page numbers | `parse.py:112` | ~0.6 s/paper |
| 7 | Chunk to 1000/200 | `chunk.py:12` | instant |
| 8 | **Delete** the query's old collection, re-embed all chunks | `librarian.py:49` | ~20 s/paper (CPU) |
| 9 | `similarity_search(query, k=15)` | `librarian.py:59` | ~0.1 s |
| | → `step` event: *"Librarian: fetched 3 papers, retrieved 15 chunks"* | | |
| 10 | Skeptic LLM call (8B, temp 0.2) over all 15 chunks | `skeptic.py:33` | ~5 s |
| | → `step` event | | |
| 11 | Synthesizer LLM call (70B, temp 0.7) over chunks + critique | `synthesizer.py:41` | ~10 s |
| | → `step` event | | |
| 12 | Supervisor LLM call (8B, temp 0.2) over chunks + draft | `supervisor.py:31` | ~8 s |
| | → `step` event | | |
| 13 | Route: verified → Evidence; rejected + retries left → back to 11 | `supervisor.py:54` | |
| 14 | Evidence node: embed every draft sentence, cosine-match to chunks | `evidence.py:54` | ~2 s, **no LLM** |
| | → `step` event | | |
| 15 | `done` event with `{draft, verified, papers, correction_notes, critique_log, evidence}` | `main.py:291` | |

**Total: ~57 s for 3 papers.** The dominant cost is step 8 — CPU embedding — not the LLM
calls. That surprised the team and is a good story to tell (see
[09 — Problems](09-problems-and-debugging.md#10-everything-was-slow--and-the-suspected-cause-was-wrong)).

## Why the SSE stream exists at all

A synchronous `POST /api/research` blocks for 1–3 minutes with zero output. Users
interpret that as a crash. Worse, node execution happens in a thread-pool executor, so
`/health` keeps returning 200 the whole time — from the outside, "working hard" and
"hung" are indistinguishable.

`GET /api/research/stream` fixes this by emitting one `step` event per completed node.
The implementation ([`main.py:257-305`](../backend2/app/main.py)) uses LangGraph's
`astream(state, stream_mode="updates")`, which yields `{node_name: partial_state}` after
each node returns. The handler **folds each partial update into a running copy** of the
state:

```python
async for event in research_graph.astream(state, stream_mode="updates"):
    for node_name, partial_state in event.items():
        for key, value in partial_state.items():
            if key == "logs":
                state["logs"] = state.get("logs", []) + value   # mirror the reducer
            else:
                state[key] = value
        yield {"event": "step", "data": json.dumps({...})}
```

That fold is why the final `done` event can carry the complete result **without invoking
the graph a second time**. Re-running would double the cost of a 60-second, token-metered
operation.

### Three SSE event types

| Event | Payload | When |
|---|---|---|
| `step` | `{node, logs}` | after each node completes |
| `done` | `{draft, verified, papers, correction_notes, critique_log, evidence}` | once, at the end |
| `failed` | `{message}` | on any exception, with a human-readable cause |

**The `failed` name is deliberate.** The browser's `EventSource` API routes a server
event *named* `error` into its own `onerror` handler, where the payload is inaccessible —
so a message sent as `error` would be silently swallowed and the user would see a generic
"connection lost". Naming it `failed` keeps the real cause (almost always a Groq rate
limit) reachable. This is a genuinely non-obvious browser-API detail and makes a good
answer to "tell me about a subtle bug you hit".

## File-by-file map

```
backend2/app/
├── main.py                    FastAPI app: /health, /api/research, /api/research/stream,
│                              /api/evaluate, /api/history (GET/POST), /api/history/{id}
├── config.py                  Settings — the ONLY place env vars are read
├── graph/
│   ├── state.py               ResearchState TypedDict + logs reducer
│   ├── llm.py                 get_llm(temperature, model) — the only ChatGroq factory
│   ├── build.py               StateGraph wiring + initial_state()
│   └── nodes/
│       ├── librarian.py       Agent A — no LLM; ingestion + retrieval
│       ├── skeptic.py         Agent B — 8B @ 0.2
│       ├── synthesizer.py     Agent C — 70B @ 0.7
│       ├── supervisor.py      Agent D — 8B @ 0.2, + route_after_supervisor()
│       └── evidence.py        Node E — no LLM; sentence→source linking
├── ingestion/
│   ├── fetch.py               arXiv search, Semantic Scholar enrichment, ranking, download
│   ├── parse.py               PDF → text + strip_non_content() layout analysis
│   ├── chunk.py               RecursiveCharacterTextSplitter 1000/200
│   ├── embed.py               HuggingFaceEmbeddings factory (cached)
│   └── vectorstore.py         Chroma / PGVector factory, per-query collections
├── auth/dependencies.py       current_user — Supabase bearer-token verification
├── db/models.py               research_sessions table + cached engine/session factory
└── eval/
    ├── metrics.py             RAGAS-style: faithfulness, relevance, precision, recall
    └── evidence.py            link_evidence() — cosine sentence→chunk matching

frontend2/src/
├── main.jsx                   BrowserRouter + AuthProvider
├── App.jsx                    routes: / (Research), /login, /signup, /history (protected)
├── pages/
│   ├── Research.jsx           query box, SSE wiring, elapsed timer, best-effort save
│   ├── History.jsx            past sessions list + on-demand draft fetch
│   ├── Login.jsx / Signup.jsx supabase-js auth calls
├── components/
│   ├── AgentTrace.jsx         live pipeline view incl. the currently-running agent
│   ├── ReportView.jsx         verified/unverified badge, sources, critique panel
│   ├── AnnotatedReport.jsx    inline explainable RAG over ReactMarkdown
│   ├── EvidenceView.jsx       collapsible full evidence trail
│   ├── ExportBar.jsx          PDF / Markdown / BibTeX buttons
│   ├── NavBar.jsx, ProtectedRoute.jsx
└── lib/
    ├── api.js                 runResearch, streamResearch (EventSource), saveResearch
    ├── AuthContext.jsx        the single source of auth state
    ├── supabaseClient.js      createClient, null-safe when unconfigured
    └── exportReport.js        buildMarkdown, buildBibtex, printReport
```
