"""
preprocessor/extract_frames.py

Extracts 5-10 keyframes from a video using ffmpeg, one every 3-5 seconds.
Returns a list of {"timestamp_sec": float, "path": str} dicts — matches the
Preprocessor output contract in design/02_agent_io_contracts.md.

ffmpeg must be on PATH (or FFMPEG_PATH env var set to the executable).
"""

import math
import os
import subprocess

from worker.subprocess_flags import no_window_creationflags

_default_frames = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "frames")
FRAMES_DIR = os.getenv("FRAMES_DIR", _default_frames)
FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")
FFPROBE_BIN = os.getenv("FFPROBE_PATH", "ffprobe")

# One frame every N seconds.  Keeps frame count between 5-10 for most reels.
FRAME_INTERVAL_SEC = 3


def _get_duration(video_path: str) -> float:
    """Use ffprobe to get video duration in seconds."""
    result = subprocess.run(
        [
            FFPROBE_BIN,
            "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            video_path,
        ],
        capture_output=True,
        text=True,
        check=True,
        creationflags=no_window_creationflags(),
    )
    return float(result.stdout.strip())


def extract_keyframes(video_path: str) -> list[dict]:
    """
    Extracts keyframes from video_path into a subdirectory under FRAMES_DIR,
    named by the video's basename (without extension).

    Returns:
        [{"timestamp_sec": float, "path": str}, ...]
    """
    video_id = os.path.splitext(os.path.basename(video_path))[0]
    out_dir = os.path.join(FRAMES_DIR, video_id)
    os.makedirs(out_dir, exist_ok=True)

    duration = _get_duration(video_path)

    # Build timestamp list: 0, interval, 2*interval, ... up to duration
    # Clamp so we don't try to extract a frame past the end of the video.
    timestamps = [
        round(t, 2)
        for t in (i * FRAME_INTERVAL_SEC for i in range(math.ceil(duration / FRAME_INTERVAL_SEC)))
        if t < duration
    ]
    if timestamps and duration - timestamps[-1] > 1.0:
        timestamps.append(round(duration - 0.5, 2))
    elif not timestamps and duration > 0:
        timestamps.append(0.0)

    frames = []
    for ts in timestamps:
        out_path = os.path.join(out_dir, f"frame_{ts:.2f}.jpg")
        subprocess.run(
            [
                FFMPEG_BIN,
                "-y",
                "-ss", str(ts),
                "-i", video_path,
                "-frames:v", "1",
                "-q:v", "2",
                out_path,
            ],
            capture_output=True,
            check=True,
            creationflags=no_window_creationflags(),
        )
        if os.path.exists(out_path):
            frames.append({"timestamp_sec": ts, "path": out_path})

    if not frames:
        raise RuntimeError(f"extract_keyframes: no frames extracted from {video_path!r}")

    return frames


def get_video_duration(video_path: str) -> float:
    """Public wrapper around the ffprobe duration probe (seconds)."""
    return _get_duration(video_path)


def extract_frame_at(video_path: str, timestamp_sec: float) -> str:
    """Extract a single frame at timestamp_sec; used as evidence for a finding.

    Returns the JPEG path (same folder as the keyframes). Raises if ffmpeg
    cannot produce the frame, so callers never attach a fake evidence path.
    """
    video_id = os.path.splitext(os.path.basename(video_path))[0]
    out_dir = os.path.join(FRAMES_DIR, video_id)
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, f"evidence_{float(timestamp_sec):.2f}.jpg")
    subprocess.run(
        [
            FFMPEG_BIN,
            "-y",
            "-ss", str(timestamp_sec),
            "-i", video_path,
            "-frames:v", "1",
            "-q:v", "2",
            out_path,
        ],
        capture_output=True,
        check=True,
        creationflags=no_window_creationflags(),
    )
    if not os.path.exists(out_path):
        raise RuntimeError(f"extract_frame_at: no frame produced at {timestamp_sec}s")
    return out_path


def extract_camera_chunked_frames(
    video_path: str,
    fps: float = 24.0,
    window_sec: float = 12.0,
    overlap_sec: float = 3.0
) -> list[dict]:
    """
    Extracts high-density frames at fps=24 (Master Spec §8) for chunked camera motion analysis.
    Ensures short (~0.2s) zoom events have adequate frame density to be anchored.
    """
    video_id = os.path.splitext(os.path.basename(video_path))[0]
    out_dir = os.path.join(FRAMES_DIR, f"{video_id}_fps{int(fps)}")
    os.makedirs(out_dir, exist_ok=True)

    duration = _get_duration(video_path)
    stride = max(0.1, window_sec - overlap_sec)
    windows = []
    start = 0.0
    while start < duration:
        end = min(start + window_sec, duration)
        windows.append((start, end))
        if end >= duration:
            break
        start += stride

    chunk_records = []
    for idx, (w_start, w_end) in enumerate(windows):
        chunk_path = os.path.join(out_dir, f"chunk_{idx:03d}_{w_start:.1f}_{w_end:.1f}.mp4")
        subprocess.run(
            [
                FFMPEG_BIN,
                "-y",
                "-ss", str(w_start),
                "-to", str(w_end),
                "-i", video_path,
                "-r", str(fps),
                "-c:v", "libx264",
                "-preset", "ultrafast",
                "-crf", "26",
                "-an",
                chunk_path,
            ],
            capture_output=True,
            check=True,
            creationflags=no_window_creationflags(),
        )
        if os.path.exists(chunk_path):
            chunk_records.append({
                "window_idx": idx,
                "start_sec": w_start,
                "end_sec": w_end,
                "fps": fps,
                "path": chunk_path
            })

    return chunk_records

