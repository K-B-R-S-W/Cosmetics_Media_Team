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
When there are none it says "Passed." A short plain-words notice is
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
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from design_tokens.tokens import COLORS, SWATCH  # single source of truth, per design/06
from export.brand import BRAND_NAME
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

SRI_LANKA_TZ = timezone(timedelta(hours=5, minutes=30))
DEGRADED_STAGES = ("ocr", "qc_checks", "speech_music", "classification", "vision_events")
STAGE_PLAIN_WORDS = {
    "ocr": "on-screen text",
    "qc_checks": "video checks",
    "speech_music": "music",
    "classification": "content type",
    "vision_events": "visual events",
}
ASSET_DIR = Path(__file__).resolve().parent.parent / "assets"
LOGO_PATH = ASSET_DIR / "logo.png"
_UUID_PREFIX = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_",
    re.IGNORECASE,
)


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
    pdf.multi_cell(0, 10, f"{BRAND_NAME} Video QC Report - {report['filename']}")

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

# RUN 7b: layout constants for the degraded banner. The body starts 9 mm below
# the box top (heading row), every wrapped line is 3.9 mm, and the box needs its
# own bottom padding so descenders never touch the border.
PDF_SECTION_GAP = 3.0
PDF_BANNER_TEXT_WIDTH = 166.0
PDF_BANNER_BODY_TOP = 9.0
PDF_BANNER_LINE_HEIGHT = 3.9
PDF_BANNER_BOTTOM_PAD = 3.0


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
    """Format a stored timestamp in Sri Lanka time (fixed UTC+05:30)."""
    if value is None:
        return "unknown"
    text = str(value).strip()
    if not text:
        return "unknown"
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return "unknown"
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(SRI_LANKA_TZ).strftime("%Y-%m-%d %H:%M")


def format_sri_lanka_now(now: datetime | None = None) -> str:
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    return current.astimezone(SRI_LANKA_TZ).strftime("%Y-%m-%d %H:%M")


def display_filename(value: Any) -> str:
    text = _UUID_PREFIX.sub("", str(value or "").strip())
    return text or "unknown"


def hex_rgb(value: str) -> tuple[int, int, int]:
    text = str(value or "").lstrip("#")
    if len(text) != 6:
        return (0, 0, 0)
    return tuple(int(text[index:index + 2], 16) for index in (0, 2, 4))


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


def _normalise_stage(value: Any) -> str:
    return re.sub(r"[\s-]+", "_", str(value or "").strip().lower())


def degraded_stage_keys(report: dict[str, Any]) -> list[str]:
    """The same five stages the Analyzer treats as review-invalidating.

    Reads ``artifacts.audit.stages`` (dict or list) and ``artifacts.warnings``
    (``agent``/``stage``/``warning_type``). Only stored report fields are used.
    """
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    audit = artifacts.get("audit") if isinstance(artifacts.get("audit"), dict) else {}
    stages = audit.get("stages")
    found: set[str] = set()
    bad = {"failed", "degraded", "error"}

    def add_stage(name: Any, state: Any) -> None:
        key = _normalise_stage(name)
        if key in DEGRADED_STAGES and state is not None and str(state).strip().lower() in bad:
            found.add(key)

    def add_warning(name: Any) -> None:
        key = _normalise_stage(name)
        if key in DEGRADED_STAGES:
            found.add(key)

    if isinstance(stages, dict):
        for name, entry in stages.items():
            state = entry.get("status") if isinstance(entry, dict) else entry
            add_stage(name, state)
    elif isinstance(stages, list):
        for entry in stages:
            if isinstance(entry, dict):
                add_stage(entry.get("stage") or entry.get("name"), entry.get("status"))
    warnings = artifacts.get("warnings")
    if isinstance(warnings, list):
        for warning in warnings:
            if not isinstance(warning, dict):
                continue
            # Same order as reportMapping.js: agent || stage || name.
            add_warning(warning.get("agent") or warning.get("stage") or warning.get("name"))
    ocr = artifacts.get("ocr")
    if isinstance(ocr, dict):
        ocr_status = str(ocr.get("status") or "").strip().lower()
        planned = int(ocr.get("frames_planned") or 0)
        read = int(ocr.get("frames_read") or 0)
        if ocr_status == "degraded" or (planned > 0 and read < planned):
            found.add("ocr")
    return [stage for stage in DEGRADED_STAGES if stage in found]


CHECK_LABELS = {
    "resolution": "Resolution",
    "aspect_ratio": "Aspect ratio",
    "duration_limit": "Platform duration limit",
    "hard_clipping": "Hard clipping",
    "silence": "Silence",
    "stutter": "Stutter",
    "black_frames": "Black frames",
    "freeze_frames": "Freeze frames",
    "loudness_range": "Loudness range",
    # RUN 5n / Step 3: sustained_soft is the VIDEO sharpness check (Laplacian
    # variance in preprocessor/video_quality.py), not an audio check.
    "sustained_soft": "Sustained soft focus",
    "true_peak_headroom": "True peak headroom",
    "watermark": "Watermark",
    "text_cutoff": "Text cut off at the edge",
    "safe_zone": "Safe zone",
    "logo": "Logo",
    "cta": "Call to action",
}


def unavailable_check_reasons(report: dict[str, Any]) -> list[dict[str, str]]:
    """Why each check that could not measure did not (RUN 5n / Step 3).

    The worker already stores the reason as a ``qc_check_unavailable`` warning
    with a ``check_id`` and a message ("sustained_soft could not run: the
    sharpness measurement has no value (...)"). Nothing showed it, so the reader
    saw a check name with no explanation. This pairs each unavailable check with
    its stored reason, in the stored order, without inventing one.
    """
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    checks = artifacts.get("checks")
    if not isinstance(checks, dict):
        findings = artifacts.get("findings")
        checks = findings.get("checks") if isinstance(findings, dict) else None
    if not isinstance(checks, dict):
        return []

    warnings = artifacts.get("warnings")
    reasons: dict[str, str] = {}
    if isinstance(warnings, list):
        for warning in warnings:
            if not isinstance(warning, dict):
                continue
            if str(warning.get("warning_type") or "") != "qc_check_unavailable":
                continue
            check_id = str(warning.get("check_id") or "")
            message = _plain_check_reason(warning.get("message"))
            if check_id and message and check_id not in reasons:
                reasons[check_id] = message

    rows: list[dict[str, str]] = []
    for check_id, state in checks.items():
        if str(state or "").strip().lower() != "unavailable":
            continue
        key = str(check_id)
        rows.append({
            "id": key,
            "label": CHECK_LABELS.get(key, key),
            "reason": reasons.get(key, ""),
        })
    return rows


def _plain_check_reason(message: Any) -> str:
    """Turn a stored warning message into the reason alone, in plain words."""
    text = str(message or "").strip()
    if not text:
        return ""
    # "<check_id> could not run: <reason>"
    text = re.sub(r"^[a-z0-9_]+\s+could not run:\s*", "", text, flags=re.IGNORECASE)
    return text.strip()


def unavailable_check_labels(report: dict[str, Any]) -> list[str]:
    """Readable names of the checks that could not measure (RUN 5 / Step 7)."""
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    checks = artifacts.get("checks")
    if not isinstance(checks, dict):
        findings = artifacts.get("findings")
        checks = findings.get("checks") if isinstance(findings, dict) else None
    if not isinstance(checks, dict):
        return []
    return [
        CHECK_LABELS.get(str(check_id), str(check_id))
        for check_id, state in checks.items()
        if str(state or "").strip().lower() == "unavailable"
    ]


def degraded_area_labels(keys: list[str]) -> list[str]:
    return [STAGE_PLAIN_WORDS[key] for key in keys if key in STAGE_PLAIN_WORDS]


def unavailable_check_count(report: dict[str, Any]) -> int | None:
    """How many checks could not measure (RUN 4 / Step 5).

    The worker writes ``artifacts.checks`` = {check_id: measured|unavailable|disabled}.
    Counting "unavailable" gives the SAME number the Analyzer shows, instead of the
    number of degraded stages (5 unavailable checks used to read as "2"). Returns
    None for an older report without the map, so the caller falls back.
    """
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    checks = artifacts.get("checks")
    if not isinstance(checks, dict):
        findings = artifacts.get("findings")
        checks = findings.get("checks") if isinstance(findings, dict) else None
    if not isinstance(checks, dict):
        return None
    count = sum(
        1 for state in checks.values()
        if str(state or "").strip().lower() == "unavailable"
    )
    return count if count > 0 else None


def _ocr_partial_reason(report: dict[str, Any]) -> str | None:
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), dict) else {}
    ocr = artifacts.get("ocr")
    if not isinstance(ocr, dict):
        return None
    status = str(ocr.get("status") or "").strip().lower()
    planned = int(ocr.get("frames_planned") or 0)
    read = int(ocr.get("frames_read") or 0)
    if (status == "degraded" or (planned > 0 and read < planned)) and read > 0 and planned > 0:
        return f"On-screen text checked on {read} of {planned} frames"
    return None


def degraded_sentence(
    keys: list[str],
    unavailable: int | None = None,
    ocr_reason: str | None = None,
) -> str:
    """One sentence for the degraded page, matching the Analyzer's wording."""
    if unavailable:
        base = (
            f"{unavailable} check{'s' if unavailable != 1 else ''} did not run, "
            "so this report may be incomplete."
        )
        return f"{base} {ocr_reason}." if ocr_reason else base
    if ocr_reason:
        other_areas = degraded_area_labels([k for k in keys if k != "ocr"])
        if not other_areas:
            return f"{ocr_reason}, so this report may be incomplete."
        if len(other_areas) == 1:
            joined = other_areas[0]
        else:
            joined = f"{', '.join(other_areas[:-1])} and {other_areas[-1]}"
        return f"{joined[0].upper()}{joined[1:]} could not be checked and {ocr_reason.lower()}, so this report may be incomplete."
    areas = degraded_area_labels(keys)
    if not areas:
        return "Some checks did not finish, so this report may be incomplete."
    if len(areas) == 1:
        joined = areas[0]
    else:
        joined = f"{', '.join(areas[:-1])} and {areas[-1]}"
    return f"{joined[0].upper()}{joined[1:]} could not be checked, so this report may be incomplete."


def result_label(fix_count: int, check_count: int, degraded: bool) -> str:
    """The one verdict line, with the approved precedence (RUN 5n / Step 2).

    Needs fixes > Incomplete review > Checks suggested > Passed.

    An actionable must-fix outranks a review gap: a job with one real defect AND
    one check that could not run is still "Needs fixes". The missing checks are
    reported by the separate "Some checks could not run" section, never by
    replacing the verdict. This matches frontend/src/lib/reportMapping.js
    deriveVerdict(), so the PDF and the app cannot disagree.

    RUN 5n / Part 3: the clean verdict reads "Passed" in both places; the stored
    reports.verdict value stays READY.
    """
    if fix_count > 0:
        return "Needs fixes"
    if degraded:
        return "Incomplete review"
    if check_count > 0:
        return "Checks suggested"
    return "Passed"


def _issue_category(finding: dict[str, Any]) -> str | None:
    category = str(finding.get("category") or "").strip().lower()
    if category == "audio":
        return "AUDIO"
    if category == "visual":
        return "VISUAL"
    return None


def _issue_card(finding: dict[str, Any]) -> dict[str, Any]:
    severity = _severity_label(finding.get("severity"))
    when = finding_timestamp_text(finding)
    description = first_sentence(finding.get("description")) or first_sentence(finding.get("title"))
    return {
        "severity": severity,
        "category": _issue_category(finding),
        "time": "Whole video" if when == "unknown" else when,
        "title": str(finding.get("title") or "").strip(),
        "description": description,
    }


def _issue_cards(findings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rank = {"FIX": 0, "CHECK": 1}
    cards = [_issue_card(finding) for finding in findings]
    cards.sort(key=lambda card: (rank.get(card["severity"], 2), _issue_sort_time_for_card(card)))
    return cards


def _issue_sort_time_for_card(card: dict[str, Any]) -> float:
    if card.get("time") == "Whole video":
        return float("inf")
    text = str(card.get("time") or "").split(" - ")[0]
    match = re.match(r"(\d+):(\d+(?:\.\d+)?)", text)
    if not match:
        return float("inf")
    return int(match.group(1)) * 60 + float(match.group(2))




RECHECK_LABELS = {
    "still_there": "STILL THERE", "new": "NEW", "please_check": "PLEASE CHECK", "fixed": "FIXED",
}


def _recheck_section(recheck: Any) -> dict[str, Any] | None:
    """What changed since the earlier version; None for an ordinary report."""
    if not isinstance(recheck, dict):
        return None
    base, version = recheck.get("base_version"), recheck.get("version")
    heading = f"CHANGES SINCE VERSION {base}" if base else "CHANGES SINCE THE EARLIER VERSION"
    if recheck.get("status") != "compared":
        return {
            "kind": "note",
            "heading": heading.capitalize(),
            "sentence": f"The comparison did not run: {recheck.get('reason') or 'unknown reason'}.",
        }

    def side(issue: Any, name: str, otherwise: str) -> dict[str, Any]:
        if not isinstance(issue, dict):
            return {"label": name, "title": "", "text": otherwise}
        card = _issue_card(issue)
        return {"label": f"{name} · {card['time']}", "title": card["title"], "text": card["description"]}

    items = [item for item in recheck.get("items") or [] if item.get("result") in RECHECK_LABELS]
    counts = {key: sum(1 for item in items if item["result"] == key) for key in RECHECK_LABELS}
    return {
        "kind": "recheck",
        "heading": heading,
        "sentence": (
            f"This is version {version}. Still there: {counts['still_there']} · "
            f"New: {counts['new']} · Please check: {counts['please_check']} · Fixed: {counts['fixed']}. "
            '"Please check" means not found this time, but not proven fixed.'
        ),
        "items": [
            {
                "result": item["result"],
                "before": side(
                    item.get("before"),
                    "Earlier version" if item.get("before_job_id") not in (None, recheck.get("base_job_id"))
                    else f"Version {base}",
                    f"Not in version {base}.",
                ),
                "after": side(item.get("after"), f"Version {version}", str(item.get("note") or "")),
            }
            for item in items
        ],
    }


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
    degraded_keys = degraded_stage_keys(report)
    # Step 7: unavailable CHECKS also make the review incomplete, even when no
    # stage is degraded (the 5-unavailable-checks case).
    unavailable_names = unavailable_check_labels(report)
    checks_map = artifacts.get("checks")
    if not isinstance(checks_map, dict):
        findings_block = artifacts.get("findings")
        checks_map = findings_block.get("checks") if isinstance(findings_block, dict) else None
    audit_block = artifacts.get("audit")
    audit_stages = audit_block.get("stages") if isinstance(audit_block, dict) else None
    warnings_list = artifacts.get("warnings")
    has_detail = (
        (isinstance(checks_map, dict) and bool(checks_map))
        or (isinstance(audit_stages, (dict, list)) and bool(audit_stages))
        or (isinstance(warnings_list, list) and bool(warnings_list))
    )
    degraded = (
        bool(degraded_keys)
        or bool(unavailable_names)
        or (report_status == "degraded" and not has_detail)
    )
    findings = _finding_items(artifacts)
    cards = _issue_cards(findings)
    fix_count = sum(1 for card in cards if card["severity"] == "FIX")
    check_count = sum(1 for card in cards if card["severity"] == "CHECK")

    sections: list[dict[str, Any]] = [{
        "kind": "title",
        "label": "QUALITY REVIEW",
        "title": display_filename(filename or report.get("filename")),
        "analysed": f"Analysed {format_report_date(created_at)} (Sri Lanka time)",
    }, {
        "kind": "result",
        "label": result_label(fix_count, check_count, degraded),
        "fix": fix_count,
        "check": check_count,
    }]

    if degraded:
        sections.append({
            "kind": "degraded",
            "heading": "Some checks could not run",
            "sentence": degraded_sentence(
                degraded_keys,
                unavailable_check_count(report),
                ocr_reason=_ocr_partial_reason(report),
            ),
            "areas": degraded_area_labels(degraded_keys),
            # RUN 5 / Step 7: name the checks, not just the count.
            "check_names": unavailable_names,
            # RUN 5n / Step 3: and say WHY, from the warning the worker stored.
            "check_reasons": unavailable_check_reasons(report),
        })

    ai_state = str(artifacts.get("qc_ai_findings") or "").strip().lower()
    if ai_state == "off":
        # Step 7: say plainly that the AI review finders were not run, so a reader
        # does not mistake "no AI findings" for "the AI found nothing".
        sections.append({
            "kind": "note",
            "heading": "AI review finders were off",
            "sentence": (
                "The AI review finders (visual, audio and brand) were not run for this "
                "report. Only deterministic checks produced issues."
            ),
        })

    ai_suggestions = artifacts.get("ai_suggestions")
    if isinstance(ai_suggestions, dict):
        ai_note = str(ai_suggestions.get("note") or "").strip()
        if ai_note:
            sections.append({
                "kind": "note",
                "heading": "AI review",
                "sentence": ai_note,
            })

    recheck = _recheck_section(artifacts.get("recheck"))
    if recheck:
        sections.append(recheck)

    sections.append({
        "kind": "issues",
        "heading": f"ISSUES ({len(cards)})",
        "issues": cards,
        "empty": not cards,
    })

    if isinstance(ai_suggestions, dict):
        suggestions = ai_suggestions.get("items")
        suggestions = suggestions if isinstance(suggestions, list) else []
        if suggestions:
            sections.append({
                "kind": "ai_suggestions",
                "heading": f"AI SUGGESTIONS ({len(suggestions)})",
                "sentence": (
                    "These are AI-written suggestions, not measured checks. They do not "
                    "change the verdict, the FIX/CHECK counts or the prediction lock."
                ),
                "items": suggestions,
            })
    return sections


class ReportPDF(FPDF):
    """A4 report page with the fixed header, rule and footer on every page."""

    def header(self) -> None:
        if LOGO_PATH.is_file():
            self.image(str(LOGO_PATH), x=15, y=11, w=13)
        self.set_y(13)
        self.set_font(PDF_FONT_FAMILY, size=8)
        self.set_text_color(*hex_rgb(COLORS["primary"]))
        # Shaping positions each Latin glyph separately, and pdftotext then reads
        # "V I D E O". The header is Latin only, so it needs no shaping.
        self.set_text_shaping(False)
        self.set_char_spacing(0)
        self.cell(0, 6, "VIDEO QC REPORT", align="R")
        self.set_text_shaping(True)
        self.set_draw_color(*hex_rgb(COLORS["bronze"]))
        self.set_line_width(0.5)
        self.line(15, 27, self.w - 15, 27)
        self.set_y(34)

    def footer(self) -> None:
        self.set_y(-20)
        self.set_font(PDF_FONT_FAMILY, size=8)
        self.set_text_color(*hex_rgb(COLORS["muted"]))
        self.set_text_shaping(False)
        self.cell(
            140,
            6,
            f"{BRAND_NAME} · Generated {format_sri_lanka_now()} (Sri Lanka time)",
            align="L",
        )
        self.cell(0, 6, f"Page {self.page_no()} of {{nb}}", align="R")
        self.set_text_shaping(True)


def _new_pdf(title: str | None = None) -> ReportPDF:
    """A4 PDF that embeds ONE font covering both Latin and Sinhala."""
    font = font_path()
    pdf = ReportPDF(format="A4")
    pdf.alias_nb_pages()
    pdf.set_margins(15, 15, 15)
    pdf.set_auto_page_break(auto=True, margin=24)
    # RUN 7: every card aligns its pill, timestamp, title and description on the
    # same text edge. fpdf's default 1 mm cell margin pushed text ~3 pt right of
    # the drawn pill, so the report sets it to zero.
    pdf.c_margin = 0
    pdf.add_font(PDF_FONT_FAMILY, "", str(font))
    # RUN 5l: register the BOLD style too. _draw_note() and the section headings ask
    # for style="B"; with only "" registered, FPDF raised
    #   FPDFException: undefined font: AbhayaLibre B
    # and the whole PDF failed, so a report containing a note (e.g. "AI review finders
    # were off") could not be generated at all.
    #
    # The same variable TTF is registered for "B": AbhayaLibre-Variable.ttf carries
    # weight as an axis, and its DEFAULT instance is the heavier face, so pointing "B"
    # at the same file renders the bold weight without shipping a second 500 KB font.
    pdf.add_font(PDF_FONT_FAMILY, "B", str(font))
    # Sinhala is a complex script: without HarfBuzz shaping the vowel signs and
    # the virama reordering are wrong, so shaping is mandatory. There is no
    # fallback font: Abhaya Libre draws every glyph in this document.
    pdf.set_text_shaping(True)
    pdf.set_title(f"Video QC Report - {display_filename(title)}")
    pdf.set_author(BRAND_NAME)
    pdf.set_creator(BRAND_NAME)
    pdf.add_page()
    pdf.set_y(36)
    return pdf


def _wrap(pdf: FPDF, text: str, width: float, size: float) -> list[str]:
    pdf.set_font(PDF_FONT_FAMILY, size=size)
    lines = pdf.multi_cell(width, size * 0.5, text or "", dry_run=True, output="LINES")
    return lines or [""]


def _ensure_space(pdf: ReportPDF, height: float) -> None:
    if pdf.get_y() + height > pdf.h - 24:
        pdf.add_page()


def _draw_title(pdf: ReportPDF, section: dict[str, Any]) -> None:
    pdf.set_font(PDF_FONT_FAMILY, size=7.5)
    pdf.set_text_color(*hex_rgb(COLORS["primary"]))
    pdf.set_char_spacing(1.4)
    pdf.cell(0, 5, str(section.get("label") or "QUALITY REVIEW"),
             new_x="LMARGIN", new_y="NEXT")
    pdf.set_char_spacing(0)
    pdf.set_font(PDF_FONT_FAMILY, size=20)
    pdf.set_text_color(*hex_rgb(COLORS["ink"]))
    pdf.multi_cell(0, 9.5, str(section.get("title") or "unknown"),
                   new_x="LMARGIN", new_y="NEXT")
    pdf.set_font(PDF_FONT_FAMILY, size=9)
    pdf.set_text_color(*hex_rgb(COLORS["muted"]))
    pdf.cell(0, 6, str(section.get("analysed") or "Analysed unknown (Sri Lanka time)"),
             new_x="LMARGIN", new_y="NEXT")
    pdf.ln(1)


def _result_colors(label: str, fix: int, check: int, degraded: bool) -> tuple[str, str]:
    """Colours follow the SAME precedence as result_label (RUN 5n / Step 2).

    The label is derived once, so the colour must not re-decide with its own
    ordering: a "Needs fixes" job that also has a missing check is red, not amber.
    """
    if label == "Needs fixes" or fix > 0:
        return SWATCH["must_fix"]["fill"], SWATCH["must_fix"]["ink"]
    if label == "Incomplete review" or degraded:
        return SWATCH["recommended"]["fill"], SWATCH["recommended"]["ink"]
    if label == "Checks suggested" or check > 0:
        return SWATCH["recommended"]["fill"], SWATCH["recommended"]["ink"]
    return SWATCH["pass"]["fill"], SWATCH["pass"]["ink"]


def _draw_result(pdf: ReportPDF, section: dict[str, Any]) -> None:
    height = 19.0
    _ensure_space(pdf, height)
    x, y, width = 15.0, pdf.get_y(), 180.0
    label = str(section.get("label") or "Passed")
    fix = int(section.get("fix") or 0)
    check = int(section.get("check") or 0)
    degraded = label == "Incomplete review"
    fill, ink = _result_colors(label, fix, check, degraded)
    pdf.set_fill_color(*hex_rgb(COLORS["surface_sunken"]))
    pdf.set_draw_color(*hex_rgb(COLORS["divider"]))
    pdf.rect(x, y, width, height, style="DF")
    pdf.set_fill_color(*hex_rgb(ink))
    pdf.rect(x, y, 2.5, height, style="F")
    pdf.set_xy(x + 8, y + 4)
    pdf.set_font(PDF_FONT_FAMILY, size=7)
    pdf.set_text_color(*hex_rgb(COLORS["muted"]))
    pdf.set_char_spacing(1.2)
    pdf.cell(0, 4, "OVERALL RESULT")
    pdf.set_char_spacing(0)
    pdf.set_xy(x + 8, y + 8)
    pdf.set_font(PDF_FONT_FAMILY, size=13.5)
    pdf.set_text_color(*hex_rgb(ink))
    pdf.cell(100, 7, label)

    # Two label-over-number columns, right-aligned to the box's right padding.
    # The CHECK number's right edge is therefore at (box right - 8), the same
    # distance as the box's left padding.
    check_width = 30.0
    fix_width = 22.0
    column_gap = 10.0
    right_edge = x + width - 8
    check_x = right_edge - check_width
    fix_x = check_x - column_gap - fix_width
    pdf.set_font(PDF_FONT_FAMILY, size=7)
    pdf.set_xy(fix_x, y + 4)
    pdf.set_text_color(*hex_rgb(SWATCH["must_fix"]["ink"]))
    pdf.cell(fix_width, 4, "FIX", align="R")
    pdf.set_xy(check_x, y + 4)
    pdf.set_text_color(*hex_rgb(SWATCH["recommended"]["ink"]))
    pdf.cell(check_width, 4, "CHECK", align="R")
    pdf.set_font(PDF_FONT_FAMILY, size=12.5)
    pdf.set_xy(fix_x, y + 8)
    pdf.set_text_color(*hex_rgb(SWATCH["must_fix"]["ink"]))
    pdf.cell(fix_width, 7, str(fix), align="R")
    pdf.set_xy(check_x, y + 8)
    pdf.set_text_color(*hex_rgb(SWATCH["recommended"]["ink"]))
    pdf.cell(check_width, 7, str(check), align="R")
    pdf.set_y(y + height + PDF_SECTION_GAP)


def _draw_degraded(pdf: ReportPDF, section: dict[str, Any]) -> None:
    sentence = str(section.get("sentence") or "Some checks did not finish, so this report may be incomplete.")
    names = section.get("check_names") or []
    if names:
        # Step 7: the reader must see WHICH checks did not run.
        sentence = f"{sentence} Not run: {', '.join(names)}."
    # RUN 5n / Step 3: and WHY, in the worker's own words. Only reasons that were
    # actually stored are printed; a check with no reason shows no sentence.
    for row in section.get("check_reasons") or []:
        reason = str((row or {}).get("reason") or "").strip()
        if not reason:
            continue
        label = str((row or {}).get("label") or (row or {}).get("id") or "A check")
        sentence = f"{sentence} {label}: {reason}."
    lines = _wrap(pdf, sentence, PDF_BANNER_TEXT_WIDTH, 8.5)
    # RUN 7b: the box is sized from the layout that is actually drawn. The old
    # formula reserved 4.5 mm for the heading but the body starts at 9 mm, so the
    # last line crossed the bottom border. Every line is drawn at its own y, so
    # the wrap and the drawn line count cannot diverge.
    height = (
        PDF_BANNER_BODY_TOP
        + len(lines) * PDF_BANNER_LINE_HEIGHT
        + PDF_BANNER_BOTTOM_PAD
    )
    _ensure_space(pdf, height)
    x, y, width = 15.0, pdf.get_y(), 180.0
    pdf.set_fill_color(*hex_rgb(SWATCH["recommended"]["fill"]))
    pdf.set_draw_color(*hex_rgb(SWATCH["recommended"]["ink"]))
    pdf.rect(x, y, width, height, style="DF")
    pdf.set_xy(x + 6, y + 4)
    pdf.set_font(PDF_FONT_FAMILY, size=9)
    pdf.set_text_color(*hex_rgb(SWATCH["recommended"]["ink"]))
    pdf.cell(0, 4, str(section.get("heading") or "Some checks could not run"))
    pdf.set_font(PDF_FONT_FAMILY, size=8.5)
    for index, line in enumerate(lines):
        pdf.set_xy(x + 6, y + PDF_BANNER_BODY_TOP + index * PDF_BANNER_LINE_HEIGHT)
        pdf.cell(PDF_BANNER_TEXT_WIDTH, PDF_BANNER_LINE_HEIGHT, line)
    pdf.set_y(y + height + PDF_SECTION_GAP)


def _draw_note(pdf: ReportPDF, section: dict[str, Any]) -> None:
    """One informational paragraph, with a small heading above it."""
    heading = str(section.get("heading") or "")
    sentence = str(section.get("sentence") or "")
    body_lines = _wrap(pdf, sentence, 174, 9) if sentence else []
    height = (5 if heading else 0) + len(body_lines) * 4.6 + 6
    _ensure_space(pdf, height)
    x, y = 15.0, pdf.get_y()
    if heading:
        pdf.set_xy(x, y)
        pdf.set_font(PDF_FONT_FAMILY, style="B", size=10)
        pdf.set_text_color(*hex_rgb(COLORS["primary"]))
        pdf.cell(0, 5, heading)
        y = pdf.get_y() + 5
    if body_lines:
        pdf.set_xy(x, y)
        pdf.set_font(PDF_FONT_FAMILY, size=9)
        pdf.set_text_color(*hex_rgb(COLORS["muted"]))
        pdf.multi_cell(174, 4.6, sentence)
    pdf.set_y(pdf.get_y() + 3)


PDF_CARD_X = 15.0
PDF_CARD_WIDTH = 180.0
PDF_CARD_PAD_X = 6.0
PDF_CARD_PAD_TOP = 2.5
PDF_CARD_PAD_BOTTOM = 2.5
PDF_CARD_GAP = 1.0
PDF_PILL_HEIGHT = 4.6
PDF_META_HEIGHT = 3.2
PDF_TITLE_HEIGHT = 4.2
PDF_DESC_HEIGHT = 3.6
PDF_CARD_TEXT_WIDTH = PDF_CARD_WIDTH - 2 * PDF_CARD_PAD_X


def _issue_card_layout(pdf: FPDF, card: dict[str, Any]) -> dict[str, Any]:
    title = str(card.get("title") or "")
    description = str(card.get("description") or "")
    title_lines = _wrap(pdf, title, PDF_CARD_TEXT_WIDTH, 9.5) if title else []
    description_lines = _wrap(pdf, description, PDF_CARD_TEXT_WIDTH, 8) if description else []
    height = (
        PDF_CARD_PAD_TOP
        + PDF_PILL_HEIGHT
        + 0.4
        + PDF_META_HEIGHT
        + 0.3
        + len(title_lines) * PDF_TITLE_HEIGHT
        + (0.3 + len(description_lines) * PDF_DESC_HEIGHT if description_lines else 0)
        + PDF_CARD_PAD_BOTTOM
    )
    return {
        "title_lines": title_lines,
        "description_lines": description_lines,
        "height": height,
    }


def _draw_issue_card(pdf: ReportPDF, card: dict[str, Any]) -> None:
    layout = _issue_card_layout(pdf, card)
    height = layout["height"]
    _ensure_space(pdf, height)
    x, y = PDF_CARD_X, pdf.get_y()
    pdf.set_fill_color(*hex_rgb(COLORS["surface_sunken"]))
    pdf.set_draw_color(*hex_rgb(COLORS["divider"]))
    pdf.rect(x, y, PDF_CARD_WIDTH, height, style="DF")

    # One left text edge for the pill, timestamp, title and description.
    content_x = x + PDF_CARD_PAD_X
    severity = str(card.get("severity") or "CHECK")
    swatch = SWATCH["must_fix"] if severity == "FIX" else SWATCH["recommended"]
    pill_y = y + PDF_CARD_PAD_TOP
    pdf.set_fill_color(*hex_rgb(swatch["fill"]))
    pdf.rect(content_x, pill_y, 18, PDF_PILL_HEIGHT, style="F")
    pdf.set_xy(content_x, pill_y)
    pdf.set_font(PDF_FONT_FAMILY, size=7)
    pdf.set_text_color(*hex_rgb(swatch["ink"]))
    pdf.cell(18, PDF_PILL_HEIGHT, severity, align="C")

    meta_y = pill_y + PDF_PILL_HEIGHT + 0.4
    meta = [str(card.get("category"))] if card.get("category") else []
    meta.append(str(card.get("time") or "Whole video"))
    pdf.set_xy(content_x, meta_y)
    pdf.set_font(PDF_FONT_FAMILY, size=7)
    pdf.set_text_color(*hex_rgb(COLORS["muted"]))
    pdf.cell(PDF_CARD_TEXT_WIDTH, PDF_META_HEIGHT, " · ".join(meta))

    text_y = meta_y + PDF_META_HEIGHT + 0.3
    if layout["title_lines"]:
        pdf.set_xy(content_x, text_y)
        pdf.set_font(PDF_FONT_FAMILY, size=9.5)
        pdf.set_text_color(*hex_rgb(COLORS["ink"]))
        pdf.multi_cell(PDF_CARD_TEXT_WIDTH, PDF_TITLE_HEIGHT, str(card.get("title") or ""))
        text_y += len(layout["title_lines"]) * PDF_TITLE_HEIGHT + 0.3
    if layout["description_lines"]:
        pdf.set_xy(content_x, text_y)
        pdf.set_font(PDF_FONT_FAMILY, size=8)
        pdf.set_text_color(*hex_rgb(COLORS["ink"]))
        pdf.multi_cell(PDF_CARD_TEXT_WIDTH, PDF_DESC_HEIGHT, str(card.get("description") or ""))
    pdf.set_y(y + height + PDF_CARD_GAP)


def _draw_issues(pdf: ReportPDF, section: dict[str, Any]) -> None:
    issues = section.get("issues") if isinstance(section.get("issues"), list) else []
    heading_height = 5.0
    first_height = (
        _issue_card_layout(pdf, issues[0])["height"]
        if issues and isinstance(issues[0], dict)
        else 16.0
    )
    # A heading never sits alone at the bottom of a page.
    _ensure_space(pdf, heading_height + 1.5 + first_height)
    pdf.set_font(PDF_FONT_FAMILY, size=9.5)
    pdf.set_text_color(*hex_rgb(COLORS["primary"]))
    pdf.set_char_spacing(1.2)
    pdf.cell(0, heading_height, str(section.get("heading") or "ISSUES (0)"),
             new_x="LMARGIN", new_y="NEXT")
    pdf.set_char_spacing(0)
    pdf.ln(1.5)

    if not issues:
        height = 14.0
        _ensure_space(pdf, height)
        x, y = PDF_CARD_X, pdf.get_y()
        pdf.set_fill_color(*hex_rgb(SWATCH["pass"]["fill"]))
        pdf.set_draw_color(*hex_rgb(SWATCH["pass"]["ink"]))
        pdf.rect(x, y, PDF_CARD_WIDTH, height, style="DF")
        pdf.set_xy(x + PDF_CARD_PAD_X, y + 4)
        pdf.set_font(PDF_FONT_FAMILY, size=9.5)
        pdf.set_text_color(*hex_rgb(SWATCH["pass"]["ink"]))
        pdf.cell(0, 5, "No actionable QC issues detected.")
        pdf.set_y(y + height + 3)
        return
    for card in issues:
        if isinstance(card, dict):
            _draw_issue_card(pdf, card)


PDF_SIDE_GAP = 4.0
PDF_SIDE_WIDTH = (PDF_CARD_TEXT_WIDTH - PDF_SIDE_GAP) / 2


def _recheck_card_height(pdf: FPDF, item: dict[str, Any]) -> float:
    def side_height(side: dict[str, Any]) -> float:
        title = _wrap(pdf, side["title"], PDF_SIDE_WIDTH, 9) if side["title"] else []
        text = _wrap(pdf, side["text"], PDF_SIDE_WIDTH, 8) if side["text"] else []
        return PDF_META_HEIGHT + 0.6 + len(title) * PDF_TITLE_HEIGHT + len(text) * PDF_DESC_HEIGHT

    sides = max(side_height(item["before"]), side_height(item["after"]))
    return PDF_CARD_PAD_TOP + PDF_PILL_HEIGHT + 1.2 + sides + PDF_CARD_PAD_BOTTOM


def _draw_recheck(pdf: ReportPDF, section: dict[str, Any]) -> None:
    """Earlier version on the left, this version on the right."""
    items = section["items"]
    sentence_lines = _wrap(pdf, section["sentence"], 174, 8)
    first = _recheck_card_height(pdf, items[0]) if items else 0
    _ensure_space(pdf, 8 + len(sentence_lines) * 3.8 + first)
    pdf.set_font(PDF_FONT_FAMILY, size=9.5)
    pdf.set_text_color(*hex_rgb(COLORS["primary"]))
    pdf.set_char_spacing(1.2)
    pdf.cell(0, 5, section["heading"], new_x="LMARGIN", new_y="NEXT")
    pdf.set_char_spacing(0)
    pdf.ln(1.0)
    pdf.set_font(PDF_FONT_FAMILY, size=8)
    pdf.set_text_color(*hex_rgb(COLORS["muted"]))
    pdf.multi_cell(174, 3.8, section["sentence"], new_x="LMARGIN", new_y="NEXT")
    pdf.ln(1.5)
    swatches = {"still_there": "must_fix", "fixed": "pass"}
    for item in items:
        height = _recheck_card_height(pdf, item)
        _ensure_space(pdf, height)
        x, y = PDF_CARD_X, pdf.get_y()
        pdf.set_fill_color(*hex_rgb(COLORS["surface_sunken"]))
        pdf.set_draw_color(*hex_rgb(COLORS["divider"]))
        pdf.rect(x, y, PDF_CARD_WIDTH, height, style="DF")
        swatch = SWATCH[swatches.get(item["result"], "recommended")]
        left = x + PDF_CARD_PAD_X
        pdf.set_fill_color(*hex_rgb(swatch["fill"]))
        pdf.rect(left, y + PDF_CARD_PAD_TOP, 26, PDF_PILL_HEIGHT, style="F")
        pdf.set_xy(left, y + PDF_CARD_PAD_TOP)
        pdf.set_font(PDF_FONT_FAMILY, size=7)
        pdf.set_text_color(*hex_rgb(swatch["ink"]))
        pdf.cell(26, PDF_PILL_HEIGHT, RECHECK_LABELS[item["result"]], align="C")
        for index, side in enumerate((item["before"], item["after"])):
            side_x = left + index * (PDF_SIDE_WIDTH + PDF_SIDE_GAP)
            pdf.set_xy(side_x, y + PDF_CARD_PAD_TOP + PDF_PILL_HEIGHT + 1.2)
            pdf.set_font(PDF_FONT_FAMILY, size=7)
            pdf.set_text_color(*hex_rgb(COLORS["muted"]))
            pdf.cell(PDF_SIDE_WIDTH, PDF_META_HEIGHT, side["label"], new_x="LEFT", new_y="NEXT")
            pdf.set_y(pdf.get_y() + 0.6)
            pdf.set_text_color(*hex_rgb(COLORS["ink"]))
            for text, size, line in (
                (side["title"], 9, PDF_TITLE_HEIGHT), (side["text"], 8, PDF_DESC_HEIGHT),
            ):
                if text:
                    pdf.set_x(side_x)
                    pdf.set_font(PDF_FONT_FAMILY, size=size)
                    pdf.multi_cell(PDF_SIDE_WIDTH, line, text, align="L", new_x="LEFT", new_y="NEXT")
        pdf.set_y(y + height + PDF_CARD_GAP)
    pdf.ln(2.0)


def ai_suggestion_agent_label(item: dict[str, Any]) -> str:
    """``visual`` for one reviewer, ``VISUAL + BRAND`` when duplicates merged."""
    agent = str(item.get("agent") or "ai")
    also = item.get("also_flagged_by")
    extra = [
        str(value) for value in also
        if value and str(value) != agent
    ] if isinstance(also, list) else []
    if not extra:
        return agent
    return " + ".join([agent, *extra]).upper()


def _ai_card_layout(pdf: FPDF, item: dict[str, Any]) -> dict[str, Any]:
    title_lines = _wrap(pdf, str(item.get("title") or ""), PDF_CARD_TEXT_WIDTH, 9.5)
    evidence_lines = _wrap(pdf, str(item.get("evidence") or ""), PDF_CARD_TEXT_WIDTH, 8)
    height = (
        2.8 + 3.2 + 0.35
        + len(title_lines) * 4.3
        + (0.35 + len(evidence_lines) * 3.5 if evidence_lines else 0)
        + 2.8
    )
    return {
        "title_lines": title_lines,
        "evidence_lines": evidence_lines,
        "height": height,
    }


def _draw_ai_suggestions(pdf: ReportPDF, section: dict[str, Any]) -> None:
    items = [item for item in (section.get("items") or []) if isinstance(item, dict)]
    sentence = str(section.get("sentence") or "")
    sentence_lines = _wrap(pdf, sentence, 174, 8) if sentence else []
    first_height = _ai_card_layout(pdf, items[0])["height"] if items else 0
    heading_height = 5.0
    _ensure_space(
        pdf,
        heading_height + 1.0 + len(sentence_lines) * 3.8 + (1.5 if sentence else 0) + first_height,
    )
    pdf.set_font(PDF_FONT_FAMILY, size=9.5)
    pdf.set_text_color(*hex_rgb(COLORS["primary"]))
    pdf.set_char_spacing(1.2)
    pdf.cell(0, heading_height, str(section.get("heading") or "AI SUGGESTIONS (0)"),
             new_x="LMARGIN", new_y="NEXT")
    pdf.set_char_spacing(0)
    pdf.ln(1.0)
    if sentence:
        pdf.set_font(PDF_FONT_FAMILY, size=8)
        pdf.set_text_color(*hex_rgb(COLORS["muted"]))
        pdf.multi_cell(174, 3.8, sentence)
        pdf.ln(1.5)
    for item in items:
        layout = _ai_card_layout(pdf, item)
        height = layout["height"]
        _ensure_space(pdf, height)
        x, y = PDF_CARD_X, pdf.get_y()
        pdf.set_fill_color(*hex_rgb(COLORS["surface_sunken"]))
        pdf.set_draw_color(*hex_rgb(COLORS["divider"]))
        pdf.rect(x, y, PDF_CARD_WIDTH, height, style="DF")
        content_x = x + PDF_CARD_PAD_X
        timestamp = format_seconds(item.get("timestamp_start_sec")) or "unknown"
        pdf.set_xy(content_x, y + 2.8)
        pdf.set_font(PDF_FONT_FAMILY, size=7)
        pdf.set_text_color(*hex_rgb(COLORS["muted"]))
        pdf.cell(PDF_CARD_TEXT_WIDTH, 3.2, f"{timestamp} · {ai_suggestion_agent_label(item)}")
        text_y = y + 2.8 + 3.2 + 0.35
        if layout["title_lines"]:
            pdf.set_xy(content_x, text_y)
            pdf.set_font(PDF_FONT_FAMILY, size=9.5)
            pdf.set_text_color(*hex_rgb(COLORS["ink"]))
            pdf.multi_cell(PDF_CARD_TEXT_WIDTH, 4.3, str(item.get("title") or ""))
            text_y += len(layout["title_lines"]) * 4.3 + 0.35
        if layout["evidence_lines"]:
            pdf.set_xy(content_x, text_y)
            pdf.set_font(PDF_FONT_FAMILY, size=8)
            pdf.set_text_color(*hex_rgb(COLORS["ink"]))
            pdf.multi_cell(PDF_CARD_TEXT_WIDTH, 3.5, str(item.get("evidence") or ""))
        pdf.set_y(y + height + PDF_CARD_GAP)


def render_pdf(sections: list[dict[str, Any]], out_path: str | Path) -> Path:
    """Lay the sections out and write the PDF. Returns the written path."""
    destination = Path(out_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    title = next(
        (str(section.get("title")) for section in sections if section.get("kind") == "title"),
        None,
    )
    pdf = _new_pdf(title)
    for section in sections:
        kind = section.get("kind")
        if kind == "title":
            _draw_title(pdf, section)
        elif kind == "result":
            _draw_result(pdf, section)
        elif kind == "degraded":
            _draw_degraded(pdf, section)
        elif kind == "note":
            # Step 7: a plain informational line (e.g. AI finders were off).
            _draw_note(pdf, section)
        elif kind == "recheck":
            _draw_recheck(pdf, section)
        elif kind == "issues":
            _draw_issues(pdf, section)
        elif kind == "ai_suggestions":
            _draw_ai_suggestions(pdf, section)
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

