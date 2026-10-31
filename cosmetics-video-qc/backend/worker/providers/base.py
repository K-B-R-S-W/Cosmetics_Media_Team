"""
worker/providers/base.py — Abstract Provider Interfaces
Master Spec v1 (§4)
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any


@dataclass
class ProviderResponse:
    provider_name: str
    model_name: str
    success: bool
    data: Any
    confidence: float = 1.0
    input_tokens: int = 0
    output_tokens: int = 0
    latency_sec: float = 0.0
    error_message: str | None = None


class VisionProvider(ABC):
    """Abstract vision provider for video understanding and scene reasoning."""

    @abstractmethod
    def analyze_video(
        self,
        video_path: str,
        prompt: str,
        fps: float = 24.0,
        model: str = "gemini-3.7-flash"
    ) -> ProviderResponse:
        pass


class TranscriptionProvider(ABC):
    """Abstract transcription provider (e.g. Whisper large-v3)."""

    @abstractmethod
    def transcribe(
        self,
        audio_path: str,
        language_hint: str | None = None
    ) -> ProviderResponse:
        pass


class MusicRecognitionProvider(ABC):
    """Abstract music recognition provider (ACRCloud, SongFinder)."""

    @abstractmethod
    def identify_music(
        self,
        audio_sample_path: str,
        sample_duration_sec: float
    ) -> ProviderResponse:
        pass


class OCRProvider(ABC):
    """Abstract OCR provider for on-screen text and graphics."""

    @abstractmethod
    def extract_text(
        self,
        frame_paths: list[str]
    ) -> ProviderResponse:
        pass
