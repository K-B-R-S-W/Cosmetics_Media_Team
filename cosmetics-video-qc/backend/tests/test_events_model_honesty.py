"""RUN 5b / Step 4: the events model is gemini-4-argon, reported honestly.

Decision: vision events deliberately use ``GEMINI_MODEL_EVENTS`` (gemini-4-argon);
every other stage stays on gemini-3.1-pro-preview. No fallback to another model
exists, so a failed events call must mark the stage unavailable with the real error.
"""

from __future__ import annotations

import inspect

import agents.base as base
from agents.base import resolve_model
from worker import orchestrator as orch


def test_the_events_stage_reads_gemini_model_events_first(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL_EVENTS", "gemini-4-argon")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.1-pro-preview")
    assert resolve_model("events") == "gemini-4-argon"


def test_other_stages_stay_on_the_default_model(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL_EVENTS", "gemini-4-argon")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.1-pro-preview")
    for name in ("GEMINI_MODEL_VISION", "GEMINI_MODEL_JUDGE", "GEMINI_MODEL_OCR",
                 "GEMINI_MODEL_TRANSCRIBE", "GEMINI_MODEL_NARRATIVE"):
        monkeypatch.delenv(name, raising=False)
    for stage in ("vision", "judge", "ocr", "transcribe", "narrative"):
        assert resolve_model(stage) == "gemini-3.1-pro-preview", stage


def test_the_events_failure_names_model_endpoint_and_error():
    source = inspect.getsource(orch)
    assert "events_models = resolve_model(\"events\")" in source
    assert "provider=Gemini endpoint=" in source
    assert "video_events_failure" in source


def test_a_failed_events_call_is_not_reported_ok():
    source = inspect.getsource(orch)
    # status must account for the failure, not just a missing video.
    assert '"unavailable" if events_failure' in source
    assert '"video_events_degraded": video is None or bool(events_failure)' in source


def test_there_is_no_model_fallback_on_failure():
    """call_gemini raises; it never retries on a different model."""
    source = inspect.getsource(base.call_gemini)
    assert "resolve_model" in source
    # No second model id is chosen anywhere in the failure paths.
    for other in ("gemini-3.7-flash", "gemini-3.8-flash", "gemini-1.5-flash"):
        assert other not in source, f"a fallback to {other} exists"


def test_the_events_price_comes_from_a_schedule_and_is_a_promo():
    from datetime import datetime, timezone

    from worker.cost_router import RATE_SCHEDULES, has_price, rate_for

    assert has_price("gemini-4-argon") is True
    # RUN 5c: argon moved from a flat rate to a date-aware schedule.
    schedule = RATE_SCHEDULES["gemini-4-argon"]
    assert len(schedule) == 2
    promo = rate_for("gemini-4-argon", at=datetime(2026, 11, 22, tzinfo=timezone.utc))
    assert promo == {"input_per_1m": 2.00, "output_per_1m": 10.00}
    # The source comment records the promo and both sides of the cliff.
    source = inspect.getsource(__import__("worker.cost_router", fromlist=["x"]))
    assert "promo" in source
    assert "datetime(2026, 12, 1" in source
