"""
config/api_keys.py

ONE API key per provider, read from ONE named variable.

P4.1 removed the five-slot Gemini pool (``GEMINI_API_KEY`` +
``GEMINI_API_KEY_1..5`` with round-robin rotation and cooldown parking). Every
video-analysis stage — vision, events, judge, transcription, embeddings and the
on-screen-text (OCR) sensor — now uses the single ``GEMINI_API_KEY_VIDEO`` key.
Hosting scales on demand, so there is nothing to spread across accounts.

There is no silent fallback to the old names: a missing key raises
:class:`MissingProviderKeyError` that names the exact variable to set. 429 and
daily-quota handling still exists, but it is per call (retry with backoff in
``agents/base.py``), not a second key.
"""

import logging

from config.provider_settings import resolve_provider_value

logger = logging.getLogger(__name__)


class MissingProviderKeyError(RuntimeError):
    """Raised when a provider's single key variable is not configured."""


class ProviderKey:
    """One provider credential, resolved from a single variable name.

    Resolution order is the existing one (``config.provider_settings``): the
    value saved from Settings > API Keys & Secrets wins, then the environment.
    """

    def __init__(self, variable: str):
        self.variable = variable
        self._value = ""

    @property
    def has_key(self) -> bool:
        return bool(self.get_key(raise_on_missing=False))

    @property
    def keys(self) -> list[str]:
        """The configured key list (always empty or exactly one item)."""
        value = self.get_key(raise_on_missing=False)
        return [value] if value else []

    def reload_key(self) -> None:
        """Drop the cached value so the next read hits the settings store again."""
        self._value = ""

    def get_key(self, *, raise_on_missing: bool = True) -> str:
        value = (self._value or resolve_provider_value(self.variable)).strip()
        if not value:
            if not raise_on_missing:
                return ""
            raise MissingProviderKeyError(
                f"{self.variable} is not set. Add it to the backend .env file or to "
                f"Settings > API Keys & Secrets; no other variable name is read."
            )
        self._value = value
        return value

    def mark_rate_limited(self, key: str, cooldown_sec: int = 65) -> None:
        """A per-minute 429. One key means no rotation; the caller backs off."""
        logger.warning(
            "[%s] provider key rate-limited; cooldown_sec=%d", self.variable, cooldown_sec
        )

    def mark_daily_exhausted(self, key: str, cooldown_sec: int = 24 * 3600) -> None:
        """A daily quota error. Recorded for the caller's message; never logged with the key."""
        logger.warning(
            "[%s] provider daily quota exhausted; cooldown_sec=%d", self.variable, cooldown_sec
        )


# The one key every video-analysis stage uses (video, embeddings, OCR, transcription).
GEMINI_KEY = ProviderKey("GEMINI_API_KEY_VIDEO")

# Temporary test provider (V1 Part 3). Read only when LLM_PROVIDER=openai_compat.
COMMANDCODE_KEY = ProviderKey("COMMANDCODE_API_KEY")

# Backwards-compatible name for callers that cannot be edited right now
# (the frozen eval/ harness and scripts/smoke_gemini.py). It is ONE key: they only
# call get_key() and read len(keys), so the single-key object serves them as is.
GEMINI_POOL = GEMINI_KEY
