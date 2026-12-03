"""export/competitor_report_pdf.py — the competitor progress PDF (P4.1 A2).

Rendered from the STORED report JSON (facts + verdict), never recomputed. Reuses the
app's own PDF stack: fpdf2 with the bundled OFL font and HarfBuzz shaping
(``export.export_pdf._new_pdf``) and the "Pigment Lab" design tokens, so no headless
browser and no system dependency is added.

Layout: cover block, one-page executive summary, ranking table, one compact card per
competitor with a small follower chart, the ads table, recommended actions, and a Data
limits / Method page. Ad-text excerpts print only when the text is Latin; Sinhala text
is shown as ``[Sinhala text]`` because the excerpt column is narrow.
"""

from __future__ import annotations

import logging
import re
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fpdf import FPDF

from design_tokens.tokens import COLORS
from export.export_pdf import PDF_FONT_FAMILY

logger = logging.getLogger("export.competitor_report_pdf")

PAGE_MARGIN = 15
LATIN_RE = re.compile(r"^[\x00-\x7F\u00A0-\u024F\u2000-\u206F]*$")
SINHALA_PLACEHOLDER = "[Sinhala text]"
PLATFORM_LABELS = {"meta": "Meta", "tiktok": "TikTok", "google": "Google"}


def _platforms(values) -> str:
    return ", ".join(PLATFORM_LABELS.get(str(value).lower(), str(value)) for value in (values or []))


def _hex(color: str) -> tuple[int, int, int]:
    value = color.lstrip("#")
    return tuple(int(value[index:index + 2], 16) for index in (0, 2, 4))


def latin_or_placeholder(text: str | None, limit: int = 180) -> str:
    """Latin excerpts print as-is; anything else prints a clear placeholder."""
    clean = (text or "").strip()
    if not clean:
        return "not available"
    if not LATIN_RE.match(clean):
        return SINHALA_PLACEHOLDER
    return clean[:limit] + ("…" if len(clean) > limit else "")


def _value(value: Any, suffix: str = "") -> str:
    if value is None:
        return "not available"
    return f"{value}{suffix}"


def _delta_text(change: dict | None) -> str:
    if not change:
        return "not available"
    absolute = change.get("absolute")
    percent = change.get("percent")
    if absolute is None:
        return "not available"
    sign = "+" if absolute >= 0 else ""
    if percent is None:
        return f"{sign}{absolute}"
    return f"{sign}{absolute} ({sign}{percent}%)"


class CompetitorReportPdf(FPDF):
    """A4 report with a consistent footer and page numbers."""

    def __init__(self):
        super().__init__(format="A4")
        self.set_auto_page_break(auto=True, margin=18)
        self.set_margins(PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN)

    def footer(self):
        self.set_y(-14)
        self.set_font(PDF_FONT_FAMILY, size=8)
        self.set_text_color(*_hex(COLORS["muted"]))
        self.cell(0, 6, "Cosmetics.lk competitor intelligence  ·  numbers computed by code",
                  align="L")
        self.cell(0, 6, f"Page {self.page_no()} of {{nb}}", align="R")


def _new_report_pdf() -> CompetitorReportPdf:
    """The shared font setup (one OFL font, HarfBuzz shaping) on our own subclass."""
    from export.export_pdf import font_path

    pdf = CompetitorReportPdf()
    pdf.add_font(PDF_FONT_FAMILY, "", str(font_path()))
    pdf.set_text_shaping(True)
    pdf.add_page()
    pdf.set_font(PDF_FONT_FAMILY, size=10)
    pdf.set_text_color(*_hex(COLORS["ink"]))
    return pdf


def _font_file() -> Path:
    from export.export_pdf import font_path

    return font_path()


def _format_sri_lanka_time(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return "not available"
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        sl = dt.astimezone(timezone(timedelta(hours=5, minutes=30)))
        return sl.strftime("%d %b %Y, %H:%M (Sri Lanka time)").lstrip("0")
    except ValueError:
        return text[:19]


def _summary_kpis(competitors: list[dict], ranking: dict) -> list[tuple[str, str, str]]:
    tracked = str(len(competitors))
    active_nums = [
        (c.get("ads") or {}).get("active")
        for c in competitors
        if isinstance((c.get("ads") or {}).get("active"), (int, float))
    ]
    active_val = str(int(sum(active_nums))) if active_nums else "not available"
    new_val = (
        str(sum(len((c.get("ads") or {}).get("new") or []) for c in competitors))
        if competitors
        else "not available"
    )
    best_pct = None
    best_brand = "needs two captures"
    for row in (ranking.get("rows") or []):
        pct = (row.get("values") or {}).get("followers_growth_pct")
        if isinstance(pct, (int, float)) and (best_pct is None or pct > best_pct):
            best_pct = pct
            best_brand = str(row.get("name") or "Competitor")
    if best_pct is None:
        for comp in competitors:
            for data in (comp.get("followers") or {}).values():
                pct = (data.get("change_previous") or {}).get("percent")
                if isinstance(pct, (int, float)) and (best_pct is None or pct > best_pct):
                    best_pct = pct
                    best_brand = str(comp.get("name") or "Competitor")
    growth_val = (
        f"{'+' if best_pct >= 0 else ''}{best_pct}%"
        if best_pct is not None
        else "not available"
    )
    return [
        ("COMPETITORS TRACKED", tracked, "in this report"),
        ("ACTIVE ADS TOTAL", active_val, "across tracked brands"),
        ("NEW ADS TOTAL", new_val, "since prior capture"),
        ("BEST FOLLOWER GROWTH", growth_val, best_brand[:22]),
    ]


def _ensure_space(pdf: FPDF, needed_mm: float) -> None:
    if pdf.get_y() + needed_mm > pdf.h - pdf.b_margin:
        pdf.add_page()


def _kpi_row(pdf: FPDF, items: list[tuple[str, str, str]]) -> None:
    _ensure_space(pdf, 24)
    total_w = pdf.w - pdf.l_margin - pdf.r_margin
    gap = 4.0
    card_w = (total_w - gap * (len(items) - 1)) / len(items)
    top = pdf.get_y()
    card_h = 20.0
    for idx, (label, value, sub) in enumerate(items):
        x = pdf.l_margin + idx * (card_w + gap)
        pdf.set_fill_color(*_hex(COLORS["surface_sunken"]))
        pdf.set_draw_color(*_hex(COLORS["bronze"]))
        pdf.rect(x, top, card_w, card_h, style="FD")
        pdf.set_xy(x + 2.5, top + 2.5)
        pdf.set_font(PDF_FONT_FAMILY, size=6.5)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(card_w - 5, 3.5, label[:24])
        pdf.set_xy(x + 2.5, top + 7.2)
        pdf.set_font(PDF_FONT_FAMILY, size=11)
        pdf.set_text_color(*_hex(COLORS["primary"]))
        pdf.cell(card_w - 5, 5.5, value[:16])
        pdf.set_xy(x + 2.5, top + 13.8)
        pdf.set_font(PDF_FONT_FAMILY, size=7)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(card_w - 5, 4, sub[:24])
    pdf.set_text_color(*_hex(COLORS["ink"]))
    pdf.set_xy(pdf.l_margin, top + card_h + 4)


def _heading(pdf: FPDF, text: str, *, size: int = 13) -> None:
    _ensure_space(pdf, 18)
    pdf.ln(3)
    pdf.set_font(PDF_FONT_FAMILY, size=size)
    pdf.set_text_color(*_hex(COLORS["primary"]))
    pdf.multi_cell(0, 7, text, new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(*_hex(COLORS["ink"]))


def _body(pdf: FPDF, text: str, *, size: int = 9) -> None:
    pdf.set_font(PDF_FONT_FAMILY, size=size)
    pdf.set_text_color(*_hex(COLORS["ink"]))
    pdf.multi_cell(0, 5, text, new_x="LMARGIN", new_y="NEXT")


def _muted(pdf: FPDF, text: str, *, size: int = 8) -> None:
    pdf.set_font(PDF_FONT_FAMILY, size=size)
    pdf.set_text_color(*_hex(COLORS["muted"]))
    pdf.multi_cell(0, 4.5, text, new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(*_hex(COLORS["ink"]))


def _table_header(pdf: FPDF, columns: list[tuple[str, int]]) -> None:
    pdf.set_font(PDF_FONT_FAMILY, size=8)
    pdf.set_fill_color(*_hex(COLORS["surface_sunken"]))
    for label, width in columns:
        pdf.cell(width, 6, label, border=0, fill=True)
    pdf.ln(6)


def _table_row(pdf: FPDF, cells: list[tuple[str, int]], *, fill: bool = False) -> None:
    pdf.set_font(PDF_FONT_FAMILY, size=8)
    if fill:
        pdf.set_fill_color(*_hex(COLORS["background"]))
    for text, width in cells:
        pdf.cell(width, 5.5, text, border=0, fill=fill)
    pdf.ln(5.5)


def _bar_chart(pdf: FPDF, values: list[float], labels: list[str], *, width: float = 70,
               height: float = 16) -> None:
    """A tiny bar chart (fpdf2 rects only, no extra dependency)."""
    if not values:
        _muted(pdf, "no follower history yet")
        return
    peak = max(values) or 1
    bar_width = width / max(len(values), 1)
    top = pdf.get_y()
    pdf.set_fill_color(*_hex(COLORS["bronze"]))
    for index, value in enumerate(values):
        bar_height = max(1.0, (value / peak) * height)
        pdf.rect(pdf.l_margin + index * bar_width, top + (height - bar_height),
                 max(1.0, bar_width - 1.5), bar_height, style="F")
    pdf.set_y(top + height + 1)
    _muted(pdf, " · ".join(labels[-6:]), size=7)



def build_competitor_report_pdf(report: dict, out_path: str | Path) -> Path:
    """Render one stored report. Returns the written path."""
    facts = report.get("facts_json") or report.get("facts") or {}
    verdict = report.get("verdict_json") or report.get("verdict") or {}
    competitors = facts.get("competitors") or []
    ranking = facts.get("ranking") or {}
    destination = Path(out_path)
    destination.parent.mkdir(parents=True, exist_ok=True)

    pdf = _new_report_pdf()
    pdf.set_title("Cosmetics.lk competitor intelligence")

    # Cover block with Pigment Lab accent bar and Sri Lanka generated timestamp.
    pdf.set_fill_color(*_hex(COLORS["bronze"]))
    pdf.rect(pdf.l_margin, pdf.get_y(), pdf.w - pdf.l_margin - pdf.r_margin, 2.2, style="F")
    pdf.ln(8)
    pdf.set_font(PDF_FONT_FAMILY, size=22)
    pdf.set_text_color(*_hex(COLORS["primary"]))
    pdf.multi_cell(0, 11, "Competitor Intelligence Report", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(*_hex(COLORS["ink"]))
    _muted(pdf, "Cosmetics.lk  ·  Ad Library & Profile Progress", size=10)
    pdf.ln(4)

    first = str(facts.get("first_captured_at") or "")[:10] or "not available"
    last = str(facts.get("latest_captured_at") or "")[:10] or "not available"
    generated = _format_sri_lanka_time(report.get("created_at") or report.get("createdAt"))
    _body(pdf, f"Period: {first} to {last}", size=10)
    _body(pdf, f"Generated: {generated}", size=10)
    _body(
        pdf,
        f"Captures compared: {facts.get('capture_count', 0)}   ·   Competitors tracked: {len(competitors)}",
        size=10,
    )
    if facts.get("history_state") == "baseline":
        pdf.ln(2)
        _body(pdf, "Baseline recorded; run the check again to see progress between two captures.")

    pdf.add_page()
    _heading(pdf, "Executive summary", size=15)
    _kpi_row(pdf, _summary_kpis(competitors, ranking))
    if verdict.get("overall_summary"):
        _muted(pdf, "Written by AI from the facts below. Every number in this report is computed by code.")
        _body(pdf, str(verdict["overall_summary"]), size=10)
    else:
        _muted(pdf, "AI summary unavailable - this report shows the code-computed facts only.")
        lines = []
        for row in competitors:
            ads = row.get("ads") or {}
            lines.append(f"{row.get('name')}: {ads.get('active', 0)} active ads, "
                         f"{len(ads.get('new') or [])} new, {len(ads.get('rotated_out') or [])} rotated out")
        _body(pdf, "\n".join(lines) or "No competitors in this report.")

    actions = verdict.get("recommended_actions") or []
    if actions:
        _heading(pdf, "Recommended actions")
        for action in actions:
            _body(pdf, f"• {action}")



    rows = sorted(
        [row for row in (ranking.get("rows") or []) if row.get("rank") is not None],
        key=lambda row: row["rank"],
    )
    if rows:
        pdf.add_page()
        _heading(pdf, "Overall ranking", size=15)
        columns = [("#", 14), ("Competitor", 52), ("Follower growth", 34), ("Active ads", 24),
                   ("New ads", 22), ("Avg days running", 34)]
        _table_header(pdf, columns)
        for index, row in enumerate(rows):
            _ensure_space(pdf, 7)
            values = row.get("values") or {}
            growth = values.get("followers_growth_pct")
            movement = row.get("movement_label")
            arrow = {"up": " up", "down": " dn", "same": "", "new": " new"}.get(movement, "")
            _table_row(pdf, [
                (f"{row.get('rank')}{arrow}", 14),
                (str(row.get("name"))[:32], 52),
                (_value(growth, "%") if growth is not None else "not available", 34),
                (_value(values.get("active_ads")), 24),
                (_value(values.get("new_ads")), 22),
                (_value(values.get("avg_days_running_active")), 34),
            ], fill=index % 2 == 1)
        _muted(pdf, "Rank is the average of the metric ranks that have data; a competitor without "
                    "data on a metric is excluded from that metric, never ranked last.")
        if ranking.get("unranked"):
            _muted(pdf, "Not ranked (no data yet): " + ", ".join(ranking["unranked"]))

    verdict_rows = {row.get("competitor_id"): row for row in (verdict.get("per_competitor") or [])}
    for competitor in competitors:
        pdf.add_page()
        _heading(pdf, str(competitor.get("name")), size=15)
        followers = competitor.get("followers") or {}
        if followers:
            for platform, data in followers.items():
                history = [entry.get("followers") for entry in data.get("history") or []]
                numeric = [value for value in history if isinstance(value, (int, float))]
                _body(pdf, f"{platform.capitalize()}: {_value(data.get('latest'))} followers "
                           f"(previous {_value(data.get('previous'))}, change "
                           f"{_delta_text(data.get('change_previous'))})")
                if numeric:
                    labels = [str(entry.get("captured_at") or "")[:10]
                              for entry in data.get("history") or []]
                    _bar_chart(pdf, numeric, labels)
        else:
            _muted(pdf, "Followers: not available for this competitor.")
        ads = competitor.get("ads") or {}
        longest = ads.get("longest_running") or {}
        _body(pdf, f"Active ads: {_value(ads.get('active'))}   ·   kept in the latest capture: "
                   f"{_value(ads.get('kept'))}   ·   new: {len(ads.get('new') or [])}   ·   "
                   f"rotated out: {len(ads.get('rotated_out') or [])}   ·   stopped: "
                   f"{len(ads.get('stopped') or [])}")
        _body(pdf, f"Longest-running active ad: {longest.get('days_running', 'not available')} days"
                   f"   ·   platforms: {_platforms(ads.get('platforms')) or 'not available'}"
                   f"   ·   variants: {_value(ads.get('variants'))}")
        entry = verdict_rows.get(competitor.get("competitor_id"))
        if entry:
            _heading(pdf, "Verdict", size=11)
            _body(pdf, str(entry.get("verdict")))
            if entry.get("strengths"):
                _body(pdf, "Strengths: " + "; ".join(entry["strengths"]))
            if entry.get("risks"):
                _body(pdf, "Risks: " + "; ".join(entry["risks"]))

        detail = ads.get("detail") or []
        if detail:
            _heading(pdf, "Ads", size=11)
            columns = [("Started", 24), ("Days", 14), ("Status", 18), ("Platforms", 36),
                       ("Ad text", 88)]
            _table_header(pdf, columns)
            for index, ad in enumerate(detail[:8]):
                _ensure_space(pdf, 7)
                _table_row(pdf, [
                    (str(ad.get("start_date") or "not available")[:12], 24),
                    (_value(ad.get("days_running")), 14),
                    ("active" if ad.get("is_active") is not False else "stopped", 18),
                    (_platforms(ad.get("platforms"))[:26] or "not available", 36),
                    (latin_or_placeholder(ad.get("text_excerpt"), 58), 88),
                ], fill=index % 2 == 1)
            if len(detail) > 8:
                _muted(pdf, f"... and {len(detail) - 8} more ads (see the in-app report).")



    pdf.add_page()
    _heading(pdf, "Data limits and method", size=15)
    limits = facts.get("data_limits") or {}
    _body(pdf, "Meta ad library: " + str(limits.get(
        "meta_ads_metrics",
        "likes, comments, shares, spend, reach and impressions are not available for Sri Lanka")))
    _body(pdf, "TikTok ads: " + str(limits.get(
        "tiktok_ads",
        "the TikTok ad library has no data for Sri Lanka, so TikTok ads are not covered")))
    _body(pdf, "Google ads: " + str(limits.get(
        "google_ads",
        "Ads Transparency Center; no spend or impressions are published for Sri Lanka")))
    _muted(pdf, "Method: every number comes from our own repeated captures. A capture stores one "
                "snapshot per ad and per platform; progress compares the latest capture with the "
                "previous one and with the first one. Missing values are shown as 'not available', "
                "never as zero. Ad ids are stable, so an ad keeps its identity between checks.")
    _muted(pdf, "Ad ranking uses days running, active status, platforms and variants only - no "
                "engagement metric is invented.")

    pdf.output(str(destination))
    return destination


COMPETITOR_REPORT_PDF_PREFIX = "competitor-reports"


def competitor_report_pdf_key(report_id: str) -> str:
    return f"{COMPETITOR_REPORT_PDF_PREFIX}/{str(report_id).strip()}.pdf"


def render_and_upload_competitor_report_pdf(db, report: dict) -> str | None:
    from storage import s3

    report_id = str(report.get("id") or "").strip()
    if not report_id or not s3.is_configured():
        return None
    key = competitor_report_pdf_key(report_id)
    with tempfile.TemporaryDirectory(prefix="competitor-report-pdf-") as tmp:
        out_path = Path(tmp) / f"{report_id}.pdf"
        build_competitor_report_pdf(report, out_path)
        s3.upload_file(out_path, key, content_type="application/pdf")
    db.table("competitor_reports").update({"pdf_key": key}).eq("id", report_id).execute()
    return key


def backfill_competitor_report_pdfs(
    db,
    *,
    limit: int | None = None,
    dry_run: bool = False,
) -> dict:
    from storage import s3

    rows = (
        db.table("competitor_reports")
        .select("*")
        .order("created_at", desc=True)
        .execute()
        .data
        or []
    )
    rendered = 0
    skipped = 0
    failed = 0
    missing = []
    for row in rows:
        if str(row.get("pdf_key") or "").strip():
            skipped += 1
        else:
            missing.append(row)

    targets = missing[:limit] if limit is not None and limit >= 0 else missing
    if dry_run:
        return {
            "dry_run": True,
            "would_render": len(targets),
            "rendered": 0,
            "skipped": skipped,
            "failed": 0,
        }
    if not s3.is_configured():
        raise RuntimeError("S3 storage is not configured")

    for row in targets:
        try:
            key = render_and_upload_competitor_report_pdf(db, row)
            if key:
                rendered += 1
            else:
                skipped += 1
        except Exception as exc:
            failed += 1
            logger.warning(
                "Backfill PDF failed for competitor report %s: %s: %s",
                row.get("id"),
                type(exc).__name__,
                exc,
            )
    return {
        "dry_run": False,
        "rendered": rendered,
        "skipped": skipped,
        "failed": failed,
    }


def main(argv: list[str] | None = None) -> int:
    import argparse
    import json

    parser = argparse.ArgumentParser(prog="python -m export.competitor_report_pdf")
    parser.add_argument("--report-id", help="single competitor_reports id to render")
    parser.add_argument("--out", help="output PDF path for --report-id")
    parser.add_argument("--backfill", action="store_true", help="render and upload missing PDFs to storage")
    parser.add_argument("--limit", type=int, default=None, help="max reports to render during --backfill")
    parser.add_argument("--dry-run", action="store_true", help="print counts only without rendering or uploading")
    args = parser.parse_args(argv)
    from db.client import get_db

    if args.backfill:
        summary = backfill_competitor_report_pdfs(get_db(), limit=args.limit, dry_run=args.dry_run)
        print(json.dumps(summary))
        return 0 if summary.get("failed", 0) == 0 else 1

    if not args.report_id or not args.out:
        parser.error("provide either --backfill or both --report-id and --out")

    rows = (
        get_db().table("competitor_reports").select("*").eq("id", args.report_id)
        .limit(1).execute().data or []
    )
    if not rows:
        print(json.dumps({"error": "report not found"}))
        return 1
    path = build_competitor_report_pdf(rows[0], args.out)
    print(json.dumps({"ok": True, "path": str(path), "bytes": path.stat().st_size}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

