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


def _minimal_result_data(status="completed"):
    return {
        "status": status,
        "artifacts": {
            "warnings": [],
            "findings": {
                "items": [
                    {
                        "severity": "MUST_FIX",
                        "title": "Missing CTA",
                        "description": "No CTA",
                        "timestamp_start": 4.0,
                    },
                ]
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


def _sample_report(sinhala=True):
    transcript_text = "මේ නිෂ්පාදනය රු. 3990" if sinhala else "This product costs Rs. 3990"
    return {
        "status": "degraded",
        "artifacts": {
            "warnings": [
                {"agent": "audio", "stage": "qc_judge", "warning_type": "audio_failure", "message": "boom"},
                {"agent": "brand", "stage": "qc_judge", "warning_type": "brand_response_invalid_shape", "message": "x"},
                {"agent": "export", "stage": "pdf", "warning_type": "pdf_unavailable", "message": "y"},
            ],
            "findings": {
                "items": [
                    {
                        "severity": "MUST_FIX",
                        "title": "Missing CTA",
                        "description": "The video never asks the viewer to act.",
                        "recommendation": "Add a spoken CTA.",
                        "timestamp_start": 12.4,
                        "evidence": {"frame": "kf_0012", "segments": [{"id": "seg-3"}]},
                    },
                    {
                        "severity": "RECOMMENDED",
                        "title": "Logo hidden",
                        "description": "The logo is covered.",
                        "timestamp_start": None,
                        "evidence": {},
                    },
                ]
            },
            "cta_verdict": {
                "verdict": "unclear",
                "conflict": True,
                "confidence": "low",
                "sources": [
                    {"source": "narrative", "polarity": "present", "evidence_id": "kf_3"},
                    {"source": "audio", "polarity": "missing", "evidence_id": None},
                ],
            },
            "quality": {
                "metrics": [
                    {"id": "bitrate_bppf", "label": "Bitrate", "value": 0.02483, "unit": "bppf", "rating": "good"},
                    {"id": "shake", "label": "Shake", "value": None, "rating": None},
                ]
            },
            "events": {
                "video_events": [
                    {"start_s": 0.5, "end_s": 0.7, "event_type": "zoom_in", "description": "slow push"},
                ]
            },
            "audio": {"segments": [{"start": 4.0, "end": 8.0, "text": transcript_text}]},
            "audit": {
                "started_at": "2026-11-03T10:00:00+00:00",
                "finished_at": "2026-11-03T10:03:00+00:00",
                "git": "abc1234",
                "stages": {
                    "vision_events": {
                        "model": "gemini-4-argon",
                        "prompt_version": "deadbeef",
                        "seconds": 61.2,
                        "status": "ok",
                    }
                },
            },
        },
    }



def test_a_degraded_report_shows_the_banner_with_its_warning_types():
    sections = _sections_by_heading(_sample_report(), status="degraded", cost_usd=0.0357)

    banner = sections["DEGRADED REPORT"]
    assert banner["kind"] == "banner"
    text = "\n".join(banner["lines"])
    assert "incomplete" in text
    assert "audio_failure" in text
    assert "brand_response_invalid_shape" in text
    assert "pdf_unavailable" in text


def test_a_completed_report_without_warnings_has_no_banner():
    report = {"status": "completed", "artifacts": {"warnings": [], "findings": {"items": []}}}
    headings = [s["heading"] for s in export_pdf.build_pdf_sections(report, status="completed")]
    assert "DEGRADED REPORT" not in headings


def test_findings_show_severity_text_timestamp_or_unknown_and_evidence_ids():
    lines = _sections_by_heading(_sample_report())["Findings (2)"]["lines"]

    assert lines[0].startswith("[MUST FIX] Missing CTA")
    assert "00:12.4" in lines[0]
    assert "frame kf_0012" in lines[0]
    assert "segment seg-3" in lines[0]
    assert any("Fix: Add a spoken CTA." in line for line in lines)
    # A finding that cannot be grounded says "unknown" and invents no evidence id.
    assert any(line.startswith("[RECOMMENDED IMPROVEMENT] Logo hidden — unknown") for line in lines)
    assert any("no evidence id" in line for line in lines)


def test_cta_quality_run_details_and_cost_are_in_the_pdf():
    sections = _sections_by_heading(_sample_report(), status="degraded", cost_usd=0.0357)

    cta = "\n".join(sections["CTA verdict"]["lines"])
    assert "unclear" in cta and "conflict: yes" in cta and "confidence: low" in cta
    assert "narrative: present (evidence kf_3)" in cta

    quality = "\n".join(sections["Technical quality"]["lines"])
    assert "Bitrate: 0.02483 bppf (good)" in quality
    assert "Shake: not measured (measured)" in quality

    run = "\n".join(sections["Run details"]["lines"])
    assert "model=gemini-4-argon" in run
    assert "prompt_version=deadbeef" in run
    assert "61.2s" in run

    assert sections["Job cost"]["lines"] == ["Job cost: $0.0357"]
    # No cost recorded -> the PDF says so instead of inventing $0.00.
    assert _sections_by_heading(_sample_report())["Job cost"]["lines"] == ["Job cost: unknown"]


def test_video_events_are_capped_at_30_rows_and_transcript_at_40_segments():
    report = _sample_report()
    report["artifacts"]["events"]["video_events"] = [
        {"start_s": i, "end_s": i + 0.5, "event_type": "zoom_in", "description": f"event {i}"}
        for i in range(45)
    ]
    report["artifacts"]["audio"]["segments"] = [
        {"start": i, "end": i + 1, "text": f"segment {i}"} for i in range(60)
    ]
    sections = _sections_by_heading(report)

    event_lines = sections["Video events (45)"]["lines"]
    assert sum(1 for line in event_lines if line[2:3] == ":" and line[:2].isdigit()) == 30
    assert event_lines[-1] == "(showing the first 30 of 45 events)"

    transcript_lines = sections["Transcript (60 segments)"]["lines"]
    assert sum(1 for line in transcript_lines if line.startswith("[")) == 40
    assert transcript_lines[-1] == "(showing the first 40 of 60 segments)"



def test_a_sinhala_report_embeds_the_sinhala_font(tmp_path):
    out_path = tmp_path / "sinhala.pdf"
    written = export_pdf.build_report_pdf(
        _sample_report(sinhala=True),
        out_path,
        filename="blur heavy.mp4",
        created_at="2026-11-03T10:03:00+00:00",
        status="degraded",
        cost_usd=0.0357,
        video_id=VIDEO_ID,
        job_id=JOB_ID,
    )

    assert written == out_path
    data = out_path.read_bytes()
    assert data.startswith(b"%PDF-")
    assert len(data) > 2000
    # The Sinhala font is embedded. The visual check is the user's, not ours.
    assert b"NotoSansSinhala" in data
    assert b"NotoSans" in data


def test_a_report_without_sinhala_still_renders(tmp_path):
    out_path = tmp_path / "latin.pdf"
    export_pdf.build_report_pdf(_sample_report(sinhala=False), out_path, status="completed")
    assert out_path.read_bytes().startswith(b"%PDF-")


def test_a_missing_sinhala_font_raises_instead_of_substituting_a_font(tmp_path):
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
    db.table.side_effect = None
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
    assert b"NotoSansSinhala" in out_path.read_bytes()

