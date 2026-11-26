import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../lib/AuthContext.jsx";
import { Sparkles, History as HistoryIcon, Search, LogOut } from "lucide-react";

export default function NavBar() {
  const { user, signOut } = useAuth();
  const location = useLocation();

  const isCurrent = (path) => location.pathname === path;

  return (
    <nav className="sticky top-0 z-50 flex items-center justify-between border-b border-haunted bg-tristesse/90 px-6 py-3.5 backdrop-blur-md">
      <div className="flex items-center gap-6">
        <Link to="/" className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emotional text-sm font-extrabold text-white shadow-lg shadow-emotional/30">
            S
          </div>
          <span className="text-lg font-bold tracking-tight text-white">
            Scholar<span className="text-emotional">-Agent</span>
          </span>
        </Link>

        <div className="hidden items-center gap-1 sm:flex">
          <Link
            to="/"
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              isCurrent("/")
                ? "bg-haunted text-white"
                : "text-tart/80 hover:bg-haunted/50 hover:text-white"
            }`}
          >
            Home
          </Link>
          <Link
            to="/research"
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              isCurrent("/research")
                ? "bg-haunted text-white"
                : "text-tart/80 hover:bg-haunted/50 hover:text-white"
            }`}
          >
            <Search className="h-3 w-3 text-venus" />
            <span>Research App</span>
          </Link>
          {user && (
            <Link
              to="/history"
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                isCurrent("/history")
                  ? "bg-haunted text-white"
                  : "text-tart/80 hover:bg-haunted/50 hover:text-white"
              }`}
            >
              <HistoryIcon className="h-3 w-3 text-tart" />
              <span>History</span>
            </Link>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3 text-xs">
        {user ? (
          <>
            <span className="hidden font-mono text-tart/70 md:inline">{user.email}</span>
            <button
              onClick={signOut}
              className="flex items-center gap-1 rounded-lg border border-haunted-light bg-haunted/60 px-3 py-1.5 text-tart transition hover:border-venus/40 hover:bg-haunted hover:text-white"
            >
              <LogOut className="h-3 w-3" />
              <span>Sign out</span>
            </button>
          </>
        ) : (
          <>
            <Link
              to="/login"
              className="rounded-lg px-3 py-1.5 font-medium text-tart transition hover:text-white"
            >
              Log in
            </Link>
            <Link
              to="/signup"
              className="rounded-xl bg-emotional px-4 py-2 font-semibold text-white shadow-md shadow-emotional/25 transition hover:bg-emotional-light hover:scale-105 active:scale-100"
            >
              Get Started
            </Link>
          </>
        )}
      </div>
    </nav>
  );
}
