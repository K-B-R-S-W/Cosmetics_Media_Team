"""P4.3 — PDF export from the saved report (worker upload + content + fonts)."""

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
    return {section["heading"]: section for section in sections}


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
                "stages": {"vision_events": {"model": "gemini-4-argon", "prompt_version": "deadbeef",
                                             "seconds": 61.2, "status": "ok"}},
            },
        },
    }


def test_the_pdf_has_only_the_title_and_the_issues_section():
    sections = export_pdf.build_pdf_sections(
        _sample_report(), filename="blur heavy.mp4", created_at="2026-11-03T10:03:00+00:00", status="degraded"
    )

    headings = [section["heading"] for section in sections]
    assert headings == ["Cosmetics.lk Video QC Report", "DEGRADED REPORT", "Issues found (2)"]
    title = sections[0]
    assert title["kind"] == "title"
    assert title["lines"] == ["File: blur heavy.mp4", "Date: 2026-11-03 10:03"]


def test_the_date_is_formatted_as_yyyy_mm_dd_hh_mm():
    assert export_pdf.format_report_date("2026-11-03T10:03:00+00:00") == "2026-11-03 10:03"
    assert export_pdf.format_report_date("2026-11-03 10:03:59") == "2026-11-03 10:03"
    assert export_pdf.format_report_date("2026-11-03T10:03:00Z") == "2026-11-03 10:03"
    assert export_pdf.format_report_date(None) == "unknown"
    assert export_pdf.format_report_date("not a date") == "unknown"


def test_each_issue_is_a_severity_label_a_time_range_and_one_sentence():
    lines = _sections_by_heading(_sample_report())["Issues found (2)"]["lines"]

    # P5 STEP 3: must_fix shows as FIX, recommended as CHECK.
    assert lines[0] == "[FIX]  00:12.4 - 00:14.0 — The video never asks the viewer to act."
    # No timestamp -> no time range at all (never "unknown").
    assert lines[1] == f"[CHECK] — {SINHALA_ONE}"
    assert "unknown" not in "\n".join(lines)
    # Only one sentence per issue: the second sentence and the fix are gone.
    assert "It also has no end card" not in "\n".join(lines)
    assert "Add a spoken CTA" not in "\n".join(lines)


def test_a_report_without_issues_says_no_actionable_qc_issues_detected():
    report = {"status": "completed", "artifacts": {"warnings": [], "findings": {"items": []}}}
    sections = _sections_by_heading(report, status="completed")

    assert sections["Issues found (0)"]["lines"] == ["No actionable QC issues detected."]


def test_a_strategic_entry_and_a_non_qc_finding_are_not_shown():
    # P5 STEP 3: strategic is not shown; a finding that is not a measured QC check
    # never reaches the PDF (the issue gate drops it).
    report = {"status": "completed", "artifacts": {"warnings": [], "findings": {"items": [
        _qc_finding(severity="STRATEGIC", title="Try a trend"),
        {"title": "AI finding", "severity": "MUST_FIX", "description": "raw Gemini text"},
    ]}}}

    sections = _sections_by_heading(report, status="completed")

    assert sections["Issues found (0)"]["lines"] == ["No actionable QC issues detected."]


def test_the_degraded_notice_is_plain_words_without_warning_type_codes():
    banner = _sections_by_heading(_sample_report(), status="degraded")["DEGRADED REPORT"]

    text = "\n".join(banner["lines"])
    assert banner["kind"] == "banner"
    assert "incomplete" in text
    assert "audio_failure" not in text
    assert "brand_response_invalid_shape" not in text
    assert "Warning types" not in text


def test_a_completed_report_without_warnings_has_no_notice():
    report = {"status": "completed", "artifacts": {"warnings": [], "findings": {"items": []}}}
    headings = [s["heading"] for s in export_pdf.build_pdf_sections(report, status="completed")]
    assert "DEGRADED REPORT" not in headings


def test_no_transcript_events_quality_cta_run_details_or_cost_in_the_pdf():
    sections = export_pdf.build_pdf_sections(
        _sample_report(), status="degraded", cost_usd=0.0357, video_id=VIDEO_ID, job_id=JOB_ID
    )
    text = "\n".join("\n".join(section["lines"]) for section in sections)

    for gone in ("Transcript", "Video events", "Technical quality", "CTA verdict", "Run details", "Job cost"):
        assert gone not in text
    assert SINHALA_TWO not in text          # the transcript line
    assert "slow push" not in text          # the video event
    assert "0.02483" not in text            # the technical metric
    assert "unclear" not in text            # the CTA verdict
    assert "gemini-4-argon" not in text     # the run details
    assert "$0.0357" not in text            # the job cost
    assert VIDEO_ID not in text and JOB_ID not in text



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

