"""Helper for the Playwright PDF check. TEST DATA ONLY: never writes to a database.

    python scripts/social_report_fixture.py build OUT.pdf [--commentary]
    python scripts/social_report_fixture.py lint IN.pdf
    python scripts/social_report_fixture.py png IN.pdf OUT_DIR
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


def build(out: str, commentary: bool) -> None:
    from agents.social_report import unavailable_narrative, validate_narrative
    from export.social_report_data import build_report_data
    from export.social_report_pdf import build_social_report_pdf
    from tests import social_report_fixtures as fx

    data = build_report_data(month=fx.MONTH, **fx.inputs())
    if commentary:
        narrative, _ = validate_narrative(fx.FAKE_NARRATIVE, data)
        narrative.update({"status": "ok", "model": "fixture", "reason": None})
    else:
        narrative = unavailable_narrative("fixture")
    build_social_report_pdf(data, narrative, out, thumbnails={})
    print(out)


def lint(path: str) -> int:
    from export.pdf_layout_lint import lint_pdf

    problems = lint_pdf(path)
    print(json.dumps(problems))
    return 1 if problems else 0


def png(path: str, out_dir: str) -> None:
    import pymupdf

    Path(out_dir).mkdir(parents=True, exist_ok=True)
    for index, page in enumerate(pymupdf.open(path), start=1):
        page.get_pixmap(dpi=110).save(str(Path(out_dir) / f"page-{index:02d}.png"))
    print(out_dir)


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command == "build":
        build(sys.argv[2], "--commentary" in sys.argv)
    elif command == "lint":
        sys.exit(lint(sys.argv[2]))
    elif command == "png":
        png(sys.argv[2], sys.argv[3])
    else:
        print(__doc__)
        sys.exit(2)
