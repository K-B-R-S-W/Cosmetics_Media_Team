"""One full-resolution frame of a video at a caption's time (ffmpeg, no AI)."""

from __future__ import annotations

import io
import logging
import subprocess
from pathlib import Path

from PIL import Image

from preprocessor.qc_checks import FFMPEG_BIN
from worker.subprocess_flags import no_window_creationflags

logger = logging.getLogger("preprocessor.frame_grab")

GRAB_TIMEOUT_SEC = 30
# The OCR stills come from ffmpeg's fps filter at 2 per second, which outputs the LAST
# source frame of each half second: the still named 30.0 s really shows about 30.2 s.
STILL_OFFSET_SEC = 0.2


def grab_frame(video_path: str | Path, timestamp: float) -> Image.Image | None:
    """The frame the OCR read at ``timestamp``; None when it cannot be decoded."""
    for seek in (timestamp + STILL_OFFSET_SEC, timestamp):
        command = [
            FFMPEG_BIN, "-hide_banner", "-nostats", "-v", "error",
            "-ss", f"{max(0.0, seek):.3f}", "-i", str(video_path),
            "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-",
        ]
        try:
            completed = subprocess.run(
                command, capture_output=True, timeout=GRAB_TIMEOUT_SEC,
                creationflags=no_window_creationflags(),
            )
            if completed.returncode == 0 and completed.stdout:
                return Image.open(io.BytesIO(completed.stdout)).convert("RGB")
        except (OSError, subprocess.SubprocessError) as exc:
            logger.warning("Frame at %.1f s could not be read (%s)", timestamp, type(exc).__name__)
            return None
    return None


def box_pixels(
    box: list[float] | tuple[float, ...],
    size: tuple[int, int],
    *,
    pad_x: float = 0.0,
    pad_y: float = 0.0,
) -> tuple[int, int, int, int] | None:
    """[ymin, xmin, ymax, xmax] in 0-1 -> (left, top, right, bottom) in pixels.

    ``pad_x`` is a share of the frame width, ``pad_y`` a share of the box height.
    """
    if not isinstance(box, (list, tuple)) or len(box) != 4:
        return None
    width, height = size
    ymin, xmin, ymax, xmax = (float(value) for value in box)
    grow = (ymax - ymin) * pad_y
    left = max(0, int((xmin - pad_x) * width))
    right = min(width, int((xmax + pad_x) * width + 0.5))
    top = max(0, int((ymin - grow) * height))
    bottom = min(height, int((ymax + grow) * height + 0.5))
    if right - left < 4 or bottom - top < 4:
        return None
    return left, top, right, bottom
