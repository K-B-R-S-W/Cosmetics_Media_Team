from __future__ import annotations

import json
import logging
import re
import time
from pathlib import Path
from typing import Any

from config.company_profile import localise
from agents.base import call_gemini, resolve_model
from preprocessor.qc_checks import (
    CheckUnavailable,
    build_overlays,
    check_config,
    has_sinhala,
    normalise_sinhala,
    sinhala_match_key,
)

logger = logging.getLogger("preprocessor.sinhala_proofread")

BACKEND_ROOT = Path(__file__).resolve().parent.parent
PROMPT_PATH = BACKEND_ROOT / "prompts" / "sinhala_proofread_prompt.txt"

STAGE = "sinhala_proofread"
DEFAULT_MODEL = "gemini-3.1-pro-preview"
MAX_LINES = 120
MAX_FINDINGS = 5
FAILURE_WARNING = "sinhala_proofread_failure"
# Not a *_failure type: the report stands, the reader is only told what was left out.
LIMITED_WARNING = "sinhala_proofread_limited"


def _limit(name: str, default: int) -> int:
    """A limit from qc_thresholds.json; anything unusable keeps the default."""
    try:
        thresholds = check_config("sinhala_spelling").get("thresholds") or {}
        value = int(thresholds.get(name, default))
    except (CheckUnavailable, OSError, TypeError, ValueError):
        return default
    return value if value > 0 else default


def note(warning_type: str, message: str) -> dict[str, Any]:
    return {
        "agent": STAGE,
        "stage": STAGE,
        "check_id": "sinhala_spelling",
        "warning_type": warning_type,
        "message": message,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime()),
    }


def load_prompt() -> str:
    return PROMPT_PATH.read_text(encoding="utf-8")


def collect_sinhala_overlay_lines(
    ocr_facts: dict[str, Any] | None,
    *,
    max_lines: int | None = MAX_LINES,
) -> list[dict[str, Any]]:
    """Unique readable Sinhala captions, in order; ``max_lines=None`` returns them all."""
    if not isinstance(ocr_facts, dict) or not ocr_facts.get("texts"):
        return []
    tracks = build_overlays(ocr_facts, "texts", text_kind="overlay")
    unique: list[dict[str, Any]] = []
    seen: set[str] = set()
    for track in tracks:
        if not track.get("has_sinhala"):
            continue
        if int(track.get("dominant_legibility_rank") or 0) < 2:
            continue
        norm = normalise_sinhala(track.get("dominant") or "")
        key = sinhala_match_key(norm)
        if not norm or not has_sinhala(norm) or key in seen:
            continue
        seen.add(key)
        # The sighting in the MIDDLE of the caption: never a fade-in or fade-out frame.
        same = [
            o for o in track.get("observations") or []
            if sinhala_match_key(o["raw_text"]) == key
        ]
        view = same[len(same) // 2] if same else {}
        unique.append({
            "line": norm,
            "raw_text": track["dominant"],
            "first_ts": round(float(track.get("first_ts") or 0.0), 3),
            "end_ts": round(float(track.get("end_ts") or 0.0), 3),
            "box_2d": list(track.get("dominant_box") or []),
            "view_ts": round(float(view.get("timestamp_sec", track.get("first_ts") or 0.0)), 3),
            "view_box": list(view.get("box_2d") or track.get("dominant_box") or []),
            # Every reading of this caption, one per frame it was seen in.
            "readings": [str(o["raw_text"]) for o in track.get("observations") or []],
        })
        if max_lines is not None and len(unique) >= max_lines:
            break
    return unique


def _parse_run_flags(payload: Any) -> dict[tuple[str, str], dict[str, Any]]:
    if not isinstance(payload, dict):
        raise ValueError("sinhala_proofread response is not a JSON object")
    rows = payload.get("results")
    if not isinstance(rows, list):
        raise ValueError("sinhala_proofread response missing 'results' list")
    flagged: dict[tuple[str, str], dict[str, Any]] = {}
    for row in rows:
        if not isinstance(row, dict) or not bool(row.get("is_misspelled")):
            continue
        line_norm = normalise_sinhala(row.get("line") or "")
        word_norm = normalise_sinhala(row.get("suspected_word") or "")
        if not line_norm or not word_norm:
            continue
        correction = normalise_sinhala(row.get("suggested_correction") or "")
        if sinhala_match_key(correction) == sinhala_match_key(word_norm):
            continue  # "X, likely X": only an invisible joiner differs
        reason = str(row.get("reason") or "").strip()
        try:
            confidence = max(0.0, min(1.0, float(row.get("confidence") or 0.0)))
        except (TypeError, ValueError):
            confidence = 0.0
        flagged[(sinhala_match_key(line_norm), sinhala_match_key(word_norm))] = {
            "line": line_norm,
            "suspected_word": word_norm,
            "suggested_correction": correction,
            "reason": reason,
            "confidence": round(confidence, 3),
        }
    return flagged


def contains_word(text: Any, word: Any) -> bool:
    """Whole-word test on the comparison keys ("X" is not inside "Xs")."""
    def spaced(value: Any) -> str:
        cleaned = re.sub(r"[^\w\u0D80-\u0DFF%]+", " ", sinhala_match_key(value))
        return f" {' '.join(cleaned.split())} "

    needle = spaced(word)
    return bool(needle.strip()) and needle in spaced(text)


def _misread_by_ocr(readings: list[str], word: str, correction: str) -> bool:
    """True when the OCR read the CORRECT word at least as often as the wrong one.

    One caption cannot be spelled two ways, so the readings disagree because the
    sensor misread some frames, not because the editor made a mistake.
    """
    right = sum(1 for reading in readings if contains_word(reading, correction))
    wrong = sum(1 for reading in readings if contains_word(reading, word))
    return right > 0 and right >= wrong


def proofread_sinhala_overlays(
    ocr_facts: dict[str, Any] | None,
    *,
    model: str | None = None,
    max_lines: int | None = None,
    max_findings: int | None = None,
) -> dict[str, Any]:
    """Two AI runs over every caption; only what both flag is returned.

    ``items`` holds the shown findings, ``overflow`` the agreed ones past the limit
    (the picture check can still promote them) and ``notes`` what was left out.
    """
    started = time.perf_counter()
    max_lines = max_lines or _limit("max_lines", MAX_LINES)
    max_findings = max_findings or _limit("max_findings", MAX_FINDINGS)
    every_line = collect_sinhala_overlay_lines(ocr_facts, max_lines=None)
    lines = every_line[:max_lines]
    notes: list[dict[str, Any]] = []
    if len(every_line) > len(lines):
        notes.append(note(
            LIMITED_WARNING,
            f"Only the first {len(lines)} of {len(every_line)} Sinhala captions were spell-checked.",
        ))
    if not lines:
        return {
            "status": "skipped",
            "lines_checked": 0,
            "items": [],
            "warning": None,
            "seconds": round(time.perf_counter() - started, 3),
        }

    model_name = model or resolve_model(STAGE) or DEFAULT_MODEL
    prompt_template = load_prompt()
    lines_json = json.dumps([item["line"] for item in lines], ensure_ascii=False, indent=2)
    prompt = localise(prompt_template, for_format=True).format(lines_json=lines_json)
    line_meta = {sinhala_match_key(item["line"]): item for item in lines}

    try:
        raw_first = call_gemini(
            prompt,
            model_name=model_name,
            stage=STAGE,
            usage_stage=STAGE,
        )
        raw_second = call_gemini(
            prompt,
            model_name=model_name,
            stage=STAGE,
            usage_stage=STAGE,
        )
        first = _parse_run_flags(raw_first)
        second = _parse_run_flags(raw_second)
    except Exception as exc:  # noqa: BLE001 - non-invalidating warning only
        logger.warning("Sinhala proofreading failed: %s: %s", type(exc).__name__, exc)
        return {
            "status": "failed",
            "lines_checked": len(lines),
            "items": [],
            "warning": {
                "agent": STAGE,
                "stage": STAGE,
                "warning_type": FAILURE_WARNING,
                "message": f"Sinhala proofreading could not run: {type(exc).__name__}: {exc}",
                "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime()),
            },
            "seconds": round(time.perf_counter() - started, 3),
        }

    agreed: list[dict[str, Any]] = []
    for key, row1 in first.items():
        if key not in second:
            continue
        meta = line_meta.get(key[0])
        if meta is None:
            continue
        row2 = second[key]
        correction = row1["suggested_correction"] or row2["suggested_correction"]
        if _misread_by_ocr(meta["readings"], row1["suspected_word"], correction):
            logger.info("Sinhala finding dropped: the OCR also read the correct word")
            continue
        reason = row1["reason"] or row2["reason"]
        confidence = round((row1["confidence"] + row2["confidence"]) / 2.0, 3)
        agreed.append({
            "line": meta["line"],
            "raw_text": meta["raw_text"],
            "suspected_word": row1["suspected_word"],
            "suggested_correction": correction,
            "reason": reason,
            "confidence": confidence,
            "first_ts": meta["first_ts"],
            "end_ts": meta["end_ts"],
            "box_2d": meta["view_box"],
            "view_ts": meta["view_ts"],
        })

    agreed.sort(key=lambda item: (-item["confidence"], item["first_ts"]))
    kept = agreed[:max_findings]
    return {
        "status": "measured",
        "model": model_name,
        "lines_checked": len(lines),
        "items": kept,
        "overflow": agreed[max_findings:],
        "notes": notes,
        "warning": None,
        "seconds": round(time.perf_counter() - started, 3),
    }
