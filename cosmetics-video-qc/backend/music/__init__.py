"""Music analysis and recognition package for Cosmetics.lk Video Analyzer."""
from music.detector import MusicDetectorUnavailable, detect_music_segments_yamnet, extract_full_audio
from music.models import MusicAnalysisResult, MusicSegment, MusicStatus, SongMatch
from music.orchestrator import MusicOrchestrator

__all__ = [
    "MusicAnalysisResult",
    "MusicDetectorUnavailable",
    "MusicOrchestrator",
    "MusicSegment",
    "MusicStatus",
    "SongMatch",
    "detect_music_segments_yamnet",
    "extract_full_audio",
]
