"""What changed between two versions of one video (V2 against V1, V3 against V2...).

INFORMATION ONLY: the result is saved in ``artifacts.recheck`` and never becomes an
issue, a count, a verdict or a forecast lock. Every old issue ends in one of:

* ``still_there``  the same check reports the same problem again;
* ``fixed``        proven: the check really ran on this version and found nothing, and
                   for on-screen text a second look at the picture agrees;
* ``please_check`` not found this time, but not proven either.

``new`` is an issue of this version that the earlier one did not have. Whatever is not
proven fixed is carried into the next comparison. Never raises into the job.
"""

from __future__ import annotations

import difflib
import logging
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from agents.base import resolve_model
from preprocessor.caption_recheck import MIN_REMAINING_SEC, _read_crops, make_crop
from preprocessor.frame_grab import grab_frame
from preprocessor.qc_checks import (
    _name_in_reading,
    has_sinhala,
    load_catalogues,
    load_thresholds,
    match_window,
    normalise_for_match,
    sinhala_match_key,
)
from preprocessor.sinhala_proofread import contains_word

logger = logging.getLogger("preprocessor.recheck_compare")

STAGE = "recheck_compare"
RECHECK_WARNING = "recheck_unavailable"  # not a *_failure: the report itself stands

STILL_THERE, NEW, PLEASE_CHECK, FIXED = "still_there", "new", "please_check", "fixed"
RESULTS = (STILL_THERE, NEW, PLEASE_CHECK, FIXED)

TEXT_CHECKS = frozenset({
    "contact_mismatch", "spelling_catalog", "sinhala_spelling", "sinhala_unjoined",
    "watermark", "text_cutoff",
})
TIME_CHECKS = frozenset({"silence", "black_frames", "freeze_frames"})
# These checks return "no issue" when their measurement is missing, so an empty result
# proves nothing unless the measurement is there.
QUALITY_METRICS = {
    "sustained_soft": "sharpness", "stutter": "frame_rate", "frame_repeats": "frame_rate",
    "bitrate_low": "bitrate", "compression_artifacts": "compression",
    "noise_high": "noise", "exposure_clipping": "exposure",
}

SAME_MOMENT_SEC = 2.0
SAME_LENGTH_SEC = 0.5
SAME_CAPTION_RATIO = 0.6
MAX_LOOKS = 16  # crops in the single second-look call

NOTE_NOT_RUN = "This check did not run on this version."
NOTE_NOT_MEASURED = "This could not be measured on this version."
NOTE_OCR_PARTIAL = "Not found this time, but some on-screen text could not be read."
NOTE_PROOFREAD = "The Sinhala spelling check did not run on this version."
NOTE_MOVED = (
    "Not found at the same moment, but the video length changed and this version has "
    "another problem of the same kind."
)
NOTE_MAYBE = "This may still be there. Please look at it."
NOTE_NO_LOOK = "Not found this time, but the picture could not be double-checked."
NOTE_UNREADABLE = "Not found this time, but the caption could not be read clearly."
NOTE_MEASURED_GONE = "Checked again and not found in this version."
NOTE_TEXT_GONE = "Checked again: this text is no longer there."


def _values(issue: dict[str, Any]) -> dict[str, Any]:
    evidence = issue.get("evidence")
    values = evidence.get("values") if isinstance(evidence, dict) else None
    return values if isinstance(values, dict) else {}


def _number(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _duration(artifacts: dict[str, Any]) -> float | None:
    return _number((artifacts.get("preprocessor") or {}).get("duration_sec"))


def _saved_issues(artifacts: dict[str, Any]) -> list[dict[str, Any]]:
    """The issues a report listed. An issue whose check was switched off since is kept."""
    items = (artifacts.get("findings") or {}).get("items") or []
    return [
        item for item in items
        if isinstance(item, dict) and item.get("check_id")
        and str(item.get("severity") or "").upper() in ("MUST_FIX", "RECOMMENDED")
    ]


# --------------------------------------------------------------------------- #
# the earlier version
# --------------------------------------------------------------------------- #
def load_recheck_base(db: Any, video: dict[str, Any]) -> dict[str, Any] | None:
    """The earlier version to compare with; None (and no query) for an ordinary upload."""
    root, previous = video.get("root_video_id"), video.get("previous_job_id")
    if not root or not previous:
        return None
    own_id = str(video.get("id"))
    base: dict[str, Any] = {
        "family_ids": [str(root)], "base_job_id": str(previous), "base_version": None,
        "version": None, "issues": [], "duration_sec": None, "error": None,
    }
    try:
        rows = db.table("videos").select("id").eq("root_video_id", root).execute().data or []
        others = {str(root), *(str(row["id"]) for row in rows)} - {own_id}
        base["family_ids"] = sorted(others)
        saved = (
            db.table("reports").select("job_id, created_at").in_("video_id", base["family_ids"])
            .order("created_at").execute().data or []
        )
        # One analysis run is one version, as in frontend/src/lib/videoVersions.js.
        jobs = list(dict.fromkeys(str(row["job_id"]) for row in saved if row.get("job_id")))
        base["version"] = len(jobs) + 1
        base["base_version"] = jobs.index(str(previous)) + 1
        report = (
            db.table("reports").select("full_report_json").eq("job_id", previous)
            .order("created_at", desc=True).limit(1).execute().data
        )[0]["full_report_json"]
        artifacts = report["artifacts"]
        base["duration_sec"] = _duration(artifacts)
        base["issues"] = [
            {"issue": issue, "job_id": str(previous)} for issue in _saved_issues(artifacts)
        ]
        # Not proven fixed last time: still open, with the version it was first seen in.
        base["issues"] += [
            {"issue": item["before"], "job_id": item.get("before_job_id") or str(previous)}
            for item in (artifacts.get("recheck") or {}).get("items") or []
            if item.get("result") == PLEASE_CHECK and isinstance(item.get("before"), dict)
        ]
    except Exception as exc:  # noqa: BLE001 - the analysis itself must still run
        logger.warning("Earlier version could not be loaded: %s: %s", type(exc).__name__, exc)
        base["error"] = "the earlier report could not be read"
    return base


# --------------------------------------------------------------------------- #
# matching: the same check about the same thing
# --------------------------------------------------------------------------- #
def _text_key(text: Any) -> str:
    return sinhala_match_key(text).lower() if has_sinhala(text) else normalise_for_match(text)


def _similarity(left: Any, right: Any) -> float:
    a, b = _text_key(left), _text_key(right)
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() if a and b else 0.0


def _start(issue: dict[str, Any]) -> float:
    return _number(issue.get("timestamp_start")) or 0.0


def _mismatch(old: dict[str, Any], new: dict[str, Any]) -> tuple[float, float] | None:
    """How far apart two issues of one check are (lower is closer); None: different things."""
    check_id = old["check_id"]
    a, b = _values(old), _values(new)
    gap = abs(_start(old) - _start(new))

    def same(*keys: str) -> bool:
        return all(str(a.get(key) or "").lower() == str(b.get(key) or "").lower() for key in keys)

    if check_id in TIME_CHECKS:
        a_end = _number(old.get("timestamp_end")) or _start(old)
        b_end = _number(new.get("timestamp_end")) or _start(new)
        overlap = min(a_end, b_end) - max(_start(old), _start(new))
        return (0.0, gap) if gap <= SAME_MOMENT_SEC or overlap > 0 else None
    if check_id == "contact_mismatch":
        return (0.0, gap) if same("kind", "value") else None
    if check_id == "spelling_catalog":
        if not same("catalogue", "matched_entry"):
            return None
        return (0.0 if same("window") else 1.0, gap)  # the name is still misspelled
    if check_id == "sinhala_spelling":
        words = [sinhala_match_key(v.get("suspected_word")) for v in (a, b)]
        return (0.0, gap) if words[0] == words[1] else None
    if check_id == "watermark":
        return (0.0, gap) if same("watermark_name") else None
    if check_id == "text_cutoff":
        ratio = _similarity(a.get("raw_text"), b.get("raw_text"))
        return (1.0 - ratio, gap) if ratio >= 0.8 else None
    if check_id == "hard_clipping":
        return (0.0, gap) if same("channel") else None
    if check_id == "duration_limit":
        return (0.0, gap) if same("platform") else None
    return (0.0, gap)  # one issue about the whole video


def match_issues(
    old: list[dict[str, Any]], new: list[dict[str, Any]],
) -> dict[int, int]:
    """One-to-one pairs {old index: new index}, closest first."""
    options = sorted(
        (distance, i, j)
        for i, before in enumerate(old) for j, after in enumerate(new)
        if before["check_id"] == after["check_id"]
        and (distance := _mismatch(before, after)) is not None
    )
    pairs: dict[int, int] = {}
    for _distance, i, j in options:
        if i not in pairs and j not in pairs.values():
            pairs[i] = j
    return pairs


# --------------------------------------------------------------------------- #
# is an unmatched old issue proven fixed?
# --------------------------------------------------------------------------- #
def _measured_result(
    issue: dict[str, Any], artifacts: dict[str, Any], checks: dict[str, Any],
    new: list[dict[str, Any]], base_duration: float | None,
) -> tuple[str, str]:
    """Audio and picture checks: measured on this version, or not proven."""
    check_id = issue["check_id"]
    if checks.get(check_id) != "measured":
        return PLEASE_CHECK, NOTE_NOT_RUN
    metric_id = QUALITY_METRICS.get(check_id)
    if metric_id:
        metric = next((
            row for row in (artifacts.get("quality") or {}).get("metrics") or []
            if isinstance(row, dict) and row.get("id") == metric_id
        ), {})
        rated = str(metric.get("rating") or "").strip().lower() not in ("", "not rated")
        if not rated or _number(metric.get("value")) is None:
            return PLEASE_CHECK, NOTE_NOT_MEASURED
    # Without an audio stream the lengths are not compared; the silence check says so.
    if check_id == "stream_length_mismatch" and checks.get("silence") == "unavailable":
        return PLEASE_CHECK, NOTE_NOT_MEASURED
    if check_id in TIME_CHECKS and any(row["check_id"] == check_id for row in new):
        duration = _duration(artifacts)
        if not duration or not base_duration or abs(duration - base_duration) > SAME_LENGTH_SEC:
            return PLEASE_CHECK, NOTE_MOVED
    return FIXED, NOTE_MEASURED_GONE


def _catalogue_entry(values: dict[str, Any]) -> dict[str, Any] | None:
    brand, term = load_catalogues(load_thresholds())
    entries = term if values.get("catalogue") == "term" else brand
    return next((row for row in entries if row.get("entry") == values.get("matched_entry")), None)


def _only_joiners(issue: dict[str, Any]) -> bool:
    """A spelling issue about joined letters only: the word and its correction differ in
    nothing but the invisible joiner. Text cannot settle it; the picture can."""
    values = _values(issue)
    word = sinhala_match_key(values.get("suspected_word"))
    return issue["check_id"] == "sinhala_spelling" and bool(word) \
        and word == sinhala_match_key(values.get("suggested_correction"))


def shows_problem(issue: dict[str, Any], text: str) -> bool:
    """Does this reading of a caption contain the old problem?"""
    check_id, values = issue["check_id"], _values(issue)
    if check_id == "sinhala_spelling":
        return contains_word(text, values.get("suspected_word"))
    if check_id == "watermark":
        return _name_in_reading(str(values.get("watermark_name") or ""), normalise_for_match(text))
    if check_id == "contact_mismatch":
        value = str(values.get("value") or "").lower()
        if values.get("kind") == "phone":
            return bool(value) and value[-9:] in re.sub(r"\D", "", text)
        joined = re.sub(r"\s*\.\s*", ".", text.lower())
        return bool(value) and re.search(
            rf"(?<![a-z0-9-]){re.escape(value)}(?![a-z0-9])", joined,
        ) is not None
    if check_id == "spelling_catalog":
        words = normalise_for_match(text).split()
        bad = normalise_for_match(values.get("window"))
        if bad and f" {bad} " in f" {' '.join(words)} ":
            return True
        entry = _catalogue_entry(values)
        width = int(entry["words"]) if entry else 0
        return bool(width) and any(
            (match_window(" ".join(words[i:i + width]), entry) or {}).get("kind") == "fuzzy"
            for i in range(len(words) - width + 1)
        )
    return False


def _seen_by_ocr(issue: dict[str, Any], ocr: dict[str, Any]) -> bool:
    """The old problem in ANY reading, even one too short to count as an issue."""
    entries = [
        row for key in ("texts", "watermarks") for row in ocr.get(key) or [] if isinstance(row, dict)
    ]
    if issue["check_id"] == "text_cutoff":
        return any(
            row.get("edge_contact", row.get("clipped_by_edge"))
            and _similarity(row.get("raw_text"), _values(issue).get("raw_text")) >= SAME_CAPTION_RATIO
            for row in entries
        )
    return any(shows_problem(issue, str(row.get("raw_text") or row.get("name") or "")) for row in entries)


def _where_to_look(issue: dict[str, Any], ocr: dict[str, Any]) -> tuple[float, Any, bool] | None:
    """(time, box, caption found): the closest caption now, else the old position."""
    values = _values(issue)
    old_ts = _number(values.get("view_ts"))
    if old_ts is None:  # reports saved before view_ts existed
        old_ts = _number(issue.get("timestamp_start"))
    captions = values.get("captions")
    wanted = values.get("line") or (captions or [None])[0] or values.get("raw_text")
    if issue["check_id"] != "watermark" and wanted:
        joiners = _only_joiners(issue)
        best: tuple[bool, float, float, dict[str, Any]] | None = None
        for row in ocr.get("texts") or []:
            if not isinstance(row, dict) or row.get("box_unreliable") or not row.get("box_2d"):
                continue
            ratio = _similarity(row.get("raw_text"), wanted)
            # Joined letters are judged on a caption that has the word, wherever it is now.
            has_word = joiners and shows_problem(issue, str(row.get("raw_text") or ""))
            if ratio < SAME_CAPTION_RATIO and not has_word:
                continue
            score = (has_word, ratio, -abs(float(row.get("timestamp_sec") or 0.0) - (old_ts or 0.0)))
            if best is None or score > best[:3]:
                best = (*score, row)
        if best is not None:
            return float(best[3].get("timestamp_sec") or 0.0), best[3]["box_2d"], True
    if old_ts is None or not values.get("box_2d"):
        return None
    return old_ts, values["box_2d"], False


def _look_again(
    issues: list[dict[str, Any]], ocr: dict[str, Any], video_path: str | Path,
    remaining_sec: float | None, model: str | None,
) -> tuple[list[tuple[str, str]], dict[str, Any]]:
    """One blind AI reading of the zoomed captions; it is never told what is suspected."""
    results = [(PLEASE_CHECK, NOTE_NO_LOOK)] * len(issues)
    look: dict[str, Any] = {"status": "skipped", "crops": 0}
    if not issues or (remaining_sec is not None and remaining_sec < MIN_REMAINING_SEC):
        return results, look
    crops: list[Any] = []
    asked: dict[int, tuple[int, bool]] = {}
    frames: dict[float, Any] = {}
    for index, issue in enumerate(issues):
        place = _where_to_look(issue, ocr)
        if place is None or len(crops) >= MAX_LOOKS:
            continue
        ts, box, found = place
        if ts not in frames:
            frames = {ts: grab_frame(video_path, ts)}  # keep one
        crop = make_crop(frames[ts], box, len(crops) + 1) if frames[ts] is not None else None
        if crop is not None:
            crops.append(crop)
            asked[len(crops)] = (index, found)
    if not crops:
        return results, look
    look["crops"] = len(crops)
    try:
        answers = _read_crops(crops, model or resolve_model("ocr"))
    except Exception as exc:  # noqa: BLE001 - every issue then stays "please check"
        logger.warning("Second look failed: %s", type(exc).__name__)
        return results, {**look, "status": "failed"}
    look["status"] = "measured"
    for number, (index, found) in asked.items():
        if number in answers:
            results[index] = _read_result(issues[index], answers[number], found)
    return results, look


def _read_result(issue: dict[str, Any], answer: dict[str, str], found: bool) -> tuple[str, str]:
    text = answer["text"].strip()
    if issue["check_id"] == "sinhala_unjoined":
        if answer["letters"] == "apart":
            return PLEASE_CHECK, NOTE_MAYBE
        if answer["letters"] == "unclear" or (found and not text):
            return PLEASE_CHECK, NOTE_UNREADABLE
    elif shows_problem(issue, text):
        if not _only_joiners(issue) or answer["letters"] == "apart":
            return PLEASE_CHECK, NOTE_MAYBE
        if answer["letters"] != "joined":
            return PLEASE_CHECK, NOTE_UNREADABLE
    elif issue["check_id"] == "text_cutoff" and not found:
        if _similarity(text, _values(issue).get("raw_text")) >= SAME_CAPTION_RATIO:
            return PLEASE_CHECK, NOTE_MAYBE
    if found and not text:
        return PLEASE_CHECK, NOTE_UNREADABLE
    if found:
        return FIXED, f'Checked again on the picture. The caption now reads "{text}".'
    return FIXED, NOTE_TEXT_GONE


def _text_result(
    issue: dict[str, Any], artifacts: dict[str, Any], checks: dict[str, Any],
) -> tuple[str, str] | None:
    """On-screen text: the result the readings alone allow; None: look at the picture."""
    check_id = issue["check_id"]
    if checks.get(check_id) != "measured":
        return PLEASE_CHECK, NOTE_NOT_RUN
    ocr = artifacts.get("ocr") or {}
    if ocr.get("status") != "measured":
        return PLEASE_CHECK, NOTE_OCR_PARTIAL
    if check_id in ("sinhala_spelling", "sinhala_unjoined"):
        # The spelling check says "measured" even when the proofreader did not run.
        proofread = artifacts.get("sinhala_proofread") or ocr.get("sinhala_proofread") or {}
        if proofread.get("status") != "measured":
            return PLEASE_CHECK, NOTE_PROOFREAD
        unjoined = proofread.get("unjoined") or {}
        if check_id == "sinhala_unjoined" and unjoined.get("captions_checked"):
            return FIXED, NOTE_MEASURED_GONE  # already read on zoomed captions
    if not _only_joiners(issue) and _seen_by_ocr(issue, ocr):
        return PLEASE_CHECK, NOTE_MAYBE
    return None


# --------------------------------------------------------------------------- #
# the comparison
# --------------------------------------------------------------------------- #
def _compare(
    base: dict[str, Any], artifacts: dict[str, Any], video_path: str | Path,
    remaining_sec: float | None, model: str | None,
) -> dict[str, Any]:
    old = [row["issue"] for row in base["issues"]]
    new = _saved_issues(artifacts)
    checks = artifacts.get("checks") or (artifacts.get("findings") or {}).get("checks") or {}
    pairs = match_issues(old, new)

    results: dict[int, tuple[str, str]] = {i: (STILL_THERE, "") for i in pairs}
    unsure: list[int] = []
    for i, issue in enumerate(old):
        if i in pairs:
            continue
        if issue["check_id"] in TEXT_CHECKS:
            result = _text_result(issue, artifacts, checks)
            if result is None:
                unsure.append(i)
                continue
        else:
            result = _measured_result(issue, artifacts, checks, new, base["duration_sec"])
        results[i] = result
    looked, look = _look_again(
        [old[i] for i in unsure], artifacts.get("ocr") or {}, video_path, remaining_sec, model,
    )
    results.update(zip(unsure, looked, strict=True))

    items = [
        {
            "result": results[i][0], "note": results[i][1], "before": issue,
            "before_job_id": base["issues"][i]["job_id"],
            "after": new[pairs[i]] if i in pairs else None,
        }
        for i, issue in enumerate(old)
    ]
    items += [
        {"result": NEW, "note": "", "before": None, "before_job_id": None, "after": issue}
        for j, issue in enumerate(new) if j not in pairs.values()
    ]
    items.sort(key=lambda item: RESULTS.index(item["result"]))  # stable: worst first
    return {"status": "compared", "reason": "", "items": items, "look": look}


def compare_versions(
    base: dict[str, Any],
    artifacts: dict[str, Any],
    video_path: str | Path,
    *,
    remaining_sec: float | None = None,
    model: str | None = None,
) -> dict[str, Any]:
    """``artifacts.recheck`` for this version. Never raises."""
    head = {key: base.get(key) for key in ("base_job_id", "base_version", "version")}
    reason = base.get("error")
    if not reason:
        try:
            result = {**head, **_compare(base, artifacts, video_path, remaining_sec, model)}
            result["counts"] = {
                name: sum(1 for item in result["items"] if item["result"] == name) for name in RESULTS
            }
            logger.info("Compared with version %s: %s", head["base_version"], result["counts"])
            return result
        except Exception as exc:  # noqa: BLE001 - the normal report must still be saved
            logger.exception("Version comparison failed: %s", type(exc).__name__)
            reason = "an unexpected error occurred"
    # The old issues are kept as "please check", so the next version still compares them.
    items = [
        {
            "result": PLEASE_CHECK, "note": "Not compared in this version.",
            "before": row["issue"], "before_job_id": row["job_id"], "after": None,
        }
        for row in base.get("issues") or []
    ]
    return {
        **head, "status": "unavailable", "reason": reason, "items": items,
        "counts": {name: len(items) if name == PLEASE_CHECK else 0 for name in RESULTS},
    }


def unavailable_warning(recheck: dict[str, Any]) -> dict[str, Any] | None:
    if recheck.get("status") == "compared":
        return None
    return {
        "agent": STAGE,
        "stage": STAGE,
        "warning_type": RECHECK_WARNING,
        "message": f"This version was not compared with the earlier one: {recheck.get('reason')}.",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
