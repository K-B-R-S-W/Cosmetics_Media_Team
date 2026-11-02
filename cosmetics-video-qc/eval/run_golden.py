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
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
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

    for finding in items:
        if not isinstance(finding, dict):
            continue
        title = str(finding.get("title") or finding.get("id") or "finding")
        if not finding.get("evidence"):
            missing_evidence.append(title)
        ts = _finding_timestamp(finding)
        if ts is None:
            missing_timestamp.append(title)
            continue
        if not (maps_to_frame(ts) or maps_to_transcript(ts)):
            unmapped.append(f"{title} @ {ts:.2f}s")

    details.append(
        f"findings={len(items)}  with evidence={len(items) - len(missing_evidence)}  "
        f"with timestamp={len(items) - len(missing_timestamp)}  "
        f"mapped to frame/transcript={len(items) - len(missing_timestamp) - len(unmapped)}"
    )
    if missing_evidence:
        details.append("no evidence: " + "; ".join(missing_evidence))
    if missing_timestamp:
        details.append("no timestamp: " + "; ".join(missing_timestamp))
    if unmapped:
        details.append("timestamp not mapped to a keyframe or transcript segment: " + "; ".join(unmapped))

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
def run_pipeline(video: Path, out_json: Path, platforms: str, extra_env: dict | None = None) -> tuple[dict, str]:
    """Run the existing single-video path and return (report, combined log)."""
    out_json.parent.mkdir(parents=True, exist_ok=True)
    if out_json.exists():
        out_json.unlink()
    cmd = [
        sys.executable, "-m", "worker.runner",
        "--single-video", str(video),
        "--platforms", platforms,
        "--output-json", str(out_json),
    ]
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
                         keep: bool, repeat: int = 1) -> int:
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

            if keep:
                print("  --keep: database rows left in place")
            else:
                cleanup_rows(report)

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


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="Golden-video harness")
    parser.add_argument("--dry-run", action="store_true", help="validate the expected file only (no Gemini calls)")
    parser.add_argument("--keep", action="store_true", help="keep the videos/reports/findings rows created by the run")
    parser.add_argument("--video", help="only run the video with this file name")
    parser.add_argument("--platforms", default="tiktok,instagram", help="platforms passed to the pipeline")
    parser.add_argument("--models", help="comma-separated GEMINI_MODEL_EVENTS values to compare")
    parser.add_argument("--repeat", type=int, default=1, help="runs per model in --models mode")
    parser.add_argument("--list-models", action="store_true", help="list model IDs available to the Gemini key")
    args = parser.parse_args()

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
        return run_model_comparison(videos[0], data, models, args.platforms, args.keep, args.repeat)

    if args.dry_run:
        for video in videos:
            events = video.get("events", [])
            counts = {check: sum(1 for e in events if e.get("check") == check) for check in sorted(VALID_CHECKS)}
            print(f"  {video['file']}: {video['duration_s']}s, events={len(events)} "
                  f"(detect={counts['detect']}, must_not_be_camera_motion={counts['must_not_be_camera_motion']}, "
                  f"report_only={counts['report_only']})")
            reference = find_reference(video["file"])
            print(f"    transcript reference: {reference.relative_to(REPO_ROOT) if reference else 'none'}")
        print("Dry run complete: expected-file schema valid, no pipeline calls made.")
        return 0

    rows: list[tuple[str, str, str, str]] = []
    failures = 0
    for video in videos:
        name = video["file"]
        video_path = VIDEO_DIR / name
        out_json = OUT_DIR / f"{Path(name).stem}.json"
        print("=" * 100)
        print(f"Running pipeline: {name}")
        try:
            report, log_text = run_pipeline(video_path, out_json, args.platforms)
        except Exception as exc:
            print(f"PIPELINE ERROR: {exc}")
            rows.append((name, "pipeline", "FAIL", "pipeline did not finish"))
            failures += 1
            continue
        print(f"Report saved: {out_json.relative_to(REPO_ROOT)}")
        usage = parse_usage(log_text)
        print(f"Cost: total ${usage['total']:.4f}")
        for stage, cost in sorted(usage["by_stage"].items()):
            print(f"  stage {stage}: ${cost:.4f}")
        print_timings(log_text)

        checks = [
            ("(a) transcript", check_transcript(report, name)),
            ("(b) camera events", check_camera_events(report, video, data.get("tolerances_s") or {})),
            ("(c) finding evidence", check_findings_evidence(report)),
            ("(d) loudness LUFS", check_loudness(report)),
            ("(e) report status", check_report_status(report)),
        ]
        for label, (result, details) in checks:
            print(f"\n{label}: {result}")
            for detail in details:
                print(f"  - {detail}")
            rows.append((name, label, result, details[0] if details else ""))
            if result == "FAIL":
                failures += 1

        if args.keep:
            print("\n--keep: database rows left in place")
        else:
            cleanup_rows(report)

    print("\n" + "=" * 100)
    print("SUMMARY")
    _print_table(rows)
    print()
    if failures:
        print(f"{failures} check(s) FAILED.")
        if any(row[1] == "(b) camera events" and row[2] == "FAIL" for row in rows):
            print("NOTE: check (b) is EXPECTED to fail in P3.1 (keyframe-only Gemini review); P3.2 fixes it.")
        return 1
    print("All checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

