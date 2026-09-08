"""Signup/login happen client-side via supabase-js (see frontend2/src/lib/supabaseClient.js) —
that's the idiomatic Supabase pattern and it saves us from hand-rolling JWT/bcrypt.

The backend's only job is to verify the access token on protected routes and hand back the
user. Use `current_user` as a FastAPI dependency wherever a route needs to know who's asking,
e.g. `/api/history`.
"""

from __future__ import annotations

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from supabase import Client, create_client

from app.config import settings

_security = HTTPBearer(auto_error=False)


def get_supabase() -> Client:
    if not settings.supabase_url or not settings.supabase_anon_key:
        raise RuntimeError(
            "SUPABASE_URL / SUPABASE_ANON_KEY are not set. Create a free project at "
            "https://supabase.com and add its API settings to backend2/.env"
        )
    return create_client(settings.supabase_url, settings.supabase_anon_key)


async def current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_security),
):
    if credentials is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing bearer token")

    supabase = get_supabase()
    try:
        result = supabase.auth.get_user(credentials.credentials)
    except Exception as exc:  # invalid/expired token
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, f"Invalid token: {exc}") from exc

    if result.user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token")
    return result.user
