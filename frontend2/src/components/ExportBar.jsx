import { downloadBibtex, downloadMarkdown, printReport } from "../lib/exportReport";

/**
 * Export controls. Hidden when printing (see the `@media print` rules in index.css) so
 * they never appear in the exported PDF.
 */
export default function ExportBar({ result }) {
  if (!result?.draft) return null;

  const btn =
    "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50";

  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <button onClick={() => printReport(result.query)} className={`${btn} font-medium`}>
        Download PDF
      </button>
      <button onClick={() => downloadMarkdown(result)} className={btn}>
        Markdown
      </button>
      <button
        onClick={() => downloadBibtex(result)}
        className={btn}
        disabled={!result.papers?.length}
        title="BibTeX entries for the cited papers"
      >
        BibTeX
      </button>
      <span className="text-xs text-slate-500">
        PDF opens your browser’s print dialog — choose “Save as PDF”.
      </span>
    </div>
  );
}
