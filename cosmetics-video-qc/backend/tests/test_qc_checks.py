"""P5 Part 1 STEP 2 — the deterministic checks (pure parts, no media needed).

The media-dependent behaviour (ffmpeg filters on a real file) is covered by
``tests/test_qc_defect_clips.py``, which generates its own clips and skips with a
reason when ffmpeg is missing.
"""

from __future__ import annotations

import numpy as np

from preprocessor import qc_checks
from preprocessor.qc_checks import (
    CHECK_ORDER,
    DISABLED_CHECK_IDS,
    CheckUnavailable,
    clip_events,
    has_non_latin,
    latin_only,
    load_thresholds,
    parse_blacks,
    parse_freezes,
    parse_silences,
    run_qc_checks,
)

SINHALA = "\u0db8\u0db8\u0daf\u0db1\u0dca\u0db1\u0dc0\u0dcf"


# --------------------------------------------------------------------------- #
# configuration
# --------------------------------------------------------------------------- #
def test_every_listed_check_has_the_documented_defaults():
    config = load_thresholds()
    checks = config["checks"]

    assert config["intro_ignore_sec"] == 1.0
    assert config["outro_ignore_sec"] == 3.0
    assert config["audio_required"] is False

    expected = {
        "loudness_range": ("recommended", {"min_lufs": -17.0, "max_lufs": -11.0}),
        "hard_clipping": ("must_fix", {"min_events": 5, "plateau_min_samples": 3,
                                       "sample_abs": 0.999, "plateau_span": 0.002}),
        "silence": ("recommended", {"min_seconds": 2.0, "noise_db": -35}),
        "black_frames": ("must_fix", {"min_seconds": 1.0, "detect_seconds": 0.5, "pic_th": 0.98,
                                       "content_luma_max": 64}),
        "freeze_frames": ("recommended", {"min_seconds": 4.0, "noise_db": -60}),
        "aspect_ratio": ("must_fix", {"expected_aspect_ratios": ["9:16"], "tolerance": 0.02}),
        "resolution": ("recommended", {"min_width": 720}),
        "stream_length_mismatch": ("recommended", {"max_diff_sec": 0.5}),
        "sustained_soft": ("recommended", {"min_coverage": 0.355}),
        "stutter": ("recommended", {"max_repeat_fraction": 0.15,
                                    "ignore_head_sec": 3.0, "ignore_tail_sec": 3.0}),
    }
    for check_id, (severity, thresholds) in expected.items():
        assert checks[check_id]["enabled"] is True, check_id
        assert checks[check_id]["severity"] == severity, check_id
        for key, value in thresholds.items():
            assert checks[check_id]["thresholds"][key] == value, f"{check_id}.{key}"

    # P5 ISSUES fix: the true peak is measured (and shown in the Analyzer details)
    # but it is not an issue, so the check is disabled and keeps its threshold.
    assert checks["true_peak_headroom"]["enabled"] is False
    assert checks["true_peak_headroom"]["thresholds"]["max_dbtp"] == -1.0  # RUN 4 Step 7
    assert checks["true_peak_headroom"]["comment"].strip()
    # The loudness range and the resolution cut stay exactly as they were.
    assert checks["loudness_range"]["thresholds"] == {"min_lufs": -17.0, "max_lufs": -11.0}
    assert checks["resolution"]["thresholds"] == {"min_width": 720}


def test_the_listed_but_disabled_checks_stay_disabled_with_their_comments():
    config = load_thresholds()

    for check_id in DISABLED_CHECK_IDS:
        entry = config["checks"][check_id]
        assert entry["enabled"] is False, check_id
        assert entry["comment"].strip(), check_id

    assert config["checks"]["duration_limit"]["enabled"] is False
    assert config["checks"]["duration_limit"]["thresholds"]["limits"] is None
    # The candidate detectors (STEP 5) are listed and never enabled.
    for check_id in ("stray_frame", "focus_hunting"):
        assert config["checks"][check_id]["enabled"] is False, check_id
    # brightness_flicker was removed entirely (P5 ISSUES fix), not just disabled.
    assert "brightness_flicker" not in config["checks"]
    assert "brightness_flicker" in config["removed_checks"]


def test_every_check_in_the_order_has_a_config_entry():
    config = load_thresholds()

    for check_id in CHECK_ORDER:
        assert check_id in config["checks"], check_id


# --------------------------------------------------------------------------- #
# text: no issue text may contain non-Latin characters
# --------------------------------------------------------------------------- #
def test_sinhala_text_is_replaced_by_a_marker():
    assert latin_only(f"the line says {SINHALA}") == "the line says [Sinhala text]"
    assert has_non_latin(SINHALA) is True
    assert has_non_latin("plain English 12.4 s") is False


def test_latin_accents_are_kept():
    assert latin_only("Caf\u00e9 cream") == "Caf\u00e9 cream"


# --------------------------------------------------------------------------- #
# stderr parsers
# --------------------------------------------------------------------------- #
def test_silencedetect_output_is_parsed():
    stderr = (
        "[silencedetect @ 0x1] silence_start: 25.03\n"
        "[silencedetect @ 0x1] silence_end: 28.07 | silence_duration: 3.04\n"
    )

    assert parse_silences(stderr) == [(25.03, 28.07)]


def test_an_unterminated_silence_runs_to_the_end():
    assert parse_silences("silence_start: 10.5\n") == [(10.5, float("inf"))]


def test_blackdetect_output_is_parsed():
    stderr = (
        "[blackdetect @ 0x1] black_start:20 black_end:21.5 black_duration:1.5\n"
        "[blackdetect @ 0x1] black_start:40.1 black_end:40.4 black_duration:0.3\n"
    )

    assert parse_blacks(stderr) == [(20.0, 21.5, 1.5), (40.1, 40.4, 0.3)]


def test_freezedetect_output_is_parsed_with_and_without_a_duration():
    stderr = (
        "[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 30\n"
        "[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 2.5\n"
        "[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 32.5\n"
        "[freezedetect @ 0x1] freeze_start: 60\n"
        "[freezedetect @ 0x1] freeze_end: 61.2\n"
    )

    assert parse_freezes(stderr) == [(30.0, 2.5), (60.0, 1.2)]


# --------------------------------------------------------------------------- #
# hard clipping: the plateau rule
# --------------------------------------------------------------------------- #
def test_a_flat_full_scale_plateau_is_one_clip_event():
    channel = np.zeros(100, dtype="float32")
    channel[10:14] = 1.0  # four flat full-scale samples

    assert clip_events(channel, 1000) == [(0.01, 4)]


def test_two_samples_and_a_short_run_are_not_a_clip_event():
    channel = np.zeros(100, dtype="float32")
    channel[10:12] = 1.0  # only two samples

    assert clip_events(channel, 1000) == []


def test_a_full_scale_run_must_be_flat_to_count():
    channel = np.zeros(100, dtype="float32")
    channel[10:20] = np.linspace(0.999, 1.0, 10)  # span 0.001 -> flat enough
    channel[40:50] = np.linspace(0.99, 1.0, 10)   # span 0.01 -> not a plateau

    assert clip_events(channel, 1000) == [(0.01, 10)]


def test_a_quiet_channel_has_no_events():
    channel = (np.sin(np.linspace(0, 40, 4800)) * 0.5).astype("float32")

    assert clip_events(channel, 48000) == []


# --------------------------------------------------------------------------- #
# run_qc_checks: never raises, warns when a check cannot measure
# --------------------------------------------------------------------------- #
def test_a_check_that_cannot_measure_warns_and_never_fails(tmp_path):
    missing = tmp_path / "does-not-exist.mp4"

    result = run_qc_checks(str(missing), {"warnings": []}, [])

    assert result["candidates"] == []
    assert result["warnings"], "a missing file must produce warnings"
    for warning in result["warnings"]:
        assert warning["warning_type"] == qc_checks.UNAVAILABLE_WARNING
        assert not warning["warning_type"].endswith("_failure")
    assert result["checks"]["hard_clipping"] == "unavailable"


def test_disabled_checks_are_reported_as_disabled(tmp_path):
    result = run_qc_checks(str(tmp_path / "nothing.mp4"), {}, [])

    assert result["checks"]["duration_limit"] == "disabled"
    # P5 ISSUES fix: the true peak is measured in the details only, never an issue.
    assert result["checks"]["true_peak_headroom"] == "disabled"



def test_measurements_the_pipeline_already_made_are_reused(tmp_path):
    """No decode: loudness and soft coverage come from artifacts."""
    artifacts = {
        "warnings": [],
        "audio": {"loudness": {"lufs_integrated": -21.4, "true_peak_dbtp": -1.0}},
        "quality": {
            "metrics": [
                {"id": "sharpness", "value": 0.82, "rating": "Poor", "detail": "soft 0-60 s"},
                {"id": "frame_rate", "value": 0.31, "rating": "Poor",
                 "detail": "31% repeats", "moving_windows": [
                     {"start": 4.0, "end": 5.0, "pairs": 29, "repeats": 10},
                     {"start": 6.0, "end": 7.0, "pairs": 29, "repeats": 9},
                 ]},
            ],
            "resolution": {"width": 1080, "height": 1920, "fps": 30.0},
        },
        "preprocessor": {"duration_sec": 20.0},
    }

    result = run_qc_checks(str(tmp_path / "gone.mp4"), artifacts, [])

    by_id = {candidate.check_id: candidate for candidate in result["candidates"]}

    assert set(by_id) == {"loudness_range", "sustained_soft", "stutter"}
    assert by_id["loudness_range"].severity == "RECOMMENDED"
    assert "-21.4 LUFS" in by_id["loudness_range"].description
    assert by_id["sustained_soft"].title == "Check focus"
    assert by_id["stutter"].evidence["values"]["repeat_fraction"] == 0.3276
    for candidate in result["candidates"]:
        # P5 ISSUES fix: run_qc_checks returns QCIssue objects, not dicts.
        assert isinstance(candidate, qc_checks.QCIssue)
        assert candidate.evidence["status"] == "measured"
        # P5 cleanup: there is no configurable source field; the constant is
        # written only when the gate serializes the issue.
        assert not hasattr(candidate, "source")
        # ... and the gate is the only place that turns one into a plain dict.
        serialized = candidate.as_issue()
        assert isinstance(serialized, dict)
        assert serialized["source"] == qc_checks.QC_SOURCE == "qc_check"


def test_no_issue_text_contains_non_latin_characters(tmp_path):
    artifacts = {
        "audio": {"loudness": {"lufs_integrated": -30.0, "true_peak_dbtp": 3.0}},
        "quality": {"metrics": [
            {"id": "sharpness", "value": 0.95, "detail": f"{SINHALA} soft"},
            {"id": "frame_rate", "value": 0.9, "detail": f"{SINHALA} repeats"},
        ]},
        "preprocessor": {"duration_sec": 10.0},
    }

    result = run_qc_checks(str(tmp_path / "gone.mp4"), artifacts, [])

    assert result["candidates"]
    for candidate in result["candidates"]:
        assert not has_non_latin(candidate.description), candidate.description
        assert not has_non_latin(candidate.title), candidate.title


def test_check_config_raises_for_an_unknown_id():
    try:
        qc_checks.check_config("not_a_check")
    except CheckUnavailable:
        return
    raise AssertionError("an unknown check id must raise CheckUnavailable")



# --------------------------------------------------------------------------- #
# black frames: a dark end card with a logo is not black
# --------------------------------------------------------------------------- #
def _ymax_stderr(values, step=0.2):
    lines = []
    for index, value in enumerate(values):
        lines.append(f"[Parsed_metadata_4 @ 0x1] frame:{index}    pts:{index}       pts_time:{index * step:g}")
        lines.append(f"[Parsed_metadata_4 @ 0x1] lavfi.signalstats.YMAX={value}")
    return "\n".join(lines)


def test_ymax_samples_are_parsed():
    samples = qc_checks.parse_ymax_samples(_ymax_stderr([190, 41]))
    assert samples == [(0.0, 190.0), (0.2, 41.0)]


def test_logo_card_is_not_black_but_a_real_black_tail_is():
    logo = qc_checks.parse_ymax_samples(_ymax_stderr([190] * 12 + [41]))
    runs = qc_checks.truly_black_runs(logo, 29.28, 31.99, 64.0)
    assert sum(b - a for a, b in runs) < 1.0  # only the faded last frame

    black = qc_checks.parse_ymax_samples(_ymax_stderr([3] * 8))
    assert qc_checks.truly_black_runs(black, 10.0, 11.6, 64.0) == [(10.0, 11.6)]


def _black_context(monkeypatch, ymax_values):
    def fake_filter(video_path, filter_args):
        if any("blackdetect" in arg for arg in filter_args):
            return "[blackdetect @ 0x1] black_start:29.279 black_end:31.99 black_duration:2.711"
        return _ymax_stderr(ymax_values)

    monkeypatch.setattr(qc_checks, "_filter_stderr", fake_filter)
    config = load_thresholds()
    return qc_checks._Context("clip.mp4", {}, config)


def test_black_check_ignores_a_logo_end_card(monkeypatch):
    context = _black_context(monkeypatch, [190] * 13 + [41])
    assert qc_checks.check_black_frames(context) == []


def test_black_check_still_flags_real_black(monkeypatch):
    context = _black_context(monkeypatch, [2] * 14)
    issues = qc_checks.check_black_frames(context)
    assert len(issues) == 1


def test_black_check_falls_back_to_blackdetect_when_the_probe_fails(monkeypatch):
    def fake_filter(video_path, filter_args):
        if any("blackdetect" in arg for arg in filter_args):
            return "[blackdetect @ 0x1] black_start:5 black_end:7 black_duration:2"
        raise CheckUnavailable("probe failed")

    monkeypatch.setattr(qc_checks, "_filter_stderr", fake_filter)
    context = qc_checks._Context("clip.mp4", {}, load_thresholds())
    assert len(qc_checks.check_black_frames(context)) == 1
