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
CANDIDATE_AT = {"stray": 35.0, "flicker": 45.0, "hunting": (20.0, 23.0)}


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


def build_candidate_brightness_flicker(source: Path, out_dir: Path, info: dict) -> dict:
    """A 0.1 s brightness spike every 2 s for 8 s from 45 s."""
    name = "candidate_brightness_flicker.mp4"
    at = CANDIDATE_AT["flicker"]
    _run([
        "-i", str(source),
        "-vf", (
            "eq=brightness=0.35:"
            f"enable='between(t,{at:g},{at + 8:g})*lt(mod(t,2),0.1)'"
        ),
        *_video_encode(), *_audio_encode(), str(out_dir / name),
    ])
    return _manifest_entry(name, "candidate", "brightness_flicker",
                           f"brightness spikes every 2 s from {at:g} s", at, at + 8.0)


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


CANDIDATE_BUILDERS = (
    build_candidate_stray_frame,
    build_candidate_brightness_flicker,
    build_candidate_focus_hunting,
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
        for builder in (*DEFECT_BUILDERS, *CONTROL_BUILDERS, *CANDIDATE_BUILDERS)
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


