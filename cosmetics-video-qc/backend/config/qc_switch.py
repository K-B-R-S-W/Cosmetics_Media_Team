"""config/qc_switch.py — the team-wide on/off switch for the AI finders.

Resolution order (P5 Part 1 / V1):

1. the ``settings`` row with key ``qc_ai_findings`` (value ``"on"`` or ``"off"``)
2. the ``QC_AI_FINDINGS`` environment variable
3. ``"off"``

The database read is cached for 60 seconds. A failed read never breaks an
analysis: it logs a warning and falls back to the environment/default. The
value is read once per job (worker/_process_job_inner) so flipping the toggle
mid-job cannot change a running analysis.

``QC_AI_FINDINGS`` defaults to ``"off"``. When it is off, the brand, audio-review
and visual-review agents are not called at all and produce nothing, so no AI text
can reach the Issues list. Classification, the whole-video camera events, the
transcript, intelligence, prediction and the verdict still run as they did — they
just cannot create an issue (the issue gate only accepts measured QC checks).
"""

from __future__ import annotations

import logging
import os
import threading
import time

logger = logging.getLogger("config.qc_switch")

ENV_NAME = "QC_AI_FINDINGS"
SETTINGS_KEY = "qc_ai_findings"
DEFAULT_STATE = "off"
_CACHE_TTL_SEC = 60.0
_ON_VALUES = {"1", "true", "yes", "on"}
_OFF_VALUES = {"0", "false", "no", "off"}

_cache_state: str | None = None
_cache_loaded = False
_cache_time = 0.0
_lock = threading.Lock()


def _normalise(raw) -> str | None:
    if isinstance(raw, dict):
        raw = raw.get("state", raw.get("enabled"))
    if isinstance(raw, bool):
        return "on" if raw else "off"
    value = str(raw).strip().lower() if raw is not None else ""
    if value in _ON_VALUES:
        return "on"
    if value in _OFF_VALUES:
        return "off"
    return None


def _load_saved(*, force: bool = False) -> str | None:
    """Return the saved state, or None when the row is absent/unreadable."""
    global _cache_state, _cache_loaded, _cache_time
    now = time.monotonic()
    with _lock:
        if not force and _cache_loaded and now - _cache_time < _CACHE_TTL_SEC:
            return _cache_state
        try:
            from db.client import get_db

            result = get_db().table("settings").select("value").eq(
                "key", SETTINGS_KEY
            ).maybe_single().execute()
            row = getattr(result, "data", None)
            value = row.get("value") if isinstance(row, dict) else None
            _cache_state = _normalise(value) if value is not None else None
        except Exception as exc:
            logger.warning(
                "AI finders settings read failed; falling back to %s/default error_type=%s",
                ENV_NAME,
                type(exc).__name__,
            )
            _cache_state = None
        _cache_loaded = True
        _cache_time = now
        return _cache_state


def ai_findings_state(*, force: bool = False) -> str:
    """Resolve ``"on"`` or ``"off"`` from settings row, then env, then off."""
    saved = _load_saved(force=force)
    if saved in ("on", "off"):
        return saved
    raw = os.getenv(ENV_NAME, DEFAULT_STATE)
    return "on" if str(raw).strip().lower() in _ON_VALUES else "off"


def ai_findings_enabled(*, force: bool = False) -> bool:
    """True only when the team switch resolves to on."""
    return ai_findings_state(force=force) == "on"


def clear_qc_ai_findings_cache() -> None:
    global _cache_state, _cache_loaded, _cache_time
    with _lock:
        _cache_state = None
        _cache_loaded = False
        _cache_time = 0.0
