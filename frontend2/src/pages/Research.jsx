import { useState, useRef, useEffect } from "react";
import { streamResearch, saveResearch } from "../lib/api";
import { useAuth } from "../lib/AuthContext.jsx";
import AgentTrace from "../components/AgentTrace.jsx";
import ReportView from "../components/ReportView.jsx";
import ExportBar from "../components/ExportBar.jsx";

const EXAMPLES = [
  "retrieval augmented generation hallucination in large language models",
  "graph neural networks for drug discovery",
  "transformer architectures for text summarization",
];

export default function Research() {
  const [query, setQuery] = useState("");
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState([]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [saveNote, setSaveNote] = useState(null);
  const stopRef = useRef(null);
  const { session } = useAuth();

  // A full run takes roughly 2-3 minutes; showing elapsed time makes a long wait feel
  // deliberate rather than broken.
  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(id);
  }, [running]);

  // Close the EventSource if the user navigates away mid-run.
  useEffect(() => () => stopRef.current?.(), []);

  function handleSubmit(e) {
    e.preventDefault();
    if (!query.trim() || running) return;

    setRunning(true);
    setSteps([]);
    setResult(null);
    setError(null);
    setElapsed(0);
    setSaveNote(null);

    stopRef.current = streamResearch(query, {
      onStep: (step) => setSteps((prev) => [...prev, step]),
      onDone: (done) => {
        setResult(done);
        setRunning(false);

        // Best-effort persistence: a failure here must never cost the user the result
        // they just waited minutes for, so it only ever sets a note.
        if (session?.access_token) {
          saveResearch({ query, ...done }, session.access_token)
            .then(() => setSaveNote("saved"))
            .catch((err) => setSaveNote(err.message));
        }
      },
      onError: (message) => {
        setError(message);
        setRunning(false);
      },
    });
  }

  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-bold text-slate-900">Verified Literature Synthesis</h1>
      <p className="mt-1 text-slate-600">
        Ask a research question. Four agents — Librarian, Skeptic, Synthesizer and
        Supervisor — retrieve papers, critique them, draft a review, and verify every
        claim against the sources.
      </p>

      <form onSubmit={handleSubmit} className="mt-6 flex gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="e.g. retrieval augmented generation for scientific literature review"
          className="flex-1 rounded-lg border border-slate-300 px-4 py-2 focus:outline-none focus:ring-2 focus:ring-slate-400"
        />
        <button
          type="submit"
          disabled={running || !query.trim()}
          className="rounded-lg bg-slate-900 px-5 py-2 font-medium text-white disabled:opacity-50"
        >
          {running ? "Researching…" : "Research"}
        </button>
      </form>

      {!running && !result && (
        <div className="mt-3 flex flex-wrap gap-2">
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              onClick={() => setQuery(ex)}
              className="rounded-full border border-slate-300 px-3 py-1 text-xs text-slate-600 hover:bg-slate-100"
            >
              {ex}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
          <p className="text-sm font-semibold text-red-900">Run failed</p>
          <p className="mt-0.5 text-sm text-red-800">{error}</p>
        </div>
      )}

      {(steps.length > 0 || running) && (
        <div className="mt-8 rounded-lg border border-slate-200 bg-white p-5">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-slate-700">Agent trace</h2>
            {running && (
              <span className="text-xs tabular-nums text-slate-500">
                {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")} elapsed
                {elapsed > 45 && steps.length === 0 && " · parsing and embedding papers"}
              </span>
            )}
          </div>
          <AgentTrace steps={steps} running={running} />
        </div>
      )}

      {result && (
        <div className="mt-8">
          {saveNote === "saved" ? (
            <p className="mb-3 text-xs text-slate-500">Saved to your history.</p>
          ) : saveNote ? (
            <p className="mb-3 text-xs text-amber-700">{saveNote}</p>
          ) : !session ? (
            <p className="mb-3 text-xs text-slate-500">
              Not signed in — this result won’t be saved to history.
            </p>
          ) : null}
          <div className="mb-4">
            <ExportBar result={{ ...result, query }} />
          </div>
          <ReportView
            draft={result.draft}
            verified={result.verified}
            papers={result.papers}
            query={query}
            correctionNotes={result.correction_notes}
            critiqueLog={result.critique_log}
            evidence={result.evidence}
          />
        </div>
      )}
    </div>
  );
}
