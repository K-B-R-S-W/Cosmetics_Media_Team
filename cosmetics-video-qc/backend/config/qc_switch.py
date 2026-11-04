"""config/qc_switch.py — the on/off switch for the old AI finders (P5 Part 1).

``QC_AI_FINDINGS`` defaults to ``"off"``. When it is off, the brand, audio-review
and visual-review agents are not called at all and produce nothing, so no AI text
can reach the Issues list. Classification, the whole-video camera events, the
transcript, intelligence, prediction and the verdict still run as they did — they
just cannot create an issue (the issue gate only accepts measured QC checks).

The switch is read on every call (not at import) so a test can flip it.
"""

from __future__ import annotations

import os

ENV_NAME = "QC_AI_FINDINGS"
DEFAULT_STATE = "off"
_ON_VALUES = {"1", "true", "yes", "on"}


def ai_findings_state() -> str:
    """``"on"`` or ``"off"`` (the value the report records)."""
    raw = os.getenv(ENV_NAME, DEFAULT_STATE)
    return "on" if str(raw).strip().lower() in _ON_VALUES else "off"


def ai_findings_enabled() -> bool:
    """True only when QC_AI_FINDINGS is explicitly on."""
    return ai_findings_state() == "on"
