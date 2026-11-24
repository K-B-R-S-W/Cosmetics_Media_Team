"""RUN 11b: one empty/invalid-safe parser for numeric environment settings.

Why this exists: reading a number straight out of the environment with a default
argument treats a BLANK ``.env`` line as the value, so the int()/float() conversion
raises at import time and the whole worker fails to start. The same shape appeared in
eight modules. ``.env.example`` ships blank lines on purpose (a blank line means "use
the default"), so the parser must treat blank as missing and garbage as missing too —
never crash, never invent a value.

The default is what the code's own constant documents; passing garbage must never
silently become 0, because a 0 timeout or a 0 retry count is a behaviour change.
"""

from __future__ import annotations

import os

__all__ = ["env_int", "env_float", "env_bool"]


def env_int(name: str, default: int, *, minimum: int | None = None) -> int:
    """`NAME` as an int. Blank, unparseable or non-finite means `default`.

    `minimum` rejects a value below it (for example a timeout that must be > 0);
    a rejected value falls back to `default` rather than being clamped, so a
    misconfiguration is never silently turned into a different number.
    """
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    if minimum is not None and value < minimum:
        return default
    return value


def env_float(name: str, default: float, *, minimum: float | None = None) -> float:
    """`NAME` as a float. Same contract as env_int()."""
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return default
    if value != value or value in (float("inf"), float("-inf")):  # NaN / inf
        return default
    if minimum is not None and value < minimum:
        return default
    return value


def env_bool(name: str, default: bool = False) -> bool:
    """`NAME` as a bool: "1"/"true"/"on"/"yes" (any case) are true, blank is the default."""
    raw = (os.getenv(name) or "").strip().lower()
    if not raw:
        return default
    return raw in {"1", "true", "on", "yes"}
