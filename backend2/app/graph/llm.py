"""The one chat-model factory. Every node gets its model from here — never by
instantiating a client inline — so the provider is a single config choice rather than a
change spread across four nodes.

Parameterized by temperature so each agent gets the setting the report specifies: 0.2 for
Librarian/Supervisor (deterministic), 0.7 for the Synthesizer (narrative flow). Agents
that don't need the large model pass `fast=True`; see `.agent/AGENTS.md` for which is
which.
"""

from __future__ import annotations

from functools import lru_cache

from langchain_core.language_models import BaseChatModel

from app.config import settings


def _missing_key(provider: str, env_var: str, url: str) -> RuntimeError:
    return RuntimeError(
        f"LLM_PROVIDER is '{provider}' but {env_var} is not set. "
        f"Get a free key at {url} and put it in backend2/.env"
    )


@lru_cache(maxsize=8)
def get_llm(temperature: float, fast: bool = False) -> BaseChatModel:
    provider = settings.llm_provider.strip().lower()

    if provider == "google":
        from langchain_google_genai import ChatGoogleGenerativeAI

        if not settings.google_api_key:
            raise _missing_key("google", "GOOGLE_API_KEY", "https://aistudio.google.com/apikey")
        return ChatGoogleGenerativeAI(
            model=settings.google_model_fast if fast else settings.google_model,
            temperature=temperature,
            google_api_key=settings.google_api_key,
            max_output_tokens=(
                settings.max_output_tokens_fast if fast else settings.max_output_tokens
            ),
            # Gemini bills thinking against max_output_tokens; without a ceiling here a
            # long prompt can consume the whole budget and return a truncated answer.
            thinking_budget=(
                settings.thinking_budget_fast if fast else settings.thinking_budget
            ),
            timeout=90.0,  # a stalled HTTP call must not hang the graph run forever
            max_retries=3,
        )

    if provider == "groq":
        from langchain_groq import ChatGroq

        if not settings.groq_api_key:
            raise _missing_key("groq", "GROQ_API_KEY", "https://console.groq.com/keys")
        return ChatGroq(
            model=settings.groq_model_fast if fast else settings.groq_model,
            temperature=temperature,
            api_key=settings.groq_api_key,
            max_tokens=(
                settings.max_output_tokens_fast if fast else settings.max_output_tokens
            ),
            timeout=90.0,
            max_retries=6,  # the free tier rate-limits aggressively
        )

    raise RuntimeError(
        f"Unknown LLM_PROVIDER {settings.llm_provider!r}. Use 'google' or 'groq'."
    )


def message_text(response) -> str:
    """Normalize a chat response to plain text.

    Providers disagree on the shape of `.content`: Groq returns a string, Gemini returns
    a list of content blocks. Nodes call this instead of touching `.content` directly, so
    a provider switch can't silently turn a draft into the string "[{'type': 'text'...".
    """
    content = getattr(response, "content", response)
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict) and block.get("text"):
                parts.append(block["text"])
        return "".join(parts)
    return str(content or "")
