# 07 — Evaluation & Explainability

Two features that turn "it seems to work" into "here are the numbers". Both were promised
by the project report and both are implemented and measured.

---

## Part 1 — RAGAS-style evaluation

**File:** [`backend2/app/eval/metrics.py`](../backend2/app/eval/metrics.py)
**Endpoint:** `POST /api/evaluate`

### The four metrics

| Metric | Formula | What it catches |
|---|---|---|
| **Faithfulness** | `verified claims / total claims` | hallucination — the model asserting things the sources don't support |
| **Answer Relevance** | `mean cosine(original query, questions the draft answers)` | drift — a fluent, grounded review of the *wrong topic* |
| **Context Precision** | `relevant retrieved chunks / retrieved chunks` | retrieval noise — junk pulled into the top-K |
| **Context Recall** | `claims covered by context / total claims` | retrieval gaps — the answer needing things retrieval didn't find |

The first three catch genuinely different failure modes. That's the point of having four:
a system can score well on one and badly on another, and each points at a different
component (Synthesizer / query understanding / Librarian).

### How each is computed

**Faithfulness** — two batched LLM calls:

```python
claims    = _extract_claims(draft)                               # call 1 → JSON array of claims
supported = _judge_claims_against_context(claims, context)       # call 2 → JSON array of booleans
faithfulness = sum(supported) / len(supported)
```

The judge prompt is explicit: *"Answer only from the excerpts, never from your own
knowledge."* Without that, a model asked "is this claim true?" answers from its parametric
memory, which measures the wrong thing entirely.

**Answer Relevance** — the RAGAS reverse-question trick. Ask the model what 3 research
questions the draft most directly answers, embed those, and measure cosine similarity to
the question actually asked. A drifting review scores lower. One LLM call plus local
vector work.

**Context Precision** — one LLM call judging all retrieved chunks at once for usefulness.

**Context Recall** — see the caveat below.

### Why it's implemented directly instead of using the `ragas` package

Three defensible reasons:

1. **`ragas` is outside the locked stack** in `CLAUDE.md`, and pulls in its own LLM and
   embedding adapters plus dataset machinery.
2. **Token budget is the binding constraint.** This implementation costs a **fixed 4 LLM
   calls per evaluated run** — claim extraction, claim judgement, chunk relevance, question
   generation — by batching each step into a single prompt. The naïve approach (one call
   per claim) would be 20+ calls and would blow the daily quota on a single evaluation.
3. **Defensibility.** The report states the formulas explicitly, so a direct implementation
   means **every number traces to a specific prompt and a specific division**. In a viva
   you can show the line of code that produced any figure.

### Robust JSON parsing

```python
def _parse_json_list(text):
    fenced = re.search(r"```(?:json)?\s*(.+?)```", text, re.DOTALL)   # strip code fences
    if fenced: text = fenced.group(1)
    match = re.search(r"\[.*\]", text, re.DOTALL)                     # find the array
    if not match: return []
    try:    data = json.loads(match.group(0))
    except json.JSONDecodeError: return []
    return data if isinstance(data, list) else []
```

LLMs wrap JSON in prose or code fences often enough that this has to be forgiving. Note
the failure semantics:

```python
out += [False] * (len(claims) - len(out))   # unparsed verdicts count AGAINST the score
```

**A verdict that couldn't be parsed counts as unsupported.** An evaluator that silently
inflates its own score when parsing fails is worse than useless.

### Measured results

First measured run — 3 papers, query *"RAG hallucination in LLMs"*, 20 extracted claims,
15 chunks:

| Metric | Score |
|---|---|
| Faithfulness | **0.75** |
| Answer Relevance | **0.821** |
| Context Precision | **0.80** |
| Context Recall | **0.75** |

### Two caveats — state both before you're asked

#### 1. Context Recall is a proxy, not the textbook metric

The real metric needs **human-authored ground-truth answers** — you measure what fraction
of the ground truth the retrieved context covers. Without a labelled set, it is measured
here as the share of the *draft's* claims the retrieved context can account for (which is
why it equals faithfulness in the code):

```python
# Without human-authored ground truth, recall is measured as the share of the draft's
# claims the retrieved context can account for. Stated plainly because it differs from
# the textbook definition, which assumes a reference answer.
context_recall = faithfulness if claims else 0.0
```

Building a small hand-labelled test set is the top remaining evaluation task.

#### 2. The Supervisor and the evaluator disagree — deliberately

The Supervisor returned `verified: true` on a draft the evaluator scored at **0.75**
faithfulness. **This is not a bug in either.**

- The **Supervisor** judges the draft **holistically** — does this review, as a whole,
  make claims the sources don't support?
- The **evaluator** decomposes the draft into 20 **atomic claims** and judges each in
  isolation.

A well-grounded sentence can contain an unsupported sub-clause. The two are **independent
by design**, and that independence is exactly what makes the metric a *check* rather than
an *echo*. If the evaluator agreed with the Supervisor by construction, it would be
measuring nothing.

Tightening the agreement would mean making the Supervisor claim-by-claim, which multiplies
its token cost — the same cost that is already the system's binding constraint.

### Also not yet done

- **Metrics over a *set* of queries**, not one. A single run is an anecdote. This needs a
  small fixed query set and a script to average across it. Say this openly — claiming
  0.75 faithfulness "as a result" from n=1 is the kind of overclaim an examiner will
  catch.

---

## Part 2 — Explainable RAG (evidence linking)

**Files:** [`app/graph/nodes/evidence.py`](../backend2/app/graph/nodes/evidence.py) ·
[`app/eval/evidence.py`](../backend2/app/eval/evidence.py) ·
`frontend2/src/components/AnnotatedReport.jsx` · `EvidenceView.jsx`

### What the user sees

Every substantive sentence in the review is annotated **in place**:

- **Underlined, dotted** → grounded. Click it and the source passage expands inline, with
  the paper title and the similarity score.
- **Highlighted amber** → no sufficiently similar source passage was found.

Plus a collapsible **evidence trail** below the review — *"Evidence trail — N of M
sentences linked to a source"* — listing each sentence with its passage.

### How it works

```python
chunk_vecs = np.asarray(embeddings.embed_documents(chunk_texts), dtype=np.float32)
sent_vecs  = np.asarray(embeddings.embed_documents(sentences),   dtype=np.float32)

chunk_vecs /= np.linalg.norm(chunk_vecs, axis=1, keepdims=True) + 1e-9   # L2 normalise
sent_vecs  /= np.linalg.norm(sent_vecs,  axis=1, keepdims=True) + 1e-9
sims = sent_vecs @ chunk_vecs.T      # one matrix product = all pairwise cosines
```

Normalising both sides turns the dot product into cosine similarity, so all N×M
comparisons are a single matrix multiply rather than a Python loop. The `+ 1e-9` guards
against a zero vector.

### Design decisions

| Decision | Reasoning |
|---|---|
| **Embeddings, not another LLM pass** | Costs zero tokens (the Groq daily quota is the binding constraint), and reuses the representation *retrieval itself* uses — so the evidence shown is what the system actually reasoned over, not a post-hoc rationalisation by a different model |
| **Runs after the Supervisor settles** | Sits on the `"end"` branch, so it only ever explains the draft that ships — never an intermediate draft about to be rewritten |
| **0.55 similarity floor** | Below it, report "no clear source" rather than pairing the sentence with the nearest match. **A misleading citation is worse than an honest gap.** |
| **Sentences must end in terminal punctuation** | Added after plain-text section titles ("Static vs. Dynamic Retrieval Approaches") were treated as claims needing evidence. A claim ends in `.`/`!`/`?`; a heading doesn't. |
| **Minimum 40 characters** | Labels and stubs aren't claims |

### The honest limitation

> This demonstrates **semantic support, not entailment.** A sentence can closely resemble
> a chunk without being logically entailed by it. Verifying entailment is the Supervisor's
> job, which runs separately. **This feature explains; it does not verify.**

Written into the module docstring. Volunteering this distinction is the single most
credible thing you can say about the feature.

### Verification

- **Threshold validated on a synthetic draft**: a fabricated sentence about quantum
  entanglement scored **0.527** → correctly returned no source. Grounded sentences scored
  **0.965** and **0.778**.
- **In the browser**: 21/21 sentences linked in the trail; clicking reveals the correct
  paper title and passage; 15/21 also annotated inline (see the known limitation in
  [06 — Frontend](06-frontend.md#known-limitation-state-it-before-youre-asked)).

---

## How the two features relate

They are **complementary, not redundant** — and being able to draw this distinction
crisply is worth a lot in an interview:

| | Supervisor | Evidence node | Evaluator (`/api/evaluate`) |
|---|---|---|---|
| **Question it answers** | "Should this ship?" | "Where did this sentence come from?" | "How good was this run?" |
| **Method** | LLM entailment judgement | embedding cosine similarity | LLM claim decomposition + judgement |
| **Cost** | 1 LLM call/iteration | 0 tokens | 4 LLM calls |
| **Granularity** | whole draft | per sentence | per atomic claim |
| **Affects control flow?** | **yes** — routes the graph | no | no |
| **Audience** | the system | the reader | the developer |

The Supervisor is a **gate**. The Evidence node is a **lens**. The evaluator is a
**ruler**.
