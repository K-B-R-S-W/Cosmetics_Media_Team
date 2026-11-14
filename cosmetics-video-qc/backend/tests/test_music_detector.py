"""YAMNet music detector tests (P3.1 Part B).

The TensorFlow-free tests exercise the notebook logic (label buckets, window
summary, merging) and the detector_degraded path. The golden-audio test loads
the real model and runs only when the golden audio files are present
(they live in ../Test/ALL VIDEOS outside the repo, so CI skips it).
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from music import detector as detector_mod
from music.detector import (
    MusicDetectorUnavailable,
    _merge_candidate_windows,
    _window_summary,
    detect_music_segments_yamnet,
    label_bucket,
)
from music.models import MusicStatus
from music.orchestrator import MusicOrchestrator

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
GOLDEN_AUDIO_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"


def _frames(scores: list[tuple[float, float]]) -> list[dict]:
    """Build YAMNet frame rows from (music_score, speech_score) pairs."""
    rows = []
    for i, (music, speech) in enumerate(scores):
        rows.append({
            "start_sec": round(i * 0.48, 3),
            "end_sec": round(i * 0.48 + 0.96, 3),
            "music_score": music,
            "speech_score": speech,
            "music_net": max(0.0, music - speech),
        })
    return rows


def test_label_bucket_separates_music_speech_and_other():
    assert label_bucket("Music") == "music"
    assert label_bucket("Musical instrument") == "music"
    assert label_bucket("Singing") == "music"
    assert label_bucket("Speech") == "speech"
    assert label_bucket("Narration, monologue") == "speech"
    assert label_bucket("Conversation") == "speech"
    assert label_bucket("Dog") == "other"
    assert label_bucket("Vehicle") == "other"


def test_window_summary_flags_music_windows():
    frames = _frames([(0.8, 0.1)] * 20)
    windows = _window_summary(frames)
    assert windows
    assert all(w["is_music_candidate"] for w in windows)
    assert windows[0]["start_sec"] == 0.0
    assert windows[0]["music_score"] > 0.5


def test_window_summary_ignores_speech_dominated_audio():
    frames = _frames([(0.3, 0.9)] * 20)
    windows = _window_summary(frames)
    assert windows
    assert not any(w["is_music_candidate"] for w in windows)


def test_window_summary_ignores_low_music_score():
    frames = _frames([(0.1, 0.0)] * 20)
    windows = _window_summary(frames)
    assert windows
    assert not any(w["is_music_candidate"] for w in windows)


def test_merge_candidate_windows_merges_small_gaps():
    windows = [
        {"start_sec": 0.0, "end_sec": 4.0, "music_score": 0.6, "speech_score": 0.1, "is_music_candidate": True},
        {"start_sec": 2.0, "end_sec": 6.0, "music_score": 0.7, "speech_score": 0.1, "is_music_candidate": True},
        {"start_sec": 8.0, "end_sec": 12.0, "music_score": 0.8, "speech_score": 0.2, "is_music_candidate": True},
    ]
    merged = _merge_candidate_windows(windows)
    assert len(merged) == 1
    assert merged[0]["start_sec"] == 0.0
    assert merged[0]["end_sec"] == 12.0
    assert merged[0]["music_score"] == pytest.approx(0.7, abs=0.01)
    assert merged[0]["speech_overlap_ratio"] == 0.0


def test_merge_candidate_windows_keeps_distant_segments_apart():
    windows = [
        {"start_sec": 0.0, "end_sec": 4.0, "music_score": 0.6, "speech_score": 0.1, "is_music_candidate": True},
        {"start_sec": 20.0, "end_sec": 24.0, "music_score": 0.7, "speech_score": 0.1, "is_music_candidate": True},
    ]
    merged = _merge_candidate_windows(windows)
    assert len(merged) == 2


def test_detect_music_segments_builds_segments_from_frames():
    frames = _frames([(0.9, 0.1)] * 20)
    with patch.object(detector_mod, "scan_audio_with_yamnet", return_value=frames):
        segments = detect_music_segments_yamnet("unused.wav")
    assert len(segments) == 1
    assert segments[0].start_sec == 0.0
    assert segments[0].end_sec > 8.0
    assert 0.0 < segments[0].confidence <= 1.0


def test_detect_music_segments_raises_when_yamnet_unavailable():
    with patch.object(
        detector_mod,
        "scan_audio_with_yamnet",
        side_effect=MusicDetectorUnavailable("no tensorflow"),
    ):
        with pytest.raises(MusicDetectorUnavailable):
            detect_music_segments_yamnet("unused.wav")


def test_orchestrator_reports_detector_degraded_without_provider_calls():
    acr = MagicMock()
    songfinder = MagicMock()
    with patch("music.orchestrator.extract_full_audio", return_value="unused.wav"), \
         patch(
             "music.orchestrator.detect_music_segments_yamnet",
             side_effect=MusicDetectorUnavailable("no tensorflow"),
         ):
        result = MusicOrchestrator(acrcloud_provider=acr, songfinder_provider=songfinder).process_video_music("video.mp4")
    assert result.status == MusicStatus.DETECTOR_DEGRADED
    assert "no tensorflow" in (result.error_details or "")
    acr.identify_sample.assert_not_called()
    songfinder.identify_sample.assert_not_called()


def test_orchestrator_no_music_skips_providers():
    acr = MagicMock()
    songfinder = MagicMock()
    with patch("music.orchestrator.extract_full_audio", return_value="unused.wav"), \
         patch("music.orchestrator.detect_music_segments_yamnet", return_value=[]):
        result = MusicOrchestrator(acrcloud_provider=acr, songfinder_provider=songfinder).process_video_music("video.mp4")
    assert result.status == MusicStatus.NO_MUSIC_DETECTED
    acr.identify_sample.assert_not_called()
    songfinder.identify_sample.assert_not_called()


@pytest.mark.skipif(
    not GOLDEN_AUDIO_DIR.is_dir(),
    reason="golden audio files (../Test/ALL VIDEOS) are not available",
)
@pytest.mark.parametrize(
    ("filename", "expected_segments"),
    [
        # Ground truth confirmed by the user on 2026-11-02 (YAMNet regression baseline).
        # Only the *_full_audio.wav files are asserted: the *_music_sample.wav files
        # are 12 s slices written by the pipeline itself (music/orchestrator.py) and
        # are overwritten by every run, so they are not stable golden inputs.
        # User-confirmed sample counts at the time of writing: blur heavy 0,
        # cosmetic camera movement 0 (before the first real-YAMNet run), full edited 0,
        # jade_roller 1.
        ("blur heavy_full_audio.wav", 1),
        ("cosmetic lk camera movement video + edits_full_audio.wav", 1),
        ("full edited_full_audio.wav", 1),
        ("jade_roller_full_audio.wav", 1),
    ],
)
def test_yamnet_segment_counts_on_golden_audio(filename: str, expected_segments: int):
    pytest.importorskip("tensorflow_hub", reason="YAMNet needs tensorflow_hub; skip when it is not installed")
    audio = GOLDEN_AUDIO_DIR / filename
    if not audio.exists():
        pytest.skip(f"{filename} is not present")

    segments = detect_music_segments_yamnet(str(audio))
    assert len(segments) == expected_segments, [
        (s.start_sec, s.end_sec, s.confidence) for s in segments
    ]
    for segment in segments:
        assert 0.0 <= segment.start_sec < segment.end_sec
        assert 0.0 <= segment.confidence <= 1.0
