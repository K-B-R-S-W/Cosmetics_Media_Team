"""Layout lint for generated PDFs: margins, footer collisions and overlapping text.

Works on the PDF's real vector geometry (PyMuPDF), so it catches what a screenshot can
miss: a text run that crosses the right margin, sits in the footer, or lands on top of
another run. Used by the unit tests and by the Playwright download check.
"""

from __future__ import annotations

MM = 72 / 25.4
MARGIN_MM = 16.0
FOOTER_TOP_MM = 283.0


def _spans(page):
    import pymupdf

    out = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            for span in line["spans"]:
                if span["text"].strip():
                    out.append((pymupdf.Rect(span["bbox"]), span["text"]))
    return out


def lint_pdf(path: str, *, skip_pages: tuple[int, ...] = (1,)) -> list[dict]:
    """Return a list of violations (empty list means clean)."""
    import pymupdf

    left = MARGIN_MM * MM - 2
    right = (210 - MARGIN_MM) * MM + 2
    footer = FOOTER_TOP_MM * MM
    problems: list[dict] = []
    doc = pymupdf.open(path)
    for number, page in enumerate(doc, start=1):
        items = _spans(page)
        if number not in skip_pages:
            for rect, text in items:
                if rect.x0 < left or rect.x1 > right:
                    problems.append({"page": number, "kind": "outside-margin", "text": text[:50]})
                if rect.y0 < footer <= rect.y1:
                    problems.append({"page": number, "kind": "enters-footer", "text": text[:50]})
        for i, (a, ta) in enumerate(items):
            for b, tb in items[i + 1:]:
                inter = a & b
                if not inter.is_empty and inter.get_area() >= 2.0:
                    problems.append({"page": number, "kind": "overlap", "text": f"{ta[:30]} / {tb[:30]}"})
        text = page.get_text()
        for bad in ("None", "nan", "NaN", "undefined", "{nb}"):
            if bad in text:
                problems.append({"page": number, "kind": "placeholder", "text": bad})
    return problems
