"""
models/preprocessor_output.py
Pydantic v2 model for the full preprocessor output (design/02).
"""
from pydantic import BaseModel


class Keyframe(BaseModel):
    timestamp_sec: float
    path: str


class TranscriptSegment(BaseModel):
    start: float
    end: float
    text: str


class AudioLoudness(BaseModel):
    voice_rms_dbfs: float
    music_rms_dbfs: float
    voice_music_ratio_ok: bool


class Scene(BaseModel):
    start: float
    end: float


class PreprocessorOutput(BaseModel):
    video_id: str
    duration_sec: float
    transcript: str
    transcript_segments: list[TranscriptSegment]
    keyframes: list[Keyframe]
    scenes: list[Scene]
    audio_loudness: AudioLoudness
