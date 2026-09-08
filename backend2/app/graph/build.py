"""Wires the four agents into the cyclic StateGraph described in report 3.1.2:
Librarian -> Skeptic -> Synthesizer -> Supervisor -> (retry Synthesizer | end)."""

from __future__ import annotations

from langgraph.graph import END, START, StateGraph

from app.graph.nodes.evidence import evidence_node
from app.graph.nodes.librarian import librarian_node
from app.graph.nodes.skeptic import skeptic_node
from app.graph.nodes.supervisor import route_after_supervisor, supervisor_node
from app.graph.nodes.synthesizer import synthesizer_node
from app.graph.state import ResearchState


def build_graph():
    graph = StateGraph(ResearchState)

    graph.add_node("librarian", librarian_node)
    graph.add_node("skeptic", skeptic_node)
    graph.add_node("synthesizer", synthesizer_node)
    graph.add_node("supervisor", supervisor_node)
    graph.add_node("evidence", evidence_node)

    graph.add_edge(START, "librarian")
    graph.add_edge("librarian", "skeptic")
    graph.add_edge("skeptic", "synthesizer")
    graph.add_edge("synthesizer", "supervisor")

    # "end" routes through the evidence node rather than straight to END, so the sentence
    # -> source links are always built against the draft that actually ships (verified or
    # not), and never against an intermediate draft that is about to be revised.
    graph.add_conditional_edges(
        "supervisor",
        route_after_supervisor,
        {"retry": "synthesizer", "end": "evidence"},
    )
    graph.add_edge("evidence", END)

    return graph.compile()


# Compiled once per process — LangGraph graphs are stateless/reentrant across invocations.
research_graph = build_graph()


def initial_state(query: str, max_results: int = 10) -> ResearchState:
    return ResearchState(
        query=query,
        max_results=max_results,
        papers=[],
        retrieved_chunks=[],
        critique_log=[],
        draft="",
        verified=False,
        correction_notes=[],
        iteration=0,
        evidence=[],
        logs=[],
    )
