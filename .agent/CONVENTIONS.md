# CONVENTIONS.md — Coding Conventions & Security Model

Every rule here is a hard requirement, same weight as the constraints in `CLAUDE.md`.

## Configuration

- **All env vars are read exactly once**, in `backend2/app/config.py` (`Settings`) and
  the equivalent `import.meta.env.VITE_*` reads in `frontend2/src/lib/`. No other file
  calls `os.environ` / `os.getenv` / reads `import.meta.env` directly. If a node or
  component needs a new setting, add it to `Settings` first.
- **Every setting has a documented fallback behavior**, not just a default value —
  `.env.example` in both apps states what breaks (and what still works) when a var is
  left blank. Keep that file in sync whenever you add a setting.
- Never commit `.env`. Both apps' `.gitignore` already covers it.

## Secrets & auth

- `GROQ_API_KEY` and `SUPABASE_SERVICE_ROLE_KEY` exist only in `backend2/.env` and the
  deployment platform's secret store. Never pass them to the frontend, log them, or put
  them in an error message.
- The frontend only ever holds `VITE_SUPABASE_ANON_KEY` (public by design) and the
  user's own session access token (from `supabase-js`, stored by its client, not by us).
- Backend routes that need to know the caller verify the Supabase access token via
  `current_user` (`app/auth/dependencies.py`) — never decode/trust a token without
  calling `supabase.auth.get_user()`.
- CORS allow-list is exactly `[settings.frontend_origin]`. Widening it to `"*"` is a
  security regression, not a quick fix for a CORS error — find the real origin instead.

## LLM & retrieval

- All chat-model construction goes through `get_llm(temperature)`
  (`app/graph/llm.py`) — this keeps the "one factory" guarantee in `CLAUDE.md`
  enforceable and makes it trivial to swap models later.
- All vector-store access goes through `get_vectorstore(collection_key)`
  (`app/ingestion/vectorstore.py`). Nodes never construct a `Chroma`/`PGVector` instance
  directly.
- Retrieval/chunking constants (`RETRIEVAL_TOP_K`, `CHUNK_SIZE`, `CHUNK_OVERLAP`,
  `MAX_SUPERVISOR_RETRIES`) live in `Settings`, not hardcoded in nodes — even though
  their *default values* are fixed by the report and shouldn't be casually changed.

## Error handling

- A node must never raise on a malformed LLM response — parse defensively (see the
  Supervisor's fallback behavior in `AGENTS.md`) and degrade gracefully rather than
  crashing the whole graph run.
- External calls that are "nice to have, not required" (Semantic Scholar enrichment, a
  single paper's PDF download) fail soft — log and continue — per the existing pattern
  in `fetch.py`. External calls that are load-bearing (Groq inference) should fail loud
  with a clear `RuntimeError` telling the developer which env var is missing
  (see `get_llm`'s missing-`GROQ_API_KEY` message as the template for the tone/format).

## Logging / streaming contract

- Every node appends at least one human-readable line to `state["logs"]` describing
  what it did (see the `Annotated[list[str], operator.add]` reducer in `state.py`).
  These lines are what the frontend's live agent trace displays — write them for a
  non-technical reader, not as a debug dump.
- The SSE stream (`/api/research/stream`) emits one `step` event per node with
  `{node, logs}`, then a single `done` event with `{draft, verified, papers}`. Don't
  invoke the graph twice to get both a stream and a final result (see the fold-as-you-go
  pattern already in `main.py` — extend it, don't replace it with a second `ainvoke`).

## Frontend conventions

- Auth state lives in one place: `AuthContext` (`src/lib/AuthContext.jsx`). Don't read
  `supabase.auth` directly from a page component — consume `useAuth()`.
- API calls go through `src/lib/api.js`. A page component doesn't construct its own
  `fetch`/`EventSource` against `/api/research*` — it calls `runResearch` /
  `streamResearch`.
- Tailwind only — no separate CSS files per component, no inline `style={}` for
  anything Tailwind already expresses.

## Repository hygiene

- `backend/` and `frontend/` (no `2` suffix) are the frozen v1 scaffold. Never edit
  them, never import from them, never copy a snippet out of them "since it's already
  written" — if similar logic is needed, write it fresh against this spec.
- Keep diffs scoped to the phase being worked (see `PLAN.md`). Don't drive-by refactor
  an earlier phase's file while implementing a later one — flag it in the worklog
  instead and do it as its own change.
