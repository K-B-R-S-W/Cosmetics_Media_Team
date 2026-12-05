"""preprocessor/ocr_facts.py — on-screen text FACTS from Gemini (P5 TEXT Part 2).

Gemini is a SENSOR here, never a judge:

* this module only reports what is visible (raw_text, box, language, legibility,
  clipped_by_edge) plus editing-app watermarks;
* it never creates an issue and never corrects a spelling. Every issue is decided
  by plain code in ``preprocessor/qc_checks.py`` and goes through the single
  ``preprocessor/issue_gate`` boundary like every other QCIssue.

Pipeline (STEP 1):

1. ffmpeg stills at 2 per second, at most 1080 px wide;
2. a still is KEPT only when it differs from the last kept still (mean absolute
   gray difference on a 64 px thumbnail) or 2 s have passed; at most 40 kept;
3. each kept frame carries its SPAN (until the next kept frame, max 2 s), so a
   text that sits still for 3 s is still seen as 3 s of evidence;
4. one Gemini call per kept frame (pool of 5 workers), structured output;
5. a malformed answer fails CLOSED: ``ocr_invalid_shape`` / ``ocr_failure``, no
   facts, the OCR checks are skipped and the job continues.

The prompt is ``backend/prompts/ocr_prompt.txt`` and its hash is the
prompt_version recorded in the audit trail.
"""

from __future__ import annotations

import logging
import math
import os
import tempfile
import threading
import time
from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw

from agents.base import (
    GeminiExhaustedError,
    call_gemini,
    http_status,
    prompt_version,
    resolve_model,
)
from config.api_keys import MissingProviderKeyError
from config.env_numbers import env_float, env_int
from preprocessor.qc_checks import FFMPEG_BIN, _run, probe_media

logger = logging.getLogger("preprocessor.ocr_facts")

BACKEND_ROOT = Path(__file__).resolve().parent.parent
PROMPT_PATH = BACKEND_ROOT / "prompts" / "ocr_prompt.txt"

STAGE = "ocr"
# P5 TEXT Part 2 diagnostic: an OPTIONAL thinking level for the OCR stage only.
# Unset means "do not send a thinking_config", so the behaviour is exactly what it
# was. MINIMAL is deliberately not accepted (this model errors on it).
OCR_THINKING_ENV = "GEMINI_OCR_THINKING_LEVEL"
# gemini-3.1-pro defaults to HIGH, so the level is always sent explicitly by the
# eval; only these two values are accepted and anything else is a clear error.
THINKING_LEVELS = ("MEDIUM", "HIGH")
STILLS_PER_SECOND = 2.0
MAX_KEPT_FRAMES = 200
# Phase 1: OCR reads at most 200 kept frames (keeps every still up to 100 s at 2 fps)
# within OCR_TOTAL_BUDGET_SEC=1200 s. Env-overridable.
OCR_MAX_FRAMES = env_int("OCR_MAX_FRAMES", 200, minimum=1)
MAX_WIDTH_PX = 1080
THUMB_PX = 64
# Mean absolute gray difference (0-255) above which a still is a new picture.
DEDUPE_THRESHOLD = 2.0
MAX_SPAN_SEC = 2.0
MAX_WORKERS = 5
OCR_PARALLEL = env_int("OCR_PARALLEL", 3, minimum=1)
# RUN 4 / Step 4: bounded OCR. The 600 s join budget let one stalled request eat
# the whole sensor (the incident ran the full 600 s with frames=0).
#
# Per request: 45 s. A 1080 px still normally takes ~4-15 s; 45 s is generous for
# the slow tail while keeping a single hung TLS read to under a minute.
# Overall: 240 s. At ~15 s/frame that still covers ~16 of the 40 kept frames (the
# useful on-screen text is front-loaded), and it leaves the rest of the job budget
# intact. Both are env-overridable.
OCR_REQUEST_TIMEOUT_MS = env_int("GEMINI_OCR_REQUEST_TIMEOUT_MS", 90000, minimum=1)
# 1200 s keeps OCR_TIMEOUT_SEC (1320 s) + 300 s margin inside the 1800 s worker job hard timeout.
OCR_TOTAL_BUDGET_SEC = env_float("OCR_TOTAL_BUDGET_SEC", 1200.0, minimum=1.0)
# Frame extraction is a separate, cheap 60 s operation; it must not borrow the
# whole analysis budget.
STILLS_TIMEOUT_SEC = env_float("OCR_STILLS_TIMEOUT_SEC", 60.0, minimum=1.0)
# Backwards-compatible name used by the join() signature and the harness.
OCR_TIMEOUT_SEC = OCR_TOTAL_BUDGET_SEC + OCR_REQUEST_TIMEOUT_MS / 1000.0 + 30.0
# RUN 5g: a per-job dollar ceiling for the OCR sensor, checked after every sheet.
# The measured cost is ~$0.032/sheet at cap 40, so $0.50 (default) is the ceiling the
# owner set: a runaway or a price change stops the sensor instead of spending
# unbounded money. An unparseable or non-positive value falls back to the default
# rather than disabling the guard.
OCR_MAX_COST_USD_DEFAULT = 2.00


def _max_cost_usd() -> float:
    """The configured per-job OCR ceiling; invalid values fail SAFE to the default."""
    raw = (os.getenv("OCR_MAX_COST_USD") or "").strip()
    if not raw:
        return OCR_MAX_COST_USD_DEFAULT
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return OCR_MAX_COST_USD_DEFAULT
    if not math.isfinite(value) or value <= 0:
        return OCR_MAX_COST_USD_DEFAULT
    return value


OCR_MAX_COST_USD = _max_cost_usd()

# The exact warning types the report and the harness look for.
INVALID_SHAPE_WARNING = "ocr_invalid_shape"
FAILURE_WARNING = "ocr_failure"

LANGUAGES = ("en", "si", "other")
LEGIBILITY = ("clear", "partial", "unreadable")
# P5 TEXT Part 2: overlay = added in editing, scene = physically in the footage.
TEXT_KINDS = ("overlay", "scene")

# Structured output schema. Boxes are [ymin, xmin, ymax, xmax]; the documented
# convention is a 0-1000 scale (the parser also accepts 0-1 fractions and pixels).
OCR_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "texts": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "raw_text": {"type": "string"},
                    "box_2d": {"type": "array", "items": {"type": "integer"}},
                    "language": {"type": "string", "enum": list(LANGUAGES)},
                    "legibility": {"type": "string", "enum": list(LEGIBILITY)},
                    "clipped_by_edge": {"type": "boolean"},
                    "text_kind": {"type": "string", "enum": list(TEXT_KINDS)},
                },
                "required": ["raw_text", "box_2d", "language", "legibility",
                             "clipped_by_edge", "text_kind"],
                "propertyOrdering": [
                    "raw_text", "box_2d", "language", "legibility", "clipped_by_edge",
                    "text_kind",
                ],
            },
        },
        "watermarks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "box_2d": {"type": "array", "items": {"type": "integer"}},
                },
                "required": ["name", "box_2d"],
                "propertyOrdering": ["name", "box_2d"],
            },
        },
    },
    "required": ["texts", "watermarks"],
    "propertyOrdering": ["texts", "watermarks"],
}


# RUN 5c: the sheet schema. One entry per occupied cell, each carrying the cell
# number the model saw in the gutter, with boxes relative to THAT cell.
OCR_SHEET_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "cells": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "cell_index": {"type": "integer"},
                    "texts": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "raw_text": {"type": "string"},
                                "box_2d": {"type": "array", "items": {"type": "integer"}},
                                "language": {"type": "string", "enum": list(LANGUAGES)},
                                "legibility": {"type": "string", "enum": list(LEGIBILITY)},
                                "clipped_by_edge": {"type": "boolean"},
                                "text_kind": {"type": "string", "enum": list(TEXT_KINDS)},
                            },
                            "required": ["raw_text", "box_2d", "language", "legibility",
                                         "clipped_by_edge", "text_kind"],
                            "propertyOrdering": [
                                "raw_text", "box_2d", "language", "legibility",
                                "clipped_by_edge", "text_kind",
                            ],
                        },
                    },
                    "watermarks": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": {"type": "string"},
                                "box_2d": {"type": "array", "items": {"type": "integer"}},
                            },
                            "required": ["name", "box_2d"],
                            "propertyOrdering": ["name", "box_2d"],
                        },
                    },
                },
                "required": ["cell_index", "texts", "watermarks"],
                "propertyOrdering": ["cell_index", "texts", "watermarks"],
            },
        },
    },
    "required": ["cells"],
    "propertyOrdering": ["cells"],
}


class OcrInvalidShape(RuntimeError):
    """Gemini answered with something that is not the OCR schema; fail closed."""


class OcrUnavailable(RuntimeError):
    """The OCR sensor could not run at all (no video, no stills, no answer)."""


class OcrCallTimeout(OcrUnavailable):
    """One Gemini request for one frame exceeded its own timeout (Step 4)."""


class OcrBudgetExceeded(OcrUnavailable):
    """The OCR sensor's overall wall-clock budget ran out (Step 4)."""


def load_prompt() -> str:
    """The OCR prompt text (its sha256 prefix is the prompt_version)."""
    return PROMPT_PATH.read_text(encoding="utf-8")


def resolve_thinking_level(value: str | None = None) -> str | None:
    """``GEMINI_OCR_THINKING_LEVEL`` -> MEDIUM or HIGH, or None when unset.

    None means "send no thinking_config at all" (the pre-existing behaviour). Only
    MEDIUM and HIGH are accepted: gemini-3.1-pro defaults to HIGH, LOW is not
    supported by it and MINIMAL is rejected by the API, so any other value is a
    clear error rather than a silent fallback.
    """
    raw = value if value is not None else os.getenv(OCR_THINKING_ENV, "")
    text = str(raw or "").strip().upper()
    if not text:
        return None
    if text not in THINKING_LEVELS:
        raise ValueError(
            f"{OCR_THINKING_ENV} must be one of {', '.join(THINKING_LEVELS)} "
            f"(got {raw!r}); LOW and MINIMAL are not allowed for the OCR stage",
        )
    return text


def ocr_settings(max_frames: int = OCR_MAX_FRAMES) -> dict[str, Any]:
    """Everything that changes what the sensor reads (used by the eval fingerprint)."""
    return {
        "stills_per_second": STILLS_PER_SECOND,
        "max_width_px": MAX_WIDTH_PX,
        "thumb_px": THUMB_PX,
        "dedupe_threshold": DEDUPE_THRESHOLD,
        "max_span_sec": MAX_SPAN_SEC,
        "max_workers": MAX_WORKERS,
        "max_frames": max_frames,
        "thinking_level": resolve_thinking_level() or "unset",
    }


def _warning(warning_type: str, message: str) -> dict[str, Any]:
    return {
        "agent": "ocr",
        "stage": "qc_checks",
        "warning_type": warning_type,
        "message": message,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime()),
    }


def _empty_result(model: str, prompt_hash: str) -> dict[str, Any]:
    return {
        "status": "unavailable",
        "frames": [],
        "frames_failed": [],
        "ocr_sheet_log": [],
        "texts": [],
        "watermarks": [],
        "warnings": [],
        "seconds": 0.0,
        "model": model,
        "prompt_version": prompt_hash,
        "tokens_in": 0,
        "tokens_out": 0,
        "cost_usd": None,
    }


# --------------------------------------------------------------------------- #
# 1-3. stills, de-duplication and spans
# --------------------------------------------------------------------------- #
def extract_stills(video_path: str | Path, work_dir: Path) -> list[tuple[float, Path]]:
    """ffmpeg stills at 2 per second (max 1080 px wide) -> [(timestamp, path)]."""
    work_dir.mkdir(parents=True, exist_ok=True)
    pattern = str(work_dir / "still_%05d.jpg")
    command = [
        FFMPEG_BIN, "-hide_banner", "-nostats", "-v", "error", "-y",
        "-i", str(video_path),
        "-vf", f"fps={STILLS_PER_SECOND:g},scale='min({MAX_WIDTH_PX},iw)':-2",
        "-q:v", "3", pattern,
    ]
    completed = _run(command, timeout=STILLS_TIMEOUT_SEC)
    if completed.returncode != 0:
        raise OcrUnavailable("ffmpeg could not produce stills")
    stills = sorted(work_dir.glob("still_*.jpg"))
    if not stills:
        raise OcrUnavailable("ffmpeg produced no stills")
    return [
        (round(index / STILLS_PER_SECOND, 3), path)
        for index, path in enumerate(stills)
    ]


def _thumbnail(path: Path) -> np.ndarray:
    """64 px gray thumbnail as float32 (the only thing de-duplication looks at)."""
    with Image.open(path) as image:
        small = image.convert("L").resize((THUMB_PX, THUMB_PX), Image.BILINEAR)
        return np.asarray(small, dtype=np.float32)


def _evenly_spaced(kept: list[dict[str, Any]], max_frames: int) -> list[dict[str, Any]]:
    """Pick ``max_frames`` entries spread across ``kept`` by index.

    The first and last are always kept, so the sample spans the whole clip. This is
    deterministic: the same list and cap always give the same picks.

    RUN 5e: this replaces a hard truncation at the cap, which meant a 52 s clip was
    only ever read up to 13 s (24 kept of 104) and every later overlay was
    unreachable by construction.
    """
    if max_frames <= 0 or len(kept) <= max_frames:
        return kept
    if max_frames == 1:
        return [kept[0]]
    # (n-1) equal intervals across [0, len-1], rounded to an index.
    picks = [
        round(i * (len(kept) - 1) / (max_frames - 1))
        for i in range(max_frames)
    ]
    return [kept[index] for index in picks]


def select_frames(
    stills: list[tuple[float, Path]],
    *,
    duration: float | None = None,
    max_frames: int = MAX_KEPT_FRAMES,
    threshold: float = DEDUPE_THRESHOLD,
) -> list[dict[str, Any]]:
    """Keep a still when the picture changed or 2 s passed; attach each SPAN.

    De-duplication runs UNCAPPED, then the result is sampled evenly down to
    ``max_frames``. Truncating instead of sampling would silently ignore the tail of
    a long clip (RUN 5e fixes exactly that).
    """
    if max_frames <= 0 or len(stills) <= max_frames:
        kept = [
            {"timestamp_sec": timestamp, "path": str(path)}
            for timestamp, path in stills
        ]
    else:
        kept = []
        last_thumb: np.ndarray | None = None
        for timestamp, path in stills:
            thumb = _thumbnail(path)
            changed = (
                last_thumb is None
                or float(np.mean(np.abs(thumb - last_thumb))) > threshold
            )
            waited = bool(kept) and timestamp - kept[-1]["timestamp_sec"] >= MAX_SPAN_SEC
            if kept and not changed and not waited:
                continue
            kept.append({"timestamp_sec": timestamp, "path": str(path)})
            last_thumb = thumb

        kept = _evenly_spaced(kept, max_frames)
    for index, frame in enumerate(kept):
        if index + 1 < len(kept):
            span = kept[index + 1]["timestamp_sec"] - frame["timestamp_sec"]
        elif duration:
            span = float(duration) - frame["timestamp_sec"]
        else:
            span = MAX_SPAN_SEC
        frame["span_sec"] = round(max(0.0, min(float(span), MAX_SPAN_SEC)), 3)
    return kept


# --------------------------------------------------------------------------- #
# box + payload validation (fail closed)
# --------------------------------------------------------------------------- #
def normalise_box(
    box: Any, width: int, height: int,
) -> tuple[float, float, float, float] | None:
    """[ymin, xmin, ymax, xmax] -> fractions of the frame, order kept.

    The documented convention is the 0-1000 scale; 0-1 fractions and absolute
    pixels are accepted too (the scale is read from the values, never guessed).
    """
    if not isinstance(box, (list, tuple)) or len(box) != 4:
        return None
    try:
        values = [float(value) for value in box]
    except (TypeError, ValueError):
        return None
    if any(not math.isfinite(value) for value in values):
        return None
    largest = max(abs(value) for value in values)
    if largest <= 1.0:
        scale_y = scale_x = 1.0
    elif largest <= 1000.0:
        scale_y = scale_x = 1000.0
    else:
        scale_y, scale_x = float(height or 1), float(width or 1)
    ymin, xmin, ymax, xmax = values
    top, bottom = sorted((ymin / scale_y, ymax / scale_y))
    left, right = sorted((xmin / scale_x, xmax / scale_x))

    def clamp(value: float) -> float:
        return round(min(1.0, max(0.0, value)), 4)

    return (clamp(top), clamp(left), clamp(bottom), clamp(right))


def validate_payload(
    payload: Any, *, width: int, height: int,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Strict validation of one frame's answer; raises OcrInvalidShape.

    Nothing is repaired: a missing key, a wrong type or an unusable box means the
    answer cannot be trusted, so the whole OCR run fails closed.
    """
    if not isinstance(payload, dict):
        raise OcrInvalidShape("the answer is not an object")
    texts_raw = payload.get("texts")
    marks_raw = payload.get("watermarks")
    if not isinstance(texts_raw, list) or not isinstance(marks_raw, list):
        raise OcrInvalidShape("texts/watermarks are not lists")

    texts: list[dict[str, Any]] = []
    for entry in texts_raw:
        if not isinstance(entry, dict):
            raise OcrInvalidShape("a text entry is not an object")
        raw_text = entry.get("raw_text")
        if not isinstance(raw_text, str) or not raw_text.strip():
            raise OcrInvalidShape("a text entry has no raw_text")
        box = normalise_box(entry.get("box_2d"), width, height)
        if box is None:
            raise OcrInvalidShape("a text entry has no usable box_2d")
        language = str(entry.get("language") or "").strip().lower()
        legibility = str(entry.get("legibility") or "").strip().lower()
        text_kind = str(entry.get("text_kind") or "").strip().lower()
        clipped = entry.get("clipped_by_edge")
        if not isinstance(clipped, bool):
            raise OcrInvalidShape("clipped_by_edge is not a boolean")
        texts.append({
            "raw_text": raw_text,  # EXACTLY as returned; never trimmed or fixed
            "box_2d": box,
            "language": language if language in LANGUAGES else "other",
            "legibility": legibility if legibility in LEGIBILITY else "partial",
            "clipped_by_edge": clipped,
            # Unknown or missing kind is treated as scene, so it can never fire.
            "text_kind": text_kind if text_kind in TEXT_KINDS else "scene",
        })

    watermarks: list[dict[str, Any]] = []
    for entry in marks_raw:
        if not isinstance(entry, dict):
            raise OcrInvalidShape("a watermark entry is not an object")
        name = entry.get("name")
        if not isinstance(name, str) or not name.strip():
            raise OcrInvalidShape("a watermark entry has no name")
        box = normalise_box(entry.get("box_2d"), width, height)
        if box is None:
            raise OcrInvalidShape("a watermark entry has no usable box_2d")
        watermarks.append({"name": name, "box_2d": box})
    return texts, watermarks


# --------------------------------------------------------------------------- #
# RUN 5c / Step 2: 2x2 contact sheets
# --------------------------------------------------------------------------- #
# Four stills per Gemini call. The sheet is built at 2x2 of the SOURCE size, so
# Gemini's ~1568 px long-edge cap is the ONLY scaling that ever happens: a
# 1080x1920 frame and a 576x1024 frame both resolve to a 441x784 effective cell,
# and a 28 px overlay survives at 11.4 px and 21.4 px respectively.
CELLS_PER_SHEET = 4
SHEET_COLUMNS = 2
SHEET_ROWS = 2
# A labelled gutter lets the model name the cell without writing over frame pixels.
GUTTER_PX = 48
GUTTER_FILL = (16, 16, 16)
GUTTER_INK = (255, 255, 255)


def _sheet_cell_box(width: int, height: int) -> tuple[int, int]:
    """The cell size used when the sheet is laid out; the source size, unstretched."""
    return int(width), int(height)


def build_contact_sheet(
    frames: list[dict[str, Any]],
) -> tuple[Image.Image, list[dict[str, Any]]]:
    """Up to four stills -> one 2x2 sheet with a numbered gutter.

    Returns the sheet and one placement record per cell:

        {"cell_index": 1..4, "frame_index": int, "box": (x0, y0, x1, y1),
         "cell_w": int, "cell_h": int}

    ``box`` is the cell's pixel rectangle in the SHEET, excluding the gutter. Cells
    that have no frame stay black and are simply absent from the placement list, so
    a short final sheet is handled by the same code.
    """
    if not frames:
        raise OcrUnavailable("no frames to place on a sheet")
    if len(frames) > CELLS_PER_SHEET:
        raise ValueError(f"a sheet holds at most {CELLS_PER_SHEET} frames")

    with Image.open(frames[0]["path"]) as first:
        cell_w, cell_h = _sheet_cell_box(*first.size)

    pitch_x = cell_w + GUTTER_PX
    pitch_y = cell_h + GUTTER_PX
    sheet_w = SHEET_COLUMNS * pitch_x + GUTTER_PX
    sheet_h = SHEET_ROWS * pitch_y + GUTTER_PX
    sheet = Image.new("RGB", (sheet_w, sheet_h), GUTTER_FILL)
    draw = ImageDraw.Draw(sheet)

    placements: list[dict[str, Any]] = []
    for position, frame in enumerate(frames):
        column = position % SHEET_COLUMNS
        row = position // SHEET_COLUMNS
        x0 = GUTTER_PX + column * pitch_x
        y0 = GUTTER_PX + row * pitch_y
        with Image.open(frame["path"]) as still:
            cell = still.convert("RGB").resize((cell_w, cell_h), Image.LANCZOS)
        sheet.paste(cell, (x0, y0))
        # The number is drawn in the gutter above the cell, never on frame pixels.
        label = str(position + 1)
        draw.text((x0 + 6, max(2, y0 - GUTTER_PX + 12)), label, fill=GUTTER_INK)
        placements.append({
            "cell_index": position + 1,
            "frame_index": int(frame.get("frame_index", position)),
            "box": (x0, y0, x0 + cell_w, y0 + cell_h),
            "cell_w": cell_w,
            "cell_h": cell_h,
            # RUN 5h: the conversion needs the SHEET size, because the model returns
            # sheet-relative coordinates (measured on 632 real boxes).
            "sheet_w": sheet_w,
            "sheet_h": sheet_h,
        })
    return sheet, placements


# RUN 5h: how far outside its cell a box may sit before it is discarded. Model boxes
# on clipped edge text legitimately start a hair outside (y = -0.002 was measured), and
# the 0-1000 quantisation is ~1 px, so a small tolerance is required. Anything past
# this is treated as an unreliable box rather than a real one.
BOX_CELL_TOLERANCE = 0.02


def remap_cell_box(
    box: Any, placement: dict[str, Any], frame_w: int, frame_h: int,
) -> tuple[float, float, float, float] | None:
    """A SHEET-relative box -> the original frame's fractional [ymin, xmin, ymax, xmax].

    RUN 5h: the model returns box_2d relative to the WHOLE CONTACT SHEET, not to the
    cell. This was proved on all 632 saved boxes: for the top-row cells the y centres
    cluster at ~0.12 and for the bottom row at ~0.60, which is a sheet split, not a
    per-cell one. The previous implementation passed the box through as if it were
    cell-relative, so every box was misplaced by up to half the sheet.

    Steps: infer the scale (0-1000, 0-1 or pixels) -> sheet fractions -> cell
    fractions using the placement rectangle -> the cell's own 0..1 frame coordinates.

    Returns None when the box is not usable, so the caller can keep the TEXT and mark
    the box unreliable (spelling still works, geometry-dependent checks skip it).
    """
    sheet_w = placement.get("sheet_w")
    sheet_h = placement.get("sheet_h")
    if not sheet_w or not sheet_h:
        return None
    normalised = normalise_box(box, int(sheet_w), int(sheet_h))
    if normalised is None:
        return None
    # normalised is now ymin,xmin,ymax,xmax as fractions of the SHEET.
    ymin, xmin, ymax, xmax = normalised
    x0, y0, x1, y1 = placement["box"]
    left, top = x0 / sheet_w, y0 / sheet_h
    right, bottom = x1 / sheet_w, y1 / sheet_h
    width, height = right - left, bottom - top
    if width <= 0 or height <= 0:
        return None

    cell_ymin = (ymin - top) / height
    cell_ymax = (ymax - top) / height
    cell_xmin = (xmin - left) / width
    cell_xmax = (xmax - left) / width

    # RUN 5i: a small overhang is REAL edge contact, not an error. The model boxes a
    # line that runs off the frame slightly past the cell boundary, and clamping that
    # to the cell is honest: the visible text really does reach the edge. Anything
    # past the tolerance is a coordinate error and fails closed.
    if (
        cell_ymin < -BOX_CELL_TOLERANCE
        or cell_xmin < -BOX_CELL_TOLERANCE
        or cell_ymax > 1.0 + BOX_CELL_TOLERANCE
        or cell_xmax > 1.0 + BOX_CELL_TOLERANCE
    ):
        return None
    return (
        round(min(1.0, max(0.0, cell_ymin)), 6),
        round(min(1.0, max(0.0, cell_xmin)), 6),
        round(min(1.0, max(0.0, cell_ymax)), 6),
        round(min(1.0, max(0.0, cell_xmax)), 6),
    )


# RUN 5i: how close to a frame edge a box must be to count as touching it.
EDGE_CONTACT_FRACTION = 0.015


def edge_contact(box: Any) -> bool:
    """True when a frame-fraction box touches an edge within EDGE_CONTACT_FRACTION.

    Derived from the BOX, never from the model's own ``clipped_by_edge`` flag: the
    flag was false on every one of the 632 saved observations even where the geometry
    clearly reached an edge, so it cannot be trusted.
    """
    if not isinstance(box, (list, tuple)) or len(box) != 4:
        return False
    ymin, xmin, ymax, xmax = (float(value) for value in box)
    return (
        ymin <= EDGE_CONTACT_FRACTION
        or xmin <= EDGE_CONTACT_FRACTION
        or ymax >= 1.0 - EDGE_CONTACT_FRACTION
        or xmax >= 1.0 - EDGE_CONTACT_FRACTION
    )


def _read_sheet(
    sheet: Image.Image,
    placements: list[dict[str, Any]],
    prompt: str,
    model: str,
    frame_w: int,
    frame_h: int,
    usage: dict[str, int],
    thinking_level: str | None = None,
    timing_out: dict | None = None,
) -> dict[int, dict[str, Any]]:
    """One Gemini call for one sheet -> {cell_index: facts}.

    Fails closed: a missing or out-of-range cell_index means the answer cannot be
    attributed to a frame, so OcrInvalidShape is raised.
    """
    try:
        payload = call_gemini(
            prompt,
            images=[sheet],
            model_name=model,
            stage=STAGE,
            response_schema=OCR_SHEET_SCHEMA,
            usage_out=usage,
            thinking_level=thinking_level,
            timing_out=timing_out,
            timeout_ms=OCR_REQUEST_TIMEOUT_MS,
        )
    except Exception as exc:
        if type(exc).__name__ == "GeminiStallError":
            ids = ", ".join(str(p.get("frame_index")) for p in placements)
            raise OcrCallTimeout(
                f"the sheet with frames [{ids}] did not answer within "
                f"{OCR_REQUEST_TIMEOUT_MS / 1000:.0f} s"
            ) from exc
        raise
    if not isinstance(payload, dict):
        raise OcrInvalidShape("the sheet answer is not an object")
    # A sheet answer may be {"texts": [...], "watermarks": [...]} with a cell_index on
    # each entry, or {"cells": [{"cell_index": n, "texts": [...], ...}]}.
    by_cell: dict[int, dict[str, Any]] = {}
    if isinstance(payload.get("cells"), list):
        groups = payload["cells"]
    else:
        groups = [{
            "cell_index": None,
            "texts": payload.get("texts"),
            "watermarks": payload.get("watermarks"),
        }]

    known = {placement["cell_index"]: placement for placement in placements}
    for group in groups:
        if not isinstance(group, dict):
            raise OcrInvalidShape("a cell entry is not an object")
        cell_index = group.get("cell_index")
        if not isinstance(cell_index, int) or cell_index not in known:
            raise OcrInvalidShape(f"invalid cell_index {cell_index!r}")
        placement = known[cell_index]
        texts_raw = group.get("texts")
        marks_raw = group.get("watermarks")
        if not isinstance(texts_raw, list) or not isinstance(marks_raw, list):
            raise OcrInvalidShape("cell texts/watermarks are not lists")
        texts: list[dict[str, Any]] = []
        for entry in texts_raw:
            if not isinstance(entry, dict):
                raise OcrInvalidShape("a text entry is not an object")
            raw_text = entry.get("raw_text")
            if not isinstance(raw_text, str) or not raw_text.strip():
                raise OcrInvalidShape("a text entry has no raw_text")
            box = remap_cell_box(entry.get("box_2d"), placement, frame_w, frame_h)
            # RUN 5h: a box that does not belong to this cell is dropped, but the TEXT
            # is kept. Spelling only needs the string, and a fabricated box would make
            # text_cutoff read a false edge distance. `box_unreliable` tells the
            # geometry-dependent checks to skip this entry.
            box_unreliable = box is None
            clipped = entry.get("clipped_by_edge")
            if not isinstance(clipped, bool):
                raise OcrInvalidShape("clipped_by_edge is not a boolean")
            language = str(entry.get("language") or "").strip().lower()
            legibility = str(entry.get("legibility") or "").strip().lower()
            text_kind = str(entry.get("text_kind") or "").strip().lower()
            texts.append({
                "raw_text": raw_text,
                "box_2d": box,
                # True means the box could not be placed in this cell; the text is
                # still usable for spelling, but geometry checks must skip it.
                "box_unreliable": box_unreliable,
                "language": language if language in LANGUAGES else "other",
                "legibility": legibility if legibility in LEGIBILITY else "partial",
                # The model's own flag is kept for reference only; the checks derive
                # edge contact from the box (RUN 5i), because this flag was false on
                # every saved observation even where the geometry reached the edge.
                "clipped_by_edge": clipped,
                "edge_contact": (not box_unreliable) and edge_contact(box),
                "text_kind": text_kind if text_kind in TEXT_KINDS else "scene",
            })
        watermarks: list[dict[str, Any]] = []
        for entry in marks_raw:
            if not isinstance(entry, dict):
                raise OcrInvalidShape("a watermark entry is not an object")
            name = entry.get("name")
            if not isinstance(name, str) or not name.strip():
                raise OcrInvalidShape("a watermark entry has no name")
            box = remap_cell_box(entry.get("box_2d"), placement, frame_w, frame_h)
            # Watermarks are entirely geometry-based (a corner logo), so an unplaceable
            # box is dropped rather than kept: a watermark with no position cannot be
            # evidenced, and inventing one would fire a false finding.
            if box is None:
                logger.info(
                    "OCR watermark %r dropped: its box did not fit cell %d",
                    name, placement["cell_index"],
                )
                continue
            watermarks.append({"name": name, "box_2d": box, "box_unreliable": False})
        by_cell[cell_index] = {"texts": texts, "watermarks": watermarks}
    return by_cell


def _read_frame(
    frame: dict[str, Any],
    index: int,
    prompt: str,
    model: str,
    width: int,
    height: int,
    usage: dict[str, int],
    thinking_level: str | None = None,
    timing_out: dict | None = None,
    on_call: Any = None,
) -> dict[str, Any]:
    """One Gemini call for one kept frame -> that frame's validated facts.

    RUN 4 / Step 4: every request carries an explicit timeout, and ``on_call``
    reports which frame is in flight so a stall names the call that hung.
    """
    if on_call is not None:
        on_call(index, frame.get("timestamp_sec"))
    with Image.open(frame["path"]) as image:
        try:
            payload = call_gemini(
                prompt,
                images=[image.copy()],
                model_name=model,
                stage=STAGE,
                response_schema=OCR_SCHEMA,
                usage_out=usage,
                thinking_level=thinking_level,
                timing_out=timing_out,
                timeout_ms=OCR_REQUEST_TIMEOUT_MS,
            )
        except Exception as exc:
            if type(exc).__name__ == "GeminiStallError":
                raise OcrCallTimeout(
                    f"frame {index} at {frame.get('timestamp_sec')} s did not answer "
                    f"within {OCR_REQUEST_TIMEOUT_MS / 1000:.0f} s"
                ) from exc
            raise
    texts, watermarks = validate_payload(payload, width=width, height=height)
    for entry in texts + watermarks:
        entry["frame_index"] = index
        entry["timestamp_sec"] = frame["timestamp_sec"]
        entry["span_sec"] = frame["span_sec"]
    return {"texts": texts, "watermarks": watermarks}


# --------------------------------------------------------------------------- #
# the entry point and the background task
# --------------------------------------------------------------------------- #
def estimate_cost(
    model: str, input_tokens: int, output_tokens: int, at: Any = None,
) -> float | None:
    """Cost from the project's own rate table; None means the price is unknown.

    Delegates to ``worker.cost_router`` (the single pricing source, RUN 5c 1a), and
    passes the usage timestamp so a promo cliff is applied to the OCR spend too.
    """
    from worker.cost_router import CostRouter, has_price

    if not has_price(model):
        return None
    return CostRouter(persist=False).calculate_cost(
        "gemini", model, input_tokens=input_tokens, output_tokens=output_tokens, at=at,
    )


def _is_rate_limit_or_quota(exc: BaseException) -> bool:
    if isinstance(exc, GeminiExhaustedError):
        return True
    if http_status(exc) == 429:
        return True
    msg = str(exc).lower()
    return any(
        marker in msg
        for marker in ("429", "rate limit", "rate_limit", "ratelimit", "resource_exhausted", "resourceexhausted", "quota")
    )


# Blank-frame luma thresholds (0-255 greyscale) used only when the OCR model
# omits a cell from an otherwise valid contact-sheet response:
# - Near-uniform frames (solid fade/title-less colour cards) have std-dev <= 6.0;
#   any readable overlay text introduces high-contrast edges with std-dev >> 6.
# - Near-black frames (fade to black with mild H.264/JPEG noise) have mean <= 12.0
#   and std-dev <= 8.0; bright text on black raises std-dev well above 8.0.
BLANK_FRAME_MAX_MEAN_LUMA = 12.0
BLANK_FRAME_UNIFORM_MAX_STD_LUMA = 6.0
BLANK_FRAME_BLACK_MAX_STD_LUMA = 8.0


def _is_blank_still(still_path: str | Path) -> bool:
    try:
        with Image.open(still_path) as img:
            arr = np.asarray(img.convert("L"), dtype=np.float32)
    except Exception:
        return False
    if arr.size == 0:
        return False
    mean_luma = float(arr.mean())
    std_luma = float(arr.std())
    if std_luma <= BLANK_FRAME_UNIFORM_MAX_STD_LUMA:
        return True
    return mean_luma <= BLANK_FRAME_MAX_MEAN_LUMA and std_luma <= BLANK_FRAME_BLACK_MAX_STD_LUMA


def extract_ocr_facts(
    video_path: str | Path,
    *,
    model: str | None = None,
    prompt: str | None = None,
    max_frames: int = OCR_MAX_FRAMES,
    work_dir: Path | None = None,
    thinking_level: str | None = None,
) -> dict[str, Any]:
    """Read the on-screen text of one video. Never raises; fails closed.

    Returns the facts the text checks read (``texts``/``watermarks``), the kept
    frames with their spans, the warnings, seconds, model, prompt_version and the
    tokens/cost. ``status`` is ``measured`` only when every kept frame answered in
    the expected shape.
    """
    started = time.perf_counter()
    model_name = model or resolve_model(STAGE)
    level = resolve_thinking_level(thinking_level)
    prompt_text = prompt if prompt is not None else load_prompt()
    result = _empty_result(model_name, prompt_version(prompt_text))
    result["thinking_level"] = level or "unset"
    result["ocr_settings"] = ocr_settings(max_frames)
    path = Path(video_path)
    if not path.exists():
        result["warnings"].append(_warning(
            FAILURE_WARNING,
            "The video file was not found; the on-screen text checks were skipped.",
        ))
        result["seconds"] = round(time.perf_counter() - started, 2)
        return result

    usage: dict[str, int] = {"input_tokens": 0, "output_tokens": 0,
                             "thinking_tokens": 0, "total_tokens": 0}
    timing: dict[str, float] = {"lock_wait_sec": 0.0, "api_sec": 0.0,
                                "retry_sec": 0.0, "attempts": 0}
    sheet_log: list[dict[str, Any]] = []
    frames_failed: list[dict[str, Any]] = []
    tmp_dir: tempfile.TemporaryDirectory | None = None
    try:
        media = probe_media(path)
        width = int(media.get("width") or 0)
        height = int(media.get("height") or 0)
        duration = media.get("duration") or None
        if work_dir is None:
            tmp_dir = tempfile.TemporaryDirectory(prefix="ocr_stills_")
            work = Path(tmp_dir.name)
        else:
            work = Path(work_dir)
        frames = select_frames(extract_stills(path, work), duration=duration,
                               max_frames=max_frames)
        texts: list[dict[str, Any]] = []
        watermarks: list[dict[str, Any]] = []
        # RUN 5b: partial results are KEPT. The old loop let one OcrBudgetExceeded
        # from a later frame discard every frame already parsed (job 61f3372a paid
        # for 24 successful reads and reported frames=0). Now a finished frame is
        # merged immediately, and exhausting the budget ends the loop as `degraded`
        # with the count actually read.
        budget_started = time.perf_counter()
        budget_hit = False
        last_error: Exception | None = None
        fatal_error: Exception | None = None
        stop_reason: str | None = None
        # RUN 5g: the per-job dollar ceiling is enforced per SHEET, using the same
        # date-aware estimate_cost the ledger uses, so an OCR run can never spend
        # past OCR_MAX_COST_USD even if a model or price changes.
        # Note: in parallel mode (OCR_PARALLEL > 1), in-flight calls submitted
        # before the cap trips can overshoot OCR_MAX_COST_USD by at most
        # workers x one call.
        cost_cap_hit = False
        spent_usd = 0.0
        state_lock = threading.Lock()
        frame_results: dict[int, dict[str, Any]] = {}
        frames_failed_map: dict[int, dict[str, Any]] = {}
        reasked_frames: set[int] = set()
        omitted_frames: set[int] = set()

        def _record_sheet_log(
            frame_ids: list[int],
            timestamps: list[float],
            attempt: int,
            seconds: float,
            output_tokens: int | None,
            outcome: str,
        ) -> None:
            entry = {
                "frames": frame_ids,
                "timestamps": timestamps,
                "attempt": attempt,
                "seconds": seconds,
                "output_tokens": output_tokens,
                "outcome": outcome,
            }
            sheet_log.append(entry)
            logger.info(
                "OCR sheet call: frames=%s timestamps=%s attempt=%d seconds=%.3f "
                "output_tokens=%s outcome=%s",
                frame_ids, timestamps, attempt, seconds, output_tokens, outcome,
            )

        def _check_pre_submit() -> bool:
            nonlocal budget_hit, cost_cap_hit, last_error, stop_reason
            with state_lock:
                if stop_reason is not None:
                    return False
                if time.perf_counter() - budget_started >= OCR_TOTAL_BUDGET_SEC:
                    budget_hit = True
                    last_error = OcrBudgetExceeded(
                        f"the {OCR_TOTAL_BUDGET_SEC:.0f} s budget ran out after "
                        f"{len(frame_results)} of {len(frames)} frames"
                    )
                    stop_reason = "budget"
                    return False
                if spent_usd >= OCR_MAX_COST_USD:
                    cost_cap_hit = True
                    last_error = OcrBudgetExceeded(
                        f"the ${OCR_MAX_COST_USD:.2f} cost cap was reached after "
                        f"{len(frame_results)} of {len(frames)} frames"
                    )
                    stop_reason = "cost_cap"
                    return False
                return True

        def _run_one_call(chunk: list[dict[str, Any]], attempt: int) -> dict[str, Any]:
            sheet, placements = build_contact_sheet(chunk)
            chunk_ids = [p["frame_index"] for p in placements]
            chunk_ts = [frames[p["frame_index"]]["timestamp_sec"] for p in placements]
            local_usage = {
                "input_tokens": 0, "output_tokens": 0,
                "thinking_tokens": 0, "total_tokens": 0,
            }
            local_timing = {
                "lock_wait_sec": 0.0, "api_sec": 0.0,
                "retry_sec": 0.0, "attempts": 0,
            }
            call_started = time.perf_counter()
            try:
                by_cell = _read_sheet(
                    sheet, placements, prompt_text, model_name, width, height,
                    local_usage, level, local_timing,
                )
                return {
                    "ok": True,
                    "by_cell": by_cell,
                    "placements": placements,
                    "chunk_ids": chunk_ids,
                    "chunk_ts": chunk_ts,
                    "seconds": round(time.perf_counter() - call_started, 3),
                    "usage": local_usage,
                    "timing": local_timing,
                }
            except Exception as exc:
                return {
                    "ok": False,
                    "exc": exc,
                    "placements": placements,
                    "chunk_ids": chunk_ids,
                    "chunk_ts": chunk_ts,
                    "seconds": round(time.perf_counter() - call_started, 3),
                    "usage": local_usage,
                    "timing": local_timing,
                }

        indexed_frames = [
            {**frame, "frame_index": idx}
            for idx, frame in enumerate(frames)
        ]
        sheets = [
            indexed_frames[offset:offset + CELLS_PER_SHEET]
            for offset in range(0, len(indexed_frames), CELLS_PER_SHEET)
        ]
        workers = max(1, int(OCR_PARALLEL))
        drop_to_sequential = False
        pending: deque[tuple[int, list[dict[str, Any]], int, bool]] = deque(
            (idx, sheet_frames, 1, False) for idx, sheet_frames in enumerate(sheets)
        )
        top_chunk_pending = {idx: 1 for idx in range(len(sheets))}
        top_chunk_reads = {idx: 0 for idx in range(len(sheets))}
        next_breaker_idx = 0
        consecutive_zero_chunks = 0

        def _handle_result(
            top_idx: int,
            chunk: list[dict[str, Any]],
            attempt: int,
            res: dict[str, Any],
            *,
            is_reask: bool = False,
            allow_enqueue: bool = True,
        ) -> None:
            nonlocal budget_hit, last_error, fatal_error, stop_reason
            nonlocal spent_usd, drop_to_sequential, next_breaker_idx, consecutive_zero_chunks
            local_usage = res["usage"]
            local_timing = res["timing"]
            with state_lock:
                for key in ("input_tokens", "output_tokens", "thinking_tokens", "total_tokens"):
                    usage[key] = usage.get(key, 0) + local_usage.get(key, 0)
                for key in ("lock_wait_sec", "api_sec", "retry_sec"):
                    timing[key] = round(timing.get(key, 0.0) + local_timing.get(key, 0.0), 3)
                timing["attempts"] = int(timing.get("attempts", 0)) + int(local_timing.get("attempts", 0))

            if res["ok"]:
                delta_in = local_usage["input_tokens"]
                delta_out_only = local_usage["output_tokens"]
                delta_out = delta_out_only + local_usage["thinking_tokens"]
                call_cost = estimate_cost(model_name, delta_in, delta_out) or 0.0
                with state_lock:
                    spent_usd += call_cost
                _record_sheet_log(
                    res["chunk_ids"], res["chunk_ts"], attempt,
                    res["seconds"], delta_out_only, "ok",
                )
                by_cell = res["by_cell"]
                placements = res["placements"]
                all_omitted = not any(
                    by_cell.get(p["cell_index"]) is not None for p in placements
                )
                if not is_reask and len(placements) > 1 and all_omitted:
                    for placement in placements:
                        frame_idx = placement["frame_index"]
                        frame = frames[frame_idx]
                        frames_failed_map[frame_idx] = {
                            "index": frame_idx,
                            "timestamp_sec": frame["timestamp_sec"],
                        }
                    top_chunk_pending[top_idx] -= 1
                else:
                    for placement in placements:
                        frame_idx = placement["frame_index"]
                        frame = frames[frame_idx]
                        facts = by_cell.get(placement["cell_index"])
                        if is_reask:
                            if facts is not None and (facts["texts"] or facts["watermarks"]):
                                frame_texts: list[dict[str, Any]] = []
                                frame_marks: list[dict[str, Any]] = []
                                for key in ("texts", "watermarks"):
                                    for entry in facts[key]:
                                        entry["frame_index"] = frame_idx
                                        entry["timestamp_sec"] = frame["timestamp_sec"]
                                        entry["span_sec"] = frame["span_sec"]
                                        (frame_texts if key == "texts" else frame_marks).append(entry)
                                frame_results[frame_idx] = {
                                    "texts": frame_texts,
                                    "watermarks": frame_marks,
                                }
                            else:
                                frame_results[frame_idx] = {
                                    "texts": [],
                                    "watermarks": [],
                                    "confirmed_empty": True,
                                }
                            frames_failed_map.pop(frame_idx, None)
                            top_chunk_reads[top_idx] += 1
                            continue
                        if facts is None:
                            omitted_frames.add(frame_idx)
                            if _is_blank_still(frame["path"]):
                                frame_results[frame_idx] = {
                                    "texts": [],
                                    "watermarks": [],
                                    "blank_frame": True,
                                }
                                top_chunk_reads[top_idx] += 1
                            elif allow_enqueue and stop_reason is None and frame_idx not in reasked_frames:
                                reasked_frames.add(frame_idx)
                                pending.append((top_idx, [indexed_frames[frame_idx]], 1, True))
                                top_chunk_pending[top_idx] += 1
                            else:
                                frames_failed_map[frame_idx] = {
                                    "index": frame_idx,
                                    "timestamp_sec": frame["timestamp_sec"],
                                }
                            continue
                        frame_texts = []
                        frame_marks = []
                        for key in ("texts", "watermarks"):
                            for entry in facts[key]:
                                entry["frame_index"] = frame_idx
                                entry["timestamp_sec"] = frame["timestamp_sec"]
                                entry["span_sec"] = frame["span_sec"]
                                (frame_texts if key == "texts" else frame_marks).append(entry)
                        frame_results[frame_idx] = {
                            "texts": frame_texts,
                            "watermarks": frame_marks,
                        }
                        top_chunk_reads[top_idx] += 1
                    top_chunk_pending[top_idx] -= 1
            else:
                exc = res["exc"]
                if not drop_to_sequential and workers > 1 and _is_rate_limit_or_quota(exc):
                    drop_to_sequential = True
                    logger.warning(
                        "OCR hit rate limit/quota (%s: %s); dropping to sequential for the rest of the job",
                        type(exc).__name__, exc,
                    )
                if isinstance(exc, OcrInvalidShape):
                    _record_sheet_log(
                        res["chunk_ids"], res["chunk_ts"], attempt,
                        res["seconds"], None, "error:OcrInvalidShape",
                    )
                    raise exc
                if isinstance(exc, OcrBudgetExceeded):
                    _record_sheet_log(
                        res["chunk_ids"], res["chunk_ts"], attempt,
                        res["seconds"], None, f"error:{type(exc).__name__}",
                    )
                    with state_lock:
                        budget_hit = True
                        last_error = exc
                        stop_reason = "budget"
                    top_chunk_pending[top_idx] -= 1
                    return
                if isinstance(exc, (GeminiExhaustedError, MissingProviderKeyError)):
                    _record_sheet_log(
                        res["chunk_ids"], res["chunk_ts"], attempt,
                        res["seconds"], None, f"error:{type(exc).__name__}",
                    )
                    with state_lock:
                        fatal_error = exc
                        last_error = exc
                        stop_reason = "fatal"
                    top_chunk_pending[top_idx] -= 1
                    return
                outcome = (
                    "timeout" if isinstance(exc, OcrCallTimeout)
                    else f"error:{type(exc).__name__}"
                )
                _record_sheet_log(
                    res["chunk_ids"], res["chunk_ts"], attempt,
                    res["seconds"], None, outcome,
                )
                last_error = exc
                if not is_reask and allow_enqueue and stop_reason is None:
                    if len(chunk) > 1:
                        mid = (len(chunk) + 1) // 2
                        pending.appendleft((top_idx, chunk[mid:], 1, False))
                        pending.appendleft((top_idx, chunk[:mid], 1, False))
                        top_chunk_pending[top_idx] += 1
                        return
                    if attempt == 1:
                        pending.appendleft((top_idx, chunk, 2, False))
                        return
                if len(chunk) == 1:
                    frames_failed_map[chunk[0]["frame_index"]] = {
                        "index": chunk[0]["frame_index"],
                        "timestamp_sec": chunk[0]["timestamp_sec"],
                    }
                top_chunk_pending[top_idx] -= 1

            while (
                stop_reason is None
                and next_breaker_idx < len(sheets)
                and top_chunk_pending[next_breaker_idx] == 0
            ):
                if top_chunk_reads[next_breaker_idx] == 0:
                    consecutive_zero_chunks += 1
                    if consecutive_zero_chunks >= 3:
                        with state_lock:
                            stop_reason = "breaker"
                            last_error = OcrUnavailable(
                                "3 consecutive chunks read 0 frames"
                            )
                        break
                else:
                    consecutive_zero_chunks = 0
                next_breaker_idx += 1

        if workers == 1:
            while pending and stop_reason is None:
                if not _check_pre_submit():
                    break
                top_idx, chunk, attempt, is_reask = pending.popleft()
                res = _run_one_call(chunk, attempt)
                _handle_result(top_idx, chunk, attempt, res, is_reask=is_reask)
        else:
            in_flight: dict[Any, tuple[int, list[dict[str, Any]], int, bool]] = {}
            with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="ocr-pool") as executor:
                try:
                    while (pending or in_flight) and stop_reason is None:
                        max_in_flight = 1 if drop_to_sequential else workers
                        while pending and len(in_flight) < max_in_flight and stop_reason is None:
                            if not _check_pre_submit():
                                break
                            top_idx, chunk, attempt, is_reask = pending.popleft()
                            fut = executor.submit(_run_one_call, chunk, attempt)
                            in_flight[fut] = (top_idx, chunk, attempt, is_reask)
                        if not in_flight:
                            break
                        done, _ = wait(in_flight, return_when=FIRST_COMPLETED)
                        for fut in done:
                            top_idx, chunk, attempt, is_reask = in_flight.pop(fut)
                            _handle_result(top_idx, chunk, attempt, fut.result(), is_reask=is_reask)
                    while in_flight:
                        done, _ = wait(in_flight, return_when=FIRST_COMPLETED)
                        for fut in done:
                            top_idx, chunk, attempt, is_reask = in_flight.pop(fut)
                            _handle_result(
                                top_idx, chunk, attempt, fut.result(),
                                is_reask=is_reask,
                                allow_enqueue=False,
                            )
                except OcrInvalidShape:
                    for fut in in_flight:
                        fut.cancel()
                    raise

        for _top_idx, chunk, _attempt, is_reask in pending:
            if is_reask and len(chunk) == 1:
                f_idx = chunk[0]["frame_index"]
                if f_idx not in frame_results and f_idx not in frames_failed_map:
                    frames_failed_map[f_idx] = {
                        "index": f_idx,
                        "timestamp_sec": chunk[0]["timestamp_sec"],
                    }

        frames_read = sorted(frame_results.keys())
        for frame_idx in frames_read:
            texts.extend(frame_results[frame_idx]["texts"])
            watermarks.extend(frame_results[frame_idx]["watermarks"])
        frames_failed.extend(
            frames_failed_map[idx] for idx in sorted(frames_failed_map.keys())
        )

        read_count = len(frames_read)
        total_count = len(frames)
        blank_count = sum(1 for idx in frames_read if frame_results[idx].get("blank_frame"))
        confirmed_empty_count = sum(1 for idx in frames_read if frame_results[idx].get("confirmed_empty"))
        omitted_count = len(omitted_frames)
        if read_count == 0:
            # Nothing usable: stay unavailable, but name the reason precisely.
            if fatal_error is not None:
                raise fatal_error
            if last_error is not None:
                raise last_error
            raise OcrUnavailable("no frame could be read")
        stopped_early = stop_reason is not None or budget_hit or cost_cap_hit
        frame_rows: list[dict[str, Any]] = []
        for index in frames_read:
            row = {
                "index": index,
                "timestamp_sec": frames[index]["timestamp_sec"],
                "span_sec": frames[index]["span_sec"],
            }
            if frame_results[index].get("blank_frame"):
                row["blank_frame"] = True
            if frame_results[index].get("confirmed_empty"):
                row["confirmed_empty"] = True
            frame_rows.append(row)
        result.update({
            # Partial coverage is `degraded`, never a silent `measured`.
            "status": "measured" if not stopped_early and read_count == total_count else "degraded",
            "frames_read": read_count,
            "frames_planned": total_count,
            "frames_omitted": omitted_count,
            "frames_blank": blank_count,
            "frames_confirmed_empty": confirmed_empty_count,
            "partial": stopped_early or read_count < total_count,
            "cost_cap_usd": OCR_MAX_COST_USD,
            "cost_spent_usd": round(spent_usd, 6),
            "frames": frame_rows,
            "frames_failed": frames_failed,
            "ocr_sheet_log": sheet_log,
            "texts": texts,
            "watermarks": watermarks,
        })
        if result["partial"]:
            extra_notes: list[str] = []
            if omitted_count:
                extra_notes.append(
                    f"omitted={omitted_count} blank={blank_count} confirmed_empty={confirmed_empty_count}"
                )
            if frames_failed:
                ts_parts = ", ".join(
                    f"~{item['timestamp_sec']:.1f} s" for item in frames_failed[:10]
                )
                more = f" (+{len(frames_failed) - 10} more)" if len(frames_failed) > 10 else ""
                extra_notes.append(f"failed at {ts_parts}{more}")
            detail_suffix = f" ({'; '.join(extra_notes)})" if extra_notes else ""
            if cost_cap_hit:
                # Name the money limit explicitly: an operator needs to know whether
                # the sensor ran out of time or out of budget.
                message = (
                    f"The on-screen text sensor read {read_count} of {total_count} frames "
                    f"(cost cap ${OCR_MAX_COST_USD:.2f} reached){detail_suffix}; "
                    "the text checks use only the frames that were read."
                )
            elif isinstance(last_error, OcrBudgetExceeded):
                message = (
                    f"The on-screen text sensor read {read_count} of {total_count} frames "
                    f"(the {OCR_TOTAL_BUDGET_SEC:.0f} s time budget ran out){detail_suffix}; "
                    "the text checks use only the frames that were read."
                )
            elif fatal_error is not None:
                message = (
                    f"The on-screen text sensor read {read_count} of {total_count} frames "
                    f"before it stopped ({type(fatal_error).__name__}: {fatal_error}){detail_suffix}; "
                    "the text checks use only the frames that were read."
                )
            elif frames_failed:
                ts_parts = ", ".join(
                    f"~{item['timestamp_sec']:.1f} s" for item in frames_failed[:10]
                )
                extra = f" (+{len(frames_failed) - 10} more)" if len(frames_failed) > 10 else ""
                omitted_clause = (
                    f" (omitted={omitted_count}, blank={blank_count}, confirmed_empty={confirmed_empty_count})"
                    if omitted_count
                    else ""
                )
                message = (
                    f"The on-screen text sensor read {read_count} of {total_count} frames; "
                    f"could not read frames at {ts_parts}{extra}{omitted_clause}; "
                    "the text checks use only the frames that were read."
                )
            else:
                message = (
                    f"The on-screen text sensor read {read_count} of {total_count} frames "
                    f"before it stopped ({last_error or 'partial'}){detail_suffix}; "
                    "the text checks use only the frames that were read."
                )
            result["warnings"].append(_warning(FAILURE_WARNING, message))
        logger.info(
            "On-screen text: model=%s frames=%d texts=%d watermarks=%d tokens=%d/%d",
            model_name, len(frames), len(texts), len(watermarks),
            usage["input_tokens"], usage["output_tokens"],
        )
    except OcrInvalidShape as exc:
        result["warnings"].append(_warning(
            INVALID_SHAPE_WARNING,
            f"The on-screen text answer was not the expected shape ({exc}); "
            "no text facts were used and the text checks were skipped.",
        ))
    except OcrUnavailable as exc:
        result["warnings"].append(_warning(
            FAILURE_WARNING,
            f"The on-screen text sensor could not run ({exc}); "
            "the text checks were skipped.",
        ))
    except Exception as exc:  # noqa: BLE001 - the job must continue
        result["warnings"].append(_warning(
            FAILURE_WARNING,
            f"The on-screen text sensor failed ({type(exc).__name__}); "
            "the text checks were skipped.",
        ))
    finally:
        if tmp_dir is not None:
            tmp_dir.cleanup()
    result["frames_failed"] = frames_failed
    result["ocr_sheet_log"] = sheet_log
    result["seconds"] = round(time.perf_counter() - started, 2)
    result["tokens_in"] = usage["input_tokens"]
    result["tokens_out"] = usage["output_tokens"]
    result["tokens_thinking"] = usage["thinking_tokens"]
    result["tokens_total"] = usage["total_tokens"]
    # P5 TEXT Part 2 STEP 5: 429/retry/backoff time is recorded separately.
    result["retry_sec"] = round(timing.get("retry_sec", 0.0), 3)
    result["api_sec"] = round(timing.get("api_sec", 0.0), 3)
    result["lock_wait_sec"] = round(timing.get("lock_wait_sec", 0.0), 3)
    result["cost_usd"] = estimate_cost(
        model_name, usage["input_tokens"], usage["output_tokens"] + usage["thinking_tokens"],
    )
    return result


class OcrFactsTask:
    """The OCR sensor as a background task (joined before run_qc_checks)."""

    def __init__(self, video_path: str, model: str | None = None,
                 thinking_level: str | None = None):
        self.video_path = str(video_path)
        self.model = model
        self.thinking_level = thinking_level
        self.result: dict[str, Any] | None = None
        self.error: str | None = None
        self.seconds = 0.0
        self.timed_out = False
        self._thread = threading.Thread(target=self._run, name="ocr-facts", daemon=True)

    def start(self) -> "OcrFactsTask":
        self._thread.start()
        return self

    def _run(self) -> None:
        started = time.perf_counter()
        try:
            self.result = extract_ocr_facts(
                self.video_path, model=self.model, thinking_level=self.thinking_level,
            )
            if (
                isinstance(self.result, dict)
                and self.result.get("status") in ("measured", "degraded")
                and self.result.get("texts")
            ):
                from preprocessor import qc_checks as _qc
                from preprocessor.sinhala_proofread import proofread_sinhala_overlays

                if _qc.is_enabled("sinhala_spelling"):
                    self.result["sinhala_proofread"] = proofread_sinhala_overlays(self.result)
        except Exception as exc:  # noqa: BLE001 - the task never kills the job
            self.error = f"{type(exc).__name__}: {exc}"
            logger.warning("On-screen text (OCR) sensor failed: %s", self.error)
        finally:
            self.seconds = time.perf_counter() - started

    def join(self, timeout: float | None = OCR_TIMEOUT_SEC) -> "OcrFactsTask":
        self._thread.join(timeout)
        if self._thread.is_alive():
            self.timed_out = True
            self.error = f"did not finish within {timeout:.0f} s"
            logger.warning("On-screen text (OCR) sensor %s", self.error)
        return self

