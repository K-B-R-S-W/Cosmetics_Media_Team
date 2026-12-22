"""A small marked picture for each on-screen text issue (no AI, best effort).

The picture is stored ONCE in ``artifacts.issue_images`` ({key: data URI}); the issue
evidence only carries the key. A failure here never affects the job or the issue.
"""

from __future__ import annotations

import base64
import io
import logging
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

from preprocessor.frame_grab import box_pixels, grab_frame

logger = logging.getLogger("preprocessor.issue_images")

MAX_IMAGES = 10
IMAGE_WIDTH_PX = 480
IMAGE_MAX_BYTES = 40_000
JPEG_QUALITIES = (78, 65, 52, 40)
OUTLINE = (239, 68, 68)
# Skip when the worker's hard limit is close: the report matters more than pictures.
MIN_REMAINING_SEC = 240.0


def marked_image(frame: Image.Image, box: Any) -> str | None:
    """The frame at 480 px wide with ``box`` outlined, as a JPEG data URI."""
    height = max(1, round(frame.height * IMAGE_WIDTH_PX / frame.width))
    small = frame.convert("RGB").resize((IMAGE_WIDTH_PX, height), Image.LANCZOS)
    pixels = box_pixels(box, small.size, pad_x=0.012, pad_y=0.15)
    if pixels is None:
        return None
    left, top, right, bottom = pixels
    draw = ImageDraw.Draw(small)
    # A white line around the red one stays visible on any background.
    draw.rectangle((left - 1, top - 1, right, bottom), outline="white", width=5)
    draw.rectangle((left, top, right - 1, bottom - 1), outline=OUTLINE, width=3)
    for quality in JPEG_QUALITIES:
        buffer = io.BytesIO()
        small.save(buffer, "JPEG", quality=quality, optimize=True)
        if buffer.tell() <= IMAGE_MAX_BYTES or quality == JPEG_QUALITIES[-1]:
            return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
    return None


def attach_issue_images(
    video_path: str | Path,
    issues: list[dict[str, Any]],
    *,
    remaining_sec: float | None = None,
) -> dict[str, str]:
    """Add ``image_key`` to the issues that show something; return the pictures."""
    if remaining_sec is not None and remaining_sec < MIN_REMAINING_SEC:
        logger.info("Issue pictures skipped: %.0f s left in the job", remaining_sec)
        return {}
    images: dict[str, str] = {}
    for issue in issues:
        try:
            values = (issue.get("evidence") or {}).get("values") or {}
            box, ts = values.get("box_2d"), values.get("view_ts")
            if not box or ts is None:
                continue  # a whole-video issue (loudness, resolution) has no picture
            key = f"{float(ts):.2f}:" + ",".join(f"{float(side):.3f}" for side in box)
            if key not in images:
                if len(images) >= MAX_IMAGES:
                    continue
                frame = grab_frame(video_path, float(ts))
                picture = marked_image(frame, box) if frame is not None else None
                if picture is None:
                    continue
                images[key] = picture
            values["image_key"] = key
        except Exception as exc:  # noqa: BLE001 - a picture is never worth a report
            logger.warning("Issue picture failed: %s: %s", type(exc).__name__, exc)
    return images
