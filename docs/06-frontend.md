# 06 — Frontend

React 18 + Vite + Tailwind. `frontend2/`.

## Structure

```
main.jsx          BrowserRouter → AuthProvider → App
App.jsx           NavBar + routes
├── /             Research.jsx      (public)
├── /login        Login.jsx
├── /signup       Signup.jsx
└── /history      History.jsx       (wrapped in ProtectedRoute)
```

Three conventions, enforced by `CONVENTIONS.md`:

1. **Auth state lives in exactly one place** — `AuthContext`. No page component reads
   `supabase.auth` directly; they call `useAuth()`.
2. **All API access goes through `src/lib/api.js`.** No page constructs its own
   `fetch`/`EventSource` against `/api/research*`.
3. **Tailwind only.** No per-component CSS files, no inline `style={}` for anything
   Tailwind expresses.

---

## `lib/api.js` — the API client

### `streamResearch()` — the SSE consumer

```javascript
export function streamResearch(query, { onStep, onDone, onError, maxResults = 3 }) {
  const source = new EventSource(`${API_BASE}/api/research/stream?query=...&max_results=...`);
  let reportedFailure = false;

  source.addEventListener("step",   (e) => onStep?.(JSON.parse(e.data)));
  source.addEventListener("done",   (e) => { onDone?.(JSON.parse(e.data)); source.close(); });
  source.addEventListener("failed", (e) => {
    reportedFailure = true;
    onError?.(JSON.parse(e.data).message);
    source.close();
  });
  source.onerror = () => {
    if (!reportedFailure) onError?.("Lost connection to the backend — is it running on port 8000?");
    source.close();
  };

  return () => source.close();     // caller can cancel (e.g. on unmount)
}
```

Two details worth knowing:

- **The `reportedFailure` flag.** `EventSource.onerror` also fires when the server closes
  the connection after a `failed` event. Without the flag, the specific message
  ("daily Groq quota exhausted") would be immediately overwritten by the generic
  "lost connection".
- **It returns a cleanup function.** `Research.jsx` stores it in a ref and calls it on
  unmount, so navigating away mid-run closes the connection instead of leaving it open.

### `DEFAULT_MAX_RESULTS = 3`

```javascript
// Parsing + CPU embedding costs roughly a minute per paper, so the API's default of 10
// would mean a 10+ minute wait. 3 keeps a run near ~2 minutes.
const DEFAULT_MAX_RESULTS = 3;
```

The frontend deliberately overrides the API's default of 10. **This is a documented
performance compromise**, not the intended final value — the report targets 20–30 papers.
It should be raised once embedding is faster (GPU, hosted embedding API, or a cache),
not left as the answer.

---

## `lib/AuthContext.jsx`

```javascript
supabase.auth.getSession().then(({ data }) => { setSession(data.session); setLoading(false); });
const { data: listener } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
return () => listener.subscription.unsubscribe();
```

Exposes `{ user, session, loading, signOut }`. Two design points:

- **`loading` is a real state**, not derived from `user === null`. `ProtectedRoute` uses it
  to avoid redirecting to `/login` during the brief window before the session is restored
  from storage — otherwise a signed-in user reloading `/history` gets bounced to login.
- **Null-safe when unconfigured.** `supabaseClient.js` exports `null` if the Supabase env
  vars are missing, and every consumer guards for it. **The core research demo keeps
  working with no Supabase project at all** — only the auth pages error, and with a clear
  message.

---

## `pages/Research.jsx` — the main page

Holds the run state: `query`, `running`, `steps`, `result`, `error`, `elapsed`, `saveNote`.

### The elapsed timer

```javascript
useEffect(() => {
  if (!running) return;
  const started = Date.now();
  const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
  return () => clearInterval(id);
}, [running]);
```

A full run takes 1–3 minutes. **Showing elapsed time makes a long wait feel deliberate
rather than broken.** There's even a contextual hint after 45 s with no steps yet:
*"parsing and embedding papers"* — telling the user *why* it's slow.

### Best-effort persistence

```javascript
onDone: (done) => {
  setResult(done);
  setRunning(false);
  if (session?.access_token) {
    saveResearch({ query, ...done }, session.access_token)
      .then(() => setSaveNote("saved"))
      .catch((err) => setSaveNote(err.message));   // never throws away the result
  }
}
```

The result is set **before** the save is attempted, and a save failure only sets a note. A
persistence error must never cost the user a result they waited minutes for.

The UI also states plainly when a result is *not* being saved because nobody is signed in
— rather than silently discarding it.

---

## `components/AgentTrace.jsx` — the live pipeline view

This component exists because of a UX problem created by the architecture: **a node only
emits its log line once it has *finished*, and the Librarian takes 1–2 minutes.** Rendering
only completed steps would leave the user staring at an empty box for that entire time.

So the trace renders the **currently-running** agent explicitly, as an in-progress row with
a pulsing dot and a description of what it's doing:

```javascript
const AGENT_META = {
  librarian:   { label: "Librarian",   doing: "Searching papers, parsing and indexing…" },
  skeptic:     { label: "Skeptic",     doing: "Reading for limitations and gaps…" },
  synthesizer: { label: "Synthesizer", doing: "Drafting the literature review…" },
  supervisor:  { label: "Supervisor",  doing: "Checking every claim against sources…" },
};

function nextNode(lastNode) {
  if (!lastNode) return "librarian";
  // After the Supervisor the graph either loops back to the Synthesizer or ends —
  // which it is isn't knowable until the next event (or `done`) arrives.
  if (lastNode === "supervisor") return "synthesizer";
  const i = ORDER.indexOf(lastNode);
  return i >= 0 && i < ORDER.length - 1 ? ORDER[i + 1] : null;
}
```

**The ambiguity after the Supervisor is handled honestly** rather than guessed: the UI
shows *"Revising, or finishing up…"* because the client genuinely cannot know which branch
the conditional edge took until the next event arrives. Fabricating a confident "Revising…"
would be wrong half the time.

This makes the *verification step visible* — which is the product's whole point. The user
watches the Supervisor reject a draft and the Synthesizer run again. It stops being a
black box.

---

## `components/ReportView.jsx` — the result

### The verification badge

```jsx
{verified ? (
  <div className="border-green-200 bg-green-50">✓ Verified against sources …</div>
) : (
  <div className="border-amber-200 bg-amber-50">
    ⚠ Not fully verified
    <p>The Supervisor could not ground every claim in the retrieved sources, and the
       revision limit was reached. Treat the points below with caution.</p>
    {correctionNotes.map(...)}     {/* the specific objections */}
  </div>
)}
```

**Amber, not red.** An unverified draft is a capped-retry *outcome*, not an error — and
the specific objections are listed so the reader knows exactly which claims to distrust.
`CLAUDE.md` makes this a hard requirement: the frontend *"must never silently present an
unverified draft as if it were verified."*

Also rendered:

- **The annotated report** (below) when evidence is available, falling back to plain
  `ReactMarkdown` when it isn't.
- **The full evidence trail** (`EvidenceView`) — a collapsible list, "N of M sentences
  linked to a source".
- **The Skeptic's critique notes** — collapsible, so the adversarial pass is inspectable.
- **Sources** — every paper with a live arXiv link and its citation count.

---

## `components/AnnotatedReport.jsx` — inline explainable RAG

The most technically interesting frontend component. It annotates the review *in place*:
grounded sentences are underlined and reveal their source passage on click; ungrounded
sentences are highlighted amber.

### How it works

`ReactMarkdown` renders markdown to React elements — you can't just string-replace over
the output. So the component **overrides the `p` and `li` renderers**:

```javascript
const wrap = (Tag) => function Wrapped({ children }) {
  const kids = Array.isArray(children) ? children : [children];
  return <Tag>{kids.map((c, i) => annotate(c, `${Tag}-${i}`))}</Tag>;
};

<ReactMarkdown components={{ p: wrap("p"), li: wrap("li") }}>{draft}</ReactMarkdown>
```

`annotate()` splits each **string** child on the same sentence regex the backend uses,
looks each sentence up in a normalised evidence map, and wraps matches in a clickable
span. Non-string children (bold, links, nested elements) pass through untouched.

```javascript
// Mirrors the backend split in app/eval/evidence.py so sentences match on both sides.
const SENTENCE_SPLIT = /(?<=[.!?])\s+(?=[A-Z(])/;
const normalize = (s) => s.replace(/\s+/g, " ").trim();
```

**Keeping the split rule identical on both sides is the crux.** Backend and frontend must
agree on what a sentence is, or nothing matches. Whitespace normalisation on both sides
absorbs the differences the markdown renderer introduces.

### Known limitation (state it before you're asked)

Inline annotation matched **15 of 21** sentences in verification. The remainder sit in
elements that aren't wrapped (headings, nested structures) or were split differently by
the markdown renderer. **They degrade to plain text rather than breaking**, and the full
evidence trail below still lists all 21. Graceful degradation, not silent failure.

---

## `pages/History.jsx`

Two bugs shaped this file, and both are worth telling.

### The loading state

```javascript
// Starts true so the empty state is never shown before the first response lands.
const [loading, setLoading] = useState(true);
...
{loading && <p>Loading your past research…</p>}
{!loading && !error && sessions.length === 0 && <p>No past research yet…</p>}
```

Originally the empty message rendered whenever `sessions.length === 0` — **including while
a request was still in flight**. "Nothing saved" and "not loaded yet" looked identical, so
saved research appeared to be missing entirely.

> **The lesson, phrased for an interview:** *"No results" is a claim about data, and a UI
> should only make that claim once it has data to speak for. Defaulting a loading flag to
> `false` — or omitting it — turns every slow response into a confident lie.*

### The dependency array

```javascript
const token = session?.access_token;
useEffect(() => { ... }, [token]);      // ← the string, NOT the session object
```

`supabase-js` hands back a **new session object** on every auth event. Depending on the
object made the effect re-run repeatedly — three or more fetches per visit — and reset
component state each time. Depending on the stable token *string* fixes it.

### The race guard

```javascript
let ignore = false;
fetch(...).then((data) => { if (ignore) return; setSessions(data); });
return () => { ignore = true; };
```

Standard React cleanup so a superseded (or unmounted) response can't overwrite newer state.

### On-demand draft fetch

The list endpoint deliberately omits drafts, so opening an entry fetches
`GET /api/history/{id}` and merges the result — with an id check
(`cur?.id === full.id ? full : cur`) so a slow response for entry A can't land on
entry B.

### And a timezone fix

```javascript
new Date(s.created_at + "Z").toLocaleString()
```

`created_at` is stored as naive UTC and serialised without a timezone suffix, so the
browser was interpreting it as local time. Appending `"Z"` marks it UTC explicitly.

---

## Export — `lib/exportReport.js`

Three formats: **PDF**, **Markdown**, **BibTeX**.

### PDF via the browser's own print pipeline

```javascript
export function printReport(query) {
  const previous = document.title;
  document.title = slugify(query);          // becomes the default filename in the save dialog
  window.addEventListener("afterprint", restore);
  window.print();
  setTimeout(restore, 3000);                // Safari/Firefox don't always fire afterprint
}
```

**Why not jsPDF / html2pdf / a server-side renderer?** This was a real decision:

| Option | Rejected because |
|---|---|
| Server-side (WeasyPrint, wkhtmltopdf) | native dependencies complicate the Docker image; outside the locked stack |
| Client-side (jsPDF, html2pdf) | rasterises or mishandles page breaks on multi-page prose; produces PDFs with unselectable text |
| **`window.print()` + `@media print` CSS** | **chosen** — text stays selectable, hyperlinks stay live, page breaks are handled by the layout engine, and it adds **zero dependencies** |

The cost is one extra user step (the browser's print dialog), which is flagged in the UI so
it isn't a surprise. The print stylesheet drops app chrome, the agent trace and the
interactive panels; strips the evidence underlines (a screen affordance, meaningless on
paper); prints source URLs after their link text; and adds a title block with the query,
date and verification status that appears *only* in the export.

### Markdown and BibTeX

Markdown feeds Overleaf/Pandoc/Obsidian workflows. BibTeX is the format a thesis actually
needs:

```
@article{vaswani_170603762,
  title  = {Attention Is All You Need},
  author = {Ashish Vaswani and Noam Shazeer and ...},
  year   = {2017},
  eprint = {1706.03762},
  archivePrefix = {arXiv},
  url    = {http://arxiv.org/abs/1706.03762v7}
}
```

Both were unit-checked against 4-author, 2-author and no-author papers — which surfaced an
`"et al.."` double-period bug (`"et al."` already ends in a period; the formatter was
adding another).

**Not verified:** the rendered PDF's visual layout. That needs a real print preview, which
can't be driven headlessly. Worth eyeballing once before relying on it for a submission.
