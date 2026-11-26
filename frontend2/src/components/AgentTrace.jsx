/**
 * Live view of the agent pipeline.
 *
 * A node only emits its log line once it has finished, and the Librarian takes
 * time for PDF parsing + CPU embedding. Rendering only completed steps would leave the
 * user staring at nothing, so the currently-running agent is shown explicitly as an in-progress row.
 */

const AGENT_META = {
  librarian: { label: "Librarian", doing: "Searching arXiv, parsing PDFs and indexing embeddings…" },
  skeptic: { label: "Skeptic", doing: "Reading for methodology limitations and gaps…" },
  synthesizer: { label: "Synthesizer", doing: "Drafting structured thematic review with citations…" },
  supervisor: { label: "Supervisor", doing: "Cross-referencing claims against source chunks…" },
};

const ORDER = ["librarian", "skeptic", "synthesizer", "supervisor"];

/** What should be running now, given the last node that reported in. */
function nextNode(lastNode) {
  if (!lastNode) return "librarian";
  // After the Supervisor the graph either loops back to the Synthesizer for a revision
  // or ends — which it is isn't knowable until the next event (or `done`) arrives.
  if (lastNode === "supervisor") return "synthesizer";
  const i = ORDER.indexOf(lastNode);
  return i >= 0 && i < ORDER.length - 1 ? ORDER[i + 1] : null;
}

function Dot({ state }) {
  if (state === "done")
    return (
      <span className="mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-[10px] font-bold text-white shadow-sm shadow-emerald-500/30">
        ✓
      </span>
    );
  return (
    <span className="mt-1 flex h-4 w-4 shrink-0 items-center justify-center">
      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-emotional shadow-sm shadow-emotional/50" />
    </span>
  );
}

export default function AgentTrace({ steps, running }) {
  if (steps.length === 0 && !running) return null;

  const lastNode = steps.length ? steps[steps.length - 1].node : null;
  const pending = running ? nextNode(lastNode) : null;

  return (
    <ol className="space-y-4">
      {steps.map((step, i) => {
        const meta = AGENT_META[step.node] || { label: step.node };
        return (
          <li key={i} className="flex gap-3">
            <Dot state="done" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">{meta.label}</p>
              <ul className="mt-1 space-y-0.5 text-xs text-tart/85">
                {step.logs.map((line, j) => (
                  <li key={j}>{line.replace(/^[A-Za-z]+:\s*/, "")}</li>
                ))}
              </ul>
            </div>
          </li>
        );
      })}

      {pending && (
        <li className="flex gap-3">
          <Dot state="active" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-emotional">
              {AGENT_META[pending]?.label ?? pending}
            </p>
            <p className="mt-0.5 text-xs text-tart/65">
              {lastNode === "supervisor"
                ? "Revising unsupported claims, or finalizing output…"
                : AGENT_META[pending]?.doing}
            </p>
          </div>
        </li>
      )}
    </ol>
  );
}
