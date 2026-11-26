import { downloadBibtex, downloadMarkdown, printReport } from "../lib/exportReport";
import { Download, FileDown, BookMarked, Printer } from "lucide-react";

/**
 * Export controls. Hidden when printing (see the `@media print` rules in index.css) so
 * they never appear in the exported PDF.
 */
export default function ExportBar({ result }) {
  if (!result?.draft) return null;

  const btn =
    "flex items-center gap-1.5 rounded-xl border border-haunted-light bg-haunted px-3.5 py-1.5 text-xs font-semibold text-tart transition hover:border-venus/50 hover:bg-haunted-light hover:text-white disabled:opacity-40";

  return (
    <div className="flex flex-wrap items-center gap-2.5 print:hidden">
      <button
        onClick={() => printReport(result.query)}
        className="flex items-center gap-1.5 rounded-xl bg-emotional px-4 py-1.5 text-xs font-semibold text-white shadow-md shadow-emotional/25 transition hover:bg-emotional-light"
      >
        <Printer className="h-3.5 w-3.5" />
        <span>Download PDF</span>
      </button>
      <button onClick={() => downloadMarkdown(result)} className={btn}>
        <FileDown className="h-3.5 w-3.5" />
        <span>Markdown</span>
      </button>
      <button
        onClick={() => downloadBibtex(result)}
        className={btn}
        disabled={!result.papers?.length}
        title="BibTeX entries for the cited papers"
      >
        <BookMarked className="h-3.5 w-3.5" />
        <span>BibTeX ({result.papers?.length || 0})</span>
      </button>
      <span className="text-[11px] text-tart/60">
        Choose “Save as PDF” in print dialog.
      </span>
    </div>
  );
}
