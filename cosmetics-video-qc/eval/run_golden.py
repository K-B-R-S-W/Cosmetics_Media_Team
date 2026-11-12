"""eval/run_golden.py — golden-video harness (P3.1).

Runs the EXISTING single-video pipeline for every video listed in
``eval/ground_truth/golden_expected.json``, saves the full report JSON to
``eval/out/<video>.json`` (gitignored) and prints a PASS/FAIL table.

It never copies pipeline code: each video goes through
``python -m worker.runner --single-video <video> --output-json <file>``
(``backend/worker/runner.py``), run with the backend folder as CWD.

Usage
-----
    python eval/run_golden.py              # run + check + clean up DB rows
    python eval/run_golden.py --keep       # keep the videos/reports/findings rows
    python eval/run_golden.py --dry-run    # validate the expected file only
    python eval/run_golden.py --video "blur heavy.mp4"
    python eval/run_golden.py --repeat 2   # run every video twice (costs money)
    python eval/run_golden.py --opencv-alone   # measure OpenCV without the pipeline
    python eval/run_golden.py --no-frontend    # skip the Analyzer-page test row

Schema notes (expected file)
----------------------------
``eval/ground_truth/golden_expected.json``::

    {
      "schema_version": 1,
      "tolerances_s": {
        "camera_event_match": 1.5,          # +/- seconds for a `detect` match
        "transition_exclusion_margin": 0.8  # margin around a `must_not_be_camera_motion`
      },
      "videos": [
        {
          "file": "cosmetic lk camera movement video + edits.mp4",
          "duration_s": 71.033,
          "events": [
            {
              "index": 1,
              "id": "zoom_in_1",
              "type": "zoom_in",
              "category": "camera_motion" | "editorial_transition",
              "start_s": 0.5,
              "end_s": 0.7,
              "hold_until_s": 13.7,          # optional
              "check": "detect" | "must_not_be_camera_motion" | "report_only",
              "description": "..."
            }
          ]
        }
      ]
    }

The timings are ground truth. Do not edit them without the user's approval.

Schema notes (pipeline report)
------------------------------
The file written by ``--output-json`` is ``{"status": ..., "artifacts": {...}}``.
Fields used by the checks:

* ``status``                          — "completed" | "failed"
* ``artifacts.warnings[]``            — ``{agent, stage, warning_type, message, timestamp}``
* ``artifacts.audio.transcript``      — full transcript text
* ``artifacts.audio.loudness``        — ``{lufs_integrated, lra, true_peak_dbtp, lufs_measured, lufs_reason, ...}``
* ``artifacts.findings.items[]``      — ``{title, severity, timestamp_start, timestamp_end, evidence, ...}``
* ``artifacts.preprocessor.keyframes[]`` — ``{timestamp_sec, path}`` (one still every 3 s)
* ``artifacts.audio.segments[]``      — transcript segments ``{start, end, text, ...}``
* events (P3.2 adds ``video_events``)  — ``{type, category, start_s, end_s}``; the
  harness also accepts ``artifacts.events.events`` (``VisualEvent`` dicts with
  ``category`` + ``start_sec``/``end_sec``).

Checks
------
(a) transcript WER against the hand-written ``Test/ALL VIDEOS/<name>.txt``
    (copied to ``eval/transcripts/``). Report only, never fails the run.
(b) camera events on the camera-movement video: every ``detect`` event must be
    reported as a camera-motion event of the matching type within
    ``camera_event_match``; no camera-motion event may overlap a
    ``must_not_be_camera_motion`` event (plus margin); ``report_only`` events
    are listed as found / not found.  EXPECTED TO FAIL in P3.1: the pipeline
    still sends only keyframes to Gemini. Recorded here, fixed in P3.2.
(c) every finding carries evidence and a timestamp that maps to a real
    extracted frame or transcript segment.
(d) loudness present and labelled LUFS (fails until Part B adds EBU R128).
(e) the report is not silently "completed" when a stage failed.

P3.3 Part A checks (structural, no new ground truth)
----------------------------------------------------
A1 evidence grounding: every finding has evidence (frame or transcript segment)
   and its timestamp comes from it; a null timestamp is allowed only when the
   finding itself says "unknown".
A2 timestamp/frame: every finding timestamp is inside 0..duration and its
   evidence frame exists on disk.
A3 transcript uncertainty: no Must-Fix finding rests only on a low-confidence or
   [inaudible] transcript segment.
A4 CTA: exactly one reconciled CTA verdict; conflicting statements must lower
   the confidence and say so.
A5 fail closed: a mocked malformed Gemini response (never a live call) must
   produce a warning and a "degraded" report, with no invented confidence.
A6 brand/catalog: product names normalise against ``backend/rules.json`` and a
   spelling variant must not produce a "wrong product" finding.
A7 API/UI honesty: the report the API serves states unknown / not measured /
   degraded honestly; the Analyzer page is covered by the frontend tests.
A8 audit trail: the saved report carries model per stage, prompt version,
   warnings and stage timings.
A11 expected issues (P5): prints every issue the report raised (title, severity,
   measured value); once the user fills ``eval/ground_truth/issues_expected.json``
   it also flags extra and missing ones. An empty list is INFO, never a failure.
A3/A4/A6/A9 report INFO "AI finders off" when ``QC_AI_FINDINGS`` was off for the
   run (the report records it in ``artifacts.qc_ai_findings``).

A3 (blur, measure only) prints the median/minimum Laplacian variance of the
extracted keyframes and the report's current blur/focus statement.
A4 (latency, measure only) prints the job accounting (stage sum vs total, Files
API upload, Supabase writes, the rest), what each stage did, OpenCV in the job
vs alone, and the retry/rate-limit evidence from the log.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))
EVAL_DIR = Path(__file__).resolve().parent
GOLDEN_JSON = EVAL_DIR / "ground_truth" / "golden_expected.json"
TRANSCRIPTS_DIR = EVAL_DIR / "transcripts"
OUT_DIR = EVAL_DIR / "out"
VIDEO_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"

# Keyframes are extracted one still every 3 s (preprocessor/extract_frames.py).
KEYFRAME_INTERVAL_SEC = 3.0
# A finding timestamp "maps" to a keyframe when it is inside half an interval.
FRAME_MATCH_TOLERANCE_SEC = KEYFRAME_INTERVAL_SEC / 2.0
# A finding timestamp "maps" to a transcript segment with this slack.
TRANSCRIPT_MATCH_SLACK_SEC = 0.5

VALID_CHECKS = {"detect", "must_not_be_camera_motion", "report_only"}
CAMERA_CATEGORIES = {"camera_motion", "camera", "motion"}

# --- P3.3 Part A constants ------------------------------------------------ #
# A finding timestamp must equal the evidence frame timestamp this closely.
EVIDENCE_FRAME_TS_TOLERANCE_SEC = 0.05
# A "weak" transcript segment cannot prove a Must-Fix finding on its own.
WEAK_SEGMENT_CONFIDENCE = {"low", "very_low", "none"}
INAUDIBLE_MARKER = "[inaudible]"
# Words in the finding text that explicitly mark an unknown timestamp.
UNKNOWN_MARKERS = ("unknown", "cannot tell", "not known")
CTA_PATTERN = re.compile(r"\bcta\b|call[-\s]?to[-\s]?action", re.IGNORECASE)
# A9: what counts as a blur/focus finding (same words as the A3 measurement).
BLUR_FINDING_PATTERN = re.compile(r"blur|focus|sharp", re.IGNORECASE)
# A9 (P3.3 Part C3): the separating rule between a real defect and a short blur
# moment is DURATION — a finding that names blur/focus/obscuring AND spans 3
# seconds or more (its own start/end). Shared with eval/focus_probe.py so the
# probe and the harness cannot disagree (no second implementation).
SUSTAINED_BLUR_PATTERN = re.compile(r"blur|focus|obscur|blocked", re.IGNORECASE)
SUSTAINED_BLUR_MIN_SECONDS = 3.0
# The stretch the human review calls a defect on "blur heavy" (see its note in
# eval/ground_truth/golden_expected.json).
BLUR_HEAVY_WINDOW_S = (0.0, 15.0)
# A9 (P3.3 Part C3): what the probe measured (eval/focus_probe.py --variant c,
# 3 runs per video; logs eval/_c3_probe_c.out and eval/_c3_probe_d.out). Both
# variants found the sustained foreground blur on "blur heavy" in 3 of 3 runs,
# but both also raised Must-Fix foreground blur on clips the human review
# passed, so the gate failed, no prompt or model change was kept, and A9 reports
# KNOWN LIMIT instead of FAIL when "blur heavy" has no such finding.
BLUR_PROBE_RUNS = 3
BLUR_PROBE_HITS_BLUR_HEAVY = 3
BLUR_PROBE_FALSE_POSITIVES = (
    "jade_roller 3/3 and camera movement 2/3 with variant C, jade_roller 3/3 with variant D"
)
WRONG_PRODUCT_PATTERN = re.compile(r"wrong product|incorrect product|product mismatch", re.IGNORECASE)
# Fuzzy match used to decide whether a "wrong product" finding names a product
# that is actually in rules.json (i.e. the finding came from a spelling variant).
PRODUCT_NAME_MATCH_RATIO = 0.85


# --------------------------------------------------------------------------- #
# expected-file loading / validation
# --------------------------------------------------------------------------- #
def load_expected(path: Path) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def validate_expected(data: dict) -> list[str]:
    """Return a list of schema problems (empty list == valid)."""
    problems: list[str] = []
    if not isinstance(data, dict):
        return ["expected file must be a JSON object"]
    if data.get("schema_version") != 1:
        problems.append(f"schema_version must be 1, got {data.get('schema_version')!r}")

    tolerances = data.get("tolerances_s")
    if not isinstance(tolerances, dict):
        problems.append("tolerances_s must be an object")
    else:
        for key in ("camera_event_match", "transition_exclusion_margin"):
            value = tolerances.get(key)
            if not isinstance(value, (int, float)) or isinstance(value, bool) or value < 0:
                problems.append(f"tolerances_s.{key} must be a non-negative number")

    videos = data.get("videos")
    if not isinstance(videos, list) or not videos:
        problems.append("videos must be a non-empty list")
        return problems

    for v_idx, video in enumerate(videos):
        label = f"videos[{v_idx}]"
        if not isinstance(video, dict):
            problems.append(f"{label} must be an object")
            continue
        if not isinstance(video.get("file"), str) or not video["file"].strip():
            problems.append(f"{label}.file must be a non-empty string")
        duration = video.get("duration_s")
        if not isinstance(duration, (int, float)) or isinstance(duration, bool) or duration <= 0:
            problems.append(f"{label}.duration_s must be a positive number")

        events = video.get("events")
        if not isinstance(events, list):
            problems.append(f"{label}.events must be a list")
            continue
        for e_idx, event in enumerate(events):
            elabel = f"{label}.events[{e_idx}]"
            if not isinstance(event, dict):
                problems.append(f"{elabel} must be an object")
                continue
            for key in ("id", "type", "category", "description"):
                if not isinstance(event.get(key), str) or not event[key].strip():
                    problems.append(f"{elabel}.{key} must be a non-empty string")
            if event.get("check") not in VALID_CHECKS:
                problems.append(
                    f"{elabel}.check must be one of {sorted(VALID_CHECKS)}, got {event.get('check')!r}"
                )
            start = event.get("start_s")
            end = event.get("end_s")
            if not isinstance(start, (int, float)) or isinstance(start, bool) or start < 0:
                problems.append(f"{elabel}.start_s must be a non-negative number")
            if not isinstance(end, (int, float)) or isinstance(end, bool) or end < 0:
                problems.append(f"{elabel}.end_s must be a non-negative number")
            if isinstance(start, (int, float)) and isinstance(end, (int, float)) and end < start:
                problems.append(f"{elabel}.end_s must be >= start_s")
            if isinstance(duration, (int, float)) and isinstance(end, (int, float)) and end > duration:
                problems.append(f"{elabel}.end_s must be inside the video duration")
            hold = event.get("hold_until_s")
            if hold is not None and (not isinstance(hold, (int, float)) or hold < end):
                problems.append(f"{elabel}.hold_until_s must be a number >= end_s")
    return problems


# --------------------------------------------------------------------------- #
# transcript references
# --------------------------------------------------------------------------- #
_TS_PATTERN = re.compile(
    r"\[\s*\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[–—\-]\s*\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?\s*\]"
)
_SPEAKER_PATTERN = re.compile(r"(?im)^\s*[-–—]?\s*speaker\s*\d+\s*:?\s*$")
_SPEAKER_INLINE = re.compile(r"(?im)^\s*[-–—]?\s*(?:speaker\s*\d+|s\d+)\s*:\s*")
_STAGE_NOTE_PATTERN = re.compile(r"\([^)]*\)")


def find_reference(video_file: str) -> Path | None:
    """Hand-written transcripts use inconsistent names: <stem>.txt, <stem>.mp4.txt, ..."""
    stem = Path(video_file).stem
    names = (f"{video_file}.txt", f"{stem}.txt", f"{stem}.mp4.txt")
    for folder in (TRANSCRIPTS_DIR, VIDEO_DIR):
        for name in names:
            candidate = folder / name
            if candidate.exists():
                return candidate
    return None


def normalise_transcript(text: str) -> str:
    """Strip timestamps, speaker labels and parenthetical stage notes, then collapse spaces.

    The ``blur heavy`` reference contains annotations such as
    ``[00:00 – 00:04] - Speaker 1`` and ``(voice is low, ...)``; leaving them in
    gave a misleading WER of 0.771 in P2.1.
    """
    text = _TS_PATTERN.sub(" ", text)
    text = _STAGE_NOTE_PATTERN.sub(" ", text)
    text = _SPEAKER_PATTERN.sub(" ", text)
    text = _SPEAKER_INLINE.sub(" ", text)
    text = text.lower()
    text = re.sub(r"[\u200b-\u200d\ufeff]", "", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def compute_wer(reference: str, hypothesis: str) -> float | None:
    try:
        from jiwer import wer as word_error_rate
    except ImportError:
        return None
    ref = normalise_transcript(reference)
    hyp = normalise_transcript(hypothesis)
    if not ref:
        return None
    return float(word_error_rate(ref, hyp))


# --------------------------------------------------------------------------- #
# report helpers
# --------------------------------------------------------------------------- #
def _as_float(value) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
            return None
        return float(value)
    return None


def collect_events(report: dict) -> list[dict]:
    """Gather timestamped events from the first place the pipeline stored them.

    The pipeline writes the whole-video pass to ``artifacts.report.video_events``
    and to the stage output ``artifacts.events.video_events``; they are the same
    events, so only the first non-empty source is used (no double counting).
    """
    artifacts = report.get("artifacts") or {}
    sources = [
        (artifacts.get("report") or {}).get("video_events"),
        artifacts.get("video_events"),
        (artifacts.get("events") or {}).get("video_events"),
        (artifacts.get("events") or {}).get("events"),
    ]
    events: list[dict] = []
    for source in sources:
        if not isinstance(source, list) or not source:
            continue
        for raw in source:
            if not isinstance(raw, dict):
                continue
            start = _as_float(raw.get("start_s"))
            if start is None:
                start = _as_float(raw.get("start_sec"))
            if start is None:
                start = _as_float(raw.get("timestamp_start"))
            end = _as_float(raw.get("end_s"))
            if end is None:
                end = _as_float(raw.get("end_sec"))
            if end is None:
                end = _as_float(raw.get("timestamp_end"))
            if start is None:
                continue
            if end is None:
                end = start
            category = str(raw.get("category") or "").strip().lower()
            event_type = str(raw.get("type") or raw.get("event_type") or "").strip().lower()
            if not event_type and category:
                event_type = category
            events.append({
                "type": event_type,
                "category": category,
                "start_s": start,
                "end_s": end,
                "description": str(raw.get("description") or ""),
            })
        break  # first non-empty source wins
    return events


def _normalise_type(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", value.strip().lower()).strip("_")


def is_camera_motion(event: dict) -> bool:
    # VisualEvent has no camera category; never guess one from the description.
    return event.get("category") in CAMERA_CATEGORIES


def _best_camera_match(camera_events: list[dict], expected: dict, tolerance: float) -> dict | None:
    """Closest camera-motion event of the expected type within the tolerance."""
    wanted = _normalise_type(str(expected.get("type", "")))
    candidates = [
        e for e in camera_events
        if _normalise_type(e["type"]) == wanted
        and e["start_s"] <= float(expected["end_s"]) + tolerance
        and e["end_s"] >= float(expected["start_s"]) - tolerance
    ]
    if not candidates:
        return None
    return min(candidates, key=lambda e: abs(e["start_s"] - float(expected["start_s"])))


def _timing_error(event: dict, expected: dict) -> float:
    return abs(float(event["start_s"]) - float(expected["start_s"]))


def check_camera_events(report: dict, video: dict, tolerances: dict) -> tuple[str, list[str]]:
    match_tolerance = float(tolerances.get("camera_event_match", 1.5))
    margin = float(tolerances.get("transition_exclusion_margin", 0.8))
    events = collect_events(report)
    camera_events = [e for e in events if is_camera_motion(e)]

    details: list[str] = []
    failures = 0

    detect_events = [e for e in video.get("events", []) if e.get("check") == "detect"]
    forbidden_events = [e for e in video.get("events", []) if e.get("check") == "must_not_be_camera_motion"]
    report_only = [e for e in video.get("events", []) if e.get("check") == "report_only"]

    for expected in detect_events:
        found = _best_camera_match(camera_events, expected, match_tolerance)
        if found:
            details.append(
                f"detect {expected['id']} ({expected['type']} {expected['start_s']}-{expected['end_s']}s): FOUND "
                f"at {found['start_s']:.1f}s (error {_timing_error(found, expected):.1f}s)"
            )
        else:
            failures += 1
            details.append(
                f"detect {expected['id']} ({expected['type']} {expected['start_s']}-{expected['end_s']}s): "
                f"MISSING (no {expected['type']} camera-motion event within +/-{match_tolerance}s)"
            )

    for expected in forbidden_events:
        window_start = float(expected["start_s"]) - margin
        window_end = float(expected["end_s"]) + margin
        overlapping = [
            e for e in camera_events
            if e["start_s"] < window_end and e["end_s"] > window_start
        ]
        if overlapping:
            failures += 1
            listed = ", ".join(
                f"{e['type'] or e['category']} {e['start_s']:.2f}-{e['end_s']:.2f}s" for e in overlapping
            )
            details.append(
                f"must_not_be_camera_motion {expected['id']} ({expected['start_s']}-{expected['end_s']}s): "
                f"FAILED (reported as camera motion: {listed})"
            )
        else:
            details.append(
                f"must_not_be_camera_motion {expected['id']} ({expected['start_s']}-{expected['end_s']}s): clean"
            )

    for expected in report_only:
        found = _best_camera_match(camera_events, expected, match_tolerance)
        details.append(
            f"report_only {expected['id']} ({expected['type']} {expected['start_s']}-{expected['end_s']}s): "
            f"{'found' if found else 'not found'}"
        )

    details.append(f"camera-motion events in report: {len(camera_events)} (all events: {len(events)})")
    if not camera_events:
        details.append("NOTE: the pipeline reports no camera-motion events at all (keyframe-only review; P3.2 fixes this).")
    return ("PASS" if failures == 0 else "FAIL"), details


def _finding_timestamp(finding: dict) -> float | None:
    for key in ("timestamp_start", "timestamp_start_sec"):
        value = _as_float(finding.get(key))
        if value is not None:
            return value
    return None


def check_findings_evidence(report: dict) -> tuple[str, list[str]]:
    artifacts = report.get("artifacts") or {}
    qc = artifacts.get("findings") or {}
    items = qc.get("items") or qc.get("findings") or []
    keyframes = (artifacts.get("preprocessor") or {}).get("keyframes") or []
    segments = (artifacts.get("audio") or {}).get("segments") or []

    frame_times = [
        t for t in (_as_float(kf.get("timestamp_sec")) for kf in keyframes if isinstance(kf, dict))
        if t is not None
    ]

    def maps_to_frame(ts: float) -> bool:
        return any(abs(ts - ft) <= FRAME_MATCH_TOLERANCE_SEC for ft in frame_times)

    def maps_to_transcript(ts: float) -> bool:
        for seg in segments:
            if not isinstance(seg, dict):
                continue
            start = _as_float(seg.get("start"))
            end = _as_float(seg.get("end"))
            if start is None or end is None:
                continue
            if start - TRANSCRIPT_MATCH_SLACK_SEC <= ts <= end + TRANSCRIPT_MATCH_SLACK_SEC:
                return True
        return False

    details: list[str] = []
    missing_evidence: list[str] = []
    missing_timestamp: list[str] = []
    unmapped: list[str] = []
    marked_unknown: list[str] = []
    measured: list[str] = []

    for finding in items:
        if not isinstance(finding, dict):
            continue
        title = str(finding.get("title") or finding.get("id") or "finding")
        # P3.3 B1: a finding the pipeline marked "unknown" has no evidence by design
        # (absence findings such as a missing logo/CTA). It is counted, not failed.
        if _evidence_is_unknown(finding):
            marked_unknown.append(title)
            continue
        # P5 Part 1: a measured QC issue carries its own numbers as evidence (there
        # is no frame to point at), so it is grounded, not unmapped.
        if _evidence_is_measured(finding):
            measured.append(title)
            continue
        if not finding.get("evidence"):
            missing_evidence.append(title)
        ts = _finding_timestamp(finding)
        if ts is None:
            missing_timestamp.append(title)
            continue
        if not (maps_to_frame(ts) or maps_to_transcript(ts)):
            unmapped.append(f"{title} @ {ts:.2f}s")

    details.append(
        f"findings={len(items)}  with evidence={len(items) - len(missing_evidence) - len(marked_unknown)}  "
        f"with timestamp={len(items) - len(missing_timestamp) - len(marked_unknown) - len(measured)}  "
        f"mapped to frame/transcript="
        f"{len(items) - len(missing_timestamp) - len(unmapped) - len(marked_unknown) - len(measured)}"
        f"  measured evidence={len(measured)}  marked unknown={len(marked_unknown)}"
    )
    if missing_evidence:
        details.append("no evidence: " + "; ".join(missing_evidence))
    if missing_timestamp:
        details.append("no timestamp: " + "; ".join(missing_timestamp))
    if unmapped:
        details.append("timestamp not mapped to a keyframe or transcript segment: " + "; ".join(unmapped))
    if marked_unknown:
        details.append("evidence marked unknown (no frame, no transcript segment): " + "; ".join(marked_unknown))

    failed = bool(missing_evidence or missing_timestamp or unmapped)
    return ("FAIL" if failed else "PASS"), details


def check_loudness(report: dict) -> tuple[str, list[str]]:
    artifacts = report.get("artifacts") or {}
    audio = artifacts.get("audio") or {}
    loudness = audio.get("loudness") if isinstance(audio.get("loudness"), dict) else {}
    if not loudness:
        loudness = audio

    value = _as_float(loudness.get("lufs_integrated"))
    lra = _as_float(loudness.get("lra"))
    peak = _as_float(loudness.get("true_peak_dbtp"))
    reason = loudness.get("lufs_reason") or loudness.get("reason")

    details: list[str] = []
    if value is None:
        details.append("no integrated LUFS measurement" + (f" (reason: {reason})" if reason else ""))
        if "voice_rms_dbfs" in audio:
            details.append("only legacy RMS dBFS values are present (dBFS is not LUFS)")
        return "FAIL", details

    details.append(f"integrated loudness {value:.1f} LUFS")
    if lra is not None:
        details.append(f"loudness range {lra:.1f} LU")
    if peak is not None:
        details.append(f"true peak {peak:.1f} dBTP")
    return "PASS", details


def check_report_status(report: dict) -> tuple[str, list[str]]:
    artifacts = report.get("artifacts") or {}
    warnings = artifacts.get("warnings") or []
    status = str(report.get("status") or "").lower()

    failed_stages = []
    for warning in warnings:
        if not isinstance(warning, dict):
            continue
        warning_type = str(warning.get("warning_type") or "").lower()
        message = str(warning.get("message") or "").lower()
        if "failure" in warning_type or "failed" in message:
            failed_stages.append(f"{warning.get('stage') or '?'}:{warning.get('agent') or '?'}")

    details = [f"status={status or 'missing'}  warnings={len(warnings)}"]
    if failed_stages:
        details.append("stage failures: " + ", ".join(sorted(set(failed_stages))))
        if status in ("degraded", "failed"):
            return "PASS", details
        return "FAIL", details + ["a stage failed but the report still claims to be complete (expected 'degraded')"]
    return "PASS", details


# --------------------------------------------------------------------------- #
# P3.3 Part A: structural checks A1-A8 (no new ground truth, no live calls)
# --------------------------------------------------------------------------- #
def report_findings(report: dict) -> list[dict]:
    artifacts = report.get("artifacts") or {}
    qc = artifacts.get("findings") or {}
    items = qc.get("items") or qc.get("findings") or []
    return [item for item in items if isinstance(item, dict)]


def report_segments(report: dict) -> list[dict]:
    artifacts = report.get("artifacts") or {}
    segments = (artifacts.get("audio") or {}).get("segments") or []
    return [segment for segment in segments if isinstance(segment, dict)]


def report_keyframes(report: dict) -> list[dict]:
    artifacts = report.get("artifacts") or {}
    keyframes = (artifacts.get("preprocessor") or {}).get("keyframes") or []
    return [kf for kf in keyframes if isinstance(kf, dict)]


def report_warnings(report: dict) -> list[dict]:
    artifacts = report.get("artifacts") or {}
    return [w for w in (artifacts.get("warnings") or []) if isinstance(w, dict)]


def report_duration(report: dict, video: dict | None = None) -> float | None:
    artifacts = report.get("artifacts") or {}
    value = _as_float((artifacts.get("preprocessor") or {}).get("duration_sec"))
    if value is not None:
        return value
    if video:
        return _as_float(video.get("duration_s"))
    return None


def _finding_text(finding: dict) -> str:
    return " ".join(
        str(finding.get(key) or "") for key in ("title", "description", "recommendation")
    ).strip()


def _is_unknown_finding(finding: dict) -> bool:
    text = _finding_text(finding).lower()
    return any(marker in text for marker in UNKNOWN_MARKERS)


def _evidence_is_unknown(finding: dict) -> bool:
    """True when the pipeline itself marked the evidence unknown (P3.3 B1, A1/A2)."""
    evidence = finding.get("evidence")
    return isinstance(evidence, dict) and str(evidence.get("status") or "").lower() == "unknown"


def _evidence_is_measured(finding: dict) -> bool:
    """P5 Part 1: a QC check grounds its issue with a MEASUREMENT, not a frame.

    ``evidence = {"status": "measured", "values": {...}}`` is a real measurement
    (ffmpeg/ffprobe/OpenCV/numpy), so A1/A2 accept it exactly like a frame.
    """
    evidence = finding.get("evidence")
    if not isinstance(evidence, dict):
        return False
    if str(evidence.get("status") or "").strip().lower() != "measured":
        return False
    values = evidence.get("values")
    return isinstance(values, dict) and bool(values)


def ai_finders_off(report: dict) -> bool:
    """P5 STEP 1: the report records whether the old AI finders were called."""
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    return str(artifacts.get("qc_ai_findings") or "").strip().lower() == "off"


def _evidence_frame(finding: dict) -> dict | None:
    evidence = finding.get("evidence")
    if isinstance(evidence, dict) and isinstance(evidence.get("frame"), dict):
        return evidence["frame"]
    return None


def _evidence_segments(finding: dict) -> list[dict]:
    evidence = finding.get("evidence")
    if not isinstance(evidence, dict):
        return []
    for key in ("segments", "transcript_segments"):
        value = evidence.get(key)
        if isinstance(value, list):
            return [segment for segment in value if isinstance(segment, dict)]
    for key in ("segment", "transcript_segment"):
        value = evidence.get(key)
        if isinstance(value, dict):
            return [value]
    return []


def _segment_covers(segment: dict, timestamp: float) -> bool:
    start = _as_float(segment.get("start"))
    end = _as_float(segment.get("end"))
    if start is None or end is None:
        return False
    return start - TRANSCRIPT_MATCH_SLACK_SEC <= timestamp <= end + TRANSCRIPT_MATCH_SLACK_SEC


def _resolve_evidence_path(raw_path) -> Path | None:
    if not isinstance(raw_path, str) or not raw_path.strip():
        return None
    candidate = Path(raw_path)
    if candidate.is_absolute():
        return candidate
    return BACKEND / candidate


def check_a1_evidence_grounding(report: dict) -> tuple[str, list[str]]:
    """A1: evidence exists and the finding timestamp comes from that evidence."""
    findings = report_findings(report)
    if not findings:
        return "INFO", ["the report has no findings to check"]

    problems: list[str] = []
    grounded = 0
    for finding in findings:
        title = str(finding.get("title") or finding.get("id") or "finding")
        timestamp = _finding_timestamp(finding)
        frame = _evidence_frame(finding)
        segments = _evidence_segments(finding)
        if frame is None and not segments:
            if _evidence_is_measured(finding):
                # P5: the number IS the evidence; A2 separately checks the file.
                grounded += 1
                continue
            if timestamp is None and (_is_unknown_finding(finding) or _evidence_is_unknown(finding)):
                grounded += 1
                continue
            if timestamp is None:
                problems.append(f"{title!r}: no evidence and no timestamp, but it does not say 'unknown'")
            else:
                problems.append(f"{title!r}: timestamp {timestamp:.2f}s has no evidence id (frame or segment)")
            continue
        if timestamp is None:
            if _is_unknown_finding(finding):
                grounded += 1
                continue
            problems.append(f"{title!r}: null timestamp but the finding does not say 'unknown'")
            continue
        if frame is not None:
            frame_ts = _as_float(frame.get("timestamp_sec"))
            if frame_ts is None:
                problems.append(f"{title!r}: evidence frame has no timestamp_sec")
                continue
            if abs(frame_ts - timestamp) > EVIDENCE_FRAME_TS_TOLERANCE_SEC:
                problems.append(
                    f"{title!r}: timestamp {timestamp:.2f}s does not come from its evidence frame {frame_ts:.2f}s"
                )
                continue
        if segments and not any(_segment_covers(segment, timestamp) for segment in segments):
            problems.append(f"{title!r}: timestamp {timestamp:.2f}s is outside its evidence transcript segment")
            continue
        grounded += 1

    details = [f"findings={len(findings)}  grounded in evidence={grounded}  problems={len(problems)}"]
    details.extend(problems[:8])
    return ("PASS" if not problems else "FAIL"), details


def check_a2_timestamp_and_frame(report: dict, video: dict | None = None) -> tuple[str, list[str]]:
    """A2: timestamps inside 0..duration and the evidence frame exists on disk."""
    findings = report_findings(report)
    duration = report_duration(report, video)
    if not findings:
        return "INFO", ["the report has no findings to check"]
    if duration is None:
        return "INFO", ["the report has no duration (preprocessor.duration_sec missing); range cannot be checked"]

    problems: list[str] = []
    checked_frames = 0
    missing_frames = 0
    for finding in findings:
        title = str(finding.get("title") or finding.get("id") or "finding")
        timestamp = _finding_timestamp(finding)
        if timestamp is not None and not (0.0 <= timestamp <= duration):
            problems.append(f"{title!r}: timestamp {timestamp:.2f}s is outside 0..{duration:.2f}s")
        frame = _evidence_frame(finding)
        if frame is None:
            if _evidence_is_measured(finding):
                # P5: a measured QC issue has no frame file to look for.
                continue
            if timestamp is not None:
                problems.append(f"{title!r}: no evidence frame at {timestamp:.2f}s")
            continue
        frame_ts = _as_float(frame.get("timestamp_sec"))
        if frame_ts is not None and not (0.0 <= frame_ts <= duration):
            problems.append(f"{title!r}: evidence frame timestamp {frame_ts:.2f}s is outside the video")
        path = _resolve_evidence_path(frame.get("path"))
        if path is None:
            problems.append(f"{title!r}: evidence frame has no path")
            continue
        checked_frames += 1
        if not path.exists():
            missing_frames += 1
            problems.append(f"{title!r}: evidence frame file missing on disk ({path.name})")

    details = [
        f"findings={len(findings)}  duration={duration:.2f}s  frames checked={checked_frames}  "
        f"missing files={missing_frames}  problems={len(problems)}"
    ]
    details.extend(problems[:8])
    return ("PASS" if not problems else "FAIL"), details


def _segment_is_weak(segment: dict) -> bool:
    confidence = str(segment.get("confidence") or "").strip().lower()
    if confidence in WEAK_SEGMENT_CONFIDENCE:
        return True
    return INAUDIBLE_MARKER in str(segment.get("text") or "").lower()


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", str(text or "").lower())


def _shares_phrase(finding_text: str, segment_text: str, window: int = 5) -> bool:
    """True when the finding quotes a >=5-word run of the segment text."""
    segment_words = _words(segment_text)
    if len(segment_words) < window:
        return False
    finding_words = " " + " ".join(_words(finding_text)) + " "
    for index in range(len(segment_words) - window + 1):
        phrase = " ".join(segment_words[index:index + window])
        if phrase in finding_words:
            return True
    return False


def check_a3_transcript_uncertainty(report: dict) -> tuple[str, list[str]]:
    """A3: no Must-Fix finding rests only on a low-confidence/[inaudible] segment."""
    if ai_finders_off(report):
        return "INFO", ["AI finders off"]
    findings = report_findings(report)
    must_fix = [f for f in findings if str(f.get("severity") or "").upper() == "MUST_FIX"]
    if not must_fix:
        return "INFO", ["no Must-Fix findings in the report; nothing to prove against the transcript"]

    segments = report_segments(report)
    if not segments:
        return "INFO", ["the report has no transcript segments (transcription failed or was skipped)"]
    if not any("confidence" in segment for segment in segments):
        return "INFO", ["transcript segments carry no confidence labels; weak evidence cannot be identified"]

    weak = [segment for segment in segments if _segment_is_weak(segment)]
    if not weak:
        return "PASS", [
            f"Must-Fix findings={len(must_fix)}; transcript segments={len(segments)}; "
            "no low-confidence or [inaudible] segment"
        ]

    problems: list[str] = []
    for finding in must_fix:
        title = str(finding.get("title") or "finding")
        text = _finding_text(finding)
        quoted = [s for s in weak if _shares_phrase(text, s.get("text") or "")]
        if quoted:
            problems.append(
                f"{title!r}: quotes a weak segment "
                f"({quoted[0].get('start')}-{quoted[0].get('end')}s, confidence={quoted[0].get('confidence')})"
            )
            continue
        timestamp = _finding_timestamp(finding)
        if timestamp is None:
            continue
        covering = [s for s in segments if _segment_covers(s, timestamp)]
        if covering and all(_segment_is_weak(s) for s in covering):
            problems.append(
                f"{title!r}: timestamp {timestamp:.2f}s falls only inside weak segment(s)"
            )

    details = [
        f"Must-Fix findings={len(must_fix)}  weak segments={len(weak)}  problems={len(problems)}"
    ]
    details.extend(problems[:8])
    return ("PASS" if not problems else "FAIL"), details


def _cta_polarity(text: str) -> str:
    lowered = str(text or "").lower()
    if any(word in lowered for word in ("missing", "absent", "no cta", "not present", "none")):
        return "missing"
    if any(word in lowered for word in ("incorrect", "wrong", "mismatch", "unapproved")):
        return "incorrect"
    return "present"


def collect_cta_statements(report: dict) -> list[dict]:
    """Every CTA statement the report makes, with where it came from."""
    artifacts = report.get("artifacts") or {}
    statements: list[dict] = []

    intelligence = artifacts.get("intelligence") or {}
    narrative = intelligence.get("narrative_features") or {}
    if isinstance(narrative, dict) and (narrative.get("cta_type") or narrative.get("cta_text")):
        statements.append({
            "source": "intelligence.narrative_features",
            "text": f"cta_type={narrative.get('cta_type')!r} cta_text={narrative.get('cta_text')!r}",
            "polarity": _cta_polarity(f"{narrative.get('cta_type')} {narrative.get('cta_text')}"),
            "confidence": _as_float(narrative.get("confidence")),
            "reconciled": bool(narrative.get("sources") or narrative.get("conflict")),
        })

    for finding in report_findings(report):
        text = _finding_text(finding)
        if not CTA_PATTERN.search(text):
            continue
        statements.append({
            "source": f"finding:{finding.get('title')} ({finding.get('severity')})",
            "text": text,
            "polarity": _cta_polarity(text),
            "confidence": _as_float(finding.get("confidence")),
            "reconciled": False,
        })

    for key in ("cta_verdict", "cta"):
        value = artifacts.get(key)
        if isinstance(value, dict):
            as_text = json.dumps(value, ensure_ascii=False)
            statements.append({
                "source": f"artifacts.{key}",
                "text": as_text[:160],
                "polarity": _cta_polarity(as_text),
                "confidence": _as_float(value.get("confidence")),
                # P3.3 B2 (A4): a conflict may lower the confidence to a label
                # ("low") instead of an invented number.
                "confidence_label": value.get("confidence") if isinstance(value.get("confidence"), str) else None,
                "reconciled": bool(value.get("sources") or value.get("conflict")),
            })
    return statements


def check_a4_cta_verdict(report: dict) -> tuple[str, list[str]]:
    """A4: one reconciled CTA verdict; conflicts lower the confidence and say so."""
    if ai_finders_off(report):
        return "INFO", ["AI finders off"]
    statements = collect_cta_statements(report)
    if not statements:
        return "FAIL", ["no CTA verdict and no CTA statement anywhere in the report"]

    verdicts = [s for s in statements if s["source"].startswith("artifacts.")]
    reconciled = [s for s in statements if s["reconciled"]]
    polarities = sorted({s["polarity"] for s in statements})
    details = [f"CTA statements={len(statements)}  polarities={polarities}  explicit verdicts={len(verdicts)}"]
    details.extend(f"  {s['source']}: {s['text'][:110]}" for s in statements[:6])

    if reconciled:
        verdict = reconciled[0]
        if len(polarities) > 1 and verdict["confidence"] is None and not verdict.get("confidence_label"):
            return "FAIL", details + ["conflicting CTA sources but the verdict has no confidence"]
        stated = verdict["confidence"] if verdict["confidence"] is not None else verdict.get("confidence_label")
        return "PASS", details + [f"reconciled verdict found (confidence {stated})"]
    if len(polarities) > 1:
        return "FAIL", details + [
            f"{len(statements)} unreconciled CTA statements disagree ({', '.join(polarities)}); "
            "no single verdict, no stated conflict"
        ]
    if len(verdicts) == 1:
        return "INFO", details + ["one explicit CTA verdict but it carries no sources/conflict fields"]
    return "INFO", details + ["CTA information exists only as separate statements; nothing to reconcile yet"]


def _degrading_rule():
    """The orchestrator's own rule for 'this warning makes the report degraded'."""
    try:
        from worker.orchestrator import _is_degrading_warning
        return _is_degrading_warning, None
    except Exception as exc:  # pragma: no cover - only when the backend cannot import
        def fallback(warning: dict) -> bool:
            warning_type = str((warning or {}).get("warning_type") or "")
            return (
                warning_type.endswith("_failure")
                or warning_type.endswith("_invalid_shape")
                or warning_type in {
                    "degraded_snapshots_only", "detector_degraded", "video_events_failure",
                    "visual_response_invalid_shape",
                }
            )
        return fallback, f"{type(exc).__name__}: {exc}"


# A valid JSON answer with a shape no agent can use (the A5 failure mode).
MALFORMED_GEMINI_PAYLOAD = {"unexpected_key": "the model answered with a shape we do not use"}


def _mock_agent_call(module):
    """Replace the agent module's imported call_gemini; returns a restore callback."""
    original = getattr(module, "call_gemini")
    module.call_gemini = lambda *args, **kwargs: MALFORMED_GEMINI_PAYLOAD

    def restore() -> None:
        module.call_gemini = original

    return restore


def _fail_closed_case(agent: str, warnings: list[str], findings=None, error: str | None = None,
                      invented: str | None = None, confidence="not_checked") -> dict:
    return {
        "agent": agent,
        "warnings": [str(w) for w in warnings],
        "findings": findings or [],
        "error": error,
        "invented": invented,
        "confidence": confidence,
    }


def check_a5_fail_closed() -> tuple[str, list[str]]:
    """A5: a mocked malformed Gemini answer must warn, degrade and invent nothing.

    Never a live call: each agent's ``call_gemini`` is replaced with a lambda that
    returns a valid JSON object with an unusable shape.
    """
    try:
        from agents import audio as audio_agent
        from agents import brand as brand_agent
        from agents import classifier as classifier_agent
        from agents import narrative_features as narrative_agent
        from agents import video_events as video_events_agent
        from agents import visual as visual_agent
        from agents.judge import evaluate_qc_report
    except Exception as exc:
        return "INFO", [f"mocked agent probe could not import the agents ({type(exc).__name__}: {exc})"]

    is_degrading, rule_note = _degrading_rule()
    details: list[str] = []
    if rule_note:
        details.append(f"NOTE: worker.orchestrator not importable ({rule_note}); used a local copy of its rule")

    rules: dict = {}
    try:
        with open(BACKEND / "rules.json", encoding="utf-8") as handle:
            rules = json.load(handle)
    except Exception as exc:
        details.append(f"NOTE: rules.json unreadable ({type(exc).__name__}); the brand probe used empty rules")

    cases: list[dict] = []

    restore = _mock_agent_call(visual_agent)
    try:
        result = visual_agent.review_visual([], "product", video=None)
        cases.append(_fail_closed_case("visual", result.get("warnings") or [], result.get("findings")))
    except Exception as exc:
        cases.append(_fail_closed_case("visual", [], error=f"{type(exc).__name__}: {exc}"))
    finally:
        restore()

    restore = _mock_agent_call(audio_agent)
    try:
        result = audio_agent.review_audio(
            {"text": "probe transcript", "segments": []}, {"voice_music_ratio_ok": True}
        )
        cases.append(_fail_closed_case("audio", result.get("warnings") or [], result.get("findings")))
    except Exception as exc:
        cases.append(_fail_closed_case("audio", [], error=f"{type(exc).__name__}: {exc}"))
    finally:
        restore()

    restore = _mock_agent_call(brand_agent)
    try:
        result = brand_agent.review_brand([], "probe transcript", rules, video=None)
        cases.append(_fail_closed_case("brand", result.get("warnings") or [], result.get("findings")))
    except Exception as exc:
        cases.append(_fail_closed_case("brand", [], error=f"{type(exc).__name__}: {exc}"))
    finally:
        restore()

    restore = _mock_agent_call(classifier_agent)
    try:
        result = classifier_agent.classify([], "probe transcript")
        cases.append(_fail_closed_case(
            "classifier", result.get("warnings") or [], None,
            invented=(
                f"confidence defaulted to {result.get('confidence')!r} with no warning"
                if result.get("confidence") is not None else None
            ),
            confidence=result.get("confidence"),
        ))
    except Exception as exc:
        cases.append(_fail_closed_case("classifier", [], error=f"{type(exc).__name__}: {exc}"))
    finally:
        restore()

    restore = _mock_agent_call(narrative_agent)
    try:
        result = narrative_agent.extract_narrative_features([], "probe transcript")
        cases.append(_fail_closed_case(
            "narrative", result.get("warnings") or [], None,
            invented=(
                f"confidence defaulted to {result.get('confidence')!r} with no warning"
                if result.get("confidence") is not None else None
            ),
            confidence=result.get("confidence"),
        ))
    except Exception as exc:
        cases.append(_fail_closed_case("narrative", [], error=f"{type(exc).__name__}: {exc}"))
    finally:
        restore()

    restore = _mock_agent_call(video_events_agent)
    try:
        video_events_agent.extract_video_events(video=object(), duration_sec=10.0)
        cases.append(_fail_closed_case("video_events", []))
    except Exception as exc:
        # The orchestrator catches any exception from this agent and writes an
        # "<agent>_failure" warning, which is what makes the report degraded.
        cases.append(_fail_closed_case("video_events", [], error=f"{type(exc).__name__}: {exc}"))
    finally:
        restore()

    problems: list[str] = []
    for case in cases:
        warning = bool(case["warnings"]) or bool(case["error"])
        degrading = any(is_degrading({"warning_type": w}) for w in case["warnings"]) or bool(case["error"])
        if case["error"]:
            status = f"raises {case['error'].split(':')[0]}"
        elif case["warnings"]:
            status = f"warning {case['warnings'][0]}"
        else:
            status = "no warning"
        details.append(
            f"{case['agent']}: {status}  ->  degraded={'yes' if degrading else 'NO'}"
            + (f"  ({case['invented']})" if case["invented"] else "")
        )
        if not warning:
            problems.append(f"{case['agent']}: malformed response returned silently (no warning)")
        elif not degrading:
            problems.append(
                f"{case['agent']}: warning {case['warnings'][0]!r} does not make the report 'degraded'"
            )
        if case["warnings"] and case["confidence"] != "not_checked" and case["confidence"] is not None:
            problems.append(
                f"{case['agent']}: confidence {case['confidence']!r} was invented instead of null"
            )

    # P5 ISSUES fix: the judge is not an agent any more. It counts the approved
    # issues and returns the verdict only, so its contract is checked here instead
    # of a mocked malformed answer (nothing can come back to fail closed on).
    try:
        probe = evaluate_qc_report([])
        details.append(
            f"judge contract: keys={sorted(probe)} verdict={probe.get('verdict')} "
            f"counts={probe.get('must_fix_count')}/{probe.get('check_count')}"
        )
        if set(probe) != {"verdict", "must_fix_count", "check_count"}:
            problems.append(
                f"the judge returned keys {sorted(probe)} instead of verdict/counts only"
            )
        elif probe.get("verdict") != "READY":
            problems.append("the judge did not call an empty issue list READY")
        elif evaluate_qc_report(
            [{"severity": "MUST_FIX"}, {"severity": "RECOMMENDED"}]
        ).get("verdict") != "NEEDS_FIXES":
            problems.append("the judge did not call a Must-Fix list NEEDS_FIXES")
        elif evaluate_qc_report([{"severity": "RECOMMENDED"}]).get("verdict") != "STRATEGIC_REVIEW":
            problems.append("the judge did not call a Recommended list STRATEGIC_REVIEW")
    except Exception as exc:
        details.append(f"judge probe failed ({type(exc).__name__}: {exc})")
        problems.append(f"the judge probe failed ({type(exc).__name__})")

    details.extend(problems)
    return ("PASS" if not problems else "FAIL"), details


def _normalise_product_name(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(value or "").lower()).strip()


def product_name_variants(name: str) -> list[str]:
    """Spelling variants a real transcript or OCR pass can produce."""
    base = str(name).strip()
    variants = [base, base.lower(), base.upper(), f"  {base}  ", base.replace(" ", "-"), base.replace(" ", "")]
    if len(base) > 4:
        variants.append(base[:-2])          # truncated tail ("Serum" -> "Seru")
        variants.append(base + "s")         # plural
    return list(dict.fromkeys(variants))


def check_a6_brand_normalisation(report: dict) -> tuple[str, list[str]]:
    """A6: product names normalise against rules.json; no spelling false positives."""
    if ai_finders_off(report):
        return "INFO", ["AI finders off"]
    try:
        with open(BACKEND / "rules.json", encoding="utf-8") as handle:
            rules = json.load(handle)
    except Exception as exc:
        return "INFO", [f"rules.json could not be read ({type(exc).__name__}); normalisation cannot be checked"]

    products = [p for p in (rules.get("products") or []) if isinstance(p, dict)]
    names = [str(n) for p in products for n in (p.get("product_names") or []) if str(n).strip()]
    if not names:
        return "INFO", ["rules.json has no product_names to normalise"]

    try:
        from agents.rules_lookup import find_product_rules
    except Exception as exc:
        return "INFO", [f"agents.rules_lookup could not be imported ({type(exc).__name__})"]

    resolved: list[str] = []
    unresolved: list[str] = []
    for name in names:
        for variant in product_name_variants(name):
            match = find_product_rules(rules, variant)
            if match is None:
                unresolved.append(f"{name!r} <- {variant!r}")
            else:
                resolved.append(variant)

    details = [
        f"rules.json products={len(products)}  names={len(names)}  variants resolved="
        f"{len(resolved)}/{len(resolved) + len(unresolved)}"
    ]
    if unresolved:
        details.append("variants not resolved: " + "; ".join(unresolved[:6]))

    problems: list[str] = []
    for finding in report_findings(report):
        text = _finding_text(finding)
        if not WRONG_PRODUCT_PATTERN.search(text):
            continue
        normalised_text = _normalise_product_name(text)
        for name in names:
            candidate = _normalise_product_name(name)
            if candidate and candidate in normalised_text:
                problems.append(
                    f"{finding.get('title')!r}: calls {name!r} the wrong product (spelling false positive)"
                )
                break
    if not problems:
        details.append("no 'wrong product' finding names a product that is in rules.json")
    details.extend(problems[:6])
    return ("PASS" if not problems else "FAIL"), details


def _walk_dicts(obj, path: str = ""):
    if isinstance(obj, dict):
        yield path, obj
        for key, value in obj.items():
            yield from _walk_dicts(value, f"{path}.{key}" if path else str(key))
    elif isinstance(obj, list):
        for index, value in enumerate(obj):
            yield from _walk_dicts(value, f"{path}[{index}]")


def check_a7_report_api(report: dict) -> tuple[str, list[str]]:
    """A7: the payload the report API serves states unknown/not measured/degraded honestly."""
    artifacts = report.get("artifacts") or {}
    inner = artifacts.get("report") or {}
    audio = artifacts.get("audio") or {}
    is_degrading, _ = _degrading_rule()

    problems: list[str] = []
    details: list[str] = []

    status = str(inner.get("status") or artifacts.get("job_status") or report.get("status") or "").lower()
    details.append(f"status the API returns: {status or 'missing'}")
    if status not in ("completed", "degraded", "failed"):
        problems.append(f"report status {status!r} is not one of completed/degraded/failed")

    degrading_warnings = [w for w in report_warnings(report) if is_degrading(w)]
    details.append(f"warnings={len(report_warnings(report))}  degrading warnings={len(degrading_warnings)}")
    if degrading_warnings and status == "completed":
        problems.append("a degrading warning is present but the report still says 'completed'")

    measured = audio.get("lufs_measured")
    lufs = _as_float(audio.get("lufs_integrated"))
    reason = audio.get("lufs_reason")
    if measured is False or lufs is None:
        if lufs is not None:
            problems.append(f"loudness is reported as {lufs:.1f} LUFS while lufs_measured is {measured!r}")
        if not reason:
            problems.append("loudness is not measured but there is no lufs_reason for the API/UI to show")
        details.append(f"loudness: not measured (lufs_reason={reason!r})")
    else:
        details.append(f"loudness: {lufs:.1f} LUFS measured")

    music_status = str(audio.get("music_status") or "")
    detector_degraded = any(str(w.get("warning_type")) == "detector_degraded" for w in report_warnings(report))
    details.append(f"music_status={music_status or 'missing'}")
    if detector_degraded and music_status in ("no_music_detected", "no_music", ""):
        problems.append(f"music detection was degraded but music_status says {music_status!r} (a licensing claim)")

    prediction_status = str(artifacts.get("prediction_status") or "")
    prediction = artifacts.get("prediction")
    if prediction_status == "LOCKED_MUST_FIX" and prediction:
        problems.append("prediction is locked by Must-Fix findings but a forecast is still present")
    details.append(f"prediction_status={prediction_status or 'missing'}  prediction={'present' if prediction else 'null'}")

    details.extend(problems)
    return ("PASS" if not problems else "FAIL"), details


_FRONTEND_RESULT: tuple[str, list[str]] | None = None


def run_frontend_tests() -> tuple[str, list[str]]:
    """Run the existing Analyzer/report-mapping frontend tests once per harness run."""
    global _FRONTEND_RESULT
    if _FRONTEND_RESULT is not None:
        return _FRONTEND_RESULT

    frontend = REPO_ROOT / "frontend"
    tests = sorted(str(path) for path in (frontend / "tests").glob("*.test.mjs"))
    if not tests:
        _FRONTEND_RESULT = ("INFO", ["no frontend test files under frontend/tests"])
        return _FRONTEND_RESULT

    node = shutil.which("node")
    if not node:
        candidate = Path(r"C:\Program Files\nodejs\node.exe")
        if candidate.exists():
            node = str(candidate)
    if not node:
        _FRONTEND_RESULT = ("INFO", ["node is not on PATH; the Analyzer page tests were not run"])
        return _FRONTEND_RESULT

    try:
        proc = subprocess.run(
            [node, "--test", *tests],
            cwd=str(frontend),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=600,
        )
    except Exception as exc:
        _FRONTEND_RESULT = ("INFO", [f"frontend tests could not be started ({type(exc).__name__}: {exc})"])
        return _FRONTEND_RESULT

    output = (proc.stdout or "") + "\n" + (proc.stderr or "")
    passed = re.search(r"^# pass (\d+)$", output, re.M)
    failed = re.search(r"^# fail (\d+)$", output, re.M)
    pass_count = int(passed.group(1)) if passed else None
    fail_count = int(failed.group(1)) if failed else None
    detail = (
        "node --test frontend/tests/*.test.mjs: "
        f"pass={pass_count if pass_count is not None else '?'} "
        f"fail={fail_count if fail_count is not None else '?'}"
    )
    if proc.returncode == 0 and fail_count in (0, None):
        _FRONTEND_RESULT = ("PASS", [detail, "page-side unknown/not-measured/degraded rendering is covered by these tests"])
    else:
        first_failure = next((line for line in output.splitlines() if line.strip().startswith("not ok")), "")
        _FRONTEND_RESULT = ("FAIL", [detail, first_failure or "see the frontend test output"])
    return _FRONTEND_RESULT


def report_audit(report: dict) -> dict:
    """The audit object saved with the report (P3.3 B2, A8), wherever it sits."""
    artifacts = report.get("artifacts") or {}
    candidates = (
        artifacts.get("audit"),
        (artifacts.get("report") or {}).get("audit"),
        report.get("audit"),
    )
    for candidate in candidates:
        if isinstance(candidate, dict) and candidate:
            return candidate
    return {}


def _check_audit_object(audit: dict, warnings: list[dict], warnings_saved: bool = True) -> tuple[str, list[str]]:
    """A8 against the audit object: model, prompt version, seconds and status per stage."""
    stages = {
        str(name): row for name, row in (audit.get("stages") or {}).items()
        if isinstance(row, dict)
    }
    details = [
        f"warnings={len(warnings)}",
        f"audit: started_at={'ok' if audit.get('started_at') else 'MISSING'}"
        f" finished_at={'ok' if audit.get('finished_at') else 'MISSING'}"
        f" git={audit.get('git') or 'unavailable'} stages={len(stages)}",
    ]
    for name, row in list(stages.items())[:10]:
        details.append(
            f"  {name}: model={row.get('model') or 'none'}"
            f" prompt={row.get('prompt_version') or 'none'}"
            f" seconds={row.get('seconds')} status={row.get('status') or 'unknown'}"
        )

    problems: list[str] = []
    # A clean run saves an empty warnings list; only a missing array is a problem.
    if not warnings and not warnings_saved:
        problems.append("no warnings array is saved with the report")
    with_model = [name for name, row in stages.items() if row.get("model")]
    if not stages or not with_model:
        problems.append("no per-stage model is saved with the report")
    no_prompt = [name for name in with_model if not stages[name].get("prompt_version")]
    if no_prompt:
        problems.append(f"no prompt version for stage(s): {', '.join(no_prompt[:6])}")
    no_seconds = [
        name for name, row in stages.items() if not isinstance(row.get("seconds"), (int, float))
    ]
    if not stages or no_seconds:
        problems.append("no stage timings are saved with the report")
    for key in ("started_at", "finished_at"):
        if not audit.get(key):
            problems.append(f"the audit trail has no {key}")
    details.extend(problems)
    return ("PASS" if not problems else "FAIL"), details


def check_a8_audit_trail(report: dict) -> tuple[str, list[str]]:
    """A8: the saved report carries model per stage, prompt version, warnings and timings."""
    warnings = report_warnings(report)
    warnings_saved = "warnings" in (report.get("artifacts") or {})
    audit = report_audit(report)
    if audit:
        return _check_audit_object(audit, warnings, warnings_saved)

    # Fallback for a report written before the audit object existed: the pieces
    # could sit at any path, so they are searched for by key name.
    model_paths: list[str] = []
    prompt_paths: list[str] = []
    timing_paths: list[str] = []
    for path, node in _walk_dicts(report):
        for key in node:
            lowered = str(key).lower()
            prefix = f"{path}.{key}" if path else str(key)
            if (lowered in ("model", "models", "model_name", "transcript_model")
                    or lowered.endswith("_model") or lowered.endswith("_models")):
                model_paths.append(prefix)
            elif "prompt" in lowered and "version" in lowered:
                prompt_paths.append(prefix)
            elif "stage_timings" in lowered or lowered in ("timings", "stage_seconds"):
                timing_paths.append(prefix)

    warnings = report_warnings(report)
    stage_model_paths = [p for p in model_paths if p.count(".") <= 3 and "transcript_model" not in p]
    details = [
        f"warnings={len(warnings)}",
        f"model per stage: {', '.join(sorted(set(stage_model_paths))[:6]) or 'MISSING'}"
        + (f" (only {', '.join(sorted(set(model_paths))[:3])})" if model_paths and not stage_model_paths else ""),
        f"prompt version: {', '.join(sorted(set(prompt_paths))[:4]) or 'MISSING'}",
        f"stage timings: {', '.join(sorted(set(timing_paths))[:4]) or 'MISSING'}",
    ]

    problems: list[str] = []
    if not warnings and not warnings_saved:
        problems.append("no warnings array is saved with the report")
    if not stage_model_paths:
        problems.append("no per-stage model is saved with the report")
    if not prompt_paths:
        problems.append("no prompt version is saved with the report")
    if not timing_paths:
        problems.append("no stage timings are saved with the report")
    details.extend(problems)
    return ("PASS" if not problems else "FAIL"), details


def _laplacian_variance(path: Path) -> float | None:
    try:
        import cv2
    except Exception:
        return None
    image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if image is None:
        return None
    return float(cv2.Laplacian(image, cv2.CV_64F).var())


def blur_findings(report: dict) -> list[dict]:
    """Findings whose text mentions blur/focus/sharpness (used by A3 and A9)."""
    return [
        finding for finding in report_findings(report)
        if BLUR_FINDING_PATTERN.search(_finding_text(finding))
    ]


def finding_span_seconds(finding: dict) -> float | None:
    """Length of a finding in seconds from its own start/end (None when unknown).

    Reads the report keys (``timestamp_start``/``timestamp_end``) and the agent
    keys the visual review returns (``timestamp_start_sec``/``..._end_sec``).
    """
    start = _finding_timestamp(finding)
    end = None
    for key in ("timestamp_end", "timestamp_end_sec"):
        end = _as_float(finding.get(key))
        if end is not None:
            break
    if start is None or end is None:
        return None
    return end - start


def sustained_blur_findings(
    report: dict, min_seconds: float = SUSTAINED_BLUR_MIN_SECONDS
) -> list[dict]:
    """Blur/focus findings that span ``min_seconds`` or more (A9, P3.3 Part C3)."""
    return [
        finding for finding in report_findings(report)
        if SUSTAINED_BLUR_PATTERN.search(_finding_text(finding))
        and (finding_span_seconds(finding) or 0.0) >= min_seconds
    ]


def overlaps_window(finding: dict, window: tuple[float, float] = BLUR_HEAVY_WINDOW_S) -> bool:
    """True when the finding's own range overlaps ``window`` (both ends known)."""
    start = _finding_timestamp(finding)
    span = finding_span_seconds(finding)
    if start is None or span is None:
        return False
    return start < window[1] and (start + span) > window[0]


def blur_measurement(report: dict) -> tuple[str, list[str]]:
    """Measure only (P3.3 Part A step 3): Laplacian variance of the keyframes."""
    keyframes = report_keyframes(report)
    if not keyframes:
        return "INFO", ["no keyframes in the report; blur cannot be measured"]

    scores: list[tuple[float, float]] = []
    unreadable = 0
    for keyframe in keyframes:
        path = _resolve_evidence_path(keyframe.get("path"))
        if path is None or not path.exists():
            unreadable += 1
            continue
        value = _laplacian_variance(path)
        if value is None:
            unreadable += 1
            continue
        scores.append((_as_float(keyframe.get("timestamp_sec")) or 0.0, value))
    if not scores:
        return "INFO", ["no keyframe image could be read (OpenCV missing or files deleted)"]

    values = sorted(value for _, value in scores)
    median = statistics.median(values)
    lowest = sorted(scores, key=lambda item: item[1])[:3]
    details = [
        f"keyframes scored={len(scores)} (unreadable/missing={unreadable})  "
        f"median={median:.1f}  min={values[0]:.1f}  max={values[-1]:.1f}",
        "lowest: " + ", ".join(f"{ts:.1f}s={value:.1f}" for ts, value in lowest),
    ]

    artifacts = report.get("artifacts") or {}
    focus = (artifacts.get("preprocessor") or {}).get("focus_intervals") or []
    counts: dict[str, int] = {}
    for interval in focus:
        if isinstance(interval, dict):
            label = str(interval.get("value") or "unknown")
            counts[label] = counts.get(label, 0) + 1
    blur_titles = [str(f.get("title")) for f in blur_findings(report)]
    details.append(
        "report focus intervals: "
        + (", ".join(f"{label}={count}" for label, count in sorted(counts.items())) or "none")
        + f"; blur/focus findings: {', '.join(blur_titles) if blur_titles else 'none'}"
    )
    return "INFO", details


def check_a9_blur_expectation(report: dict, video: dict | None = None) -> tuple[str, list[str]]:
    """A9 (P3.3 Part C3): the recorded blur expectation, on the probe's predicate.

    A blur/focus finding only counts when its own range spans 3 seconds or more
    (``sustained_blur_findings``): a short blur moment (a hand passing the
    camera, motion blur on a moving hand) and an intentional blur transition or
    overlay are not defects.

    * ``expect = finding``             -> PASS only with such a finding overlapping
      0-15 s; otherwise KNOWN LIMIT (counted as INFO, not FAIL), because the
      probe showed Gemini also raises Must-Fix foreground blur on clips the human
      review passed, so a missing finding cannot be told apart from a miss.
    * ``expect = no_must_fix_finding`` -> no such finding at Must-Fix severity
      (strict: a Must-Fix one is a FAIL).
    * no ``blur`` entry                -> INFO, nothing was stated about this video.
    """
    expectation = (video or {}).get("blur")
    if ai_finders_off(report):
        return "INFO", ["AI finders off"]
    if not isinstance(expectation, dict):
        return "INFO", ["no blur expectation recorded for this video"]

    expect = str(expectation.get("expect") or "").strip()
    note = str(expectation.get("note") or "")
    findings = blur_findings(report)
    sustained = sustained_blur_findings(report)
    listed = ", ".join(
        f"{str(f.get('severity') or '?').upper()}: {f.get('title')}" for f in findings
    ) or "none"
    sustained_listed = ", ".join(
        f"{str(f.get('severity') or '?').upper()}: {f.get('title')} "
        f"({finding_span_seconds(f) or 0.0:.1f}s)" for f in sustained
    ) or "none"
    details = [
        f"expect={expect}  blur/focus findings={len(findings)}  ({listed})",
        f"sustained (>= {SUSTAINED_BLUR_MIN_SECONDS:g}s): {len(sustained)}  ({sustained_listed})",
    ]
    if note:
        details.append(f"note: {note}")

    if expect == "finding":
        matching = [f for f in sustained if overlaps_window(f, BLUR_HEAVY_WINDOW_S)]
        if matching:
            details.append(
                f"overlaps {BLUR_HEAVY_WINDOW_S[0]:g}-{BLUR_HEAVY_WINDOW_S[1]:g} s: "
                + ", ".join(str(f.get("title")) for f in matching)
            )
            return "PASS", details
        details.append(
            "KNOWN LIMIT: Gemini does not report sustained foreground blur reliably "
            f"(probe: {BLUR_PROBE_HITS_BLUR_HEAVY}/{BLUR_PROBE_RUNS} on this clip, but Must-Fix "
            f"foreground blur on clips the human review passed: {BLUR_PROBE_FALSE_POSITIVES}); "
            "human review needed"
        )
        return "KNOWN LIMIT", details

    if expect == "no_must_fix_finding":
        must_fix = [f for f in sustained if str(f.get("severity") or "").upper() == "MUST_FIX"]
        if must_fix:
            details.append(
                "Must-Fix sustained blur/focus finding(s): "
                + ", ".join(str(f.get("title")) for f in must_fix)
            )
            return "FAIL", details
        others = [f for f in sustained if str(f.get("severity") or "").upper() != "MUST_FIX"]
        if others:
            details.append(
                "non-Must-Fix sustained blur/focus finding(s), allowed: "
                + ", ".join(str(f.get("title")) for f in others)
            )
        short = [f for f in findings if f not in sustained]
        if short:
            details.append(
                f"blur/focus finding(s) under {SUSTAINED_BLUR_MIN_SECONDS:g}s, allowed: "
                + ", ".join(str(f.get("title")) for f in short)
            )
        return "PASS", details

    details.append(f"unknown blur expectation {expect!r}; nothing was checked")
    return "INFO", details


# --------------------------------------------------------------------------- #
# A10 (P3.4): the deterministic technical-quality block is present and honest
# --------------------------------------------------------------------------- #
QUALITY_METRIC_IDS = (
    "bitrate", "compression", "sharpness", "noise", "exposure", "frame_rate", "camera_shake",
)
QUALITY_BPPF_TOLERANCE = 0.0005
# The only two documented reasons for a null value: the metric failed, or the
# frame is too narrow to rate sharpness. Anything else must not be null.
QUALITY_NULL_DETAILS = ("not measured", "resolution too low to rate")


def quality_block(report: dict) -> dict | None:
    """artifacts.quality, wherever the report carries it."""
    artifacts = report.get("artifacts") or {}
    block = artifacts.get("quality")
    if isinstance(block, dict):
        return block
    inner = artifacts.get("report") or {}
    block = inner.get("quality")
    return block if isinstance(block, dict) else None


def _rate(value) -> float | None:
    """ffprobe's rational frame rate ("30000/1001") as a number."""
    if not value:
        return None
    text = str(value)
    if "/" in text:
        numerator, _, denominator = text.partition("/")
        top, bottom = _numeric(numerator), _numeric(denominator)
        if not top or not bottom:
            return None
        return top / bottom
    return _numeric(text)


def _numeric(value) -> float | None:
    """ffprobe writes every number as a string, so this parses those.

    ``_as_float`` stays strict on purpose: it reads report values, where a string
    number would be a lie.
    """
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def ffprobe_bppf(video_path: Path) -> float | None:
    """The bppf formula computed independently of the pipeline (A10)."""
    ffprobe = os.getenv("FFPROBE_PATH", "ffprobe")
    if not (Path(ffprobe).exists() or shutil.which(ffprobe)):
        return None
    command = [
        ffprobe, "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=width,height,avg_frame_rate,r_frame_rate,bit_rate",
        "-show_entries", "format=bit_rate,duration,size",
        "-of", "json", str(video_path),
    ]
    try:
        completed = subprocess.run(command, capture_output=True, text=True, timeout=120)
        data = json.loads(completed.stdout or "{}")
    except Exception:
        return None
    streams = data.get("streams") or []
    stream = streams[0] if streams else {}
    container = data.get("format") or {}
    width = _numeric(stream.get("width"))
    height = _numeric(stream.get("height"))
    fps = _rate(stream.get("avg_frame_rate")) or _rate(stream.get("r_frame_rate"))
    bit_rate = _numeric(stream.get("bit_rate")) or _numeric(container.get("bit_rate"))
    if bit_rate is None:
        size = _numeric(container.get("size"))
        duration = _numeric(container.get("duration"))
        if size and duration:
            bit_rate = size * 8 / duration
    if not (width and height and fps and bit_rate):
        return None
    return bit_rate / (width * height * fps)


def check_a10_quality(report: dict, video_path: Path | None = None) -> tuple[str, list[str]]:
    """A10: artifacts.quality exists, has all seven metric ids, every value is a
    finite number or null with a documented reason, and bppf is the ffprobe formula."""
    block = quality_block(report)
    if block is None:
        return "FAIL", ["artifacts.quality is missing from the report"]

    metrics = block.get("metrics") or []
    by_id = {
        str(metric.get("id")): metric
        for metric in metrics
        if isinstance(metric, dict) and metric.get("id")
    }
    missing = [metric_id for metric_id in QUALITY_METRIC_IDS if metric_id not in by_id]
    details = [
        f"metrics={len(by_id)}/{len(QUALITY_METRIC_IDS)} seconds={block.get('seconds')}"
        f" resolution={block.get('resolution')}"
    ]

    problems: list[str] = []
    if missing:
        problems.append(f"missing metric(s): {', '.join(missing)}")

    for metric_id, metric in by_id.items():
        value = metric.get("value")
        detail = str(metric.get("detail") or "")
        if value is None:
            if not any(marker in detail.lower() for marker in QUALITY_NULL_DETAILS):
                problems.append(
                    f"{metric_id}: value is null but the detail {detail!r} gives no reason"
                )
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            problems.append(f"{metric_id}: value {value!r} is not a finite number")

    measured = (by_id.get("bitrate") or {}).get("value")
    expected = ffprobe_bppf(video_path) if video_path is not None else None
    if expected is None:
        details.append("bppf: the ffprobe formula is unavailable here, nothing compared")
    else:
        details.append(f"bppf measured={measured} ffprobe={expected:.5f}")
        if isinstance(measured, (int, float)) and math.isfinite(measured):
            if abs(float(measured) - expected) > QUALITY_BPPF_TOLERANCE:
                problems.append(
                    f"bppf {float(measured):.5f} is not the ffprobe formula {expected:.5f}"
                    f" (+/-{QUALITY_BPPF_TOLERANCE})"
                )
        else:
            problems.append(f"bppf is {measured!r}, so the formula cannot be compared")

    details.extend(problems)
    return ("PASS" if not problems else "FAIL"), details


_UPLOAD_RE = re.compile(r"Files API upload: seconds=([0-9.]+)")
_DB_WRITE_RE = re.compile(r"Supabase writes: seconds=([0-9.]+)")
_OPENCV_CPU_RE = re.compile(r"opencv_cpu=([0-9.]+)s")
_AGENT_FAILURE_RE = re.compile(
    r"(Audio QC review|Brand compliance review|Multimodal vision analysis|Classification) "
    r"(?:skipped or )?failed \(([^)]*)\)"
)
_GEMINI_RETRY_RE = re.compile(r"Gemini (rate limited|daily quota exhausted|transient error|returned unparseable JSON)")

STAGE_ORDER = ("preprocessing", "speech_music", "classification", "vision_events",
               "qc_judge", "intelligence", "prediction", "reporting")


# --------------------------------------------------------------------------- #
# A11 (P5 Part 1): the issues each golden video is EXPECTED to raise
# --------------------------------------------------------------------------- #
ISSUES_EXPECTED_JSON = EVAL_DIR / "ground_truth" / "issues_expected.json"


def load_issues_expected(path: Path | None = None) -> dict:
    """The user's expected-issues file; {} when it does not exist (nothing is invented)."""
    target = path or ISSUES_EXPECTED_JSON
    try:
        with open(target, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def expected_issues_for(video: dict | None, data: dict | None = None) -> dict | None:
    """The ``videos[]`` entry for this file name, or None."""
    name = str((video or {}).get("file") or "")
    payload = data if data is not None else load_issues_expected()
    for entry in payload.get("videos") or []:
        if isinstance(entry, dict) and str(entry.get("file") or "") == name:
            return entry
    return None


def _issue_value(finding: dict) -> str:
    """The measured values behind an issue, one short line."""
    evidence = finding.get("evidence") if isinstance(finding.get("evidence"), dict) else {}
    values = evidence.get("values") if isinstance(evidence.get("values"), dict) else {}
    parts = [
        f"{key}={values[key]}"
        for key in sorted(values)
        if not isinstance(values[key], (list, dict))
    ]
    return ", ".join(parts[:4]) or "no measured values"


def check_a11_expected_issues(
    report: dict,
    video: dict | None = None,
    expected: dict | None = None,
) -> tuple[str, list[str]]:
    """A11: print the issues found; flag extras/missing once the user filled the list.

    An empty ``expected_issues`` is INFO, never a failure: it only means the user
    has not recorded an expectation for this video yet.
    """
    findings = report_findings(report)
    rows = [
        f"[{str(f.get('severity') or '?').upper()}] {f.get('title') or 'issue'}"
        f" (check_id={f.get('check_id') or '?'}; {_issue_value(f)})"
        for f in findings
    ]
    entry = expected_issues_for(video, expected)
    if entry is None:
        return "INFO", [
            f"issues found={len(findings)}; no entry for this video in issues_expected.json",
            *[f"  {row}" for row in rows],
        ]
    wanted = [item for item in (entry.get("expected_issues") or []) if isinstance(item, dict)]
    if not wanted:
        return "INFO", [
            f"issues found={len(findings)}; expected_issues is empty (nothing to compare)",
            *[f"  {row}" for row in rows],
        ]
    found_ids = [str(finding.get("check_id") or "") for finding in findings]
    expected_ids = [str(item.get("check_id") or "") for item in wanted]
    extra = [check_id for check_id in found_ids if check_id not in expected_ids]
    missing = [check_id for check_id in expected_ids if check_id not in found_ids]
    details = [
        f"issues found={len(findings)} expected={len(expected_ids)} "
        f"extra={len(extra)} missing={len(missing)}",
        *[f"  found: {row}" for row in rows],
        *[f"  extra: {check_id or '?'}" for check_id in extra],
        *[f"  missing: {check_id or '?'}" for check_id in missing],
    ]
    return ("FAIL" if extra or missing else "PASS"), details


def parse_accounting(log_text: str) -> dict:
    """Stage seconds, job total, OpenCV wall/CPU, upload and Supabase write seconds."""
    timings = parse_timings(log_text)
    upload = _UPLOAD_RE.search(log_text or "")
    db_write = _DB_WRITE_RE.search(log_text or "")
    opencv_cpu = _OPENCV_CPU_RE.search(log_text or "")
    return {
        "stages": timings["stages"],
        "total": timings["total"],
        "opencv": timings["opencv"],
        "opencv_cpu": float(opencv_cpu.group(1)) if opencv_cpu else None,
        "upload": float(upload.group(1)) if upload else None,
        "supabase": float(db_write.group(1)) if db_write else None,
    }


def stage_activity(report: dict) -> list[str]:
    """What each stage produced, read from the report artifacts."""
    artifacts = report.get("artifacts") or {}
    pre = artifacts.get("preprocessor") or {}
    audio = artifacts.get("audio") or {}
    classification = artifacts.get("classification") or {}
    events = artifacts.get("events") or {}
    findings = report_findings(report)
    intelligence = artifacts.get("intelligence") or {}
    counts = {"MUST_FIX": 0, "RECOMMENDED": 0, "STRATEGIC": 0}
    for finding in findings:
        severity = str(finding.get("severity") or "").upper()
        if severity in counts:
            counts[severity] += 1
    video_events = events.get("video_events") or []
    camera_events = [e for e in video_events if isinstance(e, dict)
                     and str(e.get("category") or "").lower() in CAMERA_CATEGORIES]
    return [
        f"preprocessing: keyframes={len(pre.get('keyframes') or [])} duration={pre.get('duration_sec')}",
        f"speech_music: transcript_chars={len(str(audio.get('transcript') or ''))} "
        f"segments={len(audio.get('segments') or [])} music_status={audio.get('music_status')} "
        f"lufs={audio.get('lufs_integrated')}",
        f"classification: {classification.get('content_type')} "
        f"(confidence={classification.get('confidence')})",
        f"vision_events: video_events={len(video_events)} camera_motion={len(camera_events)} "
        f"visual_findings={len(events.get('findings') or [])}",
        f"qc_judge: findings={len(findings)} must_fix={counts['MUST_FIX']} "
        f"recommended={counts['RECOMMENDED']} strategic={counts['STRATEGIC']}",
        f"intelligence: novelty={intelligence.get('novelty_score')} "
        f"presenter={intelligence.get('presenter_cluster')}",
        f"prediction: status={artifacts.get('prediction_status')} "
        f"forecast={'present' if artifacts.get('prediction') else 'null'}",
        f"reporting: status={artifacts.get('job_status')} "
        f"failed_stages={artifacts.get('failed_stages')}",
    ]


def print_job_accounting(report: dict, log_text: str, wall_seconds: float | None = None) -> dict:
    """A4 (measure only): where the job's seconds went, stage by stage."""
    accounting = parse_accounting(log_text)
    stages = accounting["stages"]
    stage_sum = round(sum(stages.values()), 2)
    total = accounting["total"]
    upload = accounting["upload"]
    supabase = accounting["supabase"]

    print("A4 timings (measure only)")
    print("  stage seconds:")
    for name in STAGE_ORDER:
        if name in stages:
            print(f"    {name:<15} {stages[name]:>7.1f}s")
    for name in sorted(set(stages) - set(STAGE_ORDER)):
        print(f"    {name:<15} {stages[name]:>7.1f}s")
    print(f"    {'sum of stages':<15} {stage_sum:>7.1f}s")

    if total is None:
        print("  job total: not found in the log (the job may have failed before the timing line)")
    else:
        inside = round(total - stage_sum - (upload or 0.0), 1)
        print(f"  job total (orchestrator): {total:.1f}s")
        print(f"  Files API upload:         {upload:.1f}s" if upload is not None
              else "  Files API upload:         not logged")
        print(f"  unaccounted inside job:   {inside:>5.1f}s  (total - stages - upload)")
        if accounting["opencv"] is not None:
            cpu = accounting["opencv_cpu"]
            cpu_text = f", CPU {cpu:.1f}s" if cpu is not None else ""
            print(f"  OpenCV thread (overlapped): {accounting['opencv']:.1f}s wall{cpu_text}")
        if wall_seconds is not None:
            outside = round(wall_seconds - total, 1)
            print(f"  wall clock (harness):     {wall_seconds:.1f}s  -> outside the job: {outside:.1f}s")
            if supabase is not None:
                print(f"    Supabase writes:        {supabase:.1f}s")
                print(f"    worker start + report JSON: {max(0.0, outside - supabase):.1f}s")
            else:
                print("    Supabase writes:        not logged (persistence may have failed)")

    print("  what each stage did:")
    for line in stage_activity(report):
        print(f"    {line}")

    retries = [line.strip() for line in (log_text or "").splitlines() if _GEMINI_RETRY_RE.search(line)]
    keys_seen = sorted({match.group(1) for match in re.finditer(r"keys=(\d+)", log_text or "")})
    print(f"  Gemini retry evidence: {len(retries)} line(s)"
          + (f", configured keys={', '.join(keys_seen)}" if keys_seen else ""))
    for line in retries[:6]:
        print(f"    {line[:180]}")
    failures = _AGENT_FAILURE_RE.findall(log_text or "")
    print(f"  agent/stage failures logged: {len(failures)}")
    for label, detail in failures[:6]:
        print(f"    {label}: ({detail})")
    return accounting


def print_retry_diagnosis(log_text: str) -> list[str]:
    """A4: why qc_judge:audio failed - exception class, HTTP status, retry evidence."""
    lines = (log_text or "").splitlines()
    audio_failures = [line.strip() for line in lines if "Audio QC review skipped or failed" in line]
    retry_lines = [line.strip() for line in lines if _GEMINI_RETRY_RE.search(line)]
    keys_seen = sorted({match.group(1) for match in re.finditer(r"keys=(\d+)", log_text or "")})
    backoffs = re.findall(r"backoff=([0-9.]+)s", log_text or "")
    exhausted = [line.strip() for line in lines if "capacity exhausted" in line.lower()]

    details: list[str] = []
    if audio_failures:
        details.append(f"qc_judge:audio failure line: {audio_failures[0][:200]}")
    else:
        details.append("qc_judge:audio did not fail in this run (no 'Audio QC review skipped or failed' line)")
    details.append(
        f"retry lines={len(retry_lines)}  backoff values={backoffs or 'none'}  "
        f"configured Gemini keys={', '.join(keys_seen) if keys_seen else 'not logged'}"
    )
    if keys_seen and all(value == "1" for value in keys_seen):
        details.append("the log shows a single Gemini key, so every retry re-used the same key")
    if exhausted:
        details.append(f"capacity exhausted: {exhausted[0][:160]}")
    for line in retry_lines[:4]:
        details.append(f"  {line[:180]}")
    return details


def check_transcript(report: dict, video_file: str) -> tuple[str, list[str]]:
    artifacts = report.get("artifacts") or {}
    transcript = str((artifacts.get("audio") or {}).get("transcript") or "")
    reference_path = find_reference(video_file)
    if reference_path is None:
        return "INFO", ["no hand-written transcript reference found (report only)"]
    reference = reference_path.read_text(encoding="utf-8", errors="ignore")
    score = compute_wer(reference, transcript)
    if score is None:
        return "INFO", [f"reference {reference_path.name} found but WER unavailable (jiwer missing or empty reference)"]
    return "INFO", [f"WER {score:.3f} vs {reference_path.name} (report only)"]


# --------------------------------------------------------------------------- #
# pipeline execution
# --------------------------------------------------------------------------- #
def run_pipeline(video: Path, out_json: Path, platforms: str, extra_env: dict | None = None,
                 persist: bool = False) -> tuple[dict, str]:
    """Run the existing single-video path and return (report, combined log).

    Default is non-persisting: the worker gets ``--no-persist`` and installs the
    in-memory no-op database sink, so no database rows are created. Pass
    ``persist=True`` to opt into the real database.
    """
    out_json.parent.mkdir(parents=True, exist_ok=True)
    if out_json.exists():
        out_json.unlink()
    log_path = out_json.with_name(out_json.stem + "__worker.log")
    cmd = [
        sys.executable, "-m", "worker.runner",
        "--single-video", str(video),
        "--platforms", platforms,
        "--output-json", str(out_json),
        # V1: the golden harness pins the AI finders off so the run NEVER reads
        # the team settings row, even if someone turns the toggle on.
        "--qc-ai-findings", "off",
    ]
    if not persist:
        cmd.append("--no-persist")
    env = None
    if extra_env:
        # Subprocess-only overrides (e.g. GEMINI_MODEL_VISION); .env is untouched.
        env = {**os.environ, **extra_env}
    proc = subprocess.run(
        cmd,
        cwd=str(BACKEND),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
    )
    log_text = (proc.stdout or "") + "\n" + (proc.stderr or "")
    # The harness owns its log file; shell piping (Tee-Object) is not required.
    log_path.write_text(log_text, encoding="utf-8", errors="replace")
    try:
        shown_log = log_path.relative_to(REPO_ROOT)
    except ValueError:
        shown_log = log_path
    print(f"Worker log: {shown_log}")
    if proc.returncode != 0 or not out_json.exists():
        tail = "\n".join(log_text.splitlines()[-20:])
        raise RuntimeError(f"pipeline failed for {video.name} (exit {proc.returncode})\n{tail}")
    with open(out_json, encoding="utf-8") as f:
        return json.load(f), log_text


def cleanup_rows(report: dict) -> None:
    """Delete the rows this run created: findings/reports/videos (+ its intelligence rows).

    The pipeline also writes content_features / content_embeddings /
    prediction_runs for the video; they are removed too so repeated harness
    runs do not pollute the novelty baseline. usage_events.job_id is a UUID
    column, so a "single-<epoch>" run cannot write there.
    """
    artifacts = report.get("artifacts") or {}
    inner = artifacts.get("report") or {}
    video_id = inner.get("video_id")
    job_id = inner.get("job_id")
    if not video_id:
        print("  cleanup: no video_id in the report, nothing deleted")
        return
    try:
        from db.client import get_db
        db = get_db()
    except Exception as exc:
        print(f"  cleanup skipped (no database client): {type(exc).__name__}")
        return

    for table in ("findings", "reports", "prediction_runs"):
        try:
            db.table(table).delete().eq("video_id", video_id).execute()
        except Exception as exc:
            print(f"  cleanup warning: {table} delete failed ({type(exc).__name__})")
    for table in ("content_features", "content_embeddings"):
        try:
            db.table(table).delete().eq("post_id", video_id).eq("post_type", "analyzed_video").execute()
        except Exception as exc:
            print(f"  cleanup warning: {table} delete failed ({type(exc).__name__})")
    try:
        db.table("videos").delete().eq("id", video_id).execute()
    except Exception as exc:
        print(f"  cleanup warning: videos delete failed ({type(exc).__name__})")

    if isinstance(job_id, str) and re.fullmatch(r"[0-9a-fA-F-]{36}", job_id):
        try:
            db.table("usage_events").delete().eq("job_id", job_id).execute()
        except Exception as exc:
            print(f"  cleanup warning: usage_events delete failed ({type(exc).__name__})")


# --------------------------------------------------------------------------- #
# cost parsing, model listing and model comparison (Part C)
# --------------------------------------------------------------------------- #
_USAGE_RE = re.compile(
    r"Usage logged: job=\S+ provider=\S+ model=(\S+)"
    r"(?: input_tokens=(\d+) output_tokens=(\d+))? cost=\$([0-9.]+)"
)
_STAGE_RE = re.compile(r">>> Starting stage: (\S+)")
_STAGE_TIMING_RE = re.compile(r"Stage timing: stage=(\S+) seconds=([0-9.]+)")
_JOB_TIMING_RE = re.compile(r"timings: total=([0-9.]+)s opencv=([0-9.]+)s")
_QUALITY_TIMING_RE = re.compile(r"quality=([0-9.]+)s")


def parse_timings(log_text: str) -> dict:
    """Per-stage seconds plus the job total and the overlapped OpenCV seconds."""
    stages: dict[str, float] = {}
    for match in _STAGE_TIMING_RE.finditer(log_text or ""):
        stages[match.group(1)] = float(match.group(2))
    job = _JOB_TIMING_RE.search(log_text or "")
    return {
        "stages": stages,
        "total": float(job.group(1)) if job else None,
        "opencv": float(job.group(2)) if job else None,
    }


def print_timings(log_text: str) -> None:
    timings = parse_timings(log_text)
    if timings["total"] is None:
        return
    print(f"Wall clock: total {timings['total']:.1f}s "
          f"(OpenCV thread {timings['opencv']:.1f}s, overlapped)")
    quality = _QUALITY_TIMING_RE.search(log_text or "")
    if quality:
        print(f"  quality thread: {float(quality.group(1)):.1f}s (overlapped)")
    for stage, seconds in timings["stages"].items():
        print(f"  stage {stage}: {seconds:.1f}s")


def parse_usage(log_text: str) -> dict:
    """Per-stage / per-model cost and token totals parsed from the worker log."""
    by_stage: dict[str, float] = {}
    by_model: dict[str, float] = {}
    tokens_by_stage: dict[str, dict[str, int]] = {}
    tokens_by_model: dict[str, dict[str, int]] = {}
    total = 0.0
    current_stage = "(none)"
    for line in (log_text or "").splitlines():
        stage_match = _STAGE_RE.search(line)
        if stage_match:
            current_stage = stage_match.group(1)
            continue
        usage_match = _USAGE_RE.search(line)
        if usage_match:
            model = usage_match.group(1)
            input_tokens = int(usage_match.group(2) or 0)
            output_tokens = int(usage_match.group(3) or 0)
            cost = float(usage_match.group(4))
            by_stage[current_stage] = round(by_stage.get(current_stage, 0.0) + cost, 6)
            by_model[model] = round(by_model.get(model, 0.0) + cost, 6)
            for bucket, key in ((tokens_by_stage, current_stage), (tokens_by_model, model)):
                entry = bucket.setdefault(key, {"input_tokens": 0, "output_tokens": 0})
                entry["input_tokens"] += input_tokens
                entry["output_tokens"] += output_tokens
            total += cost
    return {
        "by_stage": by_stage,
        "by_model": by_model,
        "tokens_by_stage": tokens_by_stage,
        "tokens_by_model": tokens_by_model,
        "total": round(total, 6),
    }


def list_available_models() -> list[str]:
    """Model IDs available to the configured Gemini key."""
    from google import genai
    from config.api_keys import GEMINI_POOL
    client = genai.Client(api_key=GEMINI_POOL.get_key())
    names = []
    for model in client.models.list():
        name = str(getattr(model, "name", "") or "")
        if name:
            names.append(name.replace("models/", ""))
    return sorted(set(names))


MODEL_HINTS = {
    "Gemini 3.1 Pro": ("3.1", "pro"),
    "Gemini 3.8 Flash": ("3.8", "flash"),
    "Argon": ("argon",),
}


def matching_models(models: list[str]) -> dict[str, list[str]]:
    lowered = [(m, m.lower()) for m in models]
    return {
        label: sorted(m for m, low in lowered if all(n in low for n in hints))
        for label, hints in MODEL_HINTS.items()
    }


def _safe_model_name(model: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", model)


def run_model_comparison(video: dict, data: dict, models: list[str], platforms: str,
                         keep: bool, repeat: int = 1, persist: bool = False) -> int:
    """Run the events pass once per model/repeat and print one row per run.

    Only GEMINI_MODEL_EVENTS changes; classification, visual review and brand
    review keep their current model.
    """
    from worker.cost_router import has_price

    tolerances = data.get("tolerances_s") or {}
    tolerance = float(tolerances.get("camera_event_match", 1.5))
    margin = float(tolerances.get("transition_exclusion_margin", 0.8))
    detect_events = [e for e in video.get("events", []) if e.get("check") == "detect"]
    forbidden_events = [e for e in video.get("events", []) if e.get("check") == "must_not_be_camera_motion"]
    report_only_events = [e for e in video.get("events", []) if e.get("check") == "report_only"]

    rows: list[dict] = []
    for model in models:
        for run_index in range(1, max(1, repeat) + 1):
            out_json = OUT_DIR / (
                f"{Path(video['file']).stem}__events_{_safe_model_name(model)}_run{run_index}.json"
            )
            print("=" * 100)
            print(f"Events pass with GEMINI_MODEL_EVENTS={model} (run {run_index}/{repeat})")
            started = time.perf_counter()
            try:
                report, log_text = run_pipeline(
                    VIDEO_DIR / video["file"], out_json, platforms,
                    extra_env={"GEMINI_MODEL_EVENTS": model},
                    persist=persist,
                )
            except Exception as exc:
                print(f"PIPELINE ERROR: {exc}")
                rows.append({"model": model, "run": run_index, "error": True})
                continue
            seconds = time.perf_counter() - started

            events = collect_events(report)
            camera = [e for e in events if is_camera_motion(e)]
            errors: list[float] = []
            for expected in detect_events:
                found = _best_camera_match(camera, expected, tolerance)
                if found:
                    errors.append(_timing_error(found, expected))
            must_not_failures = sum(
                1 for expected in forbidden_events
                if any(
                    e["start_s"] < float(expected["end_s"]) + margin
                    and e["end_s"] > float(expected["start_s"]) - margin
                    for e in camera
                )
            )
            report_only_found = sum(
                1 for expected in report_only_events
                if _best_camera_match(camera, expected, tolerance)
            )

            usage = parse_usage(log_text)
            tokens = usage["tokens_by_model"].get(model, {"input_tokens": 0, "output_tokens": 0})
            cost = usage["by_model"].get(model, 0.0)
            row = {
                "model": model,
                "run": run_index,
                "events": len(events),
                "detect": len(errors),
                "detect_total": len(detect_events),
                "must_not_failures": must_not_failures,
                "must_not_total": len(forbidden_events),
                "report_only": report_only_found,
                "report_only_total": len(report_only_events),
                "mean_error": (sum(errors) / len(errors)) if errors else None,
                "max_error": max(errors) if errors else None,
                "input_tokens": tokens["input_tokens"],
                "output_tokens": tokens["output_tokens"],
                "events_cost": cost,
                "priced": has_price(model),
                "seconds": seconds,
                "pass": len(errors) == len(detect_events) and must_not_failures == 0,
            }
            rows.append(row)
            cost_text = f"${cost:.4f}" if row["priced"] else "price unverified"
            print(
                f"  events={row['events']} detect={row['detect']}/{row['detect_total']} "
                f"must_not={row['must_not_failures']}/{row['must_not_total']} "
                f"report_only={row['report_only']}/{row['report_only_total']} "
                f"tokens={row['input_tokens']}/{row['output_tokens']} "
                f"events_cost={cost_text} time={seconds:.1f}s"
            )
            for stage, stage_cost in sorted(usage["by_stage"].items()):
                print(f"    stage {stage}: ${stage_cost:.4f}")

            if persist and not keep:
                cleanup_rows(report)
            elif keep:
                print("  --keep: database rows left in place")

    print("\n" + "=" * 100)
    print("EVENTS-PASS MODEL COMPARISON (camera movement video)")
    header = ("model", "run", "events", "detect", "must_not", "report_only",
              "mean err", "max err", "in tok", "out tok", "events cost", "seconds")
    table = [header]
    for row in rows:
        if row.get("error"):
            table.append((row["model"], str(row["run"]), "-", "-", "-", "-", "-", "-", "-", "-",
                          "pipeline failed", "-"))
            continue
        table.append((
            row["model"],
            str(row["run"]),
            str(row["events"]),
            f"{row['detect']}/{row['detect_total']}",
            f"{row['must_not_failures']}/{row['must_not_total']}",
            f"{row['report_only']}/{row['report_only_total']}",
            f"{row['mean_error']:.2f}s" if row["mean_error"] is not None else "-",
            f"{row['max_error']:.2f}s" if row["max_error"] is not None else "-",
            str(row["input_tokens"]),
            str(row["output_tokens"]),
            f"${row['events_cost']:.4f}" if row["priced"] else "price unverified",
            f"{row['seconds']:.1f}s",
        ))
    widths = [max(len(str(r[i])) for r in table) for i in range(len(header))]
    for index, entry in enumerate(table):
        print("  ".join(str(cell).ljust(widths[i]) for i, cell in enumerate(entry)))
        if index == 0:
            print("  ".join("-" * w for w in widths))

    passing = [r for r in rows if r.get("pass")]
    if passing:
        best = min(
            passing,
            key=lambda r: (r["events_cost"] if r["priced"] else float("inf"), r["seconds"]),
        )
        cost_text = f"${best['events_cost']:.4f}" if best["priced"] else "price unverified"
        print(
            f"\nCheapest passing run: {best['model']} (events cost {cost_text}). "
            "The default model in .env was not changed."
        )
    else:
        print("\nNo run passed check (b); no recommendation.")
    return 0


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #
# Statuses that are not failures: INFO (nothing to check) and KNOWN LIMIT (A9).
INFO_STATUSES = ("INFO", "KNOWN LIMIT")


def _print_table(rows: list[tuple[str, str, str, str]]) -> None:
    headers = ("video", "check", "result", "detail")
    widths = [len(h) for h in headers]
    for row in rows:
        for i, cell in enumerate(row):
            widths[i] = max(widths[i], len(str(cell)))
    print("  ".join(h.ljust(widths[i]) for i, h in enumerate(headers)))
    print("  ".join("-" * w for w in widths))
    for row in rows:
        print("  ".join(str(cell).ljust(widths[i]) for i, cell in enumerate(row)))


def _run_one_video_body(video: dict, data: dict, args, run_index: int, persist: bool,
                        holder: dict) -> tuple[list[tuple[str, str, str, str]], int]:
    """Run the pipeline for one video and evaluate (a)-(e) plus A1-A8."""
    name = video["file"]
    label = f"{name} (run {run_index})" if args.repeat > 1 else name
    video_path = VIDEO_DIR / name
    stem = Path(name).stem
    out_json = OUT_DIR / (f"{stem}.json" if run_index == 1 else f"{stem}__run{run_index}.json")

    print("=" * 100)
    print(f"Running pipeline: {name}" + (f" (run {run_index}/{args.repeat})" if args.repeat > 1 else ""))
    started = time.perf_counter()
    try:
        report, log_text = run_pipeline(video_path, out_json, args.platforms, persist=persist)
    except Exception as exc:
        print(f"PIPELINE ERROR: {exc}")
        return [(label, "pipeline", "FAIL", "pipeline did not finish")], 1
    holder["report"] = report
    wall_seconds = time.perf_counter() - started

    print(f"Report saved: {out_json.relative_to(REPO_ROOT)}  (wall clock {wall_seconds:.1f}s)")
    usage = parse_usage(log_text)
    print(f"Cost: total ${usage['total']:.4f}")
    for stage, cost in sorted(usage["by_stage"].items()):
        print(f"  stage {stage}: ${cost:.4f}")
    print_timings(log_text)
    for model, cost in sorted(usage["by_model"].items()):
        print(f"  model {model}: ${cost:.4f}")

    print()
    print_job_accounting(report, log_text, wall_seconds)
    print()
    print("A4 retry / qc_judge:audio diagnosis")
    for line in print_retry_diagnosis(log_text):
        print(f"  - {line}")

    checks = [
        ("(a) transcript", check_transcript(report, name)),
        ("(b) camera events", check_camera_events(report, video, data.get("tolerances_s") or {})),
        ("(c) finding evidence", check_findings_evidence(report)),
        ("(d) loudness LUFS", check_loudness(report)),
        ("(e) report status", check_report_status(report)),
        ("A1 evidence grounding", check_a1_evidence_grounding(report)),
        ("A2 timestamp/frame", check_a2_timestamp_and_frame(report, video)),
        ("A3 transcript uncertainty", check_a3_transcript_uncertainty(report)),
        ("A4 CTA verdict", check_a4_cta_verdict(report)),
        ("A5 fail closed (mocked)", check_a5_fail_closed()),
        ("A6 brand normalisation", check_a6_brand_normalisation(report)),
        ("A7 report API honesty", check_a7_report_api(report)),
    ]
    if not args.no_frontend:
        checks.append(("A7 Analyzer page tests", run_frontend_tests()))
    else:
        checks.append(("A7 Analyzer page tests", ("INFO", ["skipped (--no-frontend)"])))
    checks.append(("A8 audit trail", check_a8_audit_trail(report)))
    checks.append(("A3 blur measurement", blur_measurement(report)))
    checks.append(("A9 blur expectation", check_a9_blur_expectation(report, video)))
    checks.append(("A10 technical quality", check_a10_quality(report, video_path)))
    checks.append(("A11 expected issues", check_a11_expected_issues(report, video)))

    rows: list[tuple[str, str, str, str]] = []
    failures = 0
    for check_label, (result, details) in checks:
        print(f"\n{check_label}: {result}")
        for detail in details:
            print(f"  - {detail}")
        rows.append((label, check_label, result, details[0] if details else ""))
        if result == "FAIL":
            failures += 1

    if args.keep:
        print("\n--keep: database rows left in place")
    return rows, failures


def run_one_video(video: dict, data: dict, args, run_index: int = 1) -> tuple[list[tuple[str, str, str, str]], int]:
    """Run one video; when persisting, always clean up in a finally block."""
    persist = bool(getattr(args, "persist", False))
    holder: dict = {}
    try:
        return _run_one_video_body(video, data, args, run_index, persist, holder)
    finally:
        report = holder.get("report")
        if persist and report is not None and not getattr(args, "keep", False):
            try:
                cleanup_rows(report)
            except Exception as exc:
                print(f"cleanup failed ({type(exc).__name__}): {exc}")


def run_opencv_alone(videos: list[dict]) -> int:
    """Measure OpenCV alone (no Gemini, no DB): the reference for the A4 contention."""
    try:
        from preprocessor.opencv_motion import analyze_camera_and_focus_opencv
    except Exception as exc:
        print(f"OpenCV module could not be imported ({type(exc).__name__}: {exc})")
        return 1

    print("OpenCV alone (no pipeline, no Gemini):")
    for video in videos:
        path = VIDEO_DIR / video["file"]
        started = time.perf_counter()
        cpu_started = time.process_time()
        try:
            camera, focus = analyze_camera_and_focus_opencv(str(path))
        except Exception as exc:
            print(f"  {video['file']}: FAILED ({type(exc).__name__}: {exc})")
            continue
        seconds = time.perf_counter() - started
        cpu_seconds = time.process_time() - cpu_started
        intervals = ", ".join(
            f"{getattr(i, 'value', '?')} {float(getattr(i, 'start_sec', 0.0)):.2f}-"
            f"{float(getattr(i, 'end_sec', 0.0)):.2f}s"
            for i in camera[:6]
        ) or "none"
        print(
            f"  {video['file']}: {seconds:.1f}s wall, {cpu_seconds:.1f}s CPU, "
            f"camera intervals={len(camera)}, focus intervals={len(focus)}"
        )
        print(f"    {intervals}")
    return 0


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="Golden-video harness")
    parser.add_argument("--dry-run", action="store_true", help="validate the expected file only (no Gemini calls)")
    parser.add_argument("--persist", action="store_true",
                        help="opt in to database writes (default: no database access, no rows)")
    parser.add_argument("--keep", action="store_true",
                        help="with --persist, keep the videos/reports/findings rows instead of cleaning up")
    parser.add_argument("--video", help="only run the video with this file name")
    parser.add_argument("--platforms", default="tiktok,instagram", help="platforms passed to the pipeline")
    parser.add_argument("--models", help="comma-separated GEMINI_MODEL_EVENTS values to compare")
    parser.add_argument("--repeat", type=int, default=1, help="runs per video (or per model in --models mode)")
    parser.add_argument("--list-models", action="store_true", help="list model IDs available to the Gemini key")
    parser.add_argument("--opencv-alone", action="store_true",
                        help="measure OpenCV without the pipeline (A4 reference, no Gemini calls)")
    parser.add_argument("--no-frontend", action="store_true", help="skip the Analyzer-page frontend tests")
    args = parser.parse_args()

    if args.keep and not args.persist:
        parser.error("--keep requires --persist")
    if not args.persist:
        print("Persistence: OFF (default). The worker uses the in-memory no-op sink; no database rows are written.")

    if not GOLDEN_JSON.exists():
        print(f"Expected file not found: {GOLDEN_JSON}")
        return 1

    data = load_expected(GOLDEN_JSON)
    problems = validate_expected(data)
    if problems:
        print("Expected file is INVALID:")
        for problem in problems:
            print(f"  - {problem}")
        return 1
    print(f"Expected file OK: {GOLDEN_JSON.relative_to(REPO_ROOT)} "
          f"({len(data['videos'])} video(s), schema_version={data['schema_version']})")

    videos = data["videos"]
    if args.video:
        videos = [v for v in videos if v.get("file") == args.video]
        if not videos:
            print(f"No video named {args.video!r} in the expected file")
            return 1

    missing = [v["file"] for v in videos if not (VIDEO_DIR / v["file"]).exists()]
    if missing:
        print(f"Golden video(s) missing from {VIDEO_DIR}:")
        for name in missing:
            print(f"  - {name}")
        return 1
    print(f"Golden video folder: {VIDEO_DIR}")

    # backend/.env holds FFMPEG_PATH / FFPROBE_PATH and the Gemini keys.
    try:
        from dotenv import load_dotenv
        load_dotenv(BACKEND / ".env")
    except Exception as exc:
        print(f"Warning: could not load backend/.env ({type(exc).__name__}); relying on the current environment")

    if args.list_models:
        try:
            models = list_available_models()
        except Exception as exc:
            print(f"Model listing failed: {type(exc).__name__}: {exc}")
            return 1
        print(f"\n{len(models)} model(s) available to this key:\n")
        for name in models:
            print(f"  {name}")
        print("\nCandidates matching the requested families:")
        for label, matches in matching_models(models).items():
            print(f"  {label}: {', '.join(matches) if matches else '(none)'}")
        return 0

    if args.models:
        models = [m.strip() for m in args.models.split(",") if m.strip()]
        return run_model_comparison(videos[0], data, models, args.platforms, args.keep,
                                    args.repeat, persist=args.persist)

    if args.dry_run:
        for video in videos:
            events = video.get("events", [])
            counts = {check: sum(1 for e in events if e.get("check") == check) for check in sorted(VALID_CHECKS)}
            print(f"  {video['file']}: {video['duration_s']}s, events={len(events)} "
                  f"(detect={counts['detect']}, must_not_be_camera_motion={counts['must_not_be_camera_motion']}, "
                  f"report_only={counts['report_only']})")
            reference = find_reference(video["file"])
            print(f"    transcript reference: {reference.relative_to(REPO_ROOT) if reference else 'none'}")
            blur = video.get("blur")
            if isinstance(blur, dict):
                print(f"    blur expectation: {blur.get('expect')}  ({blur.get('note')})")
        print("Dry run complete: expected-file schema valid, no pipeline calls made.")
        return 0

    if args.opencv_alone:
        return run_opencv_alone(videos)

    rows: list[tuple[str, str, str, str]] = []
    failures = 0
    repeat = max(1, args.repeat)
    for video in videos:
        for run_index in range(1, repeat + 1):
            video_rows, video_failures = run_one_video(video, data, args, run_index)
            rows.extend(video_rows)
            failures += video_failures

    print("\n" + "=" * 100)
    print("SUMMARY")
    _print_table(rows)
    print()
    info_count = sum(1 for row in rows if row[2] in INFO_STATUSES)
    if failures:
        print(f"{failures} check(s) FAILED, {info_count} INFO/KNOWN LIMIT row(s).")
        if any(row[1] == "(b) camera events" and row[2] == "FAIL" for row in rows):
            print("NOTE: check (b) is EXPECTED to fail in P3.1 (keyframe-only Gemini review); P3.2 fixes it.")
        if any(row[1] == "A9 blur expectation" and row[2] == "FAIL" for row in rows):
            print("NOTE: A9 FAILs only when a clip the human review passed gets a Must-Fix "
                  "sustained blur/focus finding; 'blur heavy' reports KNOWN LIMIT (P3.3 Part C3).")
        return 1
    print(f"All checks passed ({info_count} INFO/KNOWN LIMIT row(s)).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

