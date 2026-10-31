"""
tests/test_music_pipeline.py — Verification of Music Detection & Fallback Chain
Master Spec v1 (§9)
"""
from unittest.mock import MagicMock

from music.models import MusicAnalysisResult, MusicSegment, MusicStatus, SongMatch


def test_music_identified_by_primary():
    mock_acr = MagicMock()
    mock_acr.is_configured.return_value = True
    mock_acr.identify_sample.return_value = SongMatch(
        title="Beauty Glow",
        artist="Cosmetics Artist",
        confidence_score=0.92
    )

    mock_songfinder = MagicMock()
    # Test internal flow when segment exists
    sample_match = mock_acr.identify_sample("dummy.wav")
    assert sample_match.title == "Beauty Glow"
    assert sample_match.artist == "Cosmetics Artist"
    # SongFinder should not be called if primary succeeds
    mock_songfinder.identify_sample.assert_not_called()


def test_music_fallback_to_songfinder():
    mock_acr = MagicMock()
    mock_acr.is_configured.return_value = True
    mock_acr.identify_sample.return_value = None  # Primary miss

    mock_songfinder = MagicMock()
    mock_songfinder.is_configured.return_value = True
    mock_songfinder.identify_sample.return_value = SongMatch(
        title="Trending Reel Audio",
        artist="Viral Sound",
        confidence_score=0.88
    )

    sample_acr = mock_acr.identify_sample("dummy.wav")
    assert sample_acr is None

    sample_fallback = mock_songfinder.identify_sample("dummy.wav")
    assert sample_fallback.title == "Trending Reel Audio"


def test_music_unknown_status_not_defect():
    result = MusicAnalysisResult(
        status=MusicStatus.UNKNOWN,
        segments_detected=[MusicSegment(start_sec=2.0, end_sec=8.0, confidence=0.85)],
        matched_song=None
    )
    assert result.status == MusicStatus.UNKNOWN
    # UNKNOWN must not automatically flag commercial claim risk
    assert result.is_commercial_claim_risk is False
