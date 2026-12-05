from __future__ import annotations

import importlib.util
import subprocess
from pathlib import Path

import pytest

from preprocessor.video_quality import FFMPEG_BIN
from tests.media_tools_guard import require_binary

_SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "quality_calibrate.py"
_SPEC = importlib.util.spec_from_file_location("quality_calibrate", _SCRIPT_PATH)
assert _SPEC and _SPEC.loader
qc = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(qc)


def _make_clip(path: Path, *, duration: int = 3, size: str = "720x1280", vf: str | None = None) -> Path:
    ffmpeg = require_binary("FFMPEG_PATH", FFMPEG_BIN)
    cmd = [
        ffmpeg, "-hide_banner", "-y",
        "-f", "lavfi", "-i", f"testsrc2=size={size}:rate=24:duration={duration}",
    ]
    if vf:
        cmd += ["-vf", vf]
    cmd += ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p", str(path)]
    done = subprocess.run(cmd, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr[-400:]
    return path


@pytest.mark.parametrize(
    "col,raw,expected",
    [
        ("sharpness", "sharp", "sharp"),
        ("sharpness", "acceptable", "acceptable"),
        ("sharpness", "soft", "soft"),
        ("noise", "low", "good"),
        ("noise", "medium", "fair"),
        ("noise", "high", "poor"),
        ("noise", "ok", "good"),
        ("exposure", "balanced", "good"),
        ("exposure", "slightly overexposed", "fair"),
        ("exposure", "slightly underexposed", "fair"),
        ("exposure", "overexposed", "poor"),
        ("exposure", "underexposed", "poor"),
        ("bitrate", "ok", "good"),
        ("bitrate", "good", "good"),
        ("bitrate", "acceptable", "fair"),
        ("bitrate", "poor", "poor"),
        ("compression", "", None),
    ],
)
def test_label_normalisation_accepts_both_vocabularies(col, raw, expected):
    warnings: list[str] = []
    assert qc.normalise_label(col, raw, warnings) == expected
    assert warnings == []


def test_unknown_label_warns_and_is_unlabelled():
    warnings: list[str] = []
    assert qc.normalise_label("noise", "weird_value", warnings) is None
    assert len(warnings) == 1


def test_calibrate_directory_handles_small_dataset_and_writes_report(tmp_path):
    videos = tmp_path / "videos"
    videos.mkdir()
    _make_clip(videos / "a.mp4", duration=3, size="1080x1920")
    _make_clip(videos / "b.mp4", duration=3, size="720x1280", vf="gblur=sigma=8")
    labels_csv = tmp_path / "labels.csv"
    labels_csv.write_text(
        "file,sharpness,noise,exposure,bitrate,compression,framerate\n"
        "a.mp4,sharp,low,balanced,good,good,good\n"
        "b.mp4,soft,medium,slightly overexposed,poor,acceptable,weird\n",
        encoding="utf-8",
    )

    report, meta = qc.calibrate_directory(tmp_path, labels_csv, run_stability=False)

    assert (tmp_path / "report.md").exists()
    assert meta["records"] == 2
    assert "a.mp4" in report and "b.mp4" in report
    assert "LOW CONFIDENCE" in report
    assert "Camera Shake Summary" in report
    assert "Label warnings: 1" in report


def test_synthetic_mode_runs_and_reports_checks(tmp_path):
    clip = _make_clip(tmp_path / "base.mp4", duration=4, size="1080x1920")
    lines = qc.run_synthetic_checks(clip)
    text = "\n".join(lines)
    assert "blur_monotonic" in text
    assert "noise_increase" in text
    assert "sharpness_width_consistency" in text
