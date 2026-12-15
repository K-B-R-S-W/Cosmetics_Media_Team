"""Monthly Social Report PDF (own accounts, four platforms).

Layout rules, so the document stays clean:
  * A4 portrait, one margin, one grid, one font.
  * One idea per page. Every chart has a plain-language caption written from the numbers.
  * A missing value prints "Not available". Nothing is zero-filled or invented.
  * Every text block is measured and clamped to its box before it is drawn, so text can
    never run into the next element or off the page.
  * Rendered twice: the first pass learns which page each section lands on so the
    contents list on the cover carries real page numbers.
"""

from __future__ import annotations

import io
import logging
import tempfile
from datetime import date
from pathlib import Path
from typing import Any, Callable

from design_tokens.tokens import COLORS
from export.brand import BRAND_NAME
from export.competitor_report_pdf import (
    _clamp_lines,
    _font_cmap,
    _hex,
)
from export.export_pdf import LOGO_PATH, PDF_FONT_FAMILY
from export.social_report_data import (
    PLATFORM_LABELS,
    PLATFORMS,
    SCORE_WEIGHTS,
    WEEKDAYS,
    month_label,
    next_month,
)
from fpdf import FPDF

logger = logging.getLogger("export.social_report_pdf")

SOCIAL_REPORT_PDF_PREFIX = "social-reports"

M = 16.0                       # page margin (mm)
CW = 210.0 - 2 * M             # content width
TOP = 26.0                     # first y under the running header
BOTTOM = 279.0                 # last usable y (footer sits below)
GAP = 6.0

PLATFORM_COLORS = {
    "facebook": "#3B5B98",
    "instagram": "#B5336A",
    "youtube": "#B8372C",
    "tiktok": "#26323D",
}
GOOD = "#2E6F4E"
GOOD_BG = "#E6F2EC"
BAD = "#B23A2E"
BAD_BG = "#F9E6E4"
NEUTRAL = "#6B7280"
NA = "Not available"

THUMB_MAX_BYTES = 2_500_000


# --------------------------------------------------------------------------- #
# formatting                                                                  #
# --------------------------------------------------------------------------- #


def _safe_ad_text(pdf: FPDF, text: str | None, limit: int = 240) -> str:
    """Printable text: characters the font cannot draw (emoji and symbols) are dropped, the rest
    is kept. A caption that is only emoji becomes "(emoji only)" instead of a blank or a box."""
    clean = " ".join(str(text or "").split())
    if not clean:
        return "--"
    cmap = _font_cmap(pdf)
    if cmap:
        kept = "".join(ch for ch in clean if ch.isspace() or ord(ch) < 128 or ord(ch) in cmap)
        kept = " ".join(kept.split())
        if not kept:
            return "(emoji only)"
        clean = kept
    if len(clean) > limit:
        clean = clean[: limit - 1].rstrip() + "..."
    return clean


def fmt_int(value: Any) -> str:
    if value is None or isinstance(value, bool):
        return NA
    return f"{int(round(value)):,}"


def fmt_signed(value: Any) -> str:
    if value is None or isinstance(value, bool):
        return NA
    n = int(round(value))
    return f"+{n:,}" if n > 0 else (f"{n:,}".replace("-", "-") if n < 0 else "0")


def fmt_pct(value: Any, *, signed: bool = False, digits: int = 1) -> str:
    if value is None or isinstance(value, bool):
        return NA
    if digits == 1 and 0 < abs(value) < 0.1:
        digits = 2
    text = f"{abs(value):.{digits}f}%"
    if signed:
        return ("+" if value > 0 else ("-" if value < 0 else "")) + text
    return ("-" if value < 0 else "") + text


def fmt_day(iso_day: str | None) -> str:
    if not iso_day:
        return NA
    try:
        d = date.fromisoformat(iso_day)
    except ValueError:
        return NA
    return f"{d.day} {d.strftime('%b')}"


def fmt_full_day(iso_day: str | None) -> str:
    if not iso_day:
        return NA
    try:
        d = date.fromisoformat(iso_day)
    except ValueError:
        return NA
    return f"{WEEKDAYS[d.weekday()][:3]} {d.day} {d.strftime('%b %Y')}"


def trend_color(value: Any) -> str:
    if value is None or value == 0:
        return NEUTRAL
    return GOOD if value > 0 else BAD


# --------------------------------------------------------------------------- #
# document class                                                              #
# --------------------------------------------------------------------------- #


class SocialReportPdf(FPDF):
    def __init__(self, month_label: str):
        super().__init__(format="A4")
        self.set_auto_page_break(auto=False)
        self.set_margins(M, M, M)
        self.month_label = month_label
        self.is_cover = True
        self.accent = COLORS["primary"]
        self.running_title = "Monthly Social Report"

    def header(self):
        if self.is_cover:
            return
        self.set_fill_color(*_hex(self.accent))
        self.rect(0, 0, 210, 2.2, style="F")
        if LOGO_PATH.exists():
            try:
                self.image(str(LOGO_PATH), x=M, y=6.2, h=6.0)
            except Exception:  # noqa: BLE001 - a bad logo must never break the report
                pass
        self.set_font(PDF_FONT_FAMILY, size=8.5)
        self.set_text_color(*_hex(COLORS["muted"]))
        self.set_xy(M, 7.4)
        self.cell(CW, 4.5, f"{self.running_title}  |  {self.month_label}", align="R")
        self.set_draw_color(*_hex(COLORS["divider"]))
        self.set_line_width(0.25)
        self.line(M, 14.2, M + CW, 14.2)
        self.set_text_color(*_hex(COLORS["ink"]))

    def footer(self):
        if self.is_cover:
            return
        self.set_draw_color(*_hex(COLORS["divider"]))
        self.set_line_width(0.25)
        self.line(M, 284.0, M + CW, 284.0)
        self.set_font(PDF_FONT_FAMILY, size=8)
        self.set_text_color(*_hex(COLORS["muted"]))
        self.set_xy(M, 285.6)
        self.cell(CW / 2, 4.5, f"{BRAND_NAME}  |  own accounts only  |  figures calculated from stored data", align="L")
        self.cell(CW / 2, 4.5, f"Page {self.page_no()} of {{nb}}", align="R")
        self.set_text_color(*_hex(COLORS["ink"]))


# --------------------------------------------------------------------------- #
# drawing primitives                                                          #
# --------------------------------------------------------------------------- #


def _text(pdf: FPDF, x: float, y: float, w: float, s: str, *, size: float = 9.5,
          color: str = COLORS["ink"], align: str = "L", h: float | None = None) -> None:
    """One line, clamped to the width with an ellipsis."""
    pdf.set_font(PDF_FONT_FAMILY, size=size)
    pdf.set_text_color(*_hex(color))
    line = _clamp_lines(pdf, _safe_ad_text(pdf, s, 400), w, size, 1)[0]
    pdf.set_xy(x, y)
    pdf.cell(w, h or size * 0.5, line, align=align)


def _para(pdf: FPDF, x: float, y: float, w: float, s: str, *, size: float = 9.5,
          color: str = COLORS["ink"], line_h: float | None = None, max_lines: int = 6,
          safe: bool = True) -> float:
    """A wrapped paragraph clamped to max_lines. Returns the y below it."""
    line_h = line_h or size * 0.52
    pdf.set_font(PDF_FONT_FAMILY, size=size)
    pdf.set_text_color(*_hex(color))
    text = _safe_ad_text(pdf, s, 900) if safe else s
    lines = _clamp_lines(pdf, text, w, size, max_lines)
    for index, line in enumerate(lines):
        pdf.set_xy(x, y + index * line_h)
        pdf.cell(w, line_h, line)
    return y + len(lines) * line_h


def _para_height(pdf: FPDF, w: float, s: str, *, size: float = 9.5,
                 line_h: float | None = None, max_lines: int = 6) -> float:
    line_h = line_h or size * 0.52
    pdf.set_font(PDF_FONT_FAMILY, size=size)
    lines = _clamp_lines(pdf, _safe_ad_text(pdf, s, 900), w, size, max_lines)
    return len(lines) * line_h


def _rect(pdf: FPDF, x: float, y: float, w: float, h: float, fill: str, border: str | None = None) -> None:
    pdf.set_fill_color(*_hex(fill))
    if border:
        pdf.set_draw_color(*_hex(border))
        pdf.set_line_width(0.25)
        pdf.rect(x, y, w, h, style="FD")
    else:
        pdf.rect(x, y, w, h, style="F")


def _card(pdf: FPDF, x: float, y: float, w: float, h: float, fill: str = COLORS["surface"]) -> None:
    _rect(pdf, x, y, w, h, fill, COLORS["divider"])


def _heading(pdf: SocialReportPdf, title: str, subtitle: str | None = None, *, y: float = TOP) -> float:
    _text(pdf, M, y, CW, title, size=19, color=pdf.accent, h=9)
    y += 9.5
    if subtitle:
        y = _para(pdf, M, y, CW, subtitle, size=9.5, color=COLORS["muted"], max_lines=2) + 1.0
    pdf.set_draw_color(*_hex(COLORS["divider"]))
    pdf.set_line_width(0.3)
    pdf.line(M, y + 1.0, M + CW, y + 1.0)
    return y + 6.0


def _pill(pdf: FPDF, x: float, y: float, s: str, *, bg: str, fg: str, size: float = 7.5,
          h: float = 5.0, pad: float = 2.4, align_right_to: float | None = None) -> float:
    pdf.set_font(PDF_FONT_FAMILY, size=size)
    w = pdf.get_string_width(s) + pad * 2
    if align_right_to is not None:
        x = align_right_to - w
    _rect(pdf, x, y, w, h, bg)
    pdf.set_text_color(*_hex(fg))
    pdf.set_xy(x, y + 0.2)
    pdf.cell(w, h - 0.4, s, align="C")
    pdf.set_text_color(*_hex(COLORS["ink"]))
    return w


def _kpi_tile(pdf: FPDF, x: float, y: float, w: float, h: float, label: str, value: str,
              sub: str | None = None, *, sub_color: str = COLORS["muted"],
              accent: str | None = None, value_size: float = 20) -> None:
    _card(pdf, x, y, w, h)
    if accent:
        _rect(pdf, x, y, 1.6, h, accent)
    _text(pdf, x + 5, y + 4.2, w - 8, label.upper(), size=7.2, color=COLORS["muted"], h=4)
    _text(pdf, x + 5, y + 10.5, w - 8, value, size=value_size, color=COLORS["ink"], h=value_size * 0.5)
    if sub:
        _text(pdf, x + 5, y + h - 7.4, w - 8, sub, size=8, color=sub_color, h=4.5)


def _caption(pdf: FPDF, x: float, y: float, w: float, s: str) -> float:
    """The plain-language line that sits under a chart."""
    _rect(pdf, x, y, w, 0.01, COLORS["background"])
    bottom = _para(pdf, x, y, w, s, size=9, color=COLORS["ink"], max_lines=3)
    return bottom + 2.0


# ------------------------------- charts ------------------------------------ #


def _line_chart(pdf: FPDF, x: float, y: float, w: float, h: float,
                series: list[tuple[str, float]], color: str, *, month_days: int,
                month_start: date, unit_word: str) -> None:
    """Daily line chart across the whole month. Gaps stay gaps: we only join real readings."""
    _card(pdf, x, y, w, h)
    if len(series) < 2:
        _text(pdf, x, y + h / 2 - 3, w, "Not enough daily readings this month to draw a line",
              size=9, color=COLORS["muted"], align="C", h=6)
        return
    pad_l, pad_r, pad_t, pad_b = 22.0, 8.0, 7.0, 9.0
    px, py = x + pad_l, y + pad_t
    pw, ph = w - pad_l - pad_r, h - pad_t - pad_b
    values = [v for _, v in series]
    lo, hi = min(values), max(values)
    if hi == lo:
        lo, hi = lo - 1, hi + 1
    span = hi - lo
    lo -= span * 0.12
    hi += span * 0.12
    span = hi - lo

    # horizontal gridlines with labels
    pdf.set_draw_color(*_hex(COLORS["divider"]))
    pdf.set_line_width(0.15)
    for i in range(4):
        gy = py + ph * i / 3
        pdf.line(px, gy, px + pw, gy)
        label_val = hi - span * i / 3
        _text(pdf, x + 1.5, gy - 1.6, pad_l - 3, f"{int(round(label_val)):,}", size=7.4,
              color=COLORS["muted"], align="R", h=3.2)

    def point(day: str, value: float) -> tuple[float, float]:
        d = (date.fromisoformat(day) - month_start).days
        fx = px + pw * (d / max(month_days - 1, 1))
        fy = py + ph - (value - lo) / span * ph
        return fx, fy

    coords = [point(d, v) for d, v in series]
    # soft area under the line
    pdf.set_fill_color(*_tint(color, 0.88))
    poly = [(coords[0][0], py + ph)] + coords + [(coords[-1][0], py + ph)]
    pdf.polygon(poly, style="F")
    pdf.set_draw_color(*_hex(color))
    pdf.set_line_width(0.7)
    for a, b in zip(coords, coords[1:]):
        pdf.line(a[0], a[1], b[0], b[1])
    pdf.set_fill_color(*_hex(color))
    for cx, cy in (coords[0], coords[-1]):
        pdf.ellipse(cx - 1.1, cy - 1.1, 2.2, 2.2, style="F")
    pdf.set_line_width(0.2)

    # x axis: first, middle, last day of the month
    for label_day in (1, (month_days // 2) + 1, month_days):
        d = date.fromordinal(month_start.toordinal() + label_day - 1)
        fx = px + pw * ((label_day - 1) / max(month_days - 1, 1))
        _text(pdf, fx - 8, y + h - 6.6, 16, f"{d.day} {d.strftime('%b')}", size=7,
              color=COLORS["muted"], align="C", h=3.4)


def _tint(hex_color: str, amount: float) -> tuple[int, int, int]:
    r, g, b = _hex(hex_color)
    return tuple(int(c + (255 - c) * amount) for c in (r, g, b))  # type: ignore[return-value]


def _hbars(pdf: FPDF, x: float, y: float, w: float, rows: list[tuple[str, float | None, str, str]], *,
           label_w: float = 46.0, row_h: float = 8.2, value_w: float = 34.0,
           scale_max: float | None = None) -> float:
    """Horizontal bars. rows = (label, value, value_text, color). None values draw no bar.

    ``scale_max`` fixes the full-bar value (100 for scores) so bars are honest; without it
    the largest value fills the bar, which suits counts."""
    known = [abs(v) for _, v, _, _ in rows if v is not None]
    top = scale_max if scale_max else (max(known) if known else 0)
    bar_w = w - label_w - value_w
    for index, (label, value, value_text, color) in enumerate(rows):
        ry = y + index * row_h
        _text(pdf, x, ry + 1.4, label_w - 2, label, size=8.8, color=COLORS["ink"], h=4.6)
        _rect(pdf, x + label_w, ry + 1.4, bar_w, 4.4, COLORS["surface_sunken"])
        if value is not None and top > 0:
            _rect(pdf, x + label_w, ry + 1.4, max(bar_w * min(abs(value) / top, 1.0), 0.8), 4.4, color)
        _text(pdf, x + label_w + bar_w + 2, ry + 1.4, value_w - 2, value_text, size=8.8,
              color=COLORS["ink"] if value is not None else COLORS["muted"], h=4.6)
    return y + len(rows) * row_h


# --------------------------------------------------------------------------- #
# thumbnails                                                                  #
# --------------------------------------------------------------------------- #


def _normalise_image(raw: bytes) -> bytes | None:
    try:
        from PIL import Image

        image = Image.open(io.BytesIO(raw)).convert("RGB")
        image.thumbnail((240, 240))
        out = io.BytesIO()
        image.save(out, format="JPEG", quality=82)
        return out.getvalue()
    except Exception:  # noqa: BLE001 - a broken image only shows a neutral tile
        return None


def fetch_thumbnail(url: str | None) -> bytes | None:
    """Best-effort download of a public thumbnail URL, re-encoded as a small JPEG. None on any problem."""
    if not url or not str(url).lower().startswith(("http://", "https://")):
        return None
    try:
        import requests

        response = requests.get(url, timeout=8, stream=True)
        if response.status_code != 200:
            return None
        raw = b""
        for chunk in response.iter_content(65536):
            raw += chunk
            if len(raw) > THUMB_MAX_BYTES:
                return None
        return _normalise_image(raw)
    except Exception:  # noqa: BLE001
        return None


def fetch_post_thumbnail(post: dict) -> bytes | None:
    """The post's cached preview from our private storage (by key) first, then its public URL."""
    key = post.get("thumbnail_key")
    if key:
        try:
            from storage import s3

            if s3.is_configured():
                with tempfile.TemporaryDirectory(prefix="social-thumb-") as tmp:
                    target = Path(tmp) / "thumb"
                    s3.download_file(key, target)
                    raw = target.read_bytes()
                if len(raw) <= THUMB_MAX_BYTES:
                    got = _normalise_image(raw)
                    if got:
                        return got
        except Exception:  # noqa: BLE001 - fall through to the public URL
            logger.debug("stored thumbnail unavailable for %s", key, exc_info=True)
    return fetch_thumbnail(post.get("thumbnail_url"))


def _draw_thumb(pdf: FPDF, x: float, y: float, size: float, data: bytes | None, label: str, color: str) -> None:
    if data:
        try:
            from PIL import Image

            image = Image.open(io.BytesIO(data))
            iw, ih = image.size
            # centre-crop to a square so every tile is the same size
            side = min(iw, ih)
            left, top = (iw - side) // 2, (ih - side) // 2
            square = image.crop((left, top, left + side, top + side))
            buf = io.BytesIO()
            square.save(buf, format="JPEG", quality=85)
            buf.seek(0)
            pdf.image(buf, x=x, y=y, w=size, h=size)
            pdf.set_draw_color(*_hex(COLORS["divider"]))
            pdf.set_line_width(0.2)
            pdf.rect(x, y, size, size)
            return
        except Exception:  # noqa: BLE001
            pass
    _rect(pdf, x, y, size, size, _hex_str(_tint(color, 0.86)))
    _text(pdf, x, y + size / 2 - 2, size, label, size=7, color=color, align="C", h=4)


def _hex_str(rgb: tuple[int, int, int]) -> str:
    return "#%02X%02X%02X" % rgb


# --------------------------------------------------------------------------- #
# sections                                                                    #
# --------------------------------------------------------------------------- #


class Ctx:
    """Everything a section needs, plus the page numbers learned in pass one."""

    def __init__(self, data: dict, narrative: dict, thumbs: dict[str, bytes | None], toc: dict[str, int]):
        self.data = data
        self.n = narrative
        self.thumbs = thumbs
        self.toc = toc
        self.pages: dict[str, int] = {}
        self.tracked = [p for p in PLATFORMS if data["platforms"][p].get("tracked")]
        self.month_start = date(int(data["month"][:4]), int(data["month"][5:]), 1)


def _new_page(pdf: SocialReportPdf, ctx: Ctx, key: str | None, *, accent: str = COLORS["primary"],
              title: str = "Monthly Social Report") -> None:
    pdf.is_cover = False
    pdf.accent = accent
    pdf.running_title = title
    pdf.add_page()
    if key:
        ctx.pages[key] = pdf.page_no()


def _computed_headline(data: dict) -> str:
    cross = data["cross_platform"]
    if cross["total_gain"] is None:
        return f"Audience data was not available for {data['month_label']}; post results are shown below."
    direction = "grew" if cross["total_gain"] >= 0 else "fell"
    sentence = (f"Across the platforms with data, our audience {direction} by "
                f"{abs(cross['total_gain']):,} in {data['month_label']}")
    best = cross.get("best_gain_platform")
    if best:
        sentence += f", led by {PLATFORM_LABELS[best]}"
    return sentence + "."


def _render_cover(pdf: SocialReportPdf, ctx: Ctx) -> None:
    d = ctx.data
    pdf.is_cover = True
    ctx.pages["cover"] = 1
    pdf.add_page()
    _rect(pdf, 0, 0, 210, 297, COLORS["background"])
    _rect(pdf, 0, 0, 210, 5, COLORS["primary"])
    if LOGO_PATH.exists():
        try:
            pdf.image(str(LOGO_PATH), x=M, y=24, h=16)
        except Exception:  # noqa: BLE001
            pass
    _text(pdf, M, 62, CW, "MONTHLY SOCIAL REPORT", size=11, color=COLORS["bronze"], h=6)
    _text(pdf, M, 70, CW, d["month_label"], size=38, color=COLORS["primary"], h=18)
    _para(pdf, M, 94, CW, "How our own Facebook, Instagram, YouTube and TikTok accounts performed: "
          "audience growth, top posts, what worked and what to do next.",
          size=12, color=COLORS["muted"], line_h=6.2, max_lines=3)

    # platform colour strip
    x = M
    seg = CW / 4
    for p in PLATFORMS:
        _rect(pdf, x, 116, seg - 1.5, 2.2, PLATFORM_COLORS[p])
        _text(pdf, x, 119.5, seg - 1.5, PLATFORM_LABELS[p], size=8.5, color=COLORS["muted"], h=4.5)
        x += seg

    # contents
    _text(pdf, M, 140, CW, "In this report", size=13, color=COLORS["primary"], h=7)
    pdf.set_draw_color(*_hex(COLORS["divider"]))
    pdf.line(M, 148.5, M + CW, 148.5)
    entries = [("summary", "Summary of the month"), ("compare", "Platforms side by side")]
    for p in ctx.tracked:
        entries.append((f"{p}_overview", f"{PLATFORM_LABELS[p]}: audience and posting"))
        entries.append((f"{p}_top", f"{PLATFORM_LABELS[p]}: top 10 posts"))
    entries += [("patterns", "What works: formats and posting times"),
                ("lower", "Lowest performing posts"),
                ("targets", "Targets and imported numbers"),
                ("next", "Next month: what to do"),
                ("method", "How the numbers are calculated")]
    y = 152.0
    for key, label in entries:
        if key not in ctx.toc:
            continue
        _text(pdf, M, y, CW - 20, label, size=10, color=COLORS["ink"], h=5)
        _text(pdf, M + CW - 18, y, 18, str(ctx.toc[key]), size=10, color=COLORS["muted"], align="R", h=5)
        pdf.set_draw_color(*_hex(COLORS["divider"]))
        pdf.set_line_width(0.15)
        pdf.line(M, y + 6.2, M + CW, y + 6.2)
        y += 7.4

    _text(pdf, M, 276, CW, f"Generated {d['generated_at']} (Sri Lanka time)  |  "
          "All figures come from stored data, none are estimated.", size=8.5, color=COLORS["muted"], h=4.5)


def _render_summary(pdf: SocialReportPdf, ctx: Ctx) -> None:
    d, n = ctx.data, ctx.n
    _new_page(pdf, ctx, "summary")
    y = _heading(pdf, "Summary of the month", f"{d['month_label']}  |  own accounts only")

    headline = n.get("headline") or _computed_headline(d)
    box_h = _para_height(pdf, CW - 14, headline, size=13.5, line_h=6.4, max_lines=3) + 10
    _rect(pdf, M, y, CW, box_h, COLORS["bronze_light"])
    _rect(pdf, M, y, 2.0, box_h, COLORS["bronze"])
    _para(pdf, M + 7, y + 5, CW - 14, headline, size=13.5, line_h=6.4, max_lines=3)
    y += box_h + 7

    # one tile per platform: audience now, change this month
    tw = (CW - GAP) / 2
    th = 33.0
    for index, p in enumerate(PLATFORMS):
        block = d["platforms"][p]
        tx = M + (index % 2) * (tw + GAP)
        ty = y + (index // 2) * (th + 5)
        word = block["audience_word"].capitalize()
        f = block.get("followers") if block.get("tracked") else None
        if not block.get("tracked"):
            _kpi_tile(pdf, tx, ty, tw, th, f"{PLATFORM_LABELS[p]} {word}", NA,
                      "This account is not tracked", accent=PLATFORM_COLORS[p])
        elif not f:
            _kpi_tile(pdf, tx, ty, tw, th, f"{PLATFORM_LABELS[p]} {word}", NA,
                      "No readings this month", accent=PLATFORM_COLORS[p])
        else:
            sub = f"{fmt_signed(f['gain'])} this month  ({fmt_pct(f['gain_pct'], signed=True)})"
            _kpi_tile(pdf, tx, ty, tw, th, f"{PLATFORM_LABELS[p]} {word}", fmt_int(f["end"]), sub,
                      sub_color=trend_color(f["gain"]), accent=PLATFORM_COLORS[p])
    y += 2 * th + 5 + 7

    # the month at a glance: three real totals in one strip
    cross = d["cross_platform"]
    interactions = [r["interactions"] for r in cross["rows"] if r["interactions"] is not None]
    glance = [
        ("Posts published", fmt_int(d["total_posts"]), COLORS["ink"]),
        ("Likes, comments and shares", fmt_int(sum(interactions)) if interactions else NA, COLORS["ink"]),
        ("Audience change, all platforms",
         fmt_signed(cross["total_gain"]) if cross["total_gain"] is not None else NA,
         trend_color(cross["total_gain"])),
    ]
    _card(pdf, M, y, CW, 19)
    cell = CW / 3
    for index, (lab, val, col) in enumerate(glance):
        gx = M + index * cell
        if index:
            pdf.set_draw_color(*_hex(COLORS["divider"]))
            pdf.set_line_width(0.25)
            pdf.line(gx, y + 3, gx, y + 16)
        _text(pdf, gx + 5, y + 3.2, cell - 8, lab.upper(), size=7, color=COLORS["muted"], h=3.6)
        _text(pdf, gx + 5, y + 8.6, cell - 8, val, size=15, color=col if val != NA else COLORS["muted"], h=7.5)
    y += 19 + 8

    # wins and concerns
    col_w = (CW - GAP) / 2
    wins = n.get("wins") or []
    concerns = n.get("concerns") or []
    if n.get("status") == "unavailable":
        note = ("The written commentary could not be generated for this report. "
                "Every number in it is still calculated from the stored data.")
        _rect(pdf, M, y, CW, 16, COLORS["surface_sunken"])
        _para(pdf, M + 5, y + 4.5, CW - 10, note, size=9, color=COLORS["muted"], max_lines=3)
        y += 22
    else:
        bottoms = []
        for col, (title, items, color, bg) in enumerate((("What went well", wins, GOOD, GOOD_BG),
                                                         ("Needs attention", concerns, BAD, BAD_BG))):
            cx = M + col * (col_w + GAP)
            _rect(pdf, cx, y, col_w, 6.6, bg)
            _text(pdf, cx + 3, y + 1.0, col_w - 6, title.upper(), size=7.6, color=color, h=4.6)
            cy = y + 10.0
            if not items:
                _para(pdf, cx + 1, cy, col_w - 2, "Nothing to flag this month." if col else
                      "No standout wins were identified.", size=9.2, color=COLORS["muted"], max_lines=2)
            for item in items[:4]:
                _rect(pdf, cx + 1, cy + 1.6, 1.6, 1.6, color)
                bottom = _para(pdf, cx + 5, cy, col_w - 6, item, size=9.2, line_h=4.7, max_lines=4)
                cy = bottom + 2.8
            bottoms.append(cy)
        y = max(bottoms) + 8

    # reading guide: sits right under the content, never floating
    y = max(y, 190.0)
    _text(pdf, M, y, CW, "How to read this report", size=10.5, color=COLORS["primary"], h=5.5)
    guide = ("Audience means followers (subscribers on YouTube). A change is measured from the last reading "
             "before the month began to the last reading inside it. Post score runs from 0 to 100 and compares "
             "a post with other posts of the same format on the same platform this month. Where a platform does "
             "not report a number, the report says Not available instead of showing zero.")
    _para(pdf, M, y + 7, CW, guide, size=9, color=COLORS["muted"], line_h=4.6, max_lines=5)


def _render_compare(pdf: SocialReportPdf, ctx: Ctx) -> None:
    d = ctx.data
    _new_page(pdf, ctx, "compare")
    y = _heading(pdf, "Platforms side by side",
                 "The same four measures for every platform, so growth and activity can be compared at a glance.")
    rows = d["cross_platform"]["rows"]
    if not rows:
        _text(pdf, M, y, CW, "No tracked platforms had data for this month.", size=10, color=COLORS["muted"])
        return

    # table
    heads = ["Platform", "Audience now", "Change", "Posts", "Interactions"]
    widths = [38, 38, 38, 24, 40]
    x = M
    _rect(pdf, M, y, CW, 8, COLORS["surface_sunken"])
    for hname, wcol in zip(heads, widths):
        _text(pdf, x + 3, y + 1.6, wcol - 4, hname.upper(), size=7.4, color=COLORS["muted"],
              align="L" if hname == "Platform" else "R", h=4.6)
        x += wcol
    y += 8
    for r in rows:
        _card(pdf, M, y, CW, 12)
        _rect(pdf, M, y, 1.6, 12, PLATFORM_COLORS[r["platform"]])
        cells = [
            r["label"],
            fmt_int(r["audience"]),
            (f"{fmt_signed(r['gain'])}  ({fmt_pct(r['gain_pct'], signed=True)})"
             if r["gain"] is not None else NA),
            fmt_int(r["posts"]),
            fmt_int(r["interactions"]),
        ]
        x = M
        for index, (cell, wcol) in enumerate(zip(cells, widths)):
            color = trend_color(r["gain"]) if index == 2 else COLORS["ink"]
            if cell == NA:
                color = COLORS["muted"]
            _text(pdf, x + 3, y + 3.4, wcol - 4, cell, size=9.5, color=color,
                  align="L" if index == 0 else "R", h=5)
            x += wcol
        y += 12
    y += 4
    _text(pdf, M, y, CW, "Interactions are likes, comments and shares on posts published this month.",
          size=8, color=COLORS["muted"], h=4)
    y += 12

    # audience change bars
    _text(pdf, M, y, CW, "Audience change this month", size=12, color=COLORS["primary"], h=6.5)
    y += 9
    bars = [(r["label"], r["gain"], fmt_signed(r["gain"]) if r["gain"] is not None else NA,
             PLATFORM_COLORS[r["platform"]]) for r in rows]
    y = _hbars(pdf, M, y, CW, bars, label_w=34, value_w=36)
    y += 3
    cross = d["cross_platform"]
    if cross["total_gain"] is None:
        cap = "No platform had audience readings this month, so audience change cannot be compared."
    else:
        part = f"Together the platforms with data changed by {fmt_signed(cross['total_gain'])} this month."
        if cross["platforms_with_gain_data"] < len(rows):
            part += f" {len(rows) - cross['platforms_with_gain_data']} platform(s) had no readings and are left out."
        if cross.get("best_gain_platform"):
            part += f" {PLATFORM_LABELS[cross['best_gain_platform']]} grew the most."
        cap = part
    y = _caption(pdf, M, y, CW, cap) + 6

    # posts per platform
    _text(pdf, M, y, CW, "Posts published this month", size=12, color=COLORS["primary"], h=6.5)
    y += 9
    bars = [(r["label"], float(r["posts"]), fmt_int(r["posts"]), PLATFORM_COLORS[r["platform"]]) for r in rows]
    _hbars(pdf, M, y, CW, bars, label_w=34, value_w=36)


def _platform_fallback_summary(block: dict, d: dict) -> str:
    f = block.get("followers")
    stats = block["stats"]
    parts = []
    word = block["audience_word"]
    if f:
        verb = "grew" if f["gain"] >= 0 else "fell"
        parts.append(f"{word.capitalize()} {verb} by {abs(f['gain']):,} to {f['end']:,}.")
    else:
        parts.append(f"No {word[:-1]} readings were available this month.")
    if stats["posts"]:
        parts.append(f"{stats['posts']} post(s) were published.")
    else:
        parts.append("No posts were published this month.")
    return " ".join(parts)


def _posts_sub(block: dict, d: dict) -> str:
    change = block.get("posts_change_pct")
    if change is None:
        return f"no {d['previous_month_label']} posts to compare"
    return f"{fmt_pct(change, signed=True)} vs {d['previous_month_label']}"


def _render_platform_overview(pdf: SocialReportPdf, ctx: Ctx, platform: str) -> None:
    d, n = ctx.data, ctx.n
    block = d["platforms"][platform]
    color = PLATFORM_COLORS[platform]
    label = PLATFORM_LABELS[platform]
    word = block["audience_word"]
    _new_page(pdf, ctx, f"{platform}_overview", accent=color, title=f"{label}  |  Monthly Social Report")
    accounts = ", ".join(block.get("accounts") or [])
    y = _heading(pdf, f"{label}: audience and posting",
                 f"Account: {accounts}" if accounts else None)
    f = block.get("followers")
    stats = block["stats"]

    # three tiles
    tw = (CW - 2 * 4.0) / 3
    th = 29.0
    if f:
        tiles = [
            (f"{word.capitalize()} now", fmt_int(f["end"]), f"on {fmt_day(f['end_at'])}", COLORS["muted"]),
            ("Change this month", fmt_signed(f["gain"]), fmt_pct(f["gain_pct"], signed=True), trend_color(f["gain"])),
            ("Posts published", fmt_int(stats["posts"]), _posts_sub(block, d), COLORS["muted"]),
        ]
    else:
        tiles = [
            (f"{word.capitalize()} now", NA, "no readings this month", COLORS["muted"]),
            ("Change this month", NA, "needs two readings", COLORS["muted"]),
            ("Posts published", fmt_int(stats["posts"]), _posts_sub(block, d), COLORS["muted"]),
        ]
    for index, (lab, val, sub, sc) in enumerate(tiles):
        _kpi_tile(pdf, M + index * (tw + 4.0), y, tw, th, lab, val, sub, sub_color=sc,
                  accent=color, value_size=18)
    y += th + 7

    # chart
    _text(pdf, M, y, CW, f"{word.capitalize()} day by day", size=12, color=COLORS["primary"], h=6.5)
    y += 8.5
    series = f["series"] if f else []
    ch = 58.0 if len(series) >= 2 else 22.0
    _line_chart(pdf, M, y, CW, ch, series, color, month_days=d["days_in_month"],
                month_start=ctx.month_start, unit_word=word)
    y += ch + 3

    if f:
        if f["start_basis"] == "previous_reading":
            basis = f"measured from the reading on {fmt_day(f['start_at'])} ({f['start']:,})"
        else:
            basis = (f"measured from the first reading of the month on {fmt_day(f['start_at'])} "
                     f"({f['start']:,}); there was no earlier reading")
        cap = (f"{word.capitalize()} {'grew' if f['gain'] >= 0 else 'fell'} by {abs(f['gain']):,} "
               f"({fmt_pct(f['gain_pct'], signed=True)}), {basis}. ")
        jump = f.get("biggest_single_day_gain")
        if jump:
            cap += f"The biggest one-day rise was {fmt_signed(jump['change'])} on {fmt_day(jump['day'])}. "
        prev = block.get("previous_followers")
        if prev:
            cap += f"Last month the change was {fmt_signed(prev['gain'])}."
        else:
            cap += "Last month's change is not available."
    else:
        cap = (f"No {word[:-1]} reading was stored for this account during {d['month_label']}, "
               "so no growth figure is shown.")
    y = _caption(pdf, M, y, CW, cap) + 5

    # summary
    summary = (n.get("platform_summaries") or {}).get(platform) or _platform_fallback_summary(block, d)
    sh = _para_height(pdf, CW - 12, summary, size=10, line_h=5.1, max_lines=4) + 9
    _rect(pdf, M, y, CW, sh, COLORS["surface_sunken"])
    _rect(pdf, M, y, 1.8, sh, color)
    _para(pdf, M + 6, y + 4.5, CW - 12, summary, size=10, line_h=5.1, max_lines=4)
    y += sh + 8

    # format table + totals
    _text(pdf, M, y, CW, "Posts by format", size=12, color=COLORS["primary"], h=6.5)
    y += 9
    if not stats["formats"]:
        _text(pdf, M, y, CW, "No posts were published this month.", size=9.5, color=COLORS["muted"])
        return
    heads = ["Format", "Posts", "Typical reach", "Avg score"]
    widths = [58, 30, 50, 40]
    _rect(pdf, M, y, CW, 7.4, COLORS["surface_sunken"])
    x = M
    for hname, wcol in zip(heads, widths):
        _text(pdf, x + 3, y + 1.4, wcol - 5, hname.upper(), size=7.2, color=COLORS["muted"],
              align="L" if hname == "Format" else "R", h=4.4)
        x += wcol
    y += 7.4
    for row in stats["formats"][:5]:
        pdf.set_draw_color(*_hex(COLORS["divider"]))
        pdf.set_line_width(0.15)
        pdf.line(M, y + 8.2, M + CW, y + 8.2)
        reach = fmt_int(row["median_reach"])
        if row["median_reach"] is not None:
            reach += " views" if row["reach_is_views"] else " likes+comments"
        cells = [row["format_label"], fmt_int(row["posts"]), reach,
                 f"{row['avg_score']:.0f} / 100" if row["avg_score"] is not None else NA]
        x = M
        for index, (cell, wcol) in enumerate(zip(cells, widths)):
            _text(pdf, x + 3, y + 1.8, wcol - 5, cell, size=9.2,
                  color=COLORS["muted"] if cell == NA else COLORS["ink"],
                  align="L" if index == 0 else "R", h=5)
            x += wcol
        y += 8.2
    y += 3
    parts = []
    if stats["total_views"] is not None:
        parts.append(f"Posts with a view count were watched {stats['total_views']:,} times in total.")
    if stats["total_interactions"] is not None:
        parts.append(f"They earned {stats['total_interactions']:,} likes, comments and shares.")
    if stats["interaction_rate"] is not None:
        parts.append(f"That is {fmt_pct(stats['interaction_rate'] * 100, digits=2)} of views.")
    if parts:
        _para(pdf, M, y, CW, " ".join(parts), size=9, color=COLORS["muted"], max_lines=3)


def _metric_lines(p: dict) -> list[str]:
    """Right-hand metric lines for a post: only values the platform reported."""
    lines = []
    if p["views"] is not None:
        lines.append(f"Views {p['views']:,}")
    pair = []
    if p["likes"] is not None:
        pair.append(f"Likes {p['likes']:,}")
    if p["comments"] is not None:
        pair.append(f"Comments {p['comments']:,}")
    if pair:
        lines.append("   ".join(pair))
    pair = []
    if p["shares"]:
        pair.append(f"Shares {p['shares']:,}")
    if p["saves"]:
        pair.append(f"Saves {p['saves']:,}")
    if pair:
        lines.append("   ".join(pair))
    return lines or ["No metrics reported"]


def _render_top_posts(pdf: SocialReportPdf, ctx: Ctx, platform: str) -> None:
    d, n = ctx.data, ctx.n
    block = d["platforms"][platform]
    color = PLATFORM_COLORS[platform]
    label = PLATFORM_LABELS[platform]
    _new_page(pdf, ctx, f"{platform}_top", accent=color, title=f"{label}  |  Monthly Social Report")
    top = block["top_posts"]
    sub = f"Ranked by post score (0-100) out of {block['ranked_posts']} scored post(s) this month."
    y = _heading(pdf, f"{label}: top {len(top) or 10} posts", sub)
    if not top:
        _text(pdf, M, y, CW, "No posts with metrics were found for this month.", size=10, color=COLORS["muted"])
        return

    row_h, gap = 21.4, 0.8
    for p in top:
        _card(pdf, M, y, CW, row_h)
        # rank
        pdf.set_fill_color(*_hex(color))
        pdf.ellipse(M + 3, y + row_h / 2 - 4, 8, 8, style="F")
        _text(pdf, M + 3, y + row_h / 2 - 2.4, 8, str(p["rank"]), size=9.5, color="#FFFFFF", align="C", h=4.8)
        # thumbnail
        _draw_thumb(pdf, M + 14, y + 1.7, 18, ctx.thumbs.get(str(p["id"])), p["format_label"], color)
        # text block
        tx, tw = M + 36, 86.0
        meta = f"{p['format_label']}  |  {fmt_full_day(p['posted_on'])}"
        _text(pdf, tx, y + 2.2, tw, meta, size=8, color=COLORS["muted"], h=4)
        caption = p["caption"] or "No caption"
        _text(pdf, tx, y + 7.0, tw, caption, size=9.2, color=COLORS["ink"], h=4.6)
        note = (n.get("post_notes") or {}).get(str(p["id"]))
        if note:
            _para(pdf, tx, y + 12.2, tw, note, size=7.8, color=COLORS["muted"], line_h=3.6, max_lines=2)
        # right column
        rx, rw = M + CW - 52, 49.0
        if p["score"] is not None:
            _pill(pdf, 0, y + 2.4, f"Score {p['score']:.0f}", bg=_hex_str(_tint(color, 0.85)), fg=color,
                  align_right_to=M + CW - 3)
        for i, line in enumerate(_metric_lines(p)[:3]):
            _text(pdf, rx, y + 8.6 + i * 4.0, rw, line, size=7.8 if i else 8.8,
                  color=COLORS["ink"] if i == 0 else COLORS["muted"], align="R", h=4)
        y += row_h + gap
    if block["unranked_posts"]:
        _text(pdf, M, y + 1, CW,
              f"{block['unranked_posts']} post(s) this month had no reported metrics and could not be ranked.",
              size=8, color=COLORS["muted"], h=4)


def _render_patterns(pdf: SocialReportPdf, ctx: Ctx) -> None:
    d = ctx.data
    _new_page(pdf, ctx, "patterns")
    y = _heading(pdf, "What works: formats and posting times",
                 "Average post score (0 to 100) across all platforms. Higher means the post beat more of its peers.")
    fc = d["format_comparison"]
    _text(pdf, M, y, CW, "Which format scored best", size=12, color=COLORS["primary"], h=6.5)
    y += 9
    if not fc["available"]:
        _para(pdf, M, y, CW, "Only one format was published with scored results, so formats cannot be "
              "compared this month.", size=9.5, color=COLORS["muted"], max_lines=2)
        y += 12
    else:
        rows = [(f"{r['format_label']}  ({r['posts']})", r["avg_score"], f"{r['avg_score']:.0f} / 100",
                 COLORS["primary"] if r["enough"] else COLORS["faint"]) for r in fc["rows"]]
        y = _hbars(pdf, M, y, CW, rows, label_w=46, value_w=30, scale_max=100)
        lead = next((r for r in fc["rows"] if r["enough"]), None)
        thin = [r["format_label"] for r in fc["rows"] if not r["enough"]]
        cap = (f"{lead['format_label']} posts scored highest on average ({lead['avg_score']:.0f} out of 100, "
               f"{lead['posts']} posts). " if lead else "")
        if thin:
            cap += f"Grey bars rest on a single post ({', '.join(thin)}) and should be read with care."
        y = _caption(pdf, M, y + 2, CW, cap.strip()) if cap else y
    y += 8

    pt = d["patterns"]
    _text(pdf, M, y, CW, "When posts did best", size=12, color=COLORS["primary"], h=6.5)
    y += 9
    if not pt["available"]:
        _para(pdf, M, y, CW,
              f"Posting-time patterns need at least {pt['minimum']} scored posts in the month; "
              f"this month had {pt['posts_used']}, so no pattern is shown rather than a guess.",
              size=9.5, color=COLORS["muted"], max_lines=3)
        return
    rows = [(f"{r['label']}  ({r['posts']})", r["avg_score"], f"{r['avg_score']:.0f} / 100",
             COLORS["primary"] if r["enough"] else COLORS["faint"]) for r in pt["weekdays"]]
    y = _hbars(pdf, M, y, CW, rows, label_w=46, value_w=30, row_h=7.6, scale_max=100)
    bw = pt["best_weekday"]
    cap = (f"{bw['label']} had the strongest average score ({bw['avg_score']:.0f}, {bw['posts']} posts). "
           if bw else "No weekday had enough posts to call a best day. ")
    cap += "Numbers in brackets are posts published that day."
    y = _caption(pdf, M, y + 2, CW, cap) + 5
    if pt.get("day_parts"):
        _text(pdf, M, y, CW, "Time of day", size=10.5, color=COLORS["primary"], h=5.5)
        y += 8
        rows = [(f"{r['label']}  ({r['posts']})", r["avg_score"], f"{r['avg_score']:.0f} / 100",
                 COLORS["primary"] if r["enough"] else COLORS["faint"]) for r in pt["day_parts"]]
        y = _hbars(pdf, M, y, CW, rows, label_w=62, value_w=30, row_h=7.6, scale_max=100)
        bp = pt["best_day_part"]
        _caption(pdf, M, y + 2, CW,
                 (f"Posts published in the {bp['label'].split(' (')[0].lower()} scored highest "
                  f"({bp['avg_score']:.0f}, {bp['posts']} posts)." if bp
                  else "No time of day had enough posts to call a best slot."))
    else:
        _para(pdf, M, y, CW, "Post times were stored as dates only, so time of day cannot be analysed.",
              size=9, color=COLORS["muted"], max_lines=2)


def _render_lower(pdf: SocialReportPdf, ctx: Ctx) -> None:
    d = ctx.data
    _new_page(pdf, ctx, "lower")
    y = _heading(pdf, "Lowest performing posts",
                 "The three lowest-scoring posts per platform, shown only where there were enough posts "
                 "to make the comparison fair.")
    shown = False
    for p in ctx.tracked:
        block = d["platforms"][p]
        items = block["underperformers"]
        if not items:
            continue
        shown = True
        color = PLATFORM_COLORS[p]
        _rect(pdf, M, y, 1.8, 6.4, color)
        _text(pdf, M + 4.5, y + 0.4, CW, PLATFORM_LABELS[p], size=11, color=color, h=5.6)
        y += 8.4
        for it in items:
            _card(pdf, M, y, CW, 14.6)
            _text(pdf, M + 4, y + 2.0, 100, f"{it['format_label']}  |  {fmt_full_day(it['posted_on'])}",
                  size=7.8, color=COLORS["muted"], h=4)
            _text(pdf, M + 4, y + 7.4, 112, it["caption"] or "No caption", size=9, h=4.6)
            if it["score"] is not None:
                _pill(pdf, 0, y + 2.0, f"Score {it['score']:.0f}", bg=BAD_BG, fg=BAD, align_right_to=M + CW - 3)
            ml = _metric_lines(it)
            _text(pdf, M + CW - 76, y + 8.0, 73, ml[0] + (("   " + ml[1]) if len(ml) > 1 and it["views"] is not None else ""),
                  size=7.8, color=COLORS["muted"], align="R", h=4)
            y += 16.0
        y += 4
        if y > BOTTOM - 40:
            break
    if not shown:
        _para(pdf, M, y, CW, "No platform had enough scored posts this month to name lowest performers "
              "fairly (at least 8 are needed).", size=9.5, color=COLORS["muted"], max_lines=3)


def _render_targets(pdf: SocialReportPdf, ctx: Ctx) -> None:
    d = ctx.data
    _new_page(pdf, ctx, "targets")
    y = _heading(pdf, "Targets and imported numbers",
                 "Targets typed into the Social KPI tab, and private numbers imported from CSV exports.")
    _text(pdf, M, y, CW, "Audience targets", size=12, color=COLORS["primary"], h=6.5)
    y += 9
    if not d["targets"]:
        _para(pdf, M, y, CW, f"No audience targets were set for {d['month_label']}.", size=9.5,
              color=COLORS["muted"], max_lines=2)
        y += 12
    for t in d["targets"]:
        color = PLATFORM_COLORS[t["platform"]]
        _card(pdf, M, y, CW, 20)
        _rect(pdf, M, y, 1.6, 20, color)
        _text(pdf, M + 5, y + 2.4, 90, f"{t['label']} {t['metric']}", size=10, h=5)
        pct = t["pct_of_target"]
        _text(pdf, M + 5, y + 8.2, 100, f"Now {fmt_int(t['actual'])} of target {fmt_int(t['target'])}",
              size=9, color=COLORS["muted"], h=4.6)
        _text(pdf, M + CW - 60, y + 2.4, 56, fmt_pct(pct, digits=0) if pct is not None else NA,
              size=14, color=color if pct is not None else COLORS["muted"], align="R", h=7)
        _rect(pdf, M + 5, y + 14.2, CW - 10, 2.6, COLORS["surface_sunken"])
        if pct is not None:
            _rect(pdf, M + 5, y + 14.2, (CW - 10) * min(pct, 100) / 100, 2.6, color)
        y += 23
    y += 6
    _text(pdf, M, y, CW, "Imported numbers (CSV)", size=12, color=COLORS["primary"], h=6.5)
    y += 9
    imported = d["imported_metrics"]
    if not imported:
        _para(pdf, M, y, CW, "No private numbers (reach, profile visits, ad spend and similar) were "
              "imported for this month. They cannot be collected automatically, so they are left out "
              "instead of being estimated.", size=9.5, color=COLORS["muted"], max_lines=4)
        return
    _rect(pdf, M, y, CW, 7.4, COLORS["surface_sunken"])
    _text(pdf, M + 3, y + 1.4, 60, "PLATFORM", size=7.2, color=COLORS["muted"], h=4.4)
    _text(pdf, M + 55, y + 1.4, 70, "METRIC", size=7.2, color=COLORS["muted"], h=4.4)
    _text(pdf, M + CW - 53, y + 1.4, 50, "VALUE", size=7.2, color=COLORS["muted"], align="R", h=4.4)
    y += 7.4
    for r in imported:
        if y > BOTTOM - 10:
            break
        pdf.set_draw_color(*_hex(COLORS["divider"]))
        pdf.set_line_width(0.15)
        pdf.line(M, y + 8, M + CW, y + 8)
        _text(pdf, M + 3, y + 1.6, 50, r["label"], size=9.2, h=5)
        _text(pdf, M + 55, y + 1.6, 70, str(r["metric"]).replace("_", " ").capitalize(), size=9.2, h=5)
        value = f"{r['value']:,.0f}" if float(r["value"]).is_integer() else f"{r['value']:,.2f}"
        _text(pdf, M + CW - 53, y + 1.6, 50, value, size=9.2, align="R", h=5)
        y += 8


def _render_next(pdf: SocialReportPdf, ctx: Ctx) -> None:
    d, n = ctx.data, ctx.n
    _new_page(pdf, ctx, "next")
    y = _heading(pdf, "Next month: what to do",
                 f"Suggested actions for {month_label(next_month(d['month']))}, "
                 "each tied to a number in this report.")
    recs = n.get("recommendations") or []
    if not recs:
        _para(pdf, M, y, CW, "Written recommendations were not available for this report. "
              "Use the platform pages and the What works page, which are fully calculated from data.",
              size=9.5, color=COLORS["muted"], max_lines=3)
    for index, r in enumerate(recs[:5], start=1):
        h = 8 + _para_height(pdf, CW - 22, r["action"], size=11, line_h=5.4, max_lines=2) \
            + _para_height(pdf, CW - 22, r["reason"], size=9, line_h=4.6, max_lines=3) + 5
        _card(pdf, M, y, CW, h)
        pdf.set_fill_color(*_hex(COLORS["primary"]))
        pdf.ellipse(M + 4, y + 5, 8, 8, style="F")
        _text(pdf, M + 4, y + 7.2, 8, str(index), size=10, color="#FFFFFF", align="C", h=4.4)
        by = _para(pdf, M + 18, y + 4.6, CW - 22, r["action"], size=11, line_h=5.4, max_lines=2)
        _para(pdf, M + 18, by + 1.4, CW - 22, r["reason"], size=9, color=COLORS["muted"], line_h=4.6, max_lines=3)
        y += h + 4
    themes = n.get("themes") or []
    if themes and y < BOTTOM - 40:
        y += 6
        _text(pdf, M, y, CW, "Patterns in the top posts", size=12, color=COLORS["primary"], h=6.5)
        y += 9
        for t in themes[:3]:
            _rect(pdf, M + 1, y + 1.7, 1.6, 1.6, COLORS["bronze"])
            y = _para(pdf, M + 5, y, CW - 6, t, size=9.5, line_h=4.8, max_lines=3) + 3


def _render_method(pdf: SocialReportPdf, ctx: Ctx) -> None:
    d, n = ctx.data, ctx.n
    _new_page(pdf, ctx, "method")
    y = _heading(pdf, "How the numbers are calculated",
                 "So every figure in this report can be checked.")
    items = [
        ("Source", "Public data collected from our own Facebook, Instagram, YouTube and TikTok pages and stored "
                   f"in the {BRAND_NAME} database. Private numbers appear only where a CSV was imported."),
        ("Audience change", "The last stored reading before the month, to the last reading inside the month. "
                            "If no earlier reading exists, the first reading of the month is the starting point "
                            "and the page says so."),
        ("Post score (0-100)", "Each post is compared with other posts of the same format on the same platform "
                               "this month, on reach (views, or likes plus comments for images), interaction rate, "
                               f"shares and saves, weighted {int(SCORE_WEIGHTS['reach'] * 100)}%, "
                               f"{int(SCORE_WEIGHTS['interaction_rate'] * 100)}%, {int(SCORE_WEIGHTS['shares'] * 100)}% "
                               f"and {int(SCORE_WEIGHTS['saves'] * 100)}%. A measure a platform does not report is "
                               "left out and the others are re-weighted, so no post is penalised for hidden data."),
        ("Interactions", "Likes, comments and shares. Interaction rate is interactions divided by views, "
                         "using only posts that have both."),
        ("Not available", "Means the platform did not report the number or no reading was stored. It is never "
                           "shown as zero and never estimated."),
        ("Written commentary", _narrative_note(n)),
    ]
    for title, text in items:
        _text(pdf, M, y, CW, title, size=10.5, color=COLORS["primary"], h=5.4)
        y = _para(pdf, M, y + 6.6, CW, text, size=9.2, color=COLORS["ink"], line_h=4.7, max_lines=6) + 5.5

    notes = _data_notes(d)
    if notes:
        _rect(pdf, M, y, CW, 6.6, COLORS["bronze_light"])
        _text(pdf, M + 3, y + 1.0, CW - 6, "DATA NOTES FOR THIS MONTH", size=7.6, color=COLORS["primary"], h=4.6)
        y += 10
        for note in notes:
            if y > BOTTOM - 8:
                break
            _rect(pdf, M + 1, y + 1.7, 1.6, 1.6, COLORS["bronze"])
            y = _para(pdf, M + 5, y, CW - 6, note, size=9, line_h=4.6, max_lines=3) + 2.2


def _narrative_note(n: dict) -> str:
    status = n.get("status")
    if status == "unavailable":
        return ("Not generated for this report" + (f": {n['reason']}" if n.get("reason") else ".")
                + " The numbers and charts are unaffected.")
    text = ("Written by Gemini from the calculated numbers only. Every sentence was checked and any sentence "
            "containing a number that is not in the data was removed before printing.")
    if status == "partial":
        text += " Some sentences were removed by that check."
    return text


def _data_notes(d: dict) -> list[str]:
    notes = []
    for p in PLATFORMS:
        block = d["platforms"][p]
        if not block.get("tracked"):
            notes.append(f"{PLATFORM_LABELS[p]} is not tracked for our own accounts, so it has no pages here.")
            continue
        if not block.get("followers"):
            notes.append(f"{PLATFORM_LABELS[p]}: no {block['audience_word']} reading was stored this month.")
        elif block["followers"]["start_basis"] == "first_reading_in_month":
            notes.append(f"{PLATFORM_LABELS[p]}: no reading before the month, so change is measured "
                         "from the first reading inside it.")
        if block["unranked_posts"]:
            notes.append(f"{PLATFORM_LABELS[p]}: {block['unranked_posts']} post(s) reported no metrics "
                         "and are not ranked.")
    return notes


# --------------------------------------------------------------------------- #
# build                                                                       #
# --------------------------------------------------------------------------- #


def _render(data: dict, narrative: dict, thumbs: dict, toc: dict[str, int]) -> tuple[SocialReportPdf, Ctx]:
    from export.export_pdf import font_path

    pdf = SocialReportPdf(data["month_label"])
    pdf.add_font(PDF_FONT_FAMILY, "", str(font_path()))
    pdf.set_text_shaping(True)
    pdf.alias_nb_pages()
    pdf.set_title(f"{BRAND_NAME} Monthly Social Report - {data['month_label']}")
    pdf.set_author(BRAND_NAME)
    ctx = Ctx(data, narrative, thumbs, toc)
    pdf.set_font(PDF_FONT_FAMILY, size=9.5)

    _render_cover(pdf, ctx)
    _render_summary(pdf, ctx)
    _render_compare(pdf, ctx)
    for platform in ctx.tracked:
        _render_platform_overview(pdf, ctx, platform)
        _render_top_posts(pdf, ctx, platform)
    _render_patterns(pdf, ctx)
    _render_lower(pdf, ctx)
    _render_targets(pdf, ctx)
    _render_next(pdf, ctx)
    _render_method(pdf, ctx)
    return pdf, ctx


def collect_thumbnails(data: dict, fetch: Callable[[dict], bytes | None] = fetch_post_thumbnail) -> dict[str, bytes | None]:
    out: dict[str, bytes | None] = {}
    for block in data["platforms"].values():
        if not block.get("tracked"):
            continue
        for post in block["top_posts"]:
            out[str(post["id"])] = fetch(post)
    return out


def build_social_report_pdf(data: dict, narrative: dict, out_path: str | Path, *,
                            thumbnails: dict[str, bytes | None] | None = None) -> Path:
    """Render the report. ``narrative`` may be an unavailable-narrative; ``thumbnails`` keyed by post id."""
    destination = Path(out_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    thumbs = thumbnails if thumbnails is not None else collect_thumbnails(data)
    # Pass one learns the page numbers; pass two prints the contents with them.
    _, first = _render(data, narrative, thumbs, {})
    pdf, _ = _render(data, narrative, thumbs, dict(first.pages))
    pdf.output(str(destination))
    return destination


def social_report_pdf_key(report_id: str) -> str:
    return f"{SOCIAL_REPORT_PDF_PREFIX}/{str(report_id).strip()}.pdf"


def render_and_upload_social_report_pdf(report_id: str, data: dict, narrative: dict) -> str | None:
    from storage import s3

    if not report_id or not s3.is_configured():
        return None
    key = social_report_pdf_key(report_id)
    with tempfile.TemporaryDirectory(prefix="social-report-pdf-") as tmp:
        out_path = Path(tmp) / f"{report_id}.pdf"
        build_social_report_pdf(data, narrative, out_path)
        s3.upload_file(out_path, key, content_type="application/pdf")
    return key
