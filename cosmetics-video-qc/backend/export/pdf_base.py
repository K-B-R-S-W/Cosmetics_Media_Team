"""What every generated PDF shares: correct Sinhala shaping and the company's own logo."""

from __future__ import annotations

import base64
import binascii
import logging
import os
import re
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path

from config.company_profile import is_other_company_env
from export.brand import BRAND_NAME, DEFAULT_BRAND_NAME
from fpdf import FPDF
from fpdf.line_break import Fragment

logger = logging.getLogger(__name__)

LOGO_PATH = Path(__file__).resolve().parent.parent / "assets" / "logo.png"
_JOINER = "\u200d"
_SINHALA_RE = re.compile(r"[\u0D80-\u0DFF]")


def logo_source() -> str | BytesIO | None:
    """The logo of THIS company, or None. Never another company's logo.

    ``assets/logo.png`` belongs to the original deployment only. Another company sets
    ``BRAND_LOGO_SVG_B64`` (the same value as the website); without it no logo is drawn.
    """
    if not is_other_company_env() and BRAND_NAME == DEFAULT_BRAND_NAME:
        return str(LOGO_PATH) if LOGO_PATH.is_file() else None
    try:
        svg = base64.b64decode("".join((os.getenv("BRAND_LOGO_SVG_B64") or "").split()), validate=True)
    except (binascii.Error, ValueError):
        svg = b""
    return BytesIO(svg) if b"<svg" in svg else None


def draw_logo(pdf: FPDF, **place: float) -> bool:
    """Draw the company logo. A missing or broken logo never breaks the report."""
    source = logo_source()
    if source is None:
        return False
    try:
        pdf.image(source, **place)
        return True
    except Exception as exc:  # noqa: BLE001
        logger.warning("The logo could not be drawn: %s", type(exc).__name__)
        return False


class ReportFPDF(FPDF):
    """FPDF that shapes a line containing Sinhala as Sinhala.

    HarfBuzz otherwise guesses the script from the first letter. A line that starts in
    English was shaped as Latin, which gives split vowel signs ("o", "oo", "ee") no
    width, so they were printed on top of the next letter.
    """

    @contextmanager
    def _script_of(self, text: object):
        shaping = self.text_shaping
        if not shaping or shaping.get("script") or not _SINHALA_RE.search(str(text or "")):
            yield
            return
        self.text_shaping = {**shaping, "script": "sinh"}
        try:
            yield
        finally:
            self.text_shaping = shaping

    def _parse_chars(self, text, markdown):
        """Keep a joined Sinhala letter in one piece: fpdf splits the text at the joiner,
        and the two halves were then drawn as separate letters."""
        held = None
        for piece in super()._parse_chars(text, markdown):
            if held is not None and type(held) is type(piece) is Fragment \
                    and held.font is piece.font and held.characters and piece.characters \
                    and _JOINER in (held.characters[-1], piece.characters[0]):
                held.characters = [*held.characters, *piece.characters]
                continue
            if held is not None:
                yield held
            held = piece
        if held is not None:
            yield held

    def cell(self, w=None, h=None, text="", *args, **kwargs):
        with self._script_of(text):
            return super().cell(w, h, text, *args, **kwargs)

    def multi_cell(self, w, h=None, text="", *args, **kwargs):
        with self._script_of(text):
            return super().multi_cell(w, h, text, *args, **kwargs)

    def get_string_width(self, s, *args, **kwargs):
        with self._script_of(s):
            return super().get_string_width(s, *args, **kwargs)
