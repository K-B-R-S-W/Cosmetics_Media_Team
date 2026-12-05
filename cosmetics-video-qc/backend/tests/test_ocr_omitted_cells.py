from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from preprocessor import ocr_facts
from preprocessor.ocr_facts import OcrCallTimeout, OcrInvalidShape


def _textured_still(path: Path, seed: int) -> dict:
    rng = np.random.default_rng(seed)
    arr = rng.integers(0, 255, size=(64, 64, 3), dtype=np.uint8)
    Image.fromarray(arr, mode="RGB").save(path)
    return {"path": str(path), "timestamp_sec": float(seed), "span_sec": 1.0}


def _black_still(path: Path, ts: float) -> dict:
    Image.new("RGB", (64, 64), (0, 0, 0)).save(path)
    return {"path": str(path), "timestamp_sec": ts, "span_sec": 1.0}


def _wire(monkeypatch, frames: list[dict]) -> None:
    monkeypatch.setattr(ocr_facts, "probe_media", lambda _p: {"width": 64, "height": 64, "duration": 10.0})
    monkeypatch.setattr(
        ocr_facts, "extract_stills",
        lambda *_a, **_k: [(float(f["timestamp_sec"]), Path(f["path"])) for f in frames],
    )
    monkeypatch.setattr(
        ocr_facts, "select_frames",
        lambda stills, **_k: [
            {"path": str(p), "timestamp_sec": t, "span_sec": 1.0} for t, p in stills
        ],
    )
    monkeypatch.setattr(ocr_facts, "load_prompt", lambda: "prompt")


def _video(tmp_path: Path) -> Path:
    path = tmp_path / "clip.mp4"
    path.write_bytes(b"fake-video")
    return path


def _cell_with_text(frame_idx: int) -> dict:
    return {
        "texts": [{
            "raw_text": f"text {frame_idx}",
            "box_2d": (0.1, 0.1, 0.2, 0.3),
            "language": "en",
            "legibility": "clear",
            "clipped_by_edge": False,
            "text_kind": "overlay",
        }],
        "watermarks": [],
    }


@pytest.mark.parametrize("parallel", [1, 3])
def test_omitted_black_cell_is_recorded_blank_with_zero_extra_calls(monkeypatch, tmp_path, parallel):
    frames = [
        _textured_still(tmp_path / "f0.jpg", 0),
        _textured_still(tmp_path / "f1.jpg", 1),
        _black_still(tmp_path / "f2.jpg", 2.0),
        _textured_still(tmp_path / "f3.jpg", 3),
    ]
    _wire(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", parallel)

    calls: list[list[int]] = []

    def fake_sheet(sheet, placements, *_a, **_k):
        calls.append([p["frame_index"] for p in placements])
        return {
            p["cell_index"]: _cell_with_text(p["frame_index"])
            for p in placements
            if p["cell_index"] != 3
        }

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")

    assert len(calls) == 1
    assert result["status"] == "measured"
    assert result["partial"] is False
    assert result["frames_read"] == 4
    assert result["frames_planned"] == 4
    assert result["frames_blank"] == 1
    assert result["frames_confirmed_empty"] == 0
    assert result["frames_failed"] == []
    frame2 = next(f for f in result["frames"] if f["index"] == 2)
    assert frame2.get("blank_frame") is True


@pytest.mark.parametrize("parallel", [1, 3])
@pytest.mark.parametrize("reask_payload", [{1: {"texts": [], "watermarks": []}}, {}])
def test_omitted_non_blank_cell_reasks_once_and_confirms_empty(monkeypatch, tmp_path, parallel, reask_payload):
    frames = [_textured_still(tmp_path / f"f{i}.jpg", i) for i in range(4)]
    _wire(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", parallel)

    calls: list[list[int]] = []

    def fake_sheet(sheet, placements, *_a, **_k):
        calls.append([p["frame_index"] for p in placements])
        if len(placements) == 4:
            return {
                p["cell_index"]: _cell_with_text(p["frame_index"])
                for p in placements
                if p["cell_index"] != 3
            }
        return dict(reask_payload)

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")

    assert calls == [[0, 1, 2, 3], [2]]
    assert result["status"] == "measured"
    assert result["partial"] is False
    assert result["frames_read"] == 4
    assert result["frames_blank"] == 0
    assert result["frames_confirmed_empty"] == 1
    assert result["frames_failed"] == []
    frame2 = next(f for f in result["frames"] if f["index"] == 2)
    assert frame2.get("confirmed_empty") is True


@pytest.mark.parametrize("parallel", [1, 3])
def test_omitted_non_blank_cell_reask_error_degrades_with_timestamp(monkeypatch, tmp_path, parallel):
    frames = [_textured_still(tmp_path / f"f{i}.jpg", i) for i in range(4)]
    _wire(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", parallel)

    calls: list[list[int]] = []

    def fake_sheet(sheet, placements, *_a, **_k):
        calls.append([p["frame_index"] for p in placements])
        if len(placements) == 4:
            return {
                p["cell_index"]: _cell_with_text(p["frame_index"])
                for p in placements
                if p["cell_index"] != 3
            }
        raise OcrCallTimeout("single frame timed out")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")

    assert calls == [[0, 1, 2, 3], [2]]
    assert result["status"] == "degraded"
    assert result["frames_read"] == 3
    assert result["frames_failed"] == [{"index": 2, "timestamp_sec": 2.0}]
    warn_text = " ".join(w.get("message", "") for w in result["warnings"])
    assert "2.0 s" in warn_text


def test_reask_respects_cost_cap(monkeypatch, tmp_path):
    frames = [_textured_still(tmp_path / f"f{i}.jpg", i) for i in range(4)]
    _wire(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1)
    monkeypatch.setattr(ocr_facts, "OCR_MAX_COST_USD", 0.01)

    calls: list[list[int]] = []

    def fake_sheet(sheet, placements, prompt, model, w, h, usage, level, timing):
        calls.append([p["frame_index"] for p in placements])
        usage["input_tokens"] += 50_000
        usage["output_tokens"] += 10_000
        return {
            p["cell_index"]: _cell_with_text(p["frame_index"])
            for p in placements
            if p["cell_index"] != 3
        }

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")

    assert calls == [[0, 1, 2, 3]]
    assert result["status"] == "degraded"
    assert result["frames_read"] == 3
    assert result["frames_failed"] == [{"index": 2, "timestamp_sec": 2.0}]


def test_sheet_omitting_all_cells_still_fails(monkeypatch, tmp_path):
    frames = [_black_still(tmp_path / f"f{i}.jpg", float(i)) for i in range(4)]
    _wire(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1)
    monkeypatch.setattr(ocr_facts, "_read_sheet", lambda *_a, **_k: {})

    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")
    assert result["status"] == "unavailable"
    assert result["frames"] == []
    assert len(result["frames_failed"]) == 4


def test_reask_invalid_shape_still_fails_closed(monkeypatch, tmp_path):
    frames = [_textured_still(tmp_path / f"f{i}.jpg", i) for i in range(4)]
    _wire(monkeypatch, frames)
    monkeypatch.setattr(ocr_facts, "OCR_PARALLEL", 1)

    def fake_sheet(sheet, placements, *_a, **_k):
        if len(placements) == 4:
            return {
                p["cell_index"]: _cell_with_text(p["frame_index"])
                for p in placements
                if p["cell_index"] != 3
            }
        raise OcrInvalidShape("malformed single-frame response")

    monkeypatch.setattr(ocr_facts, "_read_sheet", fake_sheet)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "unavailable"
    assert any(w.get("warning_type") == ocr_facts.INVALID_SHAPE_WARNING for w in result["warnings"])
