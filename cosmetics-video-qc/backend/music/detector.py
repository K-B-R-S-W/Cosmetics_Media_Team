"""
music/detector.py — Full-Track Audio Extraction & YAMNet Music Segment Detection
Master Spec v1 (§9)

``detect_music_segments_yamnet`` is the real YAMNet detector (ported from
``AUDIO/AudioTest (1).ipynb``):

* 16 kHz mono waveform -> YAMNet (AudioSet) frame scores.
* ~0.96 s frames with a 0.48 s hop.
* Per frame: music score = max probability over the music labels, speech score
  = max over the speech labels, net = max(0, music - speech).
* 4 s windows, 2 s step: candidate when ``music >= 0.20`` and
  ``music >= speech * 0.90`` (notebook thresholds).
* Candidate windows are merged with a 2.5 s gap tolerance.

If TensorFlow / the model cannot be loaded, ``MusicDetectorUnavailable`` is
raised. The music orchestrator turns that into ``detector_degraded``; this
module never falls back to an energy threshold and claims music was detected.
"""
from __future__ import annotations

import csv
import logging
import os
import subprocess
from pathlib import Path

from music.models import MusicSegment
from worker.subprocess_flags import no_window_creationflags

logger = logging.getLogger("music.detector")
FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")

# YAMNet timing (AudioSet model): 0.96 s inference window, 0.48 s hop.
YAMNET_HOP_SEC = 0.48
YAMNET_WINDOW_SEC = 0.96
# Notebook candidate thresholds.
YAMNET_WINDOW_SEC_SUMMARY = 4.0
YAMNET_STEP_SEC_SUMMARY = 2.0
YAMNET_MUSIC_THRESHOLD = 0.20
YAMNET_SPEECH_RATIO = 0.90
YAMNET_MERGE_GAP_SEC = 2.5

_YAMNET_MODEL_URL = "https://tfhub.dev/google/yamnet/1"

# Lazy singleton: the model is ~17 MB and takes seconds to load.
_yamnet_model = None
_yamnet_label_indexes: tuple[list[int], list[int]] | None = None


class MusicDetectorUnavailable(RuntimeError):
    """YAMNet (TensorFlow / model weights) is not available in this environment."""


def extract_full_audio(video_path: str, output_wav_path: str | None = None) -> str:
    """Extracts high quality 16kHz mono WAV suitable for YAMNet and audio fingerprinting."""
    vid = Path(video_path)
    if not vid.exists():
        raise FileNotFoundError(f"Video not found: {video_path}")

    out_path = output_wav_path or str(vid.with_suffix(".wav"))
    cmd = [
        FFMPEG_BIN,
        "-y",
        "-i", str(vid),
        "-vn",
        "-ac", "1",
        "-ar", "16000",
        out_path
    ]
    subprocess.run(cmd, capture_output=True, check=True, creationflags=no_window_creationflags())
    return out_path


def _normalise_label(label: str) -> str:
    return " ".join(label.strip().lower().split())


MUSIC_LABELS = {
    "music",
    "musical instrument",
    "singing",
}

SPEECH_LABELS = {
    "speech",
    "conversation",
    "narration, monologue",
    "speech synthesizer",
    "inside, public space",
}


def label_bucket(label: str) -> str:
    """Bucket a YAMNet (AudioSet) display name as music, speech or other."""
    x = _normalise_label(label)
    if x in MUSIC_LABELS or "music" in x or "singing" in x or "musical instrument" in x:
        return "music"
    if (
        x in SPEECH_LABELS
        or "speech" in x
        or "conversation" in x
        or "narration" in x
        or "talking" in x
    ):
        return "speech"
    return "other"


def _read_class_names(class_map_path) -> list[str]:
    with open(class_map_path, newline="", encoding="utf-8") as f:
        return [row["display_name"] for row in csv.DictReader(f)]


def _load_yamnet():
    """Load YAMNet once and cache it (plus the music/speech label indexes)."""
    global _yamnet_model, _yamnet_label_indexes
    if _yamnet_model is not None and _yamnet_label_indexes is not None:
        return _yamnet_model, _yamnet_label_indexes

    try:
        import tensorflow_hub as hub
    except Exception as exc:  # ImportError, DLL load failure, ...
        raise MusicDetectorUnavailable(
            f"tensorflow_hub is not available: {type(exc).__name__}: {exc}"
        ) from exc

    try:
        model = hub.load(_YAMNET_MODEL_URL)
        class_map_path = model.class_map_path().numpy().decode("utf-8")
        class_names = _read_class_names(class_map_path)
    except Exception as exc:
        raise MusicDetectorUnavailable(
            f"YAMNet model could not be loaded from {_YAMNET_MODEL_URL}: "
            f"{type(exc).__name__}: {exc}"
        ) from exc

    music_idx = [i for i, name in enumerate(class_names) if label_bucket(name) == "music"]
    speech_idx = [i for i, name in enumerate(class_names) if label_bucket(name) == "speech"]
    if not music_idx:
        raise MusicDetectorUnavailable("YAMNet class map has no music labels")

    _yamnet_model = model
    _yamnet_label_indexes = (music_idx, speech_idx)
    logger.info(
        "YAMNet loaded: %d classes, %d music labels, %d speech labels",
        len(class_names), len(music_idx), len(speech_idx),
    )
    return _yamnet_model, _yamnet_label_indexes


def scan_audio_with_yamnet(wav_path: str) -> list[dict]:
    """Run YAMNet over the whole wav; one row per 0.48 s hop.

    Row: {"start_sec", "end_sec", "music_score", "speech_score", "music_net"}.
    """
    model, (music_idx, speech_idx) = _load_yamnet()

    try:
        import librosa
        import numpy as np
        import tensorflow as tf
    except Exception as exc:
        raise MusicDetectorUnavailable(
            f"audio/tensorflow imports failed: {type(exc).__name__}: {exc}"
        ) from exc

    try:
        waveform, _sr = librosa.load(wav_path, sr=16000, mono=True)
        waveform_tf = tf.convert_to_tensor(waveform, dtype=tf.float32)
        scores, _embeddings, _spectrogram = model(waveform_tf)
        scores = np.asarray(scores)
    except Exception as exc:
        raise MusicDetectorUnavailable(
            f"YAMNet inference failed: {type(exc).__name__}: {exc}"
        ) from exc

    if scores.size == 0:
        return []

    music_scores = scores[:, music_idx].max(axis=1)
    speech_scores = scores[:, speech_idx].max(axis=1) if speech_idx else np.zeros(len(scores))

    rows: list[dict] = []
    for i in range(len(scores)):
        music = float(music_scores[i])
        speech = float(speech_scores[i])
        rows.append({
            "start_sec": round(i * YAMNET_HOP_SEC, 3),
            "end_sec": round(i * YAMNET_HOP_SEC + YAMNET_WINDOW_SEC, 3),
            "music_score": music,
            "speech_score": speech,
            "music_net": max(0.0, music - speech),
        })
    return rows


def _window_summary(
    frames: list[dict],
    window_sec: float = YAMNET_WINDOW_SEC_SUMMARY,
    step_sec: float = YAMNET_STEP_SEC_SUMMARY,
    music_threshold: float = YAMNET_MUSIC_THRESHOLD,
) -> list[dict]:
    """Average frame scores into 4 s windows; flag music candidates (notebook rule)."""
    if not frames:
        return []
    duration = float(frames[-1]["end_sec"])
    windows: list[dict] = []
    start = 0.0
    while start < duration:
        end = min(start + window_sec, duration)
        overlap = [f for f in frames if f["start_sec"] < end and f["end_sec"] > start]
        if overlap:
            music = sum(f["music_score"] for f in overlap) / len(overlap)
            speech = sum(f["speech_score"] for f in overlap) / len(overlap)
            is_music = (music >= music_threshold) and (music >= speech * YAMNET_SPEECH_RATIO)
            windows.append({
                "start_sec": round(start, 2),
                "end_sec": round(end, 2),
                "music_score": round(music, 3),
                "speech_score": round(speech, 3),
                "is_music_candidate": bool(is_music),
            })
        start += step_sec
    return windows


def _merge_candidate_windows(windows: list[dict], gap_tolerance: float = YAMNET_MERGE_GAP_SEC) -> list[dict]:
    """Merge candidate windows separated by <= gap_tolerance seconds."""
    candidates = sorted((w for w in windows if w.get("is_music_candidate")), key=lambda w: w["start_sec"])
    if not candidates:
        return []

    def _new(item: dict) -> dict:
        return {
            "start_sec": float(item["start_sec"]),
            "end_sec": float(item["end_sec"]),
            "music_scores": [float(item["music_score"])],
            "speech_scores": [float(item["speech_score"])],
            "speech_dominant": int(float(item["speech_score"]) >= float(item["music_score"])),
        }

    merged: list[dict] = []
    current: dict | None = None
    for row in candidates:
        if current is None:
            current = _new(row)
            continue
        gap = float(row["start_sec"]) - current["end_sec"]
        if gap <= gap_tolerance:
            current["end_sec"] = max(current["end_sec"], float(row["end_sec"]))
            current["music_scores"].append(float(row["music_score"]))
            current["speech_scores"].append(float(row["speech_score"]))
            current["speech_dominant"] += int(float(row["speech_score"]) >= float(row["music_score"]))
        else:
            merged.append(current)
            current = _new(row)
    if current:
        merged.append(current)

    results: list[dict] = []
    for item in merged:
        count = len(item["music_scores"])
        results.append({
            "start_sec": round(item["start_sec"], 2),
            "end_sec": round(item["end_sec"], 2),
            "duration_sec": round(item["end_sec"] - item["start_sec"], 2),
            "music_score": round(sum(item["music_scores"]) / count, 3),
            "speech_score": round(sum(item["speech_scores"]) / count, 3),
            "speech_overlap_ratio": round(item["speech_dominant"] / count, 3),
        })
    return results


def detect_music_segments_yamnet(
    wav_path: str,
    confidence_threshold: float = YAMNET_MUSIC_THRESHOLD,
    min_segment_sec: float = 1.0
) -> list[MusicSegment]:
    """
    Scans the entire audio track using YAMNet audio classification.
    Identifies candidate music intervals without fixed-position assumptions.

    Raises MusicDetectorUnavailable when TensorFlow or the model is missing.
    """
    logger.info("YAMNet scanning full audio track: %s", wav_path)
    frames = scan_audio_with_yamnet(wav_path)
    windows = _window_summary(frames, music_threshold=confidence_threshold)
    merged = _merge_candidate_windows(windows)

    segments: list[MusicSegment] = []
    for item in merged:
        if item["duration_sec"] < min_segment_sec:
            continue
        segments.append(MusicSegment(
            start_sec=item["start_sec"],
            end_sec=item["end_sec"],
            confidence=round(min(1.0, max(0.0, item["music_score"])), 3),
            speech_overlap_ratio=item["speech_overlap_ratio"],
        ))
    logger.info("YAMNet found %d music candidate segment(s)", len(segments))
    return segments


def rank_candidate_segments(segments: list[MusicSegment]) -> list[MusicSegment]:
    """
    Ranks segments per Master Spec §9:
    music confidence -> continuous duration -> low speech dominance -> position tie-breaker.
    """
    return sorted(
        segments,
        key=lambda s: (s.confidence, s.duration_sec, -s.speech_overlap_ratio),
        reverse=True
    )
