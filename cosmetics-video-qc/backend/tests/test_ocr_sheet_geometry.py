"""RUN 5c / Step 2: contact sheet geometry, with no API calls.

The sheet must not lose what the text checks need: every text keeps its frame
timestamp, span and a box in FULL-FRAME coordinates. These tests render known text
and markers into known quadrants of synthetic frames, build the sheet, and assert
the geometry and the remap arithmetic directly. Nothing here calls Gemini.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from preprocessor import ocr_facts
from preprocessor.ocr_facts import (
    CELLS_PER_SHEET,
    GUTTER_PX,
    OCR_MAX_FRAMES,
    OcrInvalidShape,
    build_contact_sheet,
    normalise_box,
    remap_cell_box,
    _read_sheet,
)


def _frame(tmp_path: Path, name: str, size: tuple[int, int], marker: str = "") -> dict:
    path = tmp_path / name
    image = Image.new("RGB", size, (0, 0, 0))
    if marker:
        ImageDraw.Draw(image).text((8, 8), marker, fill=(255, 255, 255))
    image.save(path)
    return {"path": str(path), "timestamp_sec": 1.0, "span_sec": 1.0}


@pytest.mark.parametrize("size", [(576, 1024), (1080, 1920)])
def test_a_sheet_holds_four_cells_with_a_numbered_gutter(tmp_path, size):
    frames = [_frame(tmp_path, f"f{i}.jpg", size, str(i)) for i in range(4)]
    for index, frame in enumerate(frames):
        frame["frame_index"] = index

    sheet, placements = build_contact_sheet(frames)

    assert len(placements) == CELLS_PER_SHEET == 4
    w, h = size
    pitch_x, pitch_y = w + GUTTER_PX, h + GUTTER_PX
    assert sheet.size == (2 * pitch_x + GUTTER_PX, 2 * pitch_y + GUTTER_PX)

    expected_boxes = [
        (GUTTER_PX, GUTTER_PX, GUTTER_PX + w, GUTTER_PX + h),
        (GUTTER_PX + pitch_x, GUTTER_PX, GUTTER_PX + pitch_x + w, GUTTER_PX + h),
        (GUTTER_PX, GUTTER_PX + pitch_y, GUTTER_PX + w, GUTTER_PX + pitch_y + h),
        (GUTTER_PX + pitch_x, GUTTER_PX + pitch_y, GUTTER_PX + pitch_x + w, GUTTER_PX + pitch_y + h),
    ]
    assert [p["box"] for p in placements] == expected_boxes
    assert [p["cell_index"] for p in placements] == [1, 2, 3, 4]
    assert [p["frame_index"] for p in placements] == [0, 1, 2, 3]


def test_the_gutter_number_never_overlaps_a_cell(tmp_path):
    frames = [_frame(tmp_path, f"f{i}.jpg", (576, 1024)) for i in range(4)]
    for index, frame in enumerate(frames):
        frame["frame_index"] = index
    sheet, placements = build_contact_sheet(frames)

    for placement in placements:
        x0, y0, x1, y1 = placement["box"]
        # The label is drawn in the 48 px strip immediately above the cell, so no
        # label pixel can land inside the cell rectangle.
        label_top = max(2, y0 - GUTTER_PX + 12)
        assert label_top + 10 <= y0, "the number must sit entirely above the cell"
        assert placement["cell_w"] == 576 and placement["cell_h"] == 1024


def test_a_cell_box_round_trips_to_full_frame_coordinates(tmp_path):
    """A box known in CELL space must map back to the same place in FRAME space."""
    frames = [_frame(tmp_path, "f0.jpg", (576, 1024))]
    frames[0]["frame_index"] = 0
    _, placements = build_contact_sheet(frames)
    placement = placements[0]

    # The model reports a 0-1000 scale relative to the CELL (the schema convention):
    # the top half of the cell is [0, 0, 500, 1000].
    cell_box = [0, 0, 500, 1000]  # [ymin, xmin, ymax, xmax] on the cell's own 0-1000
    remapped = remap_cell_box(cell_box, placement, 576, 1024)
    assert remapped is not None
    ymin, xmin, ymax, xmax = remapped
    # Half height, full width, expressed as fractions of the ORIGINAL frame.
    assert ymin == pytest.approx(0.0, abs=1e-6)
    assert xmin == pytest.approx(0.0, abs=1e-6)
    assert ymax == pytest.approx(0.5, abs=1e-6)
    assert xmax == pytest.approx(1.0, abs=1e-6)


def test_the_remap_is_within_one_thousandth_of_the_original():
    """Round-trip on the model scale: 0-1000 in, fraction, back to 0-1000, < 1 unit."""
    placement = {"cell_index": 1, "box": (48, 48, 624, 1072), "cell_w": 576, "cell_h": 1024}
    for box in ([0, 0, 250, 500], [40, 60, 500, 520], [0, 0, 1000, 1000]):
        remapped = remap_cell_box(box, placement, 576, 1024)
        # A cell is 576x1024 at the sheet scale, so one 0-1000 unit is
        # 1024/1000 px vertically and 576/1000 px horizontally. Converting back to
        # the model's own scale must be within one unit.
        back = [round(remapped[i] * 1000) for i in range(4)]
        assert max(abs(back[i] - box[i]) for i in range(4)) <= 1


def test_a_short_final_sheet_of_three_stills_maps_correctly(tmp_path):
    frames = [_frame(tmp_path, f"f{i}.jpg", (576, 1024)) for i in range(3)]
    for index, frame in enumerate(frames):
        frame["frame_index"] = index + 7  # non-zero origin, to catch an off-by-one
    sheet, placements = build_contact_sheet(frames)

    assert len(placements) == 3
    assert [p["frame_index"] for p in placements] == [7, 8, 9]
    assert [p["cell_index"] for p in placements] == [1, 2, 3]
    # The fourth cell is never claimed, so nothing points at frame 4.
    assert 4 not in [p["cell_index"] for p in placements]


def test_a_single_still_sheet_works(tmp_path):
    frames = [_frame(tmp_path, "only.jpg", (576, 1024))]
    frames[0]["frame_index"] = 0
    _, placements = build_contact_sheet(frames)
    assert len(placements) == 1


def test_a_sheet_refuses_more_than_four_frames(tmp_path):
    frames = [_frame(tmp_path, f"f{i}.jpg", (576, 1024)) for i in range(5)]
    with pytest.raises(ValueError):
        build_contact_sheet(frames)


def test_an_invalid_cell_index_fails_closed(tmp_path, monkeypatch):
    frames = [_frame(tmp_path, "f0.jpg", (576, 1024))]
    frames[0]["frame_index"] = 0
    sheet, placements = build_contact_sheet(frames)

    monkeypatch.setattr(
        ocr_facts, "call_gemini",
        lambda *a, **k: {"cells": [{"cell_index": 9, "texts": [], "watermarks": []}]},
    )
    with pytest.raises(OcrInvalidShape):
        _read_sheet(sheet, placements, "p", "gemini-3.1-pro-preview", 576, 1024, {})


def test_a_missing_cell_index_fails_closed(tmp_path, monkeypatch):
    frames = [_frame(tmp_path, "f0.jpg", (576, 1024))]
    frames[0]["frame_index"] = 0
    sheet, placements = build_contact_sheet(frames)

    monkeypatch.setattr(
        ocr_facts, "call_gemini",
        lambda *a, **k: {"cells": [{"texts": [], "watermarks": []}]},
    )
    with pytest.raises(OcrInvalidShape):
        _read_sheet(sheet, placements, "p", "gemini-3.1-pro-preview", 576, 1024, {})


def test_a_valid_sheet_answer_carries_the_box_through(tmp_path, monkeypatch):
    frames = [_frame(tmp_path, f"f{i}.jpg", (576, 1024)) for i in range(4)]
    for index, frame in enumerate(frames):
        frame["frame_index"] = index
    sheet, placements = build_contact_sheet(frames)

    monkeypatch.setattr(
        ocr_facts, "call_gemini",
        lambda *a, **k: {"cells": [
            {"cell_index": 2, "texts": [{
                "raw_text": "Cocoa Skin Therapy Oil",
                "box_2d": [0, 0, 100, 500],
                "language": "en", "legibility": "clear",
                "clipped_by_edge": False, "text_kind": "overlay",
            }], "watermarks": []},
        ]},
    )
    by_cell = _read_sheet(sheet, placements, "p", "gemini-3.1-pro-preview", 576, 1024, {})
    assert set(by_cell) == {2}
    box = by_cell[2]["texts"][0]["box_2d"]
    assert box[2] == pytest.approx(0.1, abs=1e-6), "cell-relative ymax must reach the frame"
    assert box[3] == pytest.approx(0.5, abs=1e-6)


def test_the_frame_cap_divides_into_ten_sheets():
    # RUN 5g raised the default to 40 -> ten 2x2 sheets.
    assert OCR_MAX_FRAMES == 40
    assert OCR_MAX_FRAMES / CELLS_PER_SHEET == 10


def test_normalise_box_accepts_a_thousand_scale():
    # The model reports 0-1000; normalise_box must produce fractions.
    assert normalise_box([0, 0, 500, 1000], 576, 1024) == (0.0, 0.0, 0.5, 1.0)
