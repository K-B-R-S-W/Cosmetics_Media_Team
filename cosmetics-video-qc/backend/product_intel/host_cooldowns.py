"""The persistent per-host 429 cooldown the polite HTTP client consults.

``product_intel.polite_http`` never imports the database: it takes any object
with ``get_until``/``set_until``. This module is that object, backed by the
Product Intel repository and, through it, ``product_intel_host_cooldowns``
(migration 051).

The window is written BEFORE the worker sleeps on a 429, so it survives a stop
request, a cancelled scan and a Fly Machine shutdown. Nothing in the scraper
deletes a row: only the clock expires it.
"""

from __future__ import annotations

import logging
from typing import Any

from product_intel import repository as repo

logger = logging.getLogger(__name__)


class DbHostCooldownStore:
    """``HostCooldownStore`` over Supabase, tolerant of a not-yet-migrated DB."""

    def __init__(self, db: Any = None):
        self.db = db

    def get_until(self, host: str) -> float | None:
        try:
            return repo.get_host_cooldown(host, db=self.db)
        except Exception:  # noqa: BLE001 - a read failure must not stop a scan
            logger.warning(
                "could not read the Product Intel host cooldown for %s",
                host,
                exc_info=True,
            )
            return None

    def set_until(self, host: str, until_ts: float, *, reason: str | None = None) -> float | None:
        try:
            return repo.set_host_cooldown(host, until_ts, reason=reason, db=self.db)
        except Exception:  # noqa: BLE001 - pacing still works without persistence
            logger.warning(
                "could not persist the Product Intel host cooldown for %s",
                host,
                exc_info=True,
            )
            return None

    def get_last_at(self, host: str) -> float | None:
        """When this host was last refused, even if that was an earlier scan.

        TELEMETRY ONLY. The polite client logs the observed gap between 429s so
        the real recovery window can be learned; the in-memory map alone would
        say "first" on every new job because each scan builds a new client.
        """
        try:
            return repo.get_host_cooldown_last_at(host, db=self.db)
        except Exception:  # noqa: BLE001 - telemetry must never fail a request
            logger.warning(
                "could not read the last Product Intel 429 time for %s",
                host,
                exc_info=True,
            )
            return None


class MemoryHostCooldownStore:
    """A dict-backed store for tests and for callers that pass no database."""

    def __init__(self, initial: dict[str, float] | None = None):
        self.values: dict[str, float] = dict(initial or {})

    def get_until(self, host: str) -> float | None:
        return self.values.get(host)

    def set_until(self, host: str, until_ts: float, *, reason: str | None = None) -> float:
        # Extend-only, the same rule the SQL function enforces.
        effective = max(float(until_ts), self.values.get(host, 0.0))
        self.values[host] = effective
        return effective
