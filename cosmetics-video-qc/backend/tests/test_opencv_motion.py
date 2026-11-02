"""
tests/test_opencv_motion.py — Motion intervals and the consensus judge
Master Spec v1 (§8)

The synthetic-clip tests at the end (P3.2 STEP 4) generate their videos in a
temp dir, so no binary fixtures are committed and the golden video is not needed.
"""
import cv2
import numpy as np
import pytest

from preprocessor.consensus_judge import ConsensusJudge
from preprocessor.opencv_motion import analyze_camera_and_focus_opencv


def test_consensus_judge_direct_agreement():
    # When OpenCV and Gemini agree, returns immediately with agreement type and 0 extra calls
    verdict = ConsensusJudge.adjudicate(
        category="focus",
        deterministic_label="sharp",
        deterministic_metric=82.5,
        threshold=50.0,
        semantic_label="sharp",
        semantic_reasoning="Subject and background crisp and clear."
    )
    assert verdict.adjudication_type == "agreement"
    assert verdict.final_label == "sharp"
    assert verdict.is_defect is False


def test_consensus_judge_invokes_judge_on_disagreement():
    mock_judge_called = False

    def mock_judge(payload):
        nonlocal mock_judge_called
        mock_judge_called = True
        return {
            "decision": "intentional_softness",
            "confidence": 0.90,
            "reasoning": "Dreamy beauty glow aesthetic, not a camera defect.",
            "is_defect": False
        }

    verdict = ConsensusJudge.adjudicate(
        category="focus",
        deterministic_label="soft_focus",
        deterministic_metric=38.0,  # Below 50 threshold
        threshold=50.0,
        semantic_label="intentional_bokeh",
        semantic_reasoning="Stylistic soft lighting on model's face.",
        judge_call_fn=mock_judge
    )

    assert mock_judge_called is True
    assert verdict.adjudication_type == "judge_adjudicated"
    assert verdict.final_label == "intentional_softness"
    assert verdict.is_defect is False


# --------------------------------------------------------------------------- #
# Synthetic-clip camera-motion tests (P3.2 STEP 4)
# --------------------------------------------------------------------------- #
FPS = 30
WIDTH, HEIGHT = 320, 240
FRAME_COUNT = 90          # 3 s
ZOOM_START_FRAME = 40     # 1.33 s
ZOOM_LENGTH = 9           # 0.3 s
ZOOM_TOTAL = 1.12         # 12% framing change -> ~1.3% per frame (smooth)


def _texture(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    base = rng.integers(40, 200, (HEIGHT, WIDTH, 3), dtype=np.uint8)
    for _ in range(40):
        x = int(rng.integers(0, WIDTH - 24))
        y = int(rng.integers(0, HEIGHT - 24))
        cv2.rectangle(base, (x, y), (x + 20, y + 20), (250, 250, 250), 2)
    return base


def _write(path, frames) -> None:
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"MJPG"), FPS, (WIDTH, HEIGHT))
    assert writer.isOpened(), "OpenCV could not open a video writer"
    for frame in frames:
        writer.write(frame)
    writer.release()


def _zoom_frames(base: np.ndarray) -> list:
    frames = []
    for index in range(FRAME_COUNT):
        if index < ZOOM_START_FRAME:
            scale = 1.0
        elif index < ZOOM_START_FRAME + ZOOM_LENGTH:
            progress = (index - ZOOM_START_FRAME + 1) / ZOOM_LENGTH
            scale = 1.0 + (ZOOM_TOTAL - 1.0) * progress
        else:
            scale = ZOOM_TOTAL
        if scale <= 1.0:
            frames.append(base.copy())
            continue
        crop_w, crop_h = int(WIDTH / scale), int(HEIGHT / scale)
        x0, y0 = (WIDTH - crop_w) // 2, (HEIGHT - crop_h) // 2
        crop = base[y0:y0 + crop_h, x0:x0 + crop_w]
        frames.append(cv2.resize(crop, (WIDTH, HEIGHT), interpolation=cv2.INTER_LINEAR))
    return frames


def _pan_frames(base: np.ndarray, pixels_per_frame: int = 5) -> list:
    frames = []
    for index in range(FRAME_COUNT):
        matrix = np.float32([[1, 0, pixels_per_frame * index], [0, 1, 0]])
        frames.append(cv2.warpAffine(base, matrix, (WIDTH, HEIGHT), borderMode=cv2.BORDER_REFLECT))
    return frames


def _moving(intervals: list) -> list:
    return [
        interval for interval in intervals
        if interval.category == "CAMERA" and interval.value != "static"
    ]


@pytest.fixture(scope="module")
def clips(tmp_path_factory):
    folder = tmp_path_factory.mktemp("opencv_motion")
    base = _texture(1)
    paths = {
        "static": folder / "static.avi",
        "zoom": folder / "zoom.avi",
        "pan": folder / "pan.avi",
        "cut": folder / "cut.avi",
    }
    _write(paths["static"], [base.copy() for _ in range(FRAME_COUNT)])
    _write(paths["zoom"], _zoom_frames(base))
    _write(paths["pan"], _pan_frames(base))
    _write(paths["cut"],
           [base.copy() for _ in range(FRAME_COUNT // 2)]
           + [_texture(3).copy() for _ in range(FRAME_COUNT // 2)])
    return paths


def test_static_clip_has_no_camera_motion(clips):
    camera, _focus = analyze_camera_and_focus_opencv(clips["static"])
    assert _moving(camera) == []


def test_zoom_is_reported_as_zoom_in_near_the_right_time(clips):
    camera, _focus = analyze_camera_and_focus_opencv(clips["zoom"])
    zooms = [interval for interval in _moving(camera) if interval.value == "zoom_in"]
    assert zooms, f"expected a zoom_in interval, got {[(i.value, i.start_sec) for i in _moving(camera)]}"

    zoom_time = ZOOM_START_FRAME / FPS
    assert min(abs(interval.start_sec - zoom_time) for interval in zooms) <= 0.3


def test_pan_is_reported_as_pan(clips):
    camera, _focus = analyze_camera_and_focus_opencv(clips["pan"])
    pans = [interval for interval in _moving(camera) if interval.value == "pan"]
    assert pans, f"expected a pan interval, got {[(i.value, i.start_sec) for i in _moving(camera)]}"


def test_hard_cut_produces_no_camera_motion(clips):
    camera, _focus = analyze_camera_and_focus_opencv(clips["cut"])
    assert _moving(camera) == []

