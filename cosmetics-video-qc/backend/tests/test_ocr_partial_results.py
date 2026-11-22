"""RUN 5b / Step 1: OCR keeps partial results, and the 24-frame cap applies.

Job 61f3372a made 25 successful reads, then one OcrBudgetExceeded discarded all of
them and reported frames=0 for $0.338. These tests pin the opposite behaviour:
finished frames are merged as they complete, a budget expiry ends the loop as
`degraded` with "N of M read", and the paid work is never thrown away.
"""

from __future__ import annotations

from pathlib import Path

from preprocessor import ocr_facts
from preprocessor.ocr_facts import (
    OCR_MAX_FRAMES,
    OcrCallTimeout,
    OcrInvalidShape,
    ocr_settings,
)


def _frame(tmp_path: Path, index: int) -> dict:
    path = tmp_path / f"still_{index:05d}.jpg"
    from PIL import Image

    Image.new("RGB", (64, 64), (20 + index, 20, 20)).save(path)
    return {"path": str(path), "timestamp_sec": float(index), "span_sec": 1.0}


def _wire(monkeypatch, tmp_path, frames):
    """Point the sensor at N fake frames and a fake stills extraction."""
    monkeypatch.setattr(ocr_facts, "probe_media", lambda _p: {"width": 64, "height": 64, "duration": 60})
    monkeypatch.setattr(
        ocr_facts, "extract_stills",
        lambda *_a, **_k: [(float(i), Path(f["path"])) for i, f in enumerate(frames)],
    )
    monkeypatch.setattr(
        ocr_facts, "select_frames",
        lambda stills, **_k: [
            {"path": str(p), "timestamp_sec": t, "span_sec": 1.0} for t, p in stills
        ],
    )
    monkeypatch.setattr(ocr_facts, "load_prompt", lambda: "prompt")


def _video(tmp_path):
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"not-a-real-video")
    return video


def test_the_cap_is_24_by_default():
    assert OCR_MAX_FRAMES == 24
    assert ocr_settings()["max_frames"] == 24


def test_a_budget_expiry_keeps_everything_already_read(monkeypatch, tmp_path):
    frames = [_frame(tmp_path, i) for i in range(6)]
    _wire(monkeypatch, tmp_path, frames)

    calls = {"n": 0}

    def fake_read(frame, index, prompt, model, w, h, usage, level, timing, on_call=None):
        calls["n"] += 1
        if index >= 3:
            raise ocr_facts.OcrBudgetExceeded("budget gone")
        return {"texts": [{"raw_text": f"line {index}"}], "watermarks": []}

    monkeypatch.setattr(ocr_facts, "_read_frame", fake_read)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")

    assert result["status"] == "degraded", "partial coverage is not a silent success"
    assert result["frames_read"] == 3
    assert result["frames_planned"] == 6
    assert result["partial"] is True
    assert [t["raw_text"] for t in result["texts"]] == ["line 0", "line 1", "line 2"], (
        "paid results were discarded"
    )
    assert len(result["frames"]) == 3
    messages = " ".join(w.get("message", "") for w in result["warnings"])
    assert "read 3 of 6 frames" in messages


def test_full_coverage_is_measured(monkeypatch, tmp_path):
    frames = [_frame(tmp_path, i) for i in range(3)]
    _wire(monkeypatch, tmp_path, frames)
    monkeypatch.setattr(
        ocr_facts, "_read_frame",
        lambda frame, index, *_a, **_k: {"texts": [{"raw_text": f"t{index}"}], "watermarks": []},
    )
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")
    assert result["status"] == "measured"
    assert result["frames_read"] == 3
    assert result["partial"] is False
    assert len(result["texts"]) == 3
    assert not result["warnings"]


def test_a_timeout_mid_run_also_keeps_partial_results(monkeypatch, tmp_path):
    frames = [_frame(tmp_path, i) for i in range(4)]
    _wire(monkeypatch, tmp_path, frames)

    def fake_read(frame, index, *_a, **_k):
        if index == 2:
            raise OcrCallTimeout("frame 2 stalled")
        return {"texts": [{"raw_text": f"t{index}"}], "watermarks": []}

    monkeypatch.setattr(ocr_facts, "_read_frame", fake_read)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")
    assert result["status"] == "degraded"
    assert result["frames_read"] == 2
    assert len(result["texts"]) == 2


def test_zero_reads_is_still_unavailable(monkeypatch, tmp_path):
    frames = [_frame(tmp_path, i) for i in range(2)]
    _wire(monkeypatch, tmp_path, frames)

    def always_timeout(*_a, **_k):
        raise OcrCallTimeout("stalled immediately")

    monkeypatch.setattr(ocr_facts, "_read_frame", always_timeout)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")
    assert result["status"] == "unavailable"
    assert result["frames"] == []
    assert result["warnings"], "an unavailable sensor must explain why"


def test_a_malformed_answer_still_fails_closed(monkeypatch, tmp_path):
    frames = [_frame(tmp_path, i) for i in range(3)]
    _wire(monkeypatch, tmp_path, frames)

    def bad_shape(frame, index, *_a, **_k):
        raise OcrInvalidShape("no box_2d")

    monkeypatch.setattr(ocr_facts, "_read_frame", bad_shape)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")
    assert result["status"] == "unavailable"
    assert any(w.get("warning_type") == ocr_facts.INVALID_SHAPE_WARNING for w in result["warnings"])


def test_every_text_keeps_its_timestamp_and_position(monkeypatch, tmp_path):
    """The contract text_cutoff, watermark, spelling and contact depend on."""
    frames = [_frame(tmp_path, i) for i in range(2)]
    _wire(monkeypatch, tmp_path, frames)

    def fake_read(frame, index, *_a, **_k):
        # Mirror the real _read_frame: it stamps the frame's ts/span/index on every
        # text and watermark entry so the trackers can attribute them.
        entry = {
            "raw_text": f"text{index}",
            "box_2d": (0.1, 0.2, 0.3, 0.4),
            "language": "en", "legibility": "clear",
            "clipped_by_edge": False, "text_kind": "overlay",
            "frame_index": index,
            "timestamp_sec": float(index),
            "span_sec": 1.0,
        }
        return {"texts": [entry], "watermarks": []}

    monkeypatch.setattr(ocr_facts, "_read_frame", fake_read)
    result = ocr_facts.extract_ocr_facts(_video(tmp_path), model="gemini-3.1-pro-preview")

    for entry in result["texts"]:
        assert "box_2d" in entry, "position is required by text_cutoff and watermark"
        assert "timestamp_sec" in entry, "the timestamp is required by the trackers"
        assert "frame_index" in entry
        assert "span_sec" in entry
