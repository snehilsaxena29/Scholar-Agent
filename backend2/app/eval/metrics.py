"""RAGAS-style evaluation (report chapter 2.5 and 3.6).

Implements the four metrics the report commits to:

  Faithfulness      = |verified claims| / |total claims|      (report 3.6.1)
  Answer Relevance  = similarity(original query, questions the draft answers)
  Context Precision = |relevant retrieved chunks| / |retrieved chunks|
  Context Recall    = |claims covered by context| / |total claims|

Implemented directly against `get_llm()` and the local embedding model rather than the
`ragas` pip package. Three reasons, recorded because it is a deliberate deviation:

  1. `ragas` is outside the locked stack in CLAUDE.md, and pulls in its own LLM/embedding
     adapters and dataset machinery.
  2. Token budget is the binding constraint (PROBLEMS_FACED.md problem 4). This
     implementation costs a fixed 4 LLM calls per evaluated run — claim extraction, claim
     judgement, chunk relevance, question generation — by batching each step into a
     single prompt instead of one call per claim.
  3. The formulas are stated explicitly in the report, so a direct implementation is
     defensible in a viva: every number can be traced to a prompt and a division.

Answer Relevance uses embeddings only, so it costs one LLM call plus local vector work.
"""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass

import numpy as np

from app.config import settings
from app.graph.llm import get_llm, message_text
from app.ingestion.embed import get_embeddings
from langchain_core.messages import HumanMessage, SystemMessage

# Judgement is classification, not composition — the small model is appropriate and keeps
# evaluation off the 70B daily budget.
_JUDGE_TEMPERATURE = 0.0


@dataclass
class EvaluationResult:
    faithfulness: float
    answer_relevance: float
    context_precision: float
    context_recall: float
    n_claims: int
    n_chunks: int

    def as_dict(self) -> dict:
        return asdict(self)


def _judge():
    return get_llm(temperature=_JUDGE_TEMPERATURE, fast=True)


def _parse_json_list(text: str) -> list:
    """LLMs wrap JSON in prose or fences often enough that this has to be forgiving."""
    fenced = re.search(r"```(?:json)?\s*(.+?)```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1)
    match = re.search(r"\[.*\]", text, re.DOTALL)
    if not match:
        return []
    try:
        data = json.loads(match.group(0))
        return data if isinstance(data, list) else []
    except json.JSONDecodeError:
        return []


def _extract_claims(draft: str, max_claims: int = 20) -> list[str]:
    llm = _judge()
    resp = llm.invoke(
        [
            SystemMessage(
                content=(
                    "Extract the distinct factual claims made in the text. A claim is a "
                    "single verifiable assertion, not an opinion or a transition. "
                    'Respond ONLY with a JSON array of strings, e.g. ["claim one", "claim two"]. '
                    f"Return at most {max_claims} claims."
                )
            ),
            HumanMessage(content=draft[:12000]),
        ]
    )
    claims = [str(c).strip() for c in _parse_json_list(message_text(resp)) if str(c).strip()]
    return claims[:max_claims]


def _judge_claims_against_context(claims: list[str], context: str) -> list[bool]:
    """One call for all claims: returns a parallel array of booleans."""
    if not claims:
        return []
    numbered = "\n".join(f"{i+1}. {c}" for i, c in enumerate(claims))
    llm = _judge()
    resp = llm.invoke(
        [
            SystemMessage(
                content=(
                    "For each numbered claim, decide whether it can be directly inferred "
                    "from the source excerpts. Answer only from the excerpts, never from "
                    "your own knowledge. Respond ONLY with a JSON array of booleans, one "
                    "per claim, in order."
                )
            ),
            HumanMessage(content=f"SOURCE EXCERPTS:\n{context[:12000]}\n\nCLAIMS:\n{numbered}"),
        ]
    )
    verdicts = _parse_json_list(message_text(resp))
    out = [bool(v) for v in verdicts][: len(claims)]
    out += [False] * (len(claims) - len(out))  # unparsed verdicts count against the score
    return out


def _judge_chunk_relevance(query: str, chunks: list[dict]) -> list[bool]:
    if not chunks:
        return []
    numbered = "\n\n".join(f"{i+1}. {c['text'][:600]}" for i, c in enumerate(chunks))
    llm = _judge()
    resp = llm.invoke(
        [
            SystemMessage(
                content=(
                    "For each numbered excerpt, decide whether it contains information "
                    "useful for answering the research question. Respond ONLY with a JSON "
                    "array of booleans, one per excerpt, in order."
                )
            ),
            HumanMessage(content=f"RESEARCH QUESTION: {query}\n\nEXCERPTS:\n{numbered}"),
        ]
    )
    verdicts = _parse_json_list(message_text(resp))
    out = [bool(v) for v in verdicts][: len(chunks)]
    out += [False] * (len(chunks) - len(out))
    return out


def _answer_relevance(query: str, draft: str) -> float:
    """RAGAS approach: ask what questions the answer would answer, then measure how close
    those are to the question actually asked. A drifting review scores lower."""
    llm = _judge()
    resp = llm.invoke(
        [
            SystemMessage(
                content=(
                    "Read the text and write the 3 research questions it most directly "
                    "answers. Respond ONLY with a JSON array of 3 strings."
                )
            ),
            HumanMessage(content=draft[:8000]),
        ]
    )
    questions = [str(q) for q in _parse_json_list(message_text(resp)) if str(q).strip()]
    if not questions:
        return 0.0

    emb = get_embeddings()
    qv = np.asarray(emb.embed_query(query), dtype=np.float32)
    gv = np.asarray(emb.embed_documents(questions), dtype=np.float32)
    qv /= np.linalg.norm(qv) + 1e-9
    gv /= np.linalg.norm(gv, axis=1, keepdims=True) + 1e-9
    return float(np.mean(gv @ qv))


def evaluate_run(query: str, draft: str, chunks: list[dict]) -> EvaluationResult:
    """Score one completed research run. Costs 4 LLM calls regardless of size."""
    context = "\n\n".join(f"[{c.get('paper_title','')}]: {c['text']}" for c in chunks)

    claims = _extract_claims(draft)
    supported = _judge_claims_against_context(claims, context)
    relevant = _judge_chunk_relevance(query, chunks)

    faithfulness = (sum(supported) / len(supported)) if supported else 0.0
    context_precision = (sum(relevant) / len(relevant)) if relevant else 0.0
    # Without human-authored ground truth, recall is measured as the share of the draft's
    # claims the retrieved context can account for. Stated plainly because it differs from
    # the textbook definition, which assumes a reference answer.
    context_recall = faithfulness if claims else 0.0

    return EvaluationResult(
        faithfulness=round(faithfulness, 3),
        answer_relevance=round(_answer_relevance(query, draft), 3),
        context_precision=round(context_precision, 3),
        context_recall=round(context_recall, 3),
        n_claims=len(claims),
        n_chunks=len(chunks),
    )
