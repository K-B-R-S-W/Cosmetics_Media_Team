"""eval/opencv_camera_check.py — OpenCV camera-motion baseline (P3.2 gate).

Runs ONLY ``preprocessor.opencv_motion.analyze_camera_and_focus_opencv``: no
Gemini call, no database, no cost. It prints the wall-clock time (and seconds
per minute of video) and compares the deterministic camera intervals with the
golden events in ``eval/ground_truth/golden_expected.json``.

Usage:
    python eval/opencv_camera_check.py                 # golden camera video + checks
    python eval/opencv_camera_check.py --video "blur heavy.mp4"   # intervals + timing only

Exit code: 0 when every ``detect`` event is found and no
``must_not_be_camera_motion`` event overlaps a camera interval, 1 otherwise.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from preprocessor.extract_frames import get_video_duration  # noqa: E402
from preprocessor.opencv_motion import analyze_camera_and_focus_opencv  # noqa: E402
from preprocessor import opencv_motion as motion  # noqa: E402

GOLDEN_JSON = Path(__file__).resolve().parent / "ground_truth" / "golden_expected.json"
VIDEO_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"


def _normalise(value: str) -> str:
    return "_".join(str(value).strip().lower().replace("-", " ").split())


def camera_intervals(intervals: list) -> list:
    """Camera intervals that are not 'static' (focus intervals are ignored)."""
    return [
        interval for interval in intervals
        if getattr(interval, "category", "") == "CAMERA"
        and _normalise(getattr(interval, "value", "")) != "static"
    ]


def _best_match(intervals: list, expected: dict, tolerance: float):
    wanted = _normalise(expected.get("type", ""))
    candidates = [
        interval for interval in intervals
        if _normalise(interval.value) == wanted
        and interval.start_sec <= float(expected["end_s"]) + tolerance
        and interval.end_sec >= float(expected["start_s"]) - tolerance
    ]
    if not candidates:
        return None
    return min(candidates, key=lambda i: abs(i.start_sec - float(expected["start_s"])))


def run_once(video_path: Path) -> tuple[list, list, float]:
    start = time.perf_counter()
    camera, focus = analyze_camera_and_focus_opencv(video_path)
    elapsed = time.perf_counter() - start
    return camera, focus, elapsed


def print_thresholds() -> None:
    print("thresholds: "
          f"zoom_window_frames={motion.ZOOM_WINDOW_FRAMES} "
          f"zoom_cumulative={motion.ZOOM_CUMULATIVE_THRESHOLD} "
          f"pan_px={motion.PAN_THRESHOLD_PX} "
          f"min_camera_interval={motion.MIN_CAMERA_INTERVAL_SEC}s")


def print_timing(elapsed: float, duration_sec: float) -> None:
    per_minute = (elapsed / (duration_sec / 60.0)) if duration_sec else 0.0
    print(f"wall clock: {elapsed:.2f}s for {duration_sec:.1f}s of video "
          f"({per_minute:.1f}s per minute of video)")


def print_intervals(intervals: list) -> None:
    if not intervals:
        print("non-static camera intervals: none")
        return
    print(f"non-static camera intervals: {len(intervals)}")
    for interval in intervals:
        print(f"  {interval.start_sec:6.2f}-{interval.end_sec:6.2f}s  "
              f"{interval.value:<14s} {interval.magnitude:<10s} conf={interval.confidence:.2f}")


def check_video(video: dict, tolerances: dict) -> int:
    name = video["file"]
    path = VIDEO_DIR / name
    if not path.exists():
        print(f"Video not found: {path}")
        return 1

    match_tolerance = float(tolerances.get("camera_event_match", 1.5))
    margin = float(tolerances.get("transition_exclusion_margin", 0.8))

    print("=" * 90)
    print(f"Video: {name}")
    print_thresholds()
    camera, _focus, elapsed = run_once(path)
    print_timing(elapsed, float(video.get("duration_s") or 0.0))
    moving = camera_intervals(camera)
    print_intervals(moving)

    detect = [e for e in video.get("events", []) if e.get("check") == "detect"]
    forbidden = [e for e in video.get("events", []) if e.get("check") == "must_not_be_camera_motion"]
    report_only = [e for e in video.get("events", []) if e.get("check") == "report_only"]

    print("\ndetect events:")
    detected = 0
    for expected in detect:
        found = _best_match(moving, expected, match_tolerance)
        if found:
            detected += 1
            error = abs(found.start_sec - float(expected["start_s"]))
            print(f"  FOUND   {expected['id']:<18s} {expected['type']:<12s} "
                  f"golden {expected['start_s']}-{expected['end_s']}s -> "
                  f"{found.start_sec:.2f}-{found.end_sec:.2f}s (error {error:.2f}s)")
        else:
            print(f"  MISSING {expected['id']:<18s} {expected['type']:<12s} "
                  f"golden {expected['start_s']}-{expected['end_s']}s "
                  f"(no {expected['type']} within +/-{match_tolerance}s)")

    print("\nmust_not_be_camera_motion events:")
    failed_forbidden = 0
    for expected in forbidden:
        window_start = float(expected["start_s"]) - margin
        window_end = float(expected["end_s"]) + margin
        overlapping = [
            i for i in moving
            if i.start_sec < window_end and i.end_sec > window_start
        ]
        if overlapping:
            failed_forbidden += 1
            listed = ", ".join(f"{i.value} {i.start_sec:.2f}-{i.end_sec:.2f}s" for i in overlapping)
            print(f"  FAILED  {expected['id']:<18s} golden {expected['start_s']}-{expected['end_s']}s -> {listed}")
        else:
            print(f"  clean   {expected['id']:<18s} golden {expected['start_s']}-{expected['end_s']}s")

    print("\nreport_only events (informational):")
    for expected in report_only:
        found = _best_match(moving, expected, match_tolerance)
        print(f"  {'found' if found else 'not found'}  {expected['id']:<18s} "
              f"{expected['type']:<10s} golden {expected['start_s']}-{expected['end_s']}s")

    print(f"\nRESULT: detect {detected}/{len(detect)}  must_not FAILED {failed_forbidden}/{len(forbidden)}  "
          f"time {elapsed:.2f}s")
    return 0 if detected == len(detect) and failed_forbidden == 0 else 1


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="OpenCV camera-motion baseline")
    parser.add_argument("--video", help="video file name inside Test/ALL VIDEOS (no ground truth)")
    args = parser.parse_args()

    if args.video:
        path = VIDEO_DIR / args.video
        if not path.exists():
            print(f"Video not found: {path}")
            return 1
        print(f"Video: {args.video}")
        print_thresholds()
        try:
            duration = get_video_duration(str(path))
        except Exception:
            duration = 0.0
        camera, _focus, elapsed = run_once(path)
        print_timing(elapsed, duration)
        print_intervals(camera_intervals(camera))
        return 0

    with open(GOLDEN_JSON, encoding="utf-8") as handle:
        data = json.load(handle)
    tolerances = data.get("tolerances_s") or {}
    return check_video(data["videos"][0], tolerances)


if __name__ == "__main__":
    raise SystemExit(main())
