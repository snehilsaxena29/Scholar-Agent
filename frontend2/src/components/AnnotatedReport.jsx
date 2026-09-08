import { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";

/**
 * Explainable RAG, inline: the review itself is annotated, so a reader can interrogate
 * any individual sentence where they encounter it rather than cross-referencing a list
 * elsewhere on the page.
 *
 * Sentences the system could ground are underlined and clickable; a sentence with no
 * sufficiently similar source passage is marked instead, because the absence of grounding
 * is the more important signal of the two.
 */

// Mirrors the backend split in app/eval/evidence.py so sentences match on both sides.
const SENTENCE_SPLIT = /(?<=[.!?])\s+(?=[A-Z(])/;

const normalize = (s) => s.replace(/\s+/g, " ").trim();

function SentenceSpan({ text, item, isOpen, onToggle }) {
  if (!item) return text;

  const grounded = Boolean(item.source);
  return (
    <>
      <span
        role="button"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onToggle())}
        title={grounded ? `Similarity ${item.score} — click to see the source` : "No clear source passage"}
        className={`cursor-pointer rounded-sm transition ${
          grounded
            ? `decoration-dotted underline-offset-4 underline decoration-slate-400 hover:bg-slate-100 ${
                isOpen ? "bg-slate-100" : ""
              }`
            : "bg-amber-100/70 hover:bg-amber-100"
        }`}
      >
        {text}
      </span>
      {isOpen && grounded && (
        <span className="my-2 block rounded-md border-l-2 border-slate-400 bg-slate-50 px-3 py-2 not-italic">
          <span className="block text-[11px] font-medium text-slate-600">
            {item.source.paper_title} · similarity {item.score}
          </span>
          <span className="mt-1 block text-sm leading-relaxed text-slate-700">
            “{item.source.snippet}”
          </span>
        </span>
      )}
    </>
  );
}

export default function AnnotatedReport({ draft, evidence = [] }) {
  const [openKey, setOpenKey] = useState(null);

  const bySentence = useMemo(() => {
    const map = new Map();
    for (const item of evidence) map.set(normalize(item.sentence), item);
    return map;
  }, [evidence]);

  /** Wrap any sentence we have evidence for; leave everything else untouched. */
  function annotate(node, keyPrefix) {
    if (typeof node !== "string") return node; // bold/links/etc. render normally
    const pieces = node.split(SENTENCE_SPLIT);
    return pieces.map((piece, i) => {
      const item = bySentence.get(normalize(piece));
      const key = `${keyPrefix}-${i}`;
      return (
        <SentenceSpan
          key={key}
          text={i < pieces.length - 1 ? `${piece} ` : piece}
          item={item}
          isOpen={openKey === key}
          onToggle={() => setOpenKey(openKey === key ? null : key)}
        />
      );
    });
  }

  const wrap = (Tag) =>
    function Wrapped({ children }) {
      const kids = Array.isArray(children) ? children : [children];
      return <Tag>{kids.map((c, i) => annotate(c, `${Tag}-${i}`))}</Tag>;
    };

  return (
    <article className="prose prose-slate max-w-none rounded-lg border border-slate-200 bg-white p-6">
      <ReactMarkdown components={{ p: wrap("p"), li: wrap("li") }}>{draft}</ReactMarkdown>
    </article>
  );
}
