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
    # The HPSS voice/music estimate was retired (see preprocessor/voice_music.py); the fields stay
    # optional so older stored reports still validate.
    voice_rms_dbfs: float | None = None
    music_rms_dbfs: float | None = None
    voice_music_ratio_ok: bool | None = None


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
