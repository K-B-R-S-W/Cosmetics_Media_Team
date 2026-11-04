"""eval/make_defect_clips.py — known-defect variants of the clean golden source.

P5 Part 1 STEP 4. No Gemini, no model, no network: ffmpeg only.

Every variant carries exactly ONE known defect (or is a CONTROL that must not
fire) and the manifest records the check id and the time range, so
``eval/qc_defect_eval.py`` can compare what the checks said with what was
injected.

Output: ``eval/out/defect_clips/`` (gitignored, never committed).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
EVAL_DIR = Path(__file__).resolve().parent
VIDEO_DIR = REPO_ROOT.parent / "Test" / "ALL VIDEOS"
SOURCE_NAME = "cosmetic lk camera movement video + edits.mp4"
OUT_DIR = EVAL_DIR / "out" / "defect_clips"
MANIFEST_NAME = "manifest.json"

try:  # the backend .env holds FFMPEG_PATH/FFPROBE_PATH on this machine
    from dotenv import load_dotenv

    load_dotenv(REPO_ROOT / "backend" / ".env")
except Exception:  # pragma: no cover - dotenv is optional here
    pass

FFMPEG_BIN = os.getenv("FFMPEG_PATH", "ffmpeg")
FFPROBE_BIN = os.getenv("FFPROBE_PATH", "ffprobe")

# Where each defect goes (seconds) on the 71 s clean source.
BLACK_AT = (20.0, 21.5)
FREEZE_AT = (30.0, 32.5)
SILENCE_AT = (25.0, 28.0)
CLIP_AT = (5.0, 9.0)
TITLE_CARD_AT = (10.0, 13.0)
FADE_AT = 40.0


def _available(binary: str) -> bool:
    return bool(binary) and (Path(binary).exists() or shutil.which(binary) is not None)


def _require_tools() -> None:
    if not _available(FFMPEG_BIN) or not _available(FFPROBE_BIN):
        raise SystemExit(
            "ffmpeg/ffprobe are not available: set FFMPEG_PATH/FFPROBE_PATH or put them on PATH"
        )


def _run(arguments: list[str]) -> None:
    completed = subprocess.run(
        [FFMPEG_BIN, "-hide_banner", "-nostats", "-y", *arguments],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    if completed.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {completed.stderr[-1200:]}")


def probe(path: Path) -> dict:
    completed = subprocess.run(
        [FFPROBE_BIN, "-v", "error", "-show_entries",
         "stream=codec_type,width,height,avg_frame_rate,duration,sample_rate,channels:format=duration",
         "-of", "json", str(path)],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    payload = json.loads(completed.stdout or "{}")
    streams = [s for s in (payload.get("streams") or []) if isinstance(s, dict)]
    video = next((s for s in streams if s.get("codec_type") == "video"), {})
    audio = next((s for s in streams if s.get("codec_type") == "audio"), {})
    rate = str(video.get("avg_frame_rate") or "0/1")
    try:
        numerator, denominator = (float(part) for part in rate.split("/"))
        fps = numerator / denominator if denominator else 0.0
    except (ValueError, ZeroDivisionError):
        fps = 0.0
    return {
        "duration": float((payload.get("format") or {}).get("duration") or 0.0),
        "width": int(video.get("width") or 0),
        "height": int(video.get("height") or 0),
        "fps": round(fps, 3),
        "has_audio": bool(audio),
        "sample_rate": int(audio.get("sample_rate") or 0),
        "channels": int(audio.get("channels") or 0),
    }


def _video_encode() -> list[str]:
    return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"]


def _audio_encode() -> list[str]:
    return ["-c:a", "aac", "-b:a", "192k"]


def _still(source: Path, at_seconds: float, out_path: Path) -> Path:
    """One PNG frame at ``at_seconds`` (used to build a frozen picture)."""
    _run(["-ss", f"{at_seconds:.3f}", "-i", str(source), "-frames:v", "1", str(out_path)])
    return out_path


def _with_still_overlay(source: Path, out_path: Path, still: Path,
                        start: float, end: float, duration: float) -> None:
    """Overlay a single still over [start, end]: a genuinely frozen picture.

    ``-t`` is required: a ``-loop 1`` image is an infinite input.
    """
    _run([
        "-i", str(source), "-loop", "1", "-i", str(still),
        "-filter_complex",
        f"[0:v][1:v]overlay=0:0:enable='between(t,{start:g},{end:g})'[v]",
        "-map", "[v]", "-map", "0:a", "-t", f"{duration:.3f}",
        *_video_encode(), *_audio_encode(), str(out_path),
    ])


def _manifest_entry(file: str, kind: str, check_id: str | None, note: str,
                    start: float | None = None, end: float | None = None) -> dict:
    return {
        "file": file,
        "kind": kind,
        "check_id": check_id,
        "start_sec": start,
        "end_sec": end,
        "note": note,
    }


# --------------------------------------------------------------------------- #
# the ten injected defects
# --------------------------------------------------------------------------- #
def build_black(source: Path, out_dir: Path, info: dict) -> dict:
    name = "defect_black_frames.mp4"
    start, end = BLACK_AT
    _run([
        "-i", str(source),
        "-vf", f"drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill:enable='between(t,{start:g},{end:g})'",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "defect", "black_frames",
                           f"{end - start:.1f} s of black at {start:g} s", start, end)


def build_freeze(source: Path, out_dir: Path, info: dict) -> dict:
    name = "defect_freeze_frames.mp4"
    start, end = FREEZE_AT
    still = _still(source, start, out_dir / "_still_freeze.png")
    _with_still_overlay(source, out_dir / name, still, start, end, info["duration"])
    still.unlink(missing_ok=True)
    return _manifest_entry(name, "defect", "freeze_frames",
                           f"{end - start:.1f} s frozen picture at {start:g} s", start, end)


def build_silence(source: Path, out_dir: Path, info: dict) -> dict:
    name = "defect_silence.mp4"
    start, end = SILENCE_AT
    _run([
        "-i", str(source),
        "-af", f"volume=enable='between(t,{start:g},{end:g})':volume=0",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "defect", "silence",
                           f"{end - start:.1f} s silent gap at {start:g} s", start, end)


def build_short_audio(source: Path, out_dir: Path, info: dict) -> dict:
    name = "defect_short_audio.mp4"
    keep = max(info["duration"] - 2.0, 1.0)
    _run([
        "-i", str(source),
        "-af", f"atrim=0:{keep:.3f},asetpts=N/SR/TB",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "defect", "stream_length_mismatch",
                           "the audio is 2 s shorter than the picture")


def build_pillarbox(source: Path, out_dir: Path, info: dict) -> dict:
    name = "defect_pillarbox_4x3.mp4"
    _run([
        "-i", str(source),
        "-vf", (
            "scale=1440:1080:force_original_aspect_ratio=decrease,"
            "pad=1440:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1"
        ),
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "defect", "aspect_ratio",
                           "pillarboxed 4:3 frame instead of 9:16")


def build_clipped_channel(source: Path, out_dir: Path, info: dict) -> dict:
    """+18 dB on the LEFT channel of a stereo copy for one section, stored as s16."""
    name = "defect_clipped_channel.mov"
    start, end = CLIP_AT
    end_of_file = info["duration"]
    _run([
        "-i", str(source),
        "-filter_complex", (
            "[0:a]pan=stereo|c0=c0|c1=c0[st];"
            "[st]asplit=3[x1][x2][x3];"
            f"[x1]atrim=0:{start:g},asetpts=N/SR/TB[s1];"
            f"[x2]atrim={start:g}:{end:g},asetpts=N/SR/TB,volume=18dB[s2];"
            f"[x3]atrim={end:g}:{end_of_file:.3f},asetpts=N/SR/TB[s3];"
            "[s1][s2][s3]concat=n=3:v=0:a=1[cat];"
            "[cat]pan=stereo|c0=c0|c1=0.1259*c1[a]"
        ),
        "-map", "0:v", "-map", "[a]",
        *_video_encode(), "-c:a", "pcm_s16le", str(out_dir / name),
    ])
    return _manifest_entry(name, "defect", "hard_clipping",
                           f"left channel clipped at +18 dB from {start:g} s to {end:g} s",
                           start, end)


def build_quiet(source: Path, out_dir: Path, info: dict) -> dict:
    name = "defect_quiet_audio.mp4"
    _run([
        "-i", str(source), "-af", "volume=-9dB",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "defect", "loudness_range",
                           "the whole audio is 9 dB quieter")


def build_duplicated_frames(source: Path, out_dir: Path, info: dict) -> dict:
    name = "defect_duplicated_frames.mp4"
    target_fps = max(int(round((info["fps"] or 30.0) * 2)), 2)
    _run([
        "-i", str(source), "-vf", f"fps={target_fps}",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "defect", "stutter",
                           f"frame rate doubled to {target_fps} fps by repeating frames")


def build_blurred(source: Path, out_dir: Path, info: dict) -> dict:
    name = "defect_blurred.mp4"
    _run([
        "-i", str(source), "-vf", "gblur=sigma=8",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "defect", "sustained_soft", "the whole picture is heavily blurred")


def build_downscaled(source: Path, out_dir: Path, info: dict) -> dict:
    name = "defect_downscaled_480.mp4"
    _run([
        "-i", str(source), "-vf", "scale=480:-2,setsar=1",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "defect", "resolution", "downscaled to 480 px wide")


# --------------------------------------------------------------------------- #
# the four controls: they must NOT fire
# --------------------------------------------------------------------------- #
def build_control_title_card(source: Path, out_dir: Path, info: dict) -> dict:
    """A static-looking title card with a moving box: no frozen picture."""
    name = "control_title_card.mp4"
    start, end = TITLE_CARD_AT
    still = _still(source, start, out_dir / "_still_title.png")
    _run([
        "-i", str(source), "-loop", "1", "-i", str(still),
        "-filter_complex", (
            f"[0:v][1:v]overlay=0:0:enable='between(t,{start:g},{end:g})'[bg];"
            "[bg]crop=w=iw-80:h=ih-80:x='40+40*sin(3*t)':y='40+40*cos(3*t)',"
            "scale=1080:1920[v]"
        ),
        "-map", "[v]", "-map", "0:a", "-t", f"{info['duration']:.3f}",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    still.unlink(missing_ok=True)
    return _manifest_entry(name, "control", "freeze_frames",
                           f"static title card with a moving box {start:g}-{end:g} s",
                           start, end)


def build_control_end_silence(source: Path, out_dir: Path, info: dict) -> dict:
    """Silence in the LAST 3 s only: the outro ignore window must swallow it."""
    name = "control_end_silence.mp4"
    end = info["duration"]
    start = max(end - 3.0, 0.0)
    _run([
        "-i", str(source),
        "-af", f"volume=enable='between(t,{start:.3f},{end:.3f})':volume=0",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "control", "silence",
                           "the last 3 s are silent (ignored by outro_ignore_sec)",
                           start, end)


def build_control_short_fade(source: Path, out_dir: Path, info: dict) -> dict:
    """A 0.6 s dip to black and back: shorter than the 1.0 s black limit."""
    name = "control_short_fade.mp4"
    end = info["duration"]
    _run([
        "-i", str(source),
        "-filter_complex", (
            "[0:v]split=2[a][b];"
            f"[a]trim=0:{FADE_AT + 0.3:g},setpts=PTS-STARTPTS,"
            f"fade=t=out:st={FADE_AT:g}:d=0.3[first];"
            f"[b]trim={FADE_AT + 0.3:g}:{end:.3f},setpts=PTS-STARTPTS,"
            "fade=t=in:st=0:d=0.3[second];"
            "[first][second]concat=n=2:v=1:a=0[v]"
        ),
        "-map", "[v]", "-map", "0:a",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "control", "black_frames",
                           "a 0.6 s fade to black and back at 40 s", FADE_AT, FADE_AT + 0.6)


def build_control_limited_audio(source: Path, out_dir: Path, info: dict) -> dict:
    """Heavily limited but never clipped: peaks capped at 0.9, below the 0.999 test."""
    name = "control_limited_audio.mp4"
    _run([
        "-i", str(source), "-af", "alimiter=limit=0.9:level=false",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "control", "hard_clipping",
                           "heavily limited audio capped at 0.9 full scale")


# --------------------------------------------------------------------------- #
# one injected variant per CANDIDATE detector (P5 STEP 5, measure only)
# --------------------------------------------------------------------------- #
CANDIDATE_AT = {"stray": 35.0, "hunting": (20.0, 23.0)}


def build_candidate_stray_frame(source: Path, out_dir: Path, info: dict) -> dict:
    """Insert one foreign frame (A-B-A) at 35 s: exactly one frame, by frame number."""
    name = "candidate_stray_frame.mp4"
    at = CANDIDATE_AT["stray"]
    fps = info.get("fps") or 30.0
    frame_number = int(round(at * fps))
    # A frame from a DIFFERENT shot (20 s earlier), so the A-B-A is unambiguous.
    still = _still(source, max(at - 20.0, 0.0), out_dir / "_still_stray.png")
    _run([
        "-i", str(source), "-loop", "1", "-i", str(still),
        "-filter_complex",
        f"[0:v][1:v]overlay=0:0:enable='eq(n,{frame_number})'[v]",
        "-map", "[v]", "-map", "0:a", "-t", f"{info['duration']:.3f}",
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    still.unlink(missing_ok=True)
    return _manifest_entry(name, "candidate", "stray_frame",
                           f"one foreign frame inserted at {at:g} s (frame {frame_number})",
                           at, at + 1.0 / fps)


def build_candidate_focus_hunting(source: Path, out_dir: Path, info: dict) -> dict:
    """Two 1 s soft dips at 20 s and 22 s: sharp -> soft -> sharp twice in 5 s."""
    name = "candidate_focus_hunting.mp4"
    start, end = CANDIDATE_AT["hunting"]
    _run([
        "-i", str(source),
        "-vf", (
            "boxblur=12:1:"
            f"enable='between(t,{start:g},{start + 1:g})+between(t,{end - 1:g},{end:g})'"
        ),
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "candidate", "focus_hunting",
                           f"two soft dips at {start:g} s and {end - 1:g} s", start, end)


# --------------------------------------------------------------------------- #
# P5 TEXT Part 2 STEP 3: on-screen text variants (drawtext, one overlay each)
# --------------------------------------------------------------------------- #
FONT_PATH = REPO_ROOT / "backend" / "assets" / "fonts" / "NotoSans-Regular.ttf"
TEXT_TEST_DIR = EVAL_DIR / "ground_truth" / "text_test"
# A 6 s window around each overlay keeps the OCR pass cheap; times in the manifest
# are relative to the CLIP, not to the clean source.
TEXT_PAD_SEC = 2.0
TEXT_WINDOW_SEC = 2.0
TEXT_WM_WINDOW_SEC = 3.0


def _font_file() -> str:
    """drawtext fontfile with the filter-graph escaping Windows paths need."""
    return str(FONT_PATH).replace("\\", "/").replace(":", "\\:")


def _drawtext(
    text: str,
    *,
    start: float,
    end: float,
    x: str = "(w-text_w)/2",
    y: str = "(h-text_h)/2",
    size: int = 64,
    color: str = "white",
    box: bool = True,
) -> str:
    """One drawtext filter (visible between ``start`` and ``end`` seconds)."""
    box_part = ":box=1:boxcolor=black@0.65:boxborderw=16" if box else ""
    return (
        f"drawtext=fontfile='{_font_file()}':text='{text}':fontsize={size}"
        f":fontcolor={color}:x={x}:y={y}{box_part}"
        f":enable='between(t,{start:g},{end:g})'"
    )


def _text_clip(source: Path, out_dir: Path, name: str, filters: list[str],
               at: float, window: float = TEXT_WINDOW_SEC) -> tuple[float, float]:
    """Cut a short clip around ``at`` and draw ``filters`` inside it."""
    clip_start = max(at - TEXT_PAD_SEC, 0.0)
    clip_len = window + 2 * TEXT_PAD_SEC
    _run([
        "-ss", f"{clip_start:.3f}", "-i", str(source), "-t", f"{clip_len:.3f}",
        "-vf", ",".join(filters),
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return TEXT_PAD_SEC, TEXT_PAD_SEC + window


def build_text_cutoff(source: Path, out_dir: Path, info: dict) -> dict:
    """(1) 40% of the line pushed past the right edge for 2 s."""
    name = "defect_text_cutoff.mp4"
    start, end = _text_clip(
        source, out_dir, name,
        [_drawtext("COSMETICS.LK SALE", start=TEXT_PAD_SEC,
                   end=TEXT_PAD_SEC + TEXT_WINDOW_SEC, x="w-text_w*0.6")],
        24.0,
    )
    return _manifest_entry(name, "defect", "text_cutoff",
                           "40% of the line is past the right edge for 2 s", start, end)


def build_text_brand_typo(source: Path, out_dir: Path, info: dict) -> dict:
    """(2) "Garnnier" for 2 s (test catalogue: Garnier)."""
    name = "defect_text_brand_typo.mp4"
    start, end = _text_clip(
        source, out_dir, name,
        [_drawtext("Garnnier", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                   size=96)],
        24.0,
    )
    return _manifest_entry(name, "defect", "spelling_catalog",
                           '"Garnnier" on screen for 2 s (catalogue: Garnier)', start, end)


def build_text_brand_typo_d2(source: Path, out_dir: Path, info: dict) -> dict:
    """(3) "Flfwlass" for 2 s (test catalogue: Flawless, edit distance 2)."""
    name = "defect_text_brand_typo_d2.mp4"
    start, end = _text_clip(
        source, out_dir, name,
        [_drawtext("Flfwlass", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                   size=96)],
        28.0,
    )
    return _manifest_entry(name, "defect", "spelling_catalog",
                           '"Flfwlass" on screen for 2 s (catalogue: Flawless, distance 2)',
                           start, end)


def build_text_term_typo(source: Path, out_dir: Path, info: dict) -> dict:
    """(4) "Roship" for 2 s (test term catalogue: Rosehip)."""
    name = "defect_text_term_typo.mp4"
    start, end = _text_clip(
        source, out_dir, name,
        [_drawtext("Roship", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                   size=96)],
        32.0,
    )
    return _manifest_entry(name, "defect", "spelling_catalog",
                           '"Roship" on screen for 2 s (term catalogue: Rosehip)', start, end)


def build_text_wrong_phone(source: Path, out_dir: Path, info: dict) -> dict:
    """(5) A wrong phone number on an end-card-like panel for 2 s."""
    name = "defect_text_wrong_phone.mp4"
    start, end = _text_clip(
        source, out_dir, name,
        [
            "drawbox=x=0:y=ih*0.35:w=iw:h=ih*0.3:color=black@0.75:t=fill"
            f":enable='between(t,{TEXT_PAD_SEC:g},{TEXT_PAD_SEC + TEXT_WINDOW_SEC:g})'",
            _drawtext("0771234567", start=TEXT_PAD_SEC,
                      end=TEXT_PAD_SEC + TEXT_WINDOW_SEC, size=80),
        ],
        36.0,
    )
    return _manifest_entry(name, "defect", "contact_mismatch",
                           "wrong phone 0771234567 on an end-card panel for 2 s", start, end)


def build_text_watermark(source: Path, out_dir: Path, info: dict) -> dict:
    """(6) A "CapCut" corner watermark for 3 s."""
    name = "defect_text_watermark.mp4"
    start, end = _text_clip(
        source, out_dir, name,
        [_drawtext("CapCut", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WM_WINDOW_SEC,
                   x="w-text_w-24", y="h-text_h-24", size=44, box=False)],
        40.0, window=TEXT_WM_WINDOW_SEC,
    )
    return _manifest_entry(name, "defect", "watermark",
                           '"CapCut" in the bottom-right corner for 3 s', start, end)


def build_text_tiny(source: Path, out_dir: Path, info: dict) -> dict:
    """Tiny text: recorded and measured, NEVER counted (text_too_small is off)."""
    name = "measure_text_tiny.mp4"
    start, end = _text_clip(
        source, out_dir, name,
        [_drawtext("TINY TEXT", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                   size=12)],
        44.0,
    )
    return _manifest_entry(name, "measure_only", "text_too_small",
                           "12 px text for 2 s (measure only, not counted)", start, end)


def _control_text(source, out_dir, name, filters, at, note, check_id="spelling_catalog"):
    start, end = _text_clip(source, out_dir, name, filters, at)
    return _manifest_entry(name, "control", check_id, note, start, end)


def build_control_text_inside(source: Path, out_dir: Path, info: dict) -> dict:
    """Correct text fully inside the frame (no cutoff)."""
    return _control_text(
        source, out_dir, "control_text_inside.mp4",
        [_drawtext("COSMETICS.LK", start=TEXT_PAD_SEC,
                   end=TEXT_PAD_SEC + TEXT_WINDOW_SEC)], 24.0,
        "the same line fully inside the frame", "text_cutoff")


def build_control_text_correct(source: Path, out_dir: Path, info: dict) -> dict:
    """Correct spelling and an allowed phone number."""
    return _control_text(
        source, out_dir, "control_text_correct.mp4",
        [
            _drawtext("Garnier", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                      y="(h-text_h)/2-90", size=72),
            _drawtext("0112818191", start=TEXT_PAD_SEC,
                      end=TEXT_PAD_SEC + TEXT_WINDOW_SEC, y="(h-text_h)/2+90", size=56),
        ], 24.0, "correct spelling and an allowed phone", "spelling_catalog")


def build_control_text_no_watermark(source: Path, out_dir: Path, info: dict) -> dict:
    """Text but no editing-app watermark."""
    return _control_text(
        source, out_dir, "control_text_no_watermark.mp4",
        [_drawtext("Jade Roller", start=TEXT_PAD_SEC,
                   end=TEXT_PAD_SEC + TEXT_WINDOW_SEC, size=72)], 28.0,
        "text on screen and no watermark", "watermark")


def build_control_text_sliding(source: Path, out_dir: Path, info: dict) -> dict:
    """0.4 s text sliding in from the edge: too short to be a track."""
    start = TEXT_PAD_SEC
    return _control_text(
        source, out_dir, "control_text_sliding.mp4",
        [_drawtext("SALE", start=start, end=start + 0.4,
                   x=f"w-((t-{start:g})/0.4)*text_w", size=72)], 32.0,
        "0.4 s slide-in from the right edge", "text_cutoff")


def build_control_text_english_word(source: Path, out_dir: Path, info: dict) -> dict:
    """"Forming" is a real English word close to the term "Firming"."""
    return _control_text(
        source, out_dir, "control_text_english_word.mp4",
        [_drawtext("Forming", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                   size=96)], 36.0, '"Forming" near the term "Firming" (common word)')


def build_control_text_valid_forms(source: Path, out_dir: Path, info: dict) -> dict:
    """Valid forms of a term: Brightens / Exfoliate / Hydration."""
    filters = [
        _drawtext("Brightens", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                  y="(h-text_h)/2-160", size=64),
        _drawtext("Exfoliate", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                  size=64),
        _drawtext("Hydration", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                  y="(h-text_h)/2+160", size=64),
    ]
    return _control_text(source, out_dir, "control_text_valid_forms.mp4", filters, 40.0,
                         "valid forms of catalogue terms")


def build_control_text_fragrance_free(source: Path, out_dir: Path, info: dict) -> dict:
    """"Fragrance-Free" against the term "Fragrance Free" (hyphen only)."""
    return _control_text(
        source, out_dir, "control_text_fragrance_free.mp4",
        [_drawtext("Fragrance-Free", start=TEXT_PAD_SEC,
                   end=TEXT_PAD_SEC + TEXT_WINDOW_SEC, size=64)], 44.0,
        '"Fragrance-Free" vs the term "Fragrance Free"')


def build_control_text_elf(source: Path, out_dir: Path, info: dict) -> dict:
    """Catalogue "e.l.f." read as "ELF" (periods removed)."""
    return _control_text(
        source, out_dir, "control_text_elf.mp4",
        [_drawtext("ELF", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                   size=110)], 48.0, 'catalogue "e.l.f." read as "ELF"')


def build_control_text_skii(source: Path, out_dir: Path, info: dict) -> dict:
    """Catalogue "SK-II" read as "SK II" (hyphen only)."""
    return _control_text(
        source, out_dir, "control_text_skii.mp4",
        [_drawtext("SK II", start=TEXT_PAD_SEC, end=TEXT_PAD_SEC + TEXT_WINDOW_SEC,
                   size=110)], 52.0, 'catalogue "SK-II" read as "SK II"')


CANDIDATE_BUILDERS = (
    build_candidate_stray_frame,
    build_candidate_focus_hunting,
)

TEXT_DEFECT_BUILDERS = (
    build_text_cutoff,
    build_text_brand_typo,
    build_text_brand_typo_d2,
    build_text_term_typo,
    build_text_wrong_phone,
    build_text_watermark,
)

TEXT_MEASURE_BUILDERS = (build_text_tiny,)

TEXT_CONTROL_BUILDERS = (
    build_control_text_inside,
    build_control_text_correct,
    build_control_text_no_watermark,
    build_control_text_sliding,
    build_control_text_english_word,
    build_control_text_valid_forms,
    build_control_text_fragrance_free,
    build_control_text_elf,
    build_control_text_skii,
)




DEFECT_BUILDERS = (
    build_black,
    build_freeze,
    build_silence,
    build_short_audio,
    build_pillarbox,
    build_clipped_channel,
    build_quiet,
    build_duplicated_frames,
    build_blurred,
    build_downscaled,
)

CONTROL_BUILDERS = (
    build_control_title_card,
    build_control_end_silence,
    build_control_short_fade,
    build_control_limited_audio,
)


def build_all(source: Path | None = None, out_dir: Path | None = None) -> dict:
    """Generate every variant (always rebuilt) and write the manifest."""
    _require_tools()
    source = source or (VIDEO_DIR / SOURCE_NAME)
    out_dir = out_dir or OUT_DIR
    if not source.is_file():
        raise SystemExit(f"clean source video not found: {source}")
    out_dir.mkdir(parents=True, exist_ok=True)
    info = probe(source)

    clips = [
        builder(source, out_dir, info)
        for builder in (
            *DEFECT_BUILDERS, *CONTROL_BUILDERS, *CANDIDATE_BUILDERS,
            *TEXT_DEFECT_BUILDERS, *TEXT_MEASURE_BUILDERS, *TEXT_CONTROL_BUILDERS,
        )
    ]

    manifest = {
        "created_at": datetime.now(timezone.utc).isoformat(),
        "source": SOURCE_NAME,
        "source_path": str(source),
        "source_info": info,
        "clips": clips,
    }
    (out_dir / MANIFEST_NAME).write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8",
    )
    return manifest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate known-defect QC clips (no Gemini)")
    parser.add_argument("--source", help="clean source video (default: the golden camera-movement clip)")
    parser.add_argument("--out", help="output folder (default: eval/out/defect_clips)")
    args = parser.parse_args(argv)

    manifest = build_all(
        source=Path(args.source) if args.source else None,
        out_dir=Path(args.out) if args.out else None,
    )
    out_dir = Path(args.out) if args.out else OUT_DIR
    print(f"Source: {manifest['source']}  ({manifest['source_info']['duration']:.1f} s, "
          f"{manifest['source_info']['width']}x{manifest['source_info']['height']} @ "
          f"{manifest['source_info']['fps']} fps)")
    print(f"Written to: {out_dir}")
    print(f"Manifest: {out_dir / MANIFEST_NAME}")
    for clip in manifest["clips"]:
        when = ""
        if clip["start_sec"] is not None:
            when = f"  {clip['start_sec']:g}-{clip['end_sec']:g} s"
        print(f"  {clip['kind']:8s} {clip['file']:32s} {clip['check_id'] or '-':22s}{when}")
    return 0


if __name__ == "__main__":
    sys.exit(main())


