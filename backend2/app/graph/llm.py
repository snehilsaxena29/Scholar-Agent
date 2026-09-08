"""One ChatGroq factory, parameterized by temperature so each agent gets the
setting the report specifies: 0.2 for Librarian/Supervisor (deterministic), 0.7 for
the Synthesizer (narrative flow).

`model` defaults to the large model; agents that don't need it pass
`settings.groq_model_fast`. See `.agent/AGENTS.md` for which agent uses which.
"""

from __future__ import annotations

from functools import lru_cache

from langchain_groq import ChatGroq

from app.config import settings


@lru_cache(maxsize=8)
def get_llm(temperature: float, model: str | None = None) -> ChatGroq:
    if not settings.groq_api_key:
        raise RuntimeError(
            "GROQ_API_KEY is not set. Get a free key at https://console.groq.com/keys "
            "and put it in backend2/.env"
        )
    return ChatGroq(
        model=model or settings.groq_model,
        temperature=temperature,
        api_key=settings.groq_api_key,
        timeout=60.0,  # a hung/stalled HTTP call must not hang the graph run forever
        max_retries=2,
    )
