"""P3.4 STEP 1: deterministic technical quality (preprocessor/video_quality.py).

Every clip is generated with ffmpeg in a temp dir, so no binary fixture is
committed. The tests assert RELATIVE ordering, never exact numbers: the cuts
live in the module and the values here only have to move the right way.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from dotenv import load_dotenv

BACKEND = Path(__file__).resolve().parent.parent
load_dotenv(BACKEND / ".env")

from preprocessor.video_quality import (  # noqa: E402
    FFMPEG_BIN,
    FFPROBE_BIN,
    METRIC_DEFINITIONS,
    measure_quality,
)
from tests.media_tools_guard import require_binary  # noqa: E402

# The generated clips are exactly this long (testsrc2 duration=20 at 30 fps).
SHARP_CLIP_SECONDS = 20.0


def _ffmpeg() -> str:
    return require_binary("FFMPEG_PATH", FFMPEG_BIN)


def _ffprobe() -> str:
    return require_binary("FFPROBE_PATH", FFPROBE_BIN)


def _run_ffmpeg(arguments: list[str]) -> None:
    completed = subprocess.run(
        [_ffmpeg(), "-hide_banner", "-y", *arguments],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    assert completed.returncode == 0, f"ffmpeg failed: {completed.stderr[-800:]}"


def _source(directory: Path, name: str, duration: int, size: str = "1080x1920",
            rate: int = 30) -> Path:
    """A sharp, textured clip: testsrc2 has moving detail for the edge metrics."""
    path = directory / name
    _run_ffmpeg([
        "-f", "lavfi",
        "-i", f"testsrc2=size={size}:rate={rate}:duration={duration}",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16",
        "-pix_fmt", "yuv420p", str(path),
    ])
    return path


def _derive(source: Path, name: str, filters: str | None = None,
            crf: int = 16) -> Path:
    path = source.parent / name
    arguments = ["-i", str(source)]
    if filters:
        arguments += ["-vf", filters]
    arguments += [
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", str(crf),
        "-pix_fmt", "yuv420p", str(path),
    ]
    _run_ffmpeg(arguments)
    return path


def _metric(result: dict, metric_id: str) -> dict:
    for row in result["metrics"]:
        if row["id"] == metric_id:
            return row
    raise AssertionError(f"metric {metric_id!r} is missing from the result")


@pytest.fixture(scope="module")
def sharp_clip(tmp_path_factory) -> Path:
    return _source(tmp_path_factory.mktemp("quality"), "sharp_20s.mp4", 20)


@pytest.fixture(scope="module")
def short_clip(tmp_path_factory) -> Path:
    return _source(tmp_path_factory.mktemp("quality-short"), "short_8s.mp4", 8)


@pytest.fixture(scope="module")
def moving_clip(tmp_path_factory) -> Path:
    """A clean 24 fps clip: testsrc2 changes ~1.3 grey levels per frame, which is
    above the 0.5 "moving window" gate, and duplicated frames stay pixel-identical
    (adding noise would push the duplicate pair diff over the 0.05 repeat cut).

    24 fps so the upconvert in (e) goes to 30 fps: a 2x upconvert makes half the
    pairs duplicates, and the *median* pair diff then sits in the duplicate
    cluster, so that clip would never count as a moving window.
    """
    directory = tmp_path_factory.mktemp("quality-moving")
    path = directory / "moving_24fps.mp4"
    _run_ffmpeg([
        "-f", "lavfi",
        "-i", "testsrc2=size=1080x1920:rate=24:duration=8",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16",
        "-pix_fmt", "yuv420p", str(path),
    ])
    return path


# --------------------------------------------------------------------------- #
# (a) a sustained blur is soft footage, a sharp clip is not
# --------------------------------------------------------------------------- #
def test_a_sustained_blur_gives_a_soft_run_and_a_sharp_clip_gives_none(sharp_clip):
    blurred = _derive(
        sharp_clip, "blurred_5_10.mp4",
        filters="gblur=sigma=8:enable='between(t,5,10)'",
    )

    sharp_row = _metric(measure_quality(sharp_clip), "sharpness")
    blurred_row = _metric(measure_quality(blurred), "sharpness")

    assert sharp_row["value"] == 0.0, sharp_row["detail"]
    soft_seconds = (blurred_row["value"] or 0.0) * SHARP_CLIP_SECONDS
    assert soft_seconds >= 4.0, blurred_row["detail"]
    assert blurred_row["rating"] in ("Fair", "Poor"), blurred_row["detail"]


# --------------------------------------------------------------------------- #
# (b) a 0.5 s dip is transient blur, not a soft run
# --------------------------------------------------------------------------- #
def test_b_a_half_second_blur_dip_is_not_a_soft_run(sharp_clip):
    dipped = _derive(
        sharp_clip, "dip_8_85.mp4",
        filters="gblur=sigma=8:enable='between(t,8,8.5)'",
    )

    row = _metric(measure_quality(dipped), "sharpness")

    assert row["value"] == 0.0, row["detail"]
    assert "no soft run of 3 s or longer" in row["detail"], row["detail"]


# --------------------------------------------------------------------------- #
# (c) a low-bitrate re-encode loses bits and gains block edges
# --------------------------------------------------------------------------- #
def test_c_a_low_bitrate_reencode_has_a_lower_bppf_and_a_higher_block_ratio(short_clip):
    high = _derive(short_clip, "high_bitrate.mp4", crf=16)
    low = _derive(high, "low_bitrate.mp4", crf=42)

    high_metrics = measure_quality(high)
    low_metrics = measure_quality(low)

    assert _metric(low_metrics, "bitrate")["value"] < _metric(high_metrics, "bitrate")["value"]
    assert (
        _metric(low_metrics, "compression")["value"]
        > _metric(high_metrics, "compression")["value"]
    )


# --------------------------------------------------------------------------- #
# (d) a brightened clip blows more pixels
# --------------------------------------------------------------------------- #
def test_d_a_brightened_clip_has_more_blown_pixels(short_clip):
    # saturation=0 keeps the clipped highlights neutral: a coloured clip that
    # clips only its luma never reaches grey 255, which is what the metric counts.
    brightened = _derive(
        short_clip, "brightened.mp4", filters="eq=brightness=0.35:saturation=0",
    )

    original = _metric(measure_quality(short_clip), "exposure")
    brighter = _metric(measure_quality(brightened), "exposure")

    assert brighter["value"] is not None and original["value"] is not None
    assert brighter["value"] > original["value"], f"{original} -> {brighter}"
    assert brighter["rating"] == "Poor", brighter["detail"]


# --------------------------------------------------------------------------- #
# (e) duplicated frames raise the repeat ratio
# --------------------------------------------------------------------------- #
def test_e_a_duplicated_frame_upconvert_has_more_repeats(moving_clip):
    upconverted_clip = _derive(moving_clip, "fps30_from24.mp4", filters="fps=30")

    original = _metric(measure_quality(moving_clip), "frame_rate")
    upconverted = _metric(measure_quality(upconverted_clip), "frame_rate")

    assert upconverted["value"] is not None and original["value"] is not None
    assert upconverted["value"] > original["value"], f"{original} -> {upconverted}"
    assert upconverted["value"] >= 0.05, upconverted["detail"]


# --------------------------------------------------------------------------- #
# (f) a jittering crop shakes more than a steady one
# --------------------------------------------------------------------------- #
def test_f_a_jittering_crop_has_more_camera_shake_than_a_steady_crop(short_clip):
    steady = _derive(short_clip, "steady.mp4", filters="crop=w=1000:h=1000:x=40:y=460")
    jitter = _derive(
        short_clip, "jitter.mp4",
        filters="crop=w=1000:h=1000:x=40+30*sin(2*PI*t*5):y=460+30*sin(2*PI*t*3)",
    )

    steady_row = _metric(measure_quality(steady), "camera_shake")
    jitter_row = _metric(measure_quality(jitter), "camera_shake")

    assert jitter_row["value"] is not None and steady_row["value"] is not None
    assert jitter_row["value"] > steady_row["value"], f"{steady_row} -> {jitter_row}"


# --------------------------------------------------------------------------- #
# (g) below 480 px wide there is no sharpness rating
# --------------------------------------------------------------------------- #
def test_g_a_narrow_clip_is_not_rated_for_sharpness(tmp_path):
    narrow = _source(tmp_path, "narrow_320.mp4", 6, size="320x320")

    row = _metric(measure_quality(narrow), "sharpness")

    assert row["value"] is None
    assert row["rating"] is None
    assert "resolution too low to rate" in row["detail"], row["detail"]


# --------------------------------------------------------------------------- #
# the contract: seven metrics, and never an exception
# --------------------------------------------------------------------------- #
def test_a_video_that_cannot_be_read_returns_seven_unmeasured_metrics(tmp_path):
    _ffprobe()
    result = measure_quality(tmp_path / "does-not-exist.mp4")

    assert [row["id"] for row in result["metrics"]] == [
        metric_id for metric_id, _label, _unit in METRIC_DEFINITIONS
    ]
    for row in result["metrics"]:
        assert row["value"] is None
        assert row["rating"] is None
        assert row["detail"] == "not measured"
    assert isinstance(result["seconds"], float)
    assert result["resolution"] == {"width": None, "height": None, "fps": None}


# --------------------------------------------------------------------------- #
# camera shake rating (cuts from eval/shake_calibration.py)
# --------------------------------------------------------------------------- #
def test_shake_rating_cuts_sit_between_the_calibration_measurements():
    from preprocessor.video_quality import shake_rating

    # Real clips measured 0.00-0.24 %; known wobble measured 0.33 / 0.48 / 0.92 / 1.87 %.
    assert shake_rating(0.0) == "Excellent"
    assert shake_rating(0.24) == "Excellent"
    assert shake_rating(0.33) == "Good"
    assert shake_rating(0.48) == "Good"
    assert shake_rating(0.92) == "Fair"
    assert shake_rating(1.87) == "Poor"
    # boundaries belong to the worse band
    assert shake_rating(0.30) == "Good"
    assert shake_rating(0.60) == "Fair"
    assert shake_rating(1.20) == "Poor"


def test_a_steady_clip_is_rated_and_a_jittering_clip_rates_worse(short_clip):
    order = ["Excellent", "Good", "Fair", "Poor"]
    steady = _derive(short_clip, "steady_rated.mp4", filters="crop=w=1000:h=1000:x=40:y=460")
    jitter = _derive(
        short_clip, "jitter_rated.mp4",
        filters="crop=w=1000:h=1000:x=40+30*sin(2*PI*t*5):y=460+30*sin(2*PI*t*3)",
    )
    steady_row = _metric(measure_quality(steady), "camera_shake")
    jitter_row = _metric(measure_quality(jitter), "camera_shake")
    assert steady_row["rating"] in order and jitter_row["rating"] in order
    assert order.index(jitter_row["rating"]) >= order.index(steady_row["rating"])


def test_exposure_detail_names_a_very_bright_second_without_changing_the_rating(tmp_path):
    import subprocess
    from preprocessor.video_quality import FFMPEG_BIN

    clip = tmp_path / "bright.mp4"
    # 3 s mid-grey then 3 s of a near-white frame: ~100 % of pixels >= 245 but none at 255.
    subprocess.run([
        FFMPEG_BIN, "-y", "-v", "error",
        "-f", "lavfi", "-i", "color=c=0x808080:size=480x480:rate=24:duration=3",
        "-f", "lavfi", "-i", "color=c=0xF6F6F6:size=480x480:rate=24:duration=3",
        "-filter_complex", "[0][1]concat=n=2:v=1:a=0", "-pix_fmt", "yuv420p", str(clip),
    ], check=True, timeout=120)
    row = _metric(measure_quality(clip), "exposure")
    assert row["rating"] == "Excellent"
    assert "near white" in row["detail"]


# --- white caption bands (stacked edits) are design, not exposure ------------------------------

def _frames_with_bands(top: int, bottom: int, height: int = 100) -> list:
    import numpy as np

    frame = np.full((height, 40), 120, dtype=np.uint8)
    frame[:top] = 255
    if bottom:
        frame[height - bottom:] = 255
    return [frame.copy() for _ in range(12)]


def test_white_bands_above_and_below_the_footage_are_found():
    from preprocessor.video_quality import _bars_from_frames

    top, bottom = _bars_from_frames(_frames_with_bands(28, 27))
    assert top == pytest.approx(0.28, abs=0.02)
    assert bottom == pytest.approx(0.27, abs=0.02)


def test_caption_text_and_label_boxes_inside_a_band_do_not_end_it():
    import numpy as np
    from preprocessor.video_quality import _bars_from_frames

    frames = _frames_with_bands(28, 27)
    for frame in frames:
        frame[12:15, 5:35] = 40          # a dark label box inside the top band (3 % of the height)
    top, _bottom = _bars_from_frames(frames)
    assert top == pytest.approx(0.28, abs=0.02)
    assert np.all(frames[0][:12] == 255)


def test_an_overexposed_frame_is_not_mistaken_for_bands():
    import numpy as np
    from preprocessor.video_quality import _bars_from_frames

    blown = [np.full((100, 40), 255, dtype=np.uint8) for _ in range(12)]
    assert _bars_from_frames(blown) == (0.0, 0.0)
    mostly_blown = _frames_with_bands(60, 0)       # footage would be only 40 % but a band is 60 %
    assert _bars_from_frames(mostly_blown) == (0.0, 0.0)


def test_ordinary_footage_and_too_few_frames_find_no_bands():
    from preprocessor.video_quality import _bars_from_frames

    assert _bars_from_frames(_frames_with_bands(0, 0)) == (0.0, 0.0)
    assert _bars_from_frames(_frames_with_bands(28, 27)[:3]) == (0.0, 0.0)


def test_bordered_edit_is_not_rated_poor_for_its_white_bands(tmp_path):
    from preprocessor.video_quality import FFMPEG_BIN

    clip = tmp_path / "bordered.mp4"
    # 480x480 grey footage with a 28 % pure-white band on top and 27 % at the bottom.
    subprocess.run([
        FFMPEG_BIN, "-y", "-v", "error",
        "-f", "lavfi", "-i", "color=c=0x808080:size=480x480:rate=24:duration=6",
        "-vf", "drawbox=x=0:y=0:w=480:h=134:color=white:t=fill,"
               "drawbox=x=0:y=350:w=480:h=130:color=white:t=fill",
        "-pix_fmt", "yuv420p", "-crf", "12", str(clip),
    ], check=True, timeout=120)
    row = _metric(measure_quality(clip), "exposure")
    assert row["rating"] == "Excellent"
    assert "white bands" in row["detail"]


# --- pure black is reported, never rated --------------------------------------------------------

def test_a_black_backdrop_is_reported_but_does_not_lower_the_exposure_rating(tmp_path):
    from preprocessor.video_quality import FFMPEG_BIN

    clip = tmp_path / "black_backdrop.mp4"
    # Mid-grey footage with the lower 60 % pure black (a backdrop / shadowed floor).
    subprocess.run([
        FFMPEG_BIN, "-y", "-v", "error",
        "-f", "lavfi", "-i", "color=c=0x909090:size=480x480:rate=24:duration=6",
        "-vf", "drawbox=x=0:y=192:w=480:h=288:color=black:t=fill",
        "-pix_fmt", "yuv420p", "-crf", "12", str(clip),
    ], check=True, timeout=120)
    row = _metric(measure_quality(clip), "exposure")
    assert row["rating"] == "Excellent", row["detail"]
    assert "pure black" in row["detail"] and "not rated" in row["detail"]
    assert "pure black 0.00%" not in row["detail"]     # the black share is measured and shown


def test_blown_highlights_still_rate_poor(tmp_path):
    from preprocessor.video_quality import FFMPEG_BIN

    clip = tmp_path / "blown.mp4"
    # A pure-white block across the MIDDLE third (not touching an edge, so it is not a band).
    subprocess.run([
        FFMPEG_BIN, "-y", "-v", "error",
        "-f", "lavfi", "-i", "color=c=0x909090:size=480x480:rate=24:duration=6",
        "-vf", "drawbox=x=0:y=160:w=480:h=160:color=white:t=fill",
        "-pix_fmt", "yuv420p", "-crf", "12", str(clip),
    ], check=True, timeout=120)
    row = _metric(measure_quality(clip), "exposure")
    assert row["rating"] == "Poor", row["detail"]
    assert row["value"] > 25.0


# --- caption text is not blown exposure --------------------------------------------------------

def test_thin_white_text_strokes_are_not_counted_as_blown_but_solid_areas_are():
    import numpy as np
    from preprocessor.video_quality import _solid_blown_percentage

    frame = np.full((480, 480), 120, dtype=np.uint8)
    for row in range(40, 200, 24):
        frame[row:row + 3, 40:440] = 255              # 3 px strokes: caption lines
    frame[:, 100:103] = 255                             # a thin vertical rule
    assert _solid_blown_percentage(frame) == 0.0

    frame[300:400, 100:200] = 255                       # a solid 100 x 100 highlight
    assert _solid_blown_percentage(frame) == pytest.approx(100 * 100 / (480 * 480) * 100, rel=0.05)


def test_a_clip_with_only_white_caption_text_rates_excellent(tmp_path):
    from preprocessor.video_quality import FFMPEG_BIN

    clip = tmp_path / "captioned.mp4"
    subprocess.run([
        FFMPEG_BIN, "-y", "-v", "error",
        "-f", "lavfi", "-i", "color=c=0x707070:size=480x480:rate=24:duration=6",
        "-vf", "drawbox=x=20:y=60:w=440:h=3:color=white:t=fill,drawbox=x=20:y=90:w=440:h=3:color=white:t=fill,"
               "drawbox=x=20:y=120:w=440:h=3:color=white:t=fill,drawbox=x=20:y=150:w=440:h=3:color=white:t=fill",
        "-pix_fmt", "yuv420p", "-crf", "12", str(clip),
    ], check=True, timeout=120)
    row = _metric(measure_quality(clip), "exposure")
    assert row["rating"] == "Excellent", row["detail"]


# --- a fast slide / animation is not hand shake ---------------------------------------------------

def test_a_fast_slide_is_reported_but_not_rated_as_shake(tmp_path):
    from preprocessor.video_quality import FFMPEG_BIN

    clip = tmp_path / "slide.mp4"
    # A textured scene gliding sideways 60 px per frame at 480 wide (12.5 % of the width per frame).
    subprocess.run([
        FFMPEG_BIN, "-y", "-v", "error",
        "-f", "lavfi", "-i", "testsrc2=size=1440x480:rate=24:duration=6",
        "-vf", "crop=480:480:x='mod(n*60,960)':y=0",
        "-pix_fmt", "yuv420p", str(clip),
    ], check=True, timeout=120)
    row = _metric(measure_quality(clip), "camera_shake")
    assert row["value"] is not None
    assert row["rating"] is None, row["detail"]
    assert "slide or animation" in row["detail"]


def test_ordinary_hand_shake_is_still_rated(short_clip):
    jitter = _derive(short_clip, "jitter2.mp4", filters="crop=iw-24:ih-24:x='12+6*sin(n*1.7)':y='12+6*cos(n*2.3)'")
    row = _metric(measure_quality(jitter), "camera_shake")
    assert row["rating"] in ("Excellent", "Good", "Fair", "Poor"), row["detail"]
