"""Temporary LLM provider selector (V1 Part 3).

Default is ``gemini`` and behaviour is unchanged. For testing only,
``LLM_PROVIDER=openai_compat`` routes the analyzer model calls through the
OpenAI-compatible Command Code endpoint.

Only ``agents/base.py`` and ``preprocessor/transcribe.py`` dispatch on this; no
stage code changes and no dependency is added.
"""

from __future__ import annotations

import os

GEMINI = "gemini"
OPENAI_COMPAT = "openai_compat"
DEFAULT_PROVIDER = GEMINI
DEFAULT_BASE_URL = "https://api.commandcode.ai/provider/v1"
DEFAULT_MODEL = "google/gemini-4-argon"
# Temporary test model: gemini-3.1-pro-preview was refused by the current plan.
# The model is read only from COMMANDCODE_MODEL; never hardcoded at call sites.


def llm_provider() -> str:
    """``"gemini"`` (default) or ``"openai_compat"``."""
    raw = os.getenv("LLM_PROVIDER", DEFAULT_PROVIDER).strip().lower()
    return OPENAI_COMPAT if raw in {"openai_compat", "openai-compat", "openai"} else GEMINI


def is_openai_compat() -> bool:
    return llm_provider() == OPENAI_COMPAT


def commandcode_base_url() -> str:
    value = os.getenv("COMMANDCODE_BASE_URL", DEFAULT_BASE_URL).strip() or DEFAULT_BASE_URL
    return value.rstrip("/")


def commandcode_model() -> str:
    return os.getenv("COMMANDCODE_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL
