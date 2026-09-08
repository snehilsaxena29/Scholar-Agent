import { useState } from "react";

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
    <details className="rounded-lg border border-slate-200 bg-white p-4">
      <summary className="cursor-pointer text-sm font-semibold text-slate-700">
        Evidence trail — {sourced} of {evidence.length} sentences linked to a source
      </summary>

      <p className="mt-2 text-xs text-slate-500">
        Each sentence is matched to the retrieved passage most semantically similar to it.
        Click a sentence to see the passage that informed it.
      </p>

      <ol className="mt-3 space-y-1.5">
        {evidence.map((item, i) => {
          const isOpen = open === i;
          return (
            <li key={i}>
              <button
                onClick={() => setOpen(isOpen ? null : i)}
                className={`w-full rounded-md border px-3 py-2 text-left text-sm transition ${
                  item.source
                    ? "border-slate-200 hover:bg-slate-50"
                    : "border-amber-200 bg-amber-50/60"
                }`}
              >
                <span className="text-slate-800">{item.sentence}</span>
                <span
                  className={`ml-2 whitespace-nowrap text-[11px] ${
                    item.source ? "text-slate-400" : "text-amber-700"
                  }`}
                >
                  {item.source ? `${item.score}` : "no clear source"}
                </span>
              </button>

              {isOpen && item.source && (
                <div className="mt-1 rounded-md border-l-2 border-slate-300 bg-slate-50 px-3 py-2">
                  <p className="text-[11px] font-medium text-slate-600">
                    {item.source.paper_title}
                  </p>
                  <p className="mt-1 text-sm leading-relaxed text-slate-700">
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
