"""FastAPI entrypoint. Two ways to run a research query:

- POST /api/research        -> blocks until the graph finishes, returns the final state
- GET  /api/research/stream  -> Server-Sent Events, one message per agent step, so the
                                 frontend can show "Librarian is searching... Skeptic
                                 found 3 gaps... Supervisor rejected draft, retrying..."
"""

from __future__ import annotations

import json
import uuid

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sse_starlette.sse import EventSourceResponse

from app.auth.dependencies import current_user
from app.config import settings
from app.graph.build import initial_state, research_graph

app = FastAPI(title="Scholar-Agent API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_origin],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ResearchRequest(BaseModel):
    query: str
    max_results: int = 10


class SaveSessionRequest(BaseModel):
    """A finished run, submitted for persistence.

    Deliberately takes the completed result rather than a query: the research itself is
    already done by the time the frontend calls this, and re-running the graph here would
    duplicate several minutes of work and a full round of LLM tokens.
    """

    query: str
    draft: str
    verified: bool
    papers: list[dict] = []


def _describe_failure(exc: Exception) -> str:
    """Turn an exception into something a user can act on.

    Rate limits are by far the most common failure here and are entirely non-obvious
    from a stack trace, so they get a plain-English explanation instead.
    """
    text = str(exc)
    if "rate_limit_exceeded" in text or "429" in text:
        if "per day" in text or "TPD" in text:
            return (
                "The daily Groq token quota for the drafting model has been used up. "
                "It resets on a rolling 24-hour window — or switch to a paid Groq tier "
                "for more headroom."
            )
        return (
            "Groq's per-minute token limit was hit. Wait about a minute and try again."
        )
    if "GROQ_API_KEY" in text:
        return text  # already a clear, actionable message from get_llm()
    return f"The research run failed: {type(exc).__name__}: {text[:300]}"


@app.on_event("startup")
async def warm_up() -> None:
    """Pay the expensive one-off costs at boot rather than on a user's first request.

    Opening the first pooled connection to a remote Supabase instance takes ~9s, and
    loading the local embedding model takes ~8s. Both are one-time per process, so doing
    them here keeps the first real request from absorbing them.
    """
    import anyio

    if settings.database_url:
        try:
            from sqlalchemy import text

            from app.db.models import Base, get_engine

            engine = get_engine(settings.database_url_psycopg)

            def prepare_database() -> None:
                # Idempotent: creates research_sessions only if it is missing. Cloud Run
                # has no shell for a one-off `python -m app.db.models`, and against a fresh
                # Supabase project the first save otherwise returned 500.
                Base.metadata.create_all(engine)
                with engine.connect() as conn:
                    conn.execute(text("select 1"))

            await anyio.to_thread.run_sync(prepare_database)
        except Exception as exc:  # never block startup on a warm-up failure
            print(f"[startup] database warm-up skipped: {exc}")

    try:
        from app.ingestion.embed import get_embeddings

        await anyio.to_thread.run_sync(get_embeddings)
    except Exception as exc:
        print(f"[startup] embedding warm-up skipped: {exc}")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/api/research")
async def run_research(request: ResearchRequest):
    final_state = await research_graph.ainvoke(initial_state(request.query, request.max_results))
    return {
        "query": final_state["query"],
        "draft": final_state["draft"],
        "verified": final_state["verified"],
        "papers": final_state["papers"],
        # Surfaced so an unverified result can explain itself rather than just showing a
        # red badge — correction_notes are the Supervisor's specific objections.
        "correction_notes": final_state["correction_notes"],
        "critique_log": final_state["critique_log"],
        "evidence": final_state.get("evidence", []),
        "logs": final_state["logs"],
    }


@app.post("/api/evaluate")
async def evaluate(request: ResearchRequest):
    """Run the pipeline and score it with the RAGAS-style metrics from report ch. 2.5/3.6.

    Separate from /api/research because evaluation costs 4 extra LLM calls and is a
    measurement tool, not part of the product path.
    """
    from app.eval.metrics import evaluate_run

    final_state = await research_graph.ainvoke(initial_state(request.query, request.max_results))
    scores = evaluate_run(
        final_state["query"], final_state["draft"], final_state["retrieved_chunks"]
    )
    return {
        "query": final_state["query"],
        "verified": final_state["verified"],
        "papers": final_state["papers"],
        "metrics": scores.as_dict(),
    }


@app.get("/api/history")
async def list_history(user=Depends(current_user)):
    """Past research sessions for the logged-in user.
    Requires DATABASE_URL + the research_sessions table (see app/db/models.py)."""
    from app.db.models import ResearchSession, get_session_factory

    if not settings.database_url:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "History is unavailable: DATABASE_URL is not configured on the backend.",
        )

    Session = get_session_factory(settings.database_url_psycopg)
    with Session() as db:
        # Only the columns the list actually renders. Drafts are full literature reviews;
        # selecting them here meant every list request shipped every review ever saved
        # (measured: 0.16s -> 0.87s for just two rows). Fetch one via /api/history/{id}.
        rows = (
            db.query(
                ResearchSession.id,
                ResearchSession.query,
                ResearchSession.verified,
                ResearchSession.papers,
                ResearchSession.created_at,
            )
            .filter(ResearchSession.user_id == user.id)
            .order_by(ResearchSession.created_at.desc())
            .all()
        )
        return [
            {
                "id": r.id,
                "query": r.query,
                "verified": r.verified,
                "papers": r.papers,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ]


@app.get("/api/history/{session_id}")
async def get_history_item(session_id: str, user=Depends(current_user)):
    """One saved run, including its draft. Scoped to the caller — a session id belonging
    to another user must read as absent, not forbidden."""
    from app.db.models import ResearchSession, get_session_factory

    if not settings.database_url:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "History is unavailable: DATABASE_URL is not configured on the backend.",
        )

    Session = get_session_factory(settings.database_url_psycopg)
    with Session() as db:
        row = (
            db.query(ResearchSession)
            .filter(
                ResearchSession.id == session_id,
                ResearchSession.user_id == user.id,
            )
            .first()
        )
        if row is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "No such research session.")
        return {
            "id": row.id,
            "query": row.query,
            "draft": row.draft,
            "verified": row.verified,
            "papers": row.papers,
            "created_at": row.created_at.isoformat(),
        }


@app.post("/api/history")
async def save_history(request: SaveSessionRequest, user=Depends(current_user)):
    """Persist a finished run against the logged-in user.

    The research endpoints stay anonymous so the demo works without an account; the
    frontend calls this afterwards only when someone is signed in.
    """
    from app.db.models import ResearchSession, get_session_factory

    if not settings.database_url:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "History is unavailable: DATABASE_URL is not configured on the backend.",
        )

    Session = get_session_factory(settings.database_url_psycopg)
    session_id = str(uuid.uuid4())
    with Session() as db:
        db.add(
            ResearchSession(
                id=session_id,
                user_id=user.id,
                query=request.query,
                draft=request.draft,
                verified=request.verified,
                papers=request.papers,
            )
        )
        db.commit()

    return {"id": session_id, "saved": True}


@app.get("/api/research/stream")
async def stream_research(query: str, max_results: int = 10):
    async def event_generator():
        state = dict(initial_state(query, max_results))
        # stream_mode="updates" yields {node_name: partial_state} after each node runs —
        # we fold each partial update into our running copy so the final merged state
        # is available for the "done" event without invoking the graph a second time.
        try:
            async for event in research_graph.astream(state, stream_mode="updates"):
                for node_name, partial_state in event.items():
                    for key, value in partial_state.items():
                        if key == "logs":
                            state["logs"] = state.get("logs", []) + value
                        else:
                            state[key] = value
                    yield {
                        "event": "step",
                        "data": json.dumps(
                            {"node": node_name, "logs": partial_state.get("logs", [])}
                        ),
                    }
        except Exception as exc:
            # Without this the connection just drops, and the browser reports a generic
            # EventSource failure — indistinguishable from "the server is down". The
            # actual cause (almost always an upstream rate limit) has to reach the user.
            # Note the event is named "failed", not "error": EventSource dispatches a
            # server event named "error" through its own onerror handler, so the message
            # would be swallowed.
            yield {
                "event": "failed",
                "data": json.dumps({"message": _describe_failure(exc)}),
            }
            return

        yield {
            "event": "done",
            "data": json.dumps(
                {
                    "draft": state.get("draft", ""),
                    "verified": state.get("verified", False),
                    "papers": state.get("papers", []),
                    "correction_notes": state.get("correction_notes", []),
                    "critique_log": state.get("critique_log", []),
                    "evidence": state.get("evidence", []),
                }
            ),
        }

    return EventSourceResponse(event_generator())
