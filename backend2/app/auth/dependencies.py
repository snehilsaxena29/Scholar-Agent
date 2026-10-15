"""Signup/login happen client-side via supabase-js (see frontend2/src/lib/supabaseClient.js) —
that's the idiomatic Supabase pattern and it saves us from hand-rolling JWT/bcrypt.

The backend's only job is to verify the access token on protected routes and hand back the
user. Use `current_user` as a FastAPI dependency wherever a route needs to know who's asking,
e.g. `/api/history`.
"""

from __future__ import annotations

import httpx
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from supabase import Client, create_client

from app.config import settings

_security = HTTPBearer(auto_error=False)


def get_supabase() -> Client:
    if not settings.supabase_url or not settings.supabase_anon_key:
        # A misconfigured server is not the caller's fault, and it is not a 500 either:
        # 500 renders as a bare "Internal Server Error" and buries the cause in the
        # logs. 503 says the dependency is missing and names which variables, so the
        # first person to hit it knows what to fix.
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Authentication is not configured on this server: SUPABASE_URL and/or "
            "SUPABASE_ANON_KEY are unset, so bearer tokens cannot be verified. "
            "Research runs are unaffected; sign-in and history are unavailable.",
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
    except httpx.TransportError as exc:
        # Supabase was unreachable - DNS failure, timeout, deleted project. The
        # caller's token is not the problem, and answering 401 would send them into a
        # re-login loop against a service that is simply down.
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            f"Could not reach the authentication service: {exc}",
        ) from exc
    except Exception as exc:  # genuinely invalid/expired token
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, f"Invalid token: {exc}") from exc

    if result.user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid token")
    return result.user
