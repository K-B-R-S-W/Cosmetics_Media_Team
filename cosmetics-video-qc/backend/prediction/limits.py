"""Shared forecast thresholds.

The canonical source is ``shared/forecast_limits.json`` in the repo. The Fly
worker image builds from ``backend/`` only, so a byte-identical copy is bundled
next to this module and used when the repo-level file is absent.
"""
from __future__ import annotations

import json
from pathlib import Path

_SHARED_LIMITS_PATH = Path(__file__).resolve().parents[2] / "shared" / "forecast_limits.json"
_BUNDLED_LIMITS_PATH = Path(__file__).resolve().with_name("forecast_limits.json")

_LIMITS_PATH = (
    _SHARED_LIMITS_PATH if _SHARED_LIMITS_PATH.is_file() else _BUNDLED_LIMITS_PATH
)

if not _LIMITS_PATH.is_file():
    raise FileNotFoundError(
        "forecast limits not found; expected either "
        f"{_SHARED_LIMITS_PATH} or {_BUNDLED_LIMITS_PATH}"
    )

with open(_LIMITS_PATH, "r", encoding="utf-8") as _handle:
    _LIMITS = json.load(_handle)

MIN_SAMPLE = int(_LIMITS["min_sample"])
MIN_TIMING_SAMPLE = int(_LIMITS["min_timing_sample"])
