# Scholar-Agent Backend (v2)

> Deployed on Google Cloud Run. Secrets - `GOOGLE_API_KEY`, `DATABASE_URL`,
> `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `FRONTEND_ORIGIN` - are set as Cloud Run
> environment variables, never committed. See `DEPLOYMENT.md`.


FastAPI + LangGraph implementation of the 4-agent Librarian / Skeptic / Synthesizer /
Supervisor pipeline described in the project report.

## Local setup

```bash
python -m venv .venv
.venv\Scripts\activate        # Windows
# source .venv/bin/activate   # Mac/Linux

pip install -r requirements.txt
copy .env.example .env        # Windows: copy, Mac/Linux: cp
```

Edit `.env` — at minimum you need `GROQ_API_KEY` (free at https://console.groq.com/keys)
to run anything. Everything else has a working fallback for local dev:

| Env var | If unset |
|---|---|
| `DATABASE_URL` | Falls back to a local Chroma store in `./data/chroma` — fine for dev, **not** for anything you deploy (see backend2/app/ingestion/vectorstore.py) |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | `/api/history` endpoints will error when called, but `/api/research` (the core demo) works fine without them |

Run it:

```bash
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Swagger UI: http://localhost:8000/docs

Try the pipeline:

```bash
curl -X POST http://localhost:8000/api/research -H "Content-Type: application/json" -d "{\"query\": \"retrieval augmented generation for scientific literature review\"}"
```

Or watch it stream agent-by-agent:

```
GET http://localhost:8000/api/research/stream?query=retrieval+augmented+generation
```
(open directly in a browser tab, or consume via `EventSource` from the frontend)

## Enabling persistence (history) + production vector store

1. Create a free project at https://supabase.com
2. Settings -> API: copy the Project URL and `anon` key into `.env`
3. Settings -> Database: enable the `vector` extension, copy the connection string into `DATABASE_URL`
4. `python -m app.db.models` once to create the `research_sessions` table

## Deploying

`render.yaml` is set up for Render's Docker runtime — push this repo, create a Blueprint
from `backend2/render.yaml`, and fill in the env vars in the dashboard. Fly.io works the
same way with the same Dockerfile (`fly launch`, then `fly secrets set ...`).
