"""P5 Part 1 STEP 4 — the checks on short synthetic clips (testsrc2 + sine).

Every clip is generated with ffmpeg in a temp dir (no binary fixture is
committed) and the whole module is skipped with a reason when ffmpeg is missing.
Each test injects ONE defect (or a control that must not fire) and asserts the
right check id, never an exact number: the cuts live in qc_thresholds.json.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from dotenv import load_dotenv

BACKEND = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND / ".env")

from preprocessor.audio_loudness import measure_loudness  # noqa: E402
from preprocessor.qc_checks import (  # noqa: E402
    FFMPEG_BIN,
    FFPROBE_BIN,
    probe_media,
    run_qc_checks,
)
from preprocessor.video_quality import measure_quality  # noqa: E402
from tests.media_tools_guard import media_suite_skip_reason, require_binary  # noqa: E402

SECONDS = 16
BLACK_AT = (6.0, 7.5)
FREEZE_AT = (9.0, 11.5)
SILENCE_AT = (5.0, 8.0)
CLIP_AT = (2.0, 5.0)
TITLE_AT = (4.0, 7.0)
FADE_AT = 10.0


# The clips are built in module-scoped fixtures, so the runnable check has to happen
# here at collection time: with the tools missing and not required the module skips as
# it always did, and with them required the tests run so the guard fails loudly.
_MEDIA_TOOLS_SKIP = media_suite_skip_reason(
    (("FFMPEG_PATH", FFMPEG_BIN), ("FFPROBE_PATH", FFPROBE_BIN)),
)
pytestmark = pytest.mark.skipif(bool(_MEDIA_TOOLS_SKIP), reason=_MEDIA_TOOLS_SKIP or "")


@pytest.fixture(scope="module", autouse=True)
def _media_tools():
    # Module scope so it is created before the clip fixtures below and the failure
    # carries the guard's message instead of an empty "ffmpeg failed".
    require_binary("FFMPEG_PATH", FFMPEG_BIN)
    require_binary("FFPROBE_PATH", FFPROBE_BIN)


def _run(arguments: list[str]) -> None:
    completed = subprocess.run(
        [FFMPEG_BIN, "-hide_banner", "-nostats", "-y", *arguments],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    assert completed.returncode == 0, f"ffmpeg failed: {completed.stderr[-800:]}"


def _video() -> list[str]:
    return ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p"]


def _audio() -> list[str]:
    return ["-c:a", "aac", "-b:a", "160k"]


@pytest.fixture(scope="module")
def base(tmp_path_factory) -> Path:
    """16 s of moving detail + a 440 Hz tone at half scale: sharp, 1080x1920, 30 fps."""
    directory = tmp_path_factory.mktemp("qc_clips")
    path = directory / "base.mp4"
    _run([
        "-f", "lavfi", "-i", f"testsrc2=size=1080x1920:rate=30:duration={SECONDS}",
        "-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=48000:duration={SECONDS}",
        "-af", "volume=4",
        *_video(), *_audio(), str(path),
    ])
    return path


def _derive(base: Path, name: str, video_filters: str | None = None,
            audio_filters: str | None = None) -> Path:
    path = base.parent / name
    arguments = ["-i", str(base)]
    if video_filters:
        arguments += ["-vf", video_filters]
    if audio_filters:
        arguments += ["-af", audio_filters]
    _run([*arguments, *_video(), *_audio(), str(path)])
    return path


def _still(base: Path, at_seconds: float, name: str) -> Path:
    path = base.parent / name
    _run(["-ss", f"{at_seconds:.3f}", "-i", str(base), "-frames:v", "1", str(path)])
    return path


def _artifacts(path: Path, with_quality: bool = False) -> dict:
    artifacts: dict = {
        "warnings": [],
        "audio": {"loudness": measure_loudness(str(path))},
        "preprocessor": {"duration_sec": probe_media(path)["duration"]},
    }
    if with_quality:
        artifacts["quality"] = measure_quality(path)
    return artifacts


def _check_ids(path: Path, with_quality: bool = False) -> set[str]:
    result = run_qc_checks(str(path), _artifacts(path, with_quality), [])
    return {candidate.check_id for candidate in result["candidates"]}


# --------------------------------------------------------------------------- #
# the ten defect types
# --------------------------------------------------------------------------- #
def test_black_frames_are_found(base):
    clip = _derive(
        base, "black.mp4",
        video_filters=(
            "drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill:"
            f"enable='between(t,{BLACK_AT[0]:g},{BLACK_AT[1]:g})'"
        ),
    )

    assert "black_frames" in _check_ids(clip)


def test_a_frozen_picture_is_found(base):
    still = _still(base, FREEZE_AT[0], "still_freeze.png")
    clip = base.parent / "freeze.mp4"
    _run([
        "-i", str(base), "-loop", "1", "-i", str(still),
        "-filter_complex",
        f"[0:v][1:v]overlay=0:0:enable='between(t,{FREEZE_AT[0]:g},{FREEZE_AT[1]:g})'[v]",
        "-map", "[v]", "-map", "0:a",
        # -t: the looped still is an infinite input, so the length is stated.
        "-t", str(SECONDS),
        *_video(), *_audio(), str(clip),
    ])

    assert "freeze_frames" in _check_ids(clip)


def test_a_long_silence_is_found(base):
    clip = _derive(
        base, "silence.mp4",
        audio_filters=(
            f"volume=enable='between(t,{SILENCE_AT[0]:g},{SILENCE_AT[1]:g})':volume=0"
        ),
    )

    assert "silence" in _check_ids(clip)


def test_short_audio_is_found(base):
    clip = _derive(
        base, "short_audio.mp4",
        audio_filters=f"atrim=0:{SECONDS - 2},asetpts=N/SR/TB",
    )

    assert "stream_length_mismatch" in _check_ids(clip)


def test_a_pillarboxed_4x3_frame_is_found(base):
    clip = _derive(
        base, "pillarbox.mp4",
        video_filters=(
            "scale=1440:1080:force_original_aspect_ratio=decrease,"
            "pad=1440:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1"
        ),
    )

    assert "aspect_ratio" in _check_ids(clip)


def test_a_clipped_channel_is_found_and_names_the_channel(base):
    """+18 dB on the LEFT channel for 3 s of a stereo copy, stored as s16."""
    clip = base.parent / "clipped.mov"
    start, end = CLIP_AT
    _run([
        "-i", str(base),
        "-filter_complex", (
            "[0:a]pan=stereo|c0=c0|c1=c0[st];"
            "[st]asplit=3[x1][x2][x3];"
            f"[x1]atrim=0:{start:g},asetpts=N/SR/TB[s1];"
            f"[x2]atrim={start:g}:{end:g},asetpts=N/SR/TB,volume=18dB[s2];"
            f"[x3]atrim={end:g}:{SECONDS},asetpts=N/SR/TB[s3];"
            "[s1][s2][s3]concat=n=3:v=0:a=1[cat];"
            "[cat]pan=stereo|c0=c0|c1=0.1259*c1[a]"
        ),
        "-map", "0:v", "-map", "[a]",
        *_video(), "-c:a", "pcm_s16le", str(clip),
    ])

    result = run_qc_checks(str(clip), _artifacts(clip), [])
    clipping = [c for c in result["candidates"] if c.check_id == "hard_clipping"]

    assert clipping, "a clipped channel must be reported"
    text = f"{clipping[0].title} {clipping[0].description}".lower()
    assert "left channel" in text
    assert clipping[0].evidence["values"]["events"] >= 5


def test_quiet_audio_is_found(base):
    clip = _derive(base, "quiet.mp4", audio_filters="volume=-9dB")

    assert "loudness_range" in _check_ids(clip)


def test_repeated_frames_are_found(base):
    clip = _derive(base, "doubled.mp4", video_filters="fps=60")

    assert "stutter" in _check_ids(clip, with_quality=True)


def test_a_blurred_picture_is_found(base):
    clip = _derive(base, "blurred.mp4", video_filters="gblur=sigma=8")

    assert "sustained_soft" in _check_ids(clip, with_quality=True)


def test_a_narrow_picture_is_found(base):
    clip = _derive(base, "narrow.mp4", video_filters="scale=480:-2,setsar=1")

    assert "resolution" in _check_ids(clip)


# --------------------------------------------------------------------------- #
# the four controls: they must NOT fire
# --------------------------------------------------------------------------- #
def test_a_static_title_card_with_movement_is_not_a_freeze(base):
    """A card that looks static but wobbles: freezedetect must not call it frozen."""
    still = _still(base, TITLE_AT[0], "still_title.png")
    clip = base.parent / "title_card.mp4"
    _run([
        "-i", str(base), "-loop", "1", "-i", str(still),
        "-filter_complex", (
            f"[0:v][1:v]overlay=0:0:enable='between(t,{TITLE_AT[0]:g},{TITLE_AT[1]:g})'[bg];"
            "[bg]crop=w=iw-80:h=ih-80:x='40+40*sin(3*t)':y='40+40*cos(3*t)',"
            "scale=1080:1920[v]"
        ),
        "-map", "[v]", "-map", "0:a", "-t", str(SECONDS),
        *_video(), *_audio(), str(clip),
    ])

    assert "freeze_frames" not in _check_ids(clip)


def test_silence_in_the_last_three_seconds_is_ignored(base):
    clip = _derive(
        base, "end_silence.mp4",
        audio_filters=f"volume=enable='between(t,{SECONDS - 3},{SECONDS})':volume=0",
    )

    assert "silence" not in _check_ids(clip)


def test_a_short_fade_to_black_is_ignored(base):
    """A 0.6 s dip to black: 0.3 s down, 0.3 s up, then normal footage again."""
    clip = base.parent / "short_fade.mp4"
    _run([
        "-i", str(base),
        "-filter_complex", (
            f"[0:v]split=2[a][b];"
            f"[a]trim=0:{FADE_AT + 0.3:g},setpts=PTS-STARTPTS,"
            f"fade=t=out:st={FADE_AT:g}:d=0.3[first];"
            f"[b]trim={FADE_AT + 0.3:g}:{SECONDS},setpts=PTS-STARTPTS,"
            "fade=t=in:st=0:d=0.3[second];"
            "[first][second]concat=n=2:v=1:a=0[v]"
        ),
        "-map", "[v]", "-map", "0:a",
        *_video(), *_audio(), str(clip),
    ])

    assert "black_frames" not in _check_ids(clip)


def test_heavily_limited_but_unclipped_audio_is_not_clipping(base):
    clip = _derive(base, "limited.mp4", audio_filters="alimiter=limit=0.9:level=false")

    assert "hard_clipping" not in _check_ids(clip)

