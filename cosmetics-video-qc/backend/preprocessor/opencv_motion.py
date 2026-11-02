"""
preprocessor/opencv_motion.py — OpenCV Background Affine Motion, Edge Variance & Cut Detection
Master Spec v1 (§3, §8) — Ported from verified hybrid_camera_and_events.py
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger("preprocessor.opencv_motion")


@dataclass
class MotionInterval:
    category: str        # 'CAMERA' or 'FOCUS'
    start_sec: float
    end_sec: float
    value: str           # zoom_in, zoom_out, pan, tilt, handheld_shake, static, sharp, soft_focus, motion_blur
    magnitude: str       # subtle, moderate, pronounced, n/a
    confidence: float
    description: str
    source: str = "OpenCV_Deterministic"


def _fmt_time(sec: float) -> str:
    m = int(sec // 60)
    s = sec - m * 60
    return f"{m:02d}:{s:06.3f}"


# --------------------------------------------------------------------------- #
# Camera-motion thresholds (P3.2 OpenCV gate)
#
# A gradual digital zoom changes the scale by only ~1% per frame at 30 fps, which
# is inside the noise of a single-frame affine estimate. The scale is therefore
# accumulated over a short window and one stated threshold decides a zoom.
# --------------------------------------------------------------------------- #
ZOOM_WINDOW_FRAMES = 5          # ~0.17 s at 30 fps
# Minimum framing change over the window that is reported as a zoom. Measured
# real digital zooms on the golden video change 23-33%; flash/glitch artefacts
# stay under 6%, so 6% is the report threshold.
ZOOM_CUMULATIVE_THRESHOLD = 0.06
PAN_THRESHOLD_PX = 4.0          # per-frame translation, unchanged
MIN_CAMERA_INTERVAL_SEC = 0.13  # zooms: ~4 frames at 30 fps
MIN_PAN_INTERVAL_SEC = 0.2      # pans/tilts must outlast a settling wobble
# A MAD spike is a shot cut only when the affine transform is near-identity. A
# fast zoom or pan also spikes MAD but keeps a large, coherent transform
# (measured on the golden video: 1.06 scale / 35 px at 0.53 s, 0.88 / 70 px at
# 13.97 s, versus 1.0006 / 0.7 px at a real cut).
# A MAD spike with few RANSAC inliers is a shot change / effect, not a camera
# move (measured: real zooms 0.75-0.99 inliers, cuts and flashes 0.07-0.6).
TRANSITION_INLIER_MAX = 0.6
TRANSITION_QUIET_SEC = 0.25     # no camera-motion interval right after a transition
# A camera move changes the framing smoothly; a cut, flash or glitch jumps.
SMOOTH_SCALE_STEP = 0.02        # max |scale_t - scale_(t-1)| inside a camera move
SMOOTH_PX_STEP = 10.0           # max |dx| and |dy| change between frames


def _is_shot_cut(mad: float, cut_threshold_value: float, inlier_ratio: float) -> bool:
    """A MAD spike with few RANSAC inliers is a shot change or an effect.

    A fast zoom or pan also spikes MAD, but most tracked points still follow the
    transform (high inlier ratio), so it is not treated as a cut.
    """
    return mad > cut_threshold_value and inlier_ratio < TRANSITION_INLIER_MAX


def analyze_camera_and_focus_opencv(
    video_path: str | Path,
    cut_threshold: float = 0.0,
    target_width: int = 640
) -> tuple[list[MotionInterval], list[MotionInterval]]:
    """
    Computes camera motion and focus frame-by-frame using:
    1. Adaptive MAD-based shot-boundary detection (prevents false motion on cuts).
    2. Background-masked Lucas-Kanade optical flow & affine transform (dx, dy, scale).
    3. Laplacian edge variance for focus/sharpness/motion-blur.
    4. Motion grouping into continuous intervals.
    """
    try:
        import cv2
        import numpy as np
    except ImportError:
        logger.error("OpenCV (cv2) or numpy not installed.")
        return [], []

    path = Path(video_path)
    if not path.exists():
        raise FileNotFoundError(f"Video file not found: {video_path}")

    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open video: {video_path}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    duration_sec = total_frames / fps if fps > 0 else 0.0

    logger.info("OpenCV motion analysis on %s (%.1fs, %d frames @ %.1ffps)",
                path.name, duration_sec, total_frames, fps)

    ret, prev_frame = cap.read()
    if not ret:
        cap.release()
        return [], []

    h, w = prev_frame.shape[:2]
    target_h = int(h * (target_width / w))
    prev_resized = cv2.resize(prev_frame, (target_width, target_h))
    prev_gray = cv2.cvtColor(prev_resized, cv2.COLOR_BGR2GRAY)

    # Center exclusion mask (50% vertical, 40% horizontal) to prioritize background
    mask = np.ones((target_h, target_width), dtype=np.uint8) * 255
    sub_y1, sub_y2 = int(target_h * 0.25), int(target_h * 0.75)
    sub_x1, sub_x2 = int(target_width * 0.30), int(target_width * 0.70)
    mask[sub_y1:sub_y2, sub_x1:sub_x2] = 0

    frame_records = []
    frame_idx = 0

    while True:
        ret, frame = cap.read()
        if not ret:
            break
        frame_idx += 1

        curr_resized = cv2.resize(frame, (target_width, target_h))
        curr_gray = cv2.cvtColor(curr_resized, cv2.COLOR_BGR2GRAY)

        mad = float(np.mean(np.abs(curr_gray.astype(np.float32) - prev_gray.astype(np.float32))))
        lap_var = cv2.Laplacian(curr_gray, cv2.CV_64F).var()

        dx, dy, scale = 0.0, 0.0, 1.0
        inlier_ratio = 0.0
        p0 = cv2.goodFeaturesToTrack(prev_gray, mask=mask, maxCorners=120, qualityLevel=0.01, minDistance=10)
        if p0 is not None and len(p0) >= 6:
            p1, st, err = cv2.calcOpticalFlowPyrLK(prev_gray, curr_gray, p0, None)
            if p1 is not None and st is not None:
                good_old = p0[st == 1]
                good_new = p1[st == 1]
                if len(good_old) >= 6:
                    M, inliers = cv2.estimateAffinePartial2D(good_old, good_new, method=cv2.RANSAC, ransacReprojThreshold=3.0)
                    if M is not None:
                        dx = float(M[0, 2])
                        dy = float(M[1, 2])
                        scale = float(np.sqrt(M[0, 0]**2 + M[0, 1]**2))
                        if inliers is not None:
                            inlier_ratio = float(np.sum(inliers)) / max(1, len(good_old))

        frame_records.append({
            "frame": frame_idx,
            "time_sec": frame_idx / fps,
            "mad": mad,
            "lap_var": lap_var,
            "dx": dx,
            "dy": dy,
            "scale": scale,
            "inlier_ratio": inlier_ratio,
        })
        prev_gray = curr_gray

    cap.release()

    if not frame_records:
        return [], []

    # Adaptive MAD cut detection
    all_mads = [r["mad"] for r in frame_records]
    median_mad = float(np.median(all_mads))
    adaptive_cut_thresh = cut_threshold if cut_threshold > 0.0 else max(median_mad * 5.0, 15.0)

    # Cumulative scale over ZOOM_WINDOW_FRAMES. Cut frames are reset to 1.0 so a
    # hard cut can never be mistaken for a zoom.
    scale_series = [
        1.0 if _is_shot_cut(rec["mad"], adaptive_cut_thresh, rec["inlier_ratio"])
        else rec["scale"]
        for rec in frame_records
    ]
    cumulative_scale = [1.0]
    for value in scale_series:
        cumulative_scale.append(cumulative_scale[-1] * value)

    def _window_scale(index: int) -> float:
        start = max(0, index - ZOOM_WINDOW_FRAMES + 1)
        base = cumulative_scale[start]
        return (cumulative_scale[index + 1] / base) if base else 1.0

    # Classify frame-by-frame
    camera_intervals: list[MotionInterval] = []
    focus_intervals: list[MotionInterval] = []

    current_camera_state = "static"
    current_camera_mag = "n/a"
    cam_start = 0.0
    last_transition_time = float("-inf")

    current_focus_state = "sharp"
    current_focus_mag = "n/a"
    focus_start = 0.0

    for index, rec in enumerate(frame_records):
        t = rec["time_sec"]
        is_cut = _is_shot_cut(rec["mad"], adaptive_cut_thresh, rec["inlier_ratio"])
        if is_cut:
            last_transition_time = t

        # Camera state evaluation
        if is_cut:
            cam_state = "static"
            cam_mag = "n/a"
        else:
            prev = frame_records[index - 1] if index > 0 else None
            smooth = prev is not None and (
                abs(rec["scale"] - prev["scale"]) <= SMOOTH_SCALE_STEP
                and abs(rec["dx"] - prev["dx"]) <= SMOOTH_PX_STEP
                and abs(rec["dy"] - prev["dy"]) <= SMOOTH_PX_STEP
            )
            zoom_dev = _window_scale(index) - 1.0
            quiet = (t - last_transition_time) > TRANSITION_QUIET_SEC

            if smooth and quiet and abs(zoom_dev) > ZOOM_CUMULATIVE_THRESHOLD:
                cam_state = "zoom_in" if zoom_dev > 0 else "zoom_out"
                magnitude = abs(zoom_dev)
                cam_mag = "pronounced" if magnitude > 0.10 else ("moderate" if magnitude > 0.06 else "subtle")
            elif smooth and quiet and abs(rec["dx"]) >= PAN_THRESHOLD_PX:
                cam_state = "pan"
                cam_mag = "pronounced" if abs(rec["dx"]) > 12.0 else "moderate"
            elif smooth and quiet and abs(rec["dy"]) >= PAN_THRESHOLD_PX:
                cam_state = "tilt"
                cam_mag = "pronounced" if abs(rec["dy"]) > 12.0 else "moderate"
            else:
                cam_state = "static"
                cam_mag = "n/a"

        # Focus state evaluation (Laplacian edge sharpness)
        if rec["lap_var"] < 50.0:
            f_state = "soft_focus"
            f_mag = "pronounced" if rec["lap_var"] < 25.0 else "subtle"
        else:
            f_state = "sharp"
            f_mag = "n/a"

        # Group continuous camera states
        if cam_state != current_camera_state or cam_mag != current_camera_mag:
            min_duration = (
                MIN_CAMERA_INTERVAL_SEC
                if current_camera_state in ("zoom_in", "zoom_out")
                else MIN_PAN_INTERVAL_SEC
            )
            if t - cam_start >= min_duration:
                camera_intervals.append(MotionInterval(
                    category="CAMERA",
                    start_sec=round(cam_start, 3),
                    end_sec=round(t, 3),
                    value=current_camera_state,
                    magnitude=current_camera_mag,
                    confidence=0.92 if current_camera_state != "static" else 0.95,
                    description=f"Camera framing {current_camera_state} ({current_camera_mag})",
                    source="OpenCV_OpticalFlow"
                ))
            current_camera_state = cam_state
            current_camera_mag = cam_mag
            cam_start = t

        # Group continuous focus states
        if f_state != current_focus_state or f_mag != current_focus_mag:
            if t - focus_start >= 0.2:
                focus_intervals.append(MotionInterval(
                    category="FOCUS",
                    start_sec=round(focus_start, 3),
                    end_sec=round(t, 3),
                    value=current_focus_state,
                    magnitude=current_focus_mag,
                    confidence=0.90 if current_focus_state != "sharp" else 0.95,
                    description=f"Optical focus {current_focus_state} ({current_focus_mag})",
                    source="OpenCV_Laplacian"
                ))
            current_focus_state = f_state
            current_focus_mag = f_mag
            focus_start = t

    # Append trailing intervals
    trailing_min = (
        MIN_CAMERA_INTERVAL_SEC
        if current_camera_state in ("zoom_in", "zoom_out")
        else MIN_PAN_INTERVAL_SEC
    )
    if duration_sec - cam_start > trailing_min:
        camera_intervals.append(MotionInterval(
            category="CAMERA",
            start_sec=round(cam_start, 3),
            end_sec=round(duration_sec, 3),
            value=current_camera_state,
            magnitude=current_camera_mag,
            confidence=0.95,
            description=f"Camera framing {current_camera_state} ({current_camera_mag})",
            source="OpenCV_OpticalFlow"
        ))

    if duration_sec - focus_start > 0.1:
        focus_intervals.append(MotionInterval(
            category="FOCUS",
            start_sec=round(focus_start, 3),
            end_sec=round(duration_sec, 3),
            value=current_focus_state,
            magnitude=current_focus_mag,
            confidence=0.95,
            description=f"Optical focus {current_focus_state} ({current_focus_mag})",
            source="OpenCV_Laplacian"
        ))

    return camera_intervals, focus_intervals
