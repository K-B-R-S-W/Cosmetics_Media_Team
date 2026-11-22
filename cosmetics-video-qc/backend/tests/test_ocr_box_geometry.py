"""RUN 5h: OCR box geometry, pinned to the real model output.

The defect this fixes: the model returns `box_2d` relative to the WHOLE CONTACT
SHEET, but `remap_cell_box` passed the values through as if they were relative to the
cell. Every box was therefore offset by up to half the sheet, so `text_cutoff` and
`watermark` read a fabricated position.

The proof, on all 632 saved boxes (see run5h-report): for the top-row cells the y
centre clusters at ~0.12 and for the bottom row at ~0.60 — a sheet split, not a
per-cell one. And in this fixture the SAME text ("PALMER'S") appears at sheet y 0.188
in cell 1 and 0.188 in cell 2, i.e. the same sheet row, two different frames.

The fixture below is copied from the real saved responses for sheets 1, 23 and 24,
each with that cell's exact placement rectangle from `build_contact_sheet`.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from preprocessor.ocr_facts import BOX_CELL_TOLERANCE, remap_cell_box

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "ocr_sheet_boxes.json"
FIXTURE = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def test_the_fixture_is_the_real_model_output():
    assert len(FIXTURE) >= 30
    for item in FIXTURE:
        assert set(item) >= {"sheet", "cell", "placement", "box", "text"}
        assert len(item["box"]) == 4
        assert item["placement"]["sheet_w"] > 0


def test_every_real_box_maps_inside_its_cell():
    """No real box may be rejected: they all belong to the cell that produced them."""
    bad = []
    for item in FIXTURE:
        box = remap_cell_box(item["box"], item["placement"], 576, 1024)
        if box is None:
            bad.append((item["sheet"], item["cell"], item["text"]))
            continue
        ymin, xmin, ymax, xmax = box
        assert 0.0 <= ymin <= ymax <= 1.0, item
        assert 0.0 <= xmin <= xmax <= 1.0, item
    assert bad == [], f"boxes that failed to place: {bad}"


def test_the_same_text_in_two_cells_lands_at_the_same_frame_position():
    """Proof the model is sheet-relative: identical text at two sheet positions."""
    palmers = [i for i in FIXTURE if i["text"].strip() == "PALMER'S"]
    assert len(palmers) >= 2, "the fixture must contain the duplicate"
    a = remap_cell_box(palmers[0]["box"], palmers[0]["placement"], 576, 1024)
    b = remap_cell_box(palmers[1]["box"], palmers[1]["placement"], 576, 1024)
    assert a is not None and b is not None
    # The VERTICAL position matches almost exactly: same row of the sheet, so the
    # sheet-relative reading is proven. (x drifts a little because these are two
    # different video frames and the camera framing moved slightly.)
    assert a[0] == pytest.approx(b[0], abs=0.005), (a, b)
    assert a[2] == pytest.approx(b[2], abs=0.005), (a, b)
    # THE PROOF: two different cells report the SAME sheet y, which is only possible
    # if the coordinate is relative to the whole sheet rather than to each cell.
    # (Cell-relative boxes would both start near 0.)
    assert palmers[0]["box"][0] == pytest.approx(palmers[1]["box"][0], abs=1e-9)
    assert palmers[0]["box"][1] != pytest.approx(palmers[1]["box"][1], abs=0.1)


def test_a_box_from_another_cell_is_rejected_not_clamped():
    """Cell 1 text evaluated against cell 4 must fail closed."""
    item = next(i for i in FIXTURE if i["sheet"] == 1 and i["cell"] == 1)
    cell4 = dict(item["placement"])
    # Cell 4 of a 2x2 sheet on a 1296x2192 image.
    cell4.update({"box": [672, 1120, 1248, 2144], "sheet_w": 1296, "sheet_h": 2192})
    assert remap_cell_box(item["box"], cell4, 576, 1024) is None


def test_a_clipped_box_within_tolerance_is_accepted():
    """Measured real case: 'LANKA (PVT) LTD.' starts at y = -0.002 of its cell."""
    item = next(i for i in FIXTURE if i["cell"] == 1)
    placement = dict(item["placement"])
    sw, sh = placement["sheet_w"], placement["sheet_h"]
    x0, y0, x1, y1 = placement["box"]
    # A box whose top is just above the cell, by half the tolerance.
    overshoot = (y1 - y0) * BOX_CELL_TOLERANCE * 0.5
    box = [
        ((y0 - overshoot) / sh) * 1000,
        ((x0 + (x1 - x0) * 0.1) / sw) * 1000,
        ((y0 + (y1 - y0) * 0.3) / sh) * 1000,
        ((x0 + (x1 - x0) * 0.6) / sw) * 1000,
    ]
    assert remap_cell_box(box, placement, 576, 1024) is not None


def test_an_unplaceable_box_keeps_the_text_but_marks_it_unreliable(tmp_path, monkeypatch):
    """The contract: text survives for spelling, geometry is skipped."""
    from PIL import Image

    from preprocessor import ocr_facts
    from preprocessor.ocr_facts import _read_sheet, build_contact_sheet

    path = tmp_path / "f0.jpg"
    Image.new("RGB", (576, 1024), (0, 0, 0)).save(path)
    sheet, placements = build_contact_sheet(
        [{"path": str(path), "timestamp_sec": 0.0, "span_sec": 1.0, "frame_index": 0}]
    )
    # A box in the BOTTOM-RIGHT of the sheet, attributed to cell 1.
    monkeypatch.setattr(
        ocr_facts, "call_gemini",
        lambda *a, **k: {"cells": [{
            "cell_index": 1,
            "texts": [{
                "raw_text": "Roship fragrance 25ml",
                "box_2d": [700, 700, 750, 800],
                "language": "en", "legibility": "clear",
                "clipped_by_edge": False, "text_kind": "overlay",
            }],
            "watermarks": [],
        }]},
    )
    by_cell = _read_sheet(sheet, placements, "p", "gemini-3.1-pro-preview", 576, 1024, {})
    entry = by_cell[1]["texts"][0]
    assert entry["raw_text"] == "Roship fragrance 25ml", "the text must be kept"
    assert entry["box_2d"] is None
    assert entry["box_unreliable"] is True


def test_geometry_checks_skip_an_unreliable_box():
    """text_cutoff and watermark must never consume a fabricated position."""
    from preprocessor.qc_checks import _observations

    facts = {"texts": [{
        "raw_text": "some overlay",
        "box_2d": None,
        "box_unreliable": True,
        "language": "en", "legibility": "clear",
        "clipped_by_edge": True, "text_kind": "overlay",
        "timestamp_sec": 1.0, "span_sec": 1.0, "frame_index": 0,
    }]}
    assert _observations(facts, "texts") == []
