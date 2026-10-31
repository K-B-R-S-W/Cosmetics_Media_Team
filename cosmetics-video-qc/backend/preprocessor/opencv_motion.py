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

        frame_records.append({
            "frame": frame_idx,
            "time_sec": frame_idx / fps,
            "mad": mad,
            "lap_var": lap_var,
            "dx": dx,
            "dy": dy,
            "scale": scale,
        })
        prev_gray = curr_gray

    cap.release()

    if not frame_records:
        return [], []

    # Adaptive MAD cut detection
    all_mads = [r["mad"] for r in frame_records]
    median_mad = float(np.median(all_mads))
    adaptive_cut_thresh = cut_threshold if cut_threshold > 0.0 else max(median_mad * 5.0, 15.0)

    # Classify frame-by-frame
    camera_intervals: list[MotionInterval] = []
    focus_intervals: list[MotionInterval] = []

    current_camera_state = "static"
    current_camera_mag = "n/a"
    cam_start = 0.0

    current_focus_state = "sharp"
    current_focus_mag = "n/a"
    focus_start = 0.0

    for rec in frame_records:
        t = rec["time_sec"]
        is_cut = rec["mad"] > adaptive_cut_thresh

        # Camera state evaluation
        if is_cut:
            cam_state = "static"
            cam_mag = "n/a"
        else:
            scale_dev = rec["scale"] - 1.0
            if scale_dev > 0.008:
                cam_state = "zoom_in"
                cam_mag = "pronounced" if scale_dev > 0.025 else ("moderate" if scale_dev > 0.015 else "subtle")
            elif scale_dev < -0.008:
                cam_state = "zoom_out"
                cam_mag = "pronounced" if scale_dev < -0.025 else ("moderate" if scale_dev < -0.015 else "subtle")
            elif abs(rec["dx"]) > 4.0:
                cam_state = "pan"
                cam_mag = "pronounced" if abs(rec["dx"]) > 12.0 else "moderate"
            elif abs(rec["dy"]) > 4.0:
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
            if t - cam_start >= 0.2:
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
    if duration_sec - cam_start > 0.1:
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
