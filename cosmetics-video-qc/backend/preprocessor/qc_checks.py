"""preprocessor/qc_checks.py — the deterministic QC checks that may raise an issue.

P5 Part 1. The rule for this whole module:

    if an editor would not change the video because of it, it is not an issue.

So every check here measures the file with ffmpeg/ffprobe/numpy or reuses a
measurement the pipeline already made (``artifacts.audio``,
``artifacts.quality``, the preprocessor duration). Nothing is guessed, nothing is
asked of a model, and a check that cannot run adds the warning
``qc_check_unavailable`` — it never fails the job and never invents a number.

The output is a list of QCIssue objects (frozen dataclasses owned by this module).
Only ``preprocessor/issue_gate.py`` decides which of them become issues, and it
keeps only registered, enabled checks in ``backend/qc_thresholds.json`` with
``evidence.status == "measured"``. The gate is also the only place that checks
the type identity and the only place that turns a QCIssue into a plain dict.

Each QCIssue:
    {check_id, title, severity, category, description,
     timestamp_start, timestamp_end, evidence: {status: "measured", values: {...}}}

``source`` is NOT a field: :meth:`QCIssue.as_issue` always writes the constant
:data:`QC_SOURCE` (``"qc_check"``), so no caller can claim another provenance.

``description`` is ONE plain English sentence with the measured value, the
threshold and the range when there is one. It may never contain non-Latin
characters (a Sinhala quote is shown as "[Sinhala text]" plus the time).
"""

from __future__ import annotations

import copy
import json
import logging
import math
import os
import re
import subprocess
import time
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from agents.rules_compat import (
    canonical_platform,
    duration_limit_sec,
    duration_limits,
    load_compat_rules,
)
from worker.subprocess_flags import no_window_creationflags

logger = logging.getLogger("preprocessor.qc_checks")

BACKEND_ROOT = Path(__file__).resolve().parent.parent
THRESHOLDS_PATH = BACKEND_ROOT / "qc_thresholds.json"

FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")
FFPROBE_BIN = os.getenv("FFPROBE_PATH", "ffprobe")

PROBE_TIMEOUT_SEC = 120
FILTER_TIMEOUT_SEC = 900

# The exact token the gate and the harness look for.
UNAVAILABLE_WARNING = "qc_check_unavailable"

# P5 ISSUES fix: the one provenance a QC issue can have. It is a constant, never a
# field: ``as_issue`` writes it, so a QCIssue cannot be built with another source.
QC_SOURCE = "qc_check"

# Order matters only for how the issues are listed in the report.
CHECK_ORDER = (
    "hard_clipping",
    "true_peak_headroom",
    "loudness_range",
    "silence",
    "stream_length_mismatch",
    "black_frames",
    "freeze_frames",
    "aspect_ratio",
    "resolution",
    "sustained_soft",
    "stutter",
    "bitrate_low",
    "compression_artifacts",
    "noise_high",
    "exposure_clipping",
    "frame_repeats",
    "duration_limit",
    # P5 TEXT Part 2 (on-screen text).
    "text_cutoff",
    "spelling_catalog",
    "sinhala_spelling",
    "sinhala_unjoined",
    "contact_mismatch",
    "watermark",
    "text_too_small",
    "safe_zone",
)

# Listed but disabled (see qc_thresholds.json for why each one is off).
DISABLED_CHECK_IDS = (
    "copyright_music", "price", "cta", "logo", "text_too_small", "safe_zone",
)


class CheckUnavailable(RuntimeError):
    """The measurement this check needs is not available; say so, never guess."""


# --------------------------------------------------------------------------- #
# the issue type
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class QCIssue:
    """One measured QC check result.

    P5 ISSUES fix: ``run_qc_checks`` returns these objects and nothing else, and
    ``preprocessor/issue_gate.assemble_issues`` is the ONLY code that checks this
    type identity (exactly this type: a subclass is not trusted either). The gate
    then serializes the issue with :meth:`as_issue`, so the report, the PDF, the
    history and the Analyzer hold plain dicts only — including after a JSON
    round-trip (a saved issue is never a QCIssue again).

    There is no ``source`` field: :meth:`as_issue` always writes ``QC_SOURCE``.
    """

    check_id: str
    title: str
    severity: str
    category: str
    description: str
    evidence: dict[str, Any] = field(default_factory=dict)
    timestamp_start: float | None = None
    timestamp_end: float | None = None
    confidence: float | None = None
    recommendation: str = ""

    def as_issue(self) -> dict[str, Any]:
        """The plain issue dict that is stored, saved as JSON and displayed."""
        evidence = self.evidence if isinstance(self.evidence, dict) else {}
        values = evidence.get("values")
        return {
            "source": QC_SOURCE,
            "check_id": self.check_id,
            "title": self.title,
            "severity": self.severity,
            "category": self.category,
            "description": self.description,
            "timestamp_start": self.timestamp_start,
            "timestamp_end": self.timestamp_end,
            "evidence": {
                "status": str(evidence.get("status") or ""),
                "values": dict(values) if isinstance(values, dict) else {},
            },
            "confidence": self.confidence,
            "recommendation": self.recommendation,
        }


# --------------------------------------------------------------------------- #
# configuration
# --------------------------------------------------------------------------- #
def load_thresholds(path: str | Path | None = None) -> dict[str, Any]:
    """Read ``qc_thresholds.json``. A missing or broken file raises: no rules, no issues."""
    target = Path(path) if path else THRESHOLDS_PATH
    with open(target, encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict) or not isinstance(data.get("checks"), dict):
        raise ValueError(f"{target} has no 'checks' object")
    if path is None:
        _apply_company_profile(data)
    return data


def _apply_company_profile(data: dict[str, Any]) -> None:
    """Replace the original company's contacts, phrases and catalogues with this company's."""
    from config.company_profile import get_profile

    profile = get_profile()
    if profile is None:
        return

    def strings(key: str) -> list[str]:
        return [str(value) for value in profile.get(key) or [] if str(value or "").strip()]

    contacts = dict(data.get("allowed_contacts") or {})
    contacts["websites"] = strings("websites")
    contacts["phones"] = strings("phones")
    contacts["own_watermark_texts"] = strings("own_watermark_texts")
    data["allowed_contacts"] = contacts
    data["approved_phrases"] = strings("approved_phrases")
    data["catalogues"] = {"brand": strings("brand_catalog"), "term": strings("term_catalog")}


def check_config(check_id: str, config: dict[str, Any] | None = None) -> dict[str, Any]:
    """One check's entry (enabled, severity, thresholds, title)."""
    data = config if config is not None else load_thresholds()
    entry = (data.get("checks") or {}).get(check_id)
    if not isinstance(entry, dict):
        raise CheckUnavailable(f"{check_id} is not in qc_thresholds.json")
    return entry


def is_enabled(check_id: str, config: dict[str, Any] | None = None) -> bool:
    try:
        return bool(check_config(check_id, config).get("enabled"))
    except (CheckUnavailable, OSError, ValueError):
        return False


# RUN 2 / W8: the ONLY checks a job may opt into. A name outside this set is
# ignored, so a typo or a hostile payload cannot enable an arbitrary check (or one
# with no thresholds). These are certified safe: true_peak_headroom is measure-only
# and duration_limit is a pure integer comparison.
OPTIONAL_CHECKS: tuple[str, ...] = ("true_peak_headroom", "duration_limit")


def resolve_job_config(
    selected: Any,
    base: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Return a per-job copy of the thresholds with ONLY ``selected`` enabled.

    ``selected=None`` means "no per-job selection": every check keeps exactly the
    global setting, which is the behaviour every existing caller has. A selection
    is intersected with ``OPTIONAL_CHECKS``, so nothing outside that allow-list can
    ever be turned on by a job. A globally disabled check stays disabled unless it
    is explicitly selected AND allowed.

    The copy is deep enough that mutating ``checks`` cannot touch the caller's dict.
    """
    config = copy.deepcopy(base) if isinstance(base, dict) else load_thresholds()
    checks = config.get("checks")
    if not isinstance(checks, dict):
        return config
    if selected is None:
        return config

    wanted = {str(value).strip() for value in selected} if isinstance(selected, (list, tuple, set)) else set()
    allowed = wanted.intersection(OPTIONAL_CHECKS)
    for check_id, entry in checks.items():
        if not isinstance(entry, dict):
            continue
        if check_id in OPTIONAL_CHECKS:
            entry["enabled"] = check_id in allowed
        # Every other check keeps its global value.
    return config


def optional_check_snapshot(config: dict[str, Any] | None) -> dict[str, Any]:
    """The allow-listed checks and their state, for the report and the history.

    Saved into ``artifacts`` so a later re-validation reads the state the job
    actually ran with, instead of today's global file.
    """
    checks = (config or {}).get("checks") if isinstance(config, dict) else None
    snapshot: dict[str, Any] = {}
    for check_id in OPTIONAL_CHECKS:
        entry = (checks or {}).get(check_id) if isinstance(checks, dict) else None
        snapshot[check_id] = bool(isinstance(entry, dict) and entry.get("enabled"))
    return snapshot


def _thresholds(entry: dict[str, Any]) -> dict[str, Any]:
    values = entry.get("thresholds")
    return values if isinstance(values, dict) else {}


def _number(values: dict[str, Any], key: str, default: float) -> float:
    raw = values.get(key, default)
    try:
        number = float(raw)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


# --------------------------------------------------------------------------- #
# text
# --------------------------------------------------------------------------- #
def _is_latin(character: str) -> bool:
    """ASCII or a Latin script letter (so "e" with an accent stays, Sinhala does not)."""
    if character.isascii():
        return True
    return "LATIN" in unicodedata.name(character, "")


def latin_only(text: Any) -> str:
    """Replace every non-Latin run with "[Sinhala text]"; no issue text is non-Latin."""
    pieces: list[str] = []
    foreign: list[str] = []
    for character in str(text or ""):
        if _is_latin(character):
            if foreign:
                pieces.append("[Sinhala text]")
                foreign = []
            pieces.append(character)
        else:
            foreign.append(character)
    if foreign:
        pieces.append("[Sinhala text]")
    return "".join(pieces)


_SINHALA_RE = re.compile(r"[\u0D80-\u0DFF]")
_ZWJ_ZWNJ_RE = re.compile(r"[\u200C\u200D]")
# The joiner after a hal kirima and before a consonant is PART OF THE SPELLING: it is
# what makes the joined letters of "prashna" or "avashyatha". Only the others are noise.
_STRAY_JOINER_RE = re.compile(r"\u200C|(?<!\u0DCA)\u200D|\u200D(?![\u0D9A-\u0DC6])")
_NON_LATIN_RUN_RE = re.compile(r"[^\x00-\x7F\u00C0-\u024F\u1E00-\u1EFF]+")


def has_sinhala(text: Any) -> bool:
    return bool(_SINHALA_RE.search(str(text or "")))


def normalise_sinhala(text: Any) -> str:
    """Clean Sinhala text that is still spelled correctly (joined letters stay joined)."""
    cleaned = unicodedata.normalize("NFC", str(text or ""))
    cleaned = _STRAY_JOINER_RE.sub("", cleaned)
    return " ".join(cleaned.split())


def sinhala_match_key(text: Any) -> str:
    """For COMPARING only: no joiners, so one line read with and without them is equal.

    Never show this text or send it to a model: without its joiner a correct word is
    a misspelled one.
    """
    return " ".join(_ZWJ_ZWNJ_RE.sub("", normalise_sinhala(text)).split())


def extract_latin_tokens(text: Any) -> str:
    raw = str(text or "")
    cleaned = _NON_LATIN_RUN_RE.sub(" ", raw)
    return " ".join(cleaned.split())


def has_non_latin(text: Any) -> bool:
    return any(not _is_latin(character) for character in str(text or ""))


# --------------------------------------------------------------------------- #
# candidate helper
# --------------------------------------------------------------------------- #
def _candidate(
    check_id: str,
    entry: dict[str, Any],
    description: str,
    values: dict[str, Any],
    *,
    title: str | None = None,
    category: str = "visual",
    timestamp_start: float | None = None,
    timestamp_end: float | None = None,
    allow_non_latin: bool = False,
) -> QCIssue:
    severity = str(entry.get("severity") or "recommended").strip().upper()
    if severity not in ("MUST_FIX", "RECOMMENDED"):
        severity = "RECOMMENDED"
    raw_title = str(title or entry.get("title") or check_id)
    raw_desc = " ".join(str(description).split())
    return QCIssue(
        check_id=check_id,
        title=raw_title if allow_non_latin else latin_only(raw_title),
        severity=severity,
        category=category,
        description=raw_desc if allow_non_latin else latin_only(raw_desc),
        evidence={"status": "measured", "values": values},
        timestamp_start=timestamp_start,
        timestamp_end=timestamp_end,
    )


def _seconds(value: Any) -> str:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return "unknown"
    return f"{number:.1f} s"


# --------------------------------------------------------------------------- #
# ffprobe / ffmpeg plumbing
# --------------------------------------------------------------------------- #
def _run(command: list[str], timeout: int = PROBE_TIMEOUT_SEC) -> subprocess.CompletedProcess:
    return subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        creationflags=no_window_creationflags(),
    )


def probe_media(video_path: str | Path) -> dict[str, Any]:
    """Container + first video/audio stream facts. Raises CheckUnavailable."""
    command = [
        FFPROBE_BIN, "-v", "error", "-show_entries",
        "stream=index,codec_type,width,height,duration,sample_rate,channels:format=duration",
        "-of", "json", str(video_path),
    ]
    try:
        completed = _run(command)
    except (OSError, subprocess.SubprocessError) as exc:
        raise CheckUnavailable(f"ffprobe could not run ({type(exc).__name__})") from exc
    if completed.returncode != 0:
        raise CheckUnavailable("ffprobe could not read the file")
    try:
        payload = json.loads(completed.stdout or "{}")
    except json.JSONDecodeError as exc:
        raise CheckUnavailable("ffprobe output was not JSON") from exc

    streams = [s for s in (payload.get("streams") or []) if isinstance(s, dict)]
    video = next((s for s in streams if s.get("codec_type") == "video"), {})
    audio = next((s for s in streams if s.get("codec_type") == "audio"), {})
    container_duration = _to_float((payload.get("format") or {}).get("duration"))
    return {
        "width": int(video.get("width") or 0),
        "height": int(video.get("height") or 0),
        "duration": container_duration or _to_float(video.get("duration")) or 0.0,
        "video_duration": _to_float(video.get("duration")),
        "audio_duration": _to_float(audio.get("duration")),
        "has_audio": bool(audio),
        "sample_rate": int(_to_float(audio.get("sample_rate")) or 0),
        "channels": int(_to_float(audio.get("channels")) or 0),
    }


def _to_float(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _duration_rules() -> dict[str, Any]:
    """The rules the duration limits resolve against (disk-only, W1)."""
    return load_compat_rules()


def _filter_stderr(video_path: str | Path, filter_args: list[str]) -> str:
    """Run an ffmpeg analysis filter over the file and return its stderr."""
    command = [FFMPEG_BIN, "-hide_banner", "-nostats", "-i", str(video_path), *filter_args,
               "-f", "null", "-"]
    try:
        completed = _run(command, timeout=FILTER_TIMEOUT_SEC)
    except (OSError, subprocess.SubprocessError) as exc:
        raise CheckUnavailable(f"ffmpeg could not run ({type(exc).__name__})") from exc
    if completed.returncode != 0 and not completed.stderr:
        raise CheckUnavailable("ffmpeg produced no analysis output")
    return completed.stderr or ""


_SILENCE_START = re.compile(r"silence_start:\s*(-?[0-9.]+)")
_SILENCE_END = re.compile(r"silence_end:\s*(-?[0-9.]+)")
_BLACK_RANGE = re.compile(
    r"black_start:\s*(-?[0-9.]+)\s+black_end:\s*(-?[0-9.]+)\s+black_duration:\s*(-?[0-9.]+)"
)
_FREEZE_START = re.compile(r"freeze_start:\s*(-?[0-9.]+)")
_FREEZE_END = re.compile(r"freeze_end:\s*(-?[0-9.]+)")
_FREEZE_DURATION = re.compile(r"freeze_duration:\s*(-?[0-9.]+)")


def parse_silences(stderr: str) -> list[tuple[float, float]]:
    """``silencedetect`` stderr -> [(start, end)]; an unterminated silence runs to the end."""
    ranges: list[tuple[float, float]] = []
    pending: float | None = None
    for line in stderr.splitlines():
        start = _SILENCE_START.search(line)
        if start:
            pending = float(start.group(1))
            continue
        end = _SILENCE_END.search(line)
        if end and pending is not None:
            ranges.append((pending, float(end.group(1))))
            pending = None
    if pending is not None:
        ranges.append((pending, float("inf")))
    return ranges


def parse_blacks(stderr: str) -> list[tuple[float, float, float]]:
    """``blackdetect`` stderr -> [(start, end, duration)]."""
    return [
        (float(m.group(1)), float(m.group(2)), float(m.group(3)))
        for m in _BLACK_RANGE.finditer(stderr or "")
    ]


def parse_freezes(stderr: str) -> list[tuple[float, float]]:
    """``freezedetect`` stderr -> [(start, duration)]."""
    ranges: list[tuple[float, float]] = []
    start: float | None = None
    duration: float | None = None
    for line in stderr.splitlines():
        found_start = _FREEZE_START.search(line)
        if found_start:
            start = float(found_start.group(1))
            duration = None
            continue
        found_duration = _FREEZE_DURATION.search(line)
        if found_duration:
            duration = float(found_duration.group(1))
            continue
        found_end = _FREEZE_END.search(line)
        if found_end and start is not None:
            end = float(found_end.group(1))
            length = duration if duration is not None else max(end - start, 0.0)
            ranges.append((round(start, 3), round(length, 3)))
            start = duration = None
    if start is not None:
        length = duration if duration is not None else 0.0
        ranges.append((round(start, 3), round(length, 3)))
    return ranges


# --------------------------------------------------------------------------- #
# audio: native-rate decode and hard clipping
# --------------------------------------------------------------------------- #
def decode_native_audio(video_path: str | Path, sample_rate: int, channels: int) -> np.ndarray:
    """Decode the first audio stream at its NATIVE sample rate and channel count.

    No ``-ar`` and no ``-ac``: the samples are what the file really holds, so a
    clipped channel stays clipped and is never hidden by a mono downmix.
    Returns a float32 array shaped (frames, channels).
    """
    command = [
        FFMPEG_BIN, "-v", "error", "-i", str(video_path),
        "-map", "0:a:0", "-acodec", "pcm_f32le", "-f", "f32le", "-",
    ]
    try:
        completed = subprocess.run(
            command, capture_output=True, timeout=FILTER_TIMEOUT_SEC,
            creationflags=no_window_creationflags(),
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise CheckUnavailable(f"ffmpeg could not decode the audio ({type(exc).__name__})") from exc
    if completed.returncode != 0:
        raise CheckUnavailable("ffmpeg could not decode the audio")
    samples = np.frombuffer(completed.stdout, dtype="<f4")
    if samples.size == 0:
        raise CheckUnavailable("the audio stream decoded to no samples")
    width = max(int(channels or 1), 1)
    usable = (samples.size // width) * width
    samples = samples[:usable]
    return samples.reshape(-1, width)


def clip_events(channel: np.ndarray, sample_rate: int, *,
                plateau_min_samples: int = 3,
                sample_abs: float = 0.999,
                plateau_span: float = 0.002) -> list[tuple[float, int]]:
    """Flat full-scale plateaus: >= N consecutive |x| >= sample_abs with max-min <= span.

    One plateau is one clip event. Returns [(start_seconds, sample_count)].
    """
    if channel.size == 0 or sample_rate <= 0:
        return []
    hot = np.abs(channel) >= float(sample_abs)
    if not bool(hot.any()):
        return []
    events: list[tuple[float, int]] = []
    index = 0
    total = int(hot.size)
    while index < total:
        if not hot[index]:
            index += 1
            continue
        start = index
        while index < total and hot[index]:
            index += 1
        run = channel[start:index]
        if run.size < plateau_min_samples:
            continue
        if float(run.max()) - float(run.min()) <= float(plateau_span):
            events.append((start / float(sample_rate), int(run.size)))
    return events


def channel_name(index: int, channels: int) -> str:
    """The name the editor reads: left/right for stereo, a number otherwise."""
    if channels <= 1:
        return "the only channel"
    if channels == 2:
        return "left channel" if index == 0 else "right channel"
    return f"channel {index + 1}"


def measure_clipping(video_path: str | Path, thresholds: dict[str, Any] | None = None) -> dict[str, Any]:
    """Per-channel clip-event counts (the measurement the hard_clipping check and eval print)."""
    values = thresholds or {}
    media = probe_media(video_path)
    if not media["has_audio"]:
        raise CheckUnavailable("the file has no audio stream")
    channels = media["channels"] or 1
    sample_rate = media["sample_rate"]
    if not sample_rate:
        raise CheckUnavailable("ffprobe did not report the audio sample rate")
    samples = decode_native_audio(video_path, sample_rate, channels)
    per_channel = []
    for index in range(samples.shape[1]):
        events = clip_events(
            samples[:, index], sample_rate,
            plateau_min_samples=int(_number(values, "plateau_min_samples", 3)),
            sample_abs=_number(values, "sample_abs", 0.999),
            plateau_span=_number(values, "plateau_span", 0.002),
        )
        per_channel.append({
            "channel": channel_name(index, samples.shape[1]),
            "events": len(events),
            "first_sec": round(events[0][0], 3) if events else None,
            "event_seconds": [round(start, 3) for start, _count in events[:20]],
        })
    return {
        "sample_rate": sample_rate,
        "channels": int(samples.shape[1]),
        "per_channel": per_channel,
        "seconds": round(samples.shape[0] / float(sample_rate), 3),
    }


# --------------------------------------------------------------------------- #
# shared context: reuse the measurements the pipeline already made
# --------------------------------------------------------------------------- #
class _Context:
    """Everything the checks need, measured at most once per run."""

    def __init__(self, video_path: str | Path, artifacts: dict[str, Any] | None,
                 config: dict[str, Any]):
        self.video_path = str(video_path)
        self.artifacts = artifacts or {}
        self.config = config
        self._media: dict[str, Any] | None = None
        self._overlays: dict[str, list[dict[str, Any]]] = {}
        self._scene_tracks: list[dict[str, Any]] | None = None
        self._own_watermark_info: dict[str, Any] | None = None
        self.scene_findings_emitted: int = 0
        self.suppression_counts: dict[str, int] = {
            "dictionary": 0,
            "approved_phrase": 0,
            "fragment": 0,
        }

    @property
    def media(self) -> dict[str, Any]:
        if self._media is None:
            self._media = probe_media(self.video_path)
        return self._media

    @property
    def duration(self) -> float | None:
        """The preprocessor's duration first (already measured), then ffprobe."""
        for source in (
            (self.artifacts.get("preprocessor") or {}).get("duration_sec"),
            (self.artifacts.get("quality") or {}).get("duration"),
        ):
            number = _to_float(source)
            if number and number > 0:
                return number
        number = _to_float(self.media.get("duration"))
        return number if number and number > 0 else None

    def quality_metric(self, metric_id: str) -> dict[str, Any] | None:
        metrics = (self.artifacts.get("quality") or {}).get("metrics") or []
        for metric in metrics:
            if isinstance(metric, dict) and metric.get("id") == metric_id:
                return metric
        return None

    def audio_loudness(self) -> dict[str, Any]:
        loudness = (self.artifacts.get("audio") or {}).get("loudness")
        return loudness if isinstance(loudness, dict) else {}

    def entry(self, check_id: str) -> dict[str, Any]:
        return check_config(check_id, self.config)

    def ignore_windows(self) -> tuple[float, float]:
        intro = _number(self.config, "intro_ignore_sec", 1.0)
        outro = _number(self.config, "outro_ignore_sec", 3.0)
        return max(intro, 0.0), max(outro, 0.0)

    # P5 TEXT Part 2: the on-screen text facts and the overlay tracks built from
    # them. Both are computed at most once per run.
    def ocr_facts(self) -> dict[str, Any]:
        facts = self.artifacts.get("ocr")
        return facts if isinstance(facts, dict) else {}

    def overlays(self, key: str = "texts") -> list[dict[str, Any]]:
        if key not in self._overlays:
            self._overlays[key] = build_overlays(self.ocr_facts(), key)
        return self._overlays[key]

    def scene_tracks(self) -> list[dict[str, Any]]:
        if self._scene_tracks is None:
            self._scene_tracks = build_overlays(self.ocr_facts(), "texts", text_kind="scene")
        return self._scene_tracks

    def scene_text_config(self) -> dict[str, Any]:
        cfg = self.config.get("scene_text")
        return cfg if isinstance(cfg, dict) else {}

    def own_watermark_info(self) -> dict[str, Any]:
        if self._own_watermark_info is None:
            contacts = self.config.get("allowed_contacts")
            raw_lines = contacts.get("own_watermark_texts") if isinstance(contacts, dict) else None
            lines = [str(item).strip() for item in (raw_lines or []) if str(item or "").strip()]
            facts = self.ocr_facts()
            duration: float | None = None
            if lines and facts.get("texts"):
                try:
                    duration = self.duration
                except Exception:
                    duration = None
            info = _detect_own_watermark(facts, lines, duration)
            skip_keys = info["skip_keys"]
            if skip_keys:
                filtered_texts = [
                    entry for entry in (facts.get("texts") or [])
                    if not isinstance(entry, dict) or _obs_identity(entry) not in skip_keys
                ]
                tracks = build_overlays({**facts, "texts": filtered_texts}, "texts")
                skipped = info["skipped"]
                logger.info(
                    "QC own-watermark suppression: skipped=%d lines=%s timestamps=%s texts=%s",
                    skipped["count"],
                    skipped["matched_lines"],
                    skipped["timestamps"],
                    skipped["texts"],
                )
            else:
                tracks = self.overlays("texts")
            info["tracks"] = tracks
            self._own_watermark_info = info
        return self._own_watermark_info

    def text_overlays_without_own_watermark(self) -> list[dict[str, Any]]:
        return self.own_watermark_info()["tracks"]

    def own_watermark_skipped(self) -> dict[str, Any]:
        return self.own_watermark_info()["skipped"]


def _overlap(start: float, end: float, low: float, high: float) -> float:
    """Seconds of [start, end] inside [low, high]."""
    return max(0.0, min(end, high) - max(start, low))


# --------------------------------------------------------------------------- #
# 1-2. audio: hard clipping and true peak
# --------------------------------------------------------------------------- #
def check_hard_clipping(context: _Context) -> list[QCIssue]:
    """5+ flat full-scale plateaus on one channel is a defect; the channel is named."""
    entry = context.entry("hard_clipping")
    values = _thresholds(entry)
    min_events = int(_number(values, "min_events", 5))
    measured = measure_clipping(context.video_path, values)
    issues: list[QCIssue] = []
    for row in measured["per_channel"]:
        if row["events"] < min_events:
            continue
        issues.append(_candidate(
            "hard_clipping", entry,
            f"The {row['channel']} has {row['events']} hard-clipped plateaus "
            f"({min_events} or more is a defect), the first at {row['first_sec']:.1f} s.",
            {
                "channel": row["channel"],
                "events": row["events"],
                "min_events": min_events,
                "first_sec": row["first_sec"],
                "sample_rate": measured["sample_rate"],
                "channels": measured["channels"],
            },
            category="audio",
            timestamp_start=row["first_sec"],
        ))
    return issues


def check_true_peak_headroom(context: _Context) -> list[QCIssue]:
    """True peak above the ceiling (default -1.0 dBTP, the standard delivery limit).

    Measured dBTP values are negative (a sample near full scale is about -0.1), so a
    POSITIVE ceiling can never be exceeded and the check would silently never fire.
    RUN 4 / Step 7 fixed the config from +1.0 to -1.0 for that reason.
    """
    entry = context.entry("true_peak_headroom")
    ceiling = _number(_thresholds(entry), "max_dbtp", -1.0)
    peak = _to_float(context.audio_loudness().get("true_peak_dbtp"))
    if peak is None:
        raise CheckUnavailable("the true peak was not measured")
    if peak <= ceiling:
        return []
    return [_candidate(
        "true_peak_headroom", entry,
        f"The true peak is {peak:+.1f} dBTP, above the {ceiling:+.1f} dBTP ceiling.",
        {"true_peak_dbtp": peak, "max_dbtp": ceiling},
        category="audio",
    )]


def check_loudness_range(context: _Context) -> list[QCIssue]:
    """Integrated loudness outside the delivery range."""
    entry = context.entry("loudness_range")
    values = _thresholds(entry)
    low = _number(values, "min_lufs", -17.0)
    high = _number(values, "max_lufs", -11.0)
    lufs = _to_float(context.audio_loudness().get("lufs_integrated"))
    if lufs is None:
        raise CheckUnavailable("integrated loudness was not measured")
    if low <= lufs <= high:
        return []
    side = "below" if lufs < low else "above"
    return [_candidate(
        "loudness_range", entry,
        f"Integrated loudness is {lufs:.1f} LUFS, {side} the {low:.0f} to {high:.0f} LUFS range.",
        {"lufs_integrated": lufs, "min_lufs": low, "max_lufs": high},
        category="audio",
    )]


def check_silence(context: _Context) -> list[QCIssue]:
    """Silence of 2 s or more, ignoring the intro and the outro (config)."""
    entry = context.entry("silence")
    values = _thresholds(entry)
    min_seconds = _number(values, "min_seconds", 2.0)
    noise = _number(values, "noise_db", -35)
    duration = context.duration
    if not context.media["has_audio"]:
        raise CheckUnavailable("the file has no audio stream")
    stderr = _filter_stderr(context.video_path, [
        "-af", f"silencedetect=noise={noise:g}dB:d={min_seconds:g}", "-vn",
    ])
    intro, outro = context.ignore_windows()
    issues: list[QCIssue] = []
    for start, end in parse_silences(stderr):
        if math.isinf(end):
            if duration is None:
                continue
            end = duration
        if duration is not None:
            end = min(end, duration)
        keep_from = intro
        keep_to = max(duration - outro, intro) if duration is not None else end
        if _overlap(start, end, keep_from, keep_to) < min_seconds:
            continue
        length = end - start
        issues.append(_candidate(
            "silence", entry,
            f"There is {length:.1f} s of silence from {start:.1f} s to {end:.1f} s "
            f"({min_seconds:.1f} s or more at {noise:g} dB is flagged, "
            f"ignoring the first {intro:.1f} s and the last {outro:.1f} s).",
            {
                "start_sec": round(start, 3),
                "end_sec": round(end, 3),
                "seconds": round(length, 3),
                "min_seconds": min_seconds,
                "noise_db": noise,
                "intro_ignore_sec": intro,
                "outro_ignore_sec": outro,
            },
            category="audio",
            timestamp_start=round(start, 3),
            timestamp_end=round(end, 3),
        ))
    return issues


def check_stream_length_mismatch(context: _Context) -> list[QCIssue]:
    """|audio - video| over 0.5 s; a missing audio stream only when audio is required."""
    entry = context.entry("stream_length_mismatch")
    max_diff = _number(_thresholds(entry), "max_diff_sec", 0.5)
    media = context.media
    if not media["has_audio"]:
        if not bool(context.config.get("audio_required", False)):
            return []
        required_entry = {**entry, "severity": "must_fix"}
        return [_candidate(
            "stream_length_mismatch", required_entry,
            "The file has no audio stream and audio is required for this delivery.",
            {"has_audio": False, "audio_required": True},
            title="Audio track is missing",
            category="audio",
        )]
    audio_seconds = media["audio_duration"]
    video_seconds = media["video_duration"] or media["duration"]
    if not audio_seconds or not video_seconds:
        raise CheckUnavailable("ffprobe did not report both stream lengths")
    difference = abs(audio_seconds - video_seconds)
    if difference <= max_diff:
        return []
    return [_candidate(
        "stream_length_mismatch", entry,
        f"The audio is {audio_seconds:.1f} s and the video {video_seconds:.1f} s, "
        f"a {difference:.1f} s difference (over the {max_diff:.1f} s limit).",
        {
            "audio_duration": round(audio_seconds, 3),
            "video_duration": round(video_seconds, 3),
            "difference": round(difference, 3),
            "max_diff_sec": max_diff,
        },
        category="audio",
    )]


# --------------------------------------------------------------------------- #
# 3-6. video: black, freeze, aspect, resolution
# --------------------------------------------------------------------------- #
_PTS_TIME = re.compile(r"pts_time:\s*(-?[0-9.]+)")
_YMAX = re.compile(r"lavfi\.signalstats\.YMAX=\s*([0-9.]+)")
BLACK_PROBE_FPS = 5.0
# ASSUMPTION: a frame whose brightest pixel is at or below 64/255 (25 %) carries no
# visible content. The owner's logo end card sits at 183-190 and its fade-out frame at 41.
DEFAULT_BLACK_CONTENT_LUMA_MAX = 64.0


def parse_ymax_samples(stderr: str) -> list[tuple[float, float]]:
    """``signalstats`` + ``metadata`` stderr -> [(pts_time, brightest pixel)]."""
    samples: list[tuple[float, float]] = []
    time_now: float | None = None
    for line in (stderr or "").splitlines():
        found_time = _PTS_TIME.search(line)
        if found_time:
            time_now = float(found_time.group(1))
            continue
        found_max = _YMAX.search(line)
        if found_max and time_now is not None:
            samples.append((time_now, float(found_max.group(1))))
            time_now = None
    return samples


def truly_black_runs(
    samples: list[tuple[float, float]],
    start: float,
    end: float,
    luma_max: float,
    step: float = 1.0 / BLACK_PROBE_FPS,
) -> list[tuple[float, float]]:
    """Runs inside [start, end] where every sampled frame is dark (brightest pixel <= luma_max).

    ``blackdetect`` counts a frame black when >98 % of its pixels are dark, so a dark card
    with a small bright logo is reported as black. This keeps only the frames with no content.
    Runs touching the first or last sample extend to the segment edge.
    """
    runs: list[tuple[float, float]] = []
    run_start: float | None = None
    last_time = start
    for index, (offset, brightest) in enumerate(samples):
        moment = start + offset
        if brightest <= luma_max:
            if run_start is None:
                run_start = start if index == 0 else moment
        elif run_start is not None:
            runs.append((run_start, moment))
            run_start = None
        last_time = moment
    if run_start is not None:
        runs.append((run_start, end if last_time + step >= end - 1e-6 else last_time + step))
    return [(a, min(b, end)) for a, b in runs if b > a]


def _black_content_runs(
    video_path: str | Path, start: float, end: float, luma_max: float,
) -> list[tuple[float, float]] | None:
    """Black runs of one blackdetect candidate with content frames removed; None if the probe fails."""
    try:
        stderr = _filter_stderr(video_path, [
            "-vf",
            f"trim=start={start:.3f}:end={end:.3f},setpts=PTS-STARTPTS,fps={BLACK_PROBE_FPS:g},"
            "signalstats,metadata=mode=print:key=lavfi.signalstats.YMAX",
            "-an",
        ])
    except CheckUnavailable:
        return None
    samples = parse_ymax_samples(stderr)
    if not samples:
        return None
    return truly_black_runs(samples, start, end, luma_max)


def measure_peak_brightness(video_path: str | Path, start: float, end: float) -> float | None:
    """Brightest pixel (0-255) seen in [start, end] at ~5 fps, or None if it cannot be measured."""
    if end is None or end <= start:
        end = start + 1.0
    try:
        stderr = _filter_stderr(video_path, [
            "-vf",
            f"trim=start={start:.3f}:end={end:.3f},setpts=PTS-STARTPTS,fps={BLACK_PROBE_FPS:g},"
            "signalstats,metadata=mode=print:key=lavfi.signalstats.YMAX",
            "-an",
        ])
    except CheckUnavailable:
        return None
    samples = parse_ymax_samples(stderr)
    return max((value for _, value in samples), default=None)


def measure_silences(
    video_path: str | Path, noise_db: float = -35.0, min_seconds: float = 1.0,
) -> list[tuple[float, float]] | None:
    """Silent stretches of at least ``min_seconds``; None if the audio cannot be measured."""
    try:
        stderr = _filter_stderr(video_path, [
            "-af", f"silencedetect=noise={noise_db:g}dB:d={min_seconds:g}", "-vn",
        ])
    except CheckUnavailable:
        return None
    return parse_silences(stderr)


def check_black_frames(context: _Context) -> list[QCIssue]:
    """Black of 1.0 s or more is a defect; shorter fades are ignored by blackdetect."""
    entry = context.entry("black_frames")
    values = _thresholds(entry)
    min_seconds = _number(values, "min_seconds", 1.0)
    detect_seconds = _number(values, "detect_seconds", 0.5)
    pic_th = _number(values, "pic_th", 0.98)
    stderr = _filter_stderr(context.video_path, [
        "-vf", f"blackdetect=d={detect_seconds:g}:pic_th={pic_th:g}", "-an",
    ])
    luma_max = _number(values, "content_luma_max", DEFAULT_BLACK_CONTENT_LUMA_MAX)
    issues: list[QCIssue] = []
    candidates: list[tuple[float, float, float]] = []
    for start, end, length in parse_blacks(stderr):
        if length < min_seconds:
            continue
        # A dark title or end card with a logo passes blackdetect but is not black.
        runs = _black_content_runs(context.video_path, start, end, luma_max)
        if runs is None:
            candidates.append((start, end, length))
        else:
            candidates.extend((a, b, b - a) for a, b in runs if b - a >= min_seconds)
    for start, end, length in candidates:
        issues.append(_candidate(
            "black_frames", entry,
            f"Black frames run from {start:.1f} s to {end:.1f} s ({length:.1f} s), "
            f"over the {min_seconds:.1f} s limit.",
            {
                "start_sec": round(start, 3),
                "end_sec": round(end, 3),
                "seconds": round(length, 3),
                "min_seconds": min_seconds,
            },
            timestamp_start=round(start, 3),
            timestamp_end=round(end, 3),
        ))
    return issues


def check_freeze_frames(context: _Context) -> list[QCIssue]:
    """A frozen picture of 4.0 s or more, ignoring the first and last 3.0 s."""
    entry = context.entry("freeze_frames")
    values = _thresholds(entry)
    min_seconds = _number(values, "min_seconds", 4.0)
    noise = _number(values, "noise_db", -60)
    duration = context.duration
    stderr = _filter_stderr(context.video_path, [
        "-vf", f"freezedetect=n={noise:g}dB:d={min_seconds:g}", "-an",
    ])
    intro, outro = context.ignore_windows()
    issues: list[QCIssue] = []
    for start, length in parse_freezes(stderr):
        if length < min_seconds:
            continue
        end = start + length
        keep_from = intro if intro >= 0 else 0.0
        keep_to = max(duration - outro, keep_from) if duration is not None else end
        if _overlap(start, end, keep_from, keep_to) < min_seconds:
            continue
        issues.append(_candidate(
            "freeze_frames", entry,
            f"The picture is frozen from {start:.1f} s to {end:.1f} s ({length:.1f} s), "
            f"over the {min_seconds:.1f} s limit (the first and last 3.0 s are ignored).",
            {
                "start_sec": round(start, 3),
                "end_sec": round(end, 3),
                "seconds": round(length, 3),
                "min_seconds": min_seconds,
                "noise_db": noise,
            },
            timestamp_start=round(start, 3),
            timestamp_end=round(end, 3),
        ))
    return issues


def _parse_ratio(text: Any) -> float | None:
    match = re.match(r"^\s*(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)\s*$", str(text or ""))
    if not match:
        return None
    width, height = float(match.group(1)), float(match.group(2))
    if width <= 0 or height <= 0:
        return None
    return width / height


def check_aspect_ratio(context: _Context) -> list[QCIssue]:
    """Not one of the expected aspect ratios (default 9:16) within 2%."""
    entry = context.entry("aspect_ratio")
    values = _thresholds(entry)
    expected = values.get("expected_aspect_ratios") or ["9:16"]
    tolerance = _number(values, "tolerance", 0.02)
    width, height = context.media["width"], context.media["height"]
    if not width or not height:
        raise CheckUnavailable("ffprobe did not report the frame size")
    actual = width / height
    targets = [ratio for ratio in (_parse_ratio(item) for item in expected) if ratio]
    if not targets:
        raise CheckUnavailable("no usable expected_aspect_ratios in qc_thresholds.json")
    if any(abs(actual - target) <= target * tolerance for target in targets):
        return []
    names = ", ".join(str(item) for item in expected)
    return [_candidate(
        "aspect_ratio", entry,
        f"The frame is {width}x{height} ({actual:.2f}:1), not the expected {names} "
        f"within {tolerance * 100:.0f}%.",
        {
            "width": width,
            "height": height,
            "actual_ratio": round(actual, 4),
            "expected_aspect_ratios": list(expected),
            "tolerance": tolerance,
        },
    )]


def check_resolution(context: _Context) -> list[QCIssue]:
    """Width under the minimum (default 720 px)."""
    entry = context.entry("resolution")
    min_width = int(_number(_thresholds(entry), "min_width", 720))
    width = context.media["width"]
    if not width:
        raise CheckUnavailable("ffprobe did not report the frame width")
    if width >= min_width:
        return []
    return [_candidate(
        "resolution", entry,
        f"The video is {width} px wide, under the {min_width} px minimum.",
        {"width": width, "height": context.media["height"], "min_width": min_width},
    )]


# --------------------------------------------------------------------------- #
# 7-9. quality-derived checks (reuse artifacts.quality: no recompute)
# --------------------------------------------------------------------------- #
def check_sustained_soft(context: _Context) -> list[QCIssue]:
    """Soft-footage coverage at or above the configured poor limit."""
    entry = context.entry("sustained_soft")
    min_coverage = _number(_thresholds(entry), "min_coverage", 0.355)
    metric = context.quality_metric("sharpness")
    if metric is None:
        raise CheckUnavailable("the sharpness measurement is missing")
    if str(metric.get("rating") or "").strip().lower() == "not rated":
        return []
    coverage = _to_float(metric.get("value"))
    if coverage is None:
        raise CheckUnavailable(
            "the sharpness measurement has no value "
            f"({metric.get('detail') or 'not measured'})"
        )
    if coverage < min_coverage:
        return []
    src_width = metric.get("source_width")
    if src_width is None:
        src_width = ((context.artifacts.get("quality") or {}).get("resolution") or {}).get("width")
    analysis_width = int(metric.get("analysis_width") or 1080)
    try:
        src_w_int = int(src_width) if src_width is not None else None
    except (TypeError, ValueError):
        src_w_int = None
    scale_clause = (
        f" (rated after scaling from {src_w_int} px)"
        if src_w_int is not None and src_w_int < analysis_width
        else ""
    )
    return [_candidate(
        "sustained_soft", entry,
        f"The picture is soft for {coverage * 100:.0f}% of the video{scale_clause}, "
        f"at or above the {min_coverage * 100:.1f}% limit.",
        {
            "soft_coverage": round(coverage, 3),
            "min_coverage": min_coverage,
            "source_width": src_w_int,
            "detail": str(metric.get("detail") or ""),
        },
    )]


def check_stutter(context: _Context) -> list[QCIssue]:
    """Repeated frames above 15%, counting only moving windows outside the first/last 3 s."""
    entry = context.entry("stutter")
    values = _thresholds(entry)
    max_fraction = _number(values, "max_repeat_fraction", 0.15)
    head = _number(values, "ignore_head_sec", 3.0)
    tail = _number(values, "ignore_tail_sec", 3.0)
    metric = context.quality_metric("frame_rate")
    if metric is None:
        raise CheckUnavailable("the frame-rate measurement is missing")
    duration = context.duration
    fraction = _to_float(metric.get("value"))
    pairs = repeats = windows_kept = 0
    windows = metric.get("moving_windows")
    if isinstance(windows, list) and windows and duration:
        for window in windows:
            if not isinstance(window, dict):
                continue
            start = _to_float(window.get("start"))
            end = _to_float(window.get("end"))
            if start is None or end is None:
                continue
            if start < head or end > duration - tail:
                continue
            windows_kept += 1
            pairs += int(_to_float(window.get("pairs")) or 0)
            repeats += int(_to_float(window.get("repeats")) or 0)
        if pairs:
            fraction = repeats / pairs
    if fraction is None:
        raise CheckUnavailable(
            "the frame-rate measurement has no value "
            f"({metric.get('detail') or 'not measured'})"
        )
    if fraction <= max_fraction:
        return []
    return [_candidate(
        "stutter", entry,
        f"{fraction * 100:.0f}% of the frame pairs are repeats, above the "
        f"{max_fraction * 100:.0f}% limit (the first {head:.1f} s and last {tail:.1f} s are ignored).",
        {
            "repeat_fraction": round(fraction, 4),
            "max_repeat_fraction": max_fraction,
            "ignore_head_sec": head,
            "ignore_tail_sec": tail,
            "windows_counted": windows_kept,
            "pairs_counted": pairs,
            "repeats_counted": repeats,
            "detail": str(metric.get("detail") or ""),
        },
    )]


def check_duration_limit(context: _Context, platforms: list[str] | None = None) -> list[QCIssue]:
    """Per-platform maximum duration. Disabled by default; limits come from config.

    W1: when the check is enabled, an absent limit (e.g. the live rules row has no
    ``facebook`` key) falls back to the owner-approved integer map in
    ``agents.rules_compat``, so the approved values are always available without a
    database write.
    """
    entry = context.entry("duration_limit")
    limits = _thresholds(entry).get("limits")
    if limits is None:
        # Nothing configured at all: stay silent rather than invent limits.
        return []
    rules = None
    if not isinstance(limits, dict) or not limits:
        rules = _duration_rules()
        limits = duration_limits(rules, platforms)
        if not limits:
            return []
    duration = context.duration
    if duration is None:
        raise CheckUnavailable("the video duration was not measured")
    issues: list[QCIssue] = []
    for platform in (platforms or list(limits)):
        key = canonical_platform(platform)
        limit = _to_float(limits.get(platform))
        if limit is None and key != platform:
            limit = _to_float(limits.get(key))
        if limit is None:
            if rules is None:
                rules = _duration_rules()
            limit = duration_limit_sec(rules, platform)
        if not limit or duration <= limit:
            continue
        issues.append(_candidate(
            "duration_limit", entry,
            f"The video is {duration:.1f} s, longer than the {limit:.0f} s {key or platform} limit.",
            {"platform": key or platform, "duration_sec": round(duration, 3), "limit_sec": limit},
            category="content",
        ))
    return issues


def _poor_quality_metric(context: _Context, metric_id: str) -> tuple[dict[str, Any], float] | None:
    metric = context.quality_metric(metric_id)
    if metric is None:
        return None
    rating = str(metric.get("rating") or "").strip().lower()
    if rating != "poor":
        return None
    value = _to_float(metric.get("value"))
    if value is None:
        return None
    return metric, value


def check_bitrate_low(context: _Context) -> list[QCIssue]:
    entry = context.entry("bitrate_low")
    found = _poor_quality_metric(context, "bitrate")
    if found is None:
        return []
    metric, value = found
    limit = _number(_thresholds(entry), "poor_max_bppf", 0.028)
    return [_candidate(
        "bitrate_low",
        {**entry, "severity": "recommended"},
        f"Bitrate {value:.3f} bppf is below the {limit:.3f} poor limit.",
        {"value": round(value, 5), "unit": "bppf", "limit": limit, "detail": str(metric.get("detail") or "")},
    )]


def check_compression_artifacts(context: _Context) -> list[QCIssue]:
    entry = context.entry("compression_artifacts")
    found = _poor_quality_metric(context, "compression")
    if found is None:
        return []
    metric, value = found
    limit = _number(_thresholds(entry), "poor_min_ratio", 1.15)
    return [_candidate(
        "compression_artifacts",
        {**entry, "severity": "recommended"},
        f"Compression block-edge ratio {value:.3f}x is above the {limit:.2f}x poor limit.",
        {"value": round(value, 3), "unit": "x", "limit": limit, "detail": str(metric.get("detail") or "")},
    )]


def check_noise_high(context: _Context) -> list[QCIssue]:
    entry = context.entry("noise_high")
    found = _poor_quality_metric(context, "noise")
    if found is None:
        return []
    metric, value = found
    limit = _number(_thresholds(entry), "poor_min_grey_levels", 3.0)
    return [_candidate(
        "noise_high",
        {**entry, "severity": "recommended"},
        f"Noise {value:.2f} grey levels is above the {limit:.1f} grey levels poor limit.",
        {"value": round(value, 2), "unit": "grey levels", "limit": limit, "detail": str(metric.get("detail") or "")},
    )]


def check_exposure_clipping(context: _Context) -> list[QCIssue]:
    entry = context.entry("exposure_clipping")
    found = _poor_quality_metric(context, "exposure")
    if found is None:
        return []
    metric, value = found
    limit = _number(_thresholds(entry), "poor_min_pct", 5.0)
    return [_candidate(
        "exposure_clipping",
        {**entry, "severity": "recommended"},
        f"Exposure clipping {value:.2f}% is above the {limit:.1f}% poor limit.",
        {"value": round(value, 2), "unit": "%", "limit": limit, "detail": str(metric.get("detail") or "")},
    )]


def check_frame_repeats(context: _Context) -> list[QCIssue]:
    entry = context.entry("frame_repeats")
    found = _poor_quality_metric(context, "frame_rate")
    if found is None:
        return []
    metric, value = found
    limit = _number(_thresholds(entry), "poor_min_pct", 15.0)
    pct = value * 100.0
    return [_candidate(
        "frame_repeats",
        {**entry, "severity": "recommended"},
        f"Repeated frames {pct:.1f}% of pairs is above the {limit:.0f}% poor limit.",
        {"value": round(value, 4), "percent": round(pct, 2), "unit": "%", "limit": limit, "detail": str(metric.get("detail") or "")},
    )]


CHECK_FUNCTIONS = {
    "hard_clipping": check_hard_clipping,
    "true_peak_headroom": check_true_peak_headroom,
    "loudness_range": check_loudness_range,
    "silence": check_silence,
    "stream_length_mismatch": check_stream_length_mismatch,
    "black_frames": check_black_frames,
    "freeze_frames": check_freeze_frames,
    "aspect_ratio": check_aspect_ratio,
    "resolution": check_resolution,
    "sustained_soft": check_sustained_soft,
    "stutter": check_stutter,
    "bitrate_low": check_bitrate_low,
    "compression_artifacts": check_compression_artifacts,
    "noise_high": check_noise_high,
    "exposure_clipping": check_exposure_clipping,
    "frame_repeats": check_frame_repeats,
    "duration_limit": check_duration_limit,
}

# --------------------------------------------------------------------------- #
# P5 TEXT Part 2: on-screen text — Gemini reports facts, plain code decides
# --------------------------------------------------------------------------- #
BRAND_CATALOG_PATH = BACKEND_ROOT / "brand_catalog.txt"
TERM_CATALOG_PATH = BACKEND_ROOT / "term_catalog.txt"
COMMON_WORDS_PATH = BACKEND_ROOT / "data" / "text_common_words.txt"
ENGLISH_WORDS_PATH = BACKEND_ROOT / "data" / "english_words.txt"

BRAND_SPELLING_TITLE = "Brand name misspelled"
TERM_SPELLING_TITLE = "Ingredient or product term misspelled"

_DOMAIN_ENTRY_RE = re.compile(r"^([a-z0-9-]+)((?:\.[a-z]{2,})+)$", re.IGNORECASE)
_LEGIBILITY_RANK = {"clear": 2, "partial": 1, "unreadable": 0}

# A track needs 2 kept frames or this much time on screen: one sighting never fires.
TRACK_MIN_FRAMES = 2
TRACK_MIN_SPAN_SEC = 1.0
TRACK_IOU = 0.5
TRACK_TEXT_DISTANCE = 2
EDGE_FRACTION_DEFAULT = 0.015
CORNER_FRACTION_DEFAULT = 0.33
# Longest first, so "ing" wins over "s" for "forming".
SUFFIXES = ("ing", "ed", "es", "er", "ly", "s")

_CATALOGUE_CACHE: dict[tuple[str, str], list[dict[str, Any]]] = {}
_COMMON_WORDS_CACHE: frozenset[str] | None = None
_ENGLISH_WORDS_CACHE: frozenset[str] | None = None


def normalise_for_match(value: Any) -> str:
    """The 6 deterministic matching steps. ``raw_text`` is NEVER modified.

    1) Unicode-normalise and drop accents (Estée -> estee);
    2) lowercase;
    3) hyphens become spaces (La Roche-Posay -> la roche posay);
    4) periods and apostrophes are removed (e.l.f. -> elf; L'Oreal -> loreal);
    5) every other punctuation character becomes a space (Dr. Jart+ -> dr jart);
    6) collapse whitespace and trim.
    """
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(character for character in text if not unicodedata.combining(character))
    text = text.lower()
    text = re.sub(r"[-\u2010\u2011\u2012\u2013\u2014\u2212]", " ", text)
    text = re.sub(r"[.'\u2018\u2019`\u00b4]", "", text)
    text = re.sub(r"[^a-z0-9 ]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _letters_only(text: str) -> str:
    return re.sub(r"[^a-z]", "", str(text or ""))


def _edit_distance(left: str, right: str, limit: int | None = None) -> int:
    """Damerau-Levenshtein (OSA) distance; ``limit`` stops early when the answer cannot be lower."""
    if left == right:
        return 0
    if limit is not None and abs(len(left) - len(right)) > limit:
        return limit + 1
    prev_prev: list[int] | None = None
    previous = list(range(len(right) + 1))
    for row, left_char in enumerate(left, start=1):
        current = [row]
        best = row
        for column, right_char in enumerate(right, start=1):
            cost = 0 if left_char == right_char else 1
            value = min(
                previous[column] + 1,
                current[column - 1] + 1,
                previous[column - 1] + cost,
            )
            if (
                prev_prev is not None
                and row > 1
                and column > 1
                and left_char == right[column - 2]
                and left[row - 2] == right_char
            ):
                value = min(value, prev_prev[column - 2] + 1)
            current.append(value)
            best = min(best, value)
        if limit is not None and best > limit and min(previous) > limit:
            return limit + 1
        prev_prev = previous
        previous = current
    return previous[-1]


def _strip_suffix(word: str) -> str:
    """The word without one common inflection (forming -> form), or unchanged."""
    for suffix in SUFFIXES:
        if len(word) > len(suffix) + 2 and word.endswith(suffix):
            return word[: -len(suffix)]
    return word


def _stem_variants(word: str) -> set[str]:
    """The word plus EVERY single common suffix removed.

    "ceramides" gives {"ceramides", "ceramide", "ceramid"} so a singular on screen
    ("Bright ceramide") matches the catalogue plural "Ceramides" exactly, instead of
    being reported as a distance-1 misspelling.
    """
    variants = {word}
    for suffix in SUFFIXES:
        if len(word) > len(suffix) + 2 and word.endswith(suffix):
            variants.add(word[: -len(suffix)])
    return variants


# --------------------------------------------------------------------------- #
# the entry point
# --------------------------------------------------------------------------- #
def _warning(check_id: str | None, message: str) -> dict[str, Any]:
    return {
        "agent": "qc_checks",
        "stage": "qc_checks",
        "check_id": check_id,
        "warning_type": UNAVAILABLE_WARNING,
        "message": message,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime()),
    }


def run_qc_checks(
    video_path: str | Path,
    artifacts: dict[str, Any] | None = None,
    platforms: list[str] | None = None,
    config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run every enabled check and return candidates, warnings and the per-check status.

    Never raises and never fails the job: a check that cannot measure adds the
    warning ``qc_check_unavailable`` (not a ``*_failure`` type) and is skipped.

    Returns:
        {
          "candidates": [QCIssue, ...],  # only issue_gate may turn these into issues
          "warnings":   [ {agent, stage, check_id, warning_type, message, timestamp} ],
          "checks":     {check_id: "measured" | "unavailable" | "disabled"},
          "seconds":    float,
        }
    """
    started = time.perf_counter()
    result: dict[str, Any] = {
        "candidates": [],
        "warnings": [],
        "checks": {},
        "seconds": 0.0,
    }
    if config is None:
        try:
            config = load_thresholds()
        except (OSError, ValueError) as exc:
            # No rules, no complaints: every check is unavailable, nothing is invented.
            result["warnings"].append(_warning(
                None,
                f"qc_thresholds.json could not be read ({type(exc).__name__}); no QC check ran.",
            ))
            result["seconds"] = round(time.perf_counter() - started, 3)
            return result
    elif not isinstance(config.get("checks"), dict):
        result["warnings"].append(_warning(None, "the per-job QC config has no 'checks' object."))
        result["seconds"] = round(time.perf_counter() - started, 3)
        return result

    context = _Context(video_path, artifacts, config)
    candidates: list[QCIssue] = []
    for check_id in CHECK_ORDER:
        entry = (config.get("checks") or {}).get(check_id)
        if not isinstance(entry, dict) or not entry.get("enabled"):
            result["checks"][check_id] = "disabled"
            continue
        function = CHECK_FUNCTIONS.get(check_id)
        if function is None:
            result["checks"][check_id] = "unavailable"
            result["warnings"].append(_warning(check_id, f"{check_id} has no implementation."))
            continue
        try:
            if check_id == "duration_limit":
                found = function(context, platforms)
            else:
                found = function(context)
        except CheckUnavailable as exc:
            result["checks"][check_id] = "unavailable"
            result["warnings"].append(_warning(check_id, f"{check_id} could not run: {exc}"))
            continue
        except Exception as exc:  # noqa: BLE001 - a check must never fail the job
            logger.warning("QC check %s failed: %s: %s", check_id, type(exc).__name__, exc)
            result["checks"][check_id] = "unavailable"
            result["warnings"].append(_warning(
                check_id, f"{check_id} could not run ({type(exc).__name__}).",
            ))
            continue
        result["checks"][check_id] = "measured"
        candidates.extend(found)

    result["candidates"] = candidates
    result["own_watermark_skipped"] = (
        context._own_watermark_info["skipped"]
        if context._own_watermark_info is not None
        else {"count": 0, "timestamps": [], "texts": [], "matched_lines": [], "items": []}
    )
    result["seconds"] = round(time.perf_counter() - started, 3)
    logger.info(
        "QC text suppressions: dictionary=%d approved_phrase=%d fragment=%d",
        context.suppression_counts["dictionary"],
        context.suppression_counts["approved_phrase"],
        context.suppression_counts["fragment"],
    )
    logger.info(
        "QC checks: candidates=%d warnings=%d seconds=%.2f",
        len(candidates), len(result["warnings"]), result["seconds"],
    )
    return result


def load_catalogue(path: str | Path | list[str] | None, catalogue: str) -> list[dict[str, Any]]:
    """Read one catalogue file ("Entry | variant | variant"), one entry per line.

    A missing file is EMPTY, never an error: that catalogue is then disabled.
    """
    default = BRAND_CATALOG_PATH if catalogue == "brand" else TERM_CATALOG_PATH
    inline = path if isinstance(path, list) else None
    target = Path(path) if path and inline is None else default
    key = (str(target) if inline is None else repr(inline), catalogue)
    if key in _CATALOGUE_CACHE:
        return _CATALOGUE_CACHE[key]
    if inline is not None:
        lines = list(inline)
    else:
        try:
            lines = target.read_text(encoding="utf-8").splitlines()
        except OSError:
            lines = []
    entries: list[dict[str, Any]] = []
    for line in lines:
        raw = line.strip()
        if not raw or raw.startswith("#"):
            continue
        parts = [part.strip() for part in raw.split("|")]
        entry = parts[0]
        normalised = normalise_for_match(entry)
        if not normalised:
            continue
        variants = [value for value in (normalise_for_match(p) for p in parts[1:]) if value]
        domain_core: str | None = None
        domain_match = _DOMAIN_ENTRY_RE.match(entry.strip())
        if domain_match:
            core = normalise_for_match(domain_match.group(1))
            tld = domain_match.group(2).lstrip(".").replace(".", " ").lower()
            if core:
                domain_core = core
                for alias in (
                    f"{core} {tld}",
                    f"www{normalised}",
                    f"www {core} {tld}",
                ):
                    norm_alias = normalise_for_match(alias)
                    if norm_alias and norm_alias != normalised and norm_alias not in variants:
                        variants.append(norm_alias)
        entries.append({
            "entry": entry,
            "catalogue": catalogue,
            "variants": variants,
            "domain_core": domain_core,
            "normalised": normalised,
            "words": len(normalised.split()),
            "letters": len(_letters_only(normalised)),
        })
    _CATALOGUE_CACHE[key] = entries
    logger.info("Text catalogue %s: %d entries (%s)", catalogue, len(entries),
                target.name if inline is None else "company profile")
    return entries


def load_catalogues(
    config: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Both catalogues: brand (must_fix) and term (recommended), in file order."""
    block = (config or {}).get("catalogues") if isinstance(config, dict) else None
    block = block if isinstance(block, dict) else {}
    return (
        load_catalogue(block.get("brand"), "brand"),
        load_catalogue(block.get("term"), "term"),
    )


def common_words() -> frozenset[str]:
    """The bundled guard list (base forms; inflections are stripped before lookup)."""
    global _COMMON_WORDS_CACHE
    if _COMMON_WORDS_CACHE is None:
        try:
            text = COMMON_WORDS_PATH.read_text(encoding="utf-8")
        except OSError:
            text = ""
        _COMMON_WORDS_CACHE = frozenset(
            word for word in (normalise_for_match(line) for line in text.splitlines())
            if word
        )
    return _COMMON_WORDS_CACHE


def english_words() -> frozenset[str]:
    global _ENGLISH_WORDS_CACHE
    if _ENGLISH_WORDS_CACHE is None:
        try:
            text = ENGLISH_WORDS_PATH.read_text(encoding="utf-8")
        except OSError:
            text = ""
        _ENGLISH_WORDS_CACHE = frozenset(
            line.strip().lower() for line in text.splitlines() if line.strip()
        )
    return _ENGLISH_WORDS_CACHE


def is_dictionary_word(word: Any) -> bool:
    token = normalise_for_match(word)
    if not token or " " in token:
        return False
    return (
        token in english_words()
        or token in common_words()
        or _strip_suffix(token) in common_words()
    )


def is_common_phrase(window: str) -> bool:
    """True when the ON-SCREEN window is an ordinary English word or phrase."""
    words = normalise_for_match(window).split()
    if not words:
        return False
    return all(is_dictionary_word(word) for word in words)


def fuzzy_limit(letters: int) -> int:
    """Edit-distance budget by the entry's letter count (under 5: exact only)."""
    if letters >= 10:
        return 2
    if letters >= 5:
        return 1
    return 0


def match_window(
    window: str,
    entry: dict[str, Any],
    *,
    suppressed: dict[str, int] | None = None,
) -> dict[str, Any] | None:
    """Compare one on-screen window with one catalogue entry.

    Returns ``{"kind": "exact"|"fuzzy", "distance": int}`` for a match, else None.
    """
    normalised = normalise_for_match(window)
    if not normalised:
        return None
    target = entry["normalised"]
    candidates = [target, *entry["variants"]]
    if normalised in candidates:
        return {"kind": "exact", "distance": 0}
    squeezed = normalised.replace(" ", "")
    if any(squeezed == candidate.replace(" ", "") for candidate in candidates):
        return {"kind": "exact", "distance": 0}
    if entry.get("domain_core") and normalised == entry["domain_core"]:
        return None
    # The entry plus or minus one common suffix is fine ("Brightens" vs "Brighten",
    # "ceramide" vs "Ceramides"): every single-suffix stem is compared.
    window_stems = _stem_variants(normalised)
    for candidate in candidates:
        if window_stems & _stem_variants(candidate):
            return {"kind": "exact", "distance": 0}
    limit = fuzzy_limit(int(entry["letters"]))
    if not limit:
        return None
    tokens = normalised.split()
    if tokens and all(is_dictionary_word(token) for token in tokens):
        if suppressed is not None and _edit_distance(normalised, target, limit=limit) <= limit:
            suppressed["dictionary"] = suppressed.get("dictionary", 0) + 1
        return None
    distance = _edit_distance(normalised, target, limit=limit)
    if distance <= limit:
        return {"kind": "fuzzy", "distance": distance}
    return None


# --------------------------------------------------------------------------- #
# overlay tracking: one track per text that stays on screen
# --------------------------------------------------------------------------- #
def _box_iou(left: tuple[float, ...], right: tuple[float, ...]) -> float:
    """Intersection over union of two (ymin, xmin, ymax, xmax) fraction boxes."""
    top = max(left[0], right[0])
    bottom = min(left[2], right[2])
    side_left = max(left[1], right[1])
    side_right = min(left[3], right[3])
    if bottom <= top or side_right <= side_left:
        return 0.0
    intersection = (bottom - top) * (side_right - side_left)
    area_left = max(0.0, left[2] - left[0]) * max(0.0, left[3] - left[1])
    area_right = max(0.0, right[2] - right[0]) * max(0.0, right[3] - right[1])
    union = area_left + area_right - intersection
    return intersection / union if union > 0 else 0.0


def box_corner(box: tuple[float, ...], fraction: float = CORNER_FRACTION_DEFAULT) -> str:
    """Which corner a box sits in: "top-left", "bottom-right", "centre", ..."""
    vertical = (box[0] + box[2]) / 2
    horizontal = (box[1] + box[3]) / 2
    row = "top" if vertical < fraction else "bottom" if vertical > 1 - fraction else "middle"
    column = "left" if horizontal < fraction else "right" if horizontal > 1 - fraction else "centre"
    return f"{row}-{column}"


def _distance_from_edge(box: tuple[float, ...]) -> float:
    """Smallest distance from the box to any frame edge, as a fraction."""
    return min(box[0], box[1], 1.0 - box[2], 1.0 - box[3])


def _boxes_overlap(left: tuple[float, ...], right: tuple[float, ...]) -> bool:
    return min(left[2], right[2]) > max(left[0], right[0]) and min(left[3], right[3]) > max(left[1], right[1])


def _is_strict_fragment(short: str, long: str) -> bool:
    if not short or not long or len(short) >= len(long):
        return False
    if short in long:
        return True
    if len(short) < max(3, len(long) // 2):
        return False
    it = iter(long)
    return all(ch in it for ch in short)


def _legibility_score(value: Any) -> int:
    key = str(value or "").strip().lower()
    if not key:
        return 2
    return _LEGIBILITY_RANK.get(key, 1)


def _texts_are_similar(left: str, right: str, distance: int = TRACK_TEXT_DISTANCE) -> bool:
    """Same reading, or one edit-distance budget apart (Garnnier / Garnnler)."""
    if left == right:
        return True
    if not left or not right:
        return False
    if _is_strict_fragment(left, right) or _is_strict_fragment(right, left):
        return True
    if abs(len(left) - len(right)) > distance:
        return False
    return _edit_distance(left, right, limit=distance) <= distance


def _observations(
    facts: dict[str, Any],
    key: str = "texts",
    *,
    text_kind: str = "overlay",
) -> list[dict[str, Any]]:
    """Normalised observations, newest last."""
    found: list[dict[str, Any]] = []
    for entry in facts.get(key) or []:
        if not isinstance(entry, dict):
            continue
        raw_text = str(entry.get("raw_text") or entry.get("name") or "")
        if not raw_text.strip():
            continue
        is_si = has_sinhala(raw_text)
        if not is_si and has_non_latin(raw_text):
            continue
        if key == "texts" and str(entry.get("text_kind") or "scene").lower() != text_kind:
            continue
        box = entry.get("box_2d")
        if not isinstance(box, (list, tuple)) or len(box) != 4:
            continue
        # RUN 5h: a box the OCR could not place in its cell is not evidence. Skipping
        # it keeps text_cutoff and watermark from reading a fabricated position; the
        # text itself still reaches the spelling and contact checks via the raw facts.
        if entry.get("box_unreliable"):
            continue
        latin_text = extract_latin_tokens(raw_text) if is_si else raw_text
        latin_norm = normalise_for_match(latin_text)
        si_norm = normalise_sinhala(raw_text) if is_si else ""
        track_text = sinhala_match_key(raw_text).lower() if is_si else latin_norm
        found.append({
            "raw_text": raw_text,
            "normalised": latin_norm,
            "latin_text": latin_text,
            "sinhala_normalised": si_norm,
            "has_sinhala": is_si,
            "track_text": track_text,
            "box_2d": tuple(float(value) for value in box),
            # RUN 5i: derive edge contact from the BOX. The model's own flag was false
            # on every saved observation, so trusting it made text_cutoff unreachable.
            "clipped_by_edge": bool(entry.get("edge_contact"))
            if "edge_contact" in entry
            else bool(entry.get("clipped_by_edge")),
            "legibility": str(entry.get("legibility") or ""),
            "language": str(entry.get("language") or ""),
            # P5 TEXT Part 2: only overlay text may raise an issue; scene text stays
            # in the facts as evidence and is dropped here.
            "text_kind": str(entry.get("text_kind") or "scene").lower(),
            "timestamp_sec": float(entry.get("timestamp_sec") or 0.0),
            "span_sec": float(entry.get("span_sec") or 0.0),
            "frame_index": entry.get("frame_index"),
        })
    found.sort(key=lambda item: item["timestamp_sec"])
    return found


def build_overlays(
    facts: dict[str, Any],
    key: str = "texts",
    *,
    text_kind: str = "overlay",
) -> list[dict[str, Any]]:
    """Group observations into overlay tracks (IoU + one-span gap + similar text).

    Every original ``raw_text`` stays in the track untouched; the track's
    ``dominant`` reading is the MOST COMMON EXACT reading, never a similar variant.
    A track is ``persistent`` with 2+ kept frames or 1.0 s or more on screen.
    """
    failed_ts = sorted(
        float(item["timestamp_sec"])
        for item in (facts.get("frames_failed") or [])
        if isinstance(item, dict) and item.get("timestamp_sec") is not None
    )
    tracks: list[dict[str, Any]] = []
    for observation in _observations(facts, key, text_kind=text_kind):
        placed = False
        for track in reversed(tracks):
            last = track["observations"][-1]
            gap = observation["timestamp_sec"] - last["timestamp_sec"]
            stride = max(last["span_sec"], observation["span_sec"])
            failed_between = (
                sum(
                    1 for ts in failed_ts
                    if last["timestamp_sec"] < ts < observation["timestamp_sec"]
                )
                if failed_ts
                else 0
            )
            if gap < 0 or gap > stride * (1 + failed_between) + 1e-6:
                continue
            if _box_iou(last["box_2d"], observation["box_2d"]) < TRACK_IOU:
                continue
            if not _texts_are_similar(last["track_text"], observation["track_text"]):
                continue
            track["observations"].append(observation)
            placed = True
            break
        if not placed:
            tracks.append({"observations": [observation]})

    for track in tracks:
        observations = track["observations"]
        non_fragments: list[dict[str, Any]] = []
        fragments_discarded = 0
        for observation in observations:
            is_frag = any(
                other is not observation
                and _boxes_overlap(observation["box_2d"], other["box_2d"])
                and _is_strict_fragment(observation["track_text"], other["track_text"])
                for other in observations
            )
            if is_frag:
                fragments_discarded += 1
            else:
                non_fragments.append(observation)
        candidates = non_fragments or observations

        grouped: dict[str, list[dict[str, Any]]] = {}
        for observation in candidates:
            group_key = (
                sinhala_match_key(observation["raw_text"])
                if observation["has_sinhala"] else observation["raw_text"]
            )
            grouped.setdefault(group_key, []).append(observation)

        dominant_key = max(
            grouped,
            key=lambda key_text: (
                len(grouped[key_text]),
                max(_legibility_score(o["legibility"]) for o in grouped[key_text]),
                len(key_text),
                max(o["timestamp_sec"] for o in grouped[key_text]),
            ),
        )
        dominant_obs_list = grouped[dominant_key]
        dominant_observation = max(
            dominant_obs_list,
            key=lambda o: (_legibility_score(o["legibility"]), o["timestamp_sec"]),
        )
        dominant = dominant_observation["raw_text"]
        best_legibility_rank = max(_legibility_score(o["legibility"]) for o in dominant_obs_list)
        all_clipped = all(bool(o["clipped_by_edge"]) for o in dominant_obs_list)
        dominant_support = len(dominant_obs_list)
        unconfirmed = best_legibility_rank < 2 or all_clipped or dominant_support < 2
        first_ts = observations[0]["timestamp_sec"]
        last_ts = observations[-1]["timestamp_sec"]
        track.update({
            "dominant": dominant,
            "dominant_normalised": dominant_observation["normalised"],
            "dominant_latin_text": dominant_observation["latin_text"],
            "dominant_sinhala_normalised": dominant_observation["sinhala_normalised"],
            "has_sinhala": dominant_observation["has_sinhala"],
            "dominant_box": dominant_observation["box_2d"],
            "dominant_ts": dominant_observation["timestamp_sec"],  # when that box was seen
            "dominant_support": dominant_support,
            "dominant_legibility_rank": best_legibility_rank,
            "unconfirmed": unconfirmed,
            "fragments_discarded": fragments_discarded,
            "first_ts": first_ts,
            "last_ts": last_ts,
            "end_ts": round(last_ts + observations[-1]["span_sec"], 3),
            "span_sec": round(last_ts + observations[-1]["span_sec"] - first_ts, 3),
            "frame_count": len({o["frame_index"] for o in observations}),
            "corner": box_corner(dominant_observation["box_2d"]),
        })
        # A track is at least TWO sightings; a single sighting never fires, and a
        # track also needs 2+ kept frames or 1.0 s or more on screen.
        track["persistent"] = len(observations) >= 2 and (
            track["frame_count"] >= TRACK_MIN_FRAMES
            or track["span_sec"] >= TRACK_MIN_SPAN_SEC
        )
    return tracks


# --------------------------------------------------------------------------- #
# the text checks (opt-in: no OCR facts -> unavailable, never an issue)
# --------------------------------------------------------------------------- #
PHONE_PATTERN = re.compile(r"\+?\d[\d\s\-()]{7,14}\d")
URL_PATTERN = re.compile(
    r"(?:https?://|www\.)[a-z0-9\-]+(?:\.[a-z0-9\-]+)+(?:/[^\s]*)?"
    r"|(?:[a-z0-9\-]+\.)+(?:com|lk|net|org|io|co|me|app|store|shop|info|biz|site|online)"
    r"(?:/[^\s]*)?",
    re.IGNORECASE,
)
URL_TLDS = ("com", "lk", "net", "org", "io", "co", "me", "app", "store", "shop",
            "info", "biz", "site", "online")


def _require_ocr(context: "_Context") -> dict[str, Any]:
    """The OCR facts, or CheckUnavailable so the check is skipped (never guessed)."""
    facts = context.ocr_facts()
    status = str(facts.get("status") or "")
    if status == "measured":
        return facts
    if status == "degraded":
        read_count = int(facts.get("frames_read") or len(facts.get("frames") or []))
        if read_count >= 1:
            return facts
    raise CheckUnavailable("no on-screen text facts (the OCR sensor did not run)")


def _allowed_contacts(context: "_Context") -> dict[str, Any]:
    contacts = context.config.get("allowed_contacts")
    return contacts if isinstance(contacts, dict) else {}


def _transition_windows(context: "_Context") -> list[tuple[float, float]]:
    """Existing video events of a transition kind (exclusion only, never evidence)."""
    events = context.artifacts.get("events")
    events = events if isinstance(events, dict) else {}
    items = events.get("video_events") or events.get("events") or []
    windows: list[tuple[float, float]] = []
    for event in items if isinstance(items, list) else []:
        if not isinstance(event, dict):
            continue
        kind = str(event.get("event_type") or event.get("type") or "").lower()
        if "transition" not in kind and "cut" not in kind:
            continue
        try:
            windows.append((float(event.get("start_sec")), float(event.get("end_sec"))))
        except (TypeError, ValueError):
            continue
    return windows


OWN_WATERMARK_IOU = 0.5
OWN_WATERMARK_MIN_SIGHTINGS = 3
OWN_WATERMARK_MAX_SPAN_SEC = 5.0
OWN_WATERMARK_MIN_DURATION_FRACTION = 0.25


def _obs_identity(obs: dict[str, Any]) -> tuple[Any, ...]:
    box = obs.get("box_2d")
    box_tuple = tuple(float(value) for value in box) if isinstance(box, (list, tuple)) and len(box) == 4 else ()
    return (
        obs.get("frame_index"),
        float(obs.get("timestamp_sec") or 0.0),
        str(obs.get("raw_text") or obs.get("name") or ""),
        box_tuple,
    )


def _configured_line_words(line: str) -> list[str]:
    words: list[str] = []
    seen: set[str] = set()
    for variant in (normalise_for_match(line), normalise_for_match(line.replace(".", " "))):
        for word in variant.split():
            if word and word not in seen:
                seen.add(word)
                words.append(word)
    return words


def _word_matches_target(word: str, target: str) -> bool:
    if word == target:
        return True
    limit = fuzzy_limit(len(_letters_only(target)))
    if not limit:
        return False
    return _edit_distance(word, target, limit=limit) <= limit


def _match_own_watermark_line(
    normalised: str,
    configured_lines: list[tuple[str, list[str]]],
) -> str | None:
    obs_words = normalised.split()
    if not obs_words:
        return None
    for raw_line, line_words in configured_lines:
        if all(any(_word_matches_target(word, target) for target in line_words) for word in obs_words):
            return raw_line
    return None


def _detect_own_watermark(
    facts: dict[str, Any],
    own_watermark_texts: list[str],
    duration: float | None,
) -> dict[str, Any]:
    empty_skipped = {
        "count": 0,
        "timestamps": [],
        "texts": [],
        "matched_lines": [],
        "items": [],
    }
    if not own_watermark_texts:
        return {"skip_keys": set(), "skipped": empty_skipped}

    configured = [
        (line, words)
        for line in own_watermark_texts
        for words in (_configured_line_words(line),)
        if words
    ]
    if not configured:
        return {"skip_keys": set(), "skipped": empty_skipped}

    candidates: list[tuple[dict[str, Any], str]] = []
    for obs in _observations(facts, "texts"):
        matched_line = _match_own_watermark_line(obs["normalised"], configured)
        if matched_line is not None:
            candidates.append((obs, matched_line))

    if len(candidates) < OWN_WATERMARK_MIN_SIGHTINGS:
        return {"skip_keys": set(), "skipped": empty_skipped}

    min_span = (
        min(OWN_WATERMARK_MAX_SPAN_SEC, float(duration) * OWN_WATERMARK_MIN_DURATION_FRACTION)
        if duration and duration > 0
        else OWN_WATERMARK_MAX_SPAN_SEC
    )
    skip_keys: set[tuple[Any, ...]] = set()
    skipped_items: list[dict[str, Any]] = []
    for obs, matched_line in candidates:
        group = [
            other
            for other, _line in candidates
            if _box_iou(obs["box_2d"], other["box_2d"]) >= OWN_WATERMARK_IOU
        ]
        if len(group) < OWN_WATERMARK_MIN_SIGHTINGS:
            continue
        span = max(item["timestamp_sec"] for item in group) - min(item["timestamp_sec"] for item in group)
        if span + 1e-6 < min_span:
            continue
        skip_keys.add(_obs_identity(obs))
        skipped_items.append({
            "timestamp_sec": obs["timestamp_sec"],
            "text": obs["raw_text"],
            "matched_line": matched_line,
        })

    return {
        "skip_keys": skip_keys,
        "skipped": {
            "count": len(skipped_items),
            "timestamps": [item["timestamp_sec"] for item in skipped_items],
            "texts": [item["text"] for item in skipped_items],
            "matched_lines": sorted({item["matched_line"] for item in skipped_items}),
            "items": skipped_items,
        },
    }


def _in_transition(context: "_Context", timestamp: float) -> bool:
    return any(start - 0.5 <= timestamp <= end + 0.5
               for start, end in _transition_windows(context))


def check_text_cutoff(context: "_Context") -> list[QCIssue]:
    """A persistent track whose text is clipped by a frame edge (1.5% or closer)."""
    entry = context.entry("text_cutoff")
    edge = _number(_thresholds(entry), "edge_fraction", EDGE_FRACTION_DEFAULT)
    _require_ocr(context)
    contacts = _allowed_contacts(context)
    watermark_names = [
        normalise_for_match(name) for name in contacts.get("watermark_names") or []
        if normalise_for_match(name)
    ]
    by_text: dict[str, list[dict[str, Any]]] = {}
    for track in context.text_overlays_without_own_watermark():
        if not track["persistent"]:
            continue
        reading = track["dominant_normalised"]
        if any(_name_in_reading(name, reading) for name in watermark_names):
            continue
        observation = next(
            o for o in track["observations"] if o["raw_text"] == track["dominant"]
        )
        if not observation["clipped_by_edge"]:
            continue
        if _distance_from_edge(track["dominant_box"]) > edge:
            continue
        if _in_transition(context, track["first_ts"]) or _in_transition(context, track["end_ts"]):
            continue
        by_text.setdefault(reading, []).append(track)

    issues: list[QCIssue] = []
    for _reading, tracks in by_text.items():
        ordered = sorted(tracks, key=lambda t: (float(t["first_ts"]), float(t["end_ts"])))
        clusters: list[list[dict[str, Any]]] = [[ordered[0]]]
        cluster_end = float(ordered[0]["end_ts"])
        for track in ordered[1:]:
            if float(track["first_ts"]) <= cluster_end + 1.0:
                clusters[-1].append(track)
                cluster_end = max(cluster_end, float(track["end_ts"]))
            else:
                clusters.append([track])
                cluster_end = float(track["end_ts"])

        for cluster in clusters:
            first_ts = min(float(t["first_ts"]) for t in cluster)
            end_ts = max(float(t["end_ts"]) for t in cluster)
            worst_track = min(cluster, key=lambda t: _distance_from_edge(t["dominant_box"]))
            worst_dist = round(_distance_from_edge(worst_track["dominant_box"]), 4)
            corners = sorted({str(t["corner"]) for t in cluster if t.get("corner")})
            merged_ranges = _merge_time_ranges(
                [(t["first_ts"], t["end_ts"]) for t in cluster],
                max_gap=1.0,
            )
            total_seconds = round(sum(max(0.0, e - s) for s, e in merged_ranges), 3)
            issues.append(_candidate(
                "text_cutoff", entry,
                f'The text "{worst_track["dominant"]}" is cut off by the frame edge from '
                f'{_seconds(first_ts)} to {_seconds(end_ts)}.',
                {
                    "raw_text": worst_track["dominant"],
                    "seconds": total_seconds,
                    "edge_fraction": edge,
                    "distance_from_edge": worst_dist,
                    "box_2d": list(worst_track["dominant_box"]),
                    "view_ts": worst_track["dominant_ts"],
                    "corner": worst_track["corner"],
                    "corners": corners,
                },
                category="text",
                timestamp_start=round(first_ts, 3),
                timestamp_end=round(end_ts, 3),
            ))
    return issues


def _approved_phrase_words(config: dict[str, Any] | None) -> list[list[str]]:
    raw = (config or {}).get("approved_phrases") if isinstance(config, dict) else None
    phrases: list[list[str]] = []
    for item in raw if isinstance(raw, list) else []:
        words = normalise_for_match(item).split()
        if words:
            phrases.append(words)
    return phrases


def _approved_exempt_indices(words: list[str], phrases: list[list[str]]) -> set[int]:
    if not words or not phrases:
        return set()
    exempt: set[int] = set()
    n = len(words)
    for phrase in phrases:
        m = len(phrase)
        if m <= n:
            for start in range(0, n - m + 1):
                if words[start:start + m] == phrase:
                    exempt.update(range(start, start + m))
        if n >= 2 and n < m:
            for start in range(0, m - n + 1):
                if phrase[start:start + n] == words:
                    exempt.update(range(0, n))
                    break
    return exempt


SCENE_MIN_SIGHTINGS_DEFAULT = 3
SCENE_MIN_BOX_HEIGHT_DEFAULT = 0.03
SCENE_MIN_BOX_AREA_DEFAULT = 0.002
SCENE_MAX_FINDINGS_DEFAULT = 3
_LK_PHONE_PREFIX_RE = re.compile(r"^\s*(?:\+?94|0094|0)\d")


def _scene_track_qualifies(track: dict[str, Any], scene_cfg: dict[str, Any]) -> bool:
    min_sightings = int(_number(scene_cfg, "min_sightings", SCENE_MIN_SIGHTINGS_DEFAULT))
    min_height = _number(scene_cfg, "min_box_height", SCENE_MIN_BOX_HEIGHT_DEFAULT)
    min_area = _number(scene_cfg, "min_box_area", SCENE_MIN_BOX_AREA_DEFAULT)
    if int(track.get("dominant_support") or 0) < min_sightings:
        return False
    if int(track.get("dominant_legibility_rank") or 0) < 2:
        return False
    box = track.get("dominant_box")
    if not isinstance(box, (list, tuple)) or len(box) != 4:
        return False
    height = max(0.0, float(box[2]) - float(box[0]))
    width = max(0.0, float(box[3]) - float(box[1]))
    return height >= min_height and (height * width) >= min_area


def _is_sri_lankan_phone(raw_shown: str, normalised: str) -> bool:
    if not _LK_PHONE_PREFIX_RE.match(str(raw_shown or "")):
        return False
    return len(normalised) == 10 and normalised.startswith("0")


def _is_cosmetics_lk_style_url(site: str) -> bool:
    host = str(site or "").strip().lower()
    return host.endswith(".lk") or "cosmetics" in host


def check_spelling_catalog(context: "_Context") -> list[QCIssue]:
    """ONE matcher over two catalogues: brand (must_fix) and term (recommended).

    The dominant EXACT reading of a persistent track is compared window by window
    (same number of words as the entry) after the deterministic normalisation. An
    exact / variant / suffix / no-space match is never an issue; only a fuzzy match
    within the entry's distance budget is, and never for a window that is itself an
    ordinary English word or phrase.
    """
    entry = context.entry("spelling_catalog")
    brand, term = load_catalogues(context.config)
    if not brand and not term:
        raise CheckUnavailable("both text catalogues are empty")
    _require_ocr(context)
    issues: list[QCIssue] = []
    seen: set[tuple[Any, ...]] = set()
    approved_phrases = _approved_phrase_words(context.config)
    catalogues = (
        ("brand", brand, "must_fix", BRAND_SPELLING_TITLE),
        ("term", term, "recommended", TERM_SPELLING_TITLE),
    )
    for track in context.text_overlays_without_own_watermark():
        context.suppression_counts["fragment"] += int(track.get("fragments_discarded") or 0)
        if not track["persistent"]:
            continue
        dominant = track["dominant"]
        words = track["dominant_normalised"].split()
        if not words:
            continue
        exempt_indices = _approved_exempt_indices(words, approved_phrases)
        unconfirmed = bool(track.get("unconfirmed"))
        for catalogue, entries, base_severity, issue_title in catalogues:
            for item in entries:
                width = max(1, int(item["words"]))
                if width > len(words):
                    continue
                for start in range(0, len(words) - width + 1):
                    window = " ".join(words[start:start + width])
                    match = match_window(window, item, suppressed=context.suppression_counts)
                    if not match or match["kind"] != "fuzzy":
                        continue
                    if all(idx in exempt_indices for idx in range(start, start + width)):
                        context.suppression_counts["approved_phrase"] += 1
                        continue
                    if is_common_phrase(window):
                        context.suppression_counts["dictionary"] += 1
                        continue  # the guard looks at the ON-SCREEN window only
                    key = (track["first_ts"], item["entry"], catalogue, window)
                    if key in seen:
                        continue
                    seen.add(key)
                    short_entry = int(item["letters"]) <= 5
                    severity = "recommended" if (unconfirmed or short_entry) else base_severity
                    if unconfirmed:
                        description = (
                            f'Text "{dominant}" at {_seconds(track["first_ts"])} looks like '
                            f'a misspelling of "{item["entry"]}" (could not confirm the full text).'
                        )
                    else:
                        description = (
                            f'Text "{dominant}" at {_seconds(track["first_ts"])} looks like '
                            f'a misspelling of "{item["entry"]}".'
                        )
                    issues.append(_candidate(
                        "spelling_catalog",
                        {**entry, "severity": severity},
                        description,
                        {
                            "raw_text": dominant,
                            "dominant_reading": dominant,
                            "matched_entry": item["entry"],
                            "catalogue": catalogue,
                            "distance": match["distance"],
                            "window": window,
                            "normalised_window": window,
                            "unconfirmed": unconfirmed,
                            "start_sec": round(track["first_ts"], 3),
                            "end_sec": round(track["end_ts"], 3),
                            "box_2d": list(track["dominant_box"]),
                            "view_ts": track["dominant_ts"],
                        },
                        title=issue_title,
                        category="text",
                        timestamp_start=round(track["first_ts"], 3),
                        timestamp_end=round(track["end_ts"], 3),
                    ))

    scene_cfg = context.scene_text_config()
    scene_cap = int(_number(scene_cfg, "max_findings", SCENE_MAX_FINDINGS_DEFAULT))
    for track in context.scene_tracks():
        if context.scene_findings_emitted >= scene_cap:
            break
        if not _scene_track_qualifies(track, scene_cfg):
            continue
        dominant = track["dominant"]
        words = track["dominant_normalised"].split()
        if not words:
            continue
        exempt_indices = _approved_exempt_indices(words, approved_phrases)
        for catalogue, entries, _base_severity, issue_title in catalogues:
            for item in entries:
                if context.scene_findings_emitted >= scene_cap:
                    break
                width = max(1, int(item["words"]))
                if width > len(words):
                    continue
                for start in range(0, len(words) - width + 1):
                    if context.scene_findings_emitted >= scene_cap:
                        break
                    window = " ".join(words[start:start + width])
                    match = match_window(window, item, suppressed=context.suppression_counts)
                    if not match or match["kind"] != "fuzzy":
                        continue
                    if all(idx in exempt_indices for idx in range(start, start + width)):
                        context.suppression_counts["approved_phrase"] += 1
                        continue
                    if is_common_phrase(window):
                        context.suppression_counts["dictionary"] += 1
                        continue
                    key = ("scene", track["first_ts"], item["entry"], catalogue, window)
                    if key in seen:
                        continue
                    seen.add(key)
                    context.scene_findings_emitted += 1
                    issues.append(_candidate(
                        "spelling_catalog",
                        {**entry, "severity": "recommended"},
                        f'In-footage text "{dominant}" at {_seconds(track["first_ts"])} looks like '
                        f'a misspelling of "{item["entry"]}".',
                        {
                            "raw_text": dominant,
                            "dominant_reading": dominant,
                            "matched_entry": item["entry"],
                            "catalogue": catalogue,
                            "distance": match["distance"],
                            "window": window,
                            "normalised_window": window,
                            "text_kind": "scene",
                            "start_sec": round(track["first_ts"], 3),
                            "end_sec": round(track["end_ts"], 3),
                            "box_2d": list(track["dominant_box"]),
                            "view_ts": track["dominant_ts"],
                        },
                        title=issue_title,
                        category="text",
                        timestamp_start=round(track["first_ts"], 3),
                        timestamp_end=round(track["end_ts"], 3),
                    ))
    return issues


def normalise_phone(value: Any) -> str:
    """Digits only, in the project's local format: +94 76 626 8658 -> 0766268658."""
    digits = re.sub(r"\D", "", str(value or ""))
    if digits.startswith("0094"):
        digits = "0" + digits[4:]
    elif digits.startswith("94"):
        digits = "0" + digits[2:]
    return digits


def _whatsapp_number(text: str) -> str | None:
    """wa.me/<number> and api.whatsapp.com/send?phone=<number> are phone numbers."""
    lowered = str(text or "").lower()
    for pattern in (
        r"wa\.me/(\+?\d[\d\s\-]{6,})",
        r"api\.whatsapp\.com/send\?phone=(\+?\d[\d\s\-]{6,})",
    ):
        match = re.search(pattern, lowered)
        if match:
            return normalise_phone(match.group(1))
    return None


def normalise_website(value: Any) -> str:
    """Lowercase host only: https://www.Cosmetics.lk/x -> cosmetics.lk.

    A caption that is still fading in can be read as "w." or "ww."; that is a
    half-read "www.", never a different website.
    """
    text = str(value or "").strip().lower()
    text = re.sub(r"^https?://", "", text)
    text = re.sub(r"^w{1,3}\.", "", text)
    return text.split("/")[0].split("?")[0]


# A host that is only the end of an approved one ("plementvault.lk") is a cut-off
# reading of it when at least this share of the approved host is visible.
PARTIAL_HOST_MIN_FRACTION = 0.6


def _is_partial_reading(site: str, allowed_sites: set[str]) -> bool:
    """True when ``site`` is an approved host whose first letters were not readable."""
    return any(
        site != allowed
        and allowed.endswith(site)
        and len(site) >= PARTIAL_HOST_MIN_FRACTION * len(allowed)
        for allowed in allowed_sites
    )


def _contact_hits(
    reading: str,
    allowed_phones: set[str],
    allowed_sites: set[str],
    *,
    is_scene: bool,
) -> list[tuple[str, str, str]]:
    """The unapproved contacts of one reading: [(kind, shown, compared)]."""
    hits: list[tuple[str, str, str]] = []
    spans: list[tuple[int, int]] = []
    for match in URL_PATTERN.finditer(reading):
        url = match.group(0)
        spans.append(match.span())
        number = _whatsapp_number(url)
        if number is not None:
            if is_scene and not _is_sri_lankan_phone(url.split("/")[-1].split("=")[-1], number):
                continue
            if allowed_phones and number not in allowed_phones:
                hits.append(("phone", url, number))
            continue
        site = normalise_website(url)
        if is_scene and not _is_cosmetics_lk_style_url(site):
            continue
        if not allowed_sites or site in allowed_sites or _is_partial_reading(site, allowed_sites):
            continue
        hits.append(("website", url, site))
    for match in PHONE_PATTERN.finditer(reading):
        if any(start <= match.start() < end for start, end in spans):
            continue  # already compared as a URL / WhatsApp number
        shown = match.group(0).strip()
        phone = normalise_phone(shown)
        if is_scene:
            if not _is_sri_lankan_phone(shown, phone):
                continue
        elif not 9 <= len(phone) <= 12:
            continue
        if allowed_phones and phone not in allowed_phones:
            hits.append(("phone", shown, phone))
    return hits


def check_contact_mismatch(context: "_Context") -> list[QCIssue]:
    """Phone numbers and URLs that are not in allowed_contacts, one issue per contact.

    The OCR can return one caption in several shapes (the website alone, then the
    whole line), which makes several tracks. They are the same problem, so every
    sighting of one contact is merged into a single issue with its time ranges.
    """
    entry = context.entry("contact_mismatch")
    contacts = _allowed_contacts(context)
    allowed_phones = {
        normalise_phone(value) for value in contacts.get("phones") or []
        if normalise_phone(value)
    }
    allowed_sites = {
        normalise_website(value) for value in contacts.get("websites") or []
        if normalise_website(value)
    }
    if not allowed_phones and not allowed_sites:
        raise CheckUnavailable("allowed contacts are empty")
    _require_ocr(context)

    def collect(tracks: list[dict[str, Any]], *, is_scene: bool) -> dict[tuple[str, str], list]:
        grouped: dict[tuple[str, str], list[tuple[str, dict[str, Any]]]] = {}
        for track in tracks:
            reading = track.get("dominant_latin_text", track["dominant"])
            if not reading:
                continue
            for kind, shown, compared in _contact_hits(
                reading, allowed_phones, allowed_sites, is_scene=is_scene,
            ):
                grouped.setdefault((kind, compared), []).append((shown, track))
        return grouped

    overlay = collect(
        [track for track in context.overlays("texts") if track["persistent"]], is_scene=False,
    )
    issues = [
        _contact_issue(entry, sightings, kind, compared)
        for (kind, compared), sightings in overlay.items()
    ]

    scene_cfg = context.scene_text_config()
    scene_cap = int(_number(scene_cfg, "max_findings", SCENE_MAX_FINDINGS_DEFAULT))
    scene = collect(
        [track for track in context.scene_tracks() if _scene_track_qualifies(track, scene_cfg)],
        is_scene=True,
    )
    for (kind, compared), sightings in scene.items():
        if context.scene_findings_emitted >= scene_cap:
            break
        if (kind, compared) in overlay:
            continue  # the same contact is already reported from the captions
        context.scene_findings_emitted += 1
        issues.append(_contact_issue(entry, sightings, kind, compared, is_scene=True))
    return issues


def _contact_issue(
    entry: dict[str, Any],
    sightings: list[tuple[str, dict[str, Any]]],
    kind: str,
    compared: str,
    *,
    is_scene: bool = False,
) -> QCIssue:
    """One contact_mismatch issue covering every sighting of one contact."""
    ranges = _merge_time_ranges([(t["first_ts"], t["end_ts"]) for _shown, t in sightings])
    # The fullest reading: "www.x.lk" rather than a half-faded "w.x.lk".
    shown, track = max(
        sightings, key=lambda item: (len(item[0]), int(item[1].get("dominant_support") or 0)),
    )
    if kind == "website" and re.match(r"w{1,2}\.", shown, re.IGNORECASE):
        shown = compared  # never quote a half-faded "ww."
    when = ", ".join(_seconds(start) for start, _end in ranges)
    prefix = "In-footage text " if is_scene else ""
    if kind == "phone":
        issue_entry = {**entry, "severity": "recommended"}
        description = (
            f'{prefix}Phone number not in the approved list - confirm it is an official number '
            f'(phone "{shown}" at {when}).'
        )
    else:
        issue_entry = {**entry, "severity": "recommended"} if is_scene else entry
        description = f'{prefix}The {kind} "{shown}" at {when} is not an approved website.'
    values = {
        "raw_text": track["dominant"],
        "kind": kind,
        "value": compared,
        "shown": shown,
        "start_sec": ranges[0][0],
        "end_sec": ranges[-1][1],
        "ranges": [{"start_sec": start, "end_sec": end} for start, end in ranges],
        "box_2d": list(track["dominant_box"]),
        "view_ts": track["dominant_ts"],
        "box_start_sec": round(track["first_ts"], 3),
        "box_end_sec": round(track["end_ts"], 3),
    }
    if is_scene:
        values["text_kind"] = "scene"
    return _candidate(
        "contact_mismatch", issue_entry,
        description,
        values,
        category="text",
        timestamp_start=ranges[0][0],
        timestamp_end=ranges[-1][1],
    )


def _name_in_reading(name: str, reading: str) -> bool:
    """A configured name in a normalised reading (short names need word edges)."""
    if not name or not reading:
        return False
    if len(name) <= 3:
        return re.search(rf"(?<![a-z0-9]){re.escape(name)}(?![a-z0-9])", reading) is not None
    return name in reading


def _merge_time_ranges(
    ranges: list[tuple[float, float]],
    *,
    max_gap: float = 1.0,
) -> list[tuple[float, float]]:
    if not ranges:
        return []
    ordered = sorted((float(s), float(e)) for s, e in ranges)
    merged: list[list[float]] = [[ordered[0][0], ordered[0][1]]]
    for start, end in ordered[1:]:
        if start <= merged[-1][1] + max_gap:
            if end > merged[-1][1]:
                merged[-1][1] = end
        else:
            merged.append([start, end])
    return [(round(s, 3), round(e, 3)) for s, e in merged]


def check_watermark(context: "_Context") -> list[QCIssue]:
    """An editing-app watermark (configured name) on screen for a persistent track."""
    entry = context.entry("watermark")
    contacts = _allowed_contacts(context)
    names = [
        normalise_for_match(name) for name in contacts.get("watermark_names") or []
        if normalise_for_match(name)
    ]
    if not names:
        raise CheckUnavailable("no watermark names are configured")
    _require_ocr(context)
    grouped: dict[str, list[tuple[str, dict[str, Any]]]] = {}
    sources = (
        ("watermark", context.overlays("watermarks")),
        ("text", context.overlays("texts")),
    )
    for source, tracks in sources:
        for track in tracks:
            if not track["persistent"]:
                continue
            reading = track["dominant_normalised"]
            matched = next((name for name in names if _name_in_reading(name, reading)), None)
            if matched is None:
                continue
            grouped.setdefault(matched, []).append((source, track))

    issues: list[QCIssue] = []
    for matched, items in grouped.items():
        merged_ranges = _merge_time_ranges(
            [(track["first_ts"], track["end_ts"]) for _src, track in items],
            max_gap=1.0,
        )
        first_start = merged_ranges[0][0]
        last_end = merged_ranges[-1][1]
        total_seconds = round(sum(max(0.0, e - s) for s, e in merged_ranges), 3)
        corners = sorted({str(track["corner"]) for _src, track in items if track.get("corner")})
        used_sources = sorted({src for src, _track in items})

        reading_counts: dict[str, int] = {}
        for _src, track in items:
            raw = str(track["dominant"])
            reading_counts[raw] = reading_counts.get(raw, 0) + max(1, len(track.get("observations") or []))
        most_common_raw = max(
            reading_counts.items(),
            key=lambda kv: (kv[1], len(kv[0]), kv[0]),
        )[0]
        longest_track = max(
            (track for _src, track in items),
            key=lambda t: (float(t.get("span_sec") or 0.0), float(t["end_ts"]) - float(t["first_ts"])),
        )
        corners_label = ", ".join(corners)
        issues.append(_candidate(
            "watermark", entry,
            f'The editing-app watermark "{most_common_raw}" is on screen from '
            f'{_seconds(first_start)} to {_seconds(last_end)} (corners: {corners_label}).',
            {
                "watermark_name": matched,
                "corners": corners,
                "ranges": [{"start_sec": s, "end_sec": e} for s, e in merged_ranges],
                "seconds": total_seconds,
                "start_sec": round(first_start, 3),
                "end_sec": round(last_end, 3),
                "raw_text": most_common_raw,
                "box_2d": list(longest_track["dominant_box"]),
                "view_ts": longest_track["dominant_ts"],
                "sources": used_sources,
            },
            category="text",
            timestamp_start=round(first_start, 3),
            timestamp_end=round(last_end, 3),
        ))
    return issues


def text_height_distribution(facts: dict[str, Any] | None) -> list[float]:
    """Overlay text-line box heights as a fraction of the frame (measure only)."""
    heights: list[float] = []
    for entry in (facts or {}).get("texts") or []:
        if not isinstance(entry, dict):
            continue
        if str(entry.get("text_kind") or "scene").lower() != "overlay":
            continue
        box = entry.get("box_2d")
        if isinstance(box, (list, tuple)) and len(box) == 4:
            heights.append(round(max(0.0, float(box[2]) - float(box[0])), 4))
    return sorted(heights)


def check_sinhala_spelling(context: "_Context") -> list[QCIssue]:
    entry = context.entry("sinhala_spelling")
    max_findings = int(_number(_thresholds(entry), "max_findings", 5))
    payload = context.artifacts.get("sinhala_proofread")
    if not isinstance(payload, dict):
        payload = context.ocr_facts().get("sinhala_proofread")
    if not isinstance(payload, dict):
        return []
    if str(payload.get("status") or "").lower() != "measured":
        return []
    items = payload.get("items")
    if not isinstance(items, list) or not items:
        return []
    issues: list[QCIssue] = []
    for item in items[:max_findings]:
        if not isinstance(item, dict):
            continue
        line = str(item.get("line") or item.get("raw_text") or "").strip()
        suspected = str(item.get("suspected_word") or "").strip()
        correction = str(item.get("suggested_correction") or "").strip()
        if not line or not suspected:
            continue
        first_ts = _to_float(item.get("first_ts"))
        end_ts = _to_float(item.get("end_ts"))
        # double_checked is absent when no second look was made (older reports, tests).
        label = "AI-checked"
        if item.get("double_checked") is False:
            label = "AI-checked, not double-checked on the picture"
        likely = f' (likely "{correction}")' if correction else ""
        desc = (
            f'Text "{line}" at {_seconds(first_ts)} may be misspelled: '
            f'"{suspected}"{likely} [{label}].'
        )
        issues.append(_candidate(
            "sinhala_spelling",
            {**entry, "severity": "recommended"},
            desc,
            {
                "raw_text": str(item.get("raw_text") or line),
                "line": line,
                "suspected_word": suspected,
                "suggested_correction": correction,
                "reason": str(item.get("reason") or ""),
                "confidence": _to_float(item.get("confidence")),
                "ai_checked": True,
                "source_label": "AI-checked",
                "start_sec": round(first_ts, 3) if first_ts is not None else None,
                "end_sec": round(end_ts, 3) if end_ts is not None else None,
                "box_2d": list(item.get("box_2d") or []),
                "view_ts": _to_float(item.get("view_ts")),
                "double_checked": item.get("double_checked"),
            },
            title=str(entry.get("title") or "Possible Sinhala spelling issue"),
            category="text",
            timestamp_start=round(first_ts, 3) if first_ts is not None else None,
            timestamp_end=round(end_ts, 3) if end_ts is not None else None,
            allow_non_latin=True,
        ))
    return issues


def check_sinhala_unjoined(context: "_Context") -> list[QCIssue]:
    """Sinhala letters that must be joined but are drawn apart: ONE issue per video.

    It is one export or font problem, so every caption it was seen in goes on one card.
    The fact comes from the zoomed second look (preprocessor/caption_recheck.py).
    """
    entry = context.entry("sinhala_unjoined")
    payload = context.artifacts.get("sinhala_proofread")
    unjoined = payload.get("unjoined") if isinstance(payload, dict) else None
    if not isinstance(unjoined, dict):
        return []  # no caption with such letters
    if unjoined.get("status") != "measured":
        raise CheckUnavailable(str(unjoined.get("reason") or "the captions were not re-read"))
    captions = [row for row in unjoined.get("captions") or [] if isinstance(row, dict)]
    if not captions:
        return []
    words = list(dict.fromkeys(word for row in captions for word in row.get("words") or []))
    ranges = _merge_time_ranges([(row["first_ts"], row["end_ts"]) for row in captions])
    when = ", ".join(_seconds(start) for start, _end in ranges)
    quoted = ", ".join(f'"{word}"' for word in words[:5])
    return [_candidate(
        "sinhala_unjoined",
        {**entry, "severity": "recommended"},
        f"Letters that should be joined are drawn apart in {quoted} at {when}. "
        "Use a Sinhala font or text tool that joins them [AI-checked].",
        {
            "words": words,
            "captions": [str(row.get("line") or "") for row in captions],
            "captions_checked": unjoined.get("captions_checked"),
            "ai_checked": True,
            "source_label": "AI-checked",
            "start_sec": ranges[0][0],
            "end_sec": ranges[-1][1],
            "ranges": [{"start_sec": start, "end_sec": end} for start, end in ranges],
            "box_2d": list(captions[0].get("box_2d") or []),
            "view_ts": _to_float(captions[0].get("view_ts")),
        },
        category="text",
        timestamp_start=ranges[0][0],
        timestamp_end=ranges[-1][1],
        allow_non_latin=True,
    )]


def check_text_too_small(context: "_Context") -> list[QCIssue]:
    """MEASURE ONLY (enabled=false): no threshold is claimed from four videos."""
    context.entry("text_too_small")
    _require_ocr(context)
    return []


def check_safe_zone(context: "_Context") -> list[QCIssue]:
    """Disabled until the platform safe-zone numbers come from the user."""
    entry = context.entry("safe_zone")
    zones = _thresholds(entry).get("zones") or []
    if not zones:
        raise CheckUnavailable("no safe-zone numbers are configured")
    _require_ocr(context)
    return []


# The text checks are registered here, after their definitions, so this module
# still defines CHECK_FUNCTIONS once (the Part 1 table above is untouched).
CHECK_FUNCTIONS.update({
    "text_cutoff": check_text_cutoff,
    "spelling_catalog": check_spelling_catalog,
    "sinhala_spelling": check_sinhala_spelling,
    "sinhala_unjoined": check_sinhala_unjoined,
    "contact_mismatch": check_contact_mismatch,
    "watermark": check_watermark,
    "text_too_small": check_text_too_small,
    "safe_zone": check_safe_zone,
})
