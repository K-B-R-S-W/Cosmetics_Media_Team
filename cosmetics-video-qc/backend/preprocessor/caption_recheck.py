"""Second look at suspicious Sinhala captions, on zoomed full-resolution crops.

The OCR reads small contact-sheet cells, so it can misread one letter in every frame
and the proofreader then reports a word that is correct on screen. This module cuts the
caption out of the original video and asks for a BLIND transcription: the prompt never
says which word is suspected. The same single call also reports whether Sinhala letters
that must be joined (consonant + ra) are drawn apart.

Never raises into the job: without an answer the findings stay, marked as not
double-checked, unless the speech transcript already has the corrected word.
"""

from __future__ import annotations

import logging
import re
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

from agents.base import call_gemini, resolve_model
from config.company_profile import localise
from preprocessor.frame_grab import box_pixels, grab_frame
from preprocessor.qc_checks import is_enabled, normalise_sinhala, sinhala_match_key
from preprocessor.sinhala_proofread import (
    LIMITED_WARNING,
    MAX_FINDINGS,
    _limit,
    collect_sinhala_overlay_lines,
    contains_word,
    note,
)

logger = logging.getLogger("preprocessor.caption_recheck")

STAGE = "caption_recheck"
PROMPT_PATH = Path(__file__).resolve().parent.parent / "prompts" / "caption_recheck_prompt.txt"
RECHECK_WARNING = "caption_recheck_unavailable"  # not a *_failure: the report stands

MAX_SUSPECTS = 8  # two crops each
MAX_JOINED_CROPS = 12
CALL_TIMEOUT_MS = 45_000
# Live test: the default level hit the timeout in 2 of 5 runs, "low" silently corrected
# real typos, "medium" answered in about 10 s and read 51 of 52 captions exactly.
THINKING_LEVEL = "medium"
# A slow worker must finish its report first: with less than this left, skip the call.
MIN_REMAINING_SEC = 300.0

CROP_WIDTH_PX = 1000
LABEL_HEIGHT_PX = 44

LETTERS = ("joined", "apart", "none", "unclear")
RECHECK_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "crops": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "crop": {"type": "integer"},
                    "text": {"type": "string"},
                    "letters": {"type": "string", "enum": list(LETTERS)},
                },
                "required": ["crop", "text", "letters"],
                "propertyOrdering": ["crop", "text", "letters"],
            },
        },
    },
    "required": ["crops"],
}

# consonant + hal kirima + ra. With the joiner the OCR itself wrote a conjunct. Without
# it, only a stop, sibilant, va, ha or fa before ra counts: "al-ra" is legitimately apart.
# Conjuncts with ya are left out on purpose: in the live test the model called a correctly
# joined ya "apart" in 2 of 3 runs, while ra was right every time. A font that cannot join
# one cannot join the other, so the ra captions still reveal the problem.
_WITH_JOINER = re.compile("[\u0D9A-\u0DBA\u0DBD-\u0DC6]\u0DCA\u200D\u0DBB")
_RA_CLUSTER = re.compile(
    "[\u0D9A-\u0D9D\u0DA0-\u0DA3\u0DA7-\u0DAA\u0DAD-\u0DB0\u0DB4-\u0DB7\u0DC0-\u0DC4\u0DC6]"
    "\u0DCA\u0DBB"
)


def conjunct_words(line: Any) -> list[str]:
    """The words of a caption whose letters must be drawn joined."""
    return [
        word.strip(".,!?:;\"'()")
        for word in normalise_sinhala(line).split()
        if _WITH_JOINER.search(word) or _RA_CLUSTER.search(word)
    ]


def _spread(items: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    """At most ``limit`` items, spread over the whole video."""
    if len(items) <= limit:
        return items
    return [items[round(i * (len(items) - 1) / (limit - 1))] for i in range(limit)]


def make_crop(frame: Image.Image, box: Any, number: int) -> Image.Image | None:
    """The caption, enlarged, under a white strip with its crop number."""
    pixels = box_pixels(box, frame.size, pad_x=0.03, pad_y=0.35)
    if pixels is None:
        return None
    crop = frame.crop(pixels)
    height = max(1, round(crop.height * CROP_WIDTH_PX / crop.width))
    crop = crop.resize((CROP_WIDTH_PX, height), Image.LANCZOS)
    canvas = Image.new("RGB", (CROP_WIDTH_PX, height + LABEL_HEIGHT_PX), "white")
    ImageDraw.Draw(canvas).text(
        (12, 6), f"CROP {number}", fill="black", font=ImageFont.load_default(size=28),
    )
    canvas.paste(crop, (0, LABEL_HEIGHT_PX))
    return canvas


def word_box(line: str, word: str, box: Any) -> list[float] | None:
    """Roughly where ``word`` sits in a one-line caption, with room on both sides."""
    if not isinstance(box, (list, tuple)) or len(box) != 4:
        return None
    text, needle = sinhala_match_key(line), sinhala_match_key(word)
    at = text.find(needle)
    if at < 0 or not needle:
        return None
    ymin, xmin, ymax, xmax = (float(value) for value in box)
    # Sinhala vowel signs take little width, so the estimate is loose: pad a lot.
    pad = 0.08 * (xmax - xmin)
    left = xmin + (xmax - xmin) * at / len(text) - pad
    right = xmin + (xmax - xmin) * (at + len(needle)) / len(text) + pad
    return [ymin, max(0.0, left), ymax, min(1.0, right)]


def _read_crops(crops: list[Image.Image], model: str) -> dict[int, dict[str, str]]:
    prompt = localise(PROMPT_PATH.read_text(encoding="utf-8"), for_format=True).format(
        crop_count=len(crops),
    )
    payload = call_gemini(
        prompt, images=crops, model_name=model, stage=STAGE, usage_stage=STAGE,
        response_schema=RECHECK_SCHEMA, timeout_ms=CALL_TIMEOUT_MS,
        thinking_level=THINKING_LEVEL,
    )
    rows = payload.get("crops") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise ValueError("caption_recheck response has no 'crops' list")
    answers: dict[int, dict[str, str]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        try:
            number = int(row.get("crop"))
        except (TypeError, ValueError):
            continue
        letters = str(row.get("letters") or "").strip().lower()
        answers[number] = {
            "text": normalise_sinhala(row.get("text")),
            "letters": letters if letters in LETTERS else "unclear",
        }
    if not answers:
        raise ValueError("caption_recheck returned no crops")
    return answers


def _decide(item: dict[str, Any], readings: list[str], transcript: str) -> bool | None:
    """True: the picture shows the mistake. False: drop it. None: nobody could tell.

    Two looks at the same word must BOTH show the mistake: in the live test one look
    misread a correct letter in 1 of 3 runs. An empty or different reading does not
    support the finding either.
    """
    if readings:
        return all(contains_word(text, item["suspected_word"]) for text in readings)
    if contains_word(transcript, item.get("suggested_correction")):
        return False
    return None


def recheck_captions(
    video_path: str | Path,
    ocr_facts: dict[str, Any] | None,
    proofread: dict[str, Any],
    transcript: str = "",
    *,
    remaining_sec: float | None = None,
    model: str | None = None,
) -> dict[str, Any]:
    """``proofread`` with its findings confirmed on the picture, plus ``unjoined``."""
    started = time.perf_counter()
    if str(proofread.get("status") or "") not in ("measured", "failed"):
        return proofread
    try:
        return _recheck(video_path, ocr_facts, proofread, transcript, remaining_sec, model, started)
    except Exception as exc:  # noqa: BLE001 - a second look must never fail the job
        logger.warning("Caption re-check failed: %s: %s", type(exc).__name__, exc)
        return proofread


def _recheck(
    video_path: str | Path,
    ocr_facts: dict[str, Any] | None,
    proofread: dict[str, Any],
    transcript: str,
    remaining_sec: float | None,
    model: str | None,
    started: float,
) -> dict[str, Any]:
    suspects = [*(proofread.get("items") or []), *(proofread.get("overflow") or [])]
    lines = collect_sinhala_overlay_lines(ocr_facts, max_lines=None)
    by_line = {row["line"]: row for row in lines}
    conjuncts: list[dict[str, Any]] = []
    if is_enabled("sinhala_unjoined"):
        conjuncts = _spread([row for row in lines if conjunct_words(row["line"])], MAX_JOINED_CROPS)

    # (caption, suspected word or ""): the whole caption once, and each suspect closer.
    wanted: list[tuple[str, str]] = []
    for item in suspects[:MAX_SUSPECTS]:
        wanted += [(item["line"], ""), (item["line"], item["suspected_word"])]
    wanted += [(row["line"], "") for row in conjuncts]
    wanted = [key for key in dict.fromkeys(wanted) if key[0] in by_line]
    if not wanted:
        return proofread

    answers: dict[tuple[str, str], dict[str, str]] = {}
    recheck: dict[str, Any] = {"status": "skipped", "crops": 0}
    problem = ""
    if remaining_sec is not None and remaining_sec < MIN_REMAINING_SEC:
        problem = "there was not enough time left in this run"
    else:
        crops: list[Image.Image] = []
        numbered: dict[int, tuple[str, str]] = {}
        frames: dict[float, Image.Image | None] = {}
        for line, word in wanted:
            row = by_line[line]
            if row["view_ts"] not in frames:
                frames = {row["view_ts"]: grab_frame(video_path, row["view_ts"])}  # keep one
            frame = frames[row["view_ts"]]
            box = row["view_box"]
            if word:
                box = word_box(line, word, box) or box
            crop = make_crop(frame, box, len(crops) + 1) if frame is not None else None
            if crop is not None:
                crops.append(crop)
                numbered[len(crops)] = (line, word)
        if not crops:
            problem = "the captions could not be cut out of the video"
        else:
            model_name = model or resolve_model("ocr")
            recheck.update(crops=len(crops), model=model_name)
            try:
                read = _read_crops(crops, model_name)
                answers = {numbered[n]: answer for n, answer in read.items() if n in numbered}
                recheck["status"] = "measured"
            except Exception as exc:  # noqa: BLE001 - reported below, never raised
                logger.warning("Caption re-check call failed: %s", type(exc).__name__)
                recheck["status"] = "failed"
                problem = f"the picture check did not answer ({type(exc).__name__})"

    result = {**proofread, "recheck": recheck}
    notes = list(proofread.get("notes") or [])

    kept: list[dict[str, Any]] = []
    for item in suspects:
        looks = [answers.get((item["line"], word)) for word in ("", item["suspected_word"])]
        verdict = _decide(item, [look["text"] for look in looks if look], transcript)
        if verdict is not False:
            kept.append({**item, "double_checked": verdict is True})
    kept.sort(key=lambda item: not item["double_checked"])  # stable: confirmed first
    limit = _limit("max_findings", MAX_FINDINGS)
    result["items"], result["overflow"] = kept[:limit], kept[limit:]
    if problem:
        notes.append(note(
            RECHECK_WARNING, f"Sinhala captions were not double-checked: {problem}.",
        ))

    checked = [row for row in conjuncts if (row["line"], "") in answers]
    result["unjoined"] = {
        # With candidates but no answer the check did not run; that is said, not hidden.
        "status": "measured" if checked or not conjuncts else "unavailable",
        "reason": problem,
        "captions_checked": len(checked),
        "captions": [
            {
                "line": row["line"],
                "words": conjunct_words(row["line"]),
                "first_ts": row["first_ts"],
                "end_ts": row["end_ts"],
                "box_2d": row["view_box"],
                "view_ts": row["view_ts"],
            }
            for row in checked if answers[(row["line"], "")]["letters"] == "apart"
        ],
    }
    result["notes"] = notes
    recheck["seconds"] = round(time.perf_counter() - started, 3)
    logger.info(
        "Caption re-check: status=%s crops=%d suspects=%d kept=%d apart=%d seconds=%.1f",
        recheck["status"], recheck["crops"], len(suspects), len(kept),
        len(result["unjoined"]["captions"]), recheck["seconds"],
    )
    return result


def limit_note(proofread: dict[str, Any]) -> dict[str, Any] | None:
    """What the report says when more words were found than it lists."""
    extra = len(proofread.get("overflow") or [])
    if not extra:
        return None
    shown = len(proofread.get("items") or [])
    return note(
        LIMITED_WARNING,
        f"{shown + extra} possible Sinhala spelling issues were found; only {shown} are listed.",
    )
