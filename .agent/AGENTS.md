# AGENTS.md — Agent Contracts

The exact contract for each of the four LangGraph nodes: what it reads from
`ResearchState`, what it writes back, its prompt, and its temperature. Implement these
**verbatim** — the prompts are product copy tuned to the report's design (adversarial
Skeptic, thematic-not-paper-by-paper Synthesizer, prove-it-wrong Supervisor). Don't
"improve" the wording without asking; do fix an actual bug in the parsing logic.

Graph wiring lives in `app/graph/build.py`:
`START -> librarian -> skeptic -> synthesizer -> supervisor -> (retry: synthesizer | end: END)`

## Model assignment

| Agent | Model | Setting | Why |
|---|---|---|---|
| Librarian | *(none — no LLM call)* | — | pure ingestion/retrieval |
| Skeptic | `llama-3.1-8b-instant` | `groq_model_fast` | extracts stated limitations from supplied text |
| Synthesizer | `llama-3.3-70b-versatile` | `groq_model` | writes the user-facing review; the one agent that needs generative quality |
| Supervisor | `llama-3.1-8b-instant` | `groq_model_fast` | compares claims against supplied text |

Both come from `get_llm(temperature, model=...)`. The split is not only about cost:
Groq meters quota **per model**, so routing two of the three calls to the smaller model
moves them onto a separate daily budget — the 70B free tier allows only ~8 full queries
per day otherwise. See `.agent/PROBLEMS_FACED.md` problem 4.

If Skeptic or Supervisor output quality degrades noticeably at 8B, raise it back to
`groq_model` for that agent rather than weakening its prompt.

## Agent A — Librarian (`app/graph/nodes/librarian.py`)

**Role:** gatekeeper + retriever. Does not call the LLM at all — this node is pure
ingestion, not generation.

- **Reads:** `query`, `max_results`
- **Writes:** `papers`, `retrieved_chunks`, `logs`
- **Mechanism:**
  1. `gather_papers(query, max_results)` — arXiv search + best-effort Semantic Scholar
     citation-count enrichment (fetch.py)
  2. For each paper, `parse_pdf_to_text` (PyMuPDF4LLM) then `chunk_text` (1000/200)
  3. `get_vectorstore(collection_key=query).add_documents(docs)`
  4. `similarity_search(query, k=RETRIEVAL_TOP_K)` (default 15) — cosine similarity
- **Failure mode to preserve:** a paper whose PDF download fails still gets a row in
  `papers` (title-only chunk instead of full text) rather than silently dropping it —
  the user should see it was found even if the body couldn't be parsed.

## Agent B — Skeptic (`app/graph/nodes/skeptic.py`)

**Role:** adversarial critique — hunts for what's wrong or missing, not what the papers claim to show.

- **Reads:** `query`, `retrieved_chunks`
- **Writes:** `critique_log`, `logs`
- **Temperature:** 0.2 (deterministic — this is extraction, not creative writing)
- **System prompt (verbatim):**
  > You are "The Skeptic", an adversarial academic reviewer.
  > Given excerpts from research papers, do NOT summarize their results or contributions.
  > Instead, actively hunt for and list:
  > - stated limitations, threats to validity, or acknowledged weaknesses
  > - gaps in methodology or sample size the authors admit to
  > - places where the authors say results were inconclusive or need future work
  >
  > Output a short bullet list of critique notes. If a chunk has nothing critical, skip it.

## Agent C — Synthesizer (`app/graph/nodes/synthesizer.py`)

**Role:** lead author — the only node that produces the user-facing draft.

- **Reads:** `query`, `retrieved_chunks`, `critique_log`, `correction_notes` (if this is a retry)
- **Writes:** `draft`, `iteration` (+1), `logs`
- **Temperature:** 0.7 (narrative flow, per the report — this is the one node allowed
  more creative latitude)
- **System prompt (verbatim):**
  > You are "The Synthesizer", the lead author of an academic literature review.
  > Write a structured, thematic literature review (not a paper-by-paper list) grouping
  > findings by theme, methodology, or chronological evolution. Weave in the critique
  > notes as a balanced view of limitations, not just successes. Cite papers inline as
  > (Paper Title).
  >
  > If correction notes are provided, they came from a fact-checker who found unsupported
  > claims in your previous draft — revise the draft so every claim is directly traceable
  > to the excerpts given.
- **On retry:** the user message additionally includes the Supervisor's
  `correction_notes` from the previous iteration. The Synthesizer must produce a full
  revised draft, not a diff/patch.

## Agent D — Supervisor (`app/graph/nodes/supervisor.py`)

**Role:** hallucination guard — the only gate the draft has to pass before it ships.

- **Reads:** `retrieved_chunks`, `draft`
- **Writes:** `verified`, `correction_notes`, `logs`
- **Temperature:** 0.2 (deterministic fact-checking)
- **System prompt (verbatim):**
  > You are "The Supervisor", a strict fact-checker for an academic literature review.
  > Cross-reference every factual claim in the draft against the provided source excerpts.
  >
  > Respond in exactly this format:
  > VERIFIED: yes|no
  > NOTES:
  > - <a specific unsupported claim and why it isn't grounded, one per line>
  > (leave NOTES empty if VERIFIED: yes)
- **Parsing contract:** `verified` is `True` iff the response contains `VERIFIED: yes`
  (case-insensitive). Everything after a `NOTES:` marker is split into one note per
  non-empty line. If the model doesn't follow the format, `correction_notes` degrades to
  the whole response body rather than crashing — never let a malformed LLM response
  throw an unhandled exception in this node.

### Routing (`route_after_supervisor`, in `supervisor.py`)

```
if state.verified:                          -> "end"
elif state.iteration >= MAX_SUPERVISOR_RETRIES:  -> "end"   # give up gracefully
else:                                        -> "retry"  (back to synthesizer)
```

`MAX_SUPERVISOR_RETRIES` defaults to 2 (`app/config.py`). A draft that exhausts retries
still ships — with `verified: false` — rather than the API hanging or erroring. The
frontend (`ReportView.jsx`) is responsible for surfacing the unverified state to the
user; it must never silently present an unverified draft as if it were verified.
