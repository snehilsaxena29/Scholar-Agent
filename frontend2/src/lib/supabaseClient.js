import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

// If Supabase env vars aren't set yet, auth pages will error when used but the
// core research demo (which doesn't need login) keeps working.
export const supabase = url && anonKey ? createClient(url, anonKey) : null;
