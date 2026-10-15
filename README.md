# Scholar-Agent - Complete Project Documentation

[![Architecture diagram](https://gitdiagram.com/diagram-badge.svg)](https://gitdiagram.com/snehilsaxena29/scholar-agent?utm_source=readme&utm_medium=badge)

A reference for explaining this project in an interview. Written for someone comfortable
with backend and frontend engineering but new to generative AI, so every AI concept is
introduced by mapping it onto something you already know.

---

## Table of contents

1. [What the project does](#1-what-the-project-does)
2. [GenAI concepts, explained for a web developer](#2-genai-concepts-explained-for-a-web-developer)
3. [System architecture](#3-system-architecture)
4. [Backend walkthrough](#4-backend-walkthrough)
5. [Frontend walkthrough](#5-frontend-walkthrough)
6. [End-to-end request trace](#6-end-to-end-request-trace)
7. [Engineering decisions and trade-offs](#7-engineering-decisions-and-trade-offs)
8. [Real bugs and how they were found](#8-real-bugs-and-how-they-were-found)
9. [Evaluation and results](#9-evaluation-and-results)
10. [Interview questions and answers](#10-interview-questions-and-answers)
11. [Glossary](#11-glossary)

---

## 1. What the project does

**In one sentence:** you type a research question, and the system finds real academic
papers, reads them, writes a literature review, and then verifies that every claim in
that review actually appears in those papers.

**The problem it solves.** If you ask ChatGPT for a literature review, it will produce
one - including citations that look perfect and sometimes do not exist. This is called
*hallucination*, and it happens because a language model generates text that is
statistically plausible, not text that is verified. For academic work that is
disqualifying: a fabricated citation in a thesis is misconduct, not a bug.

**The approach.** Four specialised components ("agents") work in sequence, and one of
them is allowed to reject the others' work:

| Agent | Role | Plain description |
|---|---|---|
| **Librarian** | Retrieval | Searches arXiv, downloads PDFs, extracts text, makes it searchable, returns the 15 most relevant passages |
| **Skeptic** | Critique | Reads those passages hunting specifically for limitations and weaknesses the authors admit to |
| **Synthesizer** | Writing | Writes the actual literature review from the passages plus the critique |
| **Supervisor** | Verification | Checks every claim against the source passages; if something isn't supported, sends the draft back to be rewritten |

The important structural detail: the Supervisor can **send work backwards**. That loop is
the core of the project.

---

## 2. GenAI concepts, explained for a web developer

This section is the foundation. If you understand these eight ideas, the rest of the
project is ordinary software engineering.

### 2.1 An LLM is a stateless HTTP API

The single most useful mental model: **a Large Language Model is a stateless function
that takes text and returns text.**

```python
response = llm.invoke("Summarise this paragraph: ...")
```

Concretely, it is an HTTPS POST to a provider (here, Groq). It has:

- **no memory** between calls - like a REST endpoint with no session
- **no database** - it cannot look anything up
- **no internet access** - it only sees what you send it

Everything "remembered" in a conversation is remembered by *your* code re-sending the
history on every call. ChatGPT feels stateful because the product layer replays the
transcript each time.

> **Interview point:** "The LLM is stateless. All state in my system lives in a
> `ResearchState` object that my orchestration layer passes between steps."

### 2.2 Tokens are the unit of measurement (and billing)

Text is split into **tokens** - roughly 4 characters, or ¾ of a word. `"hallucination"`
might be 3 tokens.

Tokens matter for three engineering reasons:

- **Cost** - providers bill per token, in and out
- **Rate limits** - my free tier allowed 12,000 tokens/minute and 100,000/day
- **Context window** - the maximum tokens one request can contain

Think of tokens as *bandwidth*: a finite budget you spend on every call and must design
around. In this project the daily token cap turned out to be the binding constraint on
the whole architecture - see §7.3.

### 2.3 The context window is a request size limit

Every model has a maximum input size (its **context window**). You cannot send 30 full
research papers - hundreds of thousands of tokens - in one request.

This single limitation is *why RAG exists*. It forces the question: given that I can only
send a small slice of the corpus, **which slice?**

### 2.4 Temperature is a determinism dial

`temperature=0` makes the model near-deterministic - same input, same output, like a pure
function. Higher values sample more randomly, producing more varied, "creative" text.

This project uses different settings per role, which is a deliberate design choice:

| Agent | Temperature | Why |
|---|---|---|
| Skeptic | 0.2 | Extraction - you want the same limitations found every time |
| Synthesizer | 0.7 | Writing prose - needs variation to read naturally |
| Supervisor | 0.2 | Fact-checking - must not be creative |

### 2.5 Why hallucination happens

An LLM is trained to predict the next token given previous tokens. That is the entire
objective. It is a *very* sophisticated autocomplete.

So when you ask for a citation, it produces a token sequence that *looks like* a citation
- plausible author names, a plausible year, a plausible venue. It has no lookup table to
check against. **Nothing in the architecture distinguishes "true" from "typical".**

This is why the fix cannot be a better prompt. Asking nicely for real citations does not
give the model a fact-checking mechanism it structurally lacks. The fix has to be
external: give it real source text, then verify its output against that text. That is
precisely what this project does.

### 2.6 Embeddings: a hash function, except similar inputs collide on purpose

This is the concept most worth understanding properly.

An **embedding model** converts text into a fixed-length array of floats:

```
"neural networks for drug discovery"  →  [0.021, -0.44, 0.87, ... ]   // 384 numbers
```

Compare with a hash function you already know:

| | Hash (SHA-256) | Embedding |
|---|---|---|
| Same input → | same output | same output |
| **Similar** input → | *completely different* output | **very similar output** |
| Purpose | equality / integrity | **similarity** |

That difference is everything. Hashes deliberately destroy similarity; embeddings
deliberately preserve it. Two sentences that *mean* the same thing produce vectors that
sit close together in space, even with no words in common.

So "how similar are these two texts in meaning?" becomes a geometry question:

**Cosine similarity** measures the angle between two vectors, giving roughly:
- `1.0` - same direction (near-identical meaning)
- `0.5` - loosely related
- `0.0` - unrelated

This project uses `BAAI/bge-small-en-v1.5`, which produces 384 numbers per text and runs
**locally on the CPU** - no API, no cost, no data leaving the machine.

### 2.7 Vector databases: an index optimised for "nearest", not "equals"

A normal database index answers `WHERE title = 'x'` or `WHERE price < 10`. A **vector
database** answers a different question: *"which stored vectors are closest to this
one?"*

Mechanically it is not exotic - it stores `(vector, original_text, metadata)` rows and
provides a nearest-neighbour search over the vectors.

This project supports two backends behind one factory function:

- **Chroma** - local, on-disk, zero configuration (development)
- **pgvector** - a PostgreSQL extension adding a vector column type (production, via
  Supabase)

pgvector is worth calling out in an interview: it means **you do not need a separate
vector database.** Your existing Postgres does it, so there's one less service to
provision, back up and pay for.

### 2.8 RAG is dependency injection for facts

**RAG** (Retrieval-Augmented Generation) sounds academic; the implementation is
mundane:

```
1. User asks a question
2. Search your documents for relevant passages   ← retrieval
3. Paste those passages into the prompt          ← augmentation
4. Ask the LLM to answer USING ONLY those        ← generation
```

Step 3 is literal string concatenation. The prompt ends up looking like:

```
SOURCE EXCERPTS:
[Paper A]: Retrieval-augmented generation reduces hallucination by...
[Paper B]: However, retrieval quality bounds output quality...

QUESTION: How does RAG address hallucination?
```

The model is no longer reciting from memory - it is summarising text you handed it. **The
model becomes a text processor rather than a knowledge source.**

The web-dev analogy: instead of a service reaching into global state, you *inject* its
dependencies. Retrieval is the injection step.

### 2.9 Chunking: why documents get sliced up

You cannot embed a whole 30-page paper as one vector - it would average every idea in the
paper into one blurry point, and it wouldn't fit in a prompt anyway.

So documents are split into **chunks** of ~1000 characters with **200 characters of
overlap** between consecutive chunks.

Why overlap? Because a naive split can cut a sentence - or a definition - in half, leaving
neither piece meaningful. Overlap means any given sentence appears whole in at least one
chunk. It costs ~20% redundant storage to avoid silently destroying meaning.

### 2.10 An "agent" is a prompt with a job title

Demystifying the buzzword: an **agent** here is an LLM call with

1. a role-specific **system prompt**,
2. a specific **temperature**, and
3. code that **parses its output** into structured data.

That's it. The Skeptic is not a different piece of technology from the Synthesizer - same
API, different instructions and different parsing. What makes a *multi-agent system* is
that each call has one narrow job, and their outputs feed each other.

Why split them at all instead of one big prompt? Because a single prompt saying "find
papers, critique them, write a review, and verify it" performs all four tasks poorly.
Narrow instructions produce better output - the same reason you write single-purpose
functions.

### 2.11 LangGraph is a state machine

**LangGraph** is a workflow engine. If you have used a state machine or a job pipeline,
you already know it:

- **State** -- one shared object passed to every step (`ResearchState`)
- **Nodes** -- functions with signature `(state) → partial state update`
- **Edges** -- which node runs next
- **Conditional edges** -- a function that inspects state and picks the next node

The critical feature for this project: **edges may form cycles**. A normal pipeline (a
DAG) only flows forward. Here, the Supervisor can route *back* to the Synthesizer, so a
rejected draft gets rewritten. That cycle is the project's core contribution.

```
START → Librarian → Skeptic → Synthesizer → Supervisor ─┬─ verified ──→ Evidence → END
                                    ↑                    │
                                    └──── rejected ──────┘
                                        (max 2 retries)
```

---

## 3. System architecture

[![Architecture diagram](https://gitdiagram.com/diagram-badge.svg)](https://gitdiagram.com/snehilsaxena29/scholar-agent?utm_source=readme&utm_medium=badge)

### 3.1 Three layers

```
┌──────────────────────────────────────────────────────────┐
│  FRONTEND        React 18 + Vite + Tailwind              │
│  Talks to the API over REST + Server-Sent Events         │
│  Talks to Supabase directly for auth                     │
└──────────────────────────────────────────────────────────┘
                          ↓ HTTP / SSE
┌──────────────────────────────────────────────────────────┐
│  BACKEND         FastAPI (Python 3.11)                   │
│  ├─ Ingestion    fetch → parse → chunk → embed → store   │
│  ├─ Orchestration LangGraph state machine (5 nodes)      │
│  └─ Inference    Groq API (hosted Llama models)          │
└──────────────────────────────────────────────────────────┘
                          ↓
┌──────────────────────────────────────────────────────────┐
│  DATA                                                    │
│  Supabase Postgres - user accounts + saved reviews       │
│  Chroma / pgvector - embeddings                          │
│  arXiv + Semantic Scholar - external paper sources       │
└──────────────────────────────────────────────────────────┘
```

### 3.2 Technology choices

| Layer | Choice | Why this one |
|---|---|---|
| API | FastAPI | Async (needed for SSE streaming), automatic OpenAPI docs, Pydantic validation |
| Orchestration | LangGraph | Supports **cyclic** graphs; most alternatives are DAG-only |
| LLM | Groq (Llama 3.3 70B / 3.1 8B) | Very fast inference, usable free tier, no GPU needed |
| Embeddings | `bge-small-en-v1.5`, local | Free, private, CPU-friendly, no rate limit |
| Vectors | Chroma (dev) / pgvector (prod) | Zero-config locally; one less service in production |
| Auth | Supabase Auth | Avoids hand-rolling JWT + password hashing |
| Database | Supabase Postgres | Same instance serves auth, app data and vectors |
| Frontend | React + Vite + Tailwind | Needed real auth and custom UI, so a dashboard framework didn't fit |

---

## 4. Backend walkthrough

```
backend2/app/
├── main.py              FastAPI app, all HTTP endpoints
├── config.py            every environment variable, in one place
├── graph/
│   ├── state.py         the shared state object
│   ├── llm.py           the only place an LLM client is created
│   ├── build.py         wires the nodes into a graph
│   └── nodes/           librarian, skeptic, synthesizer, supervisor, evidence
├── ingestion/
│   ├── fetch.py         arXiv search, citation enrichment, ranking, PDF download
│   ├── parse.py         PDF → text, and stripping non-content
│   ├── chunk.py         splitting text into overlapping chunks
│   ├── embed.py         the embedding model factory
│   └── vectorstore.py   Chroma / pgvector factory
├── auth/dependencies.py Supabase token verification
├── db/models.py         SQLAlchemy model + cached engine
└── eval/
    ├── evidence.py      links each sentence to its source passage
    └── metrics.py       RAGAS-style evaluation
```

### 4.1 `config.py` - configuration in exactly one place

Uses `pydantic-settings`, which reads environment variables and validates their types.

**The rule enforced across the codebase:** no other file calls `os.environ`. If a module
needs a setting, it imports `settings`. This means the complete list of things the app
depends on is readable in one file - a discipline that matters as soon as more than one
person touches the project.

Key settings and their defaults:

```python
groq_model       = "llama-3.3-70b-versatile"   # the Synthesizer
groq_model_fast  = "llama-3.1-8b-instant"      # Skeptic + Supervisor
embedding_model  = "BAAI/bge-small-en-v1.5"
retrieval_top_k  = 15                          # passages fed to the agents
chunk_size       = 1000
chunk_overlap    = 200
max_supervisor_retries = 2
citation_weight  = 0.3                         # impact vs relevance in ranking
```

### 4.2 `graph/state.py` - the shared state

A `TypedDict` - the single object every node reads from and writes to.

```python
class ResearchState(TypedDict):
    query: str                      # the user's question
    papers: list[dict]              # papers chosen, with metadata
    retrieved_chunks: list[dict]    # the top-15 passages
    critique_log: list[str]         # Skeptic output
    draft: str                      # Synthesizer output
    verified: bool                  # Supervisor verdict
    correction_notes: list[str]     # why it failed, if it did
    iteration: int                  # how many drafts written (caps the loop)
    evidence: list[dict]            # sentence → source links
    logs: Annotated[list[str], operator.add]
```

**The one clever line** is that last annotation. LangGraph normally *overwrites* a field
when a node returns it. `Annotated[list[str], operator.add]` tells it to **append**
instead. So every node can add a log line without clobbering earlier ones - and those log
lines are exactly what streams to the frontend as the live progress trace.

### 4.3 `graph/llm.py` - one factory, many configurations

```python
@lru_cache(maxsize=8)
def get_llm(temperature: float, model: str | None = None) -> ChatGroq:
    ...
```

Every LLM client in the system comes from here. Benefits, all of them ordinary good
practice:

- **Caching** (`lru_cache`) - clients are reused rather than rebuilt per call
- **Single point of change** - swapping providers touches one function
- **Uniform policy** - the 60-second timeout and retry count apply everywhere
- **One clear error** - a missing API key produces one actionable message

### 4.4 The ingestion pipeline

This is pure backend work - no AI involved beyond the embedding step.

**`fetch.py`** - three responsibilities:

1. **Search arXiv** for candidate papers (metadata only, no downloads yet)
2. **Enrich** each with Semantic Scholar citation counts, looked up **by arXiv ID** via a
   batch endpoint
3. **Rank** by a blend of relevance and impact, then download only the winners

The ranking formula is worth being able to explain:

```python
relevance = 1 - (arxiv_rank / n)                  # arXiv's own ordering
impact    = log1p(citations_per_year) / log1p(100)  # normalised to ~0-1
score     = 0.7 * relevance + 0.3 * impact
```

Two deliberate choices:

- **Citations per *year*, not total.** A 2017 paper has had eight years to accumulate
  citations a 2025 preprint cannot have. Raw counts would systematically bury recent work
   - the opposite of what a literature review needs.
- **Logarithmic compression.** Citation counts are extremely skewed ("Attention Is All You
  Need" has ~188,000). Without compression, one famous paper would dominate every ranking
  it appeared in.

Ranking happens on metadata **before** downloading, so fetching 3× more candidates than
needed costs one extra API call rather than 3× the parsing work.

**`parse.py`** - PDF → text, plus removing non-content.

The subtle part is not extraction but **what to throw away**. A paper's own bibliography
is prose-like enough to be embedded and retrieved as if it were findings, which caused a
real bug (§8.1). So this module strips:

- the References / Bibliography / Acknowledgments tail
- author and affiliation blocks before the abstract
- individual reference entries scattered by two-column layouts
- stray page numbers

Every rule is position-guarded (a "References" mention in the first 40% of a document is
prose, not the bibliography), and there is a **safety guard**: if stripping would remove
more than 70% of the document, the original is returned unchanged. Losing boilerplate is
far cheaper than silently deleting a paper's findings.

**`chunk.py`** - `RecursiveCharacterTextSplitter`, 1000 characters with 200 overlap.
"Recursive" means it tries to split on paragraph breaks first, then sentences, then
words - preferring natural boundaries over arbitrary cuts.

**`embed.py`** - returns a cached embedding model. Loading it takes ~8 seconds, so it is
loaded once per process (and warmed at startup).

**`vectorstore.py`** - returns Chroma or pgvector behind one interface, chosen by config.
Each query gets its own collection, and the collection is **cleared before each run** so a
query's corpus is exactly what that run fetched (this too was a real bug - §8.3).

### 4.5 The four agents

**Librarian** (`nodes/librarian.py`) - the only agent that makes **no LLM call**. It is
pure retrieval: fetch → parse → chunk → embed → store → similarity search → top 15.

**Skeptic** (`nodes/skeptic.py`) - temperature 0.2, small model. Its prompt explicitly
instructs it *not* to summarise:

> "Do NOT summarize their results or contributions. Instead, actively hunt for and list:
> stated limitations, threats to validity... gaps in methodology... places where the
> authors say results were inconclusive."

This is the difference between a summary and a critique, and it is achieved entirely
through prompt design.

**Synthesizer** (`nodes/synthesizer.py`) - temperature 0.7, large model. Takes the
passages *and* the critique, and writes a **thematically organised** review rather than a
paper-by-paper list. On a retry it additionally receives the Supervisor's correction notes
and must produce a full revised draft.

**Supervisor** (`nodes/supervisor.py`) - temperature 0.2, small model. Cross-checks every
claim against the passages and returns a strict format:

```
VERIFIED: yes|no
NOTES:
- <specific unsupported claim and why>
```

Then a routing function decides what happens next:

```python
def route_after_supervisor(state):
    if state["verified"]:                 return "end"
    if state["iteration"] >= MAX_RETRIES: return "end"   # give up, ship honestly
    return "retry"                                        # back to the Synthesizer
```

**The retry cap matters.** Without it, a draft the Supervisor will never accept loops
forever. With it, the system terminates and ships with `verified: false` - an honest
failure instead of a hang.

**Evidence** (`nodes/evidence.py`) - runs last, after the draft has settled. For each
sentence it finds the most similar source passage using embeddings (no LLM call, so no
token cost). Sentences below 0.55 similarity are reported as *unsourced* rather than
paired with a weak match - a misleading citation is worse than none.

### 4.6 `main.py` - the HTTP layer

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /health` | - | liveness |
| `POST /api/research` | - | run the pipeline, return the final result |
| `GET /api/research/stream` | - | **SSE** - one event per agent as it finishes |
| `POST /api/evaluate` | - | run + score with RAGAS metrics |
| `GET /api/history` | ✔ | the caller's saved reviews (list, no drafts) |
| `GET /api/history/{id}` | ✔ | one saved review, with its draft |
| `POST /api/history` | ✔ | save a finished run |

**Why SSE and not WebSockets?** The data flows one way - server to client. SSE is plain
HTTP, auto-reconnects, and needs no extra protocol handling. WebSockets would be
unnecessary bidirectional complexity.

**Why is research anonymous but history authenticated?** So the demo works instantly
without an account, while saved data is still per-user. Every history query filters on
`user_id` taken from the verified token - never from a client-supplied parameter.

**Startup warm-up.** Two costs are one-time-per-process: the first database connection
(~9s to a remote instance) and loading the embedding model (~8s). A startup hook pays both
at boot so the first real user request doesn't absorb ~20 seconds.

### 4.7 Authentication

Signup and login happen **client-side** via `supabase-js`. The backend never sees a
password. It only verifies bearer tokens:

```python
async def current_user(credentials = Depends(HTTPBearer())):
    result = supabase.auth.get_user(credentials.credentials)
    if result.user is None:
        raise HTTPException(401, "Invalid token")
    return result.user
```

Any route needing identity declares `user = Depends(current_user)`. This is FastAPI's
dependency injection - the same pattern as middleware, but per-route and typed.

---

## 5. Frontend walkthrough

```
frontend2/src/
├── pages/        Research, Login, Signup, History
├── components/   AgentTrace, ReportView, AnnotatedReport, EvidenceView,
│                 ExportBar, NavBar, ProtectedRoute
└── lib/          api.js, supabaseClient.js, AuthContext.jsx, exportReport.js
```

### 5.1 Consuming a stream

`EventSource` is the browser's built-in SSE client:

```js
const source = new EventSource(url);
source.addEventListener("step",   e => onStep(JSON.parse(e.data)));
source.addEventListener("done",   e => onDone(JSON.parse(e.data)));
source.addEventListener("failed", e => onError(JSON.parse(e.data).message));
```

**A genuine gotcha worth mentioning in an interview:** the server-side error event is
named `failed`, not `error`. `EventSource` routes any server event named `error` into its
own connection-level `onerror` handler, where the payload is inaccessible - so a
sensible-looking name would have silently swallowed every error message.

### 5.2 Showing progress honestly

A node only emits its log line once it **finishes**, and the Librarian takes 30–60
seconds. Rendering only completed steps would leave a blank panel for the first minute,
which reads as a hung page.

So `AgentTrace` renders the *currently running* agent explicitly, with an elapsed timer:

```
✓ Librarian     fetched 3 papers, retrieved 15 chunks
✓ Skeptic       extracted 6 critique notes
✓ Synthesizer   drafted review (iteration 1)
● Supervisor    Checking every claim against sources…      0:47 elapsed
```

### 5.3 Inline explainable output

`AnnotatedReport` overrides how `react-markdown` renders paragraphs, splits them into
sentences, and matches each against the evidence list. Sourced sentences become clickable
and reveal the passage that produced them; unsourced sentences are highlighted.

The result: the verification claim is *inspectable in the document itself* rather than
being something the user must take on trust.

### 5.4 Auth state

`AuthContext` holds the session and exposes `useAuth()`. `ProtectedRoute` redirects to
`/login` when there is no user. Pages never touch `supabase.auth` directly - standard
context/provider separation.

### 5.5 Export

Three formats: **PDF**, **Markdown**, **BibTeX**.

PDF deliberately uses the browser's own print pipeline (`window.print()` plus an
`@media print` stylesheet) rather than a JS PDF library. Reasoning worth repeating in an
interview:

- Server-side renderers (WeasyPrint, wkhtmltopdf) need native dependencies that complicate
  the Docker image
- Client-side libraries (jsPDF) rasterise text and mishandle page breaks on long documents
- The print pipeline keeps text **selectable** and links **clickable**, handles pagination
  in the layout engine, and adds **zero dependencies**

The trade-off - the user sees a print dialog instead of an instant download - is
acknowledged in the UI.

---

## 6. End-to-end request trace

What actually happens when someone types *"retrieval augmented generation hallucination"*
and presses Research.

**1 · Frontend** opens an `EventSource` to
`GET /api/research/stream?query=...&max_results=3`.

**2 · FastAPI** builds an initial `ResearchState` and starts streaming the graph with
`astream(..., stream_mode="updates")`, which yields after each node completes.

**3 · Librarian** (~30–40s)
- arXiv search returns 9 candidates (3 requested × 3 multiplier)
- One batch call to Semantic Scholar attaches citation counts
- Scoring picks the top 3; only those PDFs are downloaded
- Each PDF → text (~0.6s each) → strip bibliography → ~30–50 chunks
- Chunks are embedded locally (~20s) and stored
- Similarity search returns the **top 15** passages
- Emits: `"Librarian: fetched 3 papers, retrieved 15 chunks"`

**4 · Skeptic** (~5s) - one LLM call over the 15 passages
- Emits: `"Skeptic: extracted 6 critique notes"`

**5 · Synthesizer** (~10s) - one LLM call with passages + critique
- Emits: `"Synthesizer: drafted review (iteration 1)"`

**6 · Supervisor** (~10s) - one LLM call checking claims against passages
- If unsupported claims are found and retries remain → back to step 5 with correction
  notes
- Emits: `"Supervisor: verified draft"` or `"rejected draft (5 issues)"`

**7 · Evidence** (~2s, no LLM) - each sentence matched to its closest passage

**8 · Stream closes** with a `done` event carrying draft, verification status, papers,
critique notes and evidence.

**9 · Frontend** renders the annotated review. If the user is signed in, it POSTs the
result to `/api/history` - best-effort, so a save failure never costs the user a result
they waited a minute for.

**Total: ~57 seconds.** Roughly 60% of that is PDF parsing and embedding; only about 25%
is LLM inference.

---

## 7. Engineering decisions and trade-offs

These are what interviewers actually probe. Each has a reason and a cost.

### 7.1 Why multiple agents instead of one big prompt?

A single prompt asking for retrieval, critique, writing and verification does all four
badly - the instructions dilute each other, and there is no point at which the output can
be *rejected*.

Splitting them gives: narrow instructions (better output), per-role temperature, and - the
real prize - a stage that can send work backwards.

**Cost:** more LLM calls, so more latency and more tokens.

### 7.2 Why a cyclic graph instead of a pipeline?

A pipeline can only produce output. A cycle can produce output **and reject it**. The
Supervisor → Synthesizer edge is what makes verification meaningful rather than advisory.

**Cost:** you must cap the loop. `MAX_SUPERVISOR_RETRIES=2`, after which the system ships
with `verified: false`. An honest failure beats an infinite loop.

### 7.3 Why two different LLMs?

Originally every agent used the 70B model. The free tier allows 100,000 tokens/day, and
one query costs ~12,000 - about **8 queries per day**, which a day of development
exhausted.

Fix: the Skeptic and Supervisor moved to the 8B model. The key insight is not merely that
it's cheaper - **quota is metered per model**, so this moves two of three calls into an
entirely separate budget. Capacity roughly tripled.

Before doing this I tested whether the smaller model could still discriminate: verbatim
draft → verified, paraphrased draft → verified, fabricated claims → rejected with specific
notes. It passed all three, so the downgrade was safe. **Downgrading the fact-checker was
the risky part, so it was tested rather than assumed.**

### 7.4 Why local embeddings instead of an API?

- Free, and unaffected by rate limits
- Private - no document content leaves the machine
- No network latency per chunk

**Cost:** CPU time. Embedding 147 chunks takes ~20 seconds. This is the single biggest
component of request latency.

### 7.5 Why pgvector rather than a dedicated vector database?

One fewer service to run, and the same Postgres already needed for auth and history. For
this scale (hundreds of vectors per query) a specialised vector DB is unnecessary.

A subtlety discovered in practice: one setting (`DATABASE_URL`) originally controlled
*both* app data and vector storage, so enabling history forced every embedding insert over
the network. They are now decoupled by a `VECTOR_BACKEND` setting, so development keeps
vectors local while history persists to Postgres.

### 7.6 Performance work

Measured before optimising - and the intuitive suspect was wrong.

| Stage | Before | After | How |
|---|---|---|---|
| PDF parse | 30.7s | **0.6s** | Plain text extraction instead of markdown conversion |
| Embedding (147 chunks) | 53.4s | **19.7s** | Smaller embedding model (384 vs 768 dims) |
| DB connection per request | 11.4s | ~0s | Cached the SQLAlchemy engine |
| History list query | 0.87s | 0.16s | Stopped selecting full drafts to render a list |
| **Total request** | **153s** | **57s** | |

The lesson worth stating: **the LLM was never the bottleneck.** Parsing and embedding -
steps that feel like mere preprocessing - dominated. Timing each stage took minutes and
redirected the entire effort.

---

## 8. Real bugs and how they were found

Interviewers respond well to debugging stories, because they reveal method.

### 8.1 The Supervisor rejected every draft

**Symptom:** every run ended `verified: false`, citing papers that weren't in the results.

**The fork in the road:** either the Supervisor was broken, or something upstream was
feeding it bad data. These have opposite fixes, so guessing was expensive.

**Method:** test the Supervisor *in isolation* - hand-written passages, hand-written
drafts, no retrieval involved, so retrieval quality could not be a confounder. It passed
all three controlled cases. The Supervisor was correct; the input was bad.

**Root cause:** each paper's own **bibliography** was being embedded and retrieved as if
it were findings. The Synthesizer saw plausible titles in its context and cited them - and
the Supervisor rightly refused to verify claims about papers that were never actually
read.

**Fix:** strip references before chunking. Across 25 papers, bibliography entries dropped
from 522 to 4, and the very next run returned `verified: true` on the first iteration with
zero ungrounded citations.

### 8.2 A "hang" that was not a hang

**Symptom:** requests appeared frozen for 8+ minutes with no log output, while `/health`
still responded.

**Wrong conclusion:** an LLM call was stuck. A timeout was added.

**Actual cause:** nothing was stuck. Instrumenting each stage showed the pipeline
completing normally in ~108 seconds. Two things created the illusion - uvicorn only logs
on request *completion*, so an in-progress request produces no output at all; and
`/health` stayed responsive because graph nodes run in a thread pool, leaving the event
loop free. The client timeout was simply shorter than a real run.

**The lesson:** *"no output" is not evidence of a hang; it is evidence of no logging.*
This mis-diagnosis is worth telling honestly - it shows the difference between assuming
and measuring, and the instrumented rerun is what revealed the real performance
bottleneck.

### 8.3 History was permanently empty

**Symptom:** no saved research ever appeared.

**Two stacked causes.** First, nothing ever wrote to the table - the research endpoint was
anonymous and never persisted, and the save endpoint existed but was never called.
Second, after fixing that, the page *still* looked empty: the "no results" message
rendered whenever the list was empty, **including while the request was in flight**.
"Nothing saved" and "not loaded yet" were visually identical.

**Lesson:** *"no results" is a claim about data, and a UI should not make it until it
actually has data.* Note also that every server-side check passed - four consecutive 200s
with correct bodies - while the user saw nothing.

### 8.4 Citation counts were always null

Two independent failures: the Semantic Scholar *search* endpoint was returning 429
(rate-limited) and the error was silently swallowed; and the approach matched papers
between two services **by title**, where measured overlap was zero. Fixed by looking
papers up by **arXiv ID** through a batch endpoint.

**Lesson:** a broad `except` that degrades gracefully also hides breaking changes. Fallback
paths need occasional un-silenced testing, or "degraded" and "broken" look identical.

---

## 9. Evaluation and results

Rather than asserting the system works, it is measured with four RAGAS-style metrics:

| Metric | Meaning | Score |
|---|---|---|
| **Faithfulness** | fraction of claims inferable from the sources | 0.75 |
| **Answer Relevance** | how well the review answers the question asked | 0.821 |
| **Context Precision** | fraction of retrieved passages that were useful | 0.80 |
| **Context Recall** | fraction of claims the context accounts for | 0.75 |

Implemented directly rather than via the `ragas` package: it costs a fixed **4 LLM calls**
per evaluation by batching each step into one prompt instead of one call per claim, which
matters under a token budget.

**Two caveats to state before being asked:**

1. **Context Recall is a proxy.** The textbook metric needs human-authored ground-truth
   answers; without them, it measures the share of the draft's claims the context accounts
   for.
2. **The Supervisor and the evaluator disagree** - the Supervisor said "verified" on a
   draft scoring 0.75 faithfulness. This is not a bug in either: the Supervisor judges the
   draft holistically while the evaluator decomposes it into 20 atomic claims and judges
   each independently. That independence is what makes the metric a genuine check rather
   than an echo.

Volunteering these is a strength. **0.75 measured is more credible than 1.0 asserted.**

---

## 10. Interview questions and answers

### "Explain your project in two minutes."

> It generates literature reviews from real academic papers, with a verification stage
> that checks every claim against the sources.
>
> The problem is that language models fabricate citations - they generate plausible text,
> not verified text, so a citation that looks perfect may not exist. That's disqualifying
> for academic work.
>
> My system uses four components in a state machine. A Librarian searches arXiv, downloads
> and parses PDFs, and retrieves the fifteen most relevant passages using vector search. A
> Skeptic reads those passages specifically for limitations the authors admit to. A
> Synthesizer writes the review. Then a Supervisor cross-checks every claim against the
> source passages - and if a claim isn't supported, it sends the draft back to be
> rewritten, capped at two retries.
>
> The key architectural point is that it's a cyclic graph, not a pipeline: one stage can
> reject another's work. And the output is falsifiable - if verification fails, it ships
> marked unverified rather than pretending. I also measure it with RAGAS metrics rather
> than just claiming it works.

### "How is this different from ChatGPT?"

> ChatGPT gives you a review you have to trust; this gives you one you can check.
> Concretely: it can't cite a paper it hasn't downloaded, verification is a separate
> architectural stage rather than a prompt instruction, the output can come back
> "unverified" instead of always answering confidently, and every sentence links to the
> passage that produced it.
>
> I'd acknowledge the overlap with ChatGPT's browsing mode - the honest distinction is
> that its verification is internal and best-effort, and you can't audit or tune its
> retrieval. Mine is inspectable and reproducible.

### "What was the hardest bug?"

Use §8.1 - it shows isolating a variable rather than guessing, and it has a measurable
outcome (522 → 4 bibliography entries; the next run verified on the first attempt).

### "What would you do differently?"

> Three things. I'd build the evaluation harness earlier - I was optimising retrieval
> quality by reading outputs when I could have been measuring. I'd have instrumented stage
> timings from the start, since I initially assumed the LLM was my bottleneck when it was
> actually PDF parsing at 30 seconds a paper. And I'd add tests around the parsing and
> verification logic; those are the parts where a silent regression would be hardest to
> notice.

### "How would you scale this?"

> The bottleneck is CPU embedding, roughly 20 seconds per paper, so first I'd cache
> parsed and embedded papers by arXiv ID - right now every run re-processes from scratch,
> and research queries overlap heavily. Then I'd move embedding to a background worker
> queue so the request isn't blocked on it. Beyond that, papers are processed sequentially
> and could be parallelised, and the LLM calls would need a token-aware rate limiter
> before multiple concurrent users became viable.

### "Why is verification separate rather than asking the model to be accurate?"

> Because a model can't check itself against something it doesn't have. Asking it not to
> hallucinate doesn't give it a lookup mechanism it structurally lacks. Verification needs
> an independent step with access to the source text - and crucially, the power to reject.
> A separate model instance with a different prompt and temperature, that can only answer
> from supplied excerpts, has a genuinely different task from the one that wrote the text.

### "What are its limitations?"

Answer this directly - hedging reads worse than honesty:

> It's limited to open-access papers, mainly arXiv, so no paywalled journals. It's
> text-only - it can't read figures or tables, which sometimes carry the key result. On
> the free tier it's constrained to a handful of queries per day. Retrieval quality bounds
> everything downstream: if the Librarian fetches poor papers, no amount of verification
> rescues the review. And evidence linking shows semantic similarity, not logical
> entailment - a sentence can resemble a passage without being strictly implied by it.

---

## 11. Glossary

| Term | Meaning |
|---|---|
| **LLM** | Large Language Model - a stateless text-in, text-out service |
| **Token** | ~4 characters; the unit of billing, rate limits and context size |
| **Context window** | Maximum tokens one request may contain |
| **Temperature** | Randomness dial; 0 ≈ deterministic |
| **Hallucination** | Confident, plausible, false output - a consequence of next-token prediction |
| **Embedding** | Text → fixed-length float array, where similar meaning ⇒ nearby vectors |
| **Cosine similarity** | Angle between two vectors; ~1 means near-identical meaning |
| **Vector database** | Storage with a nearest-neighbour index over embeddings |
| **RAG** | Retrieval-Augmented Generation - search first, paste results into the prompt |
| **Chunking** | Splitting documents into overlapping passages for embedding |
| **Agent** | An LLM call with a role-specific prompt, temperature and output parser |
| **LangGraph** | A state-machine framework for LLM workflows, supporting cycles |
| **SSE** | Server-Sent Events - one-way HTTP streaming, server to client |
| **pgvector** | PostgreSQL extension adding vector columns and similarity search |
| **RAGAS** | An evaluation framework for RAG systems |
| **Faithfulness** | Fraction of generated claims actually supported by the sources |
