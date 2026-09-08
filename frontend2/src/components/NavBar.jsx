import { Link } from "react-router-dom";
import { useAuth } from "../lib/AuthContext.jsx";

export default function NavBar() {
  const { user, signOut } = useAuth();

  return (
    <nav className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
      <Link to="/" className="text-lg font-bold text-slate-900">
        Scholar-Agent
      </Link>
      <div className="flex items-center gap-4 text-sm">
        {user ? (
          <>
            <Link to="/history" className="text-slate-600 hover:text-slate-900">
              History
            </Link>
            <span className="text-slate-400">{user.email}</span>
            <button onClick={signOut} className="text-slate-600 hover:text-slate-900">
              Sign out
            </button>
          </>
        ) : (
          <>
            <Link to="/login" className="text-slate-600 hover:text-slate-900">
              Log in
            </Link>
            <Link to="/signup" className="rounded bg-slate-900 px-3 py-1.5 text-white hover:bg-slate-700">
              Sign up
            </Link>
          </>
        )}
      </div>
    </nav>
  );
}
