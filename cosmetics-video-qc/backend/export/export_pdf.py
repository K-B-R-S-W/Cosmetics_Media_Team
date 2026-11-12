"""
export/export_pdf.py

Two generations of PDF export live here; the old one is kept for the legacy
Streamlit app and the new one renders the SAVED report.

Legacy (``export_pdf``):
Path 1 (styled): render HTML using design_tokens colors -> shell out to
                  wkhtmltopdf if it's installed on the machine.
Path 2 (fallback): plain-text PDF via fpdf — no filmstrip, no color, but
                    keeps every finding, severity label, and timestamp.
Returns (output_path, mode) where mode is "styled" or "plain".

P4.4 (``build_report_pdf`` / ``build_pdf_sections``) — ISSUES ONLY:
title, file name, date (YYYY-MM-DD HH:MM) and "Issues found (N)" with one line
per issue (severity label, time range when known, one-sentence description).
When there are none it says "No issues found." A short plain-words notice is
added only when the report is degraded. The transcript, video events, camera
movement, CTA verdict, technical quality, run details and job cost stay on the
Analyzer page and are NOT printed here.

Sinhala findings are quoted in the report, so the whole document is set in ONE
font that covers Latin and Sinhala (Abhaya Libre, OFL, under
``backend/assets/fonts``) with HarfBuzz text shaping on and no fallback font.

CLI: ``python -m export.export_pdf --video-id <id> --out <path>``
"""

import argparse
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any

from design_tokens.tokens import COLORS  # single source of truth, per design/06
from fpdf import FPDF
from preprocessor.issue_gate import approved_issues
from worker.subprocess_flags import no_window_creationflags

logger = logging.getLogger(__name__)

# P5 STEP 3: display labels only. must_fix shows as "FIX", recommended as
# "CHECK"; strategic is not shown at all. The stored severity values and the
# database are unchanged.
SEVERITY_LABELS = {
    "must_fix": "FIX",
    "recommended": "CHECK",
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
            creationflags=no_window_creationflags(),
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
# P4.4 — PDF of the saved report: ISSUES ONLY
# ------------------------------------------------------------------------------

FONT_DIR = Path(__file__).resolve().parent.parent / "assets" / "fonts"
# One font for the whole document: Abhaya Libre (OFL) covers Latin AND Sinhala,
# so no per-language fallback font is needed (the old two-font fallback put the
# Sinhala vowel signs in the wrong place).
PDF_FONT_FILE = "AbhayaLibre-Variable.ttf"
PDF_FONT_FAMILY = "AbhayaLibre"
PDF_CONTENT_TYPE = "application/pdf"


class PdfFontUnavailableError(RuntimeError):
    """The embedded Unicode font is missing, so Sinhala could not be rendered."""


def font_path() -> Path:
    """The single OFL font file. Raises instead of substituting a font without Sinhala."""
    font = FONT_DIR / PDF_FONT_FILE
    if not font.is_file():
        raise PdfFontUnavailableError(f"Unicode font missing under backend/assets/fonts: {font}")
    return font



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


def format_report_date(value: Any) -> str:
    """``2026-11-03T10:03:00+00:00`` -> ``2026-11-03 10:03`` (never a raw ISO string)."""
    if value is None:
        return "unknown"
    text = str(value).strip()
    if not text:
        return "unknown"
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return parsed.strftime("%Y-%m-%d %H:%M")
    except ValueError:
        pass
    match = re.match(r"(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})", text)
    if match:
        return f"{match.group(1)} {match.group(2)}"
    return "unknown"


def first_sentence(value: Any) -> str:
    """The description as one sentence (the PDF shows one sentence per issue)."""
    text = " ".join(str(value or "").split())
    if not text:
        return ""
    match = re.search(r"^(.+?[.!?])(\s|$)", text)
    if match:
        return match.group(1).strip()
    return text


def _finding_items(artifacts: dict[str, Any]) -> list[dict[str, Any]]:
    """P5 STEP 3: only gate-approved QC issues, and strategic is never shown."""
    items = approved_issues(artifacts)
    return [
        item for item in items
        if isinstance(item, dict) and str(item.get("severity") or "").upper() != "STRATEGIC"
    ]


def _severity_label(value: Any) -> str:
    raw = str(value or "RECOMMENDED").upper()
    return SEVERITY_LABELS.get(raw.lower(), raw)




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

    P4.4: the PDF is an ISSUES-ONLY sheet — title, file name, date and the
    findings. The transcript, video events, camera movement, CTA verdict,
    technical quality, run details and job cost all stay on the Analyzer page.
    ``cost_usd`` / ``video_id`` / ``job_id`` are still accepted so the worker and
    the CLI keep their call sites, but they are no longer printed.

    Pure: no fpdf and no I/O, so the tests can assert the content without a PDF
    parser. The renderer only lays these sections out.
    """
    report = report if isinstance(report, dict) else {}
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    report_status = str(status or report.get("status") or "unknown").lower()
    sections: list[dict[str, Any]] = []

    header = [
        f"File: {filename or 'unknown'}",
        f"Date: {format_report_date(created_at)}",
    ]
    sections.append({"kind": "title", "heading": "Cosmetics.lk Video QC Report", "lines": header})

    # A short plain-words notice, only when the report is degraded. No warning
    # type codes: those stay on the Analyzer page.
    if report_status == "degraded" or warning_types(artifacts):
        sections.append({
            "kind": "banner",
            "heading": "DEGRADED REPORT",
            "lines": ["Some checks did not finish, so this report may be incomplete."],
        })

    findings = _finding_items(artifacts)
    issue_lines: list[str] = []
    for finding in findings:
        label = _severity_label(finding.get("severity"))
        when = finding_timestamp_text(finding)
        when_text = "" if when == "unknown" else f"  {when}"
        description = first_sentence(finding.get("description")) or first_sentence(finding.get("title"))
        issue_lines.append(f"[{label}]{when_text}" + (f" — {description}" if description else ""))

    sections.append({
        "kind": "section",
        "heading": f"Issues found ({len(findings)})",
        # P5 STEP 3: the same sentence the Analyzer shows.
        "lines": issue_lines or ["No actionable QC issues detected."],
    })
    return sections


def _new_pdf() -> FPDF:
    """A4 PDF that embeds ONE font covering both Latin and Sinhala."""
    font = font_path()
    pdf = FPDF(format="A4")
    pdf.set_auto_page_break(auto=True, margin=15)
    pdf.set_margins(15, 15, 15)
    pdf.add_font(PDF_FONT_FAMILY, "", str(font))
    # Sinhala is a complex script: without HarfBuzz shaping the vowel signs and
    # the virama reordering are wrong, so shaping is mandatory. There is no
    # fallback font: Abhaya Libre draws every glyph in this document.
    pdf.set_text_shaping(True)
    pdf.add_page()
    pdf.set_font(PDF_FONT_FAMILY, size=10)
    return pdf


def render_pdf(sections: list[dict[str, Any]], out_path: str | Path) -> Path:
    """Lay the sections out and write the PDF. Returns the written path."""
    destination = Path(out_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    pdf = _new_pdf()
    for section in sections:
        heading = section.get("heading")
        if heading:
            pdf.set_font(PDF_FONT_FAMILY, size=16 if section.get("kind") == "title" else 12)
            pdf.multi_cell(0, 8 if section.get("kind") == "title" else 7, str(heading),
                           new_x="LMARGIN", new_y="NEXT")
        if section.get("kind") == "banner":
            pdf.set_fill_color(255, 243, 205)
            pdf.set_font(PDF_FONT_FAMILY, size=10)
            pdf.multi_cell(0, 6, "\n".join(str(line) for line in section.get("lines") or []),
                           fill=True, new_x="LMARGIN", new_y="NEXT")
        else:
            pdf.set_font(PDF_FONT_FAMILY, size=10)
            for line in section.get("lines") or []:
                pdf.multi_cell(0, 6, str(line), new_x="LMARGIN", new_y="NEXT")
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
            # A saved report file may carry its own date (the PDF prints YYYY-MM-DD HH:MM).
            "created_at": data.get("created_at") if isinstance(data, dict) else None,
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

