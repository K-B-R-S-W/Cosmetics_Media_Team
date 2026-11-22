"""P4.3 — PDF export from the saved report (worker upload + content + fonts)."""

import json
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from export import export_pdf
from worker.runner import WorkerService

VIDEO_ID = "00000000-0000-0000-0000-0000000000aa"
JOB_ID = "00000000-0000-0000-0000-0000000000bb"


def _fake_db(captured_rows, usage_rows=None):
    """Minimal Supabase double: inserts are captured, usage_events has a cost."""
    db = MagicMock()

    def table(name):
        table_mock = MagicMock()
        if name == "usage_events":
            chain = table_mock.select.return_value.eq.return_value.execute.return_value
            chain.data = usage_rows if usage_rows is not None else []
            return table_mock
        table_mock.insert.side_effect = lambda row: MagicMock(execute=lambda: captured_rows.append(row))
        table_mock.upsert.return_value = MagicMock(execute=lambda: None)
        return table_mock

    db.table.side_effect = table
    return db


def _qc_finding(**overrides):
    """A gate-approved QC issue (P5 STEP 1/3): only measured checks reach the PDF."""
    finding = {
        "source": "qc_check",
        "check_id": "black_frames",
        "category": "visual",
        "severity": "MUST_FIX",
        "title": "Missing CTA",
        "description": "The video never asks the viewer to act. It also has no end card.",
        "recommendation": "Add a spoken CTA.",
        "timestamp_start": 12.4,
        "timestamp_end": 14.0,
        "evidence": {"status": "measured", "values": {"seconds": 1.5}},
    }
    finding.update(overrides)
    return finding


def _minimal_result_data(status="completed"):
    return {
        "status": status,
        "artifacts": {
            "warnings": [],
            "findings": {
                "items": [_qc_finding()],
            },
        },
    }


def _write_fake_pdf(report, out_path, **kwargs):
    Path(out_path).write_bytes(b"%PDF-1.4 fake")
    return Path(out_path)


def _report_row(captured_rows):
    return next(row for row in captured_rows if "full_report_json" in row)


def test_a_completed_job_stores_the_pdf_key_of_the_uploaded_object():
    captured: list[dict] = []
    db = _fake_db(captured, usage_rows=[{"estimated_cost_usd": 0.0357}])
    service = WorkerService()

    with patch("db.client.get_db", return_value=db), \
            patch("export.export_pdf.build_report_pdf", side_effect=_write_fake_pdf) as build, \
            patch("storage.s3.upload_file", return_value=f"reports/{VIDEO_ID}.pdf") as upload:
        service._save_results_to_supabase(
            video_id=VIDEO_ID,
            job_id=JOB_ID,
            video_path=Path("blur heavy.mp4"),
            platforms=["tiktok"],
            result_data=_minimal_result_data(),
        )

    build.assert_called_once()
    # The cost printed on the PDF comes from the existing usage_events ledger.
    assert build.call_args.kwargs["cost_usd"] == 0.0357
    upload.assert_called_once()
    assert upload.call_args.args[1] == f"reports/{VIDEO_ID}.pdf"
    assert upload.call_args.args[2] == "application/pdf"

    row = _report_row(captured)
    assert row["pdf_key"] == f"reports/{VIDEO_ID}.pdf"
    assert row["status"] == "completed"


def test_a_pdf_failure_only_adds_the_pdf_unavailable_warning():
    captured: list[dict] = []
    db = _fake_db(captured)
    service = WorkerService()

    with patch("db.client.get_db", return_value=db), \
            patch("export.export_pdf.build_report_pdf", side_effect=RuntimeError("no fonts")), \
            patch("storage.s3.upload_file") as upload:
        service._save_results_to_supabase(
            video_id=VIDEO_ID,
            job_id=JOB_ID,
            video_path=Path("blur heavy.mp4"),
            platforms=["tiktok"],
            result_data=_minimal_result_data(),
        )

    upload.assert_not_called()
    row = _report_row(captured)
    assert "pdf_key" not in row
    # The job still completed and the report was still saved.
    assert row["status"] == "completed"
    warnings = row["full_report_json"]["artifacts"]["warnings"]
    pdf_warnings = [w for w in warnings if w.get("warning_type") == "pdf_unavailable"]
    assert len(pdf_warnings) == 1
    assert pdf_warnings[0]["stage"] == "pdf"
    # Never a *_failure type: the report must not be degraded by a PDF problem.
    assert not str(pdf_warnings[0]["warning_type"]).endswith("_failure")
    assert row["full_report_json"]["status"] == "completed"


def test_a_storage_failure_also_only_adds_the_warning():
    captured: list[dict] = []
    db = _fake_db(captured)
    service = WorkerService()

    with patch("db.client.get_db", return_value=db), \
            patch("export.export_pdf.build_report_pdf", side_effect=_write_fake_pdf), \
            patch("storage.s3.upload_file", side_effect=OSError("bucket down")):
        service._save_results_to_supabase(
            video_id=VIDEO_ID,
            job_id=JOB_ID,
            video_path=Path("blur heavy.mp4"),
            platforms=["tiktok"],
            result_data=_minimal_result_data(),
        )

    row = _report_row(captured)
    assert "pdf_key" not in row
    types = [w.get("warning_type") for w in row["full_report_json"]["artifacts"]["warnings"]]
    assert types == ["pdf_unavailable"]


def test_a_single_video_run_uses_the_in_process_cost_ledger():
    # The harness runs with a "single-<epoch>" job id, which never reaches
    # usage_events (UUID column), so the PDF must take the in-process ledger total.
    captured: list[dict] = []
    db = _fake_db(captured)
    service = WorkerService()
    service.cost_router = MagicMock()
    service.cost_router.total_cost_for_job.return_value = 0.0357

    with patch("db.client.get_db", return_value=db), \
            patch("export.export_pdf.build_report_pdf", side_effect=_write_fake_pdf) as build, \
            patch("storage.s3.upload_file", return_value="reports/single.pdf"):
        service._save_results_to_supabase(
            video_id=VIDEO_ID,
            job_id="single-1762000000",
            video_path=Path("blur heavy.mp4"),
            platforms=["tiktok"],
            result_data=_minimal_result_data(),
        )

    assert build.call_args.kwargs["cost_usd"] == 0.0357
    service.cost_router.total_cost_for_job.assert_called_with("single-1762000000")
    assert _report_row(captured)["pdf_key"] == "reports/single.pdf"


def _sections_by_heading(report, **kwargs):
    sections = export_pdf.build_pdf_sections(report, **kwargs)
    return {section["heading"]: section for section in sections if "heading" in section}


SINHALA_ONE = "මේක තමයි හොඳම solution එක"
SINHALA_TWO = "විසබීජ හොඳින් ඉවත් කරන්න"


def _sample_report(sinhala=True):
    return {
        "status": "degraded",
        "artifacts": {
            "warnings": [
                {"agent": "audio", "stage": "qc_judge", "warning_type": "audio_failure", "message": "boom"},
                {"agent": "brand", "stage": "qc_judge", "warning_type": "brand_response_invalid_shape", "message": "x"},
            ],
            "findings": {
                "items": [
                    _qc_finding(),
                    _qc_finding(
                        check_id="sustained_soft",
                        category="audio",
                        severity="RECOMMENDED",
                        title="Logo hidden",
                        description=SINHALA_ONE if sinhala else "The logo is covered.",
                        recommendation="",
                        timestamp_start=None,
                        timestamp_end=None,
                        evidence={"status": "measured", "values": {"soft_coverage": 0.79}},
                    ),
                ]
            },
            "cta_verdict": {"verdict": "unclear", "conflict": True, "confidence": "low", "sources": []},
            "quality": {"metrics": [{"id": "bitrate", "label": "Bitrate", "value": 0.02483, "unit": "bppf"}]},
            "events": {"video_events": [{"start_s": 0.5, "event_type": "zoom_in", "description": "slow push"}]},
            "audio": {"segments": [{"start": 4.0, "end": 8.0, "text": SINHALA_TWO if sinhala else "a spoken line"}]},
            "audit": {
                "started_at": "2026-11-03T10:00:00+00:00",
                "finished_at": "2026-11-03T10:03:00+00:00",
                "git": "abc1234",
                "stages": {
                    "ocr": {"model": "gemini-4-argon", "prompt_version": "deadbeef", "seconds": 3.2, "status": "failed"},
                    "speech_music": {"model": "gemini-4-argon", "prompt_version": "deadbeef", "seconds": 8.1, "status": "degraded"},
                    "classification": {"model": "gemini-4-argon", "prompt_version": "deadbeef", "seconds": 1.0, "status": "failed"},
                    "vision_events": {"model": "gemini-4-argon", "prompt_version": "deadbeef",
                                      "seconds": 61.2, "status": "ok"},
                },
            },
        },
    }


def test_degraded_stage_list_is_the_five_shared_stages():
    # This must stay identical to the frontend's reportMapping helper.
    assert export_pdf.DEGRADED_STAGES == (
        "ocr", "qc_checks", "speech_music", "classification", "vision_events",
    )


def test_degraded_detection_matches_the_shared_frontend_cases():
    fixture = Path(__file__).resolve().parents[2] / "shared" / "degraded_cases.json"
    cases = json.loads(fixture.read_text(encoding="utf-8"))
    for case in cases:
        keys = export_pdf.degraded_stage_keys(case["report"])
        assert keys == case["expectedKeys"], case["name"]
        degraded = case["report"].get("status") == "degraded" or bool(keys)
        assert degraded == case["expectedDegraded"], case["name"]


def test_the_pdf_has_title_result_degraded_notice_and_issues():
    sections = export_pdf.build_pdf_sections(
        _sample_report(), filename="123e4567-e89b-12d3-a456-426614174000_blur heavy.mp4",
        created_at="2026-11-03T10:03:00+00:00", status="degraded",
    )

    assert [section["kind"] for section in sections] == ["title", "result", "degraded", "issues"]
    title, result, degraded, issues = sections
    assert title["label"] == "QUALITY REVIEW"
    assert title["title"] == "blur heavy.mp4"
    assert title["analysed"] == "Analysed 2026-11-03 15:33 (Sri Lanka time)"
    # RUN 5n / Step 2: an actionable must-fix outranks the review gap, so a
    # report with both reads "Needs fixes". The missing checks are still carried
    # by the separate degraded section asserted below.
    assert result == {"kind": "result", "label": "Needs fixes", "fix": 1, "check": 1}
    assert degraded["heading"] == "Some checks could not run"
    assert "on-screen text" in degraded["sentence"].lower()
    assert "music" in degraded["sentence"]
    assert "content type" in degraded["sentence"]
    assert "ocr" not in degraded["sentence"] and "speech_music" not in degraded["sentence"]
    assert issues["heading"] == "ISSUES (2)"
    assert issues["empty"] is False


def test_the_date_is_formatted_in_sri_lanka_time():
    assert export_pdf.format_report_date("2026-11-03T10:03:00+00:00") == "2026-11-03 15:33"
    assert export_pdf.format_report_date("2026-11-03 10:03:59") == "2026-11-03 15:33"
    assert export_pdf.format_report_date("2026-11-03T10:03:00Z") == "2026-11-03 15:33"
    assert export_pdf.format_report_date(None) == "unknown"
    assert export_pdf.format_report_date("not a date") == "unknown"


def test_each_issue_is_a_card_with_severity_category_time_title_and_one_sentence():
    issues = _sections_by_heading(_sample_report())["ISSUES (2)"]["issues"]

    assert issues[0]["severity"] == "FIX"
    assert issues[0]["category"] == "VISUAL"
    assert issues[0]["time"] == "00:12.4 - 00:14.0"
    assert issues[0]["title"] == "Missing CTA"
    assert issues[0]["description"] == "The video never asks the viewer to act."
    assert issues[1]["severity"] == "CHECK"
    assert issues[1]["category"] == "AUDIO"
    assert issues[1]["time"] == "Whole video"
    assert issues[1]["description"] == SINHALA_ONE
    assert "unknown" not in str(issues)
    assert "It also has no end card" not in str(issues)
    assert "Add a spoken CTA" not in str(issues)


def test_a_report_without_issues_has_the_sage_empty_card_and_a_passed_label():
    report = {"status": "completed", "artifacts": {"warnings": [], "findings": {"items": []}}}
    sections = _sections_by_heading(report, status="completed")

    assert sections["ISSUES (0)"]["empty"] is True
    assert sections["ISSUES (0)"]["issues"] == []
    assert sections["ISSUES (0)"]["heading"] == "ISSUES (0)"
    result = next(section for section in export_pdf.build_pdf_sections(report, status="completed") if section["kind"] == "result")
    # RUN 5n / Part 3: the clean verdict reads "Passed", matching the app.
    assert result["label"] == "Passed"


def test_a_strategic_entry_and_a_non_qc_finding_are_not_shown():
    report = {"status": "completed", "artifacts": {"warnings": [], "findings": {"items": [
        _qc_finding(severity="STRATEGIC", title="Try a trend"),
        {"title": "AI finding", "severity": "MUST_FIX", "description": "raw Gemini text"},
    ]}}}

    sections = _sections_by_heading(report, status="completed")

    assert sections["ISSUES (0)"]["issues"] == []
    assert sections["ISSUES (0)"]["empty"] is True


def test_the_degraded_notice_is_plain_words_without_raw_stage_codes():
    degraded = _sections_by_heading(_sample_report(), status="degraded")["Some checks could not run"]

    text = degraded["sentence"]
    assert degraded["kind"] == "degraded"
    assert "could not be checked" in text
    assert "incomplete" in text
    for raw in ("ocr", "speech_music", "classification", "warning_type", "audio_failure"):
        assert raw not in text


def test_a_completed_report_without_degraded_stages_has_no_notice():
    report = {"status": "completed", "artifacts": {"warnings": [], "findings": {"items": []}}}
    kinds = [s["kind"] for s in export_pdf.build_pdf_sections(report, status="completed")]
    assert "degraded" not in kinds


def test_no_transcript_events_quality_cta_run_details_or_cost_in_the_pdf():
    sections = export_pdf.build_pdf_sections(
        _sample_report(), status="degraded", cost_usd=0.0357, video_id=VIDEO_ID, job_id=JOB_ID
    )
    text = "\n".join(str(section) for section in sections)

    for gone in ("Transcript", "Video events", "Technical quality", "CTA verdict", "Run details", "Job cost"):
        assert gone not in text
    assert SINHALA_TWO not in text          # the transcript line
    assert "slow push" not in text          # the video event
    assert "0.02483" not in text            # the technical metric
    assert "unclear" not in text            # the CTA verdict
    assert "gemini-4-argon" not in text     # the run details
    assert "$0.0357" not in text            # the job cost
    assert VIDEO_ID not in text and JOB_ID not in text


def test_many_issues_sort_fix_first_then_check_then_time():
    items = []
    for index in range(6):
        items.append(_qc_finding(
            category="visual", severity="MUST_FIX",
            title=f"Fix {index}", timestamp_start=30.0 - index, timestamp_end=None,
        ))
    for index in range(6):
        items.append(_qc_finding(
            category="audio", severity="RECOMMENDED",
            title=f"Check {index}", timestamp_start=20.0 - index, timestamp_end=None,
        ))
    report = {"status": "completed", "artifacts": {"warnings": [], "findings": {"items": items}}}
    cards = next(section for section in export_pdf.build_pdf_sections(report, status="completed") if section["kind"] == "issues")["issues"]

    assert [card["severity"] for card in cards] == ["FIX"] * 6 + ["CHECK"] * 6
    assert [card["title"] for card in cards[:6]] == [f"Fix {i}" for i in range(5, -1, -1)]
    assert [card["title"] for card in cards[6:]] == [f"Check {i}" for i in range(5, -1, -1)]



def test_the_pdf_embeds_one_font_that_covers_sinhala(tmp_path):
    out_path = tmp_path / "sinhala.pdf"
    written = export_pdf.build_report_pdf(
        _sample_report(sinhala=True),
        out_path,
        filename="blur heavy.mp4",
        created_at="2026-11-03T10:03:00+00:00",
        status="degraded",
    )

    assert written == out_path
    data = out_path.read_bytes()
    assert data.startswith(b"%PDF-")
    assert len(data) > 2000
    # One embedded font for the whole document, and no fallback font at all.
    assert b"AbhayaLibre" in data
    assert b"FontFile2" in data
    assert b"NotoSans" not in data
    # The visual check of the Sinhala glyphs is the user's, not ours.


def test_a_report_without_sinhala_still_renders(tmp_path):
    out_path = tmp_path / "latin.pdf"
    export_pdf.build_report_pdf(_sample_report(sinhala=False), out_path, status="completed")
    assert out_path.read_bytes().startswith(b"%PDF-")


def test_a_missing_font_raises_instead_of_substituting_a_font(tmp_path):
    with patch.object(export_pdf, "FONT_DIR", tmp_path):
        with pytest.raises(export_pdf.PdfFontUnavailableError):
            export_pdf.build_report_pdf(_sample_report(), tmp_path / "x.pdf")


def test_the_cli_builds_a_pdf_for_an_existing_saved_report(tmp_path, monkeypatch):
    db = MagicMock()
    out_path = tmp_path / "cli.pdf"
    saved = {
        "id": "report-1",
        "job_id": JOB_ID,
        "video_id": VIDEO_ID,
        "status": "degraded",
        "created_at": "2026-11-03T10:03:00+00:00",
        "full_report_json": _sample_report(),
    }
    reports_table = MagicMock()
    reports_table.select.return_value.eq.return_value.order.return_value.limit.return_value \
        .execute.return_value.data = [saved]
    videos_table = MagicMock()
    videos_table.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = [
        {"filename": "blur heavy.mp4"}
    ]
    usage_table = MagicMock()
    usage_table.select.return_value.eq.return_value.execute.return_value.data = [
        {"estimated_cost_usd": 0.0357}
    ]
    db.table.side_effect = lambda name: {
        "reports": reports_table,
        "videos": videos_table,
        "usage_events": usage_table,
    }[name]
    monkeypatch.setattr("db.client.get_db", lambda: db)

    exit_code = export_pdf.main(["--video-id", VIDEO_ID, "--out", str(out_path)])

    assert exit_code == 0
    assert out_path.read_bytes().startswith(b"%PDF-")
    assert b"AbhayaLibre" in out_path.read_bytes()

