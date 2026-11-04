"""P5 Part 1 STEP 5 — the candidate detectors (measure only, never an issue).

Pure functions over a synthetic ``scan`` dict: no video, no ffmpeg, no model.
"""

from __future__ import annotations

from preprocessor import qc_candidates
from preprocessor.qc_candidates import (
    DEFAULTS,
    find_brightness_flicker,
    find_focus_hunting,
    find_stray_frames,
)


def _scan(frames: int, fps: float = 30.0, luminance=None, sharpness=None,
          diff_prev=None, diff_skip=None) -> dict:
    return {
        "fps": fps,
        "frames": frames,
        "duration": frames / fps,
        "luminance": luminance if luminance is not None else [120.0] * frames,
        "sharpness": sharpness if sharpness is not None else [400.0] * frames,
        "diff_prev": diff_prev if diff_prev is not None else [0.0] * frames,
        "diff_skip": diff_skip if diff_skip is not None else [0.0] * frames,
    }


# --------------------------------------------------------------------------- #
# (a) stray frame: A-B-A
# --------------------------------------------------------------------------- #
def test_an_aba_pattern_is_one_stray_frame():
    frames = 60
    diff_prev = [1.0] * frames
    diff_skip = [0.5] * frames
    diff_prev[30] = 20.0   # frame 30 differs from 29
    diff_prev[31] = 20.0   # and frame 31 differs from 30
    diff_skip[31] = 0.5    # while 29 and 31 agree

    events = find_stray_frames(_scan(frames, diff_prev=diff_prev, diff_skip=diff_skip),
                               DEFAULTS["stray_frame"])

    assert len(events) == 1
    assert abs(events[0]["start_sec"] - 30 / 30.0) < 0.01


def test_a_moving_scene_is_not_a_stray_frame():
    frames = 60
    diff_prev = [20.0] * frames
    diff_skip = [20.0] * frames

    assert find_stray_frames(_scan(frames, diff_prev=diff_prev, diff_skip=diff_skip),
                             DEFAULTS["stray_frame"]) == []


# --------------------------------------------------------------------------- #
# (b) brightness flicker
# --------------------------------------------------------------------------- #
def test_repeated_brightness_spikes_are_a_flicker():
    frames = 90  # 3 s at 30 fps
    luminance = [120.0] * frames
    for index in (15, 45, 75):
        luminance[index] = 200.0  # a one-frame spike every second

    events = find_brightness_flicker(_scan(frames, luminance=luminance),
                                     DEFAULTS["brightness_flicker"])

    assert len(events) == 3


def test_a_steady_picture_has_no_flicker():
    frames = 90

    assert find_brightness_flicker(_scan(frames), DEFAULTS["brightness_flicker"]) == []


def test_a_slow_fade_is_not_a_flicker():
    frames = 90
    luminance = [120.0] * frames
    for index in range(10, 40):
        luminance[index] = 120.0 + (index - 10) * 4.0  # a long ramp, not a spike

    assert find_brightness_flicker(_scan(frames, luminance=luminance),
                                   DEFAULTS["brightness_flicker"]) == []


# --------------------------------------------------------------------------- #
# (c) focus hunting: sharp -> soft -> sharp, twice inside 5 s
# --------------------------------------------------------------------------- #
def _sharpness_with_soft_seconds(frames: int, soft_seconds: list[int]) -> list[float]:
    values: list[float] = []
    for index in range(frames):
        second = int(index / 30.0)
        values.append(5.0 if second in soft_seconds else 400.0)
    return values


def test_two_soft_dips_inside_five_seconds_are_focus_hunting():
    frames = 20 * 30
    sharpness = _sharpness_with_soft_seconds(frames, [6, 8])

    events = find_focus_hunting(_scan(frames, sharpness=sharpness),
                                DEFAULTS["focus_hunting"])

    assert len(events) == 1
    assert events[0]["start_sec"] == 6.0


def test_one_soft_dip_is_not_hunting():
    frames = 20 * 30
    sharpness = _sharpness_with_soft_seconds(frames, [6])

    assert find_focus_hunting(_scan(frames, sharpness=sharpness),
                              DEFAULTS["focus_hunting"]) == []


def test_dips_far_apart_or_in_the_ends_are_not_hunting():
    frames = 20 * 30
    far_apart = _sharpness_with_soft_seconds(frames, [6, 16])
    in_the_ends = _sharpness_with_soft_seconds(frames, [1, 2])

    assert find_focus_hunting(_scan(frames, sharpness=far_apart),
                              DEFAULTS["focus_hunting"]) == []
    assert find_focus_hunting(_scan(frames, sharpness=in_the_ends),
                              DEFAULTS["focus_hunting"]) == []


# --------------------------------------------------------------------------- #
# the wrapper never raises and never creates an issue
# --------------------------------------------------------------------------- #
def test_the_candidates_are_not_part_of_run_qc_checks():
    from preprocessor.qc_checks import CHECK_ORDER

    for check_id in qc_candidates.CANDIDATE_CHECK_IDS:
        assert check_id not in CHECK_ORDER


def test_a_missing_file_returns_an_error_and_no_events(tmp_path):
    result = qc_candidates.run_candidate_detectors(tmp_path / "gone.mp4")

    assert result["stray_frame"] == []
    assert result["brightness_flicker"] == []
    assert result["focus_hunting"] == []
    assert result["error"]
