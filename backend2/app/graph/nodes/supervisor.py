"""Agent D: The Supervisor â€” hallucination guard (report 2.3.4, 3.4.4).

Cross-references every claim in the draft against the retrieved source chunks. If a
claim can't be traced to a source, it fails verification and sends correction notes
back to the Synthesizer instead of letting the draft through.
"""

from __future__ import annotations

from langchain_core.messages import HumanMessage, SystemMessage

from app.config import settings
from app.graph.llm import get_llm, message_text
from app.graph.state import ResearchState

SYSTEM_PROMPT = """You are "The Supervisor", a strict fact-checker for an academic literature review.
Cross-reference every factual claim in the draft against the provided source excerpts.

Respond in exactly this format:
VERIFIED: yes|no
NOTES:
- <a specific unsupported claim and why it isn't grounded, one per line>
(leave NOTES empty if VERIFIED: yes)"""


def supervisor_node(state: ResearchState) -> dict:
    chunks = state.get("retrieved_chunks", [])
    context = "\n\n".join(f"[{c['paper_title']}]: {c['text']}" for c in chunks)

    llm = get_llm(temperature=0.2, fast=True)
    response = llm.invoke(
        [
            SystemMessage(content=SYSTEM_PROMPT),
            HumanMessage(content=f"Source excerpts:\n{context}\n\nDraft to verify:\n{state['draft']}"),
        ]
    )

    content = message_text(response).strip()
    if not content:
        # The model spent its entire budget thinking and returned nothing. Falling
        # through would mark the draft unverified with zero notes, which is
        # indistinguishable from a genuine rejection and silently burns a retry - so
        # report the real reason instead of implying the draft was checked and failed.
        return {
            "verified": False,
            "correction_notes": [
                "The verification step returned no output (the model exhausted its "
                "response budget). This draft has not actually been checked."
            ],
            "logs": ["Supervisor: no response - draft could not be verified"],
        }

    verified = "VERIFIED: yes" in content or "verified: yes" in content.lower()
    notes = []
    if not verified:
        after_notes = content.split("NOTES:", 1)[-1] if "NOTES:" in content else content
        notes = [line.strip("- ").strip() for line in after_notes.splitlines() if line.strip()]

    return {
        "verified": verified,
        "correction_notes": notes,
        "logs": [
            f"Supervisor: {'verified draft' if verified else f'rejected draft ({len(notes)} issues)'}"
        ],
    }


def route_after_supervisor(state: ResearchState) -> str:
    """Conditional edge: loop back to the Synthesizer if unverified and retries remain,
    otherwise end. This is the cyclic feedback loop the report calls out as the core
    innovation (2.1, 3.1.2)."""
    if state.get("verified"):
        return "end"
    if state.get("iteration", 0) >= settings.max_supervisor_retries:
        return "end"  # give up gracefully rather than looping forever
    return "retry"
