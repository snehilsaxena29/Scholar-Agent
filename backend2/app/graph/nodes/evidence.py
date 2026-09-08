"""Final node: attach per-sentence source evidence to the settled draft.

Runs after the Supervisor has either verified the draft or exhausted its retries, so it
only ever processes the draft that will actually ship. It makes no LLM call — see
app/eval/evidence.py for why.
"""

from __future__ import annotations

from app.eval.evidence import link_evidence
from app.graph.state import ResearchState


def evidence_node(state: ResearchState) -> dict:
    evidence = link_evidence(state.get("draft", ""), state.get("retrieved_chunks", []))
    sourced = sum(1 for e in evidence if e["source"])
    return {
        "evidence": evidence,
        "logs": [f"Evidence: linked {sourced}/{len(evidence)} sentences to source passages"],
    }
