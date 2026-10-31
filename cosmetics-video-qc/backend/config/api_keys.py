"""
config/api_keys.py

Multi-account fallback pools for free-tier API keys.

Each provider (Gemini, Groq) can have up to 5 keys configured via env vars:
    GEMINI_API_KEY_1 .. GEMINI_API_KEY_5
    GROQ_API_KEY_1   .. GROQ_API_KEY_5

The pool round-robins across keys. On a 429 / rate-limit error, the failing
key is put on a short cooldown so the pool skips it for a while. On what
looks like a *daily* quota error, the key is parked for ~24h instead.

This does not guarantee a key is available (if all 5 accounts are truly
exhausted for the day, get_key() still returns the one that resets soonest —
callers should treat repeated failures as "no capacity left today" and
surface that to the user rather than looping forever).
"""

import logging
import os
import threading
import time

from config.provider_settings import resolve_provider_slots

logger = logging.getLogger(__name__)


class KeyPool:
    def __init__(self, keys: list[str], name: str):
        self.name = name
        self.keys = [k.strip() for k in keys if k and k.strip()]
        self._exhausted_until: dict[str, float] = {}
        self._idx = 0
        self._lock = threading.Lock()

    @property
    def has_keys(self) -> bool:
        return bool(self.keys)

    def reload_keys(self) -> None:
        prefix = f"{self.name.upper()}_API_KEY"
        merged = resolve_provider_slots(prefix, 5, force=True)
        with self._lock:
            self.keys = [k.strip() for k in merged if k and k.strip()]

    def get_key(self) -> str:
        """Return the next usable key. If every key is currently cooling
        down / exhausted, returns whichever one resets soonest anyway —
        the caller's retry loop will surface the failure."""
        if not self.keys:
            self.reload_keys()
        if not self.keys:
            raise ValueError(
                f"No API keys configured for '{self.name}'. "
                f"Set at least one of the {self.name.upper()}_API_KEY or {self.name.upper()}_API_KEY_1..5 env vars."
            )
        with self._lock:
            now = time.time()
            for _ in range(len(self.keys)):
                key = self.keys[self._idx]
                self._idx = (self._idx + 1) % len(self.keys)
                if self._exhausted_until.get(key, 0) <= now:
                    if key in self._exhausted_until:
                        logger.info("[%s] provider key returned to rotation after cooldown", self.name)
                        del self._exhausted_until[key]
                    return key
            # everything is on cooldown — return the soonest-to-reset key
            return min(self.keys, key=lambda k: self._exhausted_until.get(k, 0))

    def mark_rate_limited(self, key: str, cooldown_sec: int = 65):
        """Short cooldown — used for per-minute (RPM) 429s."""
        with self._lock:
            self._exhausted_until[key] = time.time() + cooldown_sec
        logger.warning("[%s] provider key rate-limited; cooldown_sec=%d", self.name, cooldown_sec)

    def mark_daily_exhausted(self, key: str, cooldown_sec: int = 24 * 3600):
        """Long cooldown — used when the error indicates a daily (RPD) cap."""
        with self._lock:
            self._exhausted_until[key] = time.time() + cooldown_sec
        logger.warning("[%s] provider daily quota exhausted; cooldown_sec=%d", self.name, cooldown_sec)


def _load_keys(prefix: str, count: int = 5) -> list[str]:
    keys = [os.getenv(f"{prefix}_{i}", "") for i in range(1, count + 1)]
    base_key = os.getenv(prefix, "")
    if base_key and base_key not in keys:
        keys.insert(0, base_key)
    return keys


# Singleton pools, built once at import time from environment variables.
GEMINI_POOL = KeyPool(_load_keys("GEMINI_API_KEY"), name="gemini")
GROQ_POOL = KeyPool(_load_keys("GROQ_API_KEY"), name="groq")
