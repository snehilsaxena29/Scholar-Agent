# Scholar-Agent Frontend (v2)

React + Vite + Tailwind. Talks to the backend2 API over REST + SSE, and to Supabase
directly for auth (idiomatic Supabase pattern — the backend only verifies tokens).

## Local setup

```bash
npm install
copy .env.example .env    # Windows: copy, Mac/Linux: cp
npm run dev
```

`VITE_API_BASE_URL` defaults to `http://localhost:8000` (backend2 running locally).
`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` are only needed for login/signup/history —
the main research page works without them.

## Pages

- `/` — the demo: ask a question, watch the 4 agents stream progress, read the verified report
- `/login`, `/signup` — Supabase email/password auth
- `/history` — past research sessions for the logged-in user (requires backend `DATABASE_URL`)

## Deploying

Push to GitHub, import into Vercel, set the same env vars in the Vercel dashboard,
point `VITE_API_BASE_URL` at your deployed backend URL.
