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
        title={grounded ? `Similarity ${item.score} — click to see source passage` : "No clear source passage found"}
        className={`cursor-pointer rounded transition ${
          grounded
            ? `decoration-dotted underline-offset-4 underline decoration-venus hover:bg-haunted/80 hover:text-white ${
                isOpen ? "bg-haunted text-white font-medium" : ""
              }`
            : "bg-amber-500/20 text-amber-200 px-1 hover:bg-amber-500/30"
        }`}
      >
        {text}
      </span>
      {isOpen && grounded && (
        <span className="my-3 block rounded-xl border-l-2 border-venus bg-haunted-dark/95 px-4 py-3 not-italic shadow-xl">
          <span className="block text-xs font-semibold text-venus-light">
            📄 {item.source.paper_title} · <span className="font-mono text-[11px] text-tart/70">similarity {item.score}</span>
          </span>
          <span className="mt-1.5 block text-xs leading-relaxed text-tart/90 italic">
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
    if (typeof node !== "string") return node;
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
    <article className="prose prose-invert max-w-none rounded-2xl border border-haunted-light bg-haunted-surface/90 p-8 shadow-xl text-tart">
      <ReactMarkdown components={{ p: wrap("p"), li: wrap("li") }}>{draft}</ReactMarkdown>
    </article>
  );
}
