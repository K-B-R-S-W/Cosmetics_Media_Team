"""Shared forecast thresholds.

The single source is ``shared/forecast_limits.json``. The frontend imports the
same file, and the parity tests assert both sides read the same numbers.
"""
from __future__ import annotations

import json
from pathlib import Path

_LIMITS_PATH = Path(__file__).resolve().parents[2] / "shared" / "forecast_limits.json"

with open(_LIMITS_PATH, "r", encoding="utf-8") as _handle:
    _LIMITS = json.load(_handle)

MIN_SAMPLE = int(_LIMITS["min_sample"])
MIN_TIMING_SAMPLE = int(_LIMITS["min_timing_sample"])
