# 05 — Backend: API, Auth & Data

**File:** [`backend2/app/main.py`](../backend2/app/main.py)

## API surface

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | none | liveness check |
| POST | `/api/research` | none | blocking — run the graph, return the final state |
| GET | `/api/research/stream` | none | SSE — one `step` event per node, one `done` at the end |
| POST | `/api/evaluate` | none | run the graph **and** score it with RAGAS-style metrics |
| GET | `/api/history` | bearer | list the caller's saved sessions (no drafts) |
| GET | `/api/history/{id}` | bearer | one saved session, **including** its draft |
| POST | `/api/history` | bearer | persist an already-finished run |

### Why the research endpoints are anonymous

Deliberate product decision: **the core demo must work without an account.** A viva
audience, an evaluator, or a recruiter opening the deployed link should be able to run a
query immediately. Persistence is opt-in — the frontend saves a result only if a session
token happens to be present.

---

## `POST /api/research` — the blocking path

```python
final_state = await research_graph.ainvoke(initial_state(request.query, request.max_results))
return {
    "query", "draft", "verified", "papers",
    "correction_notes",   # the Supervisor's specific objections
    "critique_log",       # the Skeptic's notes
    "evidence",           # per-sentence source links
    "logs",
}
```

`correction_notes` and `critique_log` are surfaced deliberately. An early version returned
only `verified: false` — so the caller learned *that* verification failed but never *why*,
and the UI could show nothing but a red badge. **An unverified result has to be able to
explain itself.**

---

## `GET /api/research/stream` — the SSE path

This is the endpoint the frontend actually uses. It exists because a full run takes
1–3 minutes and a silent blocking POST reads as a crash.

```python
async for event in research_graph.astream(state, stream_mode="updates"):
    for node_name, partial_state in event.items():
        for key, value in partial_state.items():
            if key == "logs":
                state["logs"] = state.get("logs", []) + value   # mirror the reducer
            else:
                state[key] = value                              # last-write-wins
        yield {"event": "step", "data": json.dumps({"node": node_name,
                                                     "logs": partial_state.get("logs", [])})}
```

### Three things to understand here

**1. `stream_mode="updates"` vs `"values"`.**
`"updates"` yields only the *delta* each node returned, keyed by node name — which is
exactly what a per-agent progress UI needs. `"values"` would yield the entire state after
every node, sending the full draft and all 15 chunks down the wire repeatedly.

**2. The fold.** The handler maintains its own running copy of the state, merging each
partial update as it arrives — replicating LangGraph's own merge semantics, including the
`operator.add` behaviour for `logs`. This is why the terminal `done` event can carry the
complete result **without invoking the graph a second time**. Re-running would double the
cost of a 60-second, token-metered operation. (`CONVENTIONS.md` makes this an explicit
rule: *"Don't invoke the graph twice to get both a stream and a final result."*)

**3. The `failed` event.**

```python
except Exception as exc:
    yield {"event": "failed", "data": json.dumps({"message": _describe_failure(exc)})}
    return
```

Without this, an exception simply drops the connection and the browser reports a generic
`EventSource` failure — indistinguishable from "the server is down".

**Why it is named `failed` and not `error`:** the browser's `EventSource` API routes a
server-sent event *named* `error` into its own `onerror` handler, where the payload is
inaccessible. Naming it `error` would silently swallow the message. This is a real
browser-API gotcha and a good "subtle bug" anecdote.

### `_describe_failure()` — errors a user can act on

```python
if "rate_limit_exceeded" in text or "429" in text:
    if "per day" in text or "TPD" in text:
        return "The daily Groq token quota for the drafting model has been used up. ..."
    return "Groq's per-minute token limit was hit. Wait about a minute and try again."
```

Rate limits are by far the most common failure and are entirely non-obvious from a stack
trace, so they get plain-English explanations with a suggested action. Everything else
degrades to `"{ExceptionType}: {first 300 chars}"` — informative without dumping a
traceback to the browser.

---

## Startup warm-up

```python
@app.on_event("startup")
async def warm_up():
    # 1. open the first pooled DB connection  (~9-11s against remote Supabase)
    # 2. load the local embedding model        (~8s)
```

Both are one-time-per-process costs. Paying them at boot rather than inside a user's first
request removes ~20 s from that request. Both are wrapped in `try/except` that only
prints — **a warm-up failure must never block startup**, or a transient DB hiccup would
take the whole API down.

Run in `anyio.to_thread.run_sync(...)` because both are blocking synchronous calls and
would otherwise stall the async event loop.

> *Note: `@app.on_event("startup")` is FastAPI's legacy hook. The modern equivalent is the
> `lifespan` context manager. Worth knowing if an interviewer notices it.*

---

## Authentication

**File:** [`backend2/app/auth/dependencies.py`](../backend2/app/auth/dependencies.py)

### The model: client-side auth, server-side verification

```
Browser  ──signUp/signInWithPassword──►  Supabase Auth   (issues a JWT)
Browser  ──Authorization: Bearer <jwt>──►  FastAPI
FastAPI  ──supabase.auth.get_user(jwt)──►  Supabase      (validates, returns the user)
```

The backend **never** issues, signs, hashes or stores a credential. It only verifies.

```python
async def current_user(credentials = Depends(HTTPBearer(auto_error=False))):
    if credentials is None:
        raise HTTPException(401, "Missing bearer token")
    supabase = get_supabase()
    try:
        result = supabase.auth.get_user(credentials.credentials)
    except Exception as exc:
        raise HTTPException(401, f"Invalid token: {exc}") from exc
    if result.user is None:
        raise HTTPException(401, "Invalid token")
    return result.user
```

Used as a FastAPI dependency: `async def list_history(user=Depends(current_user))`.

### Why not hand-rolled JWT + bcrypt

The frozen v1 scaffold (`backend/src/auth.py`) did exactly that. It was abandoned because:

- Hand-rolled auth is a large, easy-to-get-wrong attack surface (password hashing
  parameters, token expiry, refresh rotation, reset flows, email verification).
- Supabase Auth is **the same project** as the Postgres/pgvector instance — one service to
  provision instead of two.
- `CLAUDE.md` now makes it a hard constraint: *"Never hand-roll auth."*

Being able to say *"we built it the other way first and deliberately threw it away"* is
stronger than never having considered it.

### `auto_error=False` — a small but real detail

`HTTPBearer(auto_error=False)` makes FastAPI return `None` instead of raising
automatically when the header is missing, so the code can raise its **own** 401 with a
clear message (`"Missing bearer token"`) rather than FastAPI's default 403.

### Secret discipline

| Secret | Lives | Never |
|---|---|---|
| `GROQ_API_KEY` | backend `.env` / platform secret store | frontend, logs, error messages |
| `SUPABASE_SERVICE_ROLE_KEY` | backend only | anywhere client-side |
| `SUPABASE_ANON_KEY` / `VITE_SUPABASE_ANON_KEY` | both — **public by design** | — |
| user access token | issued and stored by `supabase-js` in the browser | never written by our code |

### CORS

```python
app.add_middleware(CORSMiddleware, allow_origins=[settings.frontend_origin], ...)
```

Locked to exactly one origin. `CONVENTIONS.md`: *"Widening it to `"*"` is a security
regression, not a quick fix for a CORS error — find the real origin instead."*

---

## Data model

**File:** [`backend2/app/db/models.py`](../backend2/app/db/models.py)

```python
class ResearchSession(Base):
    __tablename__ = "research_sessions"
    id         = Column(String, primary_key=True)          # uuid4, generated in the API layer
    user_id    = Column(String, index=True, nullable=False) # Supabase auth user id
    query      = Column(Text, nullable=False)
    draft      = Column(Text, nullable=False)
    verified   = Column(Boolean, default=False)
    papers     = Column(JSON, default=list)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
```

Created with `python -m app.db.models` (the module has a `__main__` block calling
`Base.metadata.create_all`). No Alembic — a single table doesn't justify a migration tool
yet, and that's stated as a conscious deferral.

`papers` is `JSON` because a paper record is a denormalised snapshot: the review cites the
titles as they were at the time, and there is no query pattern that needs to join on
individual papers. Normalising would add a table and a join for zero benefit.

### Engine caching — a measured fix

```python
@lru_cache(maxsize=4)
def get_engine(database_url: str):
    return create_engine(database_url, pool_pre_ping=True, pool_size=5,
                         max_overflow=5, pool_recycle=1800)
```

The original code called `create_engine()` **per request**, so every history call built a
fresh connection pool and paid a full TLS handshake to a remote instance. Measured:

| Operation | Time |
|---|---|
| `select 1` round-trip to Supabase (Tokyo region) | 1.8 s |
| History query without drafts (2 rows) | 0.16 s |
| History query with drafts (2 rows) | 0.87 s |
| **First SQLAlchemy engine connection** | **11.4 s** |

Caching the engine took the history page from ~11 s to ~1.3–2.1 s after the first call.
`pool_pre_ping=True` matters because Supabase's Supavisor pooler drops idle connections —
without it, a cached pool eventually serves dead ones.

---

## History endpoints

### `GET /api/history` — list

```python
rows = (db.query(ResearchSession.id, ResearchSession.query, ResearchSession.verified,
                 ResearchSession.papers, ResearchSession.created_at)
          .filter(ResearchSession.user_id == user.id)
          .order_by(ResearchSession.created_at.desc())
          .all())
```

**Note the explicit column list — `draft` is excluded.** Drafts are full literature
reviews; selecting them to render a list of titles meant every list request shipped every
review ever saved (measured: 0.16 s → 0.87 s for just *two* rows; it grows linearly with
history size). The draft is fetched on demand by `GET /api/history/{id}`.

**Every query filters on `user_id` from the verified token.** This is a hard constraint in
`CLAUDE.md`. There is no code path that returns another user's rows.

### `GET /api/history/{id}` — detail

```python
row = db.query(ResearchSession).filter(
    ResearchSession.id == session_id,
    ResearchSession.user_id == user.id,     # ← ownership is part of the WHERE clause
).first()
if row is None:
    raise HTTPException(404, "No such research session.")
```

A session belonging to another user reads as **404, not 403**. Returning 403 would confirm
the id exists — a small information leak that lets an attacker enumerate valid session ids.
Ownership is enforced in the query itself rather than as a check after fetching, so there
is no window where the wrong row is in memory.

### `POST /api/history` — save

```python
class SaveSessionRequest(BaseModel):
    query: str
    draft: str
    verified: bool
    papers: list[dict] = []
```

**It takes a finished run, not a query.** The original version re-ran the *entire graph*
and saved the result — meaning saving something the user already had in hand would repeat
several minutes of work and a full round of LLM tokens. Now it just persists.

### Graceful degradation without a database

Every history endpoint starts with:

```python
if not settings.database_url:
    raise HTTPException(503, "History is unavailable: DATABASE_URL is not configured on the backend.")
```

A clear 503 with an actionable message, instead of failing deep inside SQLAlchemy with a
connection error.

---

## Configuration

**File:** [`backend2/app/config.py`](../backend2/app/config.py) — a Pydantic
`BaseSettings` class. **This is the only place in the backend that reads the environment.**

| Setting | Default | Notes |
|---|---|---|
| `groq_api_key` | `""` | the one genuinely required secret |
| `groq_model` | `llama-3.3-70b-versatile` | Synthesizer |
| `groq_model_fast` | `llama-3.1-8b-instant` | Skeptic + Supervisor |
| `semantic_scholar_api_key` | `""` | optional; raises the rate limit |
| `database_url` | `""` | Postgres; enables history |
| `vector_backend` | `auto` | `auto` / `chroma` / `pgvector` |
| `supabase_url` / `supabase_anon_key` / `supabase_service_role_key` | `""` | auth |
| `embedding_model` | `BAAI/bge-small-en-v1.5` | 384-dim, CPU |
| `pdf_parser` | `fast` | `fast` (PyMuPDF) or `markdown` (PyMuPDF4LLM) |
| `citation_weight` | `0.3` | impact vs relevance in ranking |
| `candidate_multiplier` | `3` | over-fetch factor before ranking |
| `retrieval_top_k` | `15` | **locked by the report** |
| `chunk_size` / `chunk_overlap` | `1000` / `200` | **locked by the report** |
| `max_supervisor_retries` | `2` | **locked** |
| `frontend_origin` | `http://localhost:5173` | CORS allow-list |

### The `database_url_psycopg` property

```python
@property
def database_url_psycopg(self) -> str:
    if url.startswith("postgresql+"): return url
    if url.startswith("postgresql://"): return url.replace("postgresql://", "postgresql+psycopg://", 1)
    if url.startswith("postgres://"):   return url.replace("postgres://",   "postgresql+psycopg://", 1)
    return url
```

The project installs `psycopg` (v3), not `psycopg2`. SQLAlchemy defaults to psycopg2 for
a bare `postgresql://` scheme and fails with a confusing *"no module named psycopg2"*.
This property rewrites the scheme so a connection string **pasted straight from the
Supabase dashboard works unmodified** — fixing a bad developer experience in one place
rather than documenting a manual edit step.
