from __future__ import annotations

import logging
import os
import threading
import time
from typing import Iterable

logger = logging.getLogger("config.provider_settings")
_CACHE_TTL_SEC = 60.0
_cache: dict[str, str] = {}
_cache_time = 0.0
_lock = threading.Lock()


def _load_saved(*, force: bool = False) -> dict[str, str]:
    global _cache, _cache_time
    now = time.monotonic()
    with _lock:
        if not force and now - _cache_time < _CACHE_TTL_SEC:
            return dict(_cache)
        try:
            from db.client import get_db

            result = get_db().table("settings").select("value").eq(
                "key", "__system_api_keys"
            ).maybe_single().execute()
            # maybe_single() returns None when the row is absent (fresh database).
            row = getattr(result, "data", None)
            value = row.get("value") if isinstance(row, dict) else None
            if not isinstance(value, dict):
                value = {}
            _cache = {str(key): str(item).strip() for key, item in value.items() if str(item).strip()}
            _cache_time = now
        except Exception as exc:
            logger.warning("Provider settings database refresh failed; source=cache_or_environment error_type=%s", type(exc).__name__)
            if not _cache:
                _cache_time = now
        return dict(_cache)


def resolve_provider_value(name: str, *, aliases: Iterable[str] = (), default: str = "", force: bool = False) -> str:
    saved = _load_saved(force=force)
    return _resolve_from_sources(saved, name, aliases=aliases, default=default)


def _resolve_from_sources(saved: dict[str, str], name: str, *, aliases: Iterable[str] = (), default: str = "") -> str:
    names = (name, *aliases)
    for candidate in names:
        value = saved.get(candidate, "").strip()
        if value:
            return value
    for candidate in names:
        value = os.getenv(candidate, "").strip()
        if value:
            return value
    return default


def resolve_provider_slots(prefix: str, count: int, *, force: bool = False) -> list[str]:
    saved = _load_saved(force=force)
    values = [_resolve_from_sources(saved, f"{prefix}_{index}") for index in range(1, count + 1)]
    base = _resolve_from_sources(saved, prefix)
    if base and base not in values:
        values.insert(0, base)
    return [value for value in values if value]


def resolve_provider_values(names: Iterable[str], *, force: bool = False) -> dict[str, str]:
    """Resolve several provider settings from one database snapshot."""
    requested = tuple(dict.fromkeys(names))
    saved = _load_saved(force=force)
    return {name: _resolve_from_sources(saved, name) for name in requested}


def clear_provider_settings_cache() -> None:
    global _cache, _cache_time
    with _lock:
        _cache = {}
        _cache_time = 0.0
