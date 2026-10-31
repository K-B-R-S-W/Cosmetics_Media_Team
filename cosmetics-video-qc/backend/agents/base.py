"""
agents/base.py

Shared Gemini call wrapper used by classifier.py, visual.py, audio.py, brand.py.

Two things stacked together:
1. Sequential execution lock (spec 02 "Execution model" decision) — only one
   Gemini call in flight at a time, regardless of how many keys we have.
   This is still about not blowing past per-project RPM safely; the key
   pool below is about surviving 429s and stretching total daily capacity
   across multiple free-tier accounts, not about going parallel.
2. Multi-account fallback — on a rate-limit / quota error, rotate to the
   next configured Gemini account and retry, instead of failing the
   pipeline outright.
"""

import json
import os
import re
import threading
import time

import google.generativeai as genai

from config.api_keys import GEMINI_POOL

_GEMINI_LOCK = threading.Lock()

DEFAULT_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.7-flash")
MAX_ATTEMPTS = max(2, len(GEMINI_POOL.keys) * 2)  # each key gets ~2 tries before giving up


class GeminiExhaustedError(RuntimeError):
    """Raised when every configured Gemini account is out of quota."""


class GeminiResponseError(RuntimeError):
    """Raised when Gemini calls fail due to unparseable JSON or non-quota responses after exhausting retries."""


def _looks_like_daily_quota_error(msg: str) -> bool:
    msg = msg.lower()
    return "per day" in msg or "daily" in msg or "resourceexhausted" in msg and "day" in msg


def _looks_like_rate_limit(msg: str) -> bool:
    msg = msg.lower()
    return "429" in msg or "rate" in msg or "quota" in msg or "resourceexhausted" in msg


def _strip_json_fence(text: str) -> str:
    text = text.strip()
    text = re.sub(r"^```(?:json)?\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    return text


def call_gemini(prompt: str, images: list | None = None, model_name: str | None = None) -> dict:
    """
    Sends a text (+ optional image list) prompt to Gemini and returns parsed JSON.
    Rotates across GEMINI_API_KEY_1..5 on failure. Raises GeminiExhaustedError
    if every account is out of capacity, or GeminiResponseError if retries are
    exhausted without returning valid JSON.
    """
    model_name = model_name or DEFAULT_MODEL
    has_quota_error = False
    has_json_error = False
    with _GEMINI_LOCK:  # keep Gemini calls sequential per spec 02
        for attempt in range(MAX_ATTEMPTS):
            key = GEMINI_POOL.get_key()
            genai.configure(api_key=key)
            model = genai.GenerativeModel(model_name)

            try:
                content = [prompt] + (images or [])
                response = model.generate_content(content)
                raw = _strip_json_fence(response.text)
                return json.loads(raw)

            except json.JSONDecodeError:
                has_json_error = True
                time.sleep(1)
                continue

            except Exception as e:
                msg = str(e)
                if _looks_like_daily_quota_error(msg):
                    has_quota_error = True
                    GEMINI_POOL.mark_daily_exhausted(key)
                elif _looks_like_rate_limit(msg):
                    has_quota_error = True
                    GEMINI_POOL.mark_rate_limited(key)
                else:
                    time.sleep(1)
                continue

        if has_quota_error:
            raise GeminiExhaustedError("Gemini capacity exhausted across configured accounts.")
        if has_json_error:
            raise GeminiResponseError("Gemini failed to return valid JSON after retries.")
        raise GeminiResponseError("Gemini call failed after exhausting retry attempts.")

DEFAULT_EMBEDDING_MODEL = os.getenv("GEMINI_EMBEDDING_MODEL", "models/gemini-embedding-001")


def call_gemini_embedding(
    text: str,
    model_name: str | None = None,
    output_dimensionality: int = 768
) -> list[float]:
    model_name = model_name or DEFAULT_EMBEDDING_MODEL
    last_error = None

    if not text or not text.strip():
        return [0.0] * output_dimensionality

    with _GEMINI_LOCK:
        for attempt in range(MAX_ATTEMPTS):
            key = GEMINI_POOL.get_key()
            genai.configure(api_key=key)

            try:
                try:
                    res = genai.embed_content(
                        model=model_name,
                        content=text,
                        output_dimensionality=output_dimensionality
                    )
                except Exception as inner_e:
                    if "models/" not in model_name:
                        res = genai.embed_content(
                            model=f"models/{model_name}",
                            content=text,
                            output_dimensionality=output_dimensionality
                        )
                    else:
                        raise inner_e

                vec = res.get("embedding", [])
                if isinstance(vec, dict) and "values" in vec:
                    vec = vec["values"]
                
                if len(vec) > output_dimensionality:
                    vec = vec[:output_dimensionality]
                elif len(vec) < output_dimensionality and vec:
                    vec = vec + [0.0] * (output_dimensionality - len(vec))
                elif not vec:
                    vec = [0.0] * output_dimensionality

                return [float(x) for x in vec]

            except Exception as e:
                msg = str(e)
                if _looks_like_daily_quota_error(msg):
                    GEMINI_POOL.mark_daily_exhausted(key)
                elif _looks_like_rate_limit(msg):
                    GEMINI_POOL.mark_rate_limited(key)
                else:
                    time.sleep(1)
                last_error = e
                continue

    raise GeminiExhaustedError(
        f"All {len(GEMINI_POOL.keys)} Gemini accounts failed or are out of quota for embeddings. "
        f"Last error: {last_error}"
    )
