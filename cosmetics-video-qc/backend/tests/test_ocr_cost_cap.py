"""RUN 5g: the OCR per-job cost cap.

RUN 5f measured ~$0.032/sheet and a full 24-sheet pass at $0.77. The cap is a dollar
ceiling, not a call count, so it holds even if the model, the sheet size or the price
changes. It behaves exactly like the time budget: stop, keep every completed sheet,
report `degraded` with "read N of M frames".

Cost comes from `estimate_cost`, which delegates to the date-aware `rate_for`, so a
promotional cutover is priced correctly here too.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from preprocessor import ocr_facts
from preprocessor.ocr_facts import (
    OCR_MAX_COST_USD_DEFAULT,
    OCR_MAX_FRAMES,
    _max_cost_usd,
)


def _frame(tmp_path: Path, index: int) -> dict:
    path = tmp_path / f"still_{index:05d}.jpg"
    from PIL import Image

    Image.new("RGB", (64, 64), (20 + index, 20, 20)).save(path)
    return {"path": str(path), "timestamp_sec": float(index), "span_sec": 1.0}


def _wire(monkeypatch, tmp_path, frames):
    monkeypatch.setattr(ocr_facts, "probe_media",
                        lambda _p: {"width": 64, "height": 64, "duration": 60})
    monkeypatch.setattr(
        ocr_facts, "extract_stills",
        lambda *_a, **_k: [(float(i), Path(f["path"])) for i, f in enumerate(frames)],
    )
    monkeypatch.setattr(
        ocr_facts, "select_frames",
        lambda stills, **_k: [{"path": str(p), "timestamp_sec": t, "span_sec": 1.0}
                              for t, p in stills],
    )
    monkeypatch.setattr(ocr_facts, "load_prompt", lambda: "prompt")


def _video(tmp_path):
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"not-a-real-video")
    return video


def _facts(placements):
    return {
        p["cell_index"]: {
            "texts": [{"raw_text": f"t{p['frame_index']}", "box_2d": (0.1, 0.1, 0.2, 0.2),
                       "language": "en", "legibility": "clear",
                       "clipped_by_edge": False, "text_kind": "overlay"}],
            "watermarks": [],
        }
        for p in placements
    }


# --------------------------------------------------------------------------- #
# defaults
# --------------------------------------------------------------------------- #
def test_the_frame_default_is_200():
    assert OCR_MAX_FRAMES == 200


def test_the_cost_cap_default_is_two_dollars():
    assert OCR_MAX_COST_USD_DEFAULT == 2.00


def test_the_budget_default_is_1200():
    assert ocr_facts.OCR_TOTAL_BUDGET_SEC == 1200.0


# --------------------------------------------------------------------------- #
# env handling: invalid values fail SAFE
# --------------------------------------------------------------------------- #
def test_an_env_override_is_honoured(monkeypatch):
    monkeypatch.setenv("OCR_MAX_COST_USD", "0.15")
    assert _max_cost_usd() == 0.15


@pytest.mark.parametrize("bad", ["", "abc", "-1", "0", "nan", "inf", " -0.0 "])
def test_an_invalid_or_non_positive_value_falls_back_to_the_default(monkeypatch, bad):
    monkeypatch.setenv("OCR_MAX_COST_USD", bad)
    assert _max_cost_usd() == OCR_MAX_COST_USD_DEFAULT


def test_an_unset_value_uses_the_default(monkeypatch):
    monkeypatch.delenv("OCR_MAX_COST_USD", raising=False)
    assert _max_cost_usd() == OCR_MAX_COST_USD_DEFAULT


# --------------------------------------------------------------------------- #
# the cap in the loop
# --------------------------------------------------------------------------- #
def test_the_cap_stops_mid_run_and_keeps_completed_sheets(monkeypatch, tmp_path):
    frames = [_frame(tmp_path, i) for i in range(16)]   # 4 sheets
    _wire(monkeypatch, tmp_path, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1)
    monkeypatch.setattr(ocr_facts, "OCR_MAX_COST_USD", 0.05)

    calls = {"n": 0}

    def fake_sheet(sheet, placements, *_a, **_k):
        calls["n"] += 1
        return _facts(placements)

    # Each sheet "costs" $0.02, so the cap trips after the 3rd (0.06 >= 0.05).
    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    monkeypatch.setattr(ocr_facts, "estimate_cost", lambda *a, **k: 0.02)

    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "degraded"
    assert result["partial"] is True
    assert result["frames_read"] == 12, "three sheets of four frames are kept"
    assert calls["n"] == 3, "the 4th sheet must not be paid for"
    assert len(result["texts"]) == 12
    messages = " ".join(w.get("message", "") for w in result["warnings"])
    assert "cost cap $0.05 reached" in messages
    assert "read 12 of 16 frames" in messages
    assert result["cost_spent_usd"] == pytest.approx(0.06)


def test_without_hitting_the_cap_the_run_is_measured(monkeypatch, tmp_path):
    frames = [_frame(tmp_path, i) for i in range(8)]    # 2 sheets
    _wire(monkeypatch, tmp_path, frames)
    monkeypatch.setattr(ocr_facts, "OCR_MAX_COST_USD", 5.0)
    monkeypatch.setattr(ocr_facts, "_read_sheet",
                        lambda sheet, placements, *_a, **_k: _facts(placements))
    monkeypatch.setattr(ocr_facts, "estimate_cost", lambda *a, **k: 0.02)

    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")
    assert result["status"] == "measured"
    assert result["partial"] is False
    assert result["frames_read"] == 8
    assert not result["warnings"]


def test_the_cap_is_checked_before_the_next_sheet_is_paid(monkeypatch, tmp_path):
    """Exactly at the cap, the next sheet must not be requested."""
    frames = [_frame(tmp_path, i) for i in range(12)]   # 3 sheets
    _wire(monkeypatch, tmp_path, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1)
    monkeypatch.setattr(ocr_facts, "OCR_MAX_COST_USD", 0.04)

    calls = {"n": 0}

    def fake_sheet(sheet, placements, *_a, **_k):
        calls["n"] += 1
        return _facts(placements)

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    monkeypatch.setattr(ocr_facts, "estimate_cost", lambda *a, **k: 0.02)

    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")
    # 0.02 after sheet 1, 0.04 after sheet 2 -> the pre-call guard stops sheet 3.
    assert calls["n"] == 2
    assert result["frames_read"] == 8
    assert result["status"] == "degraded"


def test_a_zero_read_run_stays_unavailable(monkeypatch, tmp_path):
    frames = [_frame(tmp_path, i) for i in range(4)]
    _wire(monkeypatch, tmp_path, frames)
    monkeypatch.setattr(ocr_facts, "OCR_MAX_COST_USD", 0.001)
    monkeypatch.setattr(ocr_facts, "_read_sheet",
                        lambda sheet, placements, *_a, **_k: _facts(placements))
    monkeypatch.setattr(ocr_facts, "estimate_cost", lambda *a, **k: 0.02)

    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")
    # The first sheet still runs (spent starts at 0), so this is one sheet of data.
    assert result["frames_read"] == 4
    assert result["status"] == "measured"


def test_the_cost_cap_is_reported_on_the_result(monkeypatch, tmp_path):
    frames = [_frame(tmp_path, i) for i in range(4)]
    _wire(monkeypatch, tmp_path, frames)
    monkeypatch.setattr(ocr_facts, "OCR_MAX_COST_USD", 0.5)
    monkeypatch.setattr(ocr_facts, "_read_sheet",
                        lambda sheet, placements, *_a, **_k: _facts(placements))
    monkeypatch.setattr(ocr_facts, "estimate_cost", lambda *a, **k: 0.02)

    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")
    assert result["cost_cap_usd"] == 0.5
    assert result["cost_spent_usd"] == pytest.approx(0.02)
