"""export/competitor_report_pdf.py — the competitor progress PDF.

Rendered strictly from the STORED report JSON (facts_json + verdict_json), never
recomputed. Uses fpdf2 with the single bundled OFL font (Abhaya Libre) and
HarfBuzz text shaping so Latin and Sinhala render cleanly with no extra dependency.
"""

from __future__ import annotations

import logging
import re
import tempfile
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from design_tokens.tokens import COLORS
from export.brand import BRAND_NAME
from export.export_pdf import LOGO_PATH, PDF_FONT_FAMILY
from fpdf import FPDF

logger = logging.getLogger("export.competitor_report_pdf")

PAGE_MARGIN = 16.0
HEADER_TOP_MARGIN = 22.0
BOTTOM_MARGIN = 18.0
SRI_LANKA_TZ = timezone(timedelta(hours=5, minutes=30))

STATUS_GREEN = "#2E6F4E"
STATUS_GREEN_BG = "#E6F2EC"
STATUS_RED = "#B23A2E"
STATUS_RED_BG = "#F9E6E4"
STATUS_AMBER = "#A16207"
STATUS_AMBER_BG = "#FEF3C7"
STATUS_NEUTRAL = "#6B7280"
STATUS_NEUTRAL_BG = "#EFECE9"

LATIN_RE = re.compile(r"^[\x00-\x7F\u00A0-\u024F\u2000-\u206F]*$")
SINHALA_PLACEHOLDER = "[Sinhala text]"

PLATFORM_LABELS = {
    "meta": "Meta",
    "facebook": "Facebook",
    "instagram": "Instagram",
    "tiktok": "TikTok",
    "youtube": "YouTube",
    "google": "Google",
    "audience_network": "Audience Network",
    "whatsapp": "WhatsApp",
    "messenger": "Messenger",
    "threads": "Threads",
}

COMPETITOR_REPORT_PDF_PREFIX = "competitor-reports"


def _hex(color: str) -> tuple[int, int, int]:
    value = color.lstrip("#")
    return tuple(int(value[index:index + 2], 16) for index in (0, 2, 4))


def platform_label(value: Any) -> str:
    raw = str(value or "").strip()
    if not raw:
        return ""
    key = raw.lower().replace(" ", "_").replace("-", "_")
    if key in PLATFORM_LABELS:
        return PLATFORM_LABELS[key]
    return raw[:1].upper() + raw[1:]


def _platforms(values) -> str:
    seen: list[str] = []
    for value in values or []:
        label = platform_label(value)
        if label and label not in seen:
            seen.append(label)
    return ", ".join(seen)


def latin_or_placeholder(text: str | None, limit: int = 180) -> str:
    """Legacy helper kept for existing tests; Latin prints as-is, else placeholder."""
    clean = (text or "").strip()
    if not clean:
        return "not available"
    if not LATIN_RE.match(clean):
        return SINHALA_PLACEHOLDER
    return clean[:limit] + ("…" if len(clean) > limit else "")


def _font_cmap(pdf: FPDF) -> set[int]:
    cached = getattr(pdf, "_cached_cmap", None)
    if cached is not None:
        return cached
    cmap: set[int] = set()
    try:
        font = pdf.fonts.get(PDF_FONT_FAMILY.lower())
        if font is not None and getattr(font, "ttfont", None) is not None:
            best = font.ttfont.getBestCmap()
            if isinstance(best, dict):
                cmap = set(best.keys())
    except Exception:
        cmap = set()
    pdf._cached_cmap = cmap
    return cmap


def _safe_ad_text(pdf: FPDF, text: str | None, limit: int = 240) -> str:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if not clean:
        return "--"
    cmap = _font_cmap(pdf)
    if cmap:
        missing = [
            ch for ch in clean
            if not ch.isspace() and ord(ch) > 127 and ord(ch) not in cmap
        ]
        if missing:
            return SINHALA_PLACEHOLDER
    elif not LATIN_RE.match(clean):
        return SINHALA_PLACEHOLDER
    if len(clean) > limit:
        return clean[: limit - 1].rstrip() + "..."
    return clean


def _fmt_int(value: Any) -> str:
    if value is None or isinstance(value, bool):
        return "--"
    try:
        num = float(value)
    except (TypeError, ValueError):
        return "--"
    if num != num:
        return "--"
    return f"{int(round(num)):,}"


def _fmt_pct(value: Any, *, signed: bool = True) -> str:
    if value is None or isinstance(value, bool):
        return "--"
    try:
        num = float(value)
    except (TypeError, ValueError):
        return "--"
    if num != num:
        return "--"
    sign = "+" if signed and num > 0 else ""
    if abs(num - round(num)) < 1e-6:
        return f"{sign}{int(round(num))}%"
    return f"{sign}{num:.2f}%".rstrip("0").rstrip(".") + "%" if "." in f"{num:.2f}" else f"{sign}{num}%"


def _fmt_pct_clean(value: Any, *, signed: bool = True) -> str:
    if value is None or isinstance(value, bool):
        return "--"
    try:
        num = float(value)
    except (TypeError, ValueError):
        return "--"
    if num != num:
        return "--"
    sign = "+" if signed and num > 0 else ""
    rounded = round(num, 2)
    if abs(rounded) < 1e-9:
        return "0%"
    text = f"{rounded:.2f}".rstrip("0").rstrip(".")
    return f"{sign}{text}%"


def _fmt_days(value: Any) -> str:
    if value is None or isinstance(value, bool):
        return "--"
    try:
        num = float(value)
    except (TypeError, ValueError):
        return "--"
    if num != num:
        return "--"
    return f"{int(round(num))}d"


def _fmt_change_compact(change: dict | None) -> tuple[str, str]:
    if not isinstance(change, dict):
        return ("--", STATUS_NEUTRAL)
    absolute = change.get("absolute")
    percent = change.get("percent")
    if absolute is None:
        return ("--", STATUS_NEUTRAL)
    try:
        abs_num = int(round(float(absolute)))
    except (TypeError, ValueError):
        return ("--", STATUS_NEUTRAL)
    color = STATUS_GREEN if abs_num > 0 else (STATUS_RED if abs_num < 0 else STATUS_NEUTRAL)
    sign = "+" if abs_num > 0 else ""
    if percent is not None:
        pct_text = _fmt_pct_clean(percent, signed=True)
        return (f"{sign}{abs_num:,} ({pct_text})", color)
    return (f"{sign}{abs_num:,}", color)


def _format_sri_lanka_time(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return "Not available"
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        sl = dt.astimezone(SRI_LANKA_TZ)
        return f"{sl.day} {sl.strftime('%b %Y, %H:%M')} (Asia/Colombo)"
    except ValueError:
        return text[:19]


def _sri_lanka_day(value: Any) -> str | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(SRI_LANKA_TZ).strftime("%Y-%m-%d")
    except ValueError:
        return text[:10] if len(text) >= 10 else None


def _daily_series(history: list[dict] | None) -> list[tuple[str, float]]:
    """Collapse history to one point per Asia/Colombo calendar day (last capture of day)."""
    by_day: dict[str, tuple[str, float]] = {}
    for entry in history or []:
        if not isinstance(entry, dict):
            continue
        val = entry.get("followers")
        if not isinstance(val, (int, float)) or isinstance(val, bool):
            continue
        ts = str(entry.get("captured_at") or "")
        day = _sri_lanka_day(ts)
        if not day:
            continue
        prev = by_day.get(day)
        if prev is None or ts >= prev[0]:
            by_day[day] = (ts, float(val))
    return [(day, by_day[day][1]) for day in sorted(by_day.keys())]


def get_profile():
    from config.company_profile import get_profile as read

    return read()


def _is_own_brand(item: dict | None) -> bool:
    if not isinstance(item, dict):
        return False
    if item.get("is_own") is True:
        return True
    profile = get_profile()
    own_name = "cosmetics.lk" if profile is None else str(profile.get("name") or "")
    name = str(item.get("name") or "").strip().lower()
    return bool(name) and name == own_name.strip().lower()


def _market_label() -> str:
    profile = get_profile()
    sector = "cosmetics" if profile is None else str(profile.get("sector") or "retail")
    return f"Sri Lanka {sector} market"


def _is_ai_verdict(verdict: dict | None) -> bool:
    if not isinstance(verdict, dict):
        return False
    summary = str(verdict.get("overall_summary") or "").strip()
    if not summary:
        return False
    source = str(verdict.get("source") or "").strip().lower()
    if source == "rules":
        return False
    if "generated by rules" in summary.lower() or "ai summary unavailable" in summary.lower():
        return False
    return True


def _rank_meta(competitors: list[dict], ranking: dict) -> tuple[list[dict], dict[str, dict], list[dict]]:
    raw_rows = [row for row in (ranking.get("rows") or []) if row.get("rank") is not None]
    raw_rows.sort(key=lambda r: (int(r["rank"]), str(r.get("name") or "").lower()))
    counts = Counter(int(r["rank"]) for r in raw_rows)

    ranked_rows: list[dict] = []
    by_id: dict[str, dict] = {}
    by_name: dict[str, dict] = {}
    for row in raw_rows:
        rank_num = int(row["rank"])
        is_tie = counts[rank_num] > 1
        label = f"T-{rank_num}" if is_tie else str(rank_num)
        enriched = {**row, "_rank_num": rank_num, "_rank_label": label, "_is_tie": is_tie}
        ranked_rows.append(enriched)
        cid = str(row.get("competitor_id") or "")
        cname = str(row.get("name") or "").strip().lower()
        if cid:
            by_id[cid] = enriched
        if cname:
            by_name[cname] = enriched

    meta_by_key: dict[str, dict] = {}
    for comp in competitors:
        cid = str(comp.get("competitor_id") or "")
        cname = str(comp.get("name") or "").strip().lower()
        hit = by_id.get(cid) or by_name.get(cname)
        if hit:
            meta_by_key[cid or cname] = hit

    def _sort_key(comp: dict) -> tuple[int, str]:
        cid = str(comp.get("competitor_id") or "")
        cname = str(comp.get("name") or "").strip().lower()
        hit = meta_by_key.get(cid or cname)
        return (hit["_rank_num"] if hit else 9999, cname)

    ordered = sorted(competitors, key=_sort_key)
    return ranked_rows, meta_by_key, ordered


def _best_growth_info(competitors: list[dict], ranked_rows: list[dict]) -> tuple[str, str]:
    best_pct: float | None = None
    best_brand = ""
    best_abs: int | None = None
    best_base: int | None = None

    comp_by_id = {str(c.get("competitor_id") or ""): c for c in competitors}
    comp_by_name = {str(c.get("name") or "").strip().lower(): c for c in competitors}

    for row in ranked_rows:
        pct = (row.get("values") or {}).get("followers_growth_pct")
        if isinstance(pct, (int, float)) and not isinstance(pct, bool):
            if best_pct is None or pct > best_pct:
                best_pct = float(pct)
                best_brand = str(row.get("name") or "Competitor")
                comp = comp_by_id.get(str(row.get("competitor_id") or "")) or comp_by_name.get(best_brand.lower())
                best_abs, best_base = _best_platform_gain(comp)

    if best_pct is None:
        for comp in competitors:
            for data in (comp.get("followers") or {}).values():
                chg = data.get("change_previous") or {}
                pct = chg.get("percent")
                if isinstance(pct, (int, float)) and not isinstance(pct, bool):
                    if best_pct is None or pct > best_pct:
                        best_pct = float(pct)
                        best_brand = str(comp.get("name") or "Competitor")
                        abs_v = chg.get("absolute")
                        prev_v = data.get("previous")
                        best_abs = int(round(abs_v)) if isinstance(abs_v, (int, float)) else None
                        best_base = int(round(prev_v)) if isinstance(prev_v, (int, float)) else None

    if best_pct is None:
        return ("--", "Needs two captures")

    val_text = _fmt_pct_clean(best_pct, signed=True)
    if best_abs is not None and best_base is not None:
        sign = "+" if best_abs > 0 else ""
        sub = f"{best_brand} ({sign}{best_abs:,} on {best_base:,})"
    elif best_abs is not None:
        sign = "+" if best_abs > 0 else ""
        sub = f"{best_brand} ({sign}{best_abs:,} followers)"
    else:
        sub = best_brand
    return (val_text, sub)


def _best_platform_gain(comp: dict | None) -> tuple[int | None, int | None]:
    if not isinstance(comp, dict):
        return (None, None)
    best_pct = None
    best_pair = (None, None)
    for data in (comp.get("followers") or {}).values():
        chg = data.get("change_previous") or {}
        pct = chg.get("percent")
        abs_v = chg.get("absolute")
        prev_v = data.get("previous")
        if isinstance(pct, (int, float)) and (best_pct is None or pct > best_pct):
            best_pct = float(pct)
            best_pair = (
                int(round(abs_v)) if isinstance(abs_v, (int, float)) else None,
                int(round(prev_v)) if isinstance(prev_v, (int, float)) else None,
            )
    return best_pair


def _has_notable_activity(comp: dict) -> bool:
    if _is_own_brand(comp):
        return True
    ads = comp.get("ads") or {}
    if isinstance(ads.get("active"), (int, float)) and ads["active"] > 0:
        return True
    if ads.get("new") or ads.get("detail"):
        return True
    for data in (comp.get("followers") or {}).values():
        abs_v = (data.get("change_previous") or {}).get("absolute")
        if isinstance(abs_v, (int, float)) and abs_v != 0:
            return True
    return False


class CompetitorReportPdf(FPDF):
    """A4 portrait executive report with slim header (pages 2+) and consistent footer."""

    def __init__(self):
        super().__init__(format="A4")
        self.set_auto_page_break(auto=True, margin=BOTTOM_MARGIN)
        self.set_margins(PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN)
        self._is_cover = True

    def header(self):
        if self.page_no() <= 1 or self._is_cover:
            return
        self.set_y(7.5)
        if LOGO_PATH.exists():
            try:
                self.image(str(LOGO_PATH), x=PAGE_MARGIN, y=6.5, h=6.5)
            except Exception:
                pass
        self.set_font(PDF_FONT_FAMILY, size=8)
        self.set_text_color(*_hex(COLORS["muted"]))
        self.set_xy(PAGE_MARGIN, 8.0)
        self.cell(self.w - 2 * PAGE_MARGIN, 5, "Competitor Intelligence Report", align="R")
        self.set_draw_color(*_hex(COLORS["bronze"]))
        self.set_line_width(0.35)
        self.line(PAGE_MARGIN, 14.5, self.w - PAGE_MARGIN, 14.5)
        self.set_line_width(0.2)
        self.set_y(HEADER_TOP_MARGIN)
        self.set_text_color(*_hex(COLORS["ink"]))

    def footer(self):
        self.set_y(-13.5)
        self.set_draw_color(*_hex(COLORS["divider"]))
        self.set_line_width(0.2)
        self.line(PAGE_MARGIN, self.get_y(), self.w - PAGE_MARGIN, self.get_y())
        self.set_y(-12.5)
        self.set_font(PDF_FONT_FAMILY, size=8)
        self.set_text_color(*_hex(COLORS["muted"]))
        half = (self.w - 2 * PAGE_MARGIN) / 2
        self.cell(half, 6, f"{BRAND_NAME} competitor intelligence  ·  numbers computed by code", align="L")
        self.cell(half, 6, f"Page {self.page_no()} of {{nb}}", align="R")
        self.set_text_color(*_hex(COLORS["ink"]))


def _new_report_pdf() -> CompetitorReportPdf:
    from export.export_pdf import font_path

    pdf = CompetitorReportPdf()
    pdf.add_font(PDF_FONT_FAMILY, "", str(font_path()))
    pdf.set_text_shaping(True)
    pdf.add_page()
    pdf.set_font(PDF_FONT_FAMILY, size=9.5)
    pdf.set_text_color(*_hex(COLORS["ink"]))
    return pdf


def _content_w(pdf: FPDF) -> float:
    return pdf.w - pdf.l_margin - pdf.r_margin


def _ensure_space(pdf: FPDF, needed_mm: float) -> bool:
    if pdf.get_y() + needed_mm > pdf.h - pdf.b_margin:
        pdf.add_page()
        return True
    return False


def _section_heading(pdf: FPDF, title: str, subtitle: str | None = None) -> None:
    _ensure_space(pdf, 20)
    pdf.set_font(PDF_FONT_FAMILY, size=15)
    pdf.set_text_color(*_hex(COLORS["primary"]))
    pdf.cell(_content_w(pdf), 7.5, title, new_x="LMARGIN", new_y="NEXT")
    if subtitle:
        pdf.set_font(PDF_FONT_FAMILY, size=8.5)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.multi_cell(_content_w(pdf), 4.5, subtitle, new_x="LMARGIN", new_y="NEXT")
    pdf.set_draw_color(*_hex(COLORS["divider"]))
    pdf.set_line_width(0.25)
    y = pdf.get_y() + 1.5
    pdf.line(pdf.l_margin, y, pdf.w - pdf.r_margin, y)
    pdf.set_y(y + 4.0)
    pdf.set_text_color(*_hex(COLORS["ink"]))


def _draw_pill(
    pdf: FPDF,
    x: float,
    y: float,
    text: str,
    *,
    bg: str,
    fg: str,
    font_size: float = 7.5,
    height: float = 4.8,
    pad_x: float = 2.2,
) -> float:
    pdf.set_font(PDF_FONT_FAMILY, size=font_size)
    width = pdf.get_string_width(text) + pad_x * 2
    pdf.set_fill_color(*_hex(bg))
    pdf.rect(x, y, width, height, style="F")
    pdf.set_text_color(*_hex(fg))
    pdf.set_xy(x, y + 0.3)
    pdf.cell(width, height - 0.4, text, align="C")
    pdf.set_text_color(*_hex(COLORS["ink"]))
    return width


def _draw_trend_indicator(pdf: FPDF, x: float, cy: float, movement: str | None) -> None:
    if movement == "up":
        pdf.set_fill_color(*_hex(STATUS_GREEN))
        pdf.polygon([(x + 1.8, cy - 1.5), (x, cy + 1.5), (x + 3.6, cy + 1.5)], style="F")
    elif movement == "down":
        pdf.set_fill_color(*_hex(STATUS_RED))
        pdf.polygon([(x, cy - 1.5), (x + 3.6, cy - 1.5), (x + 1.8, cy + 1.5)], style="F")
    elif movement == "same":
        pdf.set_draw_color(*_hex(STATUS_NEUTRAL))
        pdf.set_line_width(0.55)
        pdf.line(x, cy, x + 3.4, cy)
        pdf.set_line_width(0.2)
    elif movement == "new":
        _draw_pill(pdf, x, cy - 2.1, "new", bg=COLORS["bronze_light"], fg=COLORS["primary"], font_size=6.5, height=4.2, pad_x=1.5)


def _measure_lines(pdf: FPDF, text: str, width: float, font_size: float) -> list[str]:
    pdf.set_font(PDF_FONT_FAMILY, size=font_size)
    usable = max(4.0, width - 2.0)
    raw = str(text or "")
    if not raw:
        return [""]
    lines: list[str] = []
    for para in raw.split("\n"):
        words = para.split(" ")
        current = ""
        for word in words:
            candidate = f"{current} {word}".strip() if current else word
            if pdf.get_string_width(candidate) <= usable:
                current = candidate
            else:
                if current:
                    lines.append(current)
                if pdf.get_string_width(word) <= usable:
                    current = word
                else:
                    chunk = ""
                    for ch in word:
                        if pdf.get_string_width(chunk + ch) <= usable:
                            chunk += ch
                        else:
                            if chunk:
                                lines.append(chunk)
                            chunk = ch
                    current = chunk
        if current or not lines:
            lines.append(current)
    return lines or [""]


def _clamp_lines(pdf: FPDF, text: str, width: float, font_size: float, max_lines: int) -> list[str]:
    lines = _measure_lines(pdf, text, width, font_size)
    if len(lines) <= max_lines:
        return lines
    kept = lines[:max_lines]
    last = kept[-1]
    pdf.set_font(PDF_FONT_FAMILY, size=font_size)
    usable = max(4.0, width - 2.0)
    while last and pdf.get_string_width(last + "...") > usable:
        last = last[:-1].rstrip()
    kept[-1] = (last + "...") if last else "..."
    return kept


def _render_cover(
    pdf: CompetitorReportPdf,
    report: dict,
    facts: dict,
    competitors: list[dict],
    ranked_rows: list[dict],
) -> None:
    pdf._is_cover = True
    cw = _content_w(pdf)

    # Top bronze accent bar.
    pdf.set_fill_color(*_hex(COLORS["bronze"]))
    pdf.rect(pdf.l_margin, 16, cw, 3.0, style="F")

    # Brand logo + label.
    y = 28.0
    if LOGO_PATH.exists():
        try:
            pdf.image(str(LOGO_PATH), x=pdf.l_margin, y=y, h=16.0)
            y += 22.0
        except Exception:
            y += 4.0

    pdf.set_xy(pdf.l_margin, y)
    pdf.set_font(PDF_FONT_FAMILY, size=26)
    pdf.set_text_color(*_hex(COLORS["primary"]))
    pdf.multi_cell(cw, 11.5, "Competitor Intelligence\nReport", new_x="LMARGIN", new_y="NEXT")

    pdf.ln(2)
    pdf.set_font(PDF_FONT_FAMILY, size=12)
    pdf.set_text_color(*_hex(COLORS["muted"]))
    pdf.cell(cw, 7, f"Ad library and profile progress  ·  {_market_label()}", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(10)

    # Metadata accent block.
    first = str(facts.get("first_captured_at") or "")[:10] or "Not available"
    last = str(facts.get("latest_captured_at") or "")[:10] or "Not available"
    generated = _format_sri_lanka_time(report.get("created_at") or report.get("createdAt"))
    captures = facts.get("capture_count", 0)

    box_y = pdf.get_y()
    box_h = 52.0
    pdf.set_fill_color(*_hex(COLORS["surface_sunken"]))
    pdf.rect(pdf.l_margin, box_y, cw, box_h, style="F")
    pdf.set_fill_color(*_hex(COLORS["bronze"]))
    pdf.rect(pdf.l_margin, box_y, 3.0, box_h, style="F")

    meta_items = [
        ("REPORTING PERIOD", f"{first}  to  {last}"),
        ("GENERATED", generated),
        ("CAPTURES COMPARED", f"{captures} snapshot(s)"),
        ("COMPETITORS TRACKED", f"{len(competitors)} brand(s)"),
    ]
    col_w = (cw - 14.0) / 2
    for idx, (label, val) in enumerate(meta_items):
        col = idx % 2
        row = idx // 2
        mx = pdf.l_margin + 9.0 + col * col_w
        my = box_y + 7.5 + row * 21.0
        pdf.set_xy(mx, my)
        pdf.set_font(PDF_FONT_FAMILY, size=8)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(col_w - 4, 4.5, label)
        pdf.set_xy(mx, my + 5.5)
        pdf.set_font(PDF_FONT_FAMILY, size=11)
        pdf.set_text_color(*_hex(COLORS["ink"]))
        pdf.cell(col_w - 4, 6.5, val)

    pdf.set_y(box_y + box_h + 10)

    # Own brand rank callout if present in ranking.
    own_row = next((r for r in ranked_rows if _is_own_brand(r)), None)
    if own_row:
        call_y = pdf.get_y()
        call_h = 26.0
        pdf.set_fill_color(*_hex(COLORS["bronze_light"]))
        pdf.set_draw_color(*_hex(COLORS["bronze"]))
        pdf.rect(pdf.l_margin, call_y, cw, call_h, style="FD")
        pdf.set_xy(pdf.l_margin + 8, call_y + 4.5)
        pdf.set_font(PDF_FONT_FAMILY, size=8)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(cw - 16, 4.5, "OUR POSITION")
        pdf.set_xy(pdf.l_margin + 8, call_y + 10.5)
        pdf.set_font(PDF_FONT_FAMILY, size=15)
        pdf.set_text_color(*_hex(COLORS["primary"]))
        rank_display = own_row["_rank_label"]
        prefix = "" if rank_display.startswith("T-") else "#"
        pdf.cell(
            cw - 16,
            9,
            f"{BRAND_NAME} ranks {prefix}{rank_display} of {len(ranked_rows)}",
        )
        pdf.set_y(call_y + call_h + 10)

    if facts.get("history_state") == "baseline":
        pdf.set_fill_color(*_hex(STATUS_AMBER_BG))
        by = pdf.get_y()
        pdf.rect(pdf.l_margin, by, cw, 14, style="F")
        pdf.set_xy(pdf.l_margin + 6, by + 4)
        pdf.set_font(PDF_FONT_FAMILY, size=9.5)
        pdf.set_text_color(*_hex(STATUS_AMBER))
        pdf.cell(cw - 12, 6, "Baseline capture recorded; run the next check to measure movement.")
        pdf.set_y(by + 20)

    # Report sections overview block near bottom of cover.
    toc_y = max(pdf.get_y() + 6, 188.0)
    pdf.set_draw_color(*_hex(COLORS["divider"]))
    pdf.line(pdf.l_margin, toc_y, pdf.w - pdf.r_margin, toc_y)
    pdf.set_xy(pdf.l_margin, toc_y + 5)
    pdf.set_font(PDF_FONT_FAMILY, size=8.5)
    pdf.set_text_color(*_hex(COLORS["muted"]))
    pdf.cell(cw, 5, "IN THIS REPORT", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(1.5)
    sections = [
        ("01", "Executive Summary", "KPIs, automated or AI verdict, recommended actions and key changes"),
        ("02", "Overall Ranking", "Composite standing across follower growth and ad activity"),
        ("03", "Followers at a Glance", "Cross-platform follower matrix sorted by rank"),
        ("04", "Ads Library", "Active ads across tracked brands with full platform labels and copy"),
        ("05", "Competitor Profiles", "Daily follower sparklines, ad metrics and verdict takeaways"),
        ("06", "Data Limits & Method", "Platform coverage boundaries and code-computed ranking rules"),
    ]
    for num, name, desc in sections:
        sy = pdf.get_y()
        pdf.set_xy(pdf.l_margin, sy)
        pdf.set_font(PDF_FONT_FAMILY, size=9)
        pdf.set_text_color(*_hex(COLORS["bronze"]))
        pdf.cell(10, 6.2, num)
        pdf.set_text_color(*_hex(COLORS["ink"]))
        pdf.cell(44, 6.2, name)
        pdf.set_font(PDF_FONT_FAMILY, size=8.5)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(cw - 54, 6.2, desc, new_x="LMARGIN", new_y="NEXT")

    pdf._is_cover = False


def _render_executive_summary(
    pdf: CompetitorReportPdf,
    report: dict,
    facts: dict,
    verdict: dict,
    competitors: list[dict],
    ranked_rows: list[dict],
) -> None:
    pdf.add_page()
    _section_heading(pdf, "Executive Summary", "Headline metrics, takeaways and what moved this period")

    cw = _content_w(pdf)
    active_nums = [
        (c.get("ads") or {}).get("active")
        for c in competitors
        if isinstance((c.get("ads") or {}).get("active"), (int, float))
    ]
    active_val = str(int(sum(active_nums))) if active_nums else "--"
    new_total = sum(len((c.get("ads") or {}).get("new") or []) for c in competitors)
    growth_val, growth_sub = _best_growth_info(competitors, ranked_rows)

    kpis = [
        ("COMPETITORS TRACKED", str(len(competitors)), f"{facts.get('capture_count', 0)} captures compared"),
        ("ACTIVE ADS TOTAL", active_val, "Across tracked brands"),
        ("NEW ADS TOTAL", str(new_total), "Added since last capture"),
        ("BEST FOLLOWER GROWTH", growth_val, growth_sub),
    ]

    gap = 4.0
    card_w = (cw - gap * 3) / 4
    card_h = 30.0
    top = pdf.get_y()
    for idx, (label, val, sub) in enumerate(kpis):
        x = pdf.l_margin + idx * (card_w + gap)
        pdf.set_fill_color(*_hex(COLORS["surface_sunken"]))
        pdf.set_draw_color(*_hex(COLORS["divider"]))
        pdf.rect(x, top, card_w, card_h, style="FD")
        pdf.set_fill_color(*_hex(COLORS["bronze"]))
        pdf.rect(x, top, card_w, 1.4, style="F")

        pdf.set_xy(x + 3, top + 4)
        pdf.set_font(PDF_FONT_FAMILY, size=7.5)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(card_w - 6, 4, label[:24])

        pdf.set_xy(x + 3, top + 9.5)
        pdf.set_font(PDF_FONT_FAMILY, size=20 if len(val) <= 6 else 15)
        pdf.set_text_color(*_hex(COLORS["primary"]))
        pdf.cell(card_w - 6, 10, val[:14])

        sub_lines = _clamp_lines(pdf, sub, card_w - 5, 7.5, 2)
        pdf.set_font(PDF_FONT_FAMILY, size=7.5)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        for li, line in enumerate(sub_lines):
            pdf.set_xy(x + 3, top + 20.5 + li * 3.8)
            pdf.cell(card_w - 6, 3.8, line)

    pdf.set_y(top + card_h + 8)

    # Honest summary box (AI vs automatic rules — never both).
    ai_mode = _is_ai_verdict(verdict)
    if ai_mode:
        model = str(report.get("model") or "AI model")
        summary_title = f"AI Summary  ({model})"
        summary_body = str(verdict.get("overall_summary") or "").strip()
        pill_text, pill_bg, pill_fg = "AI Verdict", STATUS_GREEN_BG, STATUS_GREEN
    else:
        summary_title = "Automatic Summary (rules)"
        raw_summary = str(verdict.get("overall_summary") or "").strip()
        if raw_summary:
            summary_body = raw_summary
        else:
            active_brands = [c.get("name") for c in competitors if ((c.get("ads") or {}).get("active") or 0) > 0]
            summary_body = (
                f"{len(competitors)} competitors tracked; {len(active_brands)} running active ads "
                f"({active_val} active ads total, {new_total} new)."
            )
        pill_text, pill_bg, pill_fg = "Rules", STATUS_NEUTRAL_BG, STATUS_NEUTRAL

    body_lines = _measure_lines(pdf, summary_body, cw - 12, 9.5)
    box_h = 15.0 + len(body_lines) * 4.8 + 4.0
    _ensure_space(pdf, box_h + 4)
    sy = pdf.get_y()
    pdf.set_fill_color(*_hex(COLORS["background"]))
    pdf.set_draw_color(*_hex(COLORS["bronze"]))
    pdf.rect(pdf.l_margin, sy, cw, box_h, style="FD")
    pdf.set_xy(pdf.l_margin + 5, sy + 4)
    pdf.set_font(PDF_FONT_FAMILY, size=10.5)
    pdf.set_text_color(*_hex(COLORS["primary"]))
    pdf.cell(cw - 34, 5.5, summary_title)
    _draw_pill(pdf, pdf.l_margin + cw - 26, sy + 4, pill_text, bg=pill_bg, fg=pill_fg, font_size=7.5, height=4.8)

    pdf.set_font(PDF_FONT_FAMILY, size=9.5)
    pdf.set_text_color(*_hex(COLORS["ink"]))
    for idx, line in enumerate(body_lines):
        pdf.set_xy(pdf.l_margin + 5, sy + 12.5 + idx * 4.8)
        pdf.cell(cw - 10, 4.8, line)

    pdf.set_y(sy + box_h + 8)

    # Recommended actions (numbered rows).
    actions = [str(a).strip() for a in (verdict.get("recommended_actions") or []) if str(a).strip()]
    if actions:
        _ensure_space(pdf, 24)
        pdf.set_font(PDF_FONT_FAMILY, size=11.5)
        pdf.set_text_color(*_hex(COLORS["primary"]))
        pdf.cell(cw, 6.5, "Recommended Actions", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(1.5)
        for idx, action in enumerate(actions[:6], start=1):
            lines = _measure_lines(pdf, action, cw - 12, 9.5)
            row_h = max(7.0, len(lines) * 4.6 + 2.0)
            _ensure_space(pdf, row_h + 2)
            ry = pdf.get_y()
            _draw_pill(pdf, pdf.l_margin, ry + 0.5, str(idx), bg=COLORS["bronze_light"], fg=COLORS["primary"], font_size=8, height=5.2, pad_x=2.2)
            pdf.set_font(PDF_FONT_FAMILY, size=9.5)
            pdf.set_text_color(*_hex(COLORS["ink"]))
            for li, line in enumerate(lines):
                pdf.set_xy(pdf.l_margin + 10, ry + 0.6 + li * 4.6)
                pdf.cell(cw - 10, 4.6, line)
            pdf.set_y(ry + row_h + 1.2)
        pdf.ln(4)

    # What changed box (from stored facts only).
    new_ad_brands = [
        f"{c.get('name')} (+{len((c.get('ads') or {}).get('new') or [])})"
        for c in competitors
        if len((c.get("ads") or {}).get("new") or []) > 0
    ]
    active_ad_brands = [
        f"{c.get('name')} ({int((c.get('ads') or {}).get('active'))})"
        for c in competitors
        if isinstance((c.get("ads") or {}).get("active"), (int, float)) and (c.get("ads") or {}).get("active") > 0
    ]
    gains: list[tuple[int, str]] = []
    drops: list[tuple[int, str]] = []
    for c in competitors:
        for plat, data in (c.get("followers") or {}).items():
            abs_v = (data.get("change_previous") or {}).get("absolute")
            if isinstance(abs_v, (int, float)) and not isinstance(abs_v, bool):
                iv = int(round(abs_v))
                label = f"{c.get('name')} · {platform_label(plat)}"
                if iv > 0:
                    gains.append((iv, f"{label} (+{iv:,})"))
                elif iv < 0:
                    drops.append((iv, f"{label} ({iv:,})"))
    gains.sort(key=lambda item: -item[0])
    drops.sort(key=lambda item: item[0])

    quads = [
        ("NEW ADS LAUNCHED", ", ".join(new_ad_brands[:6]) or "No new ads this period"),
        ("BRANDS WITH ACTIVE ADS", ", ".join(active_ad_brands[:8]) or "No active ads captured"),
        ("BIGGEST FOLLOWER GAINS", "\n".join(item[1] for item in gains[:3]) or "No follower gains recorded"),
        ("BIGGEST FOLLOWER DROPS", "\n".join(item[1] for item in drops[:3]) or "No follower drops recorded"),
    ]

    _ensure_space(pdf, 58)
    pdf.set_font(PDF_FONT_FAMILY, size=11.5)
    pdf.set_text_color(*_hex(COLORS["primary"]))
    pdf.cell(cw, 6.5, "What Changed", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)

    q_gap = 4.0
    q_w = (cw - q_gap) / 2
    for row_idx in range(2):
        left_q = quads[row_idx * 2]
        right_q = quads[row_idx * 2 + 1]
        left_lines = _clamp_lines(pdf, left_q[1], q_w - 8, 8.5, 4)
        right_lines = _clamp_lines(pdf, right_q[1], q_w - 8, 8.5, 4)
        q_h = max(len(left_lines), len(right_lines)) * 4.4 + 12.0
        _ensure_space(pdf, q_h + 4)
        qy = pdf.get_y()
        for col_idx, (q_title, q_lines) in enumerate([(left_q[0], left_lines), (right_q[0], right_lines)]):
            qx = pdf.l_margin + col_idx * (q_w + q_gap)
            pdf.set_fill_color(*_hex(COLORS["surface_sunken"]))
            pdf.set_draw_color(*_hex(COLORS["divider"]))
            pdf.rect(qx, qy, q_w, q_h, style="FD")
            pdf.set_xy(qx + 4, qy + 3.2)
            pdf.set_font(PDF_FONT_FAMILY, size=7.5)
            pdf.set_text_color(*_hex(COLORS["muted"]))
            pdf.cell(q_w - 8, 4, q_title)
            pdf.set_font(PDF_FONT_FAMILY, size=8.5)
            pdf.set_text_color(*_hex(COLORS["ink"]))
            for li, line in enumerate(q_lines):
                pdf.set_xy(qx + 4, qy + 8.5 + li * 4.4)
                pdf.cell(q_w - 8, 4.4, line)
        pdf.set_y(qy + q_h + 4.0)


def _render_ranking(pdf: CompetitorReportPdf, ranking: dict, ranked_rows: list[dict]) -> None:
    if not ranked_rows:
        return
    pdf.add_page()
    _section_heading(pdf, "Overall Ranking", "Composite rank across follower growth, active ads, new ads and longevity")

    cw = _content_w(pdf)
    cols = [
        ("Rank", 22.0, "L"),
        ("Competitor", 56.0, "L"),
        ("Follower growth", 40.0, "L"),
        ("Active ads", 20.0, "R"),
        ("New ads", 18.0, "R"),
        ("Avg days", 22.0, "R"),
    ]
    max_abs_growth = max(
        (
            abs(float((r.get("values") or {}).get("followers_growth_pct")))
            for r in ranked_rows
            if isinstance((r.get("values") or {}).get("followers_growth_pct"), (int, float))
        ),
        default=1.0,
    ) or 1.0

    def _draw_header() -> None:
        hy = pdf.get_y()
        pdf.set_fill_color(*_hex(COLORS["surface_sunken"]))
        pdf.rect(pdf.l_margin, hy, cw, 7.5, style="F")
        pdf.set_font(PDF_FONT_FAMILY, size=8)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        cx = pdf.l_margin
        for label, w, align in cols:
            pdf.set_xy(cx + 1.5, hy + 1.5)
            pdf.cell(w - 3, 4.5, label, align=align)
            cx += w
        pdf.set_y(hy + 7.5)
        pdf.set_text_color(*_hex(COLORS["ink"]))

    _draw_header()
    row_h = 8.2
    for idx, row in enumerate(ranked_rows):
        if _ensure_space(pdf, row_h + 2):
            _draw_header()
        ry = pdf.get_y()
        own = _is_own_brand(row)
        if own:
            pdf.set_fill_color(*_hex(COLORS["bronze_light"]))
            pdf.rect(pdf.l_margin, ry, cw, row_h, style="F")
        elif idx % 2 == 1:
            pdf.set_fill_color(*_hex(COLORS["background"]))
            pdf.rect(pdf.l_margin, ry, cw, row_h, style="F")

        pdf.set_draw_color(*_hex(COLORS["divider"]))
        pdf.line(pdf.l_margin, ry + row_h, pdf.w - pdf.r_margin, ry + row_h)

        # Col 1: Rank + vector trend indicator.
        cx = pdf.l_margin
        pdf.set_xy(cx + 1.5, ry + 1.8)
        pdf.set_font(PDF_FONT_FAMILY, size=8.5)
        pdf.set_text_color(*_hex(COLORS["primary"] if own else COLORS["ink"]))
        pdf.cell(11.0, 4.8, row["_rank_label"], align="L")
        _draw_trend_indicator(pdf, cx + 13.0, ry + row_h / 2, row.get("movement_label"))
        cx += cols[0][1]

        # Col 2: Competitor + Ours pill if own brand.
        name_text = str(row.get("name") or "")
        pdf.set_font(PDF_FONT_FAMILY, size=8.5)
        pdf.set_text_color(*_hex(COLORS["primary"] if own else COLORS["ink"]))
        max_name_w = cols[1][1] - (15.0 if own else 3.0)
        name_lines = _clamp_lines(pdf, name_text, max_name_w, 8.5, 1)
        pdf.set_xy(cx + 1.5, ry + 1.8)
        pdf.cell(max_name_w, 4.8, name_lines[0], align="L")
        if own:
            name_w = min(max_name_w, pdf.get_string_width(name_lines[0]) + 2.5)
            _draw_pill(pdf, cx + 1.5 + name_w, ry + 2.0, "Ours", bg=COLORS["bronze"], fg="#FFFFFF", font_size=6.8, height=4.2, pad_x=1.6)
            pdf.set_font(PDF_FONT_FAMILY, size=8.5)
        cx += cols[1][1]

        # Col 3: Follower growth + thin data bar.
        values = row.get("values") or {}
        growth = values.get("followers_growth_pct")
        pdf.set_xy(cx + 1.5, ry + 1.8)
        if isinstance(growth, (int, float)) and not isinstance(growth, bool):
            g_col = STATUS_GREEN if growth > 0 else (STATUS_RED if growth < 0 else STATUS_NEUTRAL)
            pdf.set_text_color(*_hex(g_col))
            pdf.cell(16.0, 4.8, _fmt_pct_clean(growth, signed=True), align="L")
            bar_x = cx + 18.5
            bar_max_w = cols[2][1] - 21.0
            bar_w = max(1.2, (abs(float(growth)) / max_abs_growth) * bar_max_w)
            pdf.set_fill_color(*_hex(COLORS["divider"]))
            pdf.rect(bar_x, ry + 3.4, bar_max_w, 1.8, style="F")
            if abs(float(growth)) > 0:
                pdf.set_fill_color(*_hex(g_col))
                pdf.rect(bar_x, ry + 3.4, bar_w, 1.8, style="F")
        else:
            pdf.set_text_color(*_hex(COLORS["muted"]))
            pdf.cell(cols[2][1] - 3, 4.8, "--", align="L")
        cx += cols[2][1]

        # Cols 4-6: Active ads, New ads, Avg days.
        pdf.set_text_color(*_hex(COLORS["ink"]))
        for ci, val in enumerate([
            _fmt_int(values.get("active_ads")),
            _fmt_int(values.get("new_ads")),
            _fmt_days(values.get("avg_days_running_active")),
        ], start=3):
            w = cols[ci][1]
            pdf.set_xy(cx + 1.5, ry + 1.8)
            pdf.cell(w - 3, 4.8, val, align="R")
            cx += w

        pdf.set_y(ry + row_h)

    pdf.ln(3)
    pdf.set_font(PDF_FONT_FAMILY, size=8)
    pdf.set_text_color(*_hex(COLORS["muted"]))
    pdf.multi_cell(
        cw,
        4.2,
        "Rank is the average of the metric ranks that have data; a competitor without data on a metric is excluded from that metric, never ranked last. Ties share the same rank (T-N).",
        new_x="LMARGIN",
        new_y="NEXT",
    )
    if ranking.get("unranked"):
        pdf.multi_cell(cw, 4.2, "Not ranked (no data yet): " + ", ".join(ranking["unranked"]), new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(*_hex(COLORS["ink"]))


def _render_followers_matrix(
    pdf: CompetitorReportPdf,
    ordered_competitors: list[dict],
    meta_by_key: dict[str, dict],
) -> None:
    if not ordered_competitors:
        return
    pdf.add_page()
    _section_heading(pdf, "Followers at a Glance", "Latest follower counts and period change by platform (rank order)")

    cw = _content_w(pdf)
    has_youtube = any("youtube" in (c.get("followers") or {}) for c in ordered_competitors)
    platforms = ["tiktok", "facebook", "instagram"] + (["youtube"] if has_youtube else [])
    rank_w = 14.0
    name_w = 50.0 if not has_youtube else 42.0
    plat_w = (cw - rank_w - name_w) / len(platforms)

    def _draw_header() -> None:
        hy = pdf.get_y()
        pdf.set_fill_color(*_hex(COLORS["surface_sunken"]))
        pdf.rect(pdf.l_margin, hy, cw, 7.5, style="F")
        pdf.set_font(PDF_FONT_FAMILY, size=8)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        cx = pdf.l_margin
        pdf.set_xy(cx + 1.5, hy + 1.5)
        pdf.cell(rank_w - 2, 4.5, "#")
        cx += rank_w
        pdf.set_xy(cx + 1.5, hy + 1.5)
        pdf.cell(name_w - 2, 4.5, "Competitor")
        cx += name_w
        for plat in platforms:
            pdf.set_xy(cx + 1.5, hy + 1.5)
            pdf.cell(plat_w - 3, 4.5, platform_label(plat), align="R")
            cx += plat_w
        pdf.set_y(hy + 7.5)

    _draw_header()
    row_h = 10.5
    for idx, comp in enumerate(ordered_competitors):
        if _ensure_space(pdf, row_h + 2):
            _draw_header()
        ry = pdf.get_y()
        own = _is_own_brand(comp)
        if own:
            pdf.set_fill_color(*_hex(COLORS["bronze_light"]))
            pdf.rect(pdf.l_margin, ry, cw, row_h, style="F")
        elif idx % 2 == 1:
            pdf.set_fill_color(*_hex(COLORS["background"]))
            pdf.rect(pdf.l_margin, ry, cw, row_h, style="F")
        pdf.set_draw_color(*_hex(COLORS["divider"]))
        pdf.line(pdf.l_margin, ry + row_h, pdf.w - pdf.r_margin, ry + row_h)

        cid = str(comp.get("competitor_id") or "")
        cname = str(comp.get("name") or "").strip().lower()
        r_meta = meta_by_key.get(cid or cname)
        r_label = r_meta["_rank_label"] if r_meta else "--"

        cx = pdf.l_margin
        pdf.set_xy(cx + 1.5, ry + 2.8)
        pdf.set_font(PDF_FONT_FAMILY, size=8.5)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(rank_w - 2, 4.5, r_label)
        cx += rank_w

        pdf.set_xy(cx + 1.5, ry + 2.8)
        pdf.set_text_color(*_hex(COLORS["primary"] if own else COLORS["ink"]))
        name_line = _clamp_lines(pdf, str(comp.get("name") or ""), name_w - (14.0 if own else 2.5), 8.5, 1)[0]
        pdf.cell(name_w - 2.5, 4.5, name_line)
        if own:
            nw = min(name_w - 14.0, pdf.get_string_width(name_line) + 2.0)
            _draw_pill(pdf, cx + 1.5 + nw, ry + 3.0, "Ours", bg=COLORS["bronze"], fg="#FFFFFF", font_size=6.5, height=4.0, pad_x=1.4)
        cx += name_w

        followers = comp.get("followers") or {}
        for plat in platforms:
            data = followers.get(plat)
            latest = data.get("latest") if isinstance(data, dict) else None
            if latest is None:
                pdf.set_xy(cx + 1.5, ry + 2.8)
                pdf.set_font(PDF_FONT_FAMILY, size=8.5)
                pdf.set_text_color(*_hex(COLORS["muted"]))
                pdf.cell(plat_w - 3, 4.5, "--", align="R")
            else:
                pdf.set_xy(cx + 1.5, ry + 1.2)
                pdf.set_font(PDF_FONT_FAMILY, size=8.5)
                pdf.set_text_color(*_hex(COLORS["ink"]))
                pdf.cell(plat_w - 3, 4.2, _fmt_int(latest), align="R")

                chg_text, chg_color = _fmt_change_compact(data.get("change_previous"))
                pdf.set_xy(cx + 1.5, ry + 5.5)
                pdf.set_font(PDF_FONT_FAMILY, size=7.2)
                pdf.set_text_color(*_hex(chg_color))
                pdf.cell(plat_w - 3, 3.8, chg_text, align="R")
            cx += plat_w

        pdf.set_y(ry + row_h)
    pdf.set_text_color(*_hex(COLORS["ink"]))


def _render_ads_library(pdf: CompetitorReportPdf, ordered_competitors: list[dict]) -> None:
    pdf.add_page()
    _section_heading(pdf, "Ads Library", "Active ads captured across tracked brands (grouped by rank)")

    cw = _content_w(pdf)
    cols = [
        ("Brand", 30.0),
        ("Started", 20.0),
        ("Days", 12.0),
        ("Platforms", 36.0),
        ("Ad Copy", 80.0),
    ]

    active_rows: list[tuple[str, dict]] = []
    no_ad_brands: list[str] = []
    for comp in ordered_competitors:
        name = str(comp.get("name") or "")
        detail = [ad for ad in ((comp.get("ads") or {}).get("detail") or []) if ad.get("is_active") is not False]
        if detail:
            for ad in detail[:10]:
                active_rows.append((name, ad))
        else:
            no_ad_brands.append(name)

    def _draw_header() -> None:
        hy = pdf.get_y()
        pdf.set_fill_color(*_hex(COLORS["surface_sunken"]))
        pdf.rect(pdf.l_margin, hy, cw, 7.5, style="F")
        pdf.set_font(PDF_FONT_FAMILY, size=8)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        cx = pdf.l_margin
        for label, w in cols:
            pdf.set_xy(cx + 1.5, hy + 1.5)
            pdf.cell(w - 3, 4.5, label)
            cx += w
        pdf.set_y(hy + 7.5)

    if active_rows:
        _draw_header()
        for idx, (brand, ad) in enumerate(active_rows):
            brand_lines = _clamp_lines(pdf, brand, cols[0][1] - 2.5, 8.5, 2)
            started_str = str(ad.get("start_date") or "--")[:10]
            days_str = _fmt_days(ad.get("days_running"))
            plat_str = _platforms(ad.get("platforms")) or "--"
            plat_lines = _measure_lines(pdf, plat_str, cols[3][1] - 2.5, 8.0)
            copy_str = _safe_ad_text(pdf, ad.get("text_excerpt"), 240)
            copy_lines = _clamp_lines(pdf, copy_str, cols[4][1] - 2.5, 8.5, 3)

            max_lines = max(len(brand_lines), len(plat_lines), len(copy_lines), 1)
            row_h = max(7.5, max_lines * 4.2 + 3.0)
            if _ensure_space(pdf, row_h + 2):
                _draw_header()
            ry = pdf.get_y()
            if idx % 2 == 1:
                pdf.set_fill_color(*_hex(COLORS["background"]))
                pdf.rect(pdf.l_margin, ry, cw, row_h, style="F")
            pdf.set_draw_color(*_hex(COLORS["divider"]))
            pdf.line(pdf.l_margin, ry + row_h, pdf.w - pdf.r_margin, ry + row_h)

            cx = pdf.l_margin
            pdf.set_font(PDF_FONT_FAMILY, size=8.5)
            pdf.set_text_color(*_hex(COLORS["ink"]))
            for li, line in enumerate(brand_lines):
                pdf.set_xy(cx + 1.5, ry + 1.5 + li * 4.2)
                pdf.cell(cols[0][1] - 3, 4.2, line)
            cx += cols[0][1]

            pdf.set_xy(cx + 1.5, ry + 1.5)
            pdf.set_text_color(*_hex(COLORS["muted"]))
            pdf.cell(cols[1][1] - 3, 4.2, started_str)
            cx += cols[1][1]

            pdf.set_xy(cx + 1.5, ry + 1.5)
            pdf.set_text_color(*_hex(COLORS["ink"]))
            pdf.cell(cols[2][1] - 3, 4.2, days_str)
            cx += cols[2][1]

            pdf.set_font(PDF_FONT_FAMILY, size=8.0)
            pdf.set_text_color(*_hex(COLORS["muted"]))
            for li, line in enumerate(plat_lines):
                pdf.set_xy(cx + 1.5, ry + 1.5 + li * 4.2)
                pdf.cell(cols[3][1] - 3, 4.2, line)
            cx += cols[3][1]

            pdf.set_font(PDF_FONT_FAMILY, size=8.5)
            pdf.set_text_color(*_hex(COLORS["ink"]))
            for li, line in enumerate(copy_lines):
                pdf.set_xy(cx + 1.5, ry + 1.5 + li * 4.2)
                pdf.cell(cols[4][1] - 3, 4.2, line)

            pdf.set_y(ry + row_h)
    else:
        pdf.set_font(PDF_FONT_FAMILY, size=9.5)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(cw, 7, "No active ads were captured in this period.", new_x="LMARGIN", new_y="NEXT")

    if no_ad_brands:
        pdf.ln(5)
        _ensure_space(pdf, 14)
        pdf.set_font(PDF_FONT_FAMILY, size=8.5)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.multi_cell(
            cw,
            4.5,
            "No active ads captured: " + ", ".join(no_ad_brands),
            new_x="LMARGIN",
            new_y="NEXT",
        )
    pdf.set_text_color(*_hex(COLORS["ink"]))


def _draw_sparkline(pdf: FPDF, x: float, y: float, w: float, h: float, series: list[tuple[str, float]]) -> None:
    if len(series) < 2:
        pdf.set_xy(x, y + 3.5)
        pdf.set_font(PDF_FONT_FAMILY, size=7)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(w, 4, "Not enough history yet")
        return

    values = [pt[1] for pt in series]
    lo = min(values)
    hi = max(values)
    span = (hi - lo) or 1.0
    plot_h = h - 5.0
    step = w / max(len(values) - 1, 1)

    pdf.set_draw_color(*_hex(COLORS["divider"]))
    pdf.set_line_width(0.15)
    pdf.line(x, y + plot_h, x + w, y + plot_h)

    delta = values[-1] - values[0]
    line_col = STATUS_GREEN if delta > 0 else (STATUS_RED if delta < 0 else COLORS["bronze"])
    pdf.set_draw_color(*_hex(line_col))
    pdf.set_line_width(0.55)

    coords = []
    for i, val in enumerate(values):
        px = x + i * step
        py = y + plot_h - ((val - lo) / span) * (plot_h - 1.5) - 0.75
        coords.append((px, py))
    for i in range(len(coords) - 1):
        pdf.line(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1])
    pdf.set_fill_color(*_hex(line_col))
    last_x, last_y = coords[-1]
    pdf.rect(last_x - 0.7, last_y - 0.7, 1.4, 1.4, style="F")
    pdf.set_line_width(0.2)

    first_day = series[0][0][5:]
    last_day = series[-1][0][5:]
    pdf.set_xy(x, y + plot_h + 0.8)
    pdf.set_font(PDF_FONT_FAMILY, size=6.5)
    pdf.set_text_color(*_hex(COLORS["muted"]))
    pdf.cell(w / 2, 3.5, first_day, align="L")
    pdf.cell(w / 2, 3.5, last_day, align="R")


def _render_profile_card(
    pdf: CompetitorReportPdf,
    comp: dict,
    rank_label: str,
    verdict_entry: dict | None,
) -> None:
    cw = _content_w(pdf)
    own = _is_own_brand(comp)
    strengths = [str(s).strip() for s in ((verdict_entry or {}).get("strengths") or []) if str(s).strip()]
    risks = [str(r).strip() for r in ((verdict_entry or {}).get("risks") or []) if str(r).strip()]
    has_chips = bool(strengths or risks)

    card_h = 66.0 + (10.0 if has_chips else 0.0)
    _ensure_space(pdf, card_h + 4.5)
    top = pdf.get_y()

    pdf.set_fill_color(*_hex(COLORS["surface"]))
    pdf.set_draw_color(*_hex(COLORS["bronze"] if own else COLORS["divider"]))
    pdf.rect(pdf.l_margin, top, cw, card_h, style="FD")

    head_h = 9.5
    pdf.set_fill_color(*_hex(COLORS["bronze_light"] if own else COLORS["surface_sunken"]))
    pdf.rect(pdf.l_margin, top, cw, head_h, style="F")

    rx = pdf.l_margin + 3.5
    rw = _draw_pill(pdf, rx, top + 2.3, rank_label, bg=COLORS["primary"], fg="#FFFFFF", font_size=7.5, height=4.8, pad_x=2.0)
    pdf.set_xy(rx + rw + 3.0, top + 1.8)
    pdf.set_font(PDF_FONT_FAMILY, size=11)
    pdf.set_text_color(*_hex(COLORS["primary"] if own else COLORS["ink"]))
    brand_name = str(comp.get("name") or "")
    pdf.cell(90, 5.8, brand_name[:38])
    if own:
        nw = pdf.get_string_width(brand_name[:38])
        _draw_pill(pdf, rx + rw + 5.0 + nw, top + 2.3, "Ours", bg=COLORS["bronze"], fg="#FFFFFF", font_size=7, height=4.8, pad_x=1.8)

    pdf.set_xy(pdf.l_margin + cw - 52, top + 2.3)
    pdf.set_font(PDF_FONT_FAMILY, size=7.8)
    pdf.set_text_color(*_hex(COLORS["muted"]))
    pdf.cell(48.5, 4.8, f"{comp.get('capture_count', 0)} captures · {comp.get('history_state', 'tracked')}", align="R")

    tile_y = top + head_h + 3.0
    tile_gap = 3.5
    tile_w = (cw - 7.0 - tile_gap * 2) / 3
    tile_h = 34.0
    followers = comp.get("followers") or {}
    for idx, plat in enumerate(["tiktok", "facebook", "instagram"]):
        tx = pdf.l_margin + 3.5 + idx * (tile_w + tile_gap)
        pdf.set_fill_color(*_hex(COLORS["background"]))
        pdf.set_draw_color(*_hex(COLORS["divider"]))
        pdf.rect(tx, tile_y, tile_w, tile_h, style="FD")

        pdf.set_xy(tx + 3, tile_y + 2.0)
        pdf.set_font(PDF_FONT_FAMILY, size=7.5)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(tile_w - 6, 3.6, platform_label(plat).upper())

        data = followers.get(plat) if isinstance(followers, dict) else None
        latest = data.get("latest") if isinstance(data, dict) else None
        if latest is None:
            pdf.set_xy(tx + 3, tile_y + 6.8)
            pdf.set_font(PDF_FONT_FAMILY, size=11)
            pdf.set_text_color(*_hex(COLORS["muted"]))
            pdf.cell(tile_w - 6, 5.2, "--")
            pdf.set_xy(tx + 3, tile_y + 12.8)
            pdf.set_font(PDF_FONT_FAMILY, size=7.2)
            pdf.cell(tile_w - 6, 4, "Not available")
        else:
            pdf.set_xy(tx + 3, tile_y + 6.4)
            pdf.set_font(PDF_FONT_FAMILY, size=12)
            pdf.set_text_color(*_hex(COLORS["ink"]))
            pdf.cell(tile_w - 6, 5.2, _fmt_int(latest))

            chg_text, chg_col = _fmt_change_compact(data.get("change_previous"))
            pdf.set_xy(tx + 3, tile_y + 12.0)
            pdf.set_font(PDF_FONT_FAMILY, size=7.5)
            pdf.set_text_color(*_hex(chg_col))
            pdf.cell(tile_w - 6, 3.8, chg_text)

            series = _daily_series(data.get("history"))
            _draw_sparkline(pdf, tx + 3, tile_y + 17.0, tile_w - 6, 15.0, series)

    ads = comp.get("ads") or {}
    longest = (ads.get("longest_running") or {}).get("days_running")
    stats_y = tile_y + tile_h + 3.0
    stat_items = [
        ("ACTIVE ADS", _fmt_int(ads.get("active"))),
        ("NEW", str(len(ads.get("new") or []))),
        ("ROTATED OUT", str(len(ads.get("rotated_out") or []))),
        ("STOPPED", str(len(ads.get("stopped") or []))),
        ("LONGEST AD", _fmt_days(longest)),
    ]
    sw = (cw - 7.0) / len(stat_items)
    for idx, (s_lbl, s_val) in enumerate(stat_items):
        sx = pdf.l_margin + 3.5 + idx * sw
        pdf.set_xy(sx, stats_y)
        pdf.set_font(PDF_FONT_FAMILY, size=7.0)
        pdf.set_text_color(*_hex(COLORS["muted"]))
        pdf.cell(sw - 2, 3.6, s_lbl)
        pdf.set_xy(sx, stats_y + 4.0)
        pdf.set_font(PDF_FONT_FAMILY, size=10)
        pdf.set_text_color(*_hex(COLORS["ink"]))
        pdf.cell(sw - 2, 5.0, s_val)

    if has_chips:
        chip_y = stats_y + 11.2
        cx = pdf.l_margin + 3.5
        max_x = pdf.l_margin + cw - 3.5
        for item in strengths[:3]:
            label = item[:34] + ("..." if len(item) > 34 else "")
            w = pdf.get_string_width(label) + 5.0
            if cx + w > max_x:
                break
            cx += _draw_pill(pdf, cx, chip_y, label, bg=STATUS_GREEN_BG, fg=STATUS_GREEN, font_size=7.2, height=4.8, pad_x=2.0) + 2.0
        for item in risks[:3]:
            label = item[:34] + ("..." if len(item) > 34 else "")
            w = pdf.get_string_width(label) + 5.0
            if cx + w > max_x:
                break
            cx += _draw_pill(pdf, cx, chip_y, label, bg=STATUS_RED_BG, fg=STATUS_RED, font_size=7.2, height=4.8, pad_x=2.0) + 2.0

    pdf.set_y(top + card_h + 4.5)
    pdf.set_text_color(*_hex(COLORS["ink"]))


def _render_profiles_and_inactive(
    pdf: CompetitorReportPdf,
    ordered_competitors: list[dict],
    meta_by_key: dict[str, dict],
    verdict: dict,
) -> None:
    verdict_rows = {str(r.get("competitor_id") or ""): r for r in (verdict.get("per_competitor") or [])}
    active_profiles = [c for c in ordered_competitors if _has_notable_activity(c)]
    quiet_profiles = [c for c in ordered_competitors if not _has_notable_activity(c)]

    if active_profiles:
        pdf.add_page()
        _section_heading(pdf, "Competitor Profiles", "Daily follower sparklines, ad stats and strengths/risks (rank order)")
        for comp in active_profiles:
            cid = str(comp.get("competitor_id") or "")
            cname = str(comp.get("name") or "").strip().lower()
            r_meta = meta_by_key.get(cid or cname)
            r_label = r_meta["_rank_label"] if r_meta else "--"
            _render_profile_card(pdf, comp, r_label, verdict_rows.get(cid))

    if quiet_profiles:
        _ensure_space(pdf, 34)
        pdf.ln(2)
        _section_heading(pdf, "No Activity This Period", "Tracked brands with no active ads and no recorded follower change")
        cw = _content_w(pdf)
        cols = [("#", 16.0), ("Competitor", 62.0), ("TikTok", 33.0), ("Facebook", 33.0), ("Instagram", 34.0)]

        def _draw_q_header() -> None:
            hy = pdf.get_y()
            pdf.set_fill_color(*_hex(COLORS["surface_sunken"]))
            pdf.rect(pdf.l_margin, hy, cw, 7.0, style="F")
            pdf.set_font(PDF_FONT_FAMILY, size=8)
            pdf.set_text_color(*_hex(COLORS["muted"]))
            cx = pdf.l_margin
            for ci, (lbl, w) in enumerate(cols):
                pdf.set_xy(cx + 1.5, hy + 1.3)
                pdf.cell(w - 3, 4.5, lbl, align="R" if ci >= 2 else "L")
                cx += w
            pdf.set_y(hy + 7.0)

        _draw_q_header()
        for idx, comp in enumerate(quiet_profiles):
            if _ensure_space(pdf, 7.2):
                _draw_q_header()
            ry = pdf.get_y()
            if idx % 2 == 1:
                pdf.set_fill_color(*_hex(COLORS["background"]))
                pdf.rect(pdf.l_margin, ry, cw, 6.8, style="F")
            pdf.set_draw_color(*_hex(COLORS["divider"]))
            pdf.line(pdf.l_margin, ry + 6.8, pdf.w - pdf.r_margin, ry + 6.8)
            cid = str(comp.get("competitor_id") or "")
            cname = str(comp.get("name") or "").strip().lower()
            r_meta = meta_by_key.get(cid or cname)
            foll = comp.get("followers") or {}
            vals = [
                r_meta["_rank_label"] if r_meta else "--",
                str(comp.get("name") or "")[:34],
                _fmt_int((foll.get("tiktok") or {}).get("latest")),
                _fmt_int((foll.get("facebook") or {}).get("latest")),
                _fmt_int((foll.get("instagram") or {}).get("latest")),
            ]
            cx = pdf.l_margin
            pdf.set_font(PDF_FONT_FAMILY, size=8.5)
            for ci, (val, (_, w)) in enumerate(zip(vals, cols)):
                pdf.set_xy(cx + 1.5, ry + 1.2)
                pdf.set_text_color(*_hex(COLORS["muted"] if val == "--" else COLORS["ink"]))
                pdf.cell(w - 3, 4.5, val, align="R" if ci >= 2 else "L")
                cx += w
            pdf.set_y(ry + 6.8)


def _render_data_limits(pdf: CompetitorReportPdf, facts: dict) -> None:
    if pdf.get_y() > 195.0:
        pdf.add_page()
    else:
        pdf.ln(8)
    _section_heading(pdf, "Data Limits & Method", "Platform boundaries and how numbers are computed")

    cw = _content_w(pdf)
    gap = 6.0
    col_w = (cw - gap) / 2
    top = pdf.get_y()
    limits = facts.get("data_limits") or {}

    left_items = [
        ("Meta Ad Library", str(limits.get("meta_ads_metrics", "Likes, comments, shares, spend, reach and impressions are not published for Sri Lanka."))),
        ("TikTok Ads", str(limits.get("tiktok_ads", "TikTok does not publish a full ad list for Sri Lanka; only matched Creative Center / Spark ads are shown."))),
        ("Google Ads", str(limits.get("google_ads", "Ads Transparency Center publishes no spend or impression figures for Sri Lanka."))),
    ]
    right_items = [
        ("Capture Method", "Every figure comes from our own repeated captures. Each check stores one snapshot per ad and per platform; progress compares the latest capture against the previous one and the first capture."),
        ("Missing Values", "Missing metrics are displayed as '--' or 'Not available', never as zero. Ad IDs are stable so creatives keep their identity across checks."),
        ("Ranking Rules", "Composite rank averages the metric ranks that have data. A brand missing a metric is excluded from that metric rather than ranked last. Ties share a rank (T-N)."),
    ]

    for col_idx, items in enumerate([left_items, right_items]):
        cx = pdf.l_margin + col_idx * (col_w + gap)
        cy = top
        for title, body in items:
            pdf.set_xy(cx, cy)
            pdf.set_font(PDF_FONT_FAMILY, size=9.5)
            pdf.set_text_color(*_hex(COLORS["primary"]))
            pdf.cell(col_w, 5.0, title)
            cy += 5.4
            lines = _measure_lines(pdf, body, col_w, 8.5)
            pdf.set_font(PDF_FONT_FAMILY, size=8.5)
            pdf.set_text_color(*_hex(COLORS["ink"]))
            for line in lines:
                pdf.set_xy(cx, cy)
                pdf.cell(col_w, 4.3, line)
                cy += 4.3
            cy += 3.5
    pdf.set_text_color(*_hex(COLORS["ink"]))


def build_competitor_report_pdf(report: dict, out_path: str | Path) -> Path:
    """Render one stored report. Returns the written path."""
    facts = report.get("facts_json") or report.get("facts") or {}
    verdict = report.get("verdict_json") or report.get("verdict") or {}
    competitors = facts.get("competitors") or []
    ranking = facts.get("ranking") or {}
    destination = Path(out_path)
    destination.parent.mkdir(parents=True, exist_ok=True)

    ranked_rows, meta_by_key, ordered_competitors = _rank_meta(competitors, ranking)
    # A non-direct brand is listed for reference and says so; it holds no rank.
    ordered_competitors = [
        {**row, "name": f"{row.get('name')} (reference only)"} if row.get("reference_only") else row
        for row in ordered_competitors
    ]

    pdf = _new_report_pdf()
    pdf.set_title(f"{BRAND_NAME} Competitor Intelligence Report")

    _render_cover(pdf, report, facts, ordered_competitors, ranked_rows)
    _render_executive_summary(pdf, report, facts, verdict, ordered_competitors, ranked_rows)
    _render_ranking(pdf, ranking, ranked_rows)
    _render_followers_matrix(pdf, ordered_competitors, meta_by_key)
    _render_ads_library(pdf, ordered_competitors)
    _render_profiles_and_inactive(pdf, ordered_competitors, meta_by_key, verdict)
    _render_data_limits(pdf, facts)

    pdf.output(str(destination))
    return destination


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
    force: bool = False,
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
    overwritten = 0
    skipped = 0
    failed = 0
    candidates = []
    for row in rows:
        has_key = bool(str(row.get("pdf_key") or "").strip())
        if has_key and not force:
            skipped += 1
        else:
            candidates.append((row, has_key))

    targets = candidates[:limit] if limit is not None and limit >= 0 else candidates
    if dry_run:
        summary = {
            "dry_run": True,
            "would_render": len(targets),
            "rendered": 0,
            "skipped": skipped,
            "failed": 0,
        }
        if force:
            summary["force"] = True
            summary["would_overwrite"] = sum(1 for _, has_key in targets if has_key)
        return summary
    if not s3.is_configured():
        raise RuntimeError("S3 storage is not configured")

    for row, has_key in targets:
        try:
            key = render_and_upload_competitor_report_pdf(db, row)
            if key:
                rendered += 1
                if has_key:
                    overwritten += 1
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
    summary = {
        "dry_run": False,
        "rendered": rendered,
        "skipped": skipped,
        "failed": failed,
    }
    if force:
        summary["force"] = True
        summary["overwritten"] = overwritten
    return summary


def main(argv: list[str] | None = None) -> int:
    import argparse
    import json

    parser = argparse.ArgumentParser(prog="python -m export.competitor_report_pdf")
    parser.add_argument("--report-id", help="single competitor_reports id to render")
    parser.add_argument("--out", help="output PDF path for --report-id")
    parser.add_argument("--backfill", action="store_true", help="render and upload missing PDFs to storage")
    parser.add_argument("--force", action="store_true", help="re-render and overwrite reports that already have a pdf_key")
    parser.add_argument("--limit", type=int, default=None, help="max reports to render during --backfill")
    parser.add_argument("--dry-run", action="store_true", help="print counts only without rendering or uploading")
    args = parser.parse_args(argv)
    from db.client import get_db

    if args.backfill:
        summary = backfill_competitor_report_pdfs(
            get_db(),
            limit=args.limit,
            dry_run=args.dry_run,
            force=args.force,
        )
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
