"""RUN 5i: edge contact is derived from the box, and the 104 rejections are real.

The 104 rejected boxes in the Run 5h data are NOT edge text: every one overflows its
cell HORIZONTALLY by more than 5% (median 92%), never vertically, and none overlaps a
neighbour cell. They are a coordinate-convention problem, not clipping.

This module pins the parts that are correct and safe:
* a box that overhangs its cell by up to the tolerance is accepted and clamped, and
  that clamping is what makes it honest edge contact;
* anything past the tolerance still fails closed;
* edge contact comes from the final frame-fraction box, never the model's flag;
* only overlay text with edge contact can reach text_cutoff, and scene text cannot.
"""

from __future__ import annotations

import pytest

from preprocessor.ocr_facts import (
    BOX_CELL_TOLERANCE,
    EDGE_CONTACT_FRACTION,
    edge_contact,
    remap_cell_box,
)

PLACEMENT = {
    "cell_index": 1,
    "box": (48, 48, 624, 1072),
    "cell_w": 576,
    "cell_h": 1024,
    "sheet_w": 1296,
    "sheet_h": 2192,
}


def _sheet_box_from_cell(cell_box, placement=PLACEMENT):
    """Build a sheet-0-1000 box for a desired CELL-fraction box."""
    sw, sh = placement["sheet_w"], placement["sheet_h"]
    x0, y0, x1, y1 = placement["box"]
    cw, ch = (x1 - x0) / sw, (y1 - y0) / sh
    left, top = x0 / sw, y0 / sh
    ymin, xmin, ymax, xmax = cell_box
    return [
        (top + ymin * ch) * 1000,
        (left + xmin * cw) * 1000,
        (top + ymax * ch) * 1000,
        (left + xmax * cw) * 1000,
    ]


# --------------------------------------------------------------------------- #
# tolerance boundary
# --------------------------------------------------------------------------- #
def test_a_box_just_outside_the_cell_is_clamped_not_rejected():
    """The tolerance exists so a real edge-touching line is not thrown away."""
    over = BOX_CELL_TOLERANCE * 0.5
    box = _sheet_box_from_cell([-over, 0.1, 0.2, 0.6])
    out = remap_cell_box(box, PLACEMENT, 576, 1024)
    assert out is not None
    assert out[0] == pytest.approx(0.0, abs=1e-6), "clamped to the cell top"


def test_a_box_far_outside_the_cell_still_fails_closed():
    """The 104 real rejections are this case: >5% horizontal overflow."""
    box = _sheet_box_from_cell([0.1, -0.60, 0.2, 0.84])
    assert remap_cell_box(box, PLACEMENT, 576, 1024) is None


def test_the_real_overflow_median_is_well_past_the_tolerance():
    """The measured median overflow was 0.92, i.e. ~46x the tolerance."""
    assert 0.92 > BOX_CELL_TOLERANCE * 10


# --------------------------------------------------------------------------- #
# edge contact derived from the box
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("box", [
    (0.0, 0.2, 0.3, 0.8),
    (0.2, 0.0, 0.8, 0.3),
    (0.7, 0.2, 1.0, 0.8),
    (0.2, 0.7, 0.8, 1.0),
])
def test_a_box_touching_any_edge_has_edge_contact(box):
    assert edge_contact(box) is True


def test_a_box_well_inside_has_no_edge_contact():
    assert edge_contact((0.3, 0.3, 0.6, 0.7)) is False


def test_the_contact_threshold_is_the_documented_one():
    assert EDGE_CONTACT_FRACTION == 0.015
    assert edge_contact((0.0, 0.2, 0.3, 0.8)) is True
    assert edge_contact((0.02, 0.2, 0.3, 0.8)) is False


def test_a_malformed_box_has_no_edge_contact():
    assert edge_contact(None) is False
    assert edge_contact([0.1, 0.2]) is False


# --------------------------------------------------------------------------- #
# only overlay text can reach text_cutoff
# --------------------------------------------------------------------------- #
def test_scene_text_with_edge_contact_is_not_an_observation():
    """A sign touching the frame edge must never create a finding."""
    from preprocessor.qc_checks import _observations

    facts = {"texts": [{
        "raw_text": "SHOP SIGN",
        "box_2d": (0.0, 0.2, 0.3, 0.8),
        "edge_contact": True,
        "text_kind": "scene",
        "timestamp_sec": 1.0, "span_sec": 1.0, "frame_index": 0,
    }]}
    assert _observations(facts, "texts") == []


def test_overlay_text_with_edge_contact_becomes_an_observation():
    from preprocessor.qc_checks import _observations

    facts = {"texts": [{
        "raw_text": "COSMETICS.LK SALE",
        "box_2d": (0.30, 0.02, 0.40, 1.0),
        "edge_contact": True,
        "text_kind": "overlay",
        "timestamp_sec": 1.0, "span_sec": 1.0, "frame_index": 0,
    }]}
    found = _observations(facts, "texts")
    assert len(found) == 1
    assert found[0]["clipped_by_edge"] is True


def test_the_derived_contact_overrides_a_false_model_flag():
    """The model reported clipped_by_edge=false on every saved observation."""
    from preprocessor.qc_checks import _observations

    facts = {"texts": [{
        "raw_text": "COSMETICS.LK SALE",
        "box_2d": (0.30, 0.02, 0.40, 1.0),
        "clipped_by_edge": False,      # the model's (untrusted) flag
        "edge_contact": True,          # derived from the box
        "text_kind": "overlay",
        "timestamp_sec": 1.0, "span_sec": 1.0, "frame_index": 0,
    }]}
    found = _observations(facts, "texts")
    assert found[0]["clipped_by_edge"] is True


def test_an_unreliable_box_never_becomes_an_observation():
    from preprocessor.qc_checks import _observations

    facts = {"texts": [{
        "raw_text": "x", "box_2d": None, "box_unreliable": True,
        "edge_contact": False, "text_kind": "overlay",
        "timestamp_sec": 1.0, "span_sec": 1.0, "frame_index": 0,
    }]}
    assert _observations(facts, "texts") == []
