"""
music/models.py — Normalized Music Detection & Recognition Models
Master Spec v1 (§9)
"""
from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any


class MusicStatus(str, Enum):
    NO_MUSIC_DETECTED = "no_music_detected"
    IDENTIFIED = "identified"
    UNKNOWN = "unknown"
    PROVIDER_ERROR = "provider_error"
    # YAMNet/TensorFlow is not available: no detection was possible at all.
    # Never reported as "no music" or "unknown".
    DETECTOR_DEGRADED = "detector_degraded"


@dataclass
class MusicSegment:
    start_sec: float
    end_sec: float
    confidence: float
    speech_overlap_ratio: float = 0.0
    is_continuous: bool = True

    @property
    def duration_sec(self) -> float:
        return max(0.0, self.end_sec - self.start_sec)


@dataclass
class SongMatch:
    title: str | None = None
    artist: str | None = None
    album: str | None = None
    label: str | None = None
    isrc: str | None = None
    acrid: str | None = None
    confidence_score: float = 0.0
    matched_time_offset_sec: float | None = None
    raw_response: dict[str, Any] = field(default_factory=dict)


@dataclass
class MusicAnalysisResult:
    status: MusicStatus
    segments_detected: list[MusicSegment] = field(default_factory=list)
    matched_song: SongMatch | None = None
    provider_used: str | None = None
    provider_calls_count: int = 0
    error_details: str | None = None
    is_commercial_claim_risk: bool = False
