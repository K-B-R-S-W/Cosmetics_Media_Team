"""
music/orchestrator.py — Music Detection, Candidate Ranking & Provider Fallback Chain
Master Spec v1 (§4, §9)
"""
from __future__ import annotations

import logging
import os
import subprocess
from pathlib import Path

from music.detector import (
    MusicDetectorUnavailable,
    detect_music_segments_yamnet,
    extract_full_audio,
    rank_candidate_segments,
)
from music.models import MusicAnalysisResult, MusicStatus
from music.providers.acrcloud import ACRCloudProvider
from music.providers.songfinder import SongFinderProvider
from worker.subprocess_flags import no_window_creationflags

logger = logging.getLogger("music.orchestrator")
FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")


class MusicOrchestrator:
    """Orchestrates music detection, ranking, and the ACRCloud -> SongFinder -> UNKNOWN fallback chain."""

    def __init__(
        self,
        acrcloud_provider: ACRCloudProvider | None = None,
        songfinder_provider: SongFinderProvider | None = None
    ):
        self.acrcloud = acrcloud_provider or ACRCloudProvider()
        self.songfinder = songfinder_provider or SongFinderProvider()

    def process_video_music(self, video_path: str, temp_dir: str | None = None) -> MusicAnalysisResult:
        """
        Executes full music pipeline per Master Spec §9:
        - Full audio scan (no fixed-position assumption).
        - Skips external provider calls if no music is detected.
        - Primary ACRCloud -> fallback SongFinder -> UNKNOWN.
        """
        logger.info("Starting music pipeline for %s", video_path)
        work_dir = Path(temp_dir or Path(video_path).parent)
        full_wav_path = str(work_dir / f"{Path(video_path).stem}_full_audio.wav")

        try:
            extract_full_audio(video_path, full_wav_path)
        except Exception as e:
            logger.error("Audio extraction failed: %s", e)
            return MusicAnalysisResult(
                status=MusicStatus.PROVIDER_ERROR,
                error_details=f"Audio extraction error: {e}"
            )

        # Scan for music segments. A missing YAMNet/TensorFlow is reported as
        # detector_degraded — never as "no music detected".
        try:
            segments = detect_music_segments_yamnet(full_wav_path)
        except MusicDetectorUnavailable as e:
            logger.warning("Music detector unavailable: %s", e)
            return MusicAnalysisResult(
                status=MusicStatus.DETECTOR_DEGRADED,
                error_details=str(e),
            )
        if not segments:
            logger.info("No music detected in audio track. Skipping recognition calls.")
            return MusicAnalysisResult(
                status=MusicStatus.NO_MUSIC_DETECTED,
                segments_detected=[]
            )

        ranked_segments = rank_candidate_segments(segments)
        best_candidate = ranked_segments[0]
        logger.info(
            "Found %d candidate segments. Best: %.1fs-%.1fs (duration=%.1fs, conf=%.2f)",
            len(ranked_segments), best_candidate.start_sec, best_candidate.end_sec,
            best_candidate.duration_sec, best_candidate.confidence
        )

        # Slice candidate sample (max 12s) for fingerprint recognition
        sample_path = str(work_dir / f"{Path(video_path).stem}_music_sample.wav")
        sample_dur = min(best_candidate.duration_sec, 12.0)
        try:
            cmd = [
                FFMPEG_BIN,
                "-y",
                "-ss", str(best_candidate.start_sec),
                "-t", str(sample_dur),
                "-i", full_wav_path,
                "-ac", "1",
                "-ar", "16000",
                sample_path
            ]
            subprocess.run(cmd, capture_output=True, check=True, creationflags=no_window_creationflags())
        except Exception as e:
            logger.warning("Failed to slice music sample: %s. Using full audio.", e)
            sample_path = full_wav_path

        call_count = 0

        # Primary: ACRCloud
        if self.acrcloud.is_configured():
            call_count += 1
            logger.info("Querying primary music provider: ACRCloud")
            match = self.acrcloud.identify_sample(sample_path)
            if match and match.title:
                logger.info("ACRCloud identified song: %s by %s", match.title, match.artist)
                return MusicAnalysisResult(
                    status=MusicStatus.IDENTIFIED,
                    segments_detected=segments,
                    matched_song=match,
                    provider_used="acrcloud",
                    provider_calls_count=call_count,
                    is_commercial_claim_risk=False
                )

        # Fallback: SongFinder (RapidAPI)
        if self.songfinder.is_configured():
            call_count += 1
            logger.info("ACRCloud had no match. Querying fallback: SongFinder")
            match = self.songfinder.identify_sample(sample_path)
            if match and match.title:
                logger.info("SongFinder identified song: %s by %s", match.title, match.artist)
                return MusicAnalysisResult(
                    status=MusicStatus.IDENTIFIED,
                    segments_detected=segments,
                    matched_song=match,
                    provider_used="songfinder",
                    provider_calls_count=call_count,
                    is_commercial_claim_risk=False
                )

        # Still no match -> UNKNOWN (never auto-converts to a licensing defect!)
        logger.info("Music was detected but not identified in catalog -> UNKNOWN")
        return MusicAnalysisResult(
            status=MusicStatus.UNKNOWN,
            segments_detected=segments,
            matched_song=None,
            provider_calls_count=call_count
        )
