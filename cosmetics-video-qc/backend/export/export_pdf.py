"""
export/export_pdf.py

Trap fix: don't fight fpdf/reportlab/weasyprint for styled output.

Path 1 (styled): render HTML using design_tokens colors -> shell out to
                  wkhtmltopdf if it's installed on the machine.
Path 2 (fallback): plain-text PDF via fpdf — no filmstrip, no color, but
                    keeps every finding, severity label, and timestamp.

Returns (output_path, mode) where mode is "styled" or "plain" so the UI
can show the "styled PDF requires wkhtmltopdf" note when it falls back.
"""

import os
import shutil
import subprocess
import tempfile

from design_tokens.tokens import COLORS  # single source of truth, per design/06
from fpdf import FPDF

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
