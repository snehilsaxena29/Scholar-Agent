# 11 — Interview Preparation

---

## Part 1 — Your 60-second pitch

Rehearse this until it's automatic.

> "Scholar-Agent turns a research question into a literature review that has been
> fact-checked against its own sources.
>
> The problem it solves is that LLMs hallucinate citations, and plain RAG doesn't fix
> that — it grounds the *input* but nothing ever checks the *output*.
>
> So instead of one LLM call, I built four specialised agents orchestrated as a **cyclic**
> LangGraph state machine. A **Librarian** fetches papers from arXiv, ranks them by
> relevance *and* citation impact, parses and chunks the PDFs, embeds them locally, and
> retrieves the top-15 passages. A **Skeptic** reads those adversarially and extracts
> stated limitations rather than results. A **Synthesizer** drafts a thematic review. And
> a **Supervisor** cross-checks every claim against the source passages — and if a claim
> isn't grounded, it routes the draft *back* to the Synthesizer with specific correction
> notes.
>
> The loop is capped, so it always terminates. If the cap is hit, the review still ships,
> but flagged unverified, with the Supervisor's objections shown to the user. There's also
> a final non-LLM pass that links every sentence back to the passage that supports it, so
> a reader can audit any individual claim.
>
> The most interesting bug: every run was failing verification, and there were two possible
> explanations with opposite fixes — either the checker was broken, or something upstream
> was feeding it bad data. I tested the Supervisor in isolation with hand-written drafts
> and proved it discriminated correctly. The real cause was that each paper's own
> bibliography was being indexed and retrieved as if it were findings, so the writer was
> citing papers it had only seen in a reference list. Stripping references removed 99% of
> those entries, and runs started passing verification."

**Why this works:** problem → architecture → the honest failure mode → a debugging story
with a real conclusion. It signals engineering judgement, not just implementation.

---

## Part 2 — Numbers to memorise

| Fact | Number |
|---|---|
| Agents | 4 (+1 non-LLM evidence node) |
| Retrieval top-K | 15 |
| Chunk size / overlap | 1000 / 200 chars |
| Retry cap | `MAX_SUPERVISOR_RETRIES = 2` → **2 total drafts, 1 retry** |
| Temperatures | 0.2 Skeptic, **0.7 Synthesizer**, 0.2 Supervisor |
| Models | 70B Synthesizer, 8B Skeptic + Supervisor |
| Embedding | `bge-small-en-v1.5`, 384-dim, local CPU |
| Evidence similarity floor | 0.55 |
| Citation weight | 0.3 |
| Candidate multiplier | 3× |
| Run time (3 papers) | **57 s** (was 153 s before optimisation) |
| Bibliography contamination | **522 → 4 entries** across 8 papers (99.2%) |
| PDF parse speedup | 30.7 s → **0.6 s** (~50×) |
| Embedding speedup | 53.4 s → **19.7 s** (2.7×) |
| DB engine caching | first connection **11.4 s**, was paid **per request** |
| RAGAS scores | faithfulness 0.75 · relevance 0.821 · precision 0.80 · recall 0.75 |
| Groq free tier | 12k tokens/min, **100k tokens/day** → ~8 queries/day on 70B, ~24 after the split |

---

## Part 3 — Questions you will be asked

### Architecture

**Q: Why LangGraph and not a LangChain chain?**
Because the pipeline has a **cycle**: Supervisor → Synthesizer → Supervisor, with an exit
condition that depends on runtime state. A sequential chain is a DAG and can't express
that. I'd otherwise be hand-rolling a `while` loop plus state merging plus per-node
streaming — all of which LangGraph gives me declaratively. Specifically I use typed shared
state with a custom reducer, conditional edges for routing, and `astream(stream_mode=
"updates")` to drive the frontend's live agent trace.

**Q: Walk me through the state object.**
One `TypedDict`, `ResearchState`, is the only channel between nodes. Each node reads what
it needs and returns a *partial* dict that LangGraph merges in. Fields are last-write-wins
by default — except `logs`, which is `Annotated[list[str], operator.add]`, so returns are
**concatenated** rather than replaced. Without that reducer each node would wipe the
previous node's log line and the agent trace would only ever show the last step.

**Q: How does the retry loop terminate?**
`route_after_supervisor` is a conditional edge. If `verified` → end. Else if
`iteration >= MAX_SUPERVISOR_RETRIES` → end. Else → retry. `iteration` is incremented by
the *Synthesizer*, so it counts drafts. With the default of 2: draft 1 → reject → `1>=2`
false → retry → draft 2 → reject → `2>=2` true → end. **So it's 2 drafts, 1 retry.** The
cap exists for three reasons: an unbounded loop against a strict checker may never
converge; every retry is a full 70B pass plus a full Supervisor pass, which is the most
expensive thing the system does; and being forced to admit failure is more useful to a
researcher than a draft massaged until the checker gives up.

**Q: Why four agents instead of one good prompt?**
Different temperatures (0.7 for prose, 0.2 for checking — one call can only have one),
different models (only the Synthesizer needs 70B), and independence — a model asked to
critique its own output in the same context is anchored on it. The Supervisor sees the
draft and the sources, *not* the Synthesizer's reasoning, which is what makes the check
meaningful. Plus each agent's output is separately inspectable, which is what the UI
surfaces.

**Q: Why doesn't the Librarian use an LLM?**
Because it produces the ground truth everything else is checked against. If the Librarian
could hallucinate, the Supervisor's verdict would be meaningless. Retrieval is mechanical:
search, download, parse, chunk, embed, cosine-search.

### RAG & retrieval

**Q: Why chunk size 1000 with 200 overlap?**
1000 characters is roughly 150–250 tokens — big enough to hold a complete argument, small
enough that 15 fit in context alongside a prompt. The 20% overlap stops a claim that
straddles a boundary from being sheared in half and lost from both chunks. I use a
*recursive* splitter, which prefers paragraph breaks, then lines, then sentences, then
words — so it rarely cuts mid-sentence. These values come from the project report and are
treated as locked.

**Q: How do you know retrieval is any good?**
Three ways. Context precision from the evaluation harness (0.80 — the fraction of
retrieved chunks an LLM judge considers useful for the question). The evidence trail —
19–21 of the draft's sentences link to a retrieved passage above 0.55 similarity. And the
Supervisor itself is an indirect signal: bad retrieval directly caused verification
failures, which is how the bibliography bug was found.

**Q: What's the weakest part of your retrieval?**
Corpus size. The frontend defaults to 3 papers because CPU embedding costs ~20 s each,
while the report's design targets 20–30. With `top_k=15` against only 3 papers I'm
selecting from a few hundred chunks, which is genuine selection — but early tests ran with
*one* paper, where top-15 doesn't select at all, it scrapes the bottom of one document.
That's a documented compromise waiting on faster embedding, not something I think is right.
Secondarily: pure cosine similarity, no re-ranker, no hybrid keyword search.

**Q: How would you improve retrieval?**
In order of expected value: (1) more papers, which needs GPU or a hosted embedding API;
(2) a cross-encoder re-ranker over the top-50 to pick a better 15; (3) hybrid BM25 +
dense retrieval, since exact terminology matters in academic text and dense retrieval
under-weights rare terms; (4) LLM query expansion so one question becomes several targeted
searches; (5) a shared corpus with per-paper dedup instead of one collection per query.

**Q: Why local embeddings?**
Free, no rate limit, no extra API key, and privacy — document text never leaves the
machine. Embedding is the highest-volume operation at 150+ vectors per run, and the Groq
token quota was already the binding constraint, so putting embedding on a metered API
would have been self-defeating. The cost is that CPU embedding is now the pipeline's
dominant latency, which is a measured, accepted trade-off.

### LLM & prompting

**Q: Why 0.7 for the Synthesizer but 0.2 everywhere else?**
The Synthesizer is the only node producing prose a human reads. Low temperature makes it
mechanical and list-like — exactly the paper-by-paper structure its prompt forbids. The
Skeptic and Supervisor are doing extraction and comparison, where creativity means
inventing things. **And the key point: I can afford to let the writer be creative
precisely because there's an independent checker downstream.** Without the Supervisor I'd
have had to run the Synthesizer at low temperature and accept worse prose.

**Q: What if the Supervisor returns garbage instead of the expected format?**
It fails closed. `verified` is true only if the exact marker `VERIFIED: yes` appears, so
any malformed response yields `verified: false` — the safe default for a safety check. And
it never raises: if there's no `NOTES:` marker, `correction_notes` degrades to the whole
response body. A malformed LLM response must never crash the graph — that's an explicit
rule in the project's conventions.

**Q: How do you know the Supervisor isn't just rubber-stamping / always rejecting?**
I tested it in isolation with hand-written chunks and drafts, so retrieval couldn't be a
confound. Three cases: verbatim restatement → verified; genuinely paraphrased but grounded
→ verified; grounded prose plus three fabricated claims → rejected, with notes naming each
fabrication specifically. The middle case is the one that matters — a checker that only
passes verbatim copies would be useless for a synthesis system.

**Q: Why two different models?**
Groq meters quota **per model**. The 70B free tier is 100k tokens/day, and at ~12k
tokens/query that's about 8 queries — I exhausted it in one day of testing. Routing the
Skeptic and Supervisor to the 8B model moves two of the three calls onto a completely
separate bucket, roughly tripling capacity while keeping 70B where prose quality matters.
**And because downgrading the *verifier* was the real risk, I re-ran the discrimination
test on 8B before trusting it** — all three cases still passed.

### Engineering & debugging

**Q: What was the hardest bug?**
The bibliography contamination one. *(Tell the full story from
[09 — Problems, #1](09-problems-and-debugging.md#1-bibliography-contamination) — two
competing explanations with opposite fixes, the isolation experiment, the root cause, the
99.2% measurement, and the residual risks.)*

**Q: Tell me about a time you were wrong.**
Two verification runs looked frozen for 8+ minutes, so I concluded a Groq call was hung
and added timeouts. That was wrong. When I instrumented each stage, the Librarian was
completing normally in ~108 s — 25 s parsing and 58 s embedding on CPU. Two things fooled
me: uvicorn only logs on request *completion*, so an in-flight request produces no output;
and `/health` stayed responsive because graph nodes run in a thread pool, leaving the event
loop free. My client-side timeout was simply shorter than a real run. I kept the LLM
timeout because bounding an external call is correct anyway, but I recorded honestly that
it fixed nothing. **The lesson: "no output" is evidence of no logging, not of no progress.**

**Q: How did you approach performance?**
By measuring first, which turned out to matter — I assumed the LLM calls dominated and
they were nearly irrelevant. Per-stage timing showed PDF parsing at 30.7 s/paper and CPU
embedding at 53.4 s, against a few seconds of inference. Switching from PyMuPDF4LLM to
plain PyMuPDF gave ~50× on parsing for 94% of the characters; switching from bge-base to
bge-small gave 2.7× on embedding. On the API side, a fresh SQLAlchemy engine was being
created per request, costing 11.4 s for the first connection. Overall: **153 s → 57 s with
quality unchanged.**

**Q: What would you do differently?**
Four things. **Automated tests** — everything was verified by hand, so there's no
regression safety net; the isolation test for the Supervisor should be a real test file.
**Evaluate over a query set** rather than one query — a single run is an anecdote.
**Design the persistence path first** — I built the table, the endpoints, the page and the
auth dependency, all of which worked individually, and nothing ever connected them, so
history was permanently empty. **Pick the Supabase region deliberately** — mine is in
Tokyo while I'm in India, ~1.8 s per round-trip, and region can't be changed after
creation.

**Q: How does it handle failure?**
On a rule: nice-to-have external calls fail soft, load-bearing ones fail loud. Semantic
Scholar enrichment, a single PDF download, a corrupt parse, the startup warm-up, and
saving to history all degrade quietly and keep going. A missing `GROQ_API_KEY` raises
immediately with the signup URL. And the SSE stream has a dedicated `failed` event that
translates exceptions into plain English — rate limits especially, since they're the most
common failure and completely opaque from a stack trace.

### Security

**Q: How does auth work?**
Signup and login happen client-side via `supabase-js`; the backend never issues, hashes or
stores a credential. It only verifies: `current_user` is a FastAPI dependency that pulls
the bearer token and calls `supabase.auth.get_user()`. I don't decode the JWT locally,
because a locally-decoded token proves nothing about revocation.

**Q: How do you stop one user reading another's history?**
`user_id` comes from the verified token and is part of the `WHERE` clause of every query —
not a check after fetching, so there's no window where the wrong row is in memory. And a
session belonging to another user returns **404, not 403** — 403 would confirm the id
exists and let someone enumerate valid ids.

**Q: Any security trade-offs?**
Yes: `/api/research` and `/api/research/stream` are deliberately unauthenticated so the
demo works without an account. That means an anonymous caller can burn my Groq quota. For
a real deployment that needs rate limiting per IP, or auth on the research endpoints with
a separate demo allowance.

### Product & scope

**Q: Who's it for, and would a researcher actually use it?**
It's a first-draft accelerator for the exploratory phase — the point where you're
orienting in an unfamiliar area and need to know what exists and what's unresolved. It is
**not** a replacement for reading papers, and I'd say that plainly. The honest value is
that it surfaces stated limitations across a set of papers quickly, and that every sentence
is traceable to a passage so verification is cheap. With 3 papers per run it's currently a
demonstration of the architecture more than a production research tool.

**Q: What's not built?**
Multimodal understanding of figures and tables, paywalled sources like IEEE/Scopus,
human-in-the-loop critique refinement, background agents monitoring new preprints, and
Zotero/Overleaf integration. All explicitly out of scope for v1 and listed as future work.
Deployment also hasn't happened yet, and the authenticated history path is code-complete
but unverified end-to-end because Supabase requires email confirmation.

---

## Part 4 — Known weaknesses (own them before they're found)

Volunteering these makes you credible. Being caught by them doesn't.

| Weakness | The honest framing |
|---|---|
| **No automated tests** | Everything was verified manually with recorded evidence. There's no regression net. The Supervisor isolation test in particular should be a real test file — it's the highest-value one to write. |
| **3 papers per run, not 20–30** | A documented compromise: CPU embedding costs ~20 s/paper. It's waiting on GPU or a hosted embedding API, not something I think is correct. |
| **Evaluation is n=1** | Faithfulness 0.75 came from a single run. I'd need a fixed query set and averaging before claiming it as a result. |
| **Context Recall is a proxy** | The textbook metric needs human-authored ground truth. Without it I measure the share of the draft's claims the context accounts for — which is why it equals faithfulness in the code. Stated in the docstring, not hidden. |
| **Evidence linking shows similarity, not entailment** | A sentence can resemble a chunk without being entailed by it. Entailment is the Supervisor's job. This feature explains; it does not verify. |
| **pgvector path under-tested** | All end-to-end testing used local Chroma. It must be exercised before deploying. |
| **Inline annotation covers 15/21 sentences** | Sentences in headings or nested structures aren't wrapped. They degrade to plain text and still appear in the full trail. |
| **Anonymous research endpoints** | Anyone can consume my Groq quota. Needs rate limiting before a public deploy. |
| **Groq free tier ≈ 24 queries/day** | Fine for a demo, not for real usage. Needs the paid tier. |
| **Docs drift** | `CLAUDE.md` still names `bge-base` and PyMuPDF4LLM; the code defaults to `bge-small` and plain PyMuPDF after the performance work. Both are env-switchable. |
| **`MAX_SUPERVISOR_RETRIES=2` means 2 drafts, 1 retry** | The name is slightly misleading; the semantics are "cap total drafts". |

---

## Part 5 — If they push deeper

**"How would you scale this to 100 concurrent users?"**
Nothing about the current shape survives that, and I'd say so. The graph run is synchronous
inside a request, embedding is CPU-bound in-process, and the Groq quota is per-key.
Concretely: move graph execution to a **task queue** (Celery/RQ or a managed queue) with
the API returning a job id and the frontend polling or subscribing; move **embedding to a
GPU worker or a hosted API**; **cache the corpus** — right now identical queries re-fetch,
re-parse and re-embed from scratch, so a shared collection keyed by arXiv ID with a
content hash would eliminate most of the work; add **per-user rate limiting**; and put a
paid Groq tier or multiple keys behind a token-budget-aware scheduler.

**"How would you make the Supervisor better?"**
Claim-by-claim rather than holistic — decompose the draft into atomic claims and judge each
against the specific chunks retrieved for it, the way the evaluator does. That would give
sentence-level correction notes instead of draft-level ones, which the Synthesizer could
act on far more precisely. The cost is roughly N× the tokens, which is exactly the
constraint I'm already up against — so it's a decision that depends on budget, not a pure
improvement. A cheaper middle path: run the *existing* Supervisor, and only escalate to
claim-by-claim on the sentences the evidence node already scored below threshold.

**"Isn't using an LLM to check an LLM circular?"**
Partly, and it's a fair challenge. Three things make it less circular than it sounds.
First, the Supervisor sees a **different context** — the draft plus the sources, not the
Synthesizer's reasoning — so it isn't anchored on how the claim was produced. Second, it's
a **different model** (8B vs 70B), so the failure modes aren't identical. Third, and most
importantly, its task is **easier and more constrained**: "is this statement supported by
this text?" is much closer to a classification problem than "write a literature review",
and models are markedly more reliable at verification than at generation. The independent
evaluator scoring 0.75 faithfulness on a draft the Supervisor passed is direct evidence
that the check isn't perfect — which I'd rather report than hide. A genuinely
non-circular check would need an NLI model or human review, and that's the right next step.

**"Why not fine-tune a model for this?"**
No labelled data, no GPU budget, and the task is fundamentally retrieval-bound rather than
knowledge-bound — the bottleneck is whether the right passage reached the prompt, not
whether the model knows the field. Fine-tuning would help the *format* of the output, which
prompting already handles. The one place it might pay off is a small NLI model for the
verification step, where there *are* public datasets (SNLI/MNLI, SciFact) and the task is a
narrow classification.

**"What happens if arXiv is down?"**
Currently the run produces no papers and the graph proceeds with empty chunks — the Skeptic
short-circuits, and the Synthesizer produces something ungrounded which the Supervisor
should reject. That's not good enough: it should fail fast with a clear message. That's an
honest gap.

**"How do you know the review is actually good, not just verified?"**
I don't fully, and the distinction matters. `verified` only means "no claim is
unsupported" — it says nothing about coverage, balance or whether the *right* papers were
found. Answer relevance (0.821) catches topic drift, and context precision (0.80) catches
retrieval noise, but neither measures whether the synthesis is insightful. Measuring that
properly needs human evaluation against expert-written reviews, which I haven't done.

---

## Part 6 — The three stories to have ready

Interviewers remember stories, not feature lists.

**1. The scientific debugging story** — bibliography contamination. Two explanations,
opposite fixes, an isolation experiment that distinguished them, a measured result
(522 → 4), and stated residual risk. *Shows: rigour.*

**2. The self-correction story** — the "hang" that wasn't. A confident wrong diagnosis,
instrumentation that disproved it, a fix kept for a different reason than it was added,
and the finding it accidentally surfaced (CPU embedding is the real bottleneck).
*Shows: humility and evidence-driven reasoning.*

**3. The constraint story** — the Groq daily quota. Discovering a hard external limit
mid-project, the model-split fix that moved calls to a separate quota bucket, testing the
risky part of that change rather than assuming it, and **turning down the easy workaround**
(a second account) because it breached the provider's terms. *Shows: judgement under
constraint, and integrity.*
