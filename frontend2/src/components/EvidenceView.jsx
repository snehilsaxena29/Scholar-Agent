import { useState } from "react";
import { Layers, ChevronDown } from "lucide-react";

/**
 * Explainable RAG: each sentence of the review shown next to the source passage it was
 * drawn from. This is the visible counterpart to the Supervisor's verification — the
 * claim "grounded in sources" stops being something the user has to take on trust.
 *
 * Sentences with no sufficiently similar passage are shown as unsourced rather than
 * paired with a weak match; a misleading citation would be worse than none.
 */
export default function EvidenceView({ evidence }) {
  const [open, setOpen] = useState(null);
  if (!evidence?.length) return null;

  const sourced = evidence.filter((e) => e.source).length;

  return (
    <details className="group rounded-2xl border border-haunted-light bg-haunted/70 p-5 shadow-lg">
      <summary className="flex cursor-pointer items-center justify-between text-sm font-bold text-white transition hover:text-venus">
        <span className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-venus" />
          <span>Evidence Trail — {sourced} of {evidence.length} sentences linked to a source</span>
        </span>
        <span className="text-xs font-mono text-tart/60 group-open:rotate-180 transition-transform">
          ▼
        </span>
      </summary>

      <p className="mt-3 text-xs text-tart/70">
        Each sentence is matched to the retrieved passage most semantically similar to it.
        Click a sentence to see the passage that informed it.
      </p>

      <ol className="mt-4 space-y-2">
        {evidence.map((item, i) => {
          const isOpen = open === i;
          return (
            <li key={i}>
              <button
                onClick={() => setOpen(isOpen ? null : i)}
                className={`w-full rounded-xl border p-3 text-left text-xs leading-relaxed transition ${
                  item.source
                    ? "border-haunted-light bg-haunted-dark/80 text-tart hover:border-venus/40 hover:bg-haunted hover:text-white"
                    : "border-amber-500/30 bg-amber-950/25 text-amber-200"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <span>{item.sentence}</span>
                  <span
                    className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] ${
                      item.source
                        ? "bg-brandywine/30 text-venus-light"
                        : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    {item.source ? `sim ${item.score}` : "no direct source"}
                  </span>
                </div>
              </button>

              {isOpen && item.source && (
                <div className="mt-1.5 rounded-xl border-l-2 border-venus bg-haunted-surface p-3.5 shadow-inner">
                  <p className="text-[11px] font-semibold text-venus-light">
                    📄 {item.source.paper_title}
                  </p>
                  <p className="mt-1 text-xs italic leading-relaxed text-tart/90">
                    “{item.source.snippet}”
                  </p>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
