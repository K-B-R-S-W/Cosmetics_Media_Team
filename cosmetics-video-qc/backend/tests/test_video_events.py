"""Part B (P3.2): whole-video camera/transition events + stage switch.

All Gemini calls are mocked; no network is used.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

import pytest
from google.genai import types

from agents.event_extractor import VisualEvent
from agents.video_events import (
    VideoEventsParseError,
    extract_video_events,
    parse_video_events,
)
from agents.visual import review_visual
from worker.orchestrator import AnalysisOrchestrator, JobContext

DURATION = 71.033


@pytest.fixture(autouse=True)
def _ai_finders_on(monkeypatch):
    """P5 STEP 1: this module tests the vision agents themselves, so turn them on.

    The default (QC_AI_FINDINGS unset) is "off"; see tests/test_qc_switch.py for
    the switch's own behaviour.
    """
    monkeypatch.setenv("QC_AI_FINDINGS", "on")


def _event(**overrides):
    base = {
        "start_s": 0.5,
        "end_s": 0.7,
        "type": "zoom_in",
        "category": "camera_motion",
        "confidence": 0.9,
        "description": "Fast zoom-in on the presenter",
    }
    base.update(overrides)
    return base


def test_valid_events_are_parsed_from_the_wrapper():
    events, warnings = parse_video_events({"events": [_event()]}, DURATION)
    assert len(events) == 1
    assert warnings == []
    assert isinstance(events[0], VisualEvent)
    assert events[0].event_type == "zoom_in"
    assert events[0].category == "CAMERA_MOTION"
    assert events[0].start_sec == 0.5
    assert events[0].end_sec == 0.7
    assert events[0].is_editorial_effect is False


def test_bare_list_is_accepted():
    events, warnings = parse_video_events([_event(type="hard_cut")], DURATION)
    assert len(events) == 1
    assert events[0].category == "EDITORIAL_TRANSITION"
    assert events[0].is_editorial_effect is True
    assert warnings == []


def test_editorial_transition_is_never_camera_motion():
    # Even if the model labels a cut as camera_motion, the type decides.
    events, _ = parse_video_events({"events": [_event(type="hard_cut", category="camera_motion")]}, DURATION)
    assert events[0].category == "EDITORIAL_TRANSITION"


def test_event_ending_before_it_starts_is_dropped():
    events, warnings = parse_video_events({"events": [_event(start_s=5.0, end_s=4.0)]}, DURATION)
    assert events == []
    assert len(warnings) == 1
    assert "invalid range" in warnings[0]


def test_event_beyond_the_video_is_dropped():
    events, warnings = parse_video_events({"events": [_event(start_s=80.0, end_s=82.0)]}, DURATION)
    assert events == []
    assert "outside" in warnings[0]


def test_event_with_unknown_type_is_dropped():
    events, warnings = parse_video_events({"events": [_event(type="teleport")]}, DURATION)
    assert events == []
    assert "unknown type" in warnings[0]


def test_event_without_timestamps_is_dropped():
    payload = {"events": [{"type": "pan", "confidence": 0.5}]}
    events, warnings = parse_video_events(payload, DURATION)
    assert events == []
    assert "missing start_s/end_s" in warnings[0]


def test_malformed_payload_raises_with_no_fake_events():
    with pytest.raises(VideoEventsParseError):
        parse_video_events("not json at all", DURATION)
    with pytest.raises(VideoEventsParseError):
        parse_video_events({"unexpected": []}, DURATION)


def test_opencv_motion_interval_is_attached_as_evidence():
    interval = SimpleNamespace(
        start_sec=0.0, end_sec=1.2, value="zoom_in", magnitude="pronounced",
        confidence=0.92, source="OpenCV_OpticalFlow",
    )
    with patch("agents.video_events.call_gemini", return_value={"events": [_event()]}):
        result = extract_video_events(video="VIDEO", duration_sec=DURATION, opencv_intervals=[interval])

    event = result["events"][0]
    assert event.evidence["opencv_value"] == "zoom_in"
    assert event.evidence["opencv_confidence"] == 0.92
    assert result["degraded"] is False


def test_extract_video_events_passes_the_video_to_gemini():
    with patch("agents.video_events.call_gemini", return_value={"events": []}) as gemini:
        extract_video_events(video="VIDEO", duration_sec=DURATION)
    assert gemini.call_args.kwargs["video"] == "VIDEO"
    assert gemini.call_args.kwargs["stage"] == "events"


# --------------------------------------------------------------------------- #
# visual review shape guard (P3.2 addition: never a silent empty list)
# --------------------------------------------------------------------------- #
def test_visual_review_flags_an_unusable_response_shape():
    with patch("agents.visual.call_gemini", return_value="not a dict or list"):
        result = review_visual(keyframes=[], content_type="product")
    assert result["findings"] == []
    assert result["degraded"] is True
    assert result["warnings"] == ["visual_response_invalid_shape"]


def test_visual_review_flags_a_dict_without_a_findings_list():
    with patch("agents.visual.call_gemini", return_value={"oops": True}):
        result = review_visual(keyframes=[], content_type="product")
    assert result["findings"] == []
    assert result["degraded"] is True
    assert result["warnings"] == ["visual_response_invalid_shape"]


def test_visual_review_accepts_wrapper_and_bare_list():
    finding = {"title": "Text cut off", "severity": "must_fix", "timestamp_start_sec": 2.0}
    with patch("agents.visual.call_gemini", return_value={"findings": [finding]}):
        wrapped = review_visual(keyframes=[], content_type="product")
    with patch("agents.visual.call_gemini", return_value=[finding]):
        bare = review_visual(keyframes=[], content_type="product")

    assert wrapped["degraded"] is False and wrapped["warnings"] == []
    assert len(wrapped["findings"]) == 1
    assert bare["degraded"] is False
    assert len(bare["findings"]) == 1


# --------------------------------------------------------------------------- #
# orchestrator: every vision agent gets the whole video (or keyframes)
# --------------------------------------------------------------------------- #
def _uploaded_ref():
    return types.File(
        name="files/abc",
        state=types.FileState.ACTIVE,
        uri="https://example/files/abc",
        mime_type="video/mp4",
    )


def _ctx(video_ref):
    return JobContext(
        job_id="job-1",
        video_id="video-1",
        video_path="video.mp4",
        target_platforms=["tiktok"],
        video_ref=video_ref,
    )


def _artifacts():
    return {
        "warnings": [],
        # These tests exercise the agent wiring, so the per-job pin is on.
        "qc_ai_findings": "on",
        "preprocessor": {
            "keyframes": [{"timestamp_sec": 0.0, "path": "kf.jpg"}],
            "duration_sec": 10.0,
            "camera_intervals": [],
        },
        "audio": {"transcript": "hello", "segments": []},
        "classification": {"content_type": "product"},
    }


def _presenter_signature():
    return SimpleNamespace(
        cluster_id="c1",
        is_new_presenter=False,
        confidence_spread_multiplier=1.0,
    )


def _run_all_four_stages(ctx, artifacts):
    orchestrator = AnalysisOrchestrator()
    with patch("worker.orchestrator.video_part", return_value="VIDEO"), \
         patch("worker.orchestrator.classify", return_value={"content_type": "product"}) as classify_mock, \
         patch("worker.orchestrator.extract_video_events", return_value={"events": [], "warnings": []}) as events_mock, \
         patch("agents.visual.review_visual", return_value={"findings": [], "warnings": [], "degraded": False}) as visual_mock, \
         patch("worker.orchestrator.review_audio", return_value={"findings": []}), \
         patch("worker.orchestrator.review_brand", return_value={"findings": []}) as brand_mock, \
         patch("worker.orchestrator.extract_frame_at", side_effect=RuntimeError("no frame")), \
         patch("worker.orchestrator.extract_narrative_features", return_value={}) as narrative_mock, \
         patch("worker.orchestrator.call_gemini_embedding", return_value=[0.0] * 768), \
         patch("worker.orchestrator.PresenterRegistry.match_or_register_presenter", return_value=_presenter_signature()), \
         patch("worker.orchestrator.SimilarityEngine.evaluate_novelty",
               return_value=SimpleNamespace(novelty_score=80.0, repetition_risk="LOW")), \
         patch("db.client.get_db", side_effect=RuntimeError("no db")):
        orchestrator._run_classification(ctx, artifacts)
        orchestrator._run_multimodal_vision(ctx, artifacts)
        orchestrator._run_qc_judge(ctx, artifacts)
        orchestrator._run_intelligence_layer(ctx, artifacts)

    return classify_mock, events_mock, visual_mock, brand_mock, narrative_mock


def test_all_four_agents_receive_the_video_when_upload_succeeded():
    classify_mock, events_mock, visual_mock, brand_mock, narrative_mock = _run_all_four_stages(
        _ctx(_uploaded_ref()), _artifacts()
    )
    assert classify_mock.call_args.kwargs["video"] == "VIDEO"
    assert events_mock.call_args.kwargs["video"] == "VIDEO"
    assert visual_mock.call_args.kwargs["video"] == "VIDEO"
    assert brand_mock.call_args.kwargs["video"] == "VIDEO"
    assert narrative_mock.call_args.kwargs["video"] == "VIDEO"


def test_all_four_agents_get_no_video_when_the_upload_failed():
    classify_mock, events_mock, visual_mock, brand_mock, narrative_mock = _run_all_four_stages(
        _ctx(None), _artifacts()
    )
    assert classify_mock.call_args.kwargs["video"] is None
    events_mock.assert_not_called()  # no whole-video pass without an upload
    assert visual_mock.call_args.kwargs["video"] is None
    assert visual_mock.call_args.args[0] == [{"timestamp_sec": 0.0, "path": "kf.jpg"}]
    assert brand_mock.call_args.kwargs["video"] is None
    assert narrative_mock.call_args.kwargs["video"] is None


def test_video_events_are_saved_in_the_stage_output_and_report():
    orchestrator = AnalysisOrchestrator()
    ctx = _ctx(_uploaded_ref())
    artifacts = _artifacts()
    event = VisualEvent(
        category="CAMERA_MOTION", start_sec=0.5, end_sec=0.7,
        description="zoom", confidence=0.9, raw_text="{}", event_type="zoom_in",
    )
    with patch("worker.orchestrator.video_part", return_value="VIDEO"), \
         patch("worker.orchestrator.extract_video_events",
               return_value={"events": [event], "warnings": ["event 3: dropped"]}), \
         patch("agents.visual.review_visual", return_value={"findings": [], "warnings": [], "degraded": False}):
        stage = orchestrator._run_multimodal_vision(ctx, artifacts)

    assert stage["video_events"] == [event]
    assert any(w["warning_type"] == "video_event_dropped" for w in artifacts["warnings"])

    artifacts["events"] = stage
    artifacts["findings"] = {"verdict": "READY", "items": []}
    report = orchestrator._run_final_report(ctx, artifacts)
    assert report["video_events"] == [event]


def test_visual_warning_is_surfaced_in_the_report_warnings():
    orchestrator = AnalysisOrchestrator()
    artifacts = _artifacts()
    with patch("worker.orchestrator.video_part", return_value="VIDEO"), \
         patch("worker.orchestrator.extract_video_events", return_value={"events": [], "warnings": []}), \
         patch("agents.visual.review_visual",
               return_value={"findings": [], "warnings": ["visual_response_invalid_shape"], "degraded": True}):
        orchestrator._run_multimodal_vision(_ctx(_uploaded_ref()), artifacts)

    assert any(w["warning_type"] == "visual_response_invalid_shape" for w in artifacts["warnings"])
