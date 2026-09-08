"""Agent B: The Skeptic — adversarial critique (report 2.3.2, 3.4.2).

Deliberately hunts for limitations/gaps/threats-to-validity language instead of
results, so the Synthesizer gets a critical lens rather than just a summary.
"""

from __future__ import annotations

from langchain_core.messages import HumanMessage, SystemMessage

from app.config import settings
from app.graph.llm import get_llm
from app.graph.state import ResearchState

SYSTEM_PROMPT = """You are "The Skeptic", an adversarial academic reviewer.
Given excerpts from research papers, do NOT summarize their results or contributions.
Instead, actively hunt for and list:
- stated limitations, threats to validity, or acknowledged weaknesses
- gaps in methodology or sample size the authors admit to
- places where the authors say results were inconclusive or need future work

Output a short bullet list of critique notes. If a chunk has nothing critical, skip it."""


def skeptic_node(state: ResearchState) -> dict:
    chunks = state.get("retrieved_chunks", [])
    if not chunks:
        return {"critique_log": [], "logs": ["Skeptic: no chunks to critique"]}

    context = "\n\n".join(f"[{c['paper_title']}]: {c['text']}" for c in chunks)
    llm = get_llm(temperature=0.2, model=settings.groq_model_fast)

    response = llm.invoke(
        [
            SystemMessage(content=SYSTEM_PROMPT),
            HumanMessage(content=f"Research question: {state['query']}\n\nExcerpts:\n{context}"),
        ]
    )

    critique_lines = [line.strip("- ").strip() for line in response.content.splitlines() if line.strip()]

    return {
        "critique_log": critique_lines,
        "logs": [f"Skeptic: extracted {len(critique_lines)} critique notes"],
    }
