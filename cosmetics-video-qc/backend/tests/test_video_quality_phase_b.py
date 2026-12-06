from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from preprocessor import qc_checks, video_quality as vq
from tests.media_tools_guard import require_binary


def _make_clip(path: Path, *, duration: int = 4, size: str = "720x1280", vf: str | None = None) -> Path:
    ffmpeg = require_binary("FFMPEG_PATH", vq.FFMPEG_BIN)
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


def _metric(result: dict, metric_id: str) -> dict:
    return next(row for row in result["metrics"] if row["id"] == metric_id)


@pytest.mark.parametrize("size,expected_width", [
    ("576x1024", 576),
    ("720x1280", 720),
    ("1080x1920", 1080),
])
def test_576_720_1080_clips_measure_sharpness_and_blur_rates_worse(tmp_path, size, expected_width):
    sharp_clip = _make_clip(tmp_path / f"sharp_{expected_width}.mp4", duration=5, size=size)
    blur_clip = _make_clip(tmp_path / f"blur_{expected_width}.mp4", duration=5, size=size, vf="gblur=sigma=8")

    sharp_res = vq.measure_quality(sharp_clip)
    blur_res = vq.measure_quality(blur_clip)
    sharp = _metric(sharp_res, "sharpness")
    blurred = _metric(blur_res, "sharpness")

    assert sharp["value"] is not None
    assert sharp["rating"] in ("Excellent", "Fair", "Poor")
    assert sharp["source_width"] == expected_width
    assert isinstance(sharp.get("window_values"), list) and len(sharp["window_values"]) >= 1
    assert blurred["value"] is not None
    assert blurred["value"] > sharp["value"]
    assert blurred["rating"] == "Poor"
    if expected_width < 1080:
        assert f"rated after scaling from {expected_width} px" in blurred["detail"]


def test_uncalibrated_width_returns_not_rated(monkeypatch):
    monkeypatch.setattr(vq, "_sharpness_width_is_calibrated", lambda _w: False)
    samples = {0: [10.0], 1: [10.0], 2: [10.0], 3: [10.0]}
    row = vq._sharpness_metric(samples, {"width": 720, "duration": 4.0})
    assert row["value"] == 1.0
    assert row["rating"] == "Not rated"
    assert row["detail"] == "measured at 720 px; rating not calibrated for this width yet"


@pytest.mark.parametrize("soft_secs,total_secs,expected_rating", [
    (0, 20.0, "Excellent"),
    (3, 20.0, "Excellent"),   # 0.15 < 0.20
    (4, 20.0, "Fair"),        # 0.20 >= 0.20
    (7, 20.0, "Fair"),        # 0.35 < 0.355
    (8, 20.0, "Poor"),        # 0.40 >= 0.355
])
def test_sharpness_poor_and_fair_boundaries(soft_secs, total_secs, expected_rating):
    samples = {
        sec: [10.0 if sec < soft_secs else 200.0]
        for sec in range(int(total_secs))
    }
    row = vq._sharpness_metric(samples, {"width": 1080, "duration": total_secs})
    assert row["rating"] == expected_rating


def test_sharpness_detail_wording_reports_coverage_percentage():
    poor_samples = {sec: [10.0 if sec < 21 else 200.0] for sec in range(50)}
    poor_row = vq._sharpness_metric(poor_samples, {"width": 1080, "duration": 50.0})
    assert poor_row["rating"] == "Poor"
    assert "soft for 42% of the video in stretches of 3 s or longer" in poor_row["detail"]
    assert "soft for most of the video" not in poor_row["detail"]

    fair_samples = {sec: [10.0 if sec < 5 else 200.0] for sec in range(20)}
    fair_row = vq._sharpness_metric(fair_samples, {"width": 1080, "duration": 20.0})
    assert fair_row["rating"] == "Fair"
    assert "soft for 25% of the video in stretches of 3 s or longer" in fair_row["detail"]

    excellent_samples = {sec: [200.0] for sec in range(20)}
    excellent_row = vq._sharpness_metric(excellent_samples, {"width": 1080, "duration": 20.0})
    assert excellent_row["rating"] == "Excellent"
    assert "no sustained soft stretch" in excellent_row["detail"]


def test_sustained_soft_uses_new_cutoff_and_mentions_upscaled_source_width():
    config = qc_checks.load_thresholds()
    artifacts = {
        "quality": {
            "resolution": {"width": 576, "height": 1024, "fps": 24.0},
            "metrics": [
                {
                    "id": "sharpness",
                    "label": "Sharpness",
                    "value": 0.486,
                    "unit": "of the video",
                    "rating": "Poor",
                    "source_width": 576,
                    "analysis_width": 1080,
                    "detail": "longest soft run 7 s (rated after scaling from 576 px)",
                }
            ],
        }
    }
    ctx = qc_checks._Context("clip.mp4", artifacts, config)
    issues = qc_checks.check_sustained_soft(ctx)

    assert len(issues) == 1
    assert issues[0].severity == "RECOMMENDED"
    assert "rated after scaling from 576 px" in issues[0].description
    assert "35.5%" in issues[0].description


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


QUALITY_FINDING_CHECKS = (
    ("bitrate_low", "bitrate", 0.021, "0.021 bppf"),
    ("compression_artifacts", "compression", 1.24, "1.240x"),
    ("noise_high", "noise", 4.2, "4.20 grey levels"),
    ("exposure_clipping", "exposure", 8.5, "8.50%"),
    ("frame_repeats", "frame_rate", 0.22, "22.0%"),
)


def test_bitrate_low_enabled_and_other_four_quality_checks_disabled_with_reasons():
    config = qc_checks.load_thresholds()
    br = config["checks"]["bitrate_low"]
    assert br["enabled"] is True
    assert br["severity"] == "recommended"
    assert br["thresholds"]["poor_max_bppf"] == 0.028
    assert br["comment"] == "PROVISIONAL: 4 of 6 flagged clips matched labels on 16 clips"

    for check_id, keyword in (
        ("compression_artifacts", "bitrate"),
        ("exposure_clipping", "white walls"),
        ("noise_high", "no poor examples"),
        ("frame_repeats", "no poor examples"),
    ):
        entry = config["checks"][check_id]
        assert entry["enabled"] is False
        assert entry["severity"] == "recommended"
        assert keyword in entry["comment"].lower()


@pytest.mark.parametrize("check_id,metric_id,value,snippet", QUALITY_FINDING_CHECKS)
def test_quality_check_enabled_poor_fires_one_check_with_value(check_id, metric_id, value, snippet):
    config = qc_checks.load_thresholds()
    config["checks"][check_id]["enabled"] = True
    artifacts = {
        "quality": {
            "metrics": [
                {"id": metric_id, "value": value, "rating": "Poor", "detail": "poor sample"}
            ]
        }
    }
    ctx = qc_checks._Context("clip.mp4", artifacts, config)
    issues = qc_checks.CHECK_FUNCTIONS[check_id](ctx)

    assert len(issues) == 1
    assert issues[0].check_id == check_id
    assert issues[0].severity == "RECOMMENDED"
    assert snippet in issues[0].description


@pytest.mark.parametrize("check_id,metric_id,value,_snippet", QUALITY_FINDING_CHECKS)
@pytest.mark.parametrize("rating", ["Not rated", "Good", "Fair", "Excellent", None, "not measured"])
def test_quality_check_not_rated_or_non_poor_fires_nothing(check_id, metric_id, value, _snippet, rating):
    config = qc_checks.load_thresholds()
    config["checks"][check_id]["enabled"] = True
    artifacts = {
        "quality": {
            "metrics": [
                {"id": metric_id, "value": value, "rating": rating, "detail": "sample"}
            ]
        }
    }
    ctx = qc_checks._Context("clip.mp4", artifacts, config)
    assert qc_checks.CHECK_FUNCTIONS[check_id](ctx) == []


@pytest.mark.parametrize("check_id,_metric_id,_value,_snippet", QUALITY_FINDING_CHECKS)
def test_quality_check_partial_run_missing_metric_fires_nothing(check_id, _metric_id, _value, _snippet):
    config = qc_checks.load_thresholds()
    config["checks"][check_id]["enabled"] = True
    ctx = qc_checks._Context("clip.mp4", {"quality": {"metrics": []}}, config)
    assert qc_checks.CHECK_FUNCTIONS[check_id](ctx) == []

