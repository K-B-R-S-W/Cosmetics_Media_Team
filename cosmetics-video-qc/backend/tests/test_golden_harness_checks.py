"""Regression tests for the P3.3 Part A checks in ``eval/run_golden.py``.

The harness module is loaded by path (``eval/`` is not a package) and every
check here is a pure function over a synthetic report dict: no Gemini calls, no
database, no video files.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
HARNESS_PATH = REPO_ROOT / "eval" / "run_golden.py"


def _load_harness():
    spec = importlib.util.spec_from_file_location("run_golden_under_test", HARNESS_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


harness = _load_harness()


def _report(findings=None, segments=None, keyframes=None, **artifacts_extra) -> dict:
    artifacts = {
        "warnings": [],
        "preprocessor": {"duration_sec": 20.0, "keyframes": keyframes or []},
        "audio": {"segments": segments or [], "lufs_measured": True, "lufs_integrated": -14.2},
        "findings": {"items": findings or []},
    }
    artifacts.update(artifacts_extra)
    return {"status": "completed", "artifacts": artifacts}


def _finding(**overrides) -> dict:
    finding = {
        "title": "Finding",
        "severity": "MUST_FIX",
        "category": "visual",
        "timestamp_start": 6.0,
        "timestamp_end": 7.0,
        "description": "",
        "evidence": {"frame": {"timestamp_sec": 6.0, "path": ""}},
        "confidence": None,
    }
    finding.update(overrides)
    return finding


# --------------------------------------------------------------------------- #
# A1
# --------------------------------------------------------------------------- #
def test_a1_passes_when_the_timestamp_comes_from_the_evidence_frame(tmp_path):
    frame = tmp_path / "evidence_6.00.jpg"
    frame.write_bytes(b"frame")
    report = _report(findings=[_finding(evidence={"frame": {"timestamp_sec": 6.0, "path": str(frame)}})])

    status, details = harness.check_a1_evidence_grounding(report)

    assert status == "PASS"
    assert "grounded in evidence=1" in details[0]


def test_a1_fails_when_a_timestamp_has_no_evidence():
    report = _report(findings=[_finding(evidence={})])

    status, details = harness.check_a1_evidence_grounding(report)

    assert status == "FAIL"
    assert any("no evidence id" in line for line in details)


def test_a1_allows_a_null_timestamp_only_when_the_finding_says_unknown():
    unknown = _finding(title="Logo visibility unknown", timestamp_start=None, timestamp_end=None, evidence={})
    silent = _finding(title="Logo missing", timestamp_start=None, timestamp_end=None, evidence={})

    status_ok, _ = harness.check_a1_evidence_grounding(_report(findings=[unknown]))
    status_bad, details_bad = harness.check_a1_evidence_grounding(_report(findings=[silent]))

    assert status_ok == "PASS"
    assert status_bad == "FAIL"
    assert any("does not say 'unknown'" in line for line in details_bad)


def test_a1_accepts_an_evidence_status_of_unknown():
    # P3.3 B1: the pipeline itself can declare the evidence unknown (absence finding).
    unknown = _finding(title="Missing logo", timestamp_start=None, timestamp_end=None,
                       evidence={"status": "unknown"})

    status, details = harness.check_a1_evidence_grounding(_report(findings=[unknown]))

    assert status == "PASS"
    assert "grounded in evidence=1" in details[0]


# --------------------------------------------------------------------------- #
# A2
# --------------------------------------------------------------------------- #
def test_a2_fails_for_a_timestamp_outside_the_video_and_a_missing_frame_file(tmp_path):
    missing = tmp_path / "not_there.jpg"
    report = _report(findings=[
        _finding(timestamp_start=25.0, timestamp_end=26.0,
                 evidence={"frame": {"timestamp_sec": 25.0, "path": str(missing)}}),
    ])

    status, details = harness.check_a2_timestamp_and_frame(report)

    assert status == "FAIL"
    assert any("outside 0..20.00s" in line for line in details)
    assert any("missing on disk" in line for line in details)


def test_a2_reports_info_when_the_report_has_no_findings():
    status, details = harness.check_a2_timestamp_and_frame(_report())

    assert status == "INFO"
    assert "no findings" in details[0]


# --------------------------------------------------------------------------- #
# A3
# --------------------------------------------------------------------------- #
def test_a3_fails_when_a_must_fix_finding_quotes_a_low_confidence_segment():
    segments = [{
        "start": 5.0, "end": 9.0, "confidence": "low",
        "text": "the serum costs about four thousand rupees in store today",
    }]
    finding = _finding(
        title="Wrong price",
        description="Transcript says: the serum costs about four thousand rupees",
        timestamp_start=6.0,
        evidence={"frame": {"timestamp_sec": 6.0, "path": ""}},
    )

    status, details = harness.check_a3_transcript_uncertainty(_report(findings=[finding], segments=segments))

    assert status == "FAIL"
    assert any("quotes a weak segment" in line for line in details)


def test_a3_passes_when_every_segment_is_confident():
    segments = [{"start": 5.0, "end": 9.0, "confidence": "high", "text": "shop now at cosmetics dot lk"}]
    report = _report(findings=[_finding()], segments=segments)

    status, details = harness.check_a3_transcript_uncertainty(report)

    assert status == "PASS"
    assert "no low-confidence or [inaudible] segment" in details[0]


# --------------------------------------------------------------------------- #
# A4
# --------------------------------------------------------------------------- #
def test_a4_fails_when_cta_statements_conflict_without_a_verdict():
    report = _report(
        findings=[
            _finding(title="Incorrect CTA text", severity="MUST_FIX"),
            _finding(title="Missing Call-to-Action", severity="RECOMMENDED", category="audio"),
        ],
        intelligence={"narrative_features": {"cta_type": "none", "cta_text": "Don't miss out", "confidence": 0.9}},
    )

    status, details = harness.check_a4_cta_verdict(report)

    assert status == "FAIL"
    assert any("unreconciled CTA statements disagree" in line for line in details)


def test_a4_fails_when_the_report_has_no_cta_statement_at_all():
    status, details = harness.check_a4_cta_verdict(_report(findings=[_finding(title="Logo missing")]))

    assert status == "FAIL"
    assert "no CTA verdict" in details[0]


def test_a4_passes_when_conflicting_sources_state_the_low_label():
    # P3.3 B2: a conflict lowers the confidence to the label "low", not a number.
    report = _report(
        findings=[_finding(title="Missing Call-to-Action", severity="RECOMMENDED")],
        intelligence={"narrative_features": {
            "cta_type": "link_in_bio", "cta_text": "Link in bio", "confidence": 0.9,
        }},
        cta_verdict={
            "verdict": "unclear",
            "conflict": True,
            "confidence": "low",
            "sources": [
                {"source": "intelligence.narrative_features", "polarity": "present", "evidence_id": None},
                {"source": "finding:Missing Call-to-Action", "polarity": "missing", "evidence_id": None},
            ],
        },
    )

    status, details = harness.check_a4_cta_verdict(report)

    assert status == "PASS"
    assert any("confidence low" in line for line in details)


# --------------------------------------------------------------------------- #
# A6
# --------------------------------------------------------------------------- #
def test_a6_resolves_spelling_variants_and_ignores_real_wrong_product_findings():
    report = _report(findings=[_finding(
        title="Unapproved product on screen",
        description="A competitor serum is shown, not a Cosmetics.lk product.",
        severity="MUST_FIX",
    )])

    status, details = harness.check_a6_brand_normalisation(report)
    rules = json.loads((REPO_ROOT / "backend" / "rules.json").read_text(encoding="utf-8"))

    assert rules["products"], "rules.json must list products for this check"
    assert status == "PASS"
    assert "no 'wrong product' finding" in details[-1]


def test_a6_fails_when_a_rules_product_is_called_the_wrong_product():
    rules = json.loads((REPO_ROOT / "backend" / "rules.json").read_text(encoding="utf-8"))
    name = rules["products"][0]["product_names"][0]
    report = _report(findings=[_finding(
        title="Wrong product",
        description=f"The video shows the wrong product: {name}.",
    )])

    status, details = harness.check_a6_brand_normalisation(report)

    assert status == "FAIL"
    assert any("spelling false positive" in line for line in details)


# --------------------------------------------------------------------------- #
# A8
# --------------------------------------------------------------------------- #
def test_a8_lists_the_missing_audit_fields():
    status, details = harness.check_a8_audit_trail(_report())

    assert status == "FAIL"
    joined = " | ".join(details)
    assert "no per-stage model" in joined
    assert "no prompt version" in joined
    assert "no stage timings" in joined


def test_a8_passes_when_the_audit_trail_is_saved():
    report = _report(
        warnings=[{"agent": "visual", "stage": "vision_events", "warning_type": "agent_failure"}],
        stage_models={"vision": "gemini-3.1-pro-preview", "events": "gemini-4-argon"},
        prompt_versions={"visual": "p3.2"},
        stage_timings={"vision_events": 61.2},
    )

    status, details = harness.check_a8_audit_trail(report)

    assert status == "PASS"
    assert "warnings=1" in details[0]


def test_a8_passes_for_the_saved_audit_object():
    # P3.3 B2: the audit object carries model, prompt version, seconds and status.
    report = _report(
        warnings=[{"agent": "visual", "stage": "vision_events", "warning_type": "agent_failure"}],
        audit={
            "started_at": "2026-11-02T10:00:00+00:00",
            "finished_at": "2026-11-02T10:05:00+00:00",
            "git": "81bb781",
            "stages": {
                "classification": {
                    "model": "gemini-3.1-pro-preview", "prompt_version": "a1b2c3d4",
                    "seconds": 12.5, "status": "ok",
                },
                "vision_events": {
                    "model": "gemini-4-argon", "prompt_version": "deadbeef",
                    "seconds": 61.2, "status": "degraded",
                },
            },
        },
    )

    status, details = harness.check_a8_audit_trail(report)

    assert status == "PASS"
    assert any("vision_events: model=gemini-4-argon" in line for line in details)
    assert any("git=81bb781" in line for line in details)


def test_a8_fails_when_a_gemini_stage_has_no_prompt_version():
    report = _report(
        warnings=[{"agent": "visual", "stage": "vision_events", "warning_type": "agent_failure"}],
        audit={
            "started_at": "2026-11-02T10:00:00+00:00",
            "finished_at": "2026-11-02T10:05:00+00:00",
            "git": None,
            "stages": {
                "vision_events": {
                    "model": "gemini-4-argon", "prompt_version": None,
                    "seconds": 61.2, "status": "ok",
                },
            },
        },
    )

    status, details = harness.check_a8_audit_trail(report)

    assert status == "FAIL"
    assert any("no prompt version" in line for line in details)


def test_a8_passes_on_a_clean_run_that_saved_an_empty_warnings_list():
    # P3.3 B2 FIX: the blur heavy run had zero warnings; the array was still saved.
    report = _report(
        warnings=[],
        audit={
            "started_at": "2026-11-02T10:00:00+00:00",
            "finished_at": "2026-11-02T10:02:00+00:00",
            "git": "ac0698a",
            "stages": {
                "classification": {
                    "model": "gemini-3.1-pro-preview", "prompt_version": "a1b2c3d4",
                    "seconds": 12.5, "status": "ok",
                },
            },
        },
    )

    status, details = harness.check_a8_audit_trail(report)

    assert status == "PASS"
    assert "warnings=0" in details[0]


def test_a8_still_fails_when_the_warnings_array_is_not_saved_at_all():
    report = _report(
        audit={
            "started_at": "2026-11-02T10:00:00+00:00",
            "finished_at": "2026-11-02T10:02:00+00:00",
            "git": "ac0698a",
            "stages": {
                "classification": {
                    "model": "gemini-3.1-pro-preview", "prompt_version": "a1b2c3d4",
                    "seconds": 12.5, "status": "ok",
                },
            },
        },
    )
    report["artifacts"].pop("warnings")

    status, details = harness.check_a8_audit_trail(report)

    assert status == "FAIL"
    assert any("no warnings array" in line for line in details)


# --------------------------------------------------------------------------- #
# A9 (P3.3 Part C3: sustained-blur predicate + KNOWN LIMIT for blur heavy)
# --------------------------------------------------------------------------- #
def test_expected_file_records_blur_notes_for_two_videos_only():
    data = json.loads(
        (REPO_ROOT / "eval" / "ground_truth" / "golden_expected.json").read_text(encoding="utf-8")
    )
    blurred = {video["file"]: video["blur"] for video in data["videos"] if "blur" in video}

    assert set(blurred) == {"blur heavy.mp4", "full edited.mp4"}
    assert blurred["blur heavy.mp4"]["expect"] == "finding"
    assert blurred["full edited.mp4"]["expect"] == "no_must_fix_finding"
    for entry in blurred.values():
        assert not ({"start_s", "end_s", "times", "timestamp_s"} & set(entry)), "no blur times were given"


def test_sustained_blur_findings_needs_a_blur_word_and_three_seconds():
    long_blur = _finding(title="Product out of focus or obscured", timestamp_start=0.0, timestamp_end=4.0)
    short_blur = _finding(title="Blurred hand", timestamp_start=10.0, timestamp_end=11.5)
    long_other = _finding(title="Missing logo watermark", timestamp_start=0.0, timestamp_end=6.0)
    no_times = _finding(title="Blurry footage", timestamp_start=None, timestamp_end=None)
    report = _report(findings=[long_blur, short_blur, long_other, no_times])

    sustained = harness.sustained_blur_findings(report)

    assert [f["title"] for f in sustained] == ["Product out of focus or obscured"]
    assert harness.finding_span_seconds(long_blur) == 4.0
    assert harness.finding_span_seconds(no_times) is None
    # The agent-level keys (what the visual review returns) work too.
    agent_keys = {"title": "Obscured products", "timestamp_start_sec": 0.0, "timestamp_end_sec": 15.0}
    assert harness.finding_span_seconds(agent_keys) == 15.0


def test_a9_blur_heavy_reports_a_known_limit_when_no_sustained_finding_exists():
    video = {"file": "blur heavy.mp4", "blur": {"expect": "finding", "note": "real defect"}}

    status, details = harness.check_a9_blur_expectation(_report(), video)

    assert status == "KNOWN LIMIT"
    assert any("KNOWN LIMIT" in line and "human review needed" in line for line in details)
    assert any("probe: 3/3" in line for line in details)


def test_a9_blur_heavy_passes_only_with_a_sustained_foreground_blur_finding():
    video = {"file": "blur heavy.mp4", "blur": {"expect": "finding"}}
    sustained = _report(findings=[
        _finding(title="Product out of focus or obscured", severity="MUST_FIX",
                 timestamp_start=0.0, timestamp_end=4.0),
    ])
    short = _report(findings=[
        _finding(title="Blur", severity="MUST_FIX", timestamp_start=10.0, timestamp_end=11.5),
    ])
    outside_window = _report(findings=[
        _finding(title="Product out of focus or obscured", severity="MUST_FIX",
                 timestamp_start=15.0, timestamp_end=18.0),
    ])

    assert harness.check_a9_blur_expectation(sustained, video)[0] == "PASS"
    assert harness.check_a9_blur_expectation(short, video)[0] == "KNOWN LIMIT"
    assert harness.check_a9_blur_expectation(outside_window, video)[0] == "KNOWN LIMIT"


def test_a9_full_edited_allows_the_intentional_blur_but_not_a_must_fix():
    video = {"file": "full edited.mp4", "blur": {"expect": "no_must_fix_finding"}}
    intentional = _report(findings=[
        _finding(title="Blur transition at the start", severity="RECOMMENDED",
                 timestamp_start=0.0, timestamp_end=0.6),
    ])
    defect = _report(findings=[
        _finding(title="Out of focus", severity="MUST_FIX", timestamp_start=6.0, timestamp_end=12.0),
    ])

    assert harness.check_a9_blur_expectation(intentional, video)[0] == "PASS"
    status, details = harness.check_a9_blur_expectation(defect, video)
    assert status == "FAIL"
    assert any("Must-Fix sustained blur/focus" in line for line in details)


def test_a9_is_info_when_no_blur_expectation_is_recorded():
    status, details = harness.check_a9_blur_expectation(_report(), {"file": "jade_roller.mp4"})

    assert status == "INFO"
    assert "no blur expectation" in details[0]


# --------------------------------------------------------------------------- #
# A4 instrumentation parsers
# --------------------------------------------------------------------------- #
def test_parse_accounting_reads_upload_supabase_and_opencv_cpu():
    log = "\n".join([
        "Stage timing: stage=preprocessing seconds=4.50",
        "Stage timing: stage=vision_events seconds=61.25",
        "Files API upload: seconds=12.30",
        "Supabase writes: seconds=1.40 rows=8",
        "Job abc timings: total=120.0s opencv=159.7s opencv_cpu=118.4s "
        "stage_seconds={'preprocessing': 4.5} status=completed",
    ])

    accounting = harness.parse_accounting(log)

    assert accounting["stages"] == {"preprocessing": 4.5, "vision_events": 61.25}
    assert accounting["total"] == 120.0
    assert accounting["opencv"] == 159.7
    assert accounting["opencv_cpu"] == 118.4
    assert accounting["upload"] == 12.3
    assert accounting["supabase"] == 1.4


# --------------------------------------------------------------------------- #
# A10 (P3.4)
# --------------------------------------------------------------------------- #
def _quality(**overrides) -> dict:
    metrics = [
        {"id": "bitrate", "label": "Bitrate", "value": 0.02483, "unit": "bppf",
         "rating": "Poor", "detail": "1.23 Mbps at 1080x1920 @ 23.98 fps"},
        {"id": "compression", "label": "Compression artifacts", "value": 1.064, "unit": "x",
         "rating": "Fair", "detail": "block edges"},
        {"id": "sharpness", "label": "Sharpness", "value": 0.817, "unit": "of the video",
         "rating": "Poor", "detail": "longest soft run 11 s"},
        {"id": "noise", "label": "Noise", "value": 0.48, "unit": "grey levels",
         "rating": "Excellent", "detail": "flat areas"},
        {"id": "exposure", "label": "Exposure", "value": 0.02, "unit": "%",
         "rating": "Excellent", "detail": "blown 0.00%"},
        {"id": "frame_rate", "label": "Frame rate", "value": 0.009, "unit": "of the pairs",
         "rating": "Excellent", "detail": "2 of 229"},
        {"id": "camera_shake", "label": "Camera shake", "value": 0.16, "unit": "%",
         "rating": None, "detail": "0.79 px"},
    ]
    block = {
        "metrics": metrics,
        "resolution": {"width": 1080, "height": 1920, "fps": 23.976},
        "seconds": 13.8,
    }
    block.update(overrides)
    return block


def test_a10_fails_when_the_quality_block_is_missing():
    status, details = harness.check_a10_quality(_report())

    assert status == "FAIL"
    assert "artifacts.quality is missing" in details[0]


def test_a10_fails_when_a_metric_id_is_missing():
    block = _quality()
    block["metrics"] = [m for m in block["metrics"] if m["id"] != "camera_shake"]

    status, details = harness.check_a10_quality(_report(quality=block))

    assert status == "FAIL"
    assert any("missing metric(s): camera_shake" in line for line in details)


def test_a10_fails_when_a_null_value_gives_no_reason():
    block = _quality()
    block["metrics"][3] = {**block["metrics"][3], "value": None, "detail": "flat areas"}

    status, details = harness.check_a10_quality(_report(quality=block))

    assert status == "FAIL"
    assert any("noise: value is null" in line for line in details)


def test_a10_accepts_the_documented_null_reasons():
    # "not measured" (the metric failed) and the narrow-frame sharpness reason.
    block = _quality()
    block["metrics"][2] = {**block["metrics"][2], "value": None, "rating": None,
                           "detail": "resolution too low to rate (576 px wide)"}
    block["metrics"][5] = {**block["metrics"][5], "value": None, "rating": None,
                           "detail": "not measured"}

    status, _details = harness.check_a10_quality(_report(quality=block))

    assert status == "PASS"


def test_a10_parses_the_numbers_ffprobe_returns_as_strings():
    # ffprobe writes "1080" and "2997/125", never an int or a float.
    assert harness._numeric("1080") == 1080.0
    assert harness._numeric("1234368") == 1234368.0
    assert harness._numeric(None) is None
    assert harness._numeric("N/A") is None
    assert harness._rate("2997/125") == 2997 / 125
    assert harness._rate("30/1") == 30.0
    assert harness._rate(None) is None


def test_a10_does_not_compare_bppf_when_ffprobe_cannot_read_the_file(tmp_path):
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"not really a video")

    # ffprobe cannot read it, so the formula is unavailable: nothing is compared.
    status, details = harness.check_a10_quality(_report(quality=_quality()), video)
    assert status == "PASS"
    assert any("formula is unavailable" in line for line in details)


def test_a10_compares_bppf_with_the_formula_when_ffprobe_can_read_the_file(monkeypatch):
    monkeypatch.setattr(harness, "ffprobe_bppf", lambda _path: 0.02)

    status, details = harness.check_a10_quality(_report(quality=_quality()), Path("clip.mp4"))
    assert status == "FAIL"
    assert any("is not the ffprobe formula" in line for line in details)

    block = _quality()
    block["metrics"][0] = {**block["metrics"][0], "value": 0.0204}
    status, details = harness.check_a10_quality(_report(quality=block), Path("clip.mp4"))
    assert status == "PASS", details


def test_print_retry_diagnosis_reports_class_status_and_backoff():
    log = "\n".join([
        "Gemini rate limited (ClientError, http_status=429, attempt=1/3, keys=1); backoff=2.0s",
        "Gemini rate limited (ClientError, http_status=429, attempt=2/3, keys=1); backoff=6.0s",
        "Audio QC review skipped or failed (GeminiExhaustedError, http_status=429)",
    ])

    details = harness.print_retry_diagnosis(log)
    joined = " | ".join(details)

    assert "GeminiExhaustedError" in joined
    assert "http_status=429" in joined
    assert "backoff values=['2.0', '6.0']" in joined
    assert "single Gemini key" in joined


# --------------------------------------------------------------------------- #
# P5 Part 1: measured evidence, "AI finders off", and A11
# --------------------------------------------------------------------------- #
def _measured_finding(**overrides) -> dict:
    finding = {
        "title": "Black frames",
        "severity": "MUST_FIX",
        "category": "visual",
        "source": "qc_check",
        "check_id": "black_frames",
        "timestamp_start": 20.0,
        "timestamp_end": 21.5,
        "description": "Black frames run from 20.0 s to 21.5 s (1.5 s), over the 1.0 s limit.",
        "evidence": {"status": "measured", "values": {"seconds": 1.5, "min_seconds": 1.0}},
        "confidence": None,
    }
    finding.update(overrides)
    return finding


def test_a1_accepts_measured_evidence_as_grounding():
    status, details = harness.check_a1_evidence_grounding(_report(findings=[_measured_finding()]))

    assert status == "PASS"
    assert "grounded in evidence=1" in details[0]


def test_a1_still_fails_an_unmeasured_finding_with_no_evidence():
    status, details = harness.check_a1_evidence_grounding(
        _report(findings=[_measured_finding(evidence={"status": "unknown"})]))

    assert status == "FAIL"
    assert any("no evidence id" in line for line in details)


def test_a2_accepts_measured_evidence_without_a_frame_file():
    status, details = harness.check_a2_timestamp_and_frame(
        _report(findings=[_measured_finding()]), {"duration_s": 30.0})

    assert status == "PASS", details
    assert "frames checked=0" in details[0]


def test_a2_still_flags_a_timestamp_outside_the_video():
    status, details = harness.check_a2_timestamp_and_frame(
        _report(findings=[_measured_finding(timestamp_start=99.0)]), {"duration_s": 30.0})

    assert status == "FAIL"
    assert any("outside" in line for line in details)


def _off_report(**artifacts_extra) -> dict:
    report = _report(**artifacts_extra)
    report["artifacts"]["qc_ai_findings"] = "off"
    return report


def test_a3_a4_a6_a9_report_ai_finders_off():
    report = _off_report()

    for check in (
        harness.check_a3_transcript_uncertainty,
        harness.check_a4_cta_verdict,
        harness.check_a6_brand_normalisation,
    ):
        status, details = check(report)
        assert status == "INFO"
        assert details == ["AI finders off"]

    status, details = harness.check_a9_blur_expectation(
        report, {"file": "blur heavy.mp4", "blur": {"expect": "finding"}})
    assert status == "INFO"
    assert details == ["AI finders off"]


def test_a11_is_info_while_the_expected_list_is_empty():
    expected = {"videos": [{"file": "clip.mp4", "expected_issues": [], "notes": ""}]}

    status, details = harness.check_a11_expected_issues(
        _report(findings=[_measured_finding()]), {"file": "clip.mp4"}, expected)

    assert status == "INFO"
    assert "expected_issues is empty" in details[0]
    assert any("check_id=black_frames" in line for line in details)


def test_a11_flags_extra_and_missing_issues_once_the_user_fills_the_list():
    expected = {"videos": [{"file": "clip.mp4", "expected_issues": [
        {"check_id": "hard_clipping", "severity": "must_fix", "note": "injected"},
    ]}]}

    status, details = harness.check_a11_expected_issues(
        _report(findings=[_measured_finding()]), {"file": "clip.mp4"}, expected)

    assert status == "FAIL"
    assert any("extra: black_frames" in line for line in details)
    assert any("missing: hard_clipping" in line for line in details)


def test_a11_passes_when_the_expected_list_matches():
    expected = {"videos": [{"file": "clip.mp4", "expected_issues": [
        {"check_id": "black_frames", "severity": "must_fix", "note": "injected"},
    ]}]}

    status, _details = harness.check_a11_expected_issues(
        _report(findings=[_measured_finding()]), {"file": "clip.mp4"}, expected)

    assert status == "PASS"


def test_a11_says_so_when_a_video_has_no_entry():
    status, details = harness.check_a11_expected_issues(
        _report(findings=[]), {"file": "unknown.mp4"}, {"videos": []})

    assert status == "INFO"
    assert "no entry for this video" in details[0]


def _assert_issue_entry_shape(entry: dict, registry_ids: set[str]) -> None:
    assert set(entry) == {"file", "expected_issues", "notes"}
    assert isinstance(entry["expected_issues"], list)
    for issue in entry["expected_issues"]:
        assert set(issue) == {"check_id", "severity", "note"}
        assert issue["check_id"] in registry_ids, issue["check_id"]


def test_the_expected_issues_file_has_the_four_golden_videos_and_valid_entries():
    data = harness.load_issues_expected()
    registry = json.loads(
        (REPO_ROOT / "backend" / "qc_thresholds.json").read_text(encoding="utf-8")
    )
    registry_ids = set((registry.get("checks") or {}).keys())

    files = {entry["file"] for entry in data["videos"]}
    assert files == {
        "cosmetic lk camera movement video + edits.mp4",
        "blur heavy.mp4",
        "jade_roller.mp4",
        "full edited.mp4",
    }
    for entry in data["videos"]:
        _assert_issue_entry_shape(entry, registry_ids)

    # The same shape rules hold when a list is empty and when it is filled.
    assert any(not entry["expected_issues"] for entry in data["videos"])
    assert any(entry["expected_issues"] for entry in data["videos"])
    _assert_issue_entry_shape(
        {
            "file": "synthetic.mp4",
            "expected_issues": [{
                "check_id": next(iter(registry_ids)),
                "severity": "must_fix",
                "note": "",
            }],
            "notes": "",
        },
        registry_ids,
    )

