# 10 — Setup, Run & Deploy

## Prerequisites

- Python 3.11+
- Node 18+
- A **Groq API key** (free — https://console.groq.com/keys) — the one genuinely required
  secret
- *(Optional)* a Supabase project — needed only for auth + history + pgvector

---

## Backend

```bash
cd backend2
python -m venv .venv
.venv\Scripts\activate          # Windows
# source .venv/bin/activate     # macOS/Linux
pip install -r requirements.txt
copy .env.example .env          # Windows  (cp on macOS/Linux)
```

Edit `.env` — at minimum set `GROQ_API_KEY`. Everything else has a working fallback:

| Env var | If unset |
|---|---|
| `DATABASE_URL` | falls back to local Chroma in `./data/chroma`. Fine for dev, **not** for deployment |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | `/api/history` errors when called; `/api/research` (the core demo) works fine |
| `SEMANTIC_SCHOLAR_API_KEY` | citation enrichment still works, just rate-limited |

Run it:

```bash
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Swagger UI: http://localhost:8000/docs

### Smoke test

```bash
curl -X POST http://localhost:8000/api/research -H "Content-Type: application/json" -d "{\"query\": \"retrieval augmented generation for scientific literature review\", \"max_results\": 3}"
```

> **Set a generous client timeout.** A 3-paper run takes ~60 s; larger runs take minutes.
> A short `curl -m` limit was mistaken for a server hang once already (problem #3) — and
> an abandoned request leaves the server working and still consuming Groq tokens.

Or watch it stream agent-by-agent (open directly in a browser tab):

```
http://localhost:8000/api/research/stream?query=retrieval+augmented+generation&max_results=3
```

---

## Frontend

```bash
cd frontend2
npm install
copy .env.example .env
npm run dev
```

`.env`:

```
VITE_API_BASE_URL=http://localhost:8000
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
```

Opens on http://localhost:5173. **The research flow works with no Supabase config at all** —
only the login/signup pages will error, and with a clear message.

---

## Enabling persistence (auth + history + pgvector)

1. Create a free project at https://supabase.com
2. **Settings → API**: copy the Project URL and `anon` key into **both** `.env` files
   (`SUPABASE_*` in backend2, `VITE_SUPABASE_*` in frontend2)
3. **Settings → Database**: enable the vector extension —

   ```sql
   CREATE EXTENSION IF NOT EXISTS vector;
   ```

4. **Project Settings → Database → Connection string → Session pooler tab.**

   > ⚠️ **Use the Session pooler string, NOT the default direct-connection string.**
   > The direct host (`db.<project-ref>.supabase.co`) is **IPv6-only** and will fail DNS
   > resolution on most home/office networks with `getaddrinfo failed`. See
   > [09 — Problems, #5](09-problems-and-debugging.md#5-supabases-direct-database-host-is-ipv6-only).

   Substitute your DB password and put it in `backend2/.env` as `DATABASE_URL`.
   The `postgresql://` scheme is fine — `config.py` rewrites it to `postgresql+psycopg://`
   automatically.

5. Create the table, once:

   ```bash
   python -m app.db.models
   ```

   → prints `research_sessions table ready`

6. *(Recommended for local dev)* keep embeddings local while history persists to Postgres:

   ```
   VECTOR_BACKEND=chroma
   ```

   Otherwise `auto` will push every embedding insert over the network to Supabase.

### Region matters

Pick the Supabase region **closest to you**. The project's own instance is in
`ap-northeast-1` (Tokyo) while the user is in India, making a bare round-trip cost ~1.8 s.
**Region cannot be changed after project creation** — you have to recreate the project.

---

## Backend environment variables (full reference)

```bash
# --- LLM inference (required) ---
GROQ_API_KEY=
GROQ_MODEL=llama-3.3-70b-versatile      # Synthesizer
GROQ_MODEL_FAST=llama-3.1-8b-instant    # Skeptic + Supervisor

# --- Data sources (optional) ---
SEMANTIC_SCHOLAR_API_KEY=

# --- Persistence / vectors ---
DATABASE_URL=                            # Supabase SESSION POOLER string
VECTOR_BACKEND=auto                      # auto | chroma | pgvector

# --- Auth ---
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=               # backend only — NEVER ship to the frontend

# --- Retrieval tuning (defaults match the report — changing these is a product decision) ---
RETRIEVAL_TOP_K=15
CHUNK_SIZE=1000
CHUNK_OVERLAP=200
MAX_SUPERVISOR_RETRIES=2

# --- Performance (not in .env.example; see config.py) ---
EMBEDDING_MODEL=BAAI/bge-small-en-v1.5   # or bge-base for quality over speed
PDF_PARSER=fast                          # or "markdown" for PyMuPDF4LLM
CITATION_WEIGHT=0.3
CANDIDATE_MULTIPLIER=3

# --- CORS ---
FRONTEND_ORIGIN=http://localhost:5173
```

---

## Deployment

```
Vercel (frontend2)  ──►  Render / Fly.io (backend2, Docker)  ──►  Supabase (Postgres + pgvector + Auth)
```

### Backend → Render

`backend2/Dockerfile`:

```dockerfile
FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
```

`backend2/render.yaml` is a Blueprint with `sync: false` on every secret (they're entered
in the dashboard, never committed). Push the repo, create a Blueprint from
`backend2/render.yaml`, fill in the env vars.

Fly.io works the same way with the same Dockerfile: `fly launch`, then `fly secrets set …`.

### Frontend → Vercel

Set `VITE_API_BASE_URL` to the deployed backend URL. Vite inlines `VITE_*` vars **at build
time**, so changing one requires a rebuild, not just a restart.

### Deployment checklist

- [ ] `docker build` + `docker run` locally, hit `/health`
- [ ] Deployed backend's `/api/research` works from a `curl` **outside** your machine
- [ ] `FRONTEND_ORIGIN` = the real deployed frontend origin — **not `localhost`, and never `*`**
- [ ] `VECTOR_BACKEND` resolves to `pgvector` in production (free-tier disks are wiped on redeploy)
- [ ] `DATABASE_URL` uses the Session pooler host
- [ ] A full query works from the public URL, not just localhost

### Deployment risks to plan for

| Risk | Detail | Mitigation |
|---|---|---|
| **Request timeout** | A run takes 1–3 min; many free-tier proxies cut off sooner | SSE keeps the connection alive with periodic events; verify the platform's limit |
| **Cold starts** | Free tiers sleep; first request pays ~20 s of warm-up on top | The startup warm-up helps only after boot; consider a keep-alive ping |
| **Groq daily quota** | ~24 full queries/day on the free tier after the model split | Paid Dev tier before any public demo |
| **CPU-only embedding** | ~20 s/paper on a small instance, likely worse | The reason `DEFAULT_MAX_RESULTS` is 3 |
| **pgvector path is under-tested** | All end-to-end testing so far used local Chroma | **Test it before deploying** — this is the top pre-deploy task |
| **Memory** | `sentence-transformers` + torch is a heavy image; a 512 MB free instance may OOM | Check the instance size; consider a slim torch build |

---

## Build status

From `.agent/PLAN.md`, honestly recorded:

| Phase | Status |
|---|---|
| 0 — Accounts & secrets | ✅ complete |
| 1 — Ingestion spike | ✅ verified end-to-end |
| 2 — Librarian | ✅ (Swagger UI not yet opened in a browser) |
| 3 — Skeptic + Synthesizer | ✅ verified |
| 4 — Supervisor + retry loop | ✅ verified, incl. retry-cap termination |
| 5 — Streaming API + frontend | ✅ verified (the *unverified* badge path not yet deliberately forced) |
| 6 — Auth + history | ⚠️ code complete; **the authenticated path is not verified end-to-end** (Supabase requires email confirmation and no account has been confirmed) |
| 7 — Deploy | ❌ not started |
| 8 — RAGAS + explainable RAG | ✅ implemented and measured (single-run only; no multi-query average, no ground-truth set) |

**Be precise about this in an interview.** "The core pipeline is verified end-to-end
against real arXiv data and real Groq inference; auth and history are code-complete but
the authenticated path is unverified; deployment hasn't happened yet" is a far better
answer than an unqualified "it's done."
