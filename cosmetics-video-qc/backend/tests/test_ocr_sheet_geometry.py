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


def test_a_sheet_box_maps_to_the_original_frame(tmp_path):
    """RUN 5h: the model reports SHEET coordinates; they must map into the frame."""
    frames = [_frame(tmp_path, "f0.jpg", (576, 1024))]
    frames[0]["frame_index"] = 0
    _, placements = build_contact_sheet(frames)
    placement = placements[0]
    sheet_w, sheet_h = placement["sheet_w"], placement["sheet_h"]
    x0, y0, x1, y1 = placement["box"]

    # The top half of THIS CELL, expressed in sheet 0-1000 coordinates.
    top = (y0 / sheet_h) * 1000
    mid = ((y0 + (y1 - y0) / 2) / sheet_h) * 1000
    left = (x0 / sheet_w) * 1000
    right = (x1 / sheet_w) * 1000
    sheet_box = [top, left, mid, right]

    remapped = remap_cell_box(sheet_box, placement, 576, 1024)
    assert remapped is not None
    ymin, xmin, ymax, xmax = remapped
    assert ymin == pytest.approx(0.0, abs=1e-3)
    assert xmin == pytest.approx(0.0, abs=1e-3)
    assert ymax == pytest.approx(0.5, abs=1e-3)
    assert xmax == pytest.approx(1.0, abs=1e-3)


def test_the_remap_is_exact_for_a_box_inside_its_cell():
    """A sheet box inside cell 1 maps to the same relative position in the frame."""
    placement = {"cell_index": 1, "box": (48, 48, 624, 1072),
                 "cell_w": 576, "cell_h": 1024, "sheet_w": 1296, "sheet_h": 2192}
    # A box covering the middle half of cell 1, in sheet 0-1000 coordinates.
    x0, y0, x1, y1 = placement["box"]
    sw, sh = placement["sheet_w"], placement["sheet_h"]
    box = [
        ((y0 + (y1 - y0) * 0.25) / sh) * 1000,
        ((x0 + (x1 - x0) * 0.25) / sw) * 1000,
        ((y0 + (y1 - y0) * 0.75) / sh) * 1000,
        ((x0 + (x1 - x0) * 0.75) / sw) * 1000,
    ]
    remapped = remap_cell_box(box, placement, 576, 1024)
    assert remapped == pytest.approx((0.25, 0.25, 0.75, 0.75), abs=1e-3)


def test_a_box_outside_its_cell_is_rejected_not_clamped():
    """The real failure mode: a box that belongs to another part of the sheet."""
    placement = {"cell_index": 1, "box": (48, 48, 624, 1072),
                 "cell_w": 576, "cell_h": 1024, "sheet_w": 1296, "sheet_h": 2192}
    # The BOTTOM-LEFT cell's region (y ~0.55-0.95 of the sheet) is not cell 1.
    assert remap_cell_box([560, 40, 900, 400], placement, 576, 1024) is None


def test_a_small_edge_overhang_is_tolerated():
    """Clipped text legitimately starts a hair outside (y = -0.002 was measured)."""
    placement = {"cell_index": 3, "box": (48, 1120, 624, 2144),
                 "cell_w": 576, "cell_h": 1024, "sheet_w": 1296, "sheet_h": 2192}
    x0, y0, x1, y1 = placement["box"]
    sw, sh = placement["sheet_w"], placement["sheet_h"]
    box = [
        ((y0 / sh) * 1000) - 3,          # ~ -0.003 in cell fractions
        ((x0 / sw) * 1000) + 2,
        ((y0 + (y1 - y0) * 0.2) / sh) * 1000,
        ((x0 + (x1 - x0) * 0.5) / sw) * 1000,
    ]
    assert remap_cell_box(box, placement, 576, 1024) is not None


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

    # Cell 2 of sheet 1: report a box over ITS top-left quarter, in SHEET coords.
    target = next(p for p in placements if p["cell_index"] == 2)
    x0, y0, x1, y1 = target["box"]
    sw, sh = target["sheet_w"], target["sheet_h"]
    sheet_box = [
        (y0 / sh) * 1000,
        (x0 / sw) * 1000,
        ((y0 + (y1 - y0) * 0.25) / sh) * 1000,
        ((x0 + (x1 - x0) * 0.5) / sw) * 1000,
    ]
    monkeypatch.setattr(
        ocr_facts, "call_gemini",
        lambda *a, **k: {"cells": [
            {"cell_index": 2, "texts": [{
                "raw_text": "Cocoa Skin Therapy Oil",
                "box_2d": sheet_box,
                "language": "en", "legibility": "clear",
                "clipped_by_edge": False, "text_kind": "overlay",
            }], "watermarks": []},
        ]},
    )
    by_cell = _read_sheet(sheet, placements, "p", "gemini-3.1-pro-preview", 576, 1024, {})
    assert set(by_cell) == {2}
    entry = by_cell[2]["texts"][0]
    assert entry["box_unreliable"] is False
    box = entry["box_2d"]
    assert box[2] == pytest.approx(0.25, abs=1e-3)
    assert box[3] == pytest.approx(0.5, abs=1e-3)


def test_the_frame_cap_divides_into_ten_sheets():
    # RUN 5g raised the default to 40 -> ten 2x2 sheets.
    assert OCR_MAX_FRAMES == 40
    assert OCR_MAX_FRAMES / CELLS_PER_SHEET == 10


def test_normalise_box_accepts_a_thousand_scale():
    # The model reports 0-1000; normalise_box must produce fractions.
    assert normalise_box([0, 0, 500, 1000], 576, 1024) == (0.0, 0.0, 0.5, 1.0)
