"""RUN 5e: select_frames must sample the clip, not truncate it.

The bug this pins: with OCR_MAX_FRAMES=24 on the real jade_roller clip (52.2 s),
de-duplication found 104 qualifying stills and the old code stopped at the 24th,
which was at 13.0 s. Everything after 13 s — including the "Don't miss out" card at
00:43 — was unreachable by construction.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from preprocessor import ocr_facts
from preprocessor.ocr_facts import _evenly_spaced, select_frames


def _stills(count: int, step: float = 0.5) -> list[tuple[float, Path]]:
    return [(round(i * step, 3), Path(f"still_{i:05d}.jpg")) for i in range(count)]


@pytest.fixture(autouse=True)
def every_still_is_different(monkeypatch):
    """Make the de-duplication see a new picture each time, so all stills qualify."""
    counter = {"n": 0}

    def fake_thumb(_path):
        counter["n"] += 1
        # Each thumbnail differs from the previous by 10, i.e. ABOVE the 2.0
        # DEDUPE_THRESHOLD, so every still qualifies as a new picture and the cap is
        # the only thing that trims the list.
        return np.full((8, 8), float(counter["n"]) * 10.0, dtype=np.float32)

    monkeypatch.setattr(ocr_facts, "_thumbnail", fake_thumb)


def test_a_long_clip_is_sampled_to_the_end_not_truncated():
    stills = _stills(104, step=0.5022)      # ~52 s
    frames = select_frames(stills, duration=52.23, max_frames=24)

    assert len(frames) == 24
    last = frames[-1]["timestamp_sec"]
    # The last kept frame must be at the end of the clip, not at a quarter of it.
    assert last >= 51.0, f"coverage stopped at {last} s"
    assert last > frames[0]["timestamp_sec"]


def test_the_gap_between_kept_frames_is_bounded():
    stills = _stills(104, step=0.5022)
    frames = select_frames(stills, duration=52.23, max_frames=24)
    timestamps = [frame["timestamp_sec"] for frame in frames]
    gaps = [b - a for a, b in zip(timestamps, timestamps[1:])]
    # 52 s over 23 intervals is ~2.3 s; allow one stride of slack.
    assert max(gaps) <= 2.6, f"largest gap {max(gaps):.2f}s"
    # This gap is the "minimum overlay duration at risk": a card shorter than the
    # stride can fall between two kept frames.
    print(f"stride at cap 24 = {max(gaps):.2f}s")


def test_the_first_and_last_are_always_included():
    stills = _stills(50, step=1.0)
    frames = select_frames(stills, duration=50.0, max_frames=7)
    assert frames[0]["timestamp_sec"] == stills[0][0]
    assert frames[-1]["timestamp_sec"] == stills[-1][0]


def test_a_cap_at_or_above_the_count_changes_nothing():
    stills = _stills(10, step=1.0)
    at_cap = select_frames(stills, duration=10.0, max_frames=10)
    above_cap = select_frames(stills, duration=10.0, max_frames=40)
    assert [f["timestamp_sec"] for f in at_cap] == [f["timestamp_sec"] for f in above_cap]
    assert [f["span_sec"] for f in at_cap] == [f["span_sec"] for f in above_cap]
    assert len(at_cap) == 10


def test_sampling_is_deterministic():
    stills = _stills(40, step=1.0)
    first = select_frames(stills, duration=40.0, max_frames=9)
    second = select_frames(stills, duration=40.0, max_frames=9)
    assert [f["timestamp_sec"] for f in first] == [f["timestamp_sec"] for f in second]


def test_a_single_still_is_returned_unchanged():
    frames = select_frames([(0.0, Path("only.jpg"))], duration=10.0, max_frames=24)
    assert len(frames) == 1
    assert frames[0]["timestamp_sec"] == 0.0


def test_an_empty_list_returns_empty():
    assert select_frames([], duration=10.0, max_frames=24) == []


def test_spans_are_recomputed_from_the_sampled_list():
    stills = _stills(104, step=0.5022)
    frames = select_frames(stills, duration=52.23, max_frames=24)
    for index, frame in enumerate(frames[:-1]):
        gap = frames[index + 1]["timestamp_sec"] - frame["timestamp_sec"]
        # span_sec is the gap, capped at MAX_SPAN_SEC (existing rule): a sampled
        # gap wider than 2 s is reported as 2 s, never more.
        assert frame["span_sec"] == pytest.approx(min(gap, ocr_facts.MAX_SPAN_SEC), abs=1e-3)
    assert frames[-1]["span_sec"] <= ocr_facts.MAX_SPAN_SEC


def test_sampling_helper_picks_evenly_and_includes_the_ends():
    kept = [{"timestamp_sec": float(i)} for i in range(101)]
    picked = _evenly_spaced(kept, 11)
    assert len(picked) == 11
    assert picked[0]["timestamp_sec"] == 0.0
    assert picked[-1]["timestamp_sec"] == 100.0
    assert [p["timestamp_sec"] for p in picked] == [0.0, 10.0, 20.0, 30.0, 40.0,
                                                    50.0, 60.0, 70.0, 80.0, 90.0, 100.0]


def test_a_single_frame_cap_keeps_the_first():
    kept = [{"timestamp_sec": float(i)} for i in range(10)]
    assert _evenly_spaced(kept, 1) == [kept[0]]


def test_no_duplicate_indices_are_emitted():
    kept = [{"timestamp_sec": float(i)} for i in range(5)]
    picked = _evenly_spaced(kept, 4)
    assert len({p["timestamp_sec"] for p in picked}) == len(picked)
