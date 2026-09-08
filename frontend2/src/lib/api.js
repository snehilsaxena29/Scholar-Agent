const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

// Papers per query. Deliberately low: parsing + CPU embedding costs roughly a minute per
// paper (see .agent/PROBLEMS_FACED.md problem 4), so the API's default of 10 would mean a
// 10+ minute wait. 3 keeps a run near ~2 minutes. Raise this once embedding is faster
// (GPU, a hosted embedding API, or a cache) rather than making users wait.
const DEFAULT_MAX_RESULTS = 3;

/**
 * Persist a finished run so it shows up in History. Called after the stream completes,
 * and only when signed in — the research endpoints themselves are anonymous.
 * Failure here must not lose the user their result, so callers treat it as best-effort.
 */
export async function saveResearch({ query, draft, verified, papers }, accessToken) {
  const res = await fetch(`${API_BASE}/api/history`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ query, draft, verified, papers }),
  });
  if (!res.ok) throw new Error(`Could not save to history (${res.status})`);
  return res.json();
}

export async function runResearch(query, maxResults = DEFAULT_MAX_RESULTS) {
  const res = await fetch(`${API_BASE}/api/research`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, max_results: maxResults }),
  });
  if (!res.ok) throw new Error(`Research request failed: ${res.status}`);
  return res.json();
}

/**
 * Streams agent-by-agent progress via SSE.
 * onStep({ node, logs }) fires after each agent finishes.
 * onDone({ draft, verified, papers }) fires once at the end.
 */
export function streamResearch(query, { onStep, onDone, onError, maxResults = DEFAULT_MAX_RESULTS }) {
  const url = `${API_BASE}/api/research/stream?query=${encodeURIComponent(query)}&max_results=${maxResults}`;
  const source = new EventSource(url);

  // Set once the server reports a real failure, so the generic connection handler below
  // doesn't overwrite a specific message with "lost connection".
  let reportedFailure = false;

  source.addEventListener("step", (event) => {
    onStep?.(JSON.parse(event.data));
  });
  source.addEventListener("done", (event) => {
    onDone?.(JSON.parse(event.data));
    source.close();
  });
  // Named "failed" rather than "error" — EventSource routes a server event named "error"
  // into its own onerror handler, where the payload is inaccessible.
  source.addEventListener("failed", (event) => {
    reportedFailure = true;
    onError?.(JSON.parse(event.data).message);
    source.close();
  });
  source.onerror = () => {
    if (!reportedFailure) {
      onError?.("Lost connection to the backend — is it running on port 8000?");
    }
    source.close();
  };

  return () => source.close(); // caller can use this to cancel early (e.g. on unmount)
}
