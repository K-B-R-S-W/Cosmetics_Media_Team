"""P3.2 integration tests: OpenCV + Gemini event merge and fail-closed status.

All Gemini/OpenCV calls are mocked; no network or media is used.
"""

from __future__ import annotations

from unittest.mock import patch

from agents.event_extractor import VisualEvent
from preprocessor.opencv_motion import MotionInterval
from worker.orchestrator import (
    AnalysisOrchestrator,
    JobContext,
    _is_degrading_warning,
    merge_video_events,
)
from worker.stage_runner import StageResult


def _opencv(value: str, start: float, end: float, confidence: float = 0.92) -> MotionInterval:
    return MotionInterval(
        category="CAMERA",
        start_sec=start,
        end_sec=end,
        value=value,
        magnitude="moderate",
        confidence=confidence,
        description=f"Camera framing {value} (moderate)",
        source="OpenCV_OpticalFlow",
    )


def _gemini(event_type: str, start: float, end: float, category: str = "CAMERA_MOTION") -> VisualEvent:
    return VisualEvent(
        category=category,
        start_sec=start,
        end_sec=end,
        description=f"Gemini says {event_type}",
        confidence=0.9,
        raw_text="{}",
        event_type=event_type,
        is_editorial_effect=category != "CAMERA_MOTION",
    )


def test_opencv_camera_events_are_included_as_is():
    merged = merge_video_events([_opencv("zoom_in", 0.57, 0.70)], [])
    assert len(merged) == 1
    event = merged[0]
    assert event.source == "opencv"
    assert event.event_type == "zoom_in"
    assert event.category == "CAMERA_MOTION"
    assert event.start_sec == 0.57 and event.end_sec == 0.70
    assert event.confidence == 0.92
    assert event.unconfirmed_by_opencv is False


def test_static_opencv_intervals_are_ignored():
    merged = merge_video_events([_opencv("static", 0.0, 5.0)], [])
    assert merged == []


def test_gemini_event_confirms_opencv_and_opencv_timing_is_kept():
    merged = merge_video_events([_opencv("zoom_in", 0.57, 0.70)], [_gemini("zoom_in", 0.60, 0.80)])
    assert len(merged) == 1
    event = merged[0]
    assert event.source == "opencv"
    assert event.start_sec == 0.57          # OpenCV timing wins
    assert event.confirmed_by == ["gemini"]


def test_gemini_event_without_opencv_counterpart_is_kept_unconfirmed():
    merged = merge_video_events([], [_gemini("zoom_in", 11.5, 12.0)])
    assert len(merged) == 1
    event = merged[0]
    assert event.source == "gemini"
    assert event.unconfirmed_by_opencv is True
    assert event.start_sec == 11.5


def test_gemini_event_of_a_different_type_is_not_a_confirmation():
    merged = merge_video_events([_opencv("pan", 9.6, 9.83)], [_gemini("zoom_in", 9.6, 9.9)])
    assert len(merged) == 2
    assert {event.source for event in merged} == {"opencv", "gemini"}


def test_editorial_transitions_are_kept_and_never_relabelled():
    merged = merge_video_events([], [_gemini("hard_cut", 21.5, 21.7, "EDITORIAL_TRANSITION")])
    assert len(merged) == 1
    assert merged[0].category == "EDITORIAL_TRANSITION"
    assert merged[0].source == ""
    assert merged[0].unconfirmed_by_opencv is False


def test_opencv_event_mostly_inside_an_editorial_transition_is_dropped():
    warnings: list[str] = []
    merged = merge_video_events(
        [_opencv("pan", 5.0, 6.0)],
        [_gemini("fade", 5.1, 5.9, "EDITORIAL_TRANSITION")],
        warnings,
    )
    assert [event.source for event in merged] == [""]      # only the fade remains
    assert merged[0].category == "EDITORIAL_TRANSITION"
    assert len(warnings) == 1
    assert "dropped" in warnings[0]


def test_opencv_event_only_partly_overlapping_a_transition_is_kept():
    merged = merge_video_events(
        [_opencv("zoom_out", 13.83, 13.97)],
        [_gemini("fade", 13.95, 14.2, "EDITORIAL_TRANSITION")],
    )
    assert [event.source for event in merged] == ["opencv", ""]
    assert merged[0].event_type == "zoom_out"


class _FakeMotionTask:
    def __init__(self, error: str | None = None, intervals=None):
        self.camera_intervals = intervals or []
        self.focus_intervals = []
        self.error = error
        self.seconds = 0.1

    def join(self):
        return self


def _ctx(video_ref=None, motion_task=None) -> JobContext:
    return JobContext(
        job_id="job-1",
        video_id="video-1",
        video_path="video.mp4",
        target_platforms=["tiktok"],
        video_ref=video_ref,
        motion_task=motion_task,
    )


def test_opencv_failure_keeps_gemini_events_and_adds_a_warning():
    artifacts = {"warnings": [], "preprocessor": {"keyframes": [], "duration_sec": 71.0}}
    gemini_event = _gemini("zoom_in", 11.5, 12.0)
    with patch("worker.orchestrator.video_part", return_value="VIDEO"), \
         patch("worker.orchestrator.extract_video_events",
               return_value={"events": [gemini_event], "warnings": []}), \
         patch("agents.visual.review_visual",
               return_value={"findings": [], "warnings": [], "degraded": False}):
        stage = AnalysisOrchestrator()._run_multimodal_vision(
            _ctx(video_ref=object(), motion_task=_FakeMotionTask(error="RuntimeError: cv2 exploded")),
            artifacts,
        )

    assert stage["video_events"] == [gemini_event]
    assert any(w["warning_type"] == "opencv_motion_failure" for w in artifacts["warnings"])


def _stage_output(name: str):
    return {
        "preprocessing": {"keyframes": [], "duration_sec": 10.0},
        "speech_music": {"transcript": "", "segments": [], "warnings": []},
        "classification": {"content_type": "product"},
        "vision_events": {"findings": [], "events": [], "video_events": []},
        "qc_judge": {"items": [], "must_fix_count": 0, "verdict": "READY"},
        "intelligence": {},
        "prediction": None,
        "reporting": {"job_id": "job-1"},
    }.get(name)


def _run_job(extra_warning: dict | None) -> dict:
    orchestrator = AnalysisOrchestrator()

    def fake_run(name, func, *args):
        if extra_warning is not None and name == "classification":
            args[1].setdefault("warnings", []).append(extra_warning)
        return StageResult(stage_name=name, success=True, output=_stage_output(name), duration_sec=0.01)

    with patch("worker.orchestrator.StageRunner.run_stage", side_effect=fake_run), \
         patch("worker.orchestrator.upload_video", return_value=object()), \
         patch("worker.orchestrator.MotionAnalysisTask") as task_cls:
        task_cls.return_value.start.return_value = _FakeMotionTask()
        task_cls.return_value.join.return_value = _FakeMotionTask()
        task_cls.return_value.seconds = 0.0
        task_cls.return_value.error = None
        task_cls.return_value.camera_intervals = []
        task_cls.return_value.focus_intervals = []
        return orchestrator._process_job_inner(_ctx())


def test_stage_failure_marks_the_report_degraded():
    result = _run_job({
        "agent": "classifier",
        "stage": "classification",
        "warning_type": "agent_failure",
        "message": "Classification failed (GeminiResponseError, http_status=503), defaulting to 'product'",
    })
    assert result["status"] == "degraded"
    assert result["artifacts"]["job_status"] == "degraded"
    assert result["artifacts"]["failed_stages"] == ["classification"]


def test_clean_run_is_completed():
    result = _run_job(None)
    assert result["status"] == "completed"
    assert result["artifacts"]["failed_stages"] == []


def test_degrading_warning_types():
    assert _is_degrading_warning({"warning_type": "agent_failure"}) is True
    assert _is_degrading_warning({"warning_type": "stage_failure"}) is True
    assert _is_degrading_warning({"warning_type": "opencv_motion_failure"}) is True
    assert _is_degrading_warning({"warning_type": "degraded_snapshots_only"}) is True
    assert _is_degrading_warning({"warning_type": "video_event_dropped"}) is False
    assert _is_degrading_warning({"warning_type": "visual_response_invalid_shape"}) is False
