"""RUN 4 / Step 4: the OCR sensor fails fast instead of hanging.

The incident: the on-screen text sensor ran its full 600 s with frames=0. There was
one 600 s join timeout and no per-request bound, so a single stalled request ate the
entire sensor while the job waited.

Fix: a 45 s per-request timeout, a 240 s overall budget, a 60 s stills timeout, and
a clear reason naming the call that hung.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from preprocessor import ocr_facts
from agents.base import GeminiStallError
from preprocessor.ocr_facts import (
    OCR_REQUEST_TIMEOUT_MS,
    OCR_TOTAL_BUDGET_SEC,
    OcrCallTimeout,
    _read_frame,
    extract_ocr_facts,
)


def _frame(tmp_path: Path) -> dict:
    path = tmp_path / "still_00001.jpg"
    from PIL import Image

    Image.new("RGB", (64, 64), (30, 30, 30)).save(path)
    return {"path": str(path), "timestamp_sec": 1.5, "span_sec": 2.0}


def test_the_budgets_are_bounded_and_sane():
    assert OCR_REQUEST_TIMEOUT_MS <= 90_000
    assert OCR_TOTAL_BUDGET_SEC <= 1200
    assert OCR_TOTAL_BUDGET_SEC >= 120, "but must still allow useful coverage"


def test_a_hanging_request_times_out_and_names_the_call(tmp_path, monkeypatch):
    frame = _frame(tmp_path)

    def hang(*_args, **_kwargs):
        raise GeminiStallError("gemini-3.1-pro-preview", 45.0)

    monkeypatch.setattr(ocr_facts, "call_gemini", hang)

    with pytest.raises(OcrCallTimeout) as excinfo:
        _read_frame(frame, 3, "prompt", "gemini-3.1-pro-preview", 64, 64, {}, on_call=lambda *a: None)

    message = str(excinfo.value)
    assert "frame 3" in message
    assert "1.5" in message
    assert "did not answer" in message


def test_the_request_passes_an_explicit_timeout(tmp_path, monkeypatch):
    frame = _frame(tmp_path)
    seen = {}

    def fake_call(prompt, **kwargs):
        seen.update(kwargs)
        return {"texts": [], "watermarks": []}

    monkeypatch.setattr(ocr_facts, "call_gemini", fake_call)
    _read_frame(frame, 0, "prompt", "gemini-3.1-pro-preview", 64, 64, {})
    assert seen.get("timeout_ms") == OCR_REQUEST_TIMEOUT_MS


def test_the_budget_stops_before_an_unbounded_run(tmp_path, monkeypatch):
    """A zero budget must mark the sensor unavailable immediately, not hang."""
    frames = [_frame(tmp_path)]
    monkeypatch.setattr(ocr_facts, "probe_media", lambda _p: {"width": 64, "height": 64, "duration": 10})
    monkeypatch.setattr(ocr_facts, "extract_stills", lambda *_a, **_k: [(0.0, Path(frames[0]["path"]))])
    monkeypatch.setattr(ocr_facts, "select_frames", lambda stills, **_k: [
        {"path": str(p), "timestamp_sec": t, "span_sec": 2.0} for t, p in stills
    ])
    monkeypatch.setattr(ocr_facts, "OCR_TOTAL_BUDGET_SEC", 0.0)
    monkeypatch.setattr(ocr_facts, "load_prompt", lambda: "prompt")

    video = tmp_path / "clip.mp4"
    video.write_bytes(b"not-a-real-video")

    result = extract_ocr_facts(video, model="gemini-3.1-pro-preview")

    assert result["status"] == "unavailable"
    messages = " ".join(w.get("message", "") for w in result["warnings"])
    assert "budget" in messages.lower()
    assert result["frames"] == []


def test_stills_extraction_has_its_own_short_timeout(monkeypatch):
    seen = {}

    def fake_run(command, timeout=None):
        seen["timeout"] = timeout
        return type("Completed", (), {"returncode": 1})()

    monkeypatch.setattr(ocr_facts, "_run", fake_run)
    with pytest.raises(ocr_facts.OcrUnavailable):
        ocr_facts.extract_stills("video.mp4", Path("./tmp_ocr_test"))
    assert seen["timeout"] == ocr_facts.STILLS_TIMEOUT_SEC
    assert seen["timeout"] < OCR_TOTAL_BUDGET_SEC


def test_the_join_timeout_covers_budget_and_in_flight_request():
    expected = OCR_TOTAL_BUDGET_SEC + OCR_REQUEST_TIMEOUT_MS / 1000.0 + 30.0
    assert ocr_facts.OCR_TIMEOUT_SEC == expected


def test_ocr_timeout_fits_inside_worker_job_hard_timeout(monkeypatch):
    from worker.runtime_config import RuntimeConfig

    for var in (
        "WORKER_JOB_HARD_TIMEOUT_SEC",
        "VIDEO_JOB_TIMEOUT_SEC",
        "WORKER_RECLAIM_AFTER_SEC",
        "JOB_STALE_AFTER_SEC",
        "WORKER_RECLAIM_SAFETY_MARGIN_SEC",
    ):
        monkeypatch.delenv(var, raising=False)
    default_hard_timeout = RuntimeConfig.from_env().job_hard_timeout_sec
    assert ocr_facts.OCR_TIMEOUT_SEC + 300 < default_hard_timeout
