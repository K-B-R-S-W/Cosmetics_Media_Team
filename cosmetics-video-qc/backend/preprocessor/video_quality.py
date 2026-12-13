"""
preprocessor/video_quality.py — deterministic technical quality (P3.4)

ffprobe + OpenCV + numpy only: no AI, no Gemini call, no findings, no Must-Fix.
One entry point, ``measure_quality(video_path)``, returns the seven technical
metrics the Analyzer shows in its "Technical quality" card:

    {"metrics": [{"id", "label", "value", "unit", "rating", "detail"}, ...],
     "resolution": {"width", "height", "fps"},
     "seconds": float}

``rating`` is "Excellent" | "Good" | "Fair" | "Poor", or null for a metric that
is measured but not rated. A metric
that cannot be measured returns ``value: null`` and the detail "not measured";
the function never raises, so one broken metric cannot fail a job.

Sampling: 10 evenly spaced 1-second windows across the video (fewer for short
videos). "median" below always means the median over those windows.
"""

from __future__ import annotations

import json
import logging
import math
import os
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from worker.subprocess_flags import no_window_creationflags

import cv2
import numpy as np

logger = logging.getLogger("preprocessor.video_quality")

FFPROBE_BIN = os.getenv("FFPROBE_PATH", "ffprobe")
FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")

NOT_MEASURED = "not measured"

# --------------------------------------------------------------------------- #
# Sampling
# --------------------------------------------------------------------------- #
WINDOW_SEC = 1.0
WINDOW_COUNT = 10
QUALITY_WINDOW_COUNT_ENV = "QUALITY_WINDOW_COUNT"
PROBE_TIMEOUT_SEC = 60
THRESHOLDS_PATH = Path(__file__).resolve().parent.parent / "qc_thresholds.json"
DEFAULT_CALIBRATED_SHARPNESS_MIN_WIDTH = 1000

# --------------------------------------------------------------------------- #
# 1. bitrate
#
# bppf = bits per pixel per frame. The 0.05 "Good" cut is an ASSUMPTION: the
# 0.028 "Poor" cut comes from the golden clips (the three low-bitrate ones sit
# at 0.024-0.026), but no clip in the set is above 0.029, so 0.05 is a
# conservative "this has headroom" line, not a measured one.
# --------------------------------------------------------------------------- #
BPPF_POOR_MAX = 0.028
BPPF_GOOD_MIN = 0.05

# --------------------------------------------------------------------------- #
# 2. compression: block-edge ratio on the first frame of each window. A clean
# encode has block edges as sharp as the rest of the frame (ratio ~1.0); an
# over-compressed one makes every 8th column/row stand out.
# --------------------------------------------------------------------------- #
BLOCK_EXCELLENT_MAX = 1.05
BLOCK_FAIR_MAX = 1.15

# --------------------------------------------------------------------------- #
# 3. sharpness: soft-footage coverage.
#
# Cuts calibrated on 4 clips (blur heavy 0.79 / camera movement 0.43 / full
# edited 0 / jade_roller not rated): 0.70 "Poor", 0.25 "Fair". The 3-second run
# rule exists because a 1-second dip is a transition or a hand passing the
# lens, not soft footage.
# --------------------------------------------------------------------------- #
SHARPNESS_MIN_WIDTH = 480
SHARPNESS_ANALYSIS_WIDTH = 1080
SHARPNESS_ANALYSIS_WIDTH_ENV = "SHARPNESS_ANALYSIS_WIDTH"
SHARPNESS_SAMPLES_PER_SEC = 2
SOFT_LAPLACIAN_THRESHOLD = 50.0
SOFT_RUN_MIN_SECONDS = 3
SOFT_COVERAGE_POOR = 0.355
SOFT_COVERAGE_FAIR = 0.20

# --------------------------------------------------------------------------- #
# 4. noise: grey-level std-dev of the flattest 25% of 16x16 blocks.
# --------------------------------------------------------------------------- #
NOISE_BLOCK = 16
NOISE_FLAT_FRACTION = 0.25
NOISE_EXCELLENT_MAX = 1.0
NOISE_GOOD_MAX = 3.0

# --------------------------------------------------------------------------- #
# 5. exposure: rated on the share of pixels pinned at 255 (blown); pure black is reported only.
# The 1%/5% cuts are an ASSUMPTION: a few blown specular highlights are normal in beauty
# footage, a fifth of the frame at 255 is not.
# --------------------------------------------------------------------------- #
EXPOSURE_FAIR_PCT = 1.0
EXPOSURE_POOR_PCT = 5.0

# --------------------------------------------------------------------------- #
# 6. frame rate: repeated frames inside moving 1-second windows. The 5%/15%
# cuts are an ASSUMPTION (a 30 fps export of a 24 fps edit repeats 20%).
# --------------------------------------------------------------------------- #
REPEAT_DIFF_MAX = 0.05
MOVING_DIFF_MIN = 0.5
REPEAT_EXCELLENT_MAX = 5.0
REPEAT_FAIR_MAX = 15.0

# --------------------------------------------------------------------------- #
# 7. camera shake: 90th percentile of the residual translation after removing
# the smooth motion, as a percentage of the frame width.
#
# Cuts from eval/shake_calibration.py: 7 real clips measured 0.00-0.24 % (incl. a
# handheld camera-movement edit at 0.11 %); a steady clip with a KNOWN wobble measured
# 0.33 % at 1 px, 0.48 % at 3 px, 0.92 % at 6 px and 1.87 % at 12 px (px at 540 wide).
# The cuts sit between those steps. They are an ASSUMPTION where no real, labelled
# shaky clip exists yet: 0.30 / 0.60 / 1.20 % are "slight / visible / strong" wobble.
# --------------------------------------------------------------------------- #
SHAKE_EXCELLENT_MAX = 0.30
SHAKE_GOOD_MAX = 0.60
SHAKE_FAIR_MAX = 1.20
SHAKE_WIDTH = 480
SHAKE_MIN_INLIER_RATIO = 0.5      # below this the pair is a cut, not a camera move
# A slide or animation (products gliding across a graphic) is a rigid whole-frame move that looks
# like a camera pan to the tracker, and its easing reads as shake. What separates it is speed: a
# hand-held camera does not move a tenth of the frame width between two consecutive frames. On the
# 25 calibration clips the animated product slide (clip 9) has 5.6 % of its tracked frames above
# 10 % of the width (up to 28 %); every other clip has at most 0.1 % (clip 6's whip pan). A clip at
# or above SHAKE_SLIDE_MIN_PCT is reported with its value but NOT rated. Only one clip of this kind
# exists in the calibration set, so the margin is wide but the positive side is thin.
SHAKE_SLIDE_STEP_FRACTION = 0.10
SHAKE_SLIDE_MIN_PCT = 2.0
SHAKE_SMOOTH_SEC = 0.5
SHAKE_PERCENTILE = 90.0

METRIC_DEFINITIONS = (
    ("bitrate", "Bitrate", "bppf"),
    ("compression", "Compression artifacts", "x"),
    ("sharpness", "Sharpness", "of the video"),
    ("noise", "Noise", "grey levels"),
    ("exposure", "Exposure", "%"),
    ("frame_rate", "Frame rate", "of the pairs"),
    ("camera_shake", "Camera shake", "%"),
)


# --------------------------------------------------------------------------- #
# small helpers
# --------------------------------------------------------------------------- #
def _positive_float(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


def _positive_int(value: Any) -> int | None:
    number = _positive_float(value)
    return int(number) if number is not None else None


def _frame_rate(value: Any) -> float | None:
    """ffprobe reports a rational ("30000/1001") or a plain number."""
    if not value:
        return None
    text = str(value)
    if "/" in text:
        numerator, _, denominator = text.partition("/")
        num, den = _positive_float(numerator), _positive_float(denominator)
        if not num or not den:
            return None
        return round(num / den, 3)
    return _positive_float(text)


def _row(
    metric_id: str,
    label: str,
    unit: str,
    value: float | None = None,
    rating: str | None = None,
    detail: str = NOT_MEASURED,
    window_values: list[float] | None = None,
) -> dict[str, Any]:
    row: dict[str, Any] = {
        "id": metric_id,
        "label": label,
        "value": value,
        "unit": unit,
        "rating": rating,
        "detail": detail,
    }
    if window_values is not None:
        row["window_values"] = window_values
    return row


def _configured_window_count() -> int:
    raw = (os.getenv(QUALITY_WINDOW_COUNT_ENV) or "").strip()
    if raw:
        try:
            parsed = int(raw)
            if parsed > 0:
                return parsed
        except ValueError:
            pass
    return WINDOW_COUNT


def _sharpness_analysis_width() -> int:
    raw = (os.getenv(SHARPNESS_ANALYSIS_WIDTH_ENV) or "").strip()
    if raw:
        try:
            parsed = int(raw)
            if parsed > 0:
                return parsed
        except ValueError:
            pass
    try:
        data = json.loads(THRESHOLDS_PATH.read_text(encoding="utf-8"))
        val = ((data.get("quality") or {}).get("sharpness") or {}).get("analysis_width")
        if val is not None and int(val) > 0:
            return int(val)
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return SHARPNESS_ANALYSIS_WIDTH


def _sharpness_coverage_cuts() -> tuple[float, float]:
    try:
        data = json.loads(THRESHOLDS_PATH.read_text(encoding="utf-8"))
        cfg = (data.get("quality") or {}).get("sharpness") or {}
        poor = float(cfg.get("poor_min_coverage", SOFT_COVERAGE_POOR))
        fair = float(cfg.get("fair_min_coverage", SOFT_COVERAGE_FAIR))
        if math.isfinite(poor) and math.isfinite(fair):
            return poor, fair
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return SOFT_COVERAGE_POOR, SOFT_COVERAGE_FAIR


def _sharpness_width_is_calibrated(width: int) -> bool:
    try:
        data = json.loads(THRESHOLDS_PATH.read_text(encoding="utf-8"))
        spec = (data.get("quality") or {}).get("calibrated_sharpness_widths")
    except (OSError, ValueError, AttributeError):
        spec = None
    if isinstance(spec, dict):
        min_w = spec.get("min_width")
        if min_w is not None:
            try:
                if width >= int(min_w):
                    return True
            except (TypeError, ValueError):
                pass
        widths = spec.get("widths")
        if isinstance(widths, list):
            return width in widths
        return False
    if isinstance(spec, list):
        return width in spec
    return width >= DEFAULT_CALIBRATED_SHARPNESS_MIN_WIDTH


def _windows(duration: float) -> list[tuple[float, float]]:
    """Evenly spaced 1-second windows (default 10), fewer for a short video."""
    if duration <= 0:
        return []
    count = min(_configured_window_count(), max(1, int(math.floor(duration))))
    if count == 1:
        return [(0.0, min(WINDOW_SEC, duration))]
    step = max((duration - WINDOW_SEC) / (count - 1), 0.0)
    return [
        (index * step, min(index * step + WINDOW_SEC, duration))
        for index in range(count)
    ]


def _moving_average(values: np.ndarray, window: int) -> np.ndarray:
    """Centred moving average; the ends repeat the first/last value."""
    if window <= 1 or values.size <= 1:
        return values.copy()
    kernel = np.ones(window, dtype=np.float64) / float(window)
    padded = np.pad(values, (window // 2, window - 1 - window // 2), mode="edge")
    return np.convolve(padded, kernel, mode="valid")


# --------------------------------------------------------------------------- #
# ffprobe
# --------------------------------------------------------------------------- #
def _probe(video_path: str | Path) -> dict[str, Any]:
    """Container/stream facts from ffprobe. Raises if ffprobe cannot read it."""
    command = [
        FFPROBE_BIN, "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=width,height,avg_frame_rate,r_frame_rate,bit_rate",
        "-show_entries", "format=bit_rate,duration,size",
        "-of", "json", str(video_path),
    ]
    completed = subprocess.run(
        command, capture_output=True, text=True, timeout=PROBE_TIMEOUT_SEC, check=True,
        creationflags=no_window_creationflags(),
    )
    data = json.loads(completed.stdout or "{}")
    streams = data.get("streams") or []
    stream = streams[0] if streams else {}
    container = data.get("format") or {}

    width = _positive_int(stream.get("width")) or 0
    height = _positive_int(stream.get("height")) or 0
    fps = _frame_rate(stream.get("avg_frame_rate")) or _frame_rate(stream.get("r_frame_rate"))
    duration = _positive_float(container.get("duration")) or 0.0
    # Stream bitrate is the video track; the container bitrate also counts audio.
    bit_rate = _positive_int(stream.get("bit_rate")) or _positive_int(container.get("bit_rate"))
    size = _positive_int(container.get("size"))
    if not bit_rate and size and duration:
        bit_rate = int(size * 8 / duration)
    return {
        "width": width,
        "height": height,
        "fps": fps,
        "duration": duration,
        "bit_rate": bit_rate,
        "size": size,
    }


def bppf(bit_rate: float | None, width: int, height: int, fps: float | None) -> float | None:
    """bits per pixel per frame = bitrate / (width * height * fps)."""
    if not bit_rate or not width or not height or not fps:
        return None
    return float(bit_rate) / (float(width) * float(height) * float(fps))


# --------------------------------------------------------------------------- #
# per-frame measurements
# --------------------------------------------------------------------------- #
def _block_edge_ratio(gray: np.ndarray) -> float | None:
    """Mean |gradient| on every 8th column/row boundary over all other positions."""
    values = gray.astype(np.float32)
    horizontal = np.abs(np.diff(values, axis=1))
    vertical = np.abs(np.diff(values, axis=0))
    if horizontal.size == 0 or vertical.size == 0:
        return None
    edge_h = horizontal[:, 7::8]
    edge_v = vertical[7::8, :]
    edge_sum = float(edge_h.sum(dtype=np.float64)) + float(edge_v.sum(dtype=np.float64))
    edge_count = edge_h.size + edge_v.size
    other_sum = (
        float(horizontal.sum(dtype=np.float64)) + float(vertical.sum(dtype=np.float64)) - edge_sum
    )
    other_count = horizontal.size + vertical.size - edge_count
    if edge_count == 0 or other_count <= 0 or other_sum <= 0:
        return None
    return (edge_sum / edge_count) / (other_sum / other_count)


def _noise_level(gray: np.ndarray) -> float | None:
    """Median std-dev of the flattest 25% of 16x16 blocks, in grey levels."""
    height, width = gray.shape[:2]
    rows, columns = height // NOISE_BLOCK, width // NOISE_BLOCK
    if rows == 0 or columns == 0:
        return None
    blocks = gray[: rows * NOISE_BLOCK, : columns * NOISE_BLOCK].astype(np.float32)
    blocks = blocks.reshape(rows, NOISE_BLOCK, columns, NOISE_BLOCK)
    deviations = blocks.std(axis=(1, 3)).ravel()
    if deviations.size == 0:
        return None
    flattest = max(1, int(math.ceil(deviations.size * NOISE_FLAT_FRACTION)))
    return float(np.median(np.sort(deviations)[:flattest]))


def _clip_percentages(gray: np.ndarray) -> tuple[float, float]:
    """% of pixels pinned at 255 (blown) and at 0 (crushed)."""
    total = float(gray.size) or 1.0
    blown = float(np.count_nonzero(gray == 255)) * 100.0 / total
    crushed = float(np.count_nonzero(gray == 0)) * 100.0 / total
    return blown, crushed


def _translation(previous: np.ndarray, current: np.ndarray) -> tuple[float, float, float] | None:
    """dx, dy and the RANSAC inlier ratio between two grey frames."""
    points = cv2.goodFeaturesToTrack(previous, maxCorners=200, qualityLevel=0.01, minDistance=8)
    if points is None or len(points) < 6:
        return None
    moved, status, _ = cv2.calcOpticalFlowPyrLK(previous, current, points, None)
    if moved is None or status is None:
        return None
    tracked = status.reshape(-1) == 1
    old = points[tracked].reshape(-1, 2)
    new = moved[tracked].reshape(-1, 2)
    if len(old) < 6:
        return None
    matrix, inliers = cv2.estimateAffinePartial2D(
        old, new, method=cv2.RANSAC, ransacReprojThreshold=3.0,
    )
    if matrix is None or inliers is None:
        return None
    ratio = float(np.count_nonzero(inliers)) / float(len(old))
    return float(matrix[0, 2]), float(matrix[1, 2]), ratio


# --------------------------------------------------------------------------- #
# one sequential decode pass over the video
# --------------------------------------------------------------------------- #
NEAR_WHITE_MIN = 245
# Reported next to the rating, never part of it: on 9 real clips the share of near-white
# pixels cannot separate a white product from an overexposed one (median 0.0-4.3 %, worst
# second 1.9-100 %), so it informs the reader instead of moving the rating.
NEAR_WHITE_NOTE_MIN_PCT = 5.0


# Caption text and thin graphics are pure white but are design, not exposure. A real blown
# highlight (window, lamp, sky, skin) is a solid area; text is made of strokes. Strokes narrower
# than this share of the frame width are not counted as blown. Measured on the 25 calibration
# clips (10 frames each): clip 11's white caption fell 1.07 % -> 0.00 %, captions on clips 14, 15,
# 16 fell to about 0, and solid blown areas stayed (clip 2's shelf lights 1.02 % -> 0.72 %).
BLOWN_STROKE_FRACTION = 0.009


def _solid_blown_percentage(gray: np.ndarray) -> float:
    """% of pixels at 255 that belong to areas wider than a text stroke."""
    mask = (gray == 255).astype(np.uint8)
    if not mask.any():
        return 0.0
    size = max(3, int(round(gray.shape[1] * BLOWN_STROKE_FRACTION))) | 1
    solid = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((size, size), np.uint8))
    return float(np.count_nonzero(solid)) * 100.0 / (float(gray.size) or 1.0)


def _near_white_percentage(gray: np.ndarray) -> float:
    total = float(gray.size) or 1.0
    return float(np.count_nonzero(gray >= NEAR_WHITE_MIN)) * 100.0 / total


# A white caption band above and/or below the footage (a stacked edit, a border) is design, not
# exposure. Found on rows that are mostly near-white in the MEDIAN of several frames across the
# clip, so text, logos and label boxes inside the band (which leave gaps) do not end it. Measured
# on the 25 calibration clips: only the two bordered edits (clips 21, 23) have a band (0.27-0.28
# of the height each side); every other clip finds none.
BAR_SAMPLE_FRAMES = 12
BAR_ROW_WHITE_SHARE = 0.4
BAR_GAP_FRACTION = 0.03
BAR_MIN_FRACTION = 0.03
BAR_MAX_FRACTION = 0.45
BAR_MIN_CONTENT_FRACTION = 0.30
BAR_SAMPLE_WIDTH = 270


def _bar_run(flags: np.ndarray) -> float:
    """Fraction of the height covered from the first row, tolerating short gaps."""
    height = len(flags)
    allowed_gap = int(height * BAR_GAP_FRACTION)
    end = 0
    missed = 0
    for index, flag in enumerate(flags):
        if flag:
            end = index + 1
            missed = 0
        else:
            missed += 1
            if missed > allowed_gap:
                break
    return end / height if height else 0.0


def _bars_from_frames(frames: list[np.ndarray]) -> tuple[float, float]:
    """(top, bottom) near-white band heights as fractions of the frame; (0, 0) if none."""
    if len(frames) < 4:
        return 0.0, 0.0
    stack = np.stack(frames)
    white_share = np.median((stack >= NEAR_WHITE_MIN).mean(axis=2), axis=0)
    flags = white_share >= BAR_ROW_WHITE_SHARE
    top = _bar_run(flags)
    bottom = _bar_run(flags[::-1])
    top = top if BAR_MIN_FRACTION <= top <= BAR_MAX_FRACTION else 0.0
    bottom = bottom if BAR_MIN_FRACTION <= bottom <= BAR_MAX_FRACTION else 0.0
    if 1.0 - top - bottom < BAR_MIN_CONTENT_FRACTION:
        return 0.0, 0.0
    return top, bottom


def _detect_white_bars(video_path: str | Path) -> tuple[float, float]:
    """Best effort: any failure means "no bars" and the whole frame is measured."""
    capture = cv2.VideoCapture(str(video_path))
    try:
        if not capture.isOpened():
            return 0.0, 0.0
        total = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if total < BAR_SAMPLE_FRAMES:
            return 0.0, 0.0
        frames: list[np.ndarray] = []
        for position in np.linspace(0, total - 2, BAR_SAMPLE_FRAMES).astype(int):
            capture.set(cv2.CAP_PROP_POS_FRAMES, int(position))
            ok, frame = capture.read()
            if not ok:
                continue
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            height, width = gray.shape[:2]
            frames.append(cv2.resize(
                gray, (BAR_SAMPLE_WIDTH, max(1, int(round(height * BAR_SAMPLE_WIDTH / max(width, 1))))),
                interpolation=cv2.INTER_AREA,
            ))
        return _bars_from_frames(frames)
    except Exception as exc:  # noqa: BLE001 - exposure falls back to the whole frame
        logger.warning("White-bar detection failed for %s (%s: %s)", video_path, type(exc).__name__, exc)
        return 0.0, 0.0
    finally:
        capture.release()


def _without_bars(gray: np.ndarray, bars: tuple[float, float]) -> np.ndarray:
    height = gray.shape[0]
    start = int(round(height * bars[0]))
    stop = height - int(round(height * bars[1]))
    return gray[start:stop] if stop - start > 0 else gray


@dataclass
class _WindowSamples:
    """What one 1-second window contributes (numbers only, no frames kept)."""

    start: float
    end: float
    block_ratio: float | None = None
    noise: list[float] = field(default_factory=list)
    blown: list[float] = field(default_factory=list)
    crushed: list[float] = field(default_factory=list)
    near_white: list[float] = field(default_factory=list)
    pair_diffs: list[float] = field(default_factory=list)
    shake_dx: list[float] = field(default_factory=list)
    shake_dy: list[float] = field(default_factory=list)
    shake_pairs: int = 0
    shake_fast_pairs: int = 0
    previous_small: np.ndarray | None = field(default=None, repr=False)


@dataclass
class _Scan:
    windows: list[_WindowSamples] = field(default_factory=list)
    fps: float = 0.0
    bars: tuple[float, float] = (0.0, 0.0)


def _measure_window_frame(
    window: _WindowSamples, gray: np.ndarray, bars: tuple[float, float] = (0.0, 0.0),
) -> None:
    if window.block_ratio is None:
        window.block_ratio = _block_edge_ratio(gray)
    noise = _noise_level(gray)
    if noise is not None:
        window.noise.append(noise)
    footage = _without_bars(gray, bars) if any(bars) else gray
    _unfiltered_blown, crushed = _clip_percentages(footage)
    blown = _solid_blown_percentage(footage)
    window.blown.append(blown)
    window.crushed.append(crushed)
    window.near_white.append(_near_white_percentage(footage))

    height, width = gray.shape[:2]
    small = cv2.resize(
        gray,
        (SHAKE_WIDTH, max(1, int(round(height * SHAKE_WIDTH / max(width, 1))))),
        interpolation=cv2.INTER_AREA,
    )
    previous = window.previous_small
    if previous is not None and previous.shape == small.shape:
        window.pair_diffs.append(float(np.mean(cv2.absdiff(small, previous))))
        movement = _translation(previous, small)
        if movement is not None:
            dx, dy, inlier_ratio = movement
            # A pair mostly rejected by RANSAC is a cut or an effect, not a move.
            if inlier_ratio >= SHAKE_MIN_INLIER_RATIO:
                window.shake_dx.append(dx)
                window.shake_dy.append(dy)
                window.shake_pairs += 1
                if max(abs(dx), abs(dy)) > SHAKE_SLIDE_STEP_FRACTION * SHAKE_WIDTH:
                    window.shake_fast_pairs += 1
    window.previous_small = small


def _scan_video(
    video_path: str | Path,
    info: dict[str, Any],
    windows: list[tuple[float, float]],
) -> _Scan:
    """One decode pass for the window metrics (compression, noise, exposure,
    frame rate, camera shake). The sharpness pass is a separate ffmpeg pipe:
    its 2 fps pick is what the calibrated soft-run cuts were measured with."""
    scan = _Scan(windows=[_WindowSamples(start, end) for start, end in windows])
    scan.bars = _detect_white_bars(video_path)
    capture = cv2.VideoCapture(str(video_path))
    if not capture.isOpened():
        raise RuntimeError(f"OpenCV could not open the video: {video_path}")
    try:
        fps = info["fps"] or float(capture.get(cv2.CAP_PROP_FPS) or 0.0) or 25.0
        scan.fps = float(fps)
        window_index = 0
        frame_index = 0
        while window_index < len(scan.windows):
            timestamp = frame_index / fps
            while window_index < len(scan.windows) and timestamp >= scan.windows[window_index].end:
                window_index += 1
            if window_index >= len(scan.windows):
                break
            window = scan.windows[window_index]
            if timestamp < window.start:
                # grab() decodes without converting to BGR: the frames we skip
                # (most of a long video) cost the decoder only.
                if not capture.grab():
                    break
                frame_index += 1
                continue
            ok, frame = capture.read()
            if not ok:
                break
            frame_index += 1
            _measure_window_frame(window, cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), scan.bars)
    finally:
        capture.release()
    return scan


def _sharpness_samples(video_path: str | Path, info: dict[str, Any]) -> dict[int, list[float]]:
    """Two grey frames per second over the WHOLE video, scaled to analysis width.

    ffmpeg's ``fps`` filter picks the frame nearest each 0.5 s step; that is the
    sampling the soft-run cuts were calibrated on (OpenCV's frame-at-or-after
    pick lands on a different frame and moves the blur heavy clip by 6 seconds).
    Returns {second: [Laplacian variance, ...]}.
    """
    src_w, src_h = int(info["width"] or 0), int(info["height"] or 0)
    if src_w <= 0 or src_h <= 0:
        return {}
    target_w = _sharpness_analysis_width()
    if src_w == target_w:
        target_h = src_h
        vf_filter = f"fps={SHARPNESS_SAMPLES_PER_SEC}"
    else:
        target_h = max(2, int(round(src_h * target_w / src_w)))
        if target_h % 2 == 1:
            target_h += 1
        vf_filter = f"fps={SHARPNESS_SAMPLES_PER_SEC},scale={target_w}:{target_h}"
    command = [
        FFMPEG_BIN, "-v", "error", "-i", str(video_path),
        "-vf", vf_filter,
        "-pix_fmt", "gray", "-f", "rawvideo", "-",
    ]
    frame_bytes = target_w * target_h
    samples: dict[int, list[float]] = {}
    process = subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=no_window_creationflags(),
    )
    try:
        index = 0
        while True:
            buffer = process.stdout.read(frame_bytes)
            if len(buffer) < frame_bytes:
                break
            frame = np.frombuffer(buffer, dtype=np.uint8).reshape(target_h, target_w)
            samples.setdefault(index // SHARPNESS_SAMPLES_PER_SEC, []).append(
                float(cv2.Laplacian(frame, cv2.CV_32F).var())
            )
            index += 1
    finally:
        if process.stdout is not None:
            process.stdout.close()
        process.wait(timeout=PROBE_TIMEOUT_SEC)
    return samples


# --------------------------------------------------------------------------- #
# the seven metrics
# --------------------------------------------------------------------------- #
def _median(values: list[float | None]) -> float | None:
    cleaned = [float(v) for v in values if v is not None and math.isfinite(float(v))]
    return float(np.median(cleaned)) if cleaned else None


def _bitrate_metric(info: dict[str, Any]) -> dict[str, Any]:
    value = bppf(info["bit_rate"], info["width"], info["height"], info["fps"])
    if value is None:
        return _row("bitrate", "Bitrate", "bppf")
    if value < BPPF_POOR_MAX:
        rating = "Poor"
    elif value < BPPF_GOOD_MIN:
        rating = "Fair"
    else:
        rating = "Good"
    detail = (
        f"{info['bit_rate'] / 1_000_000:.2f} Mbps at {info['width']}x{info['height']}"
        f" @ {info['fps']:.2f} fps"
    )
    return _row(
        "bitrate", "Bitrate", "bppf", round(value, 5), rating, detail,
        window_values=[round(value, 5)],
    )


def _compression_metric(scan: _Scan, info: dict[str, Any]) -> dict[str, Any]:
    per_window = [round(float(w.block_ratio), 4) for w in scan.windows if w.block_ratio is not None]
    ratio = _median([window.block_ratio for window in scan.windows])
    if ratio is None:
        return _row("compression", "Compression artifacts", "x")
    if ratio <= BLOCK_EXCELLENT_MAX:
        rating = "Excellent"
    elif ratio <= BLOCK_FAIR_MAX:
        rating = "Fair"
    else:
        rating = "Poor"
    detail = (
        f"block edges are {ratio:.3f}x the rest of the frame"
        f" (median over {len(scan.windows)} windows)"
    )
    return _row(
        "compression", "Compression artifacts", "x", round(ratio, 3), rating, detail,
        window_values=per_window,
    )


def _soft_runs(samples: dict[int, list[float]]) -> tuple[dict[int, float], list[list[int]]]:
    """Per-second Laplacian median, then the soft runs of >= 3 seconds."""
    per_second = {
        second: float(np.median(values))
        for second, values in sorted(samples.items())
        if values
    }
    runs: list[list[int]] = []
    current: list[int] = []
    for second in sorted(per_second):
        if per_second[second] >= SOFT_LAPLACIAN_THRESHOLD:
            continue
        if current and second == current[-1] + 1:
            current.append(second)
        else:
            if current:
                runs.append(current)
            current = [second]
    if current:
        runs.append(current)
    return per_second, [run for run in runs if len(run) >= SOFT_RUN_MIN_SECONDS]


def _sharpness_metric(samples: dict[int, list[float]] | None, info: dict[str, Any]) -> dict[str, Any]:
    src_width = int(info["width"] or 0)
    if src_width < SHARPNESS_MIN_WIDTH:
        return _row(
            "sharpness", "Sharpness", "of the video",
            detail=f"resolution too low to rate ({src_width} px wide)",
        )
    if not samples:
        return _row("sharpness", "Sharpness", "of the video")
    duration = float(info["duration"] or 0.0)
    per_second, runs = _soft_runs(samples)
    counted = sum(len(run) for run in runs)
    coverage = counted / duration if duration > 0 else 0.0
    longest = max((len(run) for run in runs), default=0)
    per_sec_values = [round(val, 2) for _sec, val in sorted(per_second.items())]
    analysis_width = _sharpness_analysis_width()

    if not _sharpness_width_is_calibrated(src_width):
        row = _row(
            "sharpness", "Sharpness", "of the video",
            round(coverage, 3),
            "Not rated",
            f"measured at {src_width} px; rating not calibrated for this width yet",
            window_values=per_sec_values,
        )
        row["source_width"] = src_width
        row["analysis_width"] = analysis_width
        return row

    poor_cut, fair_cut = _sharpness_coverage_cuts()
    if coverage >= poor_cut:
        rating = "Poor"
        phrase = f"soft for {coverage:.0%} of the video in stretches of {SOFT_RUN_MIN_SECONDS} s or longer"
    elif coverage >= fair_cut:
        rating = "Fair"
        phrase = f"soft for {coverage:.0%} of the video in stretches of {SOFT_RUN_MIN_SECONDS} s or longer"
    else:
        rating, phrase = "Excellent", "no sustained soft stretch"

    scale_note = f" (rated after scaling from {src_width} px)" if src_width < analysis_width else ""
    if runs:
        ranges = ", ".join(f"{run[0]}-{run[-1] + 1} s" for run in runs)
        detail = f"longest soft run {longest} s; soft {ranges}; {phrase}{scale_note}"
    else:
        detail = (
            f"no soft run of {SOFT_RUN_MIN_SECONDS} s or longer in"
            f" {duration:.0f} s; {phrase}{scale_note}"
        )
    row = _row(
        "sharpness", "Sharpness", "of the video", round(coverage, 3), rating, detail,
        window_values=per_sec_values,
    )
    row["source_width"] = src_width
    row["analysis_width"] = analysis_width
    return row


def _noise_metric(scan: _Scan, info: dict[str, Any]) -> dict[str, Any]:
    per_window = [_median(window.noise) for window in scan.windows]
    value = _median(per_window)
    if value is None:
        return _row("noise", "Noise", "grey levels")
    if value < NOISE_EXCELLENT_MAX:
        rating = "Excellent"
    elif value <= NOISE_GOOD_MAX:
        rating = "Good"
    else:
        rating = "Poor"
    detail = (
        f"flat areas vary by {value:.2f} grey levels"
        f" (median over {len(scan.windows)} windows)"
    )
    return _row(
        "noise", "Noise", "grey levels", round(value, 2), rating, detail,
        window_values=[round(float(v), 3) for v in per_window if v is not None],
    )


def _exposure_metric(scan: _Scan, info: dict[str, Any]) -> dict[str, Any]:
    blown_per_window = [_median(window.blown) for window in scan.windows]
    crushed_per_window = [_median(window.crushed) for window in scan.windows]
    blown = _median(blown_per_window)
    crushed = _median(crushed_per_window)
    if blown is None or crushed is None:
        return _row("exposure", "Exposure", "%")
    # Rated on blown highlights only. Pure black is reported but never rated: on the owner's clips
    # it was a black backdrop (clips 1, 4) or the shadowed floor under desks in a well-lit room
    # (clip 11, mean brightness 133/255), and a black object cannot be told from crushed shadow by
    # counting pixels. Underexposure needs its own measure, validated on clips judged too dark.
    if blown < EXPOSURE_FAIR_PCT:
        rating = "Excellent"
    elif blown > EXPOSURE_POOR_PCT:
        rating = "Poor"
    else:
        rating = "Fair"
    detail = (
        f"blown {blown:.2f}% of pixels at 255 in solid areas, caption text not counted (median window);"
        f" pure black {crushed:.2f}%"
        f" of pixels (shadow, floor or backdrop; reported, not rated)"
    )
    if any(scan.bars):
        detail += (
            f"; white bands at the top ({scan.bars[0] * 100:.0f}%) and bottom"
            f" ({scan.bars[1] * 100:.0f}%) of the frame are not counted"
        )
    brightest = max(
        ((_median(window.near_white), window) for window in scan.windows if window.near_white),
        key=lambda pair: pair[0] if pair[0] is not None else -1.0,
        default=None,
    )
    if brightest and brightest[0] is not None and brightest[0] >= NEAR_WHITE_NOTE_MIN_PCT:
        moment = int(brightest[1].start)
        detail += (
            f"; brightest second near {moment // 60:02d}:{moment % 60:02d} has"
            f" {brightest[0]:.0f}% of pixels near white (>= {NEAR_WHITE_MIN}), which can be"
            f" a white product or overexposure"
        )
    window_blown = [round(float(b), 3) for b in blown_per_window if b is not None]
    return _row(
        "exposure", "Exposure", "%", round(blown, 2), rating, detail,
        window_values=window_blown,
    )


def _frame_rate_metric(scan: _Scan, info: dict[str, Any]) -> dict[str, Any]:
    pairs = repeats = moving = 0
    moving_windows: list[dict[str, Any]] = []
    for window in scan.windows:
        if not window.pair_diffs:
            continue
        if float(np.median(window.pair_diffs)) < MOVING_DIFF_MIN:
            continue  # a still window says nothing about repeated frames
        moving += 1
        window_pairs = len(window.pair_diffs)
        window_repeats = sum(1 for diff in window.pair_diffs if diff < REPEAT_DIFF_MAX)
        pairs += window_pairs
        repeats += window_repeats
        # P5 Part 1: the stutter check needs the per-window numbers so it can skip
        # the first and last seconds. Same scan, no extra decode.
        moving_windows.append({
            "start": round(float(window.start), 3),
            "end": round(float(window.end), 3),
            "pairs": window_pairs,
            "repeats": window_repeats,
        })
    if not pairs:
        return _row(
            "frame_rate", "Frame rate", "of the pairs",
            detail="not measured: no moving 1-second window",
        )
    value = repeats / pairs
    percent = value * 100.0
    if percent < REPEAT_EXCELLENT_MAX:
        rating = "Excellent"
    elif percent <= REPEAT_FAIR_MAX:
        rating = "Fair"
    else:
        rating = "Poor"
    detail = (
        f"{repeats} of {pairs} frame pairs are repeats"
        f" in {moving} moving window(s)"
    )
    row = _row(
        "frame_rate", "Frame rate", "of the pairs", round(value, 3), rating, detail,
        window_values=[
            round(w["repeats"] / w["pairs"], 4) for w in moving_windows if w["pairs"]
        ],
    )
    row["moving_windows"] = moving_windows
    return row



def _window_shake(window: _WindowSamples, fps: float) -> float | None:
    if len(window.shake_dx) < 3:
        return None
    dx = np.asarray(window.shake_dx, dtype=np.float64)
    dy = np.asarray(window.shake_dy, dtype=np.float64)
    span = max(1, int(round(SHAKE_SMOOTH_SEC * fps)))
    residual = np.concatenate([
        np.abs(dx - _moving_average(dx, span)),
        np.abs(dy - _moving_average(dy, span)),
    ])
    pixels = float(np.percentile(residual, SHAKE_PERCENTILE))
    return pixels / SHAKE_WIDTH * 100.0


def shake_rating(percent: float) -> str:
    """Excellent / Good / Fair / Poor for a residual-shake percentage of the frame width."""
    if percent < SHAKE_EXCELLENT_MAX:
        return "Excellent"
    if percent < SHAKE_GOOD_MAX:
        return "Good"
    if percent < SHAKE_FAIR_MAX:
        return "Fair"
    return "Poor"


def _shake_metric(scan: _Scan, info: dict[str, Any]) -> dict[str, Any]:
    per_window = [_window_shake(window, scan.fps) for window in scan.windows]
    value = _median(per_window)
    if value is None:
        return _row("camera_shake", "Camera shake", "%")
    pixels = value * SHAKE_WIDTH / 100.0
    rating: str | None = shake_rating(value)
    detail = (
        f"90th percentile residual is {pixels:.2f} px"
        f" at {SHAKE_WIDTH} px width (median over windows)"
    )
    pairs = sum(window.shake_pairs for window in scan.windows)
    fast = sum(window.shake_fast_pairs for window in scan.windows)
    fast_pct = fast * 100.0 / pairs if pairs else 0.0
    if fast_pct >= SHAKE_SLIDE_MIN_PCT:
        rating = None
        detail += (
            f"; not rated: {fast_pct:.1f}% of frames move more than"
            f" {SHAKE_SLIDE_STEP_FRACTION * 100:.0f}% of the width in one frame, which is a"
            f" slide or animation, not hand shake"
        )
    return _row(
        "camera_shake", "Camera shake", "%", round(value, 2), rating, detail,
        window_values=[round(float(v), 3) for v in per_window if v is not None],
    )


# --------------------------------------------------------------------------- #
# entry point
# --------------------------------------------------------------------------- #
_LABELS = {metric_id: (label, unit) for metric_id, label, unit in METRIC_DEFINITIONS}

_METRIC_BUILDERS = (
    ("compression", _compression_metric),
    ("noise", _noise_metric),
    ("exposure", _exposure_metric),
    ("frame_rate", _frame_rate_metric),
    ("camera_shake", _shake_metric),
)


def _safe_metric(metric_id: str, builder, *args: Any) -> dict[str, Any]:
    """One failing metric must never take the others (or the job) down."""
    label, unit = _LABELS[metric_id]
    try:
        return builder(*args)
    except Exception as exc:  # noqa: BLE001 - a metric must not raise
        logger.warning("Video quality metric %s failed: %s: %s", metric_id, type(exc).__name__, exc)
        return _row(metric_id, label, unit)


def measure_quality(video_path: str | Path) -> dict[str, Any]:
    """Measure the seven deterministic technical-quality metrics.

    Never raises: a metric that cannot be measured keeps ``value: null`` and the
    detail "not measured". ``seconds`` is how long this measurement took.
    """
    started = time.perf_counter()
    rows = {metric_id: _row(metric_id, label, unit)
            for metric_id, label, unit in METRIC_DEFINITIONS}
    resolution: dict[str, Any] = {"width": None, "height": None, "fps": None}

    try:
        info = _probe(video_path)
    except Exception as exc:  # noqa: BLE001 - never raise out of measure_quality
        logger.warning(
            "Video quality probe failed for %s (%s: %s)", video_path, type(exc).__name__, exc,
        )
        return {
            "metrics": [rows[metric_id] for metric_id, _label, _unit in METRIC_DEFINITIONS],
            "resolution": resolution,
            "seconds": round(time.perf_counter() - started, 3),
        }

    resolution = {
        "width": info["width"] or None,
        "height": info["height"] or None,
        "fps": info["fps"],
    }
    rows["bitrate"] = _safe_metric("bitrate", _bitrate_metric, info)

    sharpness_samples: dict[int, list[float]] | None = None
    if info["width"] >= SHARPNESS_MIN_WIDTH and info["duration"]:
        try:
            sharpness_samples = _sharpness_samples(video_path, info)
        except Exception as exc:  # noqa: BLE001 - the other metrics still stand
            logger.warning(
                "Video quality sharpness pass failed for %s (%s: %s)",
                video_path, type(exc).__name__, exc,
            )
    rows["sharpness"] = _safe_metric("sharpness", _sharpness_metric, sharpness_samples, info)

    windows = _windows(info["duration"])
    scan: _Scan | None = None
    if windows:
        try:
            scan = _scan_video(video_path, info, windows)
        except Exception as exc:  # noqa: BLE001 - the bitrate row still stands
            logger.warning(
                "Video quality frame scan failed for %s (%s: %s)",
                video_path, type(exc).__name__, exc,
            )
    for metric_id, builder in _METRIC_BUILDERS:
        rows[metric_id] = _safe_metric(metric_id, builder, scan, info)

    return {
        "metrics": [rows[metric_id] for metric_id, _label, _unit in METRIC_DEFINITIONS],
        "resolution": resolution,
        "seconds": round(time.perf_counter() - started, 3),
    }
