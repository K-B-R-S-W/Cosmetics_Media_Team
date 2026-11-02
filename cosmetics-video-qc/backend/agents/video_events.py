"""
agents/video_events.py — dedicated whole-video camera-movement / transition pass (P3.2).

This is deliberately a separate Gemini call from the multi-category visual QC
review: a forced taxonomy made every model miss short zooms (section 3 lessons).
The prompt asks only for camera movement and editorial transitions/effects over
the whole video, with timestamps in seconds.

Validation never invents data: events outside the video, with an end before the
start, or with an unknown type are dropped and reported as warnings.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from agents.base import call_gemini
from agents.event_extractor import VisualEvent

logger = logging.getLogger("agents.video_events")

PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "video_events_prompt.txt"
_PROMPT_TEMPLATE = PROMPT_PATH.read_text(encoding="utf-8")

CAMERA_TYPES = {"zoom_in", "zoom_out", "pan", "tilt", "handheld_shake", "dolly"}
EDITORIAL_TYPES = {"hard_cut", "jump_cut", "flash", "glitch", "fade", "whip"}
EFFECT_TYPES = {"speed_ramp", "overlay"}
VALID_TYPES = CAMERA_TYPES | EDITORIAL_TYPES | EFFECT_TYPES

CATEGORY_BY_TYPE = {
    **{t: "CAMERA_MOTION" for t in CAMERA_TYPES},
    **{t: "EDITORIAL_TRANSITION" for t in EDITORIAL_TYPES},
    **{t: "EFFECT" for t in EFFECT_TYPES},
}

# Rounding tolerance: the model reports one decimal place.
END_TOLERANCE_SEC = 0.5


class VideoEventsParseError(ValueError):
    """The model output was neither a wrapper with `events` nor a bare list."""


def _normalise_type(value: Any) -> str:
    text = str(value or "").strip().lower()
    return "_".join(text.replace("-", " ").replace("/", " ").split())


def _to_float(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def parse_video_events(payload: Any, duration_sec: float) -> tuple[list[VisualEvent], list[str]]:
    """Validate the model output into VisualEvents.

    Accepts {"events": [...]} or a bare list. Raises VideoEventsParseError when
    the shape is wrong, so callers never get a silent empty list.
    """
    if isinstance(payload, dict):
        raw_events = payload.get("events")
    elif isinstance(payload, list):
        raw_events = payload
    else:
        raise VideoEventsParseError("video events response must be an object with 'events' or a list")
    if not isinstance(raw_events, list):
        raise VideoEventsParseError("video events response has no 'events' list")

    events: list[VisualEvent] = []
    warnings: list[str] = []
    duration = float(duration_sec or 0.0)

    for index, raw in enumerate(raw_events):
        if not isinstance(raw, dict):
            warnings.append(f"event {index}: not an object, dropped")
            continue

        event_type = _normalise_type(raw.get("type"))
        if event_type not in VALID_TYPES:
            warnings.append(f"event {index}: unknown type {raw.get('type')!r}, dropped")
            continue

        start = _to_float(raw.get("start_s"))
        end = _to_float(raw.get("end_s"))
        if start is None or end is None:
            warnings.append(f"event {index} ({event_type}): missing start_s/end_s, dropped")
            continue
        if start < 0 or end < start:
            warnings.append(f"event {index} ({event_type}): invalid range {start}-{end}, dropped")
            continue
        if duration > 0 and (start > duration or end > duration + END_TOLERANCE_SEC):
            warnings.append(
                f"event {index} ({event_type}): {start}-{end}s outside the {duration:.2f}s video, dropped"
            )
            continue
        if duration > 0:
            end = min(end, duration)

        category = CATEGORY_BY_TYPE[event_type]
        confidence = _to_float(raw.get("confidence"))
        confidence = 0.0 if confidence is None else max(0.0, min(1.0, confidence))

        events.append(VisualEvent(
            category=category,
            start_sec=round(start, 3),
            end_sec=round(end, 3),
            description=str(raw.get("description") or "").strip(),
            confidence=confidence,
            raw_text=str(raw),
            is_editorial_effect=category in ("EDITORIAL_TRANSITION", "EFFECT"),
            event_type=event_type,
        ))

    return events, warnings


def _attach_opencv_evidence(events: list[VisualEvent], opencv_intervals: list[Any]) -> None:
    """Attach the overlapping OpenCV motion interval as deterministic evidence."""
    if not opencv_intervals:
        return
    for event in events:
        overlaps = [
            interval for interval in opencv_intervals
            if float(getattr(interval, "start_sec", 0.0)) < event.end_sec
            and float(getattr(interval, "end_sec", 0.0)) > event.start_sec
        ]
        if not overlaps:
            continue
        best = max(overlaps, key=lambda i: float(getattr(i, "confidence", 0.0)))
        event.evidence = {
            "opencv_value": getattr(best, "value", None),
            "opencv_magnitude": getattr(best, "magnitude", None),
            "opencv_confidence": getattr(best, "confidence", None),
            "opencv_start_sec": getattr(best, "start_sec", None),
            "opencv_end_sec": getattr(best, "end_sec", None),
            "opencv_source": getattr(best, "source", None),
        }


def extract_video_events(
    video,
    duration_sec: float,
    opencv_intervals: list[Any] | None = None,
) -> dict[str, Any]:
    """Run the dedicated camera/transition pass over the whole video.

    Returns {"events": [VisualEvent], "warnings": [...], "degraded": False}.
    Raises VideoEventsParseError / GeminiResponseError on unusable output.
    """
    prompt = _PROMPT_TEMPLATE.format(duration_sec=f"{float(duration_sec or 0.0):.1f}")
    payload = call_gemini(prompt, video=video, stage="vision")
    events, warnings = parse_video_events(payload, duration_sec)
    _attach_opencv_evidence(events, opencv_intervals or [])
    logger.info("Whole-video pass: %d event(s), %d dropped", len(events), len(warnings))
    return {"events": events, "warnings": warnings, "degraded": False}
