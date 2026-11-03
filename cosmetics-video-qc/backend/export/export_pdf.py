"""
export/export_pdf.py

Two generations of PDF export live here; the old one is kept for the legacy
Streamlit app and the new one (P4.3) renders the SAVED report.

Legacy (``export_pdf``):
Path 1 (styled): render HTML using design_tokens colors -> shell out to
                  wkhtmltopdf if it's installed on the machine.
Path 2 (fallback): plain-text PDF via fpdf — no filmstrip, no color, but
                    keeps every finding, severity label, and timestamp.
Returns (output_path, mode) where mode is "styled" or "plain".

P4.3 (``build_report_pdf`` / ``build_pdf_sections``):
Renders the report row that the worker already saved (``reports`` row plus its
``full_report_json``) with fpdf2: header + status, a visible degraded banner,
findings, the CTA verdict, the technical-quality table, the video events, the
transcript, the run details and the job cost. Sinhala has to render, so the two
OFL Noto fonts under ``backend/assets/fonts`` are embedded, text shaping is on
(uharfbuzz) and the Sinhala font is registered as the fallback for the Latin
font — fpdf2 then picks the right font per language run.

CLI: ``python -m export.export_pdf --video-id <id> --out <path>``
"""

import argparse
import json
import logging
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from design_tokens.tokens import COLORS  # single source of truth, per design/06
from fpdf import FPDF

logger = logging.getLogger(__name__)

SEVERITY_LABELS = {
    "must_fix": "MUST FIX",
    "recommended": "RECOMMENDED IMPROVEMENT",
    "strategic": "STRATEGIC SUGGESTION",
}


def export_pdf(report: dict, out_path: str) -> tuple[str, str]:
    if shutil.which("wkhtmltopdf"):
        try:
            _export_styled(report, out_path)
            return out_path, "styled"
        except Exception:
            # if wkhtmltopdf is present but fails for any reason (missing
            # fonts, sandbox issues, etc.) don't let export fail silently —
            # drop to the plain version instead.
            pass

    _export_plain(report, out_path)
    return out_path, "plain"


def _export_styled(report: dict, out_path: str):
    html = _render_html(report)
    with tempfile.NamedTemporaryFile(suffix=".html", delete=False, mode="w") as tmp:
        tmp.write(html)
        tmp_path = tmp.name
    try:
        subprocess.run(
            ["wkhtmltopdf", "--quiet", "--enable-local-file-access", tmp_path, out_path],
            check=True,
            timeout=30,
        )
    finally:
        os.unlink(tmp_path)


def _render_html(report: dict) -> str:
    rows = "".join(_finding_row_html(f) for f in report["findings"])
    return f"""
    <html><head><meta charset="utf-8"><style>
      body {{ font-family: sans-serif; background: {COLORS['background']}; color: {COLORS['ink']}; padding: 32px; }}
      h1 {{ color: {COLORS['ink']}; }}
      .status {{ padding: 12px; border-radius: 8px; background: {COLORS['surface']};
                 border: 1px solid {COLORS['divider']}; margin-bottom: 16px; }}
      .finding {{ border-left: 4px solid; padding: 10px 14px; margin-bottom: 10px;
                  background: {COLORS['surface']}; }}
      .must_fix {{ border-color: {COLORS['severity_must_fix']}; }}
      .recommended {{ border-color: {COLORS['severity_recommended']}; }}
      .strategic {{ border-color: {COLORS['severity_strategic']}; }}
      .ts {{ font-family: monospace; color: {COLORS['muted']}; font-size: 12px; }}
    </style></head><body>
      <h1>{report['filename']}</h1>
      <div class="status">Overall: <b>{report['overall_status'].upper()}</b> —
        {report['counts']['must_fix']} must-fix ·
        {report['counts']['recommended']} recommended ·
        {report['counts']['strategic']} strategic</div>
      {rows}
    </body></html>
    """


def _finding_row_html(f: dict) -> str:
    ts = f" <span class='ts'>@ {f['timestamp_start_sec']:.1f}s</span>" if f.get("timestamp_start_sec") is not None else ""
    return f"""
    <div class="finding {f['severity']}">
      <b>{f['title']}</b>{ts}<br>{f['description']}
    </div>
    """


def _export_plain(report: dict, out_path: str):
    pdf = FPDF()
    pdf.add_page()
    pdf.set_font("Helvetica", "B", 16)
    pdf.multi_cell(0, 10, f"Cosmetics.lk Video QC Report - {report['filename']}")

    pdf.set_font("Helvetica", "B", 12)
    pdf.ln(2)
    counts = report["counts"]
    pdf.multi_cell(
        0, 8,
        f"OVERALL: {report['overall_status'].upper()}  "
        f"({counts['must_fix']} must-fix, {counts['recommended']} recommended, "
        f"{counts['strategic']} strategic)",
    )
    pdf.ln(4)

    pdf.set_font("Helvetica", size=11)
    for f in report["findings"]:
        label = SEVERITY_LABELS.get(f["severity"], f["severity"].upper())
        ts = f" @ {f['timestamp_start_sec']:.1f}s" if f.get("timestamp_start_sec") is not None else ""
        pdf.set_font("Helvetica", "B", 11)
        pdf.multi_cell(0, 7, f"[{label}] {f['title']}{ts}")
        pdf.set_font("Helvetica", size=10)
        pdf.multi_cell(0, 6, f['description'])
        pdf.ln(2)

    pdf.output(out_path)


# ------------------------------------------------------------------------------
# P4.3 — PDF for the saved report
# ------------------------------------------------------------------------------

FONT_DIR = Path(__file__).resolve().parent.parent / "assets" / "fonts"
LATIN_FONT_FILE = "NotoSans-Regular.ttf"
SINHALA_FONT_FILE = "NotoSansSinhala-Regular.ttf"
LATIN_FAMILY = "NotoSans"
SINHALA_FAMILY = "NotoSansSinhala"
MAX_EVENT_ROWS = 30
MAX_TRANSCRIPT_SEGMENTS = 40
PDF_CONTENT_TYPE = "application/pdf"


class PdfFontUnavailableError(RuntimeError):
    """The embedded Unicode fonts are missing, so Sinhala could not be rendered."""


def font_paths() -> tuple[Path, Path]:
    """The two OFL font files. Raises instead of substituting a font without Sinhala."""
    latin = FONT_DIR / LATIN_FONT_FILE
    sinhala = FONT_DIR / SINHALA_FONT_FILE
    missing = [str(path) for path in (latin, sinhala) if not path.is_file()]
    if missing:
        raise PdfFontUnavailableError(
            "Unicode font missing under backend/assets/fonts: " + ", ".join(missing)
        )
    return latin, sinhala


def report_pdf_key(video_id: str) -> str:
    """Object-storage key of a report PDF (one PDF per video)."""
    return f"reports/{video_id}.pdf"


def format_seconds(value: Any) -> str | None:
    """``12.4`` -> ``"00:12.4"``; anything unusable -> None (the caller says unknown)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value:  # NaN
        return None
    seconds = float(value)
    if seconds < 0:
        return None
    return f"{int(seconds // 60):02d}:{seconds % 60:04.1f}"


def finding_timestamp_text(finding: dict[str, Any]) -> str:
    """The finding timestamp, or the literal ``unknown`` when it cannot be grounded."""
    evidence = finding.get("evidence") if isinstance(finding.get("evidence"), dict) else {}
    if str(evidence.get("status") or "").lower() == "unknown":
        return "unknown"
    start = finding.get("timestamp_start", finding.get("timestamp_start_sec"))
    end = finding.get("timestamp_end", finding.get("timestamp_end_sec"))
    start_text = format_seconds(start)
    if start_text is None:
        return "unknown"
    end_text = format_seconds(end)
    if end_text is None or end_text == start_text:
        return start_text
    return f"{start_text} - {end_text}"


def evidence_ids_text(finding: dict[str, Any]) -> str:
    """Evidence frame / segment ids for one finding (A1 grounding, never invented)."""
    evidence = finding.get("evidence") if isinstance(finding.get("evidence"), dict) else {}
    parts: list[str] = []
    frame = evidence.get("frame") or evidence.get("frame_id")
    if isinstance(frame, dict):
        frame = frame.get("id") or frame.get("frame_id")
    if frame:
        parts.append(f"frame {frame}")
    segments = evidence.get("segments") or evidence.get("segment") or evidence.get("transcript_segments")
    if isinstance(segments, (str, int)):
        segments = [segments]
    if isinstance(segments, list) and segments:
        ids = []
        for segment in segments:
            if isinstance(segment, dict):
                value = segment.get("id") or segment.get("segment_id")
                if value:
                    ids.append(str(value))
            elif segment:
                ids.append(str(segment))
        if ids:
            parts.append("segment " + ", ".join(ids))
    return "; ".join(parts) if parts else "no evidence id"


def warning_types(artifacts: dict[str, Any]) -> list[str]:
    """Sorted unique warning types; a warning without a type falls back to ``<agent>_failure``."""
    warnings = artifacts.get("warnings")
    if not isinstance(warnings, list):
        return []
    types: set[str] = set()
    for warning in warnings:
        if not isinstance(warning, dict):
            continue
        value = str(warning.get("warning_type") or "").strip()
        if not value:
            agent = str(warning.get("agent") or warning.get("stage") or "stage").strip()
            value = f"{agent}_failure"
        types.add(value)
    return sorted(types)



def _finding_items(artifacts: dict[str, Any]) -> list[dict[str, Any]]:
    qc = artifacts.get("findings") if isinstance(artifacts.get("findings"), dict) else {}
    items = qc.get("items") or qc.get("findings") or []
    return [item for item in items if isinstance(item, dict)]


def _video_events(artifacts: dict[str, Any]) -> list[dict[str, Any]]:
    events = artifacts.get("events") if isinstance(artifacts.get("events"), dict) else {}
    rows = events.get("video_events")
    if rows is None:
        rows = artifacts.get("video_events")
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def _transcript_segments(artifacts: dict[str, Any]) -> list[dict[str, Any]]:
    audio = artifacts.get("audio") if isinstance(artifacts.get("audio"), dict) else {}
    rows = audio.get("segments")
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def _quality_metrics(artifacts: dict[str, Any]) -> list[dict[str, Any]]:
    quality = artifacts.get("quality") if isinstance(artifacts.get("quality"), dict) else {}
    rows = quality.get("metrics")
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def _severity_label(value: Any) -> str:
    raw = str(value or "RECOMMENDED").upper()
    return SEVERITY_LABELS.get(raw.lower(), raw)


def _format_cost(cost_usd: Any) -> str:
    if isinstance(cost_usd, bool) or not isinstance(cost_usd, (int, float)):
        return "Job cost: unknown"
    return f"Job cost: ${float(cost_usd):.4f}"


def _cta_lines(artifacts: dict[str, Any]) -> list[str]:
    verdict = artifacts.get("cta_verdict")
    if not isinstance(verdict, dict) or not verdict:
        return ["CTA verdict: not available."]
    confidence = verdict.get("confidence")
    confidence_text = "unknown" if confidence is None else str(confidence)
    lines = [
        f"CTA verdict: {str(verdict.get('verdict') or 'unclear')}"
        f" · conflict: {'yes' if verdict.get('conflict') else 'no'}"
        f" · confidence: {confidence_text}",
    ]
    sources = verdict.get("sources")
    if isinstance(sources, list):
        for source in sources:
            if not isinstance(source, dict):
                continue
            lines.append(
                f"- {source.get('source') or 'unknown'}: {source.get('polarity') or 'unclear'}"
                f" (evidence {source.get('evidence_id') or 'none'})"
            )
    return lines



def build_pdf_sections(
    report: dict[str, Any],
    *,
    filename: str | None = None,
    created_at: str | None = None,
    status: str | None = None,
    cost_usd: float | None = None,
    video_id: str | None = None,
    job_id: str | None = None,
) -> list[dict[str, Any]]:
    """Turn a saved report (``full_report_json``) into the PDF's sections.

    Pure: no fpdf and no I/O, so the tests can assert the content without a PDF
    parser. The renderer only lays these sections out.
    """
    report = report if isinstance(report, dict) else {}
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    report_status = str(status or report.get("status") or "unknown").lower()
    sections: list[dict[str, Any]] = []

    header = [
        f"File: {filename or 'unknown'}",
        f"Date: {created_at or 'unknown'}",
        f"Status: {report_status}",
    ]
    if video_id:
        header.append(f"Video ID: {video_id}")
    if job_id:
        header.append(f"Job ID: {job_id}")
    findings = _finding_items(artifacts)
    counts = {"MUST_FIX": 0, "RECOMMENDED": 0, "STRATEGIC": 0}
    for finding in findings:
        severity = str(finding.get("severity") or "").upper()
        if severity in counts:
            counts[severity] += 1
    header.append(
        f"Findings: {len(findings)} ({counts['MUST_FIX']} must-fix,"
        f" {counts['RECOMMENDED']} recommended, {counts['STRATEGIC']} strategic)"
    )
    sections.append({"kind": "title", "heading": "Cosmetics.lk Video QC Report", "lines": header})

    types = warning_types(artifacts)
    if report_status == "degraded" or types:
        detail = ", ".join(types) if types else "no warning type recorded"
        sections.append({
            "kind": "banner",
            "heading": "DEGRADED REPORT",
            "lines": [
                "Some stages did not run to completion, so parts of this report may be"
                " incomplete or missing.",
                f"Warning types: {detail}",
            ],
        })

    finding_lines: list[str] = []
    for finding in findings:
        finding_lines.append(
            f"[{_severity_label(finding.get('severity'))}] {finding.get('title') or 'Finding'}"
            f" — {finding_timestamp_text(finding)}"
            f" — evidence: {evidence_ids_text(finding)}"
        )
        if finding.get("description"):
            finding_lines.append(f"    {finding['description']}")
        if finding.get("recommendation"):
            finding_lines.append(f"    Fix: {finding['recommendation']}")
    sections.append({
        "kind": "section",
        "heading": f"Findings ({len(findings)})",
        "lines": finding_lines or ["No findings were recorded for this report."],
    })

    sections.append({"kind": "section", "heading": "CTA verdict", "lines": _cta_lines(artifacts)})

    quality_lines: list[str] = []
    for metric in _quality_metrics(artifacts):
        value = metric.get("value")
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            unit = f" {metric['unit']}" if metric.get("unit") else ""
            value_text = f"{float(value):g}{unit}"
        else:
            value_text = "not measured"
        rating = metric.get("rating") or "measured"
        label = metric.get("label") or metric.get("id") or "Metric"
        quality_lines.append(f"{label}: {value_text} ({rating})")
    sections.append({
        "kind": "section",
        "heading": "Technical quality",
        "lines": quality_lines or ["Technical quality was not measured for this report."],
    })


    events = _video_events(artifacts)
    event_lines: list[str] = []
    for event in events[:MAX_EVENT_ROWS]:
        when = format_seconds(event.get("start_s", event.get("start_sec"))) or "unknown"
        end_text = format_seconds(event.get("end_s", event.get("end_sec")))
        if end_text and end_text != when:
            when = f"{when} - {end_text}"
        kind = str(event.get("event_type") or event.get("type") or event.get("category") or "event")
        description = str(event.get("description") or "")
        event_lines.append(f"{when}  {kind.replace('_', ' ')}  {description}".rstrip())
    if len(events) > MAX_EVENT_ROWS:
        event_lines.append(f"(showing the first {MAX_EVENT_ROWS} of {len(events)} events)")
    sections.append({
        "kind": "section",
        "heading": f"Video events ({len(events)})",
        "lines": event_lines or ["No video events were recorded."],
    })

    segments = _transcript_segments(artifacts)
    transcript_lines: list[str] = []
    for segment in segments[:MAX_TRANSCRIPT_SEGMENTS]:
        start_text = format_seconds(segment.get("start")) or "unknown"
        end_text = format_seconds(segment.get("end")) or "unknown"
        transcript_lines.append(f"[{start_text} - {end_text}] {segment.get('text') or ''}".rstrip())
    if len(segments) > MAX_TRANSCRIPT_SEGMENTS:
        transcript_lines.append(
            f"(showing the first {MAX_TRANSCRIPT_SEGMENTS} of {len(segments)} segments)"
        )
    sections.append({
        "kind": "section",
        "heading": f"Transcript ({len(segments)} segments)",
        "lines": transcript_lines or ["No transcript was recorded."],
    })

    audit = artifacts.get("audit") if isinstance(artifacts.get("audit"), dict) else {}
    stages = audit.get("stages") if isinstance(audit.get("stages"), dict) else {}
    run_lines = [
        f"Started: {audit.get('started_at') or 'unknown'}",
        f"Finished: {audit.get('finished_at') or 'unknown'}",
        f"Git: {audit.get('git') or 'unavailable'}",
    ]
    for stage, row in stages.items():
        if not isinstance(row, dict):
            continue
        seconds = row.get("seconds")
        seconds_text = f"{float(seconds):.1f}s" if isinstance(seconds, (int, float)) else "unknown"
        run_lines.append(
            f"{stage}: model={row.get('model') or 'unknown'}"
            f" · prompt_version={row.get('prompt_version') or 'unknown'}"
            f" · {seconds_text} · {row.get('status') or 'unknown'}"
        )
    if len(run_lines) == 3:
        run_lines.append("No per-stage run details were recorded for this report.")
    sections.append({"kind": "section", "heading": "Run details", "lines": run_lines})

    sections.append({"kind": "section", "heading": "Job cost", "lines": [_format_cost(cost_usd)]})
    return sections


def _new_pdf() -> FPDF:
    """A4 PDF with the embedded Latin font and Sinhala as the fallback font."""
    latin, sinhala = font_paths()
    pdf = FPDF(format="A4")
    pdf.set_auto_page_break(auto=True, margin=15)
    pdf.set_margins(15, 15, 15)
    pdf.add_font(LATIN_FAMILY, "", str(latin))
    pdf.add_font(SINHALA_FAMILY, "", str(sinhala))
    # Sinhala is a complex script: without HarfBuzz shaping the vowels and the
    # virama reordering are wrong, so shaping is mandatory here.
    pdf.set_text_shaping(True)
    pdf.add_page()
    pdf.set_font(LATIN_FAMILY, size=10)
    # One fallback per language run: Latin stays on NotoSans, Sinhala glyphs are
    # taken from NotoSansSinhala inside the same line.
    pdf.set_fallback_fonts([SINHALA_FAMILY])
    return pdf


def render_pdf(sections: list[dict[str, Any]], out_path: str | Path) -> Path:
    """Lay the sections out and write the PDF. Returns the written path."""
    destination = Path(out_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    pdf = _new_pdf()
    for section in sections:
        heading = section.get("heading")
        if heading:
            pdf.set_font(LATIN_FAMILY, size=15 if section.get("kind") == "title" else 12)
            pdf.multi_cell(0, 7, str(heading), new_x="LMARGIN", new_y="NEXT")
        if section.get("kind") == "banner":
            pdf.set_fill_color(255, 243, 205)
            pdf.set_font(LATIN_FAMILY, size=10)
            pdf.multi_cell(0, 6, "\n".join(str(line) for line in section.get("lines") or []),
                           fill=True, new_x="LMARGIN", new_y="NEXT")
        else:
            pdf.set_font(LATIN_FAMILY, size=10)
            for line in section.get("lines") or []:
                pdf.multi_cell(0, 5.5, str(line), new_x="LMARGIN", new_y="NEXT")
        pdf.ln(4)
    pdf.output(str(destination))
    return destination


def build_report_pdf(
    report: dict[str, Any],
    out_path: str | Path,
    *,
    filename: str | None = None,
    created_at: str | None = None,
    status: str | None = None,
    cost_usd: float | None = None,
    video_id: str | None = None,
    job_id: str | None = None,
) -> Path:
    """Render one saved report to ``out_path``. Raises if the fonts are missing."""
    sections = build_pdf_sections(
        report,
        filename=filename,
        created_at=created_at,
        status=status,
        cost_usd=cost_usd,
        video_id=video_id,
        job_id=job_id,
    )
    return render_pdf(sections, out_path)



def job_cost_usd(job_id: str, db: Any = None) -> float | None:
    """Sum of ``usage_events.estimated_cost_usd`` for one job (None when unknown)."""
    if not job_id:
        return None
    try:
        if db is None:
            from db.client import get_db

            db = get_db()
        rows = (
            db.table("usage_events")
            .select("estimated_cost_usd")
            .eq("job_id", job_id)
            .execute()
            .data
            or []
        )
    except Exception as exc:  # the cost line is informative, never fatal
        logger.debug("usage_events lookup skipped: %s", type(exc).__name__)
        return None
    if not rows:
        return None
    return round(sum(float(row.get("estimated_cost_usd") or 0.0) for row in rows), 6)


def load_saved_report(video_id: str, db: Any = None) -> dict[str, Any]:
    """The newest saved report for a video, shaped for :func:`build_report_pdf`."""
    if db is None:
        from db.client import get_db

        db = get_db()
    rows = (
        db.table("reports")
        .select("id, job_id, video_id, status, created_at, full_report_json")
        .eq("video_id", video_id)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not rows:
        raise LookupError(f"No saved report for video {video_id}")
    row = rows[0]
    video = (
        db.table("videos").select("filename").eq("id", video_id).limit(1).execute().data or []
    )
    return {
        "report": row.get("full_report_json") or {},
        "filename": (video[0] or {}).get("filename") if video else None,
        "created_at": row.get("created_at"),
        "status": row.get("status"),
        "cost_usd": job_cost_usd(row.get("job_id"), db),
        "video_id": video_id,
        "job_id": row.get("job_id"),
    }


def main(argv: list[str] | None = None) -> int:
    """``python -m export.export_pdf --video-id <id> --out <path>``

    ``--report-json`` renders an already saved report file (an old report whose row is
    gone, or a harness run), which is what the Sinhala check uses.
    """
    parser = argparse.ArgumentParser(
        prog="python -m export.export_pdf",
        description="Render the saved report of one video to a PDF file.",
    )
    parser.add_argument("--video-id", help="videos.id of the analysed video")
    parser.add_argument("--report-json", help="path of a saved report JSON (full_report_json shape)")
    parser.add_argument("--out", required=True, help="path of the PDF to write")
    parser.add_argument("--filename", help="file name shown on the PDF (defaults to the stored one)")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    if not args.video_id and not args.report_json:
        parser.error("one of --video-id or --report-json is required")

    if args.report_json:
        source = Path(args.report_json)
        data = json.loads(source.read_text(encoding="utf-8"))
        report = data.get("report") if isinstance(data.get("report"), dict) else data
        saved = {
            "filename": args.filename or source.stem,
            "created_at": None,
            "status": (report or {}).get("status") if isinstance(report, dict) else None,
            "cost_usd": None,
            "video_id": None,
            "job_id": None,
        }
    else:
        try:
            saved = load_saved_report(args.video_id)
        except LookupError as exc:
            print(f"error: {exc}")
            return 2
        report = saved.pop("report")
        if args.filename:
            saved["filename"] = args.filename

    path = build_report_pdf(report, args.out, **saved)
    print(f"PDF written: {path} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

