import { useEffect, useState } from "react";
import { useAuth } from "../lib/AuthContext.jsx";
import ReportView from "../components/ReportView.jsx";
import ExportBar from "../components/ExportBar.jsx";
import { History as HistoryIcon, AlertCircle, Clock, CheckCircle2, ChevronRight } from "lucide-react";

const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

export default function History() {
  const { session } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  const token = session?.access_token;

  useEffect(() => {
    if (!token) return;
    let ignore = false;
    setLoading(true);

    fetch(`${API_BASE}/api/history`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (!res.ok) {
          const detail = await res.json().catch(() => null);
          throw new Error(detail?.detail || `Could not load history (${res.status})`);
        }
        return res.json();
      })
      .then((data) => {
        if (ignore) return;
        setSessions(Array.isArray(data) ? data : []);
        setError(null);
      })
      .catch((err) => {
        if (!ignore) setError(err.message);
      })
      .finally(() => {
        if (!ignore) setLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [token]);

  // The list omits drafts; fetch one on demand when opened.
  function openSession(item) {
    if (selected?.id === item.id) return setSelected(null);
    setSelected({ ...item, draft: null });
    fetch(`${API_BASE}/api/history/${item.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => {
        if (!res.ok) throw new Error(`Could not load that review (${res.status})`);
        return res.json();
      })
      .then((full) => setSelected((cur) => (cur?.id === full.id ? full : cur)))
      .catch((err) => setError(err.message));
  }

  return (
    <div className="relative mx-auto max-w-4xl px-6 py-10">
      <div className="pointer-events-none absolute -top-10 left-1/2 -z-10 h-64 w-[600px] -translate-x-1/2 rounded-full bg-brandywine/20 blur-3xl" />

      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-haunted text-venus">
          <HistoryIcon className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-2xl font-extrabold text-white sm:text-3xl">Research History</h1>
          <p className="text-xs text-tart/70">Review and re-export your previously verified literature reviews.</p>
        </div>
      </div>

      {error && (
        <div className="mt-6 flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-950/40 p-4 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      <div className="mt-8 space-y-3">
        {sessions.map((s) => {
          const isSelected = selected?.id === s.id;
          return (
            <button
              key={s.id}
              onClick={() => openSession(s)}
              className={`block w-full rounded-2xl border p-4 text-left transition shadow-md ${
                isSelected
                  ? "border-venus bg-haunted shadow-brandywine/20"
                  : "border-haunted-light bg-haunted/70 hover:border-venus/40 hover:bg-haunted"
              }`}
            >
              <div className="flex items-baseline justify-between gap-3">
                <p className="font-semibold text-white">{s.query}</p>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    s.verified
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-amber-500/20 text-amber-300"
                  }`}
                >
                  {s.verified ? "✓ verified" : "⚠ unverified"}
                </span>
              </div>
              <div className="mt-2 flex items-center gap-1 font-mono text-[11px] text-tart/60">
                <Clock className="h-3 w-3 text-venus" />
                <span>{new Date(s.created_at + "Z").toLocaleString()}</span>
              </div>
            </button>
          );
        })}

        {loading && <p className="text-xs text-tart/60">Loading your past syntheses…</p>}
        {!loading && !error && sessions.length === 0 && (
          <div className="rounded-2xl border border-haunted-light bg-haunted/50 p-8 text-center text-xs text-tart/70">
            No past research saved yet. When you run a query while signed in, it is automatically
            preserved here.
          </div>
        )}
      </div>

      {selected && (
        <div className="mt-10">
          {selected.draft === null ? (
            <div className="rounded-2xl border border-haunted-light bg-haunted/50 p-8 text-center text-xs text-tart/60">
              Loading review details…
            </div>
          ) : (
            <>
              <div className="mb-4">
                <ExportBar result={selected} />
              </div>
              <ReportView
                draft={selected.draft}
                verified={selected.verified}
                papers={selected.papers}
                query={selected.query}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
