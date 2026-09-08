import { useEffect, useState } from "react";
import { useAuth } from "../lib/AuthContext.jsx";
import ReportView from "../components/ReportView.jsx";
import ExportBar from "../components/ExportBar.jsx";

const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

export default function History() {
  const { session } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState(null);
  // Starts true so the empty state is never shown before the first response lands.
  // Without this, "still loading" and "genuinely nothing saved" look identical — which
  // made saved research appear to be missing entirely.
  const [loading, setLoading] = useState(true);

  const token = session?.access_token;

  useEffect(() => {
    if (!token) return;
    // Depends on the token string, not the session object: supabase-js hands back a new
    // session object on every auth event, so depending on the object refetched (and
    // re-rendered) repeatedly for no reason.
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
        if (ignore) return; // a newer request (or unmount) supersedes this response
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

  // The list omits drafts (they are full reviews); fetch one on demand when opened.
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
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-bold text-slate-900">Past research</h1>

      {error && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
          <p className="text-sm text-red-800">{error}</p>
        </div>
      )}

      <div className="mt-6 space-y-2">
        {sessions.map((s) => (
          <button
            key={s.id}
            onClick={() => openSession(s)}
            className={`block w-full rounded-lg border bg-white p-4 text-left hover:bg-slate-50 ${
              selected?.id === s.id ? "border-slate-400" : "border-slate-200"
            }`}
          >
            <div className="flex items-baseline justify-between gap-3">
              <p className="font-medium text-slate-900">{s.query}</p>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${
                  s.verified ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"
                }`}
              >
                {s.verified ? "verified" : "unverified"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              {new Date(s.created_at + "Z").toLocaleString()}
            </p>
          </button>
        ))}

        {loading && <p className="text-sm text-slate-500">Loading your past research…</p>}
        {!loading && !error && sessions.length === 0 && (
          <p className="text-slate-500">
            No past research yet. Results are saved automatically when you run a query
            while signed in.
          </p>
        )}
      </div>

      {selected && (
        <div className="mt-8">
          {selected.draft === null ? (
            <p className="text-sm text-slate-500">Loading review…</p>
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
