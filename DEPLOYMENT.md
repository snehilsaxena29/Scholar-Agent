# Deploying Scholar-Agent

| Piece | Host | Why |
|---|---|---|
| `backend2/` (FastAPI + LangGraph) | **Google Cloud Run** | Needs ~700 MB RAM for the local embedding model; Cloud Run scales to zero so an idle demo costs nothing |
| `frontend2/` (React + Vite) | **Vercel** | Static build, free, no card |
| Postgres + pgvector + Auth | **Supabase** | Already in use |

> Hugging Face Spaces was the earlier plan. As of ~8 July 2026 the Docker and Gradio
> SDKs require a PRO subscription; only Static Spaces remain free. HF's pricing page
> still advertises free CPU Basic, which is misleading.

## Why not a 512 MB free tier

Measured RSS of this backend, importing the real graph and embedding one batch:

| Stage | RSS |
|---|---|
| bare python | 19.6 MB |
| + fastapi/uvicorn | 48.4 MB |
| + full graph import (pulls torch) | 497.0 MB |
| + embedding model loaded | 521.0 MB |
| + one 32-chunk batch | **687.7 MB** |

That rules out Render/Koyeb free tiers (512 MB). Cloud Run lets you ask for 2 GiB.

If you ever *do* need to fit 512 MB: most of that 497 MB is torch, and it is dragged in
by `langchain-text-splitters`, whose `__init__.py` eagerly imports the
SentenceTransformers splitter this project never uses. That import is wrapped in
`try/except ImportError`, so simply not installing `sentence-transformers` (and moving
embeddings to an API) drops the whole app to **~170 MB**.

## Order matters

Backend first, then frontend, then come back and set `FRONTEND_ORIGIN`. The two
reference each other, and until that last step CORS blocks every call.

## 1. Backend to Cloud Run

You need a Google account with **billing enabled**. The card is for verification; the
free tier below is real, but see *Costs* — it is not exactly zero.

```bash
gcloud auth login
gcloud config set project YOUR_PROJECT_ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com
```

Deploy straight from source — Cloud Build builds the Dockerfile in the cloud, so you do
**not** need Docker installed locally:

```bash
gcloud run deploy scholar-agent-backend \
  --source backend2 \
  --region asia-northeast1 \
  --allow-unauthenticated \
  --memory 2Gi \
  --cpu 2 \
  --timeout 900 \
  --concurrency 2 \
  --min-instances 0 \
  --max-instances 2
```

Each flag is load-bearing:

| Flag | Why |
|---|---|
| `--region asia-northeast1` | Tokyo - same region as the Supabase project. A run makes dozens of backend-to-database round-trips but only one SSE stream to the user, so the backend belongs next to the database, not next to you |
| `--memory 2Gi` | Peak measured 688 MB for one run; 2 GiB leaves room for two |
| `--cpu 2` | Embedding is CPU-bound (~20s for 150 chunks); 1 vCPU roughly doubles it |
| `--timeout 900` | A run takes ~95s, more with Supervisor retries. The 300s default is too tight |
| `--concurrency 2` | Each in-flight run holds ~700 MB. Cloud Run's default of 80 would OOM instantly |
| `--min-instances 0` | Scale to zero. Costs nothing idle, at the price of a cold start |
| `--max-instances 2` | Cost ceiling. Without it a traffic spike can bill you |

### Environment variables

Set these on the service (Cloud Run console → *Edit & deploy new revision* →
*Variables & Secrets*, or `--set-env-vars`):

| Variable | Value |
|---|---|
| `LLM_PROVIDER` | `google` |
| `GOOGLE_API_KEY` | your Gemini key |
| `VECTOR_BACKEND` | **`pgvector`** |
| `DATABASE_URL` | Supabase **Session pooler** string |
| `SUPABASE_URL` | your project URL |
| `SUPABASE_ANON_KEY` | anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | service role key |
| `FRONTEND_ORIGIN` | Vercel URL — set in step 3 |

`VECTOR_BACKEND=pgvector` is not optional. Cloud Run's filesystem is in-memory, so a
Chroma store on disk would be written into your 2 GiB and then vanish on the next cold
start.

Use `--set-secrets` with Secret Manager instead of `--set-env-vars` if you want the keys
out of the service config. Either way they are never committed.

Verify: `curl https://YOUR-SERVICE.run.app/health` → `{"status":"ok"}`.

## 2. Frontend to Vercel

Import the repo, then set **Root Directory** to `frontend2` (it will not build from the
repo root). `frontend2/vercel.json` already handles the SPA rewrites, without which any
deep link 404s on refresh.

Environment variables:

| Variable | Value |
|---|---|
| `VITE_API_BASE_URL` | your Cloud Run URL, no trailing slash |
| `VITE_SUPABASE_URL` | your project URL |
| `VITE_SUPABASE_ANON_KEY` | anon key |

Only the anon key ever reaches the browser. The service-role key and `GOOGLE_API_KEY`
stay backend-only.

## 3. Close the loop

Set `FRONTEND_ORIGIN` on Cloud Run to the exact Vercel URL (scheme, no trailing slash)
and redeploy the revision. Never widen CORS to `*` to debug this — the failure you would
be hiding is exactly the one worth seeing.

## Costs

The Cloud Run free tier is 2M requests, 180,000 vCPU-seconds and 360,000 GiB-seconds per
month. At `--cpu 2 --memory 2Gi` the vCPU allowance binds first: 90,000 instance-seconds,
or roughly **700 research runs a month** at ~95s plus cold start.

Not free: **Artifact Registry**. The image is ~2 GB (torch dominates) against a 0.5 GB
free allowance, so expect roughly **$0.15/month** in storage. Delete superseded image
versions to keep it at the floor:

```bash
gcloud artifacts docker images list --include-tags
```

## Gotchas

- **Cold starts.** Scaled to zero, the first request pays container start plus model
  load. The model is baked into the image at build time specifically so this is a disk
  read, not a 90 MB download — locally that boot took 19s.
- **Supabase direct host is IPv6-only.** Use the Session pooler connection string, not
  the direct one.
- **Runs take 60-120s.** That is the design, not a hang. The SSE stream emits per-node
  progress; Cloud Run's 900s timeout covers it.
- **No Hugging Face token is required.** `BAAI/bge-small-en-v1.5` is public and
  non-gated, it is downloaded once at image build, and the container then runs with
  `HF_HUB_OFFLINE=1` so it never contacts the Hub again. If a Cloud Build ever fails
  with a 429 from huggingface.co, pass a **read-only** token as a build secret - never
  as a Cloud Run runtime variable, and never a write-scoped token.
- **Retrieval defaults are product decisions.** top-K 15, chunk 1000/200, temps 0.2/0.7.
  Do not retune them to make deploys cheaper.
