from __future__ import annotations

import json
import logging
import time
from pathlib import Path
from typing import Any

from config.company_profile import localise
from agents.base import call_gemini, resolve_model
from preprocessor.qc_checks import build_overlays, has_sinhala, normalise_sinhala

logger = logging.getLogger("preprocessor.sinhala_proofread")

BACKEND_ROOT = Path(__file__).resolve().parent.parent
PROMPT_PATH = BACKEND_ROOT / "prompts" / "sinhala_proofread_prompt.txt"

STAGE = "sinhala_proofread"
DEFAULT_MODEL = "gemini-3.1-pro-preview"
MAX_LINES = 40
MAX_FINDINGS = 5
FAILURE_WARNING = "sinhala_proofread_failure"


def load_prompt() -> str:
    return PROMPT_PATH.read_text(encoding="utf-8")


def collect_sinhala_overlay_lines(
    ocr_facts: dict[str, Any] | None,
    *,
    max_lines: int = MAX_LINES,
) -> list[dict[str, Any]]:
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
        if not norm or not has_sinhala(norm) or norm in seen:
            continue
        seen.add(norm)
        unique.append({
            "line": norm,
            "raw_text": track["dominant"],
            "first_ts": round(float(track.get("first_ts") or 0.0), 3),
            "end_ts": round(float(track.get("end_ts") or 0.0), 3),
            "box_2d": list(track.get("dominant_box") or []),
        })
        if len(unique) >= max_lines:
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
        reason = str(row.get("reason") or "").strip()
        try:
            confidence = max(0.0, min(1.0, float(row.get("confidence") or 0.0)))
        except (TypeError, ValueError):
            confidence = 0.0
        flagged[(line_norm, word_norm)] = {
            "line": line_norm,
            "suspected_word": word_norm,
            "suggested_correction": correction,
            "reason": reason,
            "confidence": round(confidence, 3),
        }
    return flagged


def proofread_sinhala_overlays(
    ocr_facts: dict[str, Any] | None,
    *,
    model: str | None = None,
    max_lines: int = MAX_LINES,
    max_findings: int = MAX_FINDINGS,
) -> dict[str, Any]:
    started = time.perf_counter()
    lines = collect_sinhala_overlay_lines(ocr_facts, max_lines=max_lines)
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
    line_meta = {item["line"]: item for item in lines}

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
        line_norm, _word = key
        meta = line_meta.get(line_norm)
        if meta is None:
            continue
        row2 = second[key]
        correction = row1["suggested_correction"] or row2["suggested_correction"]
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
            "box_2d": meta["box_2d"],
        })

    agreed.sort(key=lambda item: (-item["confidence"], item["first_ts"]))
    kept = agreed[:max_findings]
    return {
        "status": "measured",
        "model": model_name,
        "lines_checked": len(lines),
        "items": kept,
        "warning": None,
        "seconds": round(time.perf_counter() - started, 3),
    }
