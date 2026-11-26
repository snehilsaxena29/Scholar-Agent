import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabaseClient";
import { Lock, Mail, ArrowRight, AlertCircle, CheckCircle2 } from "lucide-react";

export default function Signup() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  async function handleSubmit(e) {
    e.preventDefault();
    if (!supabase) {
      setError("Supabase isn't configured yet — set VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY in .env");
      return;
    }
    setLoading(true);
    setError(null);
    setMessage(null);
    const { error } = await supabase.auth.signUp({ email, password });
    setLoading(false);
    if (error) {
      setError(error.message);
    } else {
      setMessage("Account created! Check your email to confirm, then log in.");
      setTimeout(() => navigate("/login"), 2500);
    }
  }

  return (
    <div className="relative mx-auto max-w-md px-6 py-16">
      <div className="pointer-events-none absolute -top-10 left-1/2 -z-10 h-64 w-80 -translate-x-1/2 rounded-full bg-brandywine/20 blur-3xl" />

      <div className="rounded-3xl border border-haunted-light bg-haunted/80 p-8 shadow-2xl backdrop-blur-xl">
        <div className="text-center">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-emotional text-lg font-bold text-white shadow-lg shadow-emotional/30">
            S
          </div>
          <h1 className="mt-4 text-2xl font-extrabold text-white">Create an account</h1>
          <p className="mt-1 text-xs text-tart/70">
            Save and organize your literature review reports over time.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div className="relative flex items-center rounded-xl border border-haunted-light bg-haunted-dark px-3.5 py-2.5 focus-within:border-venus focus-within:ring-1 focus-within:ring-venus">
            <Mail className="h-4 w-4 text-tart/60" />
            <input
              type="email"
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full bg-transparent px-3 text-sm text-white placeholder-tart/50 focus:outline-none"
              required
            />
          </div>

          <div className="relative flex items-center rounded-xl border border-haunted-light bg-haunted-dark px-3.5 py-2.5 focus-within:border-venus focus-within:ring-1 focus-within:ring-venus">
            <Lock className="h-4 w-4 text-tart/60" />
            <input
              type="password"
              placeholder="Password (minimum 6 characters)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full bg-transparent px-3 text-sm text-white placeholder-tart/50 focus:outline-none"
              required
              minLength={6}
            />
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-950/40 p-3 text-xs text-red-300">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          {message && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/40 p-3 text-xs text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>{message}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emotional py-3 text-sm font-semibold text-white shadow-lg shadow-emotional/30 transition hover:bg-emotional-light disabled:opacity-50"
          >
            {loading ? "Creating account…" : "Sign Up"}
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-tart/70">
          Already have an account?{" "}
          <Link to="/login" className="font-semibold text-venus-light hover:underline">
            Log in
          </Link>
        </p>
      </div>
    </div>
  );
}
