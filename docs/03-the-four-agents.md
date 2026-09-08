# 03 — The Four Agents (+ the Evidence Node)

This is the heart of the project. Know this chapter cold.

## Model and temperature assignment

| Agent | Model | Temperature | Why |
|---|---|---|---|
| Librarian | **none — no LLM call** | — | pure ingestion/retrieval; determinism by construction |
| Skeptic | `llama-3.1-8b-instant` | 0.2 | extraction from supplied text, not generation |
| Synthesizer | `llama-3.3-70b-versatile` | 0.7 | the only user-facing prose; needs generative quality |
| Supervisor | `llama-3.1-8b-instant` | 0.2 | comparison against supplied text; must be deterministic |
| Evidence | **none — embeddings only** | — | costs zero tokens; reuses the retrieval representation |

**Why two different models?** It is not primarily about cost. Groq meters quota **per
model**, so routing the Skeptic and Supervisor to the 8B model moves two of the three
calls per iteration onto an entirely separate daily budget. Measured on the same API key:

- `llama-3.3-70b-versatile`: 1,000 requests/day, 100,000 tokens/day
- `llama-3.1-8b-instant`: 14,400 requests/day, separate bucket

At ~12k tokens per query, the 70B daily cap allowed only **~8 complete queries per day** —
a genuine risk of running out of quota mid-viva. The split raised that to **~24**.

**The risk in that change was downgrading the *verifier*.** So the Supervisor was
re-tested on 8B against the same three controlled cases before the change was trusted
(verbatim → verified, paraphrased-but-grounded → verified, fabricated → rejected). All
three still passed with equally specific correction notes.

---

## Agent A — The Librarian

**File:** [`app/graph/nodes/librarian.py`](../backend2/app/graph/nodes/librarian.py)
**Role:** gatekeeper and retriever. **Makes no LLM call at all.**

- **Reads:** `query`, `max_results`
- **Writes:** `papers`, `retrieved_chunks`, `logs`

### Mechanism

```python
papers = gather_papers(query, max_results=max_results)      # search + rank + download

for paper in papers:
    text = parse_pdf_to_text(paper.pdf_path) if paper.pdf_path else paper.title
    docs.extend(chunk_text(text, paper_id=paper.id, paper_title=paper.title))

store = get_vectorstore(collection_key=query)
if docs:
    try:
        store.delete_collection()      # ← critical; see below
    except Exception:
        pass                            # collection didn't exist yet
    store = get_vectorstore(collection_key=query)
    store.add_documents(docs)

results = store.similarity_search(query, k=settings.retrieval_top_k) if docs else []
```

### Three details that matter

**1. `delete_collection()` before ingesting.**
Collections are keyed by a slug of the query text, and `add_documents()` only ever
*appends*. Without the delete, re-running the same query accumulates chunks from every
previous run into one collection — and retrieval can return material this run never
fetched. This caused a real bug: a draft cited *"PyramidTNT"*, a vision-transformer paper
from an earlier test, which was absent from that run's `papers` array entirely. Deleting
first makes `papers` and `retrieved_chunks` consistent **by construction**, and matches
the report's framing of the corpus as dynamic and generated per query.

**2. A failed PDF download does not drop the paper.**
`parse_pdf_to_text(paper.pdf_path) if paper.pdf_path else paper.title` — a paper whose
download failed still gets a row in `papers` and contributes a title-only chunk. The user
sees that it was found, even if the body couldn't be read. Silently dropping it would
make the system look like it never found the paper.

**3. No LLM means no hallucination surface.**
Everything downstream reasons only over text that was genuinely fetched, parsed and
indexed. This is the structural reason the Supervisor's verdict means anything: the
"source of truth" it checks against is not model output.

---

## Agent B — The Skeptic

**File:** [`app/graph/nodes/skeptic.py`](../backend2/app/graph/nodes/skeptic.py)
**Role:** adversarial academic reviewer.

- **Reads:** `query`, `retrieved_chunks`
- **Writes:** `critique_log`, `logs`
- **Model:** `llama-3.1-8b-instant` @ **temperature 0.2**

### System prompt (verbatim — this is product copy, not scaffolding)

```
You are "The Skeptic", an adversarial academic reviewer.
Given excerpts from research papers, do NOT summarize their results or contributions.
Instead, actively hunt for and list:
- stated limitations, threats to validity, or acknowledged weaknesses
- gaps in methodology or sample size the authors admit to
- places where the authors say results were inconclusive or need future work

Output a short bullet list of critique notes. If a chunk has nothing critical, skip it.
```

### Why a separate agent instead of a line in the Synthesizer's prompt

A single writing agent told to "include limitations" produces one hedged paragraph. It
optimises for a coherent, flattering narrative because that is what "write a review"
means. Splitting the role:

- gives the critique its **own temperature** (0.2 — this is extraction, and creativity
  here would mean inventing weaknesses that were never stated);
- makes the critique **inspectable** — `critique_log` is surfaced in the UI as a
  collapsible panel, so the user can see what the system considered problematic;
- makes it **an input the Synthesizer must reconcile with**, not an afterthought it can
  gloss over.

The negative instruction (*"do NOT summarize"*) is load-bearing. Without it the model
defaults to summarising results, because that is overwhelmingly what "given excerpts from
research papers, list…" looks like in training data.

### Output parsing

```python
critique_lines = [line.strip("- ").strip()
                  for line in response.content.splitlines() if line.strip()]
```

Deliberately forgiving — it accepts any bullet style, strips markers, drops blanks. If
there are no chunks at all, the node short-circuits and returns an empty critique rather
than calling the LLM with an empty context.

---

## Agent C — The Synthesizer

**File:** [`app/graph/nodes/synthesizer.py`](../backend2/app/graph/nodes/synthesizer.py)
**Role:** lead author — the only node that produces the user-facing draft.

- **Reads:** `query`, `retrieved_chunks`, `critique_log`, `correction_notes` (retries only)
- **Writes:** `draft`, `iteration` (+1), `logs`
- **Model:** `llama-3.3-70b-versatile` @ **temperature 0.7**

### System prompt (verbatim)

```
You are "The Synthesizer", the lead author of an academic literature review.
Write a structured, thematic literature review (not a paper-by-paper list) grouping findings by
theme, methodology, or chronological evolution. Weave in the critique notes as a balanced view of
limitations, not just successes. Cite papers inline as (Paper Title).

If correction notes are provided, they came from a fact-checker who found unsupported claims in
your previous draft — revise the draft so every claim is directly traceable to the excerpts given.
```

### Why temperature 0.7 here and 0.2 everywhere else

This is the one node whose output a human reads as prose. Low temperature produces
mechanical, repetitive, list-like text — exactly the "paper-by-paper summary" the prompt
forbids. 0.7 buys narrative flow and thematic grouping.

The risk of higher temperature is more hallucination. That risk is **explicitly accepted
and structurally mitigated**: the Supervisor exists precisely so the creative agent can be
allowed creative latitude. This is the cleanest one-sentence justification of the whole
architecture:

> *"We let the writer be creative because we have an independent checker. Without the
> Supervisor we would have had to run the Synthesizer at low temperature and accept worse
> prose."*

### The retry path

On a retry, the user message gets an extra block appended:

```python
if corrections:
    user_content += (
        "\n\nCorrection notes from the Supervisor (fix these in this revision):\n"
        + "\n".join(f"- {c}" for c in corrections)
    )
```

The Synthesizer produces a **full revised draft**, not a diff or patch. That's a
deliberate choice — asking an LLM to emit a patch against its own previous output is
fragile and hard to apply, while a full rewrite is one prompt and one parse.

`iteration` is incremented **here**, by the Synthesizer, not by the Supervisor. It
therefore counts *drafts produced*, which is what the retry cap needs to bound.

---

## Agent D — The Supervisor

**File:** [`app/graph/nodes/supervisor.py`](../backend2/app/graph/nodes/supervisor.py)
**Role:** hallucination guard — the only gate the draft has to pass.

- **Reads:** `retrieved_chunks`, `draft`
- **Writes:** `verified`, `correction_notes`, `logs`
- **Model:** `llama-3.1-8b-instant` @ **temperature 0.2**

### System prompt (verbatim)

```
You are "The Supervisor", a strict fact-checker for an academic literature review.
Cross-reference every factual claim in the draft against the provided source excerpts.

Respond in exactly this format:
VERIFIED: yes|no
NOTES:
- <a specific unsupported claim and why it isn't grounded, one per line>
(leave NOTES empty if VERIFIED: yes)
```

### Parsing contract — defensive by requirement

```python
content = response.content
verified = "VERIFIED: yes" in content or "verified: yes" in content.lower()
notes = []
if not verified:
    after_notes = content.split("NOTES:", 1)[-1] if "NOTES:" in content else content
    notes = [line.strip("- ").strip() for line in after_notes.splitlines() if line.strip()]
```

Three properties, all intentional:

1. **Fail closed.** `verified` is true *only* if the exact marker appears. Any malformed,
   truncated or unexpected response yields `verified: false`. The safe default for a
   safety check is "not verified".
2. **Never raise.** If the model ignores the format entirely, `correction_notes` degrades
   to the whole response body. A malformed LLM response must never throw an unhandled
   exception and kill the graph run — this is a hard rule in `CONVENTIONS.md`.
3. **Case-tolerant** on the verdict marker, because models vary their capitalisation.

### Routing — the cyclic edge

```python
def route_after_supervisor(state: ResearchState) -> str:
    if state.get("verified"):
        return "end"
    if state.get("iteration", 0) >= settings.max_supervisor_retries:
        return "end"          # give up gracefully rather than looping forever
    return "retry"
```

### Trace the retry counter precisely — you will be asked

With `MAX_SUPERVISOR_RETRIES = 2` (the default):

| Step | `iteration` after | Route decision |
|---|---|---|
| Synthesizer (1st draft) | 1 | — |
| Supervisor rejects | 1 | `1 >= 2`? No → **retry** |
| Synthesizer (2nd draft) | 2 | — |
| Supervisor rejects | 2 | `2 >= 2`? Yes → **end** (ships `verified: false`) |

So the default produces **at most 2 Synthesizer drafts, i.e. exactly 1 retry.** The
setting name reads like "2 retries"; the semantics are "cap total drafts at 2". If asked,
say this precisely — it shows you traced the code rather than read the config name.

### Why the cap is non-negotiable

Three independent reasons:

- **Termination.** An unbounded loop against a strict verifier may never converge. The
  API would hang forever.
- **Cost.** Every retry is a *full* Synthesizer pass (70B, full context, plus the
  previous correction notes) **and** a full Supervisor pass. Retries are the single most
  expensive thing the system can do.
- **Honesty.** A capped loop forces the system to admit failure. That admission —
  `verified: false` with the specific objections attached — is more valuable to a
  researcher than a draft massaged until the checker gives up.

### Proof that the Supervisor actually discriminates

This was the most important verification in the whole project. Early on, *every*
full-pipeline run ended `verified: false`, raising the fear that the flag was meaningless
(a checker that never approves is equivalent to no checker at all).

Instead of guessing, the node was tested **in isolation** — hand-written source chunks,
hand-written drafts, no Librarian involved, so retrieval quality could not be a confound:

| Case | Draft | Expected | Result |
|---|---|---|---|
| A | Near-verbatim restatement of the chunks | verified | **verified** ✓ |
| B | Grounded but genuinely paraphrased/synthesised | verified | **verified** ✓ |
| C | Grounded prose + 3 fabricated claims | rejected | **rejected** ✓ |

Case C's notes named each fabrication specifically — e.g. *"claims BERT was trained on
exactly 4.7 trillion tokens, but this information is not present in the provided source
excerpts"* — rather than hedging vaguely.

**Conclusion: the Supervisor was correct all along, and something upstream was feeding it
bad material.** That upstream problem turned out to be bibliography contamination (see
[09 — Problems, #1](09-problems-and-debugging.md#1-bibliography-contamination)). This is
the strongest "I debugged scientifically rather than by intuition" story in the project.

---

## Node E — The Evidence node

**Files:** [`app/graph/nodes/evidence.py`](../backend2/app/graph/nodes/evidence.py) (node)
· [`app/eval/evidence.py`](../backend2/app/eval/evidence.py) (logic)
**Role:** explainability. **Makes no LLM call.**

- **Reads:** `draft`, `retrieved_chunks`
- **Writes:** `evidence`, `logs`

### What it does

For each substantive sentence in the shipped draft, find the retrieved chunk with the
highest cosine similarity, and attach it — or report honestly that there isn't one.

```python
chunk_vecs = embeddings.embed_documents([c["text"] for c in chunks])
sent_vecs  = embeddings.embed_documents(sentences)
# L2-normalise both, then a single matrix product gives all pairwise cosines
sims = sent_vecs @ chunk_vecs.T

best  = int(np.argmax(sims[i]))
score = float(sims[i][best])
if score < 0.55:
    → {"sentence": s, "score": score, "source": None}     # honest "no clear source"
else:
    → {"sentence": s, "score": score,
       "source": {"paper_id", "paper_title", "snippet"}}
```

### Why it runs *after* the Supervisor settles

It sits on the `"end"` branch of the conditional edge, so it only ever processes the
draft that will actually ship. Building evidence for an intermediate draft that is about
to be rewritten would be wasted work and misleading output.

### Why embeddings and not another LLM pass

Two reasons, both defensible:

1. **Zero token cost.** The Groq daily quota is the binding constraint on the whole
   system; adding a 5th LLM call per run would have made it worse.
2. **It reuses the representation retrieval itself uses.** The evidence shown is
   therefore *the evidence the system actually reasoned over*, not a post-hoc
   rationalisation generated by a different model.

### The honest limitation (state this before you're asked)

> Cosine similarity demonstrates **semantic support, not entailment.** A sentence can
> closely resemble a chunk without being logically entailed by it. Verifying entailment
> is the Supervisor's job, which runs separately. **This feature explains; it does not
> verify.**

That distinction is written into the module docstring. Volunteering a limitation like
this is what separates a student who built something from a student who understands it.

### Sentence selection rules

Not every line is a claim. `_sentences()` filters:

- skips markdown structure (`#` headings, bare bullets, table rows);
- strips list markers but keeps the content;
- drops fragments under 40 characters (labels and stubs aren't claims);
- **requires terminal punctuation** — this was added after plain-text section titles
  the Synthesizer wrote without markdown (e.g. *"Static vs. Dynamic Retrieval
  Approaches"*) were being treated as claims needing evidence.

### The 0.55 threshold

Below 0.55, the sentence is reported as unsourced rather than paired with the nearest
match. Rationale: **a misleading citation is worse than an honest gap.** Validated with a
synthetic draft — a fabricated sentence about quantum entanglement scored 0.527 (correctly
rejected) while grounded sentences scored 0.965 and 0.778.
