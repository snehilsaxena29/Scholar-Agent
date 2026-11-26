import { useState, useRef, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { streamResearch, saveResearch } from "../lib/api";
import { useAuth } from "../lib/AuthContext.jsx";
import AgentTrace from "../components/AgentTrace.jsx";
import ReportView from "../components/ReportView.jsx";
import ExportBar from "../components/ExportBar.jsx";
import { Search, Sparkles, AlertCircle, Clock } from "lucide-react";

const EXAMPLES = [
  "retrieval augmented generation hallucination in large language models",
  "graph neural networks for drug discovery",
  "transformer architectures for text summarization",
  "state space models and mamba architectures",
];

export default function Research() {
  const [searchParams] = useSearchParams();
  const [query, setQuery] = useState(searchParams.get("q") || "");
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState([]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [saveNote, setSaveNote] = useState(null);
  const stopRef = useRef(null);
  const { session } = useAuth();

  useEffect(() => {
    const q = searchParams.get("q");
    if (q && q !== query) {
      setQuery(q);
    }
  }, [searchParams]);

  // A full run takes roughly 57s (optimized); showing elapsed time makes a wait feel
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
        // they just waited for, so it only ever sets a note.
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
    <div className="relative mx-auto max-w-4xl px-6 py-10">
      {/* Decorative background glow */}
      <div className="pointer-events-none absolute -top-10 left-1/2 -z-10 h-72 w-[600px] -translate-x-1/2 rounded-full bg-brandywine/20 blur-3xl" />

      {/* Header */}
      <div className="space-y-2">
        <div className="inline-flex items-center gap-2 rounded-full border border-venus/30 bg-haunted/80 px-3 py-1 text-xs font-medium text-venus-light">
          <Sparkles className="h-3.5 w-3.5 text-emotional" />
          <span>Autonomous Synthesis Engine</span>
        </div>
        <h1 className="text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
          Verified Literature Synthesis
        </h1>
        <p className="max-w-2xl text-sm leading-relaxed text-tart/90">
          Four agents—<strong className="text-white">Librarian</strong>,{" "}
          <strong className="text-emotional">Skeptic</strong>,{" "}
          <strong className="text-venus-light">Synthesizer</strong>, and{" "}
          <strong className="text-white">Supervisor</strong>—retrieve arXiv pre-prints, critique
          methodology, draft a thematic review, and mathematically verify every claim.
        </p>
      </div>

      {/* Search Input Bar */}
      <form onSubmit={handleSubmit} className="mt-8 flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <div className="relative flex flex-1 items-center rounded-xl border border-haunted-light bg-haunted-dark/90 px-3.5 py-1.5 shadow-xl transition focus-within:border-venus focus-within:ring-1 focus-within:ring-venus">
          <Search className="h-5 w-5 text-venus" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. retrieval augmented generation for scientific literature review"
            className="flex-1 bg-transparent px-3 py-2 text-sm text-white placeholder-tart/50 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={running || !query.trim()}
          className="flex items-center justify-center gap-2 rounded-xl bg-emotional px-6 py-3 font-semibold text-white shadow-lg shadow-emotional/30 transition hover:bg-emotional-light disabled:opacity-50 active:scale-[0.98]"
        >
          {running ? (
            <>
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
              <span>Researching…</span>
            </>
          ) : (
            <span>Start Research</span>
          )}
        </button>
      </form>

      {/* Example Chips */}
      {!running && !result && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-xs text-tart/60">Try asking:</span>
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              onClick={() => setQuery(ex)}
              className="rounded-lg border border-haunted-light bg-haunted/60 px-3 py-1 text-xs text-tart transition hover:border-venus/40 hover:bg-haunted hover:text-white"
            >
              {ex}
            </button>
          ))}
        </div>
      )}

      {/* Error Box */}
      {error && (
        <div className="mt-6 flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-950/40 p-4 text-red-200">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
          <div className="text-sm">
            <p className="font-semibold text-red-300">Synthesis failed</p>
            <p className="mt-0.5 text-red-200/90">{error}</p>
          </div>
        </div>
      )}

      {/* Agent Trace */}
      {(steps.length > 0 || running) && (
        <div className="mt-8 rounded-2xl border border-haunted-light bg-haunted/70 p-6 shadow-xl backdrop-blur-md">
          <div className="mb-4 flex items-baseline justify-between border-b border-haunted-light/60 pb-3">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <span className="h-2 w-2 rounded-full bg-emotional animate-pulse" />
              <span>Agent Execution Trace</span>
            </h2>
            {running && (
              <span className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-tart/80">
                <Clock className="h-3.5 w-3.5 text-venus" />
                <span>
                  {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")} elapsed
                </span>
                {elapsed > 30 && steps.length === 0 && " · parsing & embedding papers"}
              </span>
            )}
          </div>
          <AgentTrace steps={steps} running={running} />
        </div>
      )}

      {/* Research Result */}
      {result && (
        <div className="mt-10">
          {saveNote === "saved" ? (
            <p className="mb-3 text-xs text-emerald-400">✓ Saved to your research history.</p>
          ) : saveNote ? (
            <p className="mb-3 text-xs text-amber-300">{saveNote}</p>
          ) : !session ? (
            <p className="mb-3 text-xs text-tart/60">
              Not signed in — this result won't be saved to history.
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
