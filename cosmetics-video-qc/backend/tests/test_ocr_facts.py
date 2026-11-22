"""P5 TEXT Part 2 STEP 4 — the OCR sensor (mocked Gemini, no live calls).

Covers: frame de-duplication and spans, box/scale edge logic, the structured call,
and fail-closed behaviour for a malformed answer or a missing file.
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest
from PIL import Image

from preprocessor import ocr_facts


def _frame(path: Path, value: int) -> Path:
    """One solid gray JPEG (the de-duplication only looks at the picture)."""
    Image.new("RGB", (108, 192), (value, value, value)).save(path, "JPEG")
    return path


def _stills(tmp_path: Path, values: list[int]) -> list[tuple[float, Path]]:
    return [
        (round(index / ocr_facts.STILLS_PER_SECOND, 3),
         _frame(tmp_path / f"s{index}.jpg", value))
        for index, value in enumerate(values)
    ]


def _stub_video(tmp_path: Path) -> Path:
    """A placeholder file: the stills and the calls are mocked, the guard is real."""
    path = tmp_path / "video.mp4"
    path.write_bytes(b"stub")
    return path


# --------------------------------------------------------------------------- #
# frames, de-duplication and spans
# --------------------------------------------------------------------------- #
def test_identical_stills_are_dropped_and_the_span_covers_them(tmp_path):
    stills = _stills(tmp_path, [10, 10, 10, 10, 10, 10])  # 0.0 .. 2.5 s, no change

    kept = ocr_facts.select_frames(stills, duration=3.0)

    # One kept frame at 0.0 s, then the 2 s "waited" rule keeps the frame at 2.0 s.
    assert [frame["timestamp_sec"] for frame in kept] == [0.0, 2.0]
    assert kept[0]["span_sec"] == 2.0
    assert kept[1]["span_sec"] == 1.0  # 3.0 s duration - 2.0 s


def test_a_changed_picture_is_kept_with_a_short_span(tmp_path):
    stills = _stills(tmp_path, [10, 10, 200, 200])

    kept = ocr_facts.select_frames(stills, duration=2.0)

    assert [frame["timestamp_sec"] for frame in kept] == [0.0, 1.0]
    assert kept[0]["span_sec"] == 1.0
    assert kept[1]["span_sec"] == 1.0


def test_the_frame_cap_is_never_exceeded(tmp_path):
    stills = _stills(tmp_path, list(range(0, 200, 10)) * 2)

    kept = ocr_facts.select_frames(stills, duration=20.0, max_frames=3)

    assert len(kept) == 3


# --------------------------------------------------------------------------- #
# box edge logic
# --------------------------------------------------------------------------- #
def test_box_scales_are_normalised():
    assert ocr_facts.normalise_box([100, 200, 300, 400], 576, 1024) == (0.1, 0.2, 0.3, 0.4)
    assert ocr_facts.normalise_box([0.1, 0.2, 0.3, 0.4], 576, 1024) == (0.1, 0.2, 0.3, 0.4)
    assert ocr_facts.normalise_box([0, 0, 512, 576], 576, 1024) == (0.0, 0.0, 0.512, 0.576)


def test_a_reversed_or_impossible_box_is_sorted_and_clamped():
    assert ocr_facts.normalise_box([300, 400, 100, 200], 576, 1024) == (0.1, 0.2, 0.3, 0.4)
    assert ocr_facts.normalise_box([0, 0, 5000, 5000], 576, 1024) == (0.0, 0.0, 1.0, 1.0)


@pytest.mark.parametrize("box", [None, [], [1, 2, 3], "nope", [1, 2, 3, "x"],
                                 [1, 2, 3, float("nan")]])
def test_an_unusable_box_is_rejected(box):
    assert ocr_facts.normalise_box(box, 576, 1024) is None



# --------------------------------------------------------------------------- #
# payload validation (fail closed)
# --------------------------------------------------------------------------- #
def _sheet_payload(cells=(1,)) -> dict:
    """A RUN 5c sheet answer: one group per occupied cell."""
    return {
        "cells": [
            {
                "cell_index": index,
                "texts": [{
                    "raw_text": "Garnnier",
                    "box_2d": [100, 200, 300, 400],
                    "language": "en",
                    "legibility": "clear",
                    "clipped_by_edge": False,
                    "text_kind": "overlay",
                }],
                "watermarks": [],
            }
            for index in cells
        ]
    }


def _payload(**overrides) -> dict:
    payload = {
        "texts": [{
            "raw_text": "Garnnier",
            "box_2d": [100, 200, 300, 400],
            "language": "en",
            "legibility": "clear",
            "clipped_by_edge": False,
            "text_kind": "overlay",
        }],
        "watermarks": [],
    }
    payload.update(overrides)
    return payload


def test_a_good_payload_keeps_the_raw_text_character_for_character():
    texts, marks = ocr_facts.validate_payload(_payload(), width=576, height=1024)

    assert texts[0]["raw_text"] == "Garnnier"
    assert texts[0]["box_2d"] == (0.1, 0.2, 0.3, 0.4)
    assert texts[0]["language"] == "en"
    assert texts[0]["text_kind"] == "overlay"
    assert marks == []


@pytest.mark.parametrize(("given", "expected"), [
    ("overlay", "overlay"),
    ("scene", "scene"),
    ("SCENE", "scene"),
    ("", "scene"),
    ("nonsense", "scene"),
    (None, "scene"),
])
def test_an_unknown_text_kind_falls_back_to_scene(given, expected):
    payload = _payload()
    if given is None:
        payload["texts"][0].pop("text_kind")
    else:
        payload["texts"][0]["text_kind"] = given

    texts, _ = ocr_facts.validate_payload(payload, width=576, height=1024)

    assert texts[0]["text_kind"] == expected


@pytest.mark.parametrize("payload", [
    None,
    {},
    {"texts": "nope", "watermarks": []},
    {"texts": [], "watermarks": "nope"},
    {"texts": [{"raw_text": "", "box_2d": [1, 2, 3, 4], "language": "en",
                "legibility": "clear", "clipped_by_edge": False}], "watermarks": []},
    {"texts": [{"raw_text": "x", "box_2d": [1, 2, 3], "language": "en",
                "legibility": "clear", "clipped_by_edge": False}], "watermarks": []},
    {"texts": [{"raw_text": "x", "box_2d": [1, 2, 3, 4], "language": "en",
                "legibility": "clear", "clipped_by_edge": "yes"}], "watermarks": []},
    {"texts": [], "watermarks": [{"name": "", "box_2d": [1, 2, 3, 4]}]},
])
def test_a_malformed_answer_raises_and_nothing_is_repaired(payload):
    with pytest.raises(ocr_facts.OcrInvalidShape):
        ocr_facts.validate_payload(payload, width=576, height=1024)


def test_an_unknown_language_or_legibility_falls_back_to_a_neutral_value():
    payload = _payload()
    payload["texts"][0]["language"] = "klingon"
    payload["texts"][0]["legibility"] = "perfect"

    texts, _ = ocr_facts.validate_payload(payload, width=576, height=1024)

    assert texts[0]["language"] == "other"
    assert texts[0]["legibility"] == "partial"


# --------------------------------------------------------------------------- #
# the call and the fail-closed paths
# --------------------------------------------------------------------------- #
def test_the_prompt_and_the_schema_are_the_ones_sent(tmp_path):
    stills = _stills(tmp_path, [10, 200])
    frame = {"timestamp_sec": 0.0, "path": str(stills[0][1]), "span_sec": 1.0}
    usage = {"input_tokens": 0, "output_tokens": 0}

    with patch("preprocessor.ocr_facts.call_gemini", return_value=_payload()) as call:
        facts = ocr_facts._read_frame(frame, 0, "PROMPT", "gemini-test", 576, 1024, usage)

    kwargs = call.call_args.kwargs
    assert kwargs["stage"] == "ocr"
    assert kwargs["response_schema"] is ocr_facts.OCR_SCHEMA
    assert kwargs["model_name"] == "gemini-test"
    assert kwargs["usage_out"] is usage
    assert facts["texts"][0]["timestamp_sec"] == 0.0
    assert facts["texts"][0]["span_sec"] == 1.0


def test_a_missing_video_fails_closed_without_any_call():
    with patch("preprocessor.ocr_facts.call_gemini") as call:
        result = ocr_facts.extract_ocr_facts("no-such-file.mp4")

    call.assert_not_called()
    assert result["status"] == "unavailable"
    assert [warning["warning_type"] for warning in result["warnings"]] == [
        ocr_facts.FAILURE_WARNING
    ]
    assert result["texts"] == []



def test_a_malformed_answer_degrades_the_ocr_facts_only(tmp_path):
    stills = _stills(tmp_path, [10, 200])

    with patch("preprocessor.ocr_facts.probe_media",
               return_value={"width": 576, "height": 1024, "duration": 2.0}), \
         patch("preprocessor.ocr_facts.extract_stills", return_value=stills), \
         patch("preprocessor.ocr_facts.call_gemini", return_value={"texts": "nope"}):
        result = ocr_facts.extract_ocr_facts(_stub_video(tmp_path))

    assert result["status"] == "unavailable"
    assert result["texts"] == [] and result["watermarks"] == []
    assert [warning["warning_type"] for warning in result["warnings"]] == [
        ocr_facts.INVALID_SHAPE_WARNING
    ]


def test_a_gemini_error_fails_closed_with_the_failure_warning(tmp_path):
    stills = _stills(tmp_path, [10, 200])

    with patch("preprocessor.ocr_facts.probe_media",
               return_value={"width": 576, "height": 1024, "duration": 2.0}), \
         patch("preprocessor.ocr_facts.extract_stills", return_value=stills), \
         patch("preprocessor.ocr_facts.call_gemini", side_effect=RuntimeError("boom")):
        result = ocr_facts.extract_ocr_facts(_stub_video(tmp_path))

    assert result["status"] == "unavailable"
    assert [warning["warning_type"] for warning in result["warnings"]] == [
        ocr_facts.FAILURE_WARNING
    ]
    assert "RuntimeError" in result["warnings"][0]["message"]


def test_a_measured_run_records_model_prompt_version_seconds_and_cost(tmp_path):
    stills = _stills(tmp_path, [10, 200])

    with patch("preprocessor.ocr_facts.probe_media",
               return_value={"width": 576, "height": 1024, "duration": 2.0}), \
         patch("preprocessor.ocr_facts.extract_stills", return_value=stills), \
         patch("preprocessor.ocr_facts.call_gemini", return_value=_sheet_payload((1, 2))):
        result = ocr_facts.extract_ocr_facts(_stub_video(tmp_path),
                                             model="gemini-3.8-flash")

    assert result["status"] == "measured"
    assert result["model"] == "gemini-3.8-flash"
    assert result["prompt_version"] == ocr_facts.prompt_version(ocr_facts.load_prompt())
    assert result["seconds"] >= 0
    assert len(result["frames"]) == 2
    assert result["texts"]


def test_the_background_task_joins_and_exposes_its_result(tmp_path):
    task = ocr_facts.OcrFactsTask(str(tmp_path / "missing.mp4")).start()
    task.join(timeout=30)

    assert task.result is not None
    assert task.result["status"] == "unavailable"
    assert task.seconds >= 0
    assert task.error is None


# --------------------------------------------------------------------------- #
# the optional OCR thinking level (P5 TEXT Part 2 diagnostic)
# --------------------------------------------------------------------------- #
def test_the_thinking_level_is_unset_by_default(monkeypatch):
    monkeypatch.delenv(ocr_facts.OCR_THINKING_ENV, raising=False)

    assert ocr_facts.resolve_thinking_level() is None
    assert ocr_facts.ocr_settings(8)["thinking_level"] == "unset"


def test_the_thinking_level_is_read_from_the_environment(monkeypatch):
    monkeypatch.setenv(ocr_facts.OCR_THINKING_ENV, "medium")
    assert ocr_facts.resolve_thinking_level() == "MEDIUM"
    assert ocr_facts.ocr_settings(8)["thinking_level"] == "MEDIUM"

    monkeypatch.setenv(ocr_facts.OCR_THINKING_ENV, "high")
    assert ocr_facts.resolve_thinking_level() == "HIGH"


@pytest.mark.parametrize("bad", ["LOW", "minimal", "nonsense", "1"])
def test_any_other_thinking_level_is_a_clear_error(monkeypatch, bad):
    monkeypatch.setenv(ocr_facts.OCR_THINKING_ENV, bad)

    with pytest.raises(ValueError) as error:
        ocr_facts.resolve_thinking_level()

    assert "MEDIUM" in str(error.value) and "HIGH" in str(error.value)


def test_the_level_reaches_call_gemini_only_when_it_is_set(tmp_path):
    stills = _stills(tmp_path, [10, 200])
    frame = {"timestamp_sec": 0.0, "path": str(stills[0][1]), "span_sec": 1.0}

    with patch("preprocessor.ocr_facts.call_gemini", return_value=_payload()) as call:
        ocr_facts._read_frame(frame, 0, "PROMPT", "gemini-test", 576, 1024,
                             {"input_tokens": 0}, None)
        assert call.call_args.kwargs["thinking_level"] is None

    with patch("preprocessor.ocr_facts.call_gemini", return_value=_payload()) as call:
        ocr_facts._read_frame(frame, 0, "PROMPT", "gemini-test", 576, 1024,
                             {"input_tokens": 0}, "LOW")
        assert call.call_args.kwargs["thinking_level"] == "LOW"



def test_the_prompt_forbids_autocorrection_and_completion():
    prompt = ocr_facts.load_prompt().lower()

    assert "exactly character for character" in prompt
    assert "never autocorrect" in prompt
    assert "never complete a partially visible word" in prompt
    assert "never infer characters" in prompt
    assert "empty lists" in prompt
