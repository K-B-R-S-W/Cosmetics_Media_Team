from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from preprocessor import qc_checks, video_quality as vq
from tests.media_tools_guard import require_binary


def _make_clip(path: Path, *, duration: int = 4, size: str = "720x1280") -> Path:
    ffmpeg = require_binary("FFMPEG_PATH", vq.FFMPEG_BIN)
    done = subprocess.run(
        [
            ffmpeg, "-hide_banner", "-y",
            "-f", "lavfi", "-i", f"testsrc2=size={size}:rate=24:duration={duration}",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
            "-pix_fmt", "yuv420p", str(path),
        ],
        capture_output=True, text=True,
    )
    assert done.returncode == 0, done.stderr[-400:]
    return path


def _metric(result: dict, metric_id: str) -> dict:
    return next(row for row in result["metrics"] if row["id"] == metric_id)


def test_720_wide_clip_measures_sharpness_as_not_rated_and_includes_window_values(tmp_path):
    clip = _make_clip(tmp_path / "clip_720.mp4", duration=4, size="720x1280")
    result = vq.measure_quality(clip)
    sharp = _metric(result, "sharpness")

    assert sharp["value"] is not None
    assert sharp["rating"] == "Not rated"
    assert sharp["detail"] == "measured at 720 px; rating not calibrated for this width yet"
    assert isinstance(sharp.get("window_values"), list) and len(sharp["window_values"]) >= 1

    for mid in ("bitrate", "compression", "noise", "exposure", "frame_rate"):
        row = _metric(result, mid)
        if row["value"] is not None:
            assert isinstance(row.get("window_values"), list) and len(row["window_values"]) >= 1


def test_quality_window_count_env_var(monkeypatch):
    monkeypatch.delenv("QUALITY_WINDOW_COUNT", raising=False)
    assert len(vq._windows(30.0)) == 10

    monkeypatch.setenv("QUALITY_WINDOW_COUNT", "20")
    assert len(vq._windows(30.0)) == 20

    monkeypatch.setenv("QUALITY_WINDOW_COUNT", "bad")
    assert len(vq._windows(30.0)) == 10


def test_sustained_soft_skips_uncalibrated_not_rated_without_unavailable():
    config = qc_checks.load_thresholds()
    artifacts = {
        "quality": {
            "metrics": [
                {
                    "id": "sharpness",
                    "label": "Sharpness",
                    "value": 0.85,
                    "unit": "of the video",
                    "rating": "Not rated",
                    "detail": "measured at 720 px; rating not calibrated for this width yet",
                }
            ]
        }
    }
    ctx = qc_checks._Context("clip.mp4", artifacts, config)
    assert qc_checks.check_sustained_soft(ctx) == []


def test_sustained_soft_still_raises_unavailable_on_true_failure():
    config = qc_checks.load_thresholds()
    artifacts = {
        "quality": {
            "metrics": [
                {
                    "id": "sharpness",
                    "label": "Sharpness",
                    "value": None,
                    "unit": "of the video",
                    "rating": None,
                    "detail": "not measured",
                }
            ]
        }
    }
    ctx = qc_checks._Context("clip.mp4", artifacts, config)
    with pytest.raises(qc_checks.CheckUnavailable):
        qc_checks.check_sustained_soft(ctx)
