"""One scope key per unit of scraper work (RUN 2 / W5).

The bug this prevents: ``scraper_runs`` had no notion of scope, so a "scan all
competitors" row and a "scan one competitor" row were both just ``queued`` rows
of the same ``run_type``. Two paths could enqueue the same work, and nothing in
the database could refuse the second.

A scope key is a deterministic string built from the fields that define the work:

    <run_type>:<platform>:<target>[:<days>]

* ``platform`` is ``all`` for a full scan, otherwise the platform name.
* ``target`` is ``all`` or the single handle, lowercased and trimmed.
* ``days`` is included only when the caller supplied one, so the daily tick
  (7 days) and a manual "last 3 days" scan are different work on purpose.

The same function runs in Python (the enqueue paths) and is mirrored by the
partial unique index in ``migration_028_scraper_run_scope_key.sql``, which refuses
a second ACTIVE row with the same key. Nothing here writes to the database.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any

# Run types that share the scope model. ``competitor`` is the legacy value and is
# folded onto ``competitor_posts`` so an old row cannot slip past the index.
RUN_TYPE_ALIASES: dict[str, str] = {
    "competitor": "competitor_posts",
}

_UNSAFE = re.compile(r"[^a-z0-9_-]+")


def canonical_run_type(run_type: Any) -> str:
    value = str(run_type or "").strip().lower()
    return RUN_TYPE_ALIASES.get(value, value)


def canonical_platform(platform: Any) -> str:
    value = str(platform or "").strip().lower()
    return value or "all"


def canonical_target(target: Any) -> str:
    """A single handle or competitor name; ``all`` for a full scan."""
    value = str(target or "").strip().lower().lstrip("@")
    return value or "all"


def _safe(value: str, limit: int = 80) -> str:
    cleaned = _UNSAFE.sub("-", value).strip("-")
    return (cleaned or "all")[:limit]


def scope_key(
    run_type: Any,
    platform: Any = "all",
    target: Any = "all",
    days: Any = None,
) -> str:
    """The deterministic key for one unit of scraper work.

    Two calls that describe the same work return the same string; any difference
    that changes what is fetched (platform, target, window) changes the key.
    """
    parts = [
        _safe(canonical_run_type(run_type)),
        _safe(canonical_platform(platform)),
        _safe(canonical_target(target)),
    ]
    days_number = _days_int(days)
    if days_number is not None:
        parts.append(str(days_number))
    return ":".join(parts)


def _days_int(days: Any) -> int | None:
    if days is None or isinstance(days, bool):
        return None
    try:
        value = int(days)
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def scope_key_hash(key: str) -> str:
    """A fixed-width key for an index on a TEXT column with a length limit."""
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:32]


def details_with_scope(details: Any, key: str) -> dict[str, Any]:
    """Return ``details`` with the scope key added, preserving existing keys."""
    out = dict(details) if isinstance(details, dict) else {}
    out["scope_key"] = key
    return out
