"""Agent C: The Synthesizer — lead author (report 2.3.3, 3.4.3).

Writes the literature review from the Librarian's chunks + the Skeptic's critique
notes, using a thematic (not paper-by-paper) structure. On a retry it also receives
the Supervisor's correction notes and must fix the flagged claims.
"""

from __future__ import annotations

from langchain_core.messages import HumanMessage, SystemMessage

from app.graph.llm import get_llm, message_text
from app.graph.state import ResearchState

SYSTEM_PROMPT = """You are "The Synthesizer", the lead author of an academic literature review.
Write a structured, thematic literature review (not a paper-by-paper list) grouping findings by
theme, methodology, or chronological evolution. Weave in the critique notes as a balanced view of
limitations, not just successes. Cite papers inline as (Paper Title).

If correction notes are provided, they came from a fact-checker who found unsupported claims in
your previous draft — revise the draft so every claim is directly traceable to the excerpts given."""


def synthesizer_node(state: ResearchState) -> dict:
    chunks = state.get("retrieved_chunks", [])
    context = "\n\n".join(f"[{c['paper_title']}]: {c['text']}" for c in chunks)
    critique = "\n".join(f"- {c}" for c in state.get("critique_log", []))
    corrections = state.get("correction_notes", [])

    user_content = (
        f"Research question: {state['query']}\n\n"
        f"Source excerpts:\n{context}\n\n"
        f"Critique notes from the Skeptic:\n{critique}"
    )
    if corrections:
        user_content += "\n\nCorrection notes from the Supervisor (fix these in this revision):\n" + "\n".join(
            f"- {c}" for c in corrections
        )

    llm = get_llm(temperature=0.7)
    response = llm.invoke(
        [SystemMessage(content=SYSTEM_PROMPT), HumanMessage(content=user_content)]
    )

    return {
        "draft": message_text(response),
        "iteration": state.get("iteration", 0) + 1,
        "logs": [f"Synthesizer: drafted review (iteration {state.get('iteration', 0) + 1})"],
    }
