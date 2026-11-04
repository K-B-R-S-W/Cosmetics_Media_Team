"""preprocessor/qc_candidates.py — CANDIDATE detectors (measure only, never an issue).

P5 Part 1 STEP 5. These three detectors are NOT in ``run_qc_checks`` and are NOT
enabled in ``backend/qc_thresholds.json``: they only measure and report, so they
can be judged before anyone trusts them with an editor's time.

  (a) ``stray_frame``        — an A-B-A pattern: one frame that differs from both
                               its neighbours while the neighbours agree.
  (b) ``brightness_flicker`` — repeated one-to-few-frame luminance spikes.
  (c) ``focus_hunting``      — sharp -> soft -> sharp twice inside 5 s, away from
                               the first and last 3 s (transitions live there).

A detector that cannot measure returns an empty result; nothing here raises out
of ``run_candidate_detectors``.
"""

from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Any

import numpy as np

logger = logging.getLogger("preprocessor.qc_candidates")

CANDIDATE_CHECK_IDS = ("stray_frame", "brightness_flicker", "focus_hunting")

SCAN_WIDTH = 480
IGNORE_HEAD_SEC = 3.0
IGNORE_TAIL_SEC = 3.0

DEFAULTS: dict[str, dict[str, float]] = {
    "stray_frame": {
        "neighbour_diff": 8.0,   # mean abs difference (0-255) that counts as "different"
        "skip_diff": 2.0,        # the two neighbours must agree within this
    },
    "brightness_flicker": {
        "window_sec": 1.0,
        "spike_levels": 12.0,    # luminance levels away from the local median
        "max_spike_frames": 6,   # a fade is longer than this, so it is not a flicker
        "min_events": 3,
    },
    "focus_hunting": {
        "soft_laplacian": 50.0,
        "min_soft_sec": 0.3,
        "max_soft_sec": 2.0,
        "window_sec": 5.0,
    },
}


def _settings(check_id: str, config: dict[str, Any] | None) -> dict[str, float]:
    values = dict(DEFAULTS[check_id])
    entry = ((config or {}).get("checks") or {}).get(check_id) if isinstance(config, dict) else None
    thresholds = entry.get("thresholds") if isinstance(entry, dict) else None
    if isinstance(thresholds, dict):
        for key, value in thresholds.items():
            try:
                values[key] = float(value)
            except (TypeError, ValueError):
                continue
    return values


def scan_frames(video_path: str | Path, width: int = SCAN_WIDTH) -> dict[str, Any]:
    """One decode pass: luminance, sharpness and neighbour differences per frame."""
    import cv2

    capture = cv2.VideoCapture(str(video_path))
    if not capture.isOpened():
        raise RuntimeError(f"OpenCV could not open the video: {video_path}")
    fps = float(capture.get(cv2.CAP_PROP_FPS) or 0.0) or 25.0
    luminance: list[float] = []
    sharpness: list[float] = []
    diff_prev: list[float] = []
    diff_skip: list[float] = []
    previous: np.ndarray | None = None
    before_previous: np.ndarray | None = None
    try:
        while True:
            ok, frame = capture.read()
            if not ok:
                break
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            height = max(1, int(round(gray.shape[0] * width / max(gray.shape[1], 1))))
            small = cv2.resize(gray, (width, height), interpolation=cv2.INTER_AREA)
            luminance.append(float(np.mean(gray)))
            sharpness.append(float(cv2.Laplacian(small, cv2.CV_64F).var()))
            if previous is not None:
                diff_prev.append(float(np.mean(cv2.absdiff(small, previous))))
            else:
                diff_prev.append(0.0)
            if before_previous is not None:
                diff_skip.append(float(np.mean(cv2.absdiff(small, before_previous))))
            else:
                diff_skip.append(0.0)
            before_previous, previous = previous, small
    finally:
        capture.release()
    return {
        "fps": fps,
        "frames": len(luminance),
        "duration": len(luminance) / fps if fps else 0.0,
        "luminance": luminance,
        "sharpness": sharpness,
        "diff_prev": diff_prev,
        "diff_skip": diff_skip,
    }


def find_stray_frames(scan: dict[str, Any], settings: dict[str, float]) -> list[dict[str, Any]]:
    """A-B-A: frame k-1 differs from k-2 and k, while k-2 and k agree."""
    big = settings["neighbour_diff"]
    small = settings["skip_diff"]
    fps = scan["fps"] or 25.0
    events: list[dict[str, Any]] = []
    for index in range(2, scan["frames"]):
        if (
            scan["diff_prev"][index] >= big
            and scan["diff_prev"][index - 1] >= big
            and scan["diff_skip"][index] <= small
        ):
            events.append({
                "start_sec": round((index - 1) / fps, 3),
                "end_sec": round(index / fps, 3),
            })
    return events


def find_brightness_flicker(scan: dict[str, Any], settings: dict[str, float]) -> list[dict[str, Any]]:
    """Short luminance spikes away from the local median, repeated min_events times."""
    luminance = np.asarray(scan["luminance"], dtype=np.float64)
    if luminance.size == 0:
        return []
    fps = scan["fps"] or 25.0
    half = max(int(round(settings["window_sec"] * fps / 2)), 1)
    spikes: list[int] = []
    for index in range(luminance.size):
        low, high = max(index - half, 0), min(index + half + 1, luminance.size)
        median = float(np.median(luminance[low:high]))
        if abs(luminance[index] - median) >= settings["spike_levels"]:
            spikes.append(index)
    groups: list[list[int]] = []
    for index in spikes:
        if groups and index == groups[-1][-1] + 1:
            groups[-1].append(index)
        else:
            groups.append([index])
    events = [
        {
            "start_sec": round(group[0] / fps, 3),
            "end_sec": round((group[-1] + 1) / fps, 3),
            "frames": len(group),
        }
        for group in groups
        if len(group) <= settings["max_spike_frames"]
    ]
    return events if len(events) >= int(settings["min_events"]) else []


def find_focus_hunting(scan: dict[str, Any], settings: dict[str, float]) -> list[dict[str, Any]]:
    """Two short soft dips between sharp footage inside 5 s, away from the ends."""
    sharpness = np.asarray(scan["sharpness"], dtype=np.float64)
    if sharpness.size == 0:
        return []
    fps = scan["fps"] or 25.0
    duration = scan["duration"]
    per_second: dict[int, list[float]] = {}
    for index, value in enumerate(sharpness):
        per_second.setdefault(int(index / fps), []).append(float(value))
    soft_seconds = sorted(
        second for second, values in per_second.items()
        if float(np.median(values)) < settings["soft_laplacian"]
    )
    runs: list[list[int]] = []
    for second in soft_seconds:
        if runs and second == runs[-1][-1] + 1:
            runs[-1].append(second)
        else:
            runs.append([second])
    dips = [
        (run[0], run[-1] + 1)
        for run in runs
        if settings["min_soft_sec"] <= len(run) <= settings["max_soft_sec"]
        and run[0] >= IGNORE_HEAD_SEC and run[-1] + 1 <= duration - IGNORE_TAIL_SEC
    ]
    events: list[dict[str, Any]] = []
    for index in range(len(dips) - 1):
        first, second = dips[index], dips[index + 1]
        if second[0] - first[1] <= settings["window_sec"]:
            events.append({
                "start_sec": round(float(first[0]), 3),
                "end_sec": round(float(second[1]), 3),
                "dips": 2,
            })
    return events


def run_candidate_detectors(video_path: str | Path,
                            config: dict[str, Any] | None = None) -> dict[str, Any]:
    """Measure all three candidates on one file. Never raises, never creates an issue."""
    started = time.perf_counter()
    result: dict[str, Any] = {
        "stray_frame": [],
        "brightness_flicker": [],
        "focus_hunting": [],
        "seconds": 0.0,
        "error": None,
    }
    try:
        scan = scan_frames(video_path)
    except Exception as exc:  # noqa: BLE001 - a candidate must never break a run
        logger.warning("Candidate scan failed for %s: %s", video_path, exc)
        result["error"] = f"{type(exc).__name__}: {exc}"
        result["seconds"] = round(time.perf_counter() - started, 3)
        return result
    result["stray_frame"] = find_stray_frames(scan, _settings("stray_frame", config))
    result["brightness_flicker"] = find_brightness_flicker(
        scan, _settings("brightness_flicker", config))
    result["focus_hunting"] = find_focus_hunting(scan, _settings("focus_hunting", config))
    result["seconds"] = round(time.perf_counter() - started, 3)
    result["frames"] = scan["frames"]
    return result


