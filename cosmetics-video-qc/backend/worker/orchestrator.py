"""
worker/orchestrator.py — End-to-End Pipeline Orchestrator
Master Spec v1 (§1, §3, §7, §11, §15)
"""
from __future__ import annotations

import logging
import os
import re
import subprocess
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from agents.ai_suggestions import (
    AI_FINDER_STAGES,
    ai_finders_max_cost_usd,
    build_ai_suggestions_with_drops,
    dedupe_ai_suggestions,
    verify_suggestions_against_measurements,
)
from agents.audio import review_audio
from agents.base import (
    call_gemini_embedding,
    delete_video,
    http_status,
    prompt_version,
    set_prompt_sink,
    set_usage_sink,
    upload_video,
    video_part,
)
from agents.brand import review_brand
from agents.classifier import classify
from agents.event_extractor import EventExtractor, VisualEvent
from agents.judge import evaluate_qc_report
from agents.narrative_features import extract_narrative_features
from agents.prediction import generate_prediction_narrative
from agents.rules_lookup import load_rules
from agents.video_events import extract_video_events
from config.qc_switch import ai_findings_state
from intelligence.presenter import PresenterRegistry
from intelligence.presenter_faces import (
    analyze_presenters,
    presenter_enabled,
    presenter_join_timeout_sec,
)
from intelligence.similarity import NoveltyScoreResult, SimilarityEngine
from worker.subprocess_flags import no_window_creationflags
from music.detector import extract_full_audio
from music.orchestrator import MusicOrchestrator
from prediction.calibration import fetch_calibration_factor
from prediction.retrieval import fetch_comparable_pools, normalize_platform
from prediction.scorer import PerformancePredictor, percentile
from prediction.timing import get_timing_fit
from preprocessor.audio_loudness import analyze_loudness
from preprocessor.voice_music import measure_voice_music
from preprocessor.caption_recheck import limit_note, recheck_captions
from preprocessor.extract_frames import extract_frame_at, extract_keyframes, get_video_duration
from preprocessor.issue_images import attach_issue_images
from preprocessor.recheck_compare import compare_versions, unavailable_warning
from preprocessor.issue_gate import (
    approved_issues,
    assemble_issues,
    count_by_severity,
    drop_reason,
    registered_checks,
)
from preprocessor.ocr_facts import FAILURE_WARNING as OCR_FAILURE_WARNING
from agents.base import GEMINI_ENDPOINT, resolve_model
from preprocessor.ocr_facts import OcrFactsTask
from preprocessor.opencv_motion import analyze_camera_and_focus_opencv
from preprocessor.qc_checks import (
    measure_peak_brightness,
    measure_silences,
    optional_check_snapshot,
    resolve_job_config,
    run_qc_checks,
)
from preprocessor.transcribe import AUDIO_UNSUPPORTED_MESSAGE, TranscriptionUnavailable
from preprocessor.video_quality import measure_quality
from worker.cost_router import CostRouter
from worker.job_claim import JobCancelled
from worker.runtime_config import RuntimeConfig
from worker.stage_runner import StageRunner

logger = logging.getLogger("worker.orchestrator")


def _safe_asdict(obj: Any) -> Any:
    if hasattr(obj, "__dataclass_fields__"):
        return asdict(obj)
    return obj


def _pin_ai_findings(ctx: "JobContext", artifacts: dict[str, Any]) -> str:
    """Resolve the AI-finders state once per job and pin it on the context.

    A job created with an explicit state (the golden harness passes ``off``)
    never reads the settings row or the environment. Otherwise the team setting
    is resolved once here, so a toggle flip mid-job cannot change this run.
    """
    pinned = ctx.qc_ai_findings if ctx.qc_ai_findings in ("on", "off") else ai_findings_state()
    ctx.qc_ai_findings = pinned
    artifacts["qc_ai_findings"] = pinned
    return pinned


def _ai_findings_enabled(artifacts: dict[str, Any]) -> bool:
    """The pinned per-job value; the three agent gates must never reread env."""
    return str(artifacts.get("qc_ai_findings") or "").strip().lower() == "on"


def _job_duration_sec(artifacts: dict[str, Any]) -> float | None:
    """The probed video length, or None when it is not known (nothing is then dropped)."""
    pre = artifacts.get("preprocessor")
    value = pre.get("duration_sec") if isinstance(pre, dict) else None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


@dataclass
class JobContext:
    job_id: str
    video_id: str
    video_path: str
    target_platforms: list[str]
    db_client: Any | None = None
    cost_router: CostRouter | None = None
    claim_manager: Any | None = None
    # Gemini Files API reference for the whole video (P3.2); None means the
    # upload failed and the pipeline falls back to keyframes.
    video_ref: Any | None = None
    # OpenCV motion analysis running in a background thread (P3.2 integration).
    motion_task: Any | None = None
    # Deterministic technical quality running in a background thread (P3.4).
    quality_task: Any | None = None
    # On-screen text (OCR) sensor running in a background thread (P5 TEXT Part 2).
    ocr_task: Any | None = None
    presenter_task: Any | None = None
    # V1: the AI-finders state pinned at job start. None means "resolve once from
    # the settings row -> QC_AI_FINDINGS -> off"; the harness pins "off" here.
    qc_ai_findings: str | None = None
    # W8: optional QC checks this job opted into, stored on the job row at submit.
    # None means "no per-job selection", so every check keeps its global setting.
    optional_checks: list[str] | None = None
    # Only for a fixed version (V2, V3...): the earlier version, from
    # preprocessor.recheck_compare.load_recheck_base. None for an ordinary upload.
    recheck_base: dict[str, Any] | None = None
    # When this job started (time.perf_counter), to know how much of its limit is left.
    started_perf: float = field(default_factory=time.perf_counter)

    def report_progress(self, stage: str, pct: int) -> None:
        if self.claim_manager and self.job_id:
            updated = self.claim_manager.update_progress(
                self.job_id, stage, pct, db_client=self.db_client
            )
            if updated is False:
                raise JobCancelled(f"Job {self.job_id} was cancelled")


# --------------------------------------------------------------------------- #
# P3.2 STEP 2b: merge deterministic OpenCV camera motion with the Gemini events
# --------------------------------------------------------------------------- #
CONFIRM_WINDOW_SEC = 1.0          # Gemini camera event within +/-1 s confirms OpenCV
EDITORIAL_OVERLAP_RATIO = 0.5     # OpenCV event mostly inside a transition -> dropped
# P3.3 B1: an unconfirmed Gemini camera event this long is not a camera move; the
# last camera report had 0.0-6.2 s zoom_out and 60.1-68.5 s zoom_in that were not.
MAX_UNCONFIRMED_CAMERA_SEC = 2.0
# P3.4: how long the reporting stage waits for the quality thread. The four
# golden clips measure in 12-30 s, so 240 s only catches a pathological hang.
QUALITY_TIMEOUT_SEC = 240.0
# Warnings that also mean "this report is degraded" (in addition to *_failure).
DEGRADING_WARNING_TYPES = {
    "degraded_snapshots_only",
    "detector_degraded",
    "video_events_failure",
    # P3.3 B1: a wrong-shape visual response must degrade the report, not be ignored.
    "visual_response_invalid_shape",
}

# RUN 6b: finder failure labels are decided by HTTP status and exception type
# first. The message fallback only matches whole words, so "took 4290 ms" cannot
# be mistaken for an HTTP 429 quota error.
_AI_FINDER_QUOTA_PATTERN = re.compile(r"\b(?:quota|exhaust(?:ed|ion)?|402|429)\b")
_AI_FINDER_TIMEOUT_PATTERN = re.compile(r"\b(?:stall(?:ed)?|timeout|timed\s+out)\b")
_AI_FINDER_TIMEOUT_EXCEPTION_NAMES = frozenset({
    "TimeoutError",
    "TimeoutException",
    "Timeout",
    "ReadTimeout",
    "ConnectTimeout",
    "WriteTimeout",
    "PoolTimeout",
    "DeadlineExceeded",
    "GeminiStallError",
})


def _is_ai_finder_timeout_exception(exc: BaseException) -> bool:
    if isinstance(exc, TimeoutError):
        return True
    return any(
        cls.__name__ in _AI_FINDER_TIMEOUT_EXCEPTION_NAMES
        for cls in type(exc).__mro__
    )


def _record_agent_warnings(
    artifacts: dict[str, Any],
    agent: str,
    stage: str,
    warnings: Any,
    message: str,
    *,
    ai_finder: bool = False,
) -> None:
    """Copy an agent's own warning list into artifacts["warnings"] (P3.3 B1)."""
    for warning in warnings or []:
        row = {
            "agent": agent,
            "stage": stage,
            "warning_type": str(warning),
            "message": message,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        if ai_finder:
            row["ai_finder"] = True
        artifacts.setdefault("warnings", []).append(row)


def _stage_failure_message(what: str, error: str | None) -> str:
    """One operator-facing sentence for a whole-stage failure (RUN 11 / F-02).

    The exception text is kept because these messages already reach the report's
    warnings list today (e.g. ``qc_check_unavailable``); it is never a secret.
    """
    detail = str(error or "").strip()
    return f"{what}." if not detail else f"{what}: {detail}"


def _is_degrading_warning(warning: dict[str, Any]) -> bool:
    # An optional AI finder can never fail the report: its failure is reported as
    # "AI review did not run (...)" and the measured checks stand on their own.
    if warning.get("ai_finder") is True:
        return False
    warning_type = str(warning.get("warning_type") or "")
    # P3.3 B1: a wrong-shape agent response (*_invalid_shape) degrades like a failure.
    return (
        warning_type.endswith("_failure")
        or warning_type.endswith("_invalid_shape")
        or warning_type in DEGRADING_WARNING_TYPES
    )


# --------------------------------------------------------------------------- #
# P3.3 B2 (A8): the per-stage audit trail that is saved with the report
# --------------------------------------------------------------------------- #
def _git_short_hash() -> str | None:
    """Short git hash of the checked-out commit, or None when git is unavailable.

    The Fly image has no .git directory, so the Docker build stamps the commit
    into GIT_SHA and that value is the fallback.
    """
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=Path(__file__).resolve().parents[2],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
            creationflags=no_window_creationflags(),
        )
        short_hash = (result.stdout or "").strip()
        if short_hash:
            return short_hash
    except Exception:
        pass

    stamped = os.environ.get("GIT_SHA", "").strip()
    if stamped:
        return stamped[:7]
    return None


# RUN 5m: the pipeline stage names in Run details differ from the stage string the
# usage sink records at each call site. Without this map three stages read "unknown"
# even though the ledger held their model:
#
#   audit stage        sink stage     call site
#   classification  -> vision         agents/classifier.py
#   vision_events   -> events         agents/video_events.py
#   speech_music    -> transcribe     preprocessor/transcribe.py
#   intelligence    -> narrative      (plus the embedding call, labelled below)
#   ocr             -> ocr            preprocessor/ocr_facts.py
#
# An audit stage absent from this map falls back to its own name, and a stage with no
# ledger rows stays unset so the UI says "unknown" rather than inventing a model.
PIPELINE_TO_USAGE_STAGE: dict[str, tuple[str, ...]] = {
    "classification": ("vision",),
    "vision_events": ("events",),
    "speech_music": ("transcribe",),
    "intelligence": ("narrative", "intelligence"),
    "ocr": ("ocr", "sinhala_proofread", "caption_recheck"),
    # RUN 6: each AI finder records its own ledger stage, so Run details names
    # that finder's model instead of attributing it to the vision stage.
    "visual_review": ("visual_review",),
    "brand_review": ("brand_review",),
    "audio_review": ("audio_review",),
}


def _job_seconds_left(job_started: float) -> float | None:
    """Seconds before the worker's hard job limit; None when it is not configured well."""
    try:
        limit = RuntimeConfig.from_env().job_hard_timeout_sec
    except RuntimeError:
        return None
    return limit - (time.perf_counter() - job_started)


class _StageAudit:
    """One audit row per stage, collected while the job runs (P3.3 B2, A8).

    The model comes from the existing usage ledger (``CostRouter.log_usage``), the
    prompt version from the prompt text the agents actually sent, and the seconds
    from the existing per-stage timing. Nothing is measured twice.
    """

    def __init__(self) -> None:
        self.current: str | None = None
        self.order: list[str] = []
        # RUN 5m: usage-stage -> models in FIRST-USE order, so one pipeline stage can
        # report several models ("a + b") when it really made calls to more than one.
        # Keyed by the stage the SINK records, which is not always the audit's name.
        self.models_by_usage_stage: dict[str, list[str]] = {}
        # The flattened, resolved view kept for callers that want the old shape.
        self.models: dict[str, str] = {}
        # RUN 4 / Step 5: the provider and endpoint the stage actually called.
        self.providers: dict[str, str] = {}
        self.endpoints: dict[str, str] = {}
        self.skipped: dict[str, str] = {}
        self.prompts: dict[str, list[str]] = {}
        # A stage that already knows its own prompt hash (the OCR sensor stores it in its
        # result) but whose prompt text never reached the sink.
        self.prompt_versions: dict[str, str] = {}
        self.seconds: dict[str, float] = {}
        self.success: dict[str, bool] = {}
        self.degraded: set[str] = set()
        # P5 TEXT Part 2: a background sensor calls Gemini from its own thread, so
        # the stage it belongs to is kept per thread (never the main thread's).
        self._local = threading.local()

    def bind_thread(self, stage: str) -> None:
        """Attribute this thread's sink calls to ``stage`` (background sensors)."""
        self._local.current = stage

    def _stage(self) -> str | None:
        return getattr(self._local, "current", None) or self.current

    def start(self, stage: str) -> None:
        self.current = stage
        if stage not in self.order:
            self.order.append(stage)

    def note_model(
        self,
        model: str | None,
        provider: str | None = None,
        endpoint: str | None = None,
        stage: str | None = None,
    ) -> None:
        """Fed by the usage recorder, so the ledger stays the only ledger.

        RUN 5 / Step 3: ``stage`` comes from the call site when the sink can supply
        it (a background sensor calls from its own thread, so the thread-local stage
        is right). The LAST model seen for a stage wins, because that is the model
        the final request actually used; ``setdefault`` used to freeze whichever
        call landed first, which is how a ``gemini-4-argon`` events call was reported
        as ``gemini-3.1-pro-preview``.
        """
        target = str(stage) if stage else self._stage()
        if target and model:
            # RUN 5m: keep EVERY distinct model for this usage stage, in first-use
            # order. Overwriting lost information: a stage that called two models
            # reported only the last one, and the reader could not tell.
            seen = self.models_by_usage_stage.setdefault(target, [])
            if str(model) not in seen:
                seen.append(str(model))
            self.models[target] = " + ".join(seen)
        if target and provider:
            self.providers[target] = str(provider)
        if target and endpoint:
            self.endpoints[target] = str(endpoint)

    def _resolved_model(self, audit_stage: str) -> str | None:
        """Every model this pipeline stage actually used, joined in first-use order.

        RUN 5m: the sink records a call site's stage name, which is not always the
        audit's name (see PIPELINE_TO_USAGE_STAGE). Resolving through the map is what
        stops classification / vision_events / speech_music reading "unknown" when the
        ledger already holds their model.

        A stage absent from the map falls back to its own name. A stage with no ledger
        rows returns None, so the report says "unknown" instead of guessing.
        """
        mapped = PIPELINE_TO_USAGE_STAGE.get(audit_stage, ())
        # A call site that supplies no stage records under the thread-local AUDIT
        # stage name, so that key is always consulted as well. Deduplication keeps
        # a stage from listing the same model twice when both spellings were used.
        sources = tuple(mapped) + ((audit_stage,) if audit_stage not in mapped else ())
        ordered: list[str] = []
        for source in sources:
            for model in self.models_by_usage_stage.get(source, []):
                if model not in ordered:
                    ordered.append(model)
        return " + ".join(ordered) if ordered else None

    def skip(self, stage: str, reason: str) -> None:
        """Record that a stage was deliberately not run (RUN 4 / Step 5).

        A skipped stage must read "skipped", never "ok": the operator needs to know
        the result is absent on purpose rather than empty because nothing happened.
        """
        self.skipped[stage] = str(reason or "not run")
        if stage not in self.order:
            self.order.append(stage)

    def note_prompt(self, prompt: str) -> None:
        stage = self._stage()
        if stage:
            self.prompts.setdefault(stage, []).append(str(prompt or ""))

    def finish(
        self, stage: str, seconds: float, success: bool, *, degraded: bool = False,
    ) -> None:
        self.seconds[stage] = float(seconds or 0.0)
        self.success[stage] = bool(success)
        if degraded:
            self.degraded.add(stage)
        else:
            self.degraded.discard(stage)
        self.current = None

    def to_dict(
        self,
        warnings: list[dict[str, Any]] | None,
        started_at: str,
        finished_at: str,
    ) -> dict[str, Any]:
        stages: dict[str, dict[str, Any]] = {}
        for stage in self.order:
            prompts = self.prompts.get(stage) or []
            degraded = stage in self.degraded or any(
                str(warning.get("stage") or "") == stage and _is_degrading_warning(warning)
                for warning in (warnings or [])
            )
            skip_reason = self.skipped.get(stage)
            if skip_reason:
                # A deliberate skip is its own status. It is not "ok" (nothing ran)
                # and not "failed" (nothing went wrong).
                status = "skipped"
            elif not self.success.get(stage, True):
                status = "failed"
            elif degraded:
                status = "degraded"
            else:
                status = "ok"
            stages[stage] = {
                # RUN 5m: resolve through the alias map so a stage reports the models
                # its own calls actually used, joined "a + b" in first-use order.
                # A stage with no ledger rows stays None -> the UI says "unknown".
                "model": self._resolved_model(stage),
                # RUN 4 / Step 5: name what actually ran. A stage that never called
                # a model keeps null and the UI says "unknown" instead of guessing.
                "provider": self.providers.get(stage),
                "endpoint": self.endpoints.get(stage),
                # One prompt: the hash of that prompt. Several prompts in one
                # stage: the hash of the prompt texts in the order they were sent.
                "prompt_version": (
                    prompt_version("".join(prompts)) if prompts
                    else self.prompt_versions.get(stage)
                ),
                "seconds": round(self.seconds.get(stage, 0.0), 3),
                "status": status,
                **({"skip_reason": skip_reason} if skip_reason else {}),
            }
        return {
            "started_at": started_at,
            "finished_at": finished_at,
            "git": _git_short_hash(),
            "stages": stages,
        }


# --------------------------------------------------------------------------- #
# P3.3 B2 (A4): one reconciled CTA verdict from every CTA source in the report
# --------------------------------------------------------------------------- #
# The verdict is METADATA ONLY (P5 Part 1 cleanup): it is recorded for the report
# and the harness and never applied to an issue. There is no severity guard left:
# an approved QC issue keeps the severity, description, evidence and human-check
# status the gate gave it.
CTA_PATTERN = re.compile(r"\bcta\b|call[-\s]?to[-\s]?action", re.IGNORECASE)
CTA_MISSING_MARKERS = ("missing", "absent", "no cta", "not present", "none", "without a cta")


def _cta_polarity(text: str) -> str:
    """Does this statement say a CTA is there ("present") or not ("missing")?"""
    lowered = str(text or "").lower()
    if any(marker in lowered for marker in CTA_MISSING_MARKERS):
        return "missing"
    return "present"


def _sri_lanka_now_label() -> str:
    """The current instant in Sri Lanka time, e.g. "2026-11-22 12:15 (Sri Lanka)". """
    try:
        from datetime import timedelta

        sri_lanka = datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)
        return sri_lanka.strftime("%Y-%m-%d %H:%M (Sri Lanka)")
    except Exception:
        return "now (Sri Lanka)"


def _finding_text(finding: dict[str, Any]) -> str:
    return " ".join(
        str(finding.get(key) or "") for key in ("title", "description", "recommendation")
    ).strip()


def _cta_evidence_id(finding: dict[str, Any]) -> str | None:
    """The real evidence reference behind a finding; None when it has none (A1)."""
    evidence = finding.get("evidence")
    if not isinstance(evidence, dict):
        return None
    frame = evidence.get("frame")
    if isinstance(frame, dict) and frame.get("path"):
        return str(frame["path"])
    return None


def build_cta_verdict(artifacts: dict[str, Any]) -> dict[str, Any]:
    """A4: one CTA verdict reconciled from the narrative features and the findings.

    * sources that agree: that verdict, with the lowest confidence they report;
    * sources that disagree: "unclear", conflict true, confidence the label "low";
    * no sources at all: "unclear", no conflict, no confidence.

    An evidence_id is only copied from real evidence; it is never invented.
    """
    sources: list[dict[str, Any]] = []
    confidences: list[float] = []

    narrative = (artifacts.get("intelligence") or {}).get("narrative_features") or {}
    if isinstance(narrative, dict):
        cta_type = str(narrative.get("cta_type") or "").strip().lower()
        cta_text = str(narrative.get("cta_text") or "").strip()
        if cta_type or cta_text:
            says_missing = cta_type in ("", "none") and not cta_text
            sources.append({
                "source": "intelligence.narrative_features",
                "polarity": "missing" if says_missing else "present",
                "evidence_id": None,
            })
            confidence = narrative.get("confidence")
            if isinstance(confidence, (int, float)) and not isinstance(confidence, bool):
                confidences.append(float(confidence))

    for finding in (artifacts.get("findings") or {}).get("items") or []:
        if not isinstance(finding, dict):
            continue
        text = _finding_text(finding)
        if not CTA_PATTERN.search(text):
            continue
        sources.append({
            "source": f"finding:{finding.get('title') or finding.get('id') or 'finding'}",
            "polarity": _cta_polarity(text),
            "evidence_id": _cta_evidence_id(finding),
        })
        confidence = finding.get("confidence")
        if isinstance(confidence, (int, float)) and not isinstance(confidence, bool):
            confidences.append(float(confidence))

    polarities = {source["polarity"] for source in sources}
    if not sources:
        return {"verdict": "unclear", "sources": [], "conflict": False, "confidence": None}
    if len(polarities) > 1:
        return {"verdict": "unclear", "sources": sources, "conflict": True, "confidence": "low"}
    agreed = polarities.pop()
    return {
        "verdict": agreed if agreed in ("present", "missing") else "unclear",
        "sources": sources,
        "conflict": False,
        "confidence": min(confidences) if confidences else None,
    }


def _segment_covers_timestamp(segment: dict[str, Any], timestamp: float) -> bool:
    """True when a transcript segment covers the timestamp (with a small slack)."""
    try:
        start = float(segment.get("start"))
        end = float(segment.get("end"))
    except (TypeError, ValueError):
        return False
    return start - 0.5 <= timestamp <= end + 0.5


def _has_transcript_evidence(evidence: dict[str, Any]) -> bool:
    """True when the finding already points at a transcript segment (A1 evidence id)."""
    for key in ("segments", "transcript_segments", "segment", "transcript_segment"):
        value = evidence.get(key)
        if isinstance(value, (list, dict)) and value:
            return True
    return False


def _overlap_seconds(a_start: float, a_end: float, b_start: float, b_end: float) -> float:
    return max(0.0, min(a_end, b_end) - max(a_start, b_start))


def merge_video_events(
    opencv_intervals: list[Any],
    gemini_events: list[Any],
    warnings: list[str] | None = None,
) -> list[Any]:
    """Merge OpenCV camera intervals with the Gemini events pass (P3.2 rules).

    * OpenCV camera intervals become events with source "opencv".
    * A Gemini camera_motion event within CONFIRM_WINDOW_SEC of an OpenCV event of
      the same type confirms it (confirmed_by "gemini"); OpenCV timing is kept and
      the Gemini duplicate is not added.
    * A Gemini camera_motion event with no OpenCV counterpart is kept with source
      "gemini" and unconfirmed_by_opencv=True (framing changes across a cut), unless it
      is longer than MAX_UNCONFIRMED_CAMERA_SEC or more than EDITORIAL_OVERLAP_RATIO of
      it sits inside a Gemini editorial_transition — then it is dropped and recorded
      (P3.3 B1: those are cuts/transitions, not camera moves).
    * Gemini editorial_transition / effect events are kept unchanged.
    * An OpenCV camera event overlapped by a Gemini editorial_transition for more
      than EDITORIAL_OVERLAP_RATIO of its length is dropped and recorded.
    """
    warnings = warnings if warnings is not None else []
    editorial = [e for e in gemini_events if getattr(e, "category", "") == "EDITORIAL_TRANSITION"]
    gemini_camera = [e for e in gemini_events if getattr(e, "category", "") == "CAMERA_MOTION"]
    merged: list[Any] = []

    for interval in opencv_intervals or []:
        value = str(getattr(interval, "value", "") or "")
        if not value or value == "static":
            continue
        start = float(getattr(interval, "start_sec", 0.0))
        end = float(getattr(interval, "end_sec", start))
        length = max(1e-6, end - start)
        covered = sum(
            _overlap_seconds(start, end, float(t.start_sec), float(t.end_sec))
            for t in editorial
        )
        if covered / length > EDITORIAL_OVERLAP_RATIO:
            warnings.append(
                f"opencv {value} {start:.2f}-{end:.2f}s dropped: overlaps an editorial transition"
            )
            continue
        merged.append(VisualEvent(
            category="CAMERA_MOTION",
            start_sec=start,
            end_sec=end,
            description=str(getattr(interval, "description", "") or ""),
            confidence=float(getattr(interval, "confidence", 0.0) or 0.0),
            raw_text=f"opencv:{value}",
            event_type=value,
            source="opencv",
            evidence={
                "opencv_magnitude": getattr(interval, "magnitude", None),
                "opencv_source": getattr(interval, "source", None),
            },
        ))

    for gemini_event in gemini_camera:
        counterpart = next(
            (
                event for event in merged
                if event.event_type == gemini_event.event_type
                and abs(event.start_sec - gemini_event.start_sec) <= CONFIRM_WINDOW_SEC
            ),
            None,
        )
        if counterpart is not None:
            if "gemini" not in counterpart.confirmed_by:
                counterpart.confirmed_by.append("gemini")
            continue

        start = float(getattr(gemini_event, "start_sec", 0.0))
        end = float(getattr(gemini_event, "end_sec", start))
        length = max(1e-6, end - start)
        if length > MAX_UNCONFIRMED_CAMERA_SEC:
            warnings.append(
                f"gemini {gemini_event.event_type} {start:.2f}-{end:.2f}s dropped: "
                f"unconfirmed by OpenCV and longer than {MAX_UNCONFIRMED_CAMERA_SEC:.1f}s"
            )
            continue
        covered = sum(
            _overlap_seconds(start, end, float(t.start_sec), float(t.end_sec))
            for t in editorial
        )
        if covered / length > EDITORIAL_OVERLAP_RATIO:
            warnings.append(
                f"gemini {gemini_event.event_type} {start:.2f}-{end:.2f}s dropped: "
                f"unconfirmed by OpenCV and overlaps an editorial transition"
            )
            continue

        gemini_event.source = "gemini"
        gemini_event.unconfirmed_by_opencv = True
        merged.append(gemini_event)

    merged.extend(event for event in gemini_events if getattr(event, "category", "") != "CAMERA_MOTION")
    merged.sort(key=lambda event: event.start_sec)
    return merged


class MotionAnalysisTask:
    """Runs the OpenCV camera/focus analysis in a background thread.

    OpenCV is CPU-bound and releases the GIL for most calls, so this overlaps
    with the video upload and the Gemini stages instead of adding to the wall
    clock. ``join()`` is called by the vision_events stage before merging.
    """

    def __init__(self, video_path: str):
        self.video_path = video_path
        self.camera_intervals: list[Any] = []
        self.focus_intervals: list[Any] = []
        self.error: str | None = None
        self.seconds = 0.0
        # P3.3 A4 instrumentation: wall vs CPU seconds shows CPU starvation
        # (contention with ffmpeg / YAMNet) instead of slow OpenCV code.
        self.cpu_seconds = 0.0
        self._thread = threading.Thread(target=self._run, name="opencv-motion", daemon=True)

    def start(self) -> "MotionAnalysisTask":
        self._thread.start()
        return self

    def _run(self) -> None:
        started = time.perf_counter()
        cpu_started = time.process_time()
        try:
            self.camera_intervals, self.focus_intervals = analyze_camera_and_focus_opencv(self.video_path)
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            logger.warning("OpenCV motion analysis failed: %s", self.error)
        finally:
            self.seconds = time.perf_counter() - started
            self.cpu_seconds = time.process_time() - cpu_started

    def join(self) -> "MotionAnalysisTask":
        if self._thread.is_alive():
            self._thread.join()
        return self


class QualityAnalysisTask:
    """Runs the deterministic technical-quality measurement in a background thread.

    It is ffprobe/OpenCV/numpy only (no AI), so it overlaps with the upload and
    the Gemini stages instead of adding to the wall clock. ``join()`` waits at
    most ``timeout`` seconds: a measurement that is still running is abandoned
    and reported as "quality_unavailable", never as a failed stage.
    """

    def __init__(self, video_path: str):
        self.video_path = video_path
        self.result: dict[str, Any] | None = None
        self.error: str | None = None
        self.seconds = 0.0
        self.timed_out = False
        self._thread = threading.Thread(target=self._run, name="video-quality", daemon=True)

    def start(self) -> "QualityAnalysisTask":
        self._thread.start()
        return self

    def _run(self) -> None:
        started = time.perf_counter()
        try:
            self.result = measure_quality(self.video_path)
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            logger.warning("Video quality measurement failed: %s", self.error)
        finally:
            self.seconds = time.perf_counter() - started

    def join(self, timeout: float | None = QUALITY_TIMEOUT_SEC) -> "QualityAnalysisTask":
        self._thread.join(timeout)
        if self._thread.is_alive():
            self.timed_out = True
            self.error = f"did not finish within {timeout:.0f} s"
            logger.warning("Video quality measurement %s", self.error)
        return self


class _OcrStageTask(OcrFactsTask):
    """The OCR sensor, reporting its own model/prompt/seconds in the audit trail."""

    def __init__(self, video_path: str, audit: "_StageAudit"):
        super().__init__(video_path)
        self._audit = audit

    def _run(self) -> None:
        # Attribute this thread's Gemini usage and prompt to the "ocr" stage.
        self._audit.bind_thread("ocr")
        # RUN 5 / Step 3: record the model BEFORE any call, so a failure still names
        # the model that was sent. OCR must never read "unknown".
        self._audit.note_model(
            resolve_model("ocr"), provider="gemini", endpoint=GEMINI_ENDPOINT, stage="ocr",
        )
        super()._run()
        version = (self.result or {}).get("prompt_version") if isinstance(self.result, dict) else None
        if version:
            self._audit.prompt_versions["ocr"] = str(version)


class _PresenterStageTask:
    def __init__(self, video_path: str, *, video_id: str, job_id: str, db: Any = None):
        self.video_path = video_path
        self.video_id = video_id
        self.job_id = job_id
        self.db = db
        self.result: dict[str, Any] | None = None
        self.error: str | None = None
        self.seconds = 0.0
        # Set by join() when the thread is still running after the timeout; a
        # late result is ignored so the report never changes after the job moved on.
        self.timed_out = False
        self._thread = threading.Thread(target=self._run, name="presenter-faces", daemon=True)

    def start(self) -> "_PresenterStageTask":
        self._thread.start()
        return self

    def _run(self) -> None:
        started = time.perf_counter()
        try:
            self.result = analyze_presenters(
                self.video_path,
                video_id=self.video_id,
                job_id=self.job_id,
                db=self.db,
            )
        except Exception as exc:  # noqa: BLE001
            self.error = f"{type(exc).__name__}: {exc}"
            logger.warning("Presenter tracking thread failed: %s", self.error)
        finally:
            self.seconds = time.perf_counter() - started

    def join(self, timeout: float | None = None) -> "_PresenterStageTask":
        """Wait for the thread. With a timeout, give up if it is still running.

        The thread is a daemon, so an abandoned one cannot keep the worker alive.
        A thread that finishes within the timeout returns immediately.
        """
        if self._thread.is_alive():
            self._thread.join(timeout)
            if self._thread.is_alive():
                self.timed_out = True
        return self


class AnalysisOrchestrator:
    def __init__(self, cost_router: CostRouter | None = None):
        self.cost_router = cost_router or CostRouter()

    def process_job(self, ctx: JobContext) -> dict[str, Any]:
        # P3.3 B2 (A8): the audit rows are fed by the usage ledger and by the
        # prompt text the agents actually send; both sinks are cleared afterwards.
        audit = _StageAudit()
        set_usage_sink(self._usage_recorder(ctx.job_id, audit))
        set_prompt_sink(audit.note_prompt)
        try:
            return self._process_job_inner(ctx, audit)
        finally:
            set_usage_sink(None)
            set_prompt_sink(None)
            if ctx.video_ref is not None:
                delete_video(ctx.video_ref)
                ctx.video_ref = None

    def _usage_recorder(self, job_id: str, audit: "_StageAudit | None" = None):
        """Feed real token counts from usage_metadata into the cost ledger."""

        def record(
            model: str, input_tokens: int, output_tokens: int, stage: str | None = None,
        ) -> None:
            if audit is not None:
                # RUN 5 / Step 3: the stage comes from the call site, so a row is
                # attributed to the stage that spent the tokens (previously every
                # row had stage=NULL and the audit had to guess).
                audit.note_model(
                    model, provider="gemini", endpoint=GEMINI_ENDPOINT, stage=stage,
                )
            self.cost_router.log_usage(
                job_id=job_id,
                provider="gemini",
                model=model,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                stage=stage,
            )

        return record

    def _measured_facts_text(self, ctx: JobContext, artifacts: dict[str, Any]) -> str:
        """Tool-measured facts handed to the AI finders so they do not argue with the data."""
        lines: list[str] = []
        try:
            silences = measure_silences(ctx.video_path)
        except Exception:  # noqa: BLE001 - a facts probe must never fail the job
            silences = None
        if silences is not None:
            if silences:
                spans = ", ".join(f"{a:.1f}-{b:.1f} s" for a, b in silences[:8])
                lines.append(f"- Silences of 1 second or longer: {spans}.")
            else:
                lines.append("- Silences of 1 second or longer: none found.")
        quality = artifacts.get("quality") if isinstance(artifacts.get("quality"), dict) else {}
        for metric in quality.get("metrics") or []:
            if isinstance(metric, dict) and metric.get("id") == "exposure" and metric.get("detail"):
                lines.append(f"- Exposure: {metric['detail']}.")
        audio = artifacts.get("audio") if isinstance(artifacts.get("audio"), dict) else {}
        lufs = audio.get("lufs_integrated")
        if isinstance(lufs, (int, float)):
            lines.append(f"- Integrated loudness: {lufs:.1f} LUFS.")
        voice_music = audio.get("voice_music") if isinstance(audio.get("voice_music"), dict) else {}
        if voice_music.get("measured"):
            if not voice_music.get("voice_present"):
                lines.append("- Voice: none detected in the audio.")
            elif isinstance(voice_music.get("voice_minus_music_db"), (int, float)):
                gap = float(voice_music["voice_minus_music_db"])
                lines.append(
                    f"- Voice vs music (measured): the voice is {abs(gap):.1f} dB "
                    f"{'above' if gap >= 0 else 'below'} the music."
                )
        return "\n".join(lines)

    def _ai_suggestions_bucket(self, artifacts: dict[str, Any]) -> dict[str, Any]:
        """The report's AI-suggestion section. Never part of the measured issues."""
        bucket = artifacts.get("ai_suggestions")
        if not isinstance(bucket, dict):
            bucket = {"items": [], "status": "ok", "reasons": [], "note": None, "dropped": {}}
            artifacts["ai_suggestions"] = bucket
        if not isinstance(bucket.get("items"), list):
            bucket["items"] = []
        if not isinstance(bucket.get("reasons"), list):
            bucket["reasons"] = []
        if not isinstance(bucket.get("dropped"), dict):
            bucket["dropped"] = {}
        return bucket

    def _record_ai_suggestions(
        self, artifacts: dict[str, Any], agent: str, findings: Any,
    ) -> None:
        if not _ai_findings_enabled(artifacts):
            return
        bucket = self._ai_suggestions_bucket(artifacts)
        model = resolve_model("vision" if agent in ("visual", "brand") else None)
        suggestions, dropped = build_ai_suggestions_with_drops(
            findings, agent=agent, model=model,
        )
        bucket["items"].extend(suggestions)
        if dropped:
            reviewer_totals = bucket["dropped"].setdefault(agent, {})
            for reason, count in dropped.items():
                reviewer_totals[reason] = reviewer_totals.get(reason, 0) + count
        logger.info(
            "AI finder %s: kept %d, dropped %s",
            agent, len(suggestions), dict(sorted(dropped.items())),
        )

    def _note_ai_review(self, artifacts: dict[str, Any], reason: str) -> None:
        if not _ai_findings_enabled(artifacts):
            return
        bucket = self._ai_suggestions_bucket(artifacts)
        reason = str(reason or "unknown")
        if reason not in bucket["reasons"]:
            bucket["reasons"].append(reason)

    def _ai_finder_spend(self, job_id: str) -> float:
        return round(sum(
            record.estimated_cost_usd
            for record in self.cost_router.records
            if record.job_id == job_id and record.stage in AI_FINDER_STAGES
        ), 6)

    def _ai_finder_gate(self, ctx: JobContext, stage: str) -> tuple[bool, str | None]:
        cap = ai_finders_max_cost_usd()
        spent = self._ai_finder_spend(ctx.job_id)
        if spent >= cap:
            logger.info(
                "AI finder %s skipped: finder spend $%.6f reached the $%.2f per-job cap",
                stage, spent, cap,
            )
            return False, "cost cap reached"
        return True, None

    @staticmethod
    def _ai_finder_failure_reason(exc: BaseException) -> str:
        status = http_status(exc)
        if status in (429, 402):
            return "quota"
        if status in (408, 504):
            return "timeout"
        if _is_ai_finder_timeout_exception(exc):
            return "timeout"
        text = f"{type(exc).__name__}: {exc}".lower()
        if _AI_FINDER_QUOTA_PATTERN.search(text):
            return "quota"
        if _AI_FINDER_TIMEOUT_PATTERN.search(text):
            return "timeout"
        return type(exc).__name__

    @staticmethod
    def _run_ai_finder(audit: Any, stage: str, call):
        """Time one finder and keep its audit row separate from the enclosing stage."""
        started = time.perf_counter()
        previous = getattr(audit, "current", None) if audit is not None else None
        if audit is not None:
            audit.start(stage)
        success = False
        try:
            result = call()
            success = True
            return result
        finally:
            if audit is not None:
                audit.finish(stage, time.perf_counter() - started, success)
                audit.current = previous

    def _finalize_ai_suggestions(
        self, artifacts: dict[str, Any], video_path: str | None = None,
    ) -> None:
        bucket = artifacts.get("ai_suggestions")
        if not isinstance(bucket, dict):
            return
        items = bucket.get("items") if isinstance(bucket.get("items"), list) else []
        reasons = bucket.get("reasons") if isinstance(bucket.get("reasons"), list) else []
        dropped = bucket.get("dropped")
        if not isinstance(dropped, dict):
            dropped = {}
            bucket["dropped"] = dropped
        # Same defect from several reviewers: keep the first in visual, brand,
        # audio order and record the merge away for the audit. This runs after
        # the per-reviewer cap and before the report is stored.
        if video_path and Path(video_path).exists():
            # An AI claim the video's own measurements rule out is not shown.
            items = verify_suggestions_against_measurements(
                items, dropped,
                brightness_probe=lambda start, end: measure_peak_brightness(video_path, start, end or start + 1.0),
                silence_probe=lambda: measure_silences(video_path),
                duration_sec=_job_duration_sec(artifacts),
            )
        bucket["items"] = dedupe_ai_suggestions(items, dropped)
        if not reasons:
            status, note = "ok", None
        elif bucket["items"]:
            status, note = "partial", "AI review did not run in full (" + "; ".join(reasons) + ")"
        else:
            status, note = "did_not_run", "AI review did not run (" + "; ".join(reasons) + ")"
        bucket["status"] = status
        bucket["note"] = note

    def _process_job_inner(
        self,
        ctx: JobContext,
        audit: "_StageAudit | None" = None,
    ) -> dict[str, Any]:
        logger.info("Orchestrating job %s for video %s", ctx.job_id, ctx.video_path)
        job_artifacts: dict[str, Any] = {"warnings": []}
        # P5 STEP 1 / V1: resolve the AI-finders state exactly once and pin it on
        # the context and the report. The three gates below read only this value.
        _pin_ai_findings(ctx, job_artifacts)
        timings: dict[str, float] = {}
        job_started = time.perf_counter()
        started_at = datetime.now(timezone.utc).isoformat()
        if audit is None:
            audit = _StageAudit()

        def run(name: str, func, *args: Any) -> Any:
            audit.start(name)
            result = StageRunner.run_stage(name, func, *args)
            timings[name] = result.duration_sec
            audit.finish(name, result.duration_sec, result.success)
            logger.info("Stage timing: stage=%s seconds=%.2f", name, result.duration_sec)
            return result

        # OpenCV runs in the background while the upload and Gemini stages run.
        ctx.motion_task = MotionAnalysisTask(ctx.video_path).start()
        # P3.4: the deterministic quality pass runs beside it (no AI, no findings).
        ctx.quality_task = QualityAnalysisTask(ctx.video_path).start()
        # P5 TEXT Part 2: the on-screen text sensor reads stills beside the other
        # stages; it is joined right before the qc_checks stage. No file, no
        # sensor: nothing is read and nothing is claimed.
        ctx.ocr_task = (
            _OcrStageTask(ctx.video_path, audit).start()
            if Path(ctx.video_path).exists()
            else None
        )

        ctx.report_progress("preprocessing", 15)
        prep_res = run("preprocessing", self._run_preprocessing, ctx)
        if not prep_res.success:
            return {"status": "failed", "stage": "preprocessing", "error": prep_res.error_message}
        job_artifacts["preprocessor"] = prep_res.output

        ctx.presenter_task = (
            _PresenterStageTask(
                ctx.video_path,
                video_id=ctx.video_id,
                job_id=ctx.job_id,
                db=ctx.db_client,
            ).start()
            if Path(ctx.video_path).exists() and presenter_enabled()
            else None
        )

        ctx.report_progress("speech_music", 30)
        audio_res = run("speech_music", self._run_speech_and_music, ctx, job_artifacts)
        if not audio_res.success:
            return {"status": "failed", "stage": "speech_music", "error": audio_res.error_message}
        job_artifacts["audio"] = audio_res.output
        for warning in (audio_res.output or {}).get("warnings") or []:
            job_artifacts.setdefault("warnings", []).append({
                "agent": "transcribe",
                "stage": "speech_music",
                "warning_type": str(warning),
                "message": f"Transcription warning: {warning}",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })

        ctx.report_progress("classification", 45)
        self._prepare_video(ctx, job_artifacts)
        class_res = run("classification", self._run_classification, ctx, job_artifacts)
        if not class_res.success:
            job_artifacts.setdefault("warnings", []).append({
                "agent": "classifier",
                "stage": "classification",
                "warning_type": "stage_failure",
                "message": "Classification stage execution failed.",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })
            job_artifacts["classification"] = {
                "content_type": "product",
                "confidence": 0.0,
                "reasoning": "Classification stage failed — using default",
                "needs_manual_review": True
            }
        else:
            job_artifacts["classification"] = class_res.output

        ctx.report_progress("vision_events", 65)
        vision_res = run("vision_events", self._run_multimodal_vision, ctx, job_artifacts, audit)
        if not vision_res.success:
            return {"status": "failed", "stage": "vision_events", "error": vision_res.error_message}
        job_artifacts["events"] = vision_res.output

        # P3.4 + P5 Part 1 STEP 0a: join the deterministic quality thread ONCE and
        # BEFORE the judge, so the QC checks reuse its measurements. The seconds
        # are accounted once, in the "quality" audit row right below.
        quality_task = ctx.quality_task
        quality_seconds = 0.0
        quality_result: dict[str, Any] | None = None
        if quality_task is not None:
            quality_task.join()
            quality_seconds = float(getattr(quality_task, "seconds", 0.0) or 0.0)
            quality_result = getattr(quality_task, "result", None)
        if quality_result:
            job_artifacts["quality"] = quality_result
        else:
            job_artifacts.setdefault("warnings", []).append({
                "agent": "video_quality",
                "stage": "quality",
                "warning_type": "quality_unavailable",
                "message": (
                    "Technical quality was not measured"
                    + (f": {getattr(quality_task, 'error', None)}" if getattr(quality_task, "error", None) else ".")
                ),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })
        # A8: the stage is deterministic, so it has seconds but no model and no prompt.
        audit.start("quality")
        audit.finish("quality", quality_seconds, quality_result is not None)

        presenter_task = ctx.presenter_task
        if presenter_task is not None:
            join_timeout = presenter_join_timeout_sec()
            presenter_task.join(join_timeout)
            if getattr(presenter_task, "timed_out", False):
                # Stuck thread: drop whatever it may still produce and let the job finish.
                presenter_task.error = f"timed out after {join_timeout}s"
                presenter_task.result = None
                logger.warning(
                    "Job %s: presenter tracking still running after %ss; continuing without it",
                    ctx.job_id,
                    join_timeout,
                )
            presenter_result = getattr(presenter_task, "result", None) or {}
            if not presenter_result and getattr(presenter_task, "error", None):
                presenter_result = {
                    "status": "failed",
                    "presenters": [],
                    "sampled_frames": 0,
                    "faces_detected": 0,
                    "seconds": round(float(getattr(presenter_task, "seconds", 0.0) or 0.0), 3),
                    "warning": {
                        "agent": "presenter",
                        "stage": "presenter",
                        "warning_type": "presenter_failure",
                        "message": f"Presenter tracking could not run: {presenter_task.error}",
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    },
                }
            if isinstance(presenter_result.get("warning"), dict):
                job_artifacts.setdefault("warnings", []).append(presenter_result["warning"])
            if ctx.recheck_base:
                # The earlier version is the same video with the same presenter, so
                # "change the presenter" would be wrong advice. The counts stay.
                for person in presenter_result.get("presenters") or []:
                    person["message"] = person["detail"] = None
            job_artifacts["presenters"] = presenter_result
            presenters_list = presenter_result.get("presenters") or []
            matched_count = sum(
                1 for p in presenters_list if isinstance(p, dict) and p.get("matched")
            )
            logger.info(
                "Job %s: presenter tracking status=%s frames=%d faces=%d people=%d matched=%d seconds=%.2f",
                ctx.job_id,
                presenter_result.get("status"),
                int(presenter_result.get("sampled_frames") or 0),
                int(presenter_result.get("faces_detected") or 0),
                len(presenters_list),
                matched_count,
                float(presenter_result.get("seconds") or getattr(presenter_task, "seconds", 0.0) or 0.0),
            )

        # P5 TEXT Part 2 STEP 1: join the OCR sensor and hand its facts to the
        # checks. It never creates an issue and a failure only warns
        # (ocr_failure / ocr_invalid_shape): the text checks are skipped, the job
        # continues.
        ocr_task = ctx.ocr_task
        ocr_result: dict[str, Any] = {}
        if ocr_task is not None:
            ocr_task.join()
            ocr_result = getattr(ocr_task, "result", None) or {}
            if not ocr_result and getattr(ocr_task, "error", None):
                ocr_result = {"status": "unavailable", "warnings": [{
                    "agent": "ocr",
                    "stage": "qc_checks",
                    "warning_type": OCR_FAILURE_WARNING,
                    "message": f"The on-screen text sensor did not finish: {ocr_task.error}",
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                }]}
            for warning in ocr_result.get("warnings") or []:
                job_artifacts.setdefault("warnings", []).append(warning)
            ocr_seconds = float(getattr(ocr_task, "seconds", 0.0) or 0.0)
            ocr_status = str(ocr_result.get("status") or "")
            audit.start("ocr")
            si_proof = ocr_result.get("sinhala_proofread")
            if isinstance(si_proof, dict):
                recheck_started = time.perf_counter()
                si_proof = recheck_captions(
                    ctx.video_path,
                    ocr_result,
                    si_proof,
                    str((job_artifacts.get("audio") or {}).get("transcript") or ""),
                    remaining_sec=_job_seconds_left(ctx.started_perf),
                )
                ocr_seconds += time.perf_counter() - recheck_started
                ocr_result["sinhala_proofread"] = si_proof
                job_artifacts["sinhala_proofread"] = si_proof
                for extra in (
                    si_proof.get("warning"), *(si_proof.get("notes") or []), limit_note(si_proof),
                ):
                    if isinstance(extra, dict):
                        job_artifacts.setdefault("warnings", []).append(extra)
            audit.finish(
                "ocr",
                ocr_seconds,
                ocr_status in ("measured", "degraded"),
                degraded=(ocr_status == "degraded"),
            )
            failed_ts = [
                round(float(item["timestamp_sec"]), 1)
                for item in (ocr_result.get("frames_failed") or [])
                if isinstance(item, dict) and item.get("timestamp_sec") is not None
            ]
            logger.info(
                "Job %s: on-screen text status=%s frames=%d texts=%d omitted=%d blank=%d confirmed_empty=%d failed_ts=%s seconds=%.1f cost_usd=%s",
                ctx.job_id,
                ocr_result.get("status"),
                len(ocr_result.get("frames") or []),
                len(ocr_result.get("texts") or []),
                int(ocr_result.get("frames_omitted") or 0),
                int(ocr_result.get("frames_blank") or 0),
                int(ocr_result.get("frames_confirmed_empty") or 0),
                failed_ts,
                ocr_seconds,
                ocr_result.get("cost_usd"),
            )
        job_artifacts["ocr"] = ocr_result

        # P5 Part 1 STEP 0: the deterministic checks run BEFORE the judge and go
        # through the issue gate, so the verdict and the counts include them.
        # A check that cannot run only adds "qc_check_unavailable"; the job stands.
        #
        # RUN 11 / F-02: a whole-STAGE failure is different. It used to be replaced
        # by an empty issue set with no warning, so a report whose deterministic
        # checks never ran still read "Passed". The *_failure type is what forces
        # the job to "degraded" below; individual "qc_check_unavailable" warnings
        # keep their existing non-degrading behaviour.
        ctx.report_progress("qc_checks", 70)
        checks_res = run("qc_checks", self._run_qc_checks, ctx, job_artifacts)
        job_artifacts["issues"] = checks_res.output if checks_res.success else {
            "items": [],
            "check_count": 0,
            "candidate_count": 0,
            "dropped_count": 0,
            "checks": {},
            "seconds": 0.0,
        }
        if not checks_res.success:
            job_artifacts.setdefault("warnings", []).append({
                "agent": "qc_checks",
                "stage": "qc_checks",
                "warning_type": "qc_checks_failure",
                "message": _stage_failure_message(
                    "The deterministic video checks did not finish",
                    checks_res.error_message,
                ),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })

        ctx.report_progress("qc_judge", 75)
        judge_res = run("qc_judge", self._run_qc_judge, ctx, job_artifacts, audit)
        if not judge_res.success:
            return {"status": "failed", "stage": "qc_judge", "error": judge_res.error_message}
        job_artifacts["findings"] = judge_res.output
        # RUN 4 / Step 5: keep the real per-check state at the top level too, so the
        # saved report (and the PDF built from it) can count unavailable checks
        # without re-deriving them from stage statuses.
        if isinstance(judge_res.output, dict) and isinstance(judge_res.output.get("checks"), dict):
            job_artifacts["checks"] = dict(judge_res.output["checks"])

        if ctx.recheck_base:
            # Information only: runs after the judge and changes no issue or count.
            job_artifacts["recheck"] = compare_versions(
                ctx.recheck_base, job_artifacts, ctx.video_path,
                remaining_sec=_job_seconds_left(ctx.started_perf),
            )
            warning = unavailable_warning(job_artifacts["recheck"])
            if warning:
                job_artifacts.setdefault("warnings", []).append(warning)

        findings = job_artifacts["findings"].get("items", [])
        must_fix_count = sum(1 for f in findings if f.get("severity") == "MUST_FIX")
        prediction_unlocked = (must_fix_count == 0)

        ctx.report_progress("intelligence", 85)
        intel_res = run("intelligence", self._run_intelligence_layer, ctx, job_artifacts)
        job_artifacts["intelligence"] = intel_res.output if intel_res.success else {}
        if not intel_res.success:
            # RUN 11 / F-02: intelligence was silently dropped to {} with no warning,
            # and it is not one of the five stages the UI/PDF treat as
            # review-invalidating, so a failure read as a clean report. The
            # *_failure type degrades the job without changing the verdict itself.
            job_artifacts.setdefault("warnings", []).append({
                "agent": "intelligence",
                "stage": "intelligence",
                "warning_type": "intelligence_failure",
                "message": _stage_failure_message(
                    "Competitive context could not be built",
                    intel_res.error_message,
                ),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })

        # P3.3 B2 (A4): one reconciled CTA verdict, recorded as METADATA ONLY.
        # P5 Part 1 cleanup: there is no severity guard any more. The verdict is
        # written for the report and the harness and never applied to an issue, so
        # the judge's verdict and counts, the report, the PDF and the history all
        # read the same approved issues the gate wrote.
        job_artifacts["cta_verdict"] = build_cta_verdict(job_artifacts)

        if prediction_unlocked:
            ctx.report_progress("prediction", 90)
            pred_res = run("prediction", self._run_prediction_engine, ctx, job_artifacts)
            job_artifacts["prediction"] = pred_res.output if pred_res.success else None
            if not pred_res.success:
                job_artifacts["predictions"] = None
            # RUN 11 / F-08: the stage raising is not "unlocked". It used to be
            # recorded as UNLOCKED with prediction=None, so the card looked
            # available while there was nothing behind it.
            job_artifacts["prediction_status"] = "UNLOCKED" if pred_res.success else "UNAVAILABLE"
        else:
            logger.info("Job %s: Prediction LOCKED due to %d MUST FIX findings", ctx.job_id, must_fix_count)
            job_artifacts["prediction"] = None
            job_artifacts["predictions"] = None
            job_artifacts["prediction_status"] = "LOCKED_MUST_FIX"

        # P3.4/P5: the deterministic quality thread was already joined and audited
        # before the qc_checks stage (see STEP 0a above); nothing waits here.

        # P3.2 STEP 3 (fail closed): any *_failure warning (or an explicitly
        # degrading warning) makes the report "degraded", never "completed".
        failed_stages = sorted({
            str(warning.get("stage") or "?")
            for warning in job_artifacts.get("warnings", [])
            if _is_degrading_warning(warning)
        })
        job_status = "degraded" if failed_stages else "completed"
        job_artifacts["job_status"] = job_status
        job_artifacts["failed_stages"] = failed_stages

        ctx.report_progress("reporting", 95)
        report_res = run("reporting", self._run_final_report, ctx, job_artifacts)
        if not report_res.success or not isinstance(report_res.output, dict):
            # RUN 11 / F-02: the reporting stage produces the report the worker
            # saves, so continuing with report=None would persist a job that has a
            # status but no content. Fail it explicitly.
            return {
                "status": "failed",
                "stage": "reporting",
                "error": report_res.error_message or "The report builder returned no report",
            }
        job_artifacts["report"] = report_res.output

        # P3.3 B2 (A8): the audit trail is saved with the report - per stage model,
        # prompt version, seconds and status, plus the job start/finish and the hash.
        audit_trail = audit.to_dict(
            warnings=job_artifacts.get("warnings", []),
            started_at=started_at,
            finished_at=datetime.now(timezone.utc).isoformat(),
        )
        job_artifacts["audit"] = audit_trail
        if isinstance(job_artifacts.get("report"), dict):
            job_artifacts["report"]["audit"] = audit_trail

        motion = ctx.motion_task
        total_seconds = time.perf_counter() - job_started
        logger.info(
            "Job %s timings: total=%.1fs opencv=%.1fs opencv_cpu=%.1fs quality=%.1fs"
            " stage_seconds=%s status=%s",
            ctx.job_id,
            total_seconds,
            motion.seconds if motion else 0.0,
            getattr(motion, "cpu_seconds", 0.0) if motion else 0.0,
            quality_seconds,
            {name: round(value, 1) for name, value in timings.items()},
            job_status,
        )
        logger.info("Job %s finished with status %s", ctx.job_id, job_status)
        return {"status": job_status, "artifacts": job_artifacts}

    def _prepare_video(self, ctx: JobContext, artifacts: dict[str, Any]) -> None:
        """Upload the whole video once per job; fall back to keyframes on failure.

        The upload happens before the first vision stage so every Gemini review
        (classification, events, visual, brand, narrative) sees the whole video.
        """
        upload_started = time.perf_counter()
        try:
            ctx.video_ref = upload_video(ctx.video_path)
            logger.info("Uploaded video to the Gemini Files API for job %s", ctx.job_id)
        except Exception as exc:
            ctx.video_ref = None
            logger.warning(
                "Whole-video upload failed (%s%s); using keyframes only: %s",
                type(exc).__name__,
                f", http_status={http_status(exc)}" if http_status(exc) is not None else "",
                exc,
            )
            artifacts.setdefault("warnings", []).append({
                "agent": "vision",
                "stage": "video_upload",
                "warning_type": "degraded_snapshots_only",
                "message": "Whole-video upload failed; the review used keyframes only.",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })
        finally:
            # P3.3 A4 instrumentation: upload seconds are outside the stage
            # timings, so the harness needs them to account for the job total.
            logger.info("Files API upload: seconds=%.2f", time.perf_counter() - upload_started)

    def _run_preprocessing(self, ctx: JobContext) -> dict[str, Any]:
        keyframes = []
        try:
            keyframes = extract_keyframes(ctx.video_path)
        except Exception as e:
            logger.warning("Keyframe extraction skipped or failed: %s", e)

        duration_sec = None
        try:
            duration_sec = get_video_duration(ctx.video_path)
        except Exception as e:
            logger.warning("Video duration probe failed: %s", e)

        # OpenCV motion runs in MotionAnalysisTask (started before this stage);
        # the vision_events stage joins it and fills camera/focus intervals.
        return {
            "status": "ok",
            "keyframes": keyframes,
            "camera_intervals": [],
            "focus_intervals": [],
            "frames_extracted": len(keyframes) > 0,
            "duration_sec": duration_sec,
        }

    def _run_speech_and_music(self, ctx: JobContext, artifacts: dict[str, Any]) -> dict[str, Any]:
        video_p = Path(ctx.video_path)
        audio_path = str(video_p.parent / f"{video_p.stem}_full_audio.wav")

        def note(agent: str, warning_type: str, message: str) -> None:
            """RUN 15 / F2-05: record a failure the stage survives.

            These three sub-steps used to fail silently (a log line only), so a report
            could hold an empty transcript and no loudness numbers with nothing in the
            warnings list to say so. The type names end in ``_failed``/``_unavailable``
            on purpose: they are NOT ``*_failure``, so ``_is_degrading_warning`` treats
            them as non-degrading and the verdict, must-fix count and stage status are
            unchanged. Audio is supplementary evidence; losing it never turns a report
            into "Incomplete review", but a reader must be able to see that it is
            unknown rather than "none".
            """
            artifacts.setdefault("warnings", []).append({
                "agent": agent,
                "stage": "speech_music",
                "warning_type": warning_type,
                "message": message,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })

        try:
            if not Path(audio_path).exists():
                extract_full_audio(ctx.video_path, audio_path)
        except Exception as e:
            logger.warning("Audio extraction failed: %s", e)
            note(
                "audio",
                "audio_extraction_failed",
                f"The audio track could not be extracted ({e}); speech and loudness are "
                "unknown for this video, not absent.",
            )

        music_res = None
        try:
            orchestrator = MusicOrchestrator()
            music_res = orchestrator.process_video_music(ctx.video_path)
        except Exception as e:
            logger.warning("Music pipeline skipped or failed: %s", e)

        if music_res is not None and getattr(music_res, "status", None) == "detector_degraded":
            artifacts.setdefault("warnings", []).append({
                "agent": "music",
                "stage": "speech_music",
                "warning_type": "detector_degraded",
                "message": "Music detection could not run (YAMNet/TensorFlow unavailable); music status is unknown, not 'no music'.",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })

        transcript_data = {"text": "", "segments": []}
        try:
            from preprocessor.transcribe import transcribe
            if Path(audio_path).exists():
                transcript_data = transcribe(audio_path)
        except TranscriptionUnavailable:
            artifacts.setdefault("warnings", []).append({
                "agent": "transcribe",
                "stage": "speech_music",
                "warning_type": "transcription_skipped_provider_unsupported",
                "message": AUDIO_UNSUPPORTED_MESSAGE,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })
            logger.warning("Transcription skipped: test provider does not accept audio")
        except Exception as e:
            logger.warning("Transcription skipped or failed: %s", e)
            note(
                "transcribe",
                "transcription_failed",
                f"The transcript could not be produced ({e}); speech content is unknown "
                "for this video, not empty.",
            )

        loudness_data = {}
        try:
            loudness_data = analyze_loudness(ctx.video_path)
        except Exception as e:
            logger.warning("Audio loudness analysis skipped or failed: %s", e)
            note(
                "audio",
                "loudness_unavailable",
                f"Loudness could not be measured ({e}); the audio levels are unknown for "
                "this video, not silent.",
            )

        voice_music_data: dict[str, Any] = {}
        try:
            voice_music_data = measure_voice_music(ctx.video_path)
        except Exception as e:  # noqa: BLE001 - an optional measurement must never fail the job
            logger.warning("Voice/music measurement failed: %s", e)
            voice_music_data = {"measured": False, "reason": "error", "method": "demucs_htdemucs"}
        if not voice_music_data.get("measured") and voice_music_data.get("reason") not in (None, "disabled"):
            note(
                "audio",
                "voice_music_unavailable",
                f"Voice vs music was not measured ({voice_music_data.get('reason')}); "
                "the level of the voice against the music is unknown for this video.",
            )

        return {
            "status": "ok",
            "music": _safe_asdict(music_res) if music_res else {},
            "transcript": transcript_data.get("text", ""),
            "segments": transcript_data.get("segments", []),
            "transcript_model": transcript_data.get("model"),
            "transcript_language": transcript_data.get("language"),
            "warnings": transcript_data.get("warnings", []),
            "loudness": loudness_data,
            # Voice vs music, measured from separated audio. {"measured": False, "reason": ...}
            # when it is off, not installed or failed; the UI then shows nothing invented.
            "voice_music": voice_music_data,
            # EBU R128 (preprocessor.audio_loudness.measure_loudness). None means
            # "not measured"; the UI must never show a made-up number.
            "lufs_integrated": loudness_data.get("lufs_integrated"),
            "lra": loudness_data.get("lra"),
            "true_peak_dbtp": loudness_data.get("true_peak_dbtp"),
            "lufs_measured": loudness_data.get("lufs_measured", False),
            "lufs_reason": loudness_data.get("lufs_reason"),
            "music_status": getattr(music_res, "status", "no_music_detected") if music_res else "no_music_detected"
        }

    def _run_classification(self, ctx: JobContext, artifacts: dict[str, Any]) -> dict[str, Any]:
        keyframes = artifacts.get("preprocessor", {}).get("keyframes", [])
        transcript = artifacts.get("audio", {}).get("transcript", "")
        video = video_part(ctx.video_ref) if ctx.video_ref is not None else None

        try:
            result = classify(keyframes, transcript, video=video)
            _record_agent_warnings(
                artifacts, "classifier", "classification", result.get("warnings"),
                "The classifier response had an unusable shape; the default 'product' was used.",
            )
            logger.info(
                "Job %s classified as '%s' (confidence: %s)",
                ctx.job_id,
                result.get("content_type"),
                "unknown" if result.get("confidence") is None else f"{result['confidence']:.2f}",
            )
            return result
        except Exception as e:
            status = http_status(e)
            logger.warning(
                "Classification failed (%s%s), defaulting to 'product'",
                type(e).__name__,
                f", http_status={status}" if status is not None else "",
            )
            artifacts.setdefault("warnings", []).append({
                "agent": "classifier",
                "stage": "classification",
                "warning_type": "agent_failure",
                "message": "Classification failed, defaulted to product.",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })
            return {
                "content_type": "product",
                "confidence": 0.0,
                "reasoning": "Classification unavailable — defaulted to product",
                "needs_manual_review": True,
            }

    def _run_multimodal_vision(self, ctx: JobContext, artifacts: dict[str, Any], audit: Any = None) -> dict[str, Any]:
        keyframes = artifacts.get("preprocessor", {}).get("keyframes", [])
        duration_sec = artifacts.get("preprocessor", {}).get("duration_sec") or 0.0
        video = video_part(ctx.video_ref) if ctx.video_ref is not None else None

        # Wait for the background OpenCV run (it overlapped the upload + Gemini).
        motion = ctx.motion_task.join() if ctx.motion_task is not None else None
        opencv_intervals = motion.camera_intervals if motion is not None else []
        preprocessor = artifacts.setdefault("preprocessor", {})
        preprocessor["camera_intervals"] = [_safe_asdict(i) for i in opencv_intervals]
        preprocessor["focus_intervals"] = [
            _safe_asdict(i) for i in (motion.focus_intervals if motion is not None else [])
        ]
        if motion is not None and motion.error:
            artifacts.setdefault("warnings", []).append({
                "agent": "opencv_motion",
                "stage": "vision_events",
                "warning_type": "opencv_motion_failure",
                "message": f"OpenCV motion analysis failed ({motion.error}); only Gemini events are reported.",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })

        findings: list[dict[str, Any]] = []
        gemini_events: list[Any] = []
        parsed_events: dict[str, Any] = {"events": [], "detected_effects": []}
        # RUN 5b / Step 4b: a failed events call must mark the stage unavailable with
        # the REAL error. There is no fallback to another model by design, so the
        # operator has to see why the stage produced nothing.
        events_models = resolve_model("events")
        events_failure: str | None = None

        if video is not None:
            try:
                events_res = extract_video_events(
                    video=video,
                    duration_sec=duration_sec,
                    opencv_intervals=opencv_intervals,
                )
                gemini_events = events_res.get("events", [])
                for warning in events_res.get("warnings", []) or []:
                    artifacts.setdefault("warnings", []).append({
                        "agent": "video_events",
                        "stage": "vision_events",
                        "warning_type": "video_event_dropped",
                        "message": str(warning),
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    })
            except Exception as e:
                # No automatic fallback to another model exists, so this is terminal
                # for the stage: name the model, the error and the endpoint.
                events_failure = (
                    f"{type(e).__name__}: {e} "
                    f"(provider=Gemini endpoint={GEMINI_ENDPOINT} model={events_models})"
                )
                logger.warning(
                    "Whole-video camera/transition pass failed: %s", events_failure,
                )
                artifacts.setdefault("warnings", []).append({
                    "agent": "video_events",
                    "stage": "vision_events",
                    "warning_type": "video_events_failure",
                    "message": (
                        f"The camera/transition pass could not run ({events_failure}); "
                        "only OpenCV camera motion is reported."
                    ),
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                })

        merge_warnings: list[str] = []
        video_events = merge_video_events(opencv_intervals, gemini_events, merge_warnings)
        for warning in merge_warnings:
            artifacts.setdefault("warnings", []).append({
                "agent": "video_events",
                "stage": "vision_events",
                # P3.3 B1: say which side was dropped (OpenCV interval or Gemini event).
                "warning_type": (
                    "gemini_event_dropped"
                    if str(warning).startswith("gemini")
                    else "opencv_event_dropped"
                ),
                "message": str(warning),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })

        try:
            if not _ai_findings_enabled(artifacts):
                # P5 STEP 1: the visual-review agent is not called at all. The
                # whole-video camera events above still run and are reported.
                logger.info("AI finders off: the visual review agent was not called")
                if audit is not None:
                    audit.skip("visual_review", "AI finders are off")
            elif keyframes or video is not None:
                self._ai_suggestions_bucket(artifacts)
                allowed, skip_reason = self._ai_finder_gate(ctx, "visual_review")
                if not allowed:
                    self._note_ai_review(artifacts, skip_reason or "skipped")
                    if audit is not None:
                        audit.skip("visual_review", f"AI finder skipped: {skip_reason}")
                else:
                    from agents.visual import review_visual
                    content_type = artifacts.get("classification", {}).get("content_type", "product")
                    res = self._run_ai_finder(
                        audit,
                        "visual_review",
                        lambda: review_visual(
                            keyframes,
                            content_type=content_type,
                            video=video,
                            known_events=video_events,
                            measured_facts=self._measured_facts_text(ctx, artifacts),
                        ),
                    )
                    self._record_ai_suggestions(artifacts, "visual", res.get("findings", []))
                    for warning in res.get("warnings", []) or []:
                        artifacts.setdefault("warnings", []).append({
                            "agent": "visual",
                            "stage": "vision_events",
                            "warning_type": str(warning),
                            "message": "The visual review response had an unusable shape; no visual findings were used.",
                            "timestamp": datetime.now(timezone.utc).isoformat(),
                            "ai_finder": True,
                        })
                        self._note_ai_review(artifacts, "invalid response")
                    if video is None:
                        parsed_events = EventExtractor.parse_visual_response(res)
            else:
                self._ai_suggestions_bucket(artifacts)
                self._note_ai_review(artifacts, "no video frames")
                if audit is not None:
                    audit.skip("visual_review", "AI finder skipped: no video frames")
        except Exception as e:
            logger.warning(
                "Multimodal vision analysis skipped or failed (%s%s)",
                type(e).__name__,
                f", http_status={http_status(e)}" if http_status(e) is not None else "",
            )
            self._note_ai_review(artifacts, self._ai_finder_failure_reason(e))
            artifacts.setdefault("warnings", []).append({
                "agent": "visual",
                "stage": "vision_events",
                "warning_type": "agent_failure",
                "message": "Multimodal vision analysis skipped or failed.",
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "ai_finder": True,
            })

        self._finalize_ai_suggestions(artifacts, ctx.video_path)
        return {
            # Step 5: a degraded event pass is not "ok". Without the whole-video
            # upload the timeline only carries OpenCV intervals, so the section must
            # be able to say it was not fully analysed.
            # A failed events call means the stage could not measure, so it is
            # `unavailable`; passing it off as `ok` would hide a real failure.
            "status": (
                "unavailable" if events_failure
                else "degraded" if video is None
                else "ok"
            ),
            "model": events_models,
            "provider": "gemini",
            "endpoint": GEMINI_ENDPOINT,
            "error": events_failure,
            "findings": findings,
            "events": parsed_events.get("events", []),
            "detected_effects": parsed_events.get("detected_effects", []),
            "video_events": video_events,
            "video_events_degraded": video is None or bool(events_failure),
            "skip_reason": (
                events_failure if events_failure
                else "camera and transition events were read from keyframes only; "
                     "the whole-video pass did not run"
                if video is None else None
            ),
        }

    def _run_qc_checks(self, ctx: JobContext, artifacts: dict[str, Any]) -> dict[str, Any]:
        """P5 STEP 0/2: the deterministic checks, then the issue gate.

        Only the gate-approved issues may reach the judge, the report, the PDF and
        the history Must-Fix count. A check that could not measure adds
        ``qc_check_unavailable`` (never a ``*_failure``) and the job continues.
        """
        # W8: one resolved config governs both gatekeepers, so a per-job optional
        # check cannot be enabled here and then dropped by the gate.
        job_selected = getattr(ctx, "optional_checks", None)
        if job_selected is None:
            job_selected = (getattr(ctx, "options", None) or {}).get("optional_checks")
        qc_config = resolve_job_config(job_selected)
        result = run_qc_checks(
            ctx.video_path, artifacts, list(ctx.target_platforms or []), config=qc_config
        )
        for warning in result.get("warnings") or []:
            artifacts.setdefault("warnings", []).append(warning)
        # The snapshot is what a later re-validation must read, so history keeps
        # showing the issues this job actually produced.
        snapshot = optional_check_snapshot(qc_config)
        artifacts["optional_checks"] = snapshot
        gate = assemble_issues(result.get("candidates") or [], config=qc_config, stage="qc_checks")
        approved = gate["issues"]
        artifacts["issue_images"] = attach_issue_images(
            ctx.video_path, approved, remaining_sec=_job_seconds_left(ctx.started_perf),
        )
        logger.info(
            "Job %s: qc_checks candidates=%d approved=%d dropped=%d checks=%s",
            ctx.job_id,
            len(result.get("candidates") or []),
            len(approved),
            gate["dropped_count"],
            result.get("checks"),
        )
        return {
            "items": approved,
            "check_count": len(approved),
            "candidate_count": len(result.get("candidates") or []),
            "dropped_count": gate["dropped_count"],
            "checks": result.get("checks") or {},
            "own_watermark_skipped": result.get("own_watermark_skipped"),
            "seconds": result.get("seconds"),
        }

    def _run_qc_judge(self, ctx: JobContext, artifacts: dict[str, Any], audit: Any = None) -> dict[str, Any]:
        # P5 Part 1: the judge may see ONLY the gate-approved QC issues. The old
        # sources are still collected (nothing is deleted) but they never enter the
        # approved list, so nothing an agent, the intelligence layer or the
        # prediction engine says can become an issue.
        approved = [item for item in ((artifacts.get("issues") or {}).get("items") or [])
                    if isinstance(item, dict)]
        raw_findings = list(artifacts.get("events", {}).get("findings", []))
        audio_art = artifacts.get("audio", {})
        music_data = audio_art.get("music", {})
        if isinstance(music_data, dict) and music_data.get("is_commercial_claim_risk"):
            raw_findings.append({
                "title": "Unlicensed Commercial Music Claim Risk",
                "severity": "MUST_FIX",
                "category": "music",
                "description": "Music identified has active copyright claim restrictions for commercial ads.",
                "recommendation": "Replace track with pre-cleared commercial sound library."
            })

        transcript_dict = {
            "text": audio_art.get("transcript", ""),
            "segments": audio_art.get("segments", [])
        }
        loudness_dict = audio_art.get("loudness") or {}
        content_type = artifacts.get("classification", {}).get("content_type", "product")
        # P5 STEP 1: with QC_AI_FINDINGS=off (the default) the audio-review agent is
        # not called at all and produces nothing. Nothing else changes.
        if not _ai_findings_enabled(artifacts):
            logger.info("AI finders off: the audio review agent was not called")
            if audit is not None:
                audit.skip("audio_review", "AI finders are off")
        else:
            self._ai_suggestions_bucket(artifacts)
            allowed, skip_reason = self._ai_finder_gate(ctx, "audio_review")
            if not allowed:
                self._note_ai_review(artifacts, skip_reason or "skipped")
                if audit is not None:
                    audit.skip("audio_review", f"AI finder skipped: {skip_reason}")
            else:
                try:
                    audio_res = self._run_ai_finder(
                        audit,
                        "audio_review",
                        lambda: review_audio(
                            transcript_dict, loudness_dict, content_type=content_type,
                            measured_facts=self._measured_facts_text(ctx, artifacts),
                        ),
                    )
                    _record_agent_warnings(
                        artifacts, "audio", "qc_judge", audio_res.get("warnings"),
                        "The audio review response had an unusable shape; no audio findings were used.",
                        ai_finder=True,
                    )
                    if audio_res.get("warnings"):
                        self._note_ai_review(artifacts, "invalid response")
                    self._record_ai_suggestions(artifacts, "audio", audio_res.get("findings", []))
                    for finding in audio_res.get("findings", []):
                        finding.setdefault("category", "audio")
                        raw_findings.append(finding)
                except Exception as e:
                    # P3.3 A4 instrumentation: class + HTTP status only (never the body).
                    logger.warning(
                        "Audio QC review skipped or failed (%s%s)",
                        type(e).__name__,
                        f", http_status={http_status(e)}" if http_status(e) is not None else "",
                    )
                    self._note_ai_review(artifacts, self._ai_finder_failure_reason(e))
                    artifacts.setdefault("warnings", []).append({
                        "agent": "audio",
                        "stage": "qc_judge",
                        "warning_type": "agent_failure",
                        "message": "Audio QC review skipped or failed.",
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                        "ai_finder": True,
                    })

        keyframes = artifacts.get("preprocessor", {}).get("keyframes", [])
        transcript_text = audio_art.get("transcript", "")
        video = video_part(ctx.video_ref) if ctx.video_ref is not None else None
        rules = None
        try:
            rules = load_rules()
        except Exception as e:
            logger.warning("Rules loading failed: %s", e)
            artifacts.setdefault("warnings", []).append({
                "agent": "brand",
                "stage": "qc_judge",
                "warning_type": "rules_load_failure",
                "message": "Rules loading failed.",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })

        if rules is not None and not _ai_findings_enabled(artifacts):
            # P5 STEP 1: the brand agent is not called with QC_AI_FINDINGS=off.
            logger.info("AI finders off: the brand review agent was not called")
            if audit is not None:
                audit.skip("brand_review", "AI finders are off")
        elif rules is not None:
            self._ai_suggestions_bucket(artifacts)
            allowed, skip_reason = self._ai_finder_gate(ctx, "brand_review")
            if not allowed:
                self._note_ai_review(artifacts, skip_reason or "skipped")
                if audit is not None:
                    audit.skip("brand_review", f"AI finder skipped: {skip_reason}")
            else:
                try:
                    brand_res = self._run_ai_finder(
                        audit,
                        "brand_review",
                        lambda: review_brand(
                            keyframes, transcript_text, rules, video=video,
                            measured_facts=self._measured_facts_text(ctx, artifacts),
                        ),
                    )
                    _record_agent_warnings(
                        artifacts, "brand", "qc_judge", brand_res.get("warnings"),
                        "The brand review response had an unusable shape; no brand findings were used.",
                        ai_finder=True,
                    )
                    if brand_res.get("warnings"):
                        self._note_ai_review(artifacts, "invalid response")
                    self._record_ai_suggestions(artifacts, "brand", brand_res.get("findings", []))
                    for finding in brand_res.get("findings", []):
                        finding["category"] = "brand"
                        raw_findings.append(finding)
                except Exception as e:
                    logger.warning(
                        "Brand compliance review skipped or failed (%s%s)",
                        type(e).__name__,
                        f", http_status={http_status(e)}" if http_status(e) is not None else "",
                    )
                    self._note_ai_review(artifacts, self._ai_finder_failure_reason(e))
                    artifacts.setdefault("warnings", []).append({
                        "agent": "brand",
                        "stage": "qc_judge",
                        "warning_type": "agent_failure",
                        "message": "Brand compliance review skipped or failed.",
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                        "ai_finder": True,
                    })

        platform = ctx.target_platforms[0] if ctx.target_platforms else "instagram_reels"
        video_meta = {"id": ctx.video_id, "filename": Path(ctx.video_path).name}

        # P5 ISSUES fix (one trusted boundary): the judge's input is the issues the
        # first gate already approved. Nothing the agents returned is mixed into
        # that list, and there is no second gate call: the only place a type is
        # checked is the qc_checks boundary.
        if raw_findings:
            logger.info(
                "Job %s: %d AI finding(s) are not measured QC checks and were not judged",
                ctx.job_id, len(raw_findings),
            )
        qc_report = evaluate_qc_report(approved)
        # The report's issues are the approved ones, untouched: the judge decides
        # the verdict and the counts only and may never rewrite an issue.
        must_fix_count = int(qc_report.get("must_fix_count") or 0)
        qc_report.update({
            "video_id": ctx.video_id,
            "filename": video_meta["filename"],
            "platform": platform,
            "prediction_status": "LOCKED_MUST_FIX" if must_fix_count > 0 else "UNLOCKED",
            "prediction_message": (
                f"Resolve {must_fix_count} Must-Fix issue(s) to unlock prediction."
                if must_fix_count > 0
                else "All Must-Fix requirements passed. Prediction unlocked."
            ),
            "classification": artifacts.get("classification", {}),
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "findings": approved,
            "items": approved,
            "check_count": len(approved),
            # RUN 4 / Step 5: the real per-check state from the gate that ran, so
            # the UI can say how many checks did not run instead of counting stages.
            "checks": dict((artifacts.get("issues") or {}).get("checks") or {}),
        })
        self._attach_evidence_frames(ctx, qc_report["items"], artifacts)
        self._finalize_ai_suggestions(artifacts, ctx.video_path)
        return qc_report

    def _attach_evidence_frames(
        self,
        ctx: JobContext,
        findings: list[dict[str, Any]],
        artifacts: dict[str, Any] | None = None,
    ) -> None:
        """Attach a real extracted frame at each finding's timestamp (P3.2 step 8).

        P3.3 B1 (A1/A2):
        * a timestamp outside 0..duration is dropped (timestamp null, evidence_status
          "unknown") and a warning names the finding;
        * a finding with neither a frame id nor a transcript segment id is also
          "unknown" — evidence is never invented, in particular for absence findings
          such as a missing logo or CTA (there is nothing to photograph).

        A finding whose frame cannot be produced keeps whatever evidence it had;
        no fake path is ever attached.

        P5 Part 1 cleanup: a gate-approved QC issue is FINAL. Its evidence is the
        measurement the check made, so this step leaves it completely untouched —
        no frame is attached, no timestamp is nulled and no status is rewritten.
        The report, the PDF, the history and the Analyzer therefore show exactly
        what ``preprocessor/issue_gate`` approved.
        """
        preprocessor = (artifacts or {}).get("preprocessor") or {}
        duration = preprocessor.get("duration_sec")
        try:
            duration = float(duration) if duration is not None else None
        except (TypeError, ValueError):
            duration = None
        segments = [
            segment for segment in ((artifacts or {}).get("audio") or {}).get("segments") or []
            if isinstance(segment, dict)
        ]
        registry = registered_checks()

        for finding in findings:
            if isinstance(finding, dict) and drop_reason(finding, registry) is None:
                continue
            evidence = dict(finding.get("evidence") or {})
            # A measured value set that the gate did not approve is still a
            # measurement, not a frame: its status is never downgraded here.
            measured = str(evidence.get("status") or "").strip().lower() == "measured"
            start = finding.get("timestamp_start")
            if start is None:
                # Absence finding: no timestamp to show, so nothing is invented.
                if not measured:
                    evidence["status"] = "unknown"
                finding["evidence"] = evidence
                continue
            try:
                start = float(start)
            except (TypeError, ValueError):
                self._mark_evidence_unknown(finding, evidence, artifacts, "its timestamp is not a number")
                continue

            if duration is not None and not (0.0 <= start <= duration):
                self._mark_evidence_unknown(
                    finding, evidence, artifacts,
                    f"timestamp {start:.2f}s is outside 0..{duration:.2f}s",
                )
                continue

            covering = [
                segment for segment in segments if _segment_covers_timestamp(segment, start)
            ]
            try:
                frame_path = extract_frame_at(ctx.video_path, start)
            except Exception as exc:
                logger.warning("Evidence frame extraction failed at %.2fs: %s", start, exc)
                frame_path = None

            if frame_path is not None:
                evidence["frame"] = {"timestamp_sec": start, "path": frame_path}
                if not measured:
                    evidence["status"] = "frame"
                finding["evidence"] = evidence
                continue

            if covering:
                # The transcript segment is real evidence that covers this timestamp.
                evidence.setdefault("segments", covering)
                if not measured:
                    evidence["status"] = "segment"
                finding["evidence"] = evidence
                continue

            if _has_transcript_evidence(evidence):
                if not measured:
                    evidence["status"] = "segment"
                finding["evidence"] = evidence
                continue

            if measured:
                # A measured QC issue needs no frame: the number IS the evidence.
                finding["evidence"] = evidence
                continue

            self._mark_evidence_unknown(
                finding, evidence, artifacts,
                f"no evidence frame and no transcript segment at {start:.2f}s",
            )

    @staticmethod
    def _mark_evidence_unknown(
        finding: dict[str, Any],
        evidence: dict[str, Any],
        artifacts: dict[str, Any] | None,
        reason: str,
    ) -> None:
        """Null the timestamp, flag the evidence "unknown" and record a warning."""
        title = str(finding.get("title") or finding.get("id") or "finding")
        finding["timestamp_start"] = None
        finding["timestamp_end"] = None
        evidence.pop("frame", None)
        evidence["status"] = "unknown"
        finding["evidence"] = evidence
        if artifacts is None:
            return
        artifacts.setdefault("warnings", []).append({
            "agent": "evidence",
            "stage": "qc_judge",
            "warning_type": "evidence_unknown",
            "message": f"Finding {title!r}: {reason}; timestamp and evidence marked unknown.",
            "timestamp": datetime.now(timezone.utc).isoformat(),
        })

    def _run_intelligence_layer(self, ctx: JobContext, artifacts: dict[str, Any]) -> dict[str, Any]:
        try:
            sha256 = ""
            try:
                if Path(ctx.video_path).exists():
                    sha256 = SimilarityEngine.compute_sha256(ctx.video_path)
            except Exception as e:
                logger.warning("Hash computation skipped or failed: %s", e)

            keyframes = artifacts.get("preprocessor", {}).get("keyframes", [])
            transcript_text = artifacts.get("audio", {}).get("transcript", "")
            class_res = artifacts.get("classification", {})

            t0 = time.perf_counter()
            presenter_sig = PresenterRegistry.match_or_register_presenter(keyframes=keyframes, idempotency_key=ctx.video_id)
            logger.info("Intelligence sub-step presenter: %.2fs", time.perf_counter() - t0)

            t0 = time.perf_counter()
            video = video_part(ctx.video_ref) if ctx.video_ref is not None else None
            narrative = extract_narrative_features(keyframes=keyframes, transcript=transcript_text, video=video)
            _record_agent_warnings(
                artifacts, "narrative", "intelligence", narrative.get("warnings"),
                "The narrative extraction response had an unusable shape; no features were used.",
            )
            logger.info("Intelligence sub-step narrative extraction: %.2fs", time.perf_counter() - t0)

            content_type = class_res.get("content_type", "product")
            product_cat = class_res.get("product_category", "general")
            creative_fmt = class_res.get("creative_format", "ugc_review")

            candidate_features = {
                "content_type": content_type,
                "product_category": product_cat,
                "creative_format": creative_fmt,
                "hook_pattern": narrative.get("hook_pattern", "other"),
                "hook_summary": narrative.get("hook_summary", ""),
                "cta_type": narrative.get("cta_type", "none"),
                "cta_text": narrative.get("cta_text", ""),
                "topic": product_cat,
                "presenter_cluster_id": presenter_sig.cluster_id,
            }

            t0 = time.perf_counter()
            candidate_embedding = None
            try:
                semantic_text = f"{class_res.get('reasoning', '')} {transcript_text} {narrative.get('hook_summary', '')}".strip()
                if semantic_text:
                    candidate_embedding = call_gemini_embedding(semantic_text, output_dimensionality=768)
            except Exception as e:
                logger.warning("Embedding generation failed: %s", e)
            logger.info("Intelligence sub-step embedding: %.2fs", time.perf_counter() - t0)

            t0 = time.perf_counter()
            historical_posts = []
            historical_embeddings = {}
            try:
                from db.client import get_db
                db = get_db()
                cf_res = db.table("content_features").select("post_id, post_type, features, novelty_score, presenter_cluster_id, created_at").order("created_at", desc=True).limit(50).execute()
                for r in (cf_res.data or []):
                    historical_posts.append({
                        "id": str(r.get("post_id")),
                        "post_id": str(r.get("post_id")),
                        "post_type": r.get("post_type", "analyzed_video"),
                        "features": r.get("features", {}),
                        "presenter_cluster_id": r.get("presenter_cluster_id"),
                    })

                emb_res = db.table("content_embeddings").select("post_id, embedding").order("created_at", desc=True).limit(50).execute()
                for er in (emb_res.data or []):
                    pid = str(er.get("post_id"))
                    emb_val = er.get("embedding")
                    if emb_val:
                        if isinstance(emb_val, str):
                            try:
                                import json
                                emb_val = json.loads(emb_val)
                            except Exception:
                                pass
                        if isinstance(emb_val, list):
                            historical_embeddings[pid] = [float(x) for x in emb_val]
            except Exception as e:
                logger.warning("Failed to query historical intelligence from Supabase: %s", e)
            logger.info("Intelligence sub-step historical query: %.2fs", time.perf_counter() - t0)

            # A fixed version resembles its own earlier versions; that is not repetition.
            own_versions = set((ctx.recheck_base or {}).get("family_ids") or [])
            historical_posts = [p for p in historical_posts if p["post_id"] not in own_versions]

            t0 = time.perf_counter()
            novelty_result = SimilarityEngine.evaluate_novelty(
                candidate_features=candidate_features,
                candidate_embedding=candidate_embedding,
                historical_posts=historical_posts,
                historical_embeddings=historical_embeddings,
                sha256_hash=sha256,
                candidate_post_id=ctx.video_id,
                **({"exclude_post_ids": own_versions} if own_versions else {}),
            )
            logger.info("Intelligence sub-step novelty: %.2fs", time.perf_counter() - t0)

            presenter_cluster_uuid = None
            if presenter_sig and presenter_sig.cluster_id:
                try:
                    uuid.UUID(str(presenter_sig.cluster_id))
                    presenter_cluster_uuid = str(presenter_sig.cluster_id)
                except (ValueError, TypeError):
                    presenter_cluster_uuid = None

            t0 = time.perf_counter()
            try:
                from db.client import get_db
                db = get_db()
                feature_row = {
                    "post_id": str(ctx.video_id),
                    "post_type": "analyzed_video",
                    "content_sha256": sha256 or None,
                    "presenter_cluster_id": presenter_cluster_uuid,
                    "features": candidate_features,
                    "novelty_score": novelty_result.novelty_score,
                    "repetition_risk": novelty_result.repetition_risk,
                }
                existing_features = db.table("content_features").select("id").eq("post_id", str(ctx.video_id)).eq("post_type", "analyzed_video").limit(1).execute().data or []
                if existing_features:
                    db.table("content_features").update(feature_row).eq("id", existing_features[0]["id"]).execute()
                else:
                    db.table("content_features").insert(feature_row).execute()

                if candidate_embedding:
                    embedding_row = {
                        "post_id": str(ctx.video_id),
                        "post_type": "analyzed_video",
                        "embedding_type": "semantic_text",
                        "embedding": candidate_embedding,
                    }
                    existing_embedding = db.table("content_embeddings").select("id").eq("post_id", str(ctx.video_id)).eq("post_type", "analyzed_video").eq("embedding_type", "semantic_text").limit(1).execute().data or []
                    if existing_embedding:
                        db.table("content_embeddings").update(embedding_row).eq("id", existing_embedding[0]["id"]).execute()
                    else:
                        db.table("content_embeddings").insert(embedding_row).execute()
            except Exception as e:
                logger.warning("Failed to persist content intelligence to Supabase: %s", e)
            logger.info("Intelligence sub-step persist: %.2fs", time.perf_counter() - t0)

            return {
                "sha256": sha256,
                "novelty_score": novelty_result.novelty_score,
                "repetition_risk": novelty_result.repetition_risk,
                "novelty_result": novelty_result,
                "presenter_signature": presenter_sig,
                "presenter_cluster": presenter_sig.cluster_id,
                "is_new_presenter": presenter_sig.is_new_presenter,
                "confidence_spread_multiplier": presenter_sig.confidence_spread_multiplier,
                "narrative_features": narrative,
                "features": candidate_features,
            }
        except Exception:
            logger.exception("Intelligence stage failed for job %s", ctx.job_id)
            raise

    FORECAST_PLATFORMS: tuple[str, ...] = ("tiktok", "instagram", "facebook", "youtube")

    def _forecast_single_platform(
        self,
        *,
        ctx: JobContext,
        artifacts: dict[str, Any],
        platform: str,
        content_type: str,
        product_category: str,
        novelty_result: NoveltyScoreResult,
        presenter_sig: Any,
        db: Any,
    ) -> dict[str, Any]:
        norm_plat = normalize_platform(platform)

        timing_score = 1.0
        timing_note = ""
        t_fit = None
        try:
            t_fit = get_timing_fit(platform=norm_plat, content_type=content_type)
            pct = t_fit.get("percentile_vs_other_buckets")
            if pct is not None:
                timing_score = 0.9 + (float(pct) / 100.0) * 0.2
            timing_note = t_fit.get("note", "")
            # RUN 5 / Step 7: say WHICH instant was evaluated. get_timing_fit
            # defaults to "now", so a reader must know that (in Sri Lanka time)
            # rather than assume a proposed slot.
            evaluated = _sri_lanka_now_label()
            if timing_note:
                timing_note = f"{timing_note} (evaluates posting now, {evaluated})"
            else:
                timing_note = f"Evaluates posting now, {evaluated}: no measurable window yet."
        except Exception as e:
            logger.warning("Timing fit calculation failed for %s: %s", norm_plat, e)

        calibration_factor = 1.0
        try:
            calibration_factor = fetch_calibration_factor(
                platform=norm_plat,
                content_type=content_type,
                product_category=product_category,
                db=db,
            )
        except Exception as e:
            logger.warning("Calibration factor lookup failed for %s, using 1.0: %s", norm_plat, e)

        pools = fetch_comparable_pools(
            platform=norm_plat,
            content_type=content_type,
            product_category=product_category,
            db=db,
        )

        forecast = PerformancePredictor.predict_performance(
            platform=norm_plat,
            own_post_views=pools.own_post_views,
            competitor_post_views=pools.competitor_post_views,
            novelty_result=novelty_result,
            presenter_signature=presenter_sig,
            timing_score=timing_score,
            calibration_factor=calibration_factor,
            qc_passed=True,
            product_category=product_category,
        )

        if forecast.status == "insufficient_data":
            # prediction_runs.p25/p50/p75/confidence are NOT NULL. Keeping the
            # insufficient result in the report JSON avoids a migration and
            # leaves every stored prediction row untouched.
            return {
                "prediction_run_id": None,
                "platform": norm_plat,
                "status": "insufficient_data",
                "reason": forecast.reason,
                "p25": None,
                "p50": None,
                "p75": None,
                "confidence": None,
                "confidence_range_width": None,
                "benchmark_own": forecast.benchmark_own,
                "benchmark_competitor": forecast.benchmark_competitor,
                "presenter_spread_multiplier": float(presenter_sig.confidence_spread_multiplier),
                "is_new_presenter": bool(presenter_sig.is_new_presenter),
                "novelty_risk": forecast.novelty_risk,
                "novelty_penalty_pct": 0.0,
                "presenter_cluster_id": forecast.presenter_cluster_id,
                "timing_score": timing_score,
                "calibration_factor": forecast.calibration_factor,
                "timing_note": timing_note,
                "narrative_summary": forecast.reason,
                "key_positive_signals": [],
                "key_negative_signals": [],
                "content_type": content_type,
                "product_category": product_category,
                "own_match_tier": pools.own_match_tier,
                "competitor_match_tier": pools.competitor_match_tier,
                "own_pool_size": len(pools.own_post_views),
                "competitor_pool_size": len(pools.competitor_post_views),
                "selected_pool": None,
                "selected_pool_size": max(len(pools.own_post_views), len(pools.competitor_post_views)),
                "min_sample": forecast.min_sample,
            }

        key_pos = list(forecast.key_positive_signals)
        key_neg = list(forecast.key_negative_signals)
        judge_findings = artifacts.get("findings", {}).get("items", [])

        own_median = percentile(pools.own_post_views, 50)
        own_sufficient = len(pools.own_post_views) >= forecast.min_sample
        own_summary = {
            "summary": (
                f"Based on {len(pools.own_post_views)} own posts ({pools.own_match_tier}), median {own_median:,} views"
                if own_sufficient
                else f"Own pool has {len(pools.own_post_views)} posts; needs {forecast.min_sample} for a real baseline."
            ),
            "sufficient": own_sufficient,
            "match_tier": pools.own_match_tier,
            "predicted_views_p25": forecast.p25_views,
            "predicted_views_p75": forecast.p75_views,
            "pool_size": len(pools.own_post_views),
        }

        comp_median = percentile(pools.competitor_post_views, 50)
        comp_sufficient = len(pools.competitor_post_views) >= forecast.min_sample
        competitor_summary = {
            "summary": (
                f"Based on {len(pools.competitor_post_views)} competitor posts ({pools.competitor_match_tier}), median {comp_median:,} views"
                if comp_sufficient
                else f"Competitor pool has {len(pools.competitor_post_views)} posts; needs {forecast.min_sample} for a real baseline."
            ),
            "sufficient": comp_sufficient,
            "match_tier": pools.competitor_match_tier,
            "predicted_views_p25": percentile(pools.competitor_post_views, 25),
            "predicted_views_p75": percentile(pools.competitor_post_views, 75),
            "top_post_views": max(pools.competitor_post_views) if pools.competitor_post_views else 0,
            "pool_size": len(pools.competitor_post_views),
        }
        timing_fit_dict = {"note": timing_note}

        try:
            narrative = generate_prediction_narrative(
                content_type=content_type,
                platform=norm_plat,
                own_summary=own_summary,
                competitor_summary=competitor_summary,
                timing_fit=timing_fit_dict,
                judge_findings=judge_findings,
                # Step 6: the structured forecast is the ONLY source of numbers.
                forecast={
                    "p25": forecast.p25_views,
                    "p50": forecast.p50_views,
                    "p75": forecast.p75_views,
                },
            )
        except Exception as e:
            logger.warning("Prediction narrative generation failed for %s, using scorer fallback: %s", norm_plat, e)
            narrative = forecast.narrative_summary

        if timing_note and timing_note not in narrative:
            narrative = f"{narrative} Timing fit: {timing_note}"

        candidate_run_id = str(uuid.uuid4())
        pred_run_id = None
        try:
            if db is not None:
                db.table("prediction_runs").insert({
                    "id": candidate_run_id,
                    "video_id": str(ctx.video_id),
                    "job_id": str(ctx.job_id) if ctx.job_id else None,
                    "platform": norm_plat,
                    "run_type": "automated_post_qc",
                    "status": "completed",
                    "p25_views": forecast.p25_views,
                    "p50_views": forecast.p50_views,
                    "p75_views": forecast.p75_views,
                    "calibration_factor": float(forecast.calibration_factor),
                    "content_type": content_type,
                    "product_category": product_category,
                    "timing_score": float(timing_score),
                    "confidence_score": forecast.confidence_score,
                    "confidence_range_width": forecast.confidence_range_width,
                    "benchmark_own": forecast.benchmark_own,
                    "benchmark_competitor": forecast.benchmark_competitor,
                    "presenter_spread_multiplier": float(presenter_sig.confidence_spread_multiplier),
                    "is_new_presenter": bool(presenter_sig.is_new_presenter),
                    "explanation_text": narrative,
                    "novelty_penalty_applied": bool(forecast.novelty_penalty_pct > 0.0),
                    "presenter_adjustment_applied": bool(presenter_sig.confidence_spread_multiplier != 1.0 or presenter_sig.is_new_presenter),
                }).execute()
                pred_run_id = candidate_run_id

                novelty_weight = -0.22 if forecast.novelty_risk == "HIGH" else (-0.10 if forecast.novelty_risk == "MODERATE" else 0.0)
                timing_weight = round(float(timing_score) - 1.0, 4)
                presenter_weight = round(1.0 - float(presenter_sig.confidence_spread_multiplier), 4)

                db.table("prediction_features").insert([
                    {
                        "id": str(uuid.uuid4()),
                        "prediction_run_id": pred_run_id,
                        "feature_name": "novelty_penalty",
                        "feature_value": float(forecast.novelty_penalty_pct),
                        "weight": novelty_weight,
                        "impact_description": f"Repetition risk: {forecast.novelty_risk}",
                    },
                    {
                        "id": str(uuid.uuid4()),
                        "prediction_run_id": pred_run_id,
                        "feature_name": "timing_score",
                        "feature_value": float(timing_score),
                        "weight": timing_weight,
                        "impact_description": timing_note or "Standard timing alignment",
                    },
                    {
                        "id": str(uuid.uuid4()),
                        "prediction_run_id": pred_run_id,
                        "feature_name": "presenter_spread_multiplier",
                        "feature_value": float(presenter_sig.confidence_spread_multiplier),
                        "weight": presenter_weight,
                        "impact_description": f"Presenter {presenter_sig.cluster_id or 'none'}",
                    },
                ]).execute()

                tier_scores = {
                    "product_category+content_type": 0.95,
                    "content_type": 0.75,
                    "platform_only": 0.50,
                }

                combined_candidates = []
                for p in pools.matched_own_posts:
                    if p.get("id"):
                        combined_candidates.append({
                            "id": str(p["id"]),
                            "post_type": "own",
                            "posted_at": p.get("posted_at") or "",
                            "tier": pools.own_match_tier,
                        })
                for p in pools.matched_comp_posts:
                    if p.get("id"):
                        combined_candidates.append({
                            "id": str(p["id"]),
                            "post_type": "competitor",
                            "posted_at": p.get("posted_at") or "",
                            "tier": pools.competitor_match_tier,
                        })

                combined_candidates.sort(key=lambda x: str(x.get("posted_at") or ""), reverse=True)
                top_15 = combined_candidates[:15]

                if top_15:
                    weight_per_item = round(1.0 / len(top_15), 4)
                    comparables_to_insert = []
                    for cand in top_15:
                        sim_score = tier_scores.get(cand["tier"], 0.50)
                        comparables_to_insert.append({
                            "id": str(uuid.uuid4()),
                            "prediction_run_id": pred_run_id,
                            "comparable_post_id": cand["id"],
                            "post_type": cand["post_type"],
                            "similarity_score": sim_score,
                            "contribution_weight": weight_per_item,
                        })

                    db.table("prediction_comparables").insert(comparables_to_insert).execute()

        except Exception as e:
            logger.warning("Failed to persist prediction run for %s to Supabase: %s", norm_plat, e)

        return {
            "prediction_run_id": pred_run_id,
            "platform": norm_plat,
            "p25": forecast.p25_views,
            "p50": forecast.p50_views,
            "p75": forecast.p75_views,
            "confidence": forecast.confidence_score,
            "confidence_range_width": forecast.confidence_range_width,
            "benchmark_own": forecast.benchmark_own,
            "benchmark_competitor": forecast.benchmark_competitor,
            "presenter_spread_multiplier": float(presenter_sig.confidence_spread_multiplier),
            "is_new_presenter": bool(presenter_sig.is_new_presenter),
            "novelty_risk": forecast.novelty_risk,
            "novelty_penalty_pct": forecast.novelty_penalty_pct,
            "presenter_cluster_id": forecast.presenter_cluster_id,
            "timing_score": timing_score,
            "calibration_factor": forecast.calibration_factor,
            "timing_note": timing_note,
            # Step 6: the structured window the panel may show, and its evidence.
            "timing_fit": {
                "bucket": (t_fit or {}).get("bucket") if isinstance(t_fit, dict) else None,
                "sample_size": (t_fit or {}).get("sample_size") if isinstance(t_fit, dict) else 0,
                "avg_engagement_rate_in_bucket": (
                    (t_fit or {}).get("avg_engagement_rate_in_bucket")
                    if isinstance(t_fit, dict) else None
                ),
                "note": timing_note or None,
            },
            "narrative_summary": narrative,
            "key_positive_signals": key_pos,
            "key_negative_signals": key_neg,
            "content_type": content_type,
            "product_category": product_category,
            "own_match_tier": pools.own_match_tier,
            "competitor_match_tier": pools.competitor_match_tier,
            "status": "ok",
            "reason": None,
            "own_pool_size": len(pools.own_post_views),
            "competitor_pool_size": len(pools.competitor_post_views),
            "selected_pool": forecast.selected_pool,
            "selected_pool_size": forecast.selected_pool_size,
            "min_sample": forecast.min_sample,
        }

    def _run_prediction_engine(self, ctx: JobContext, artifacts: dict[str, Any]) -> dict[str, Any]:
        classification = artifacts.get("classification", {})
        content_type = classification.get("content_type", "product")
        product_category = classification.get("product_category", "general")

        intel = artifacts.get("intelligence", {})
        novelty_result = intel.get("novelty_result")
        presenter_sig = intel.get("presenter_signature")

        if not novelty_result:
            novelty_result = NoveltyScoreResult(novelty_score=85.0, repetition_risk="LOW")
        if not presenter_sig:
            keyframes = artifacts.get("preprocessor", {}).get("keyframes", [])
            presenter_sig = PresenterRegistry.match_or_register_presenter(keyframes=keyframes, idempotency_key=ctx.video_id)

        db = None
        try:
            from db.client import get_db
            db = get_db()
        except Exception as e:
            logger.warning("Database client lookup failed: %s", e)

        predictions: dict[str, dict[str, Any]] = {}
        for plat in self.FORECAST_PLATFORMS:
            try:
                predictions[plat] = self._forecast_single_platform(
                    ctx=ctx,
                    artifacts=artifacts,
                    platform=plat,
                    content_type=content_type,
                    product_category=product_category,
                    novelty_result=novelty_result,
                    presenter_sig=presenter_sig,
                    db=db,
                )
            except Exception as e:
                logger.warning("Prediction failed for platform %s on job %s: %s", plat, ctx.job_id, e)
                predictions[plat] = {
                    "prediction_run_id": None,
                    "platform": plat,
                    "status": "error",
                    "reason": str(e),
                    "p25": None,
                    "p50": None,
                    "p75": None,
                    "confidence": None,
                    "confidence_range_width": None,
                    "benchmark_own": None,
                    "benchmark_competitor": None,
                    "presenter_spread_multiplier": float(presenter_sig.confidence_spread_multiplier),
                    "is_new_presenter": bool(presenter_sig.is_new_presenter),
                    "novelty_risk": getattr(novelty_result, "repetition_risk", None),
                    "novelty_penalty_pct": 0.0,
                    "presenter_cluster_id": getattr(presenter_sig, "cluster_id", None),
                    "timing_score": 1.0,
                    "calibration_factor": 1.0,
                    "timing_note": "",
                    "narrative_summary": None,
                    "key_positive_signals": [],
                    "key_negative_signals": [],
                    "content_type": content_type,
                    "product_category": product_category,
                    "own_match_tier": None,
                    "competitor_match_tier": None,
                    "own_pool_size": 0,
                    "competitor_pool_size": 0,
                    "selected_pool": None,
                    "selected_pool_size": 0,
                    "min_sample": 10,
                }

        artifacts["predictions"] = predictions
        return predictions["tiktok"]

    def _run_final_report(self, ctx: JobContext, artifacts: dict[str, Any]) -> dict[str, Any]:
        self._finalize_ai_suggestions(artifacts, ctx.video_path)
        qc = artifacts.get("findings", {})
        pred = artifacts.get("prediction")
        verdict = qc.get("verdict", "READY")
        status = artifacts.get("prediction_status", "UNLOCKED")
        video_events = artifacts.get("events", {}).get("video_events", [])
        # P5 Part 1: the report builder reads the issues through the gate, so a
        # finding that is not a registered, enabled, measured check is not counted.
        issues = approved_issues(artifacts)
        counts = count_by_severity(issues)

        report = {
            "job_id": ctx.job_id,
            "video_id": ctx.video_id,
            "verdict": verdict,
            "prediction_status": status,
            "prediction": pred,
            "predictions": artifacts.get("predictions"),
            "classification": artifacts.get("classification", {}),
            "must_fix_count": counts["MUST_FIX"],
            "recommended_count": counts["RECOMMENDED"],
            "findings_count": len(issues),
            "check_count": len(issues),
            "qc_ai_findings": artifacts.get("qc_ai_findings") or "off",
            "cta_verdict": artifacts.get("cta_verdict") or {},
            "video_events": video_events,
            "status": artifacts.get("job_status", "completed"),
            "failed_stages": artifacts.get("failed_stages", []),
            "summary": f"Analysis complete. Verdict: {verdict}. Prediction: {status}."
        }
        if isinstance(artifacts.get("ai_suggestions"), dict):
            report["ai_suggestions"] = artifacts["ai_suggestions"]
        return report
