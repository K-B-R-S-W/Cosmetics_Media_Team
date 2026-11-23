"""RUN 11 / F-25: the PDF layout tests must actually run.

Before this, `fitz` (PyMuPDF) was installed nowhere, so 12 tests in
tests/test_report_polish.py skipped on every runner — silently, because a skip is not
a failure. The rendered PDF therefore had no automated coverage anywhere, including CI.
backend/requirements-dev.txt now pins pymupdf and CI installs it.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DEV_REQUIREMENTS = REPO / "backend" / "requirements-dev.txt"
# The workflows live at the GIT root, one level above cosmetics-video-qc/.
CI_WORKFLOW = REPO.parent / ".github" / "workflows" / "ci.yml"


def test_the_dev_requirements_pin_the_pdf_parser():
    text = DEV_REQUIREMENTS.read_text(encoding="utf-8")
    assert "pymupdf" in text.lower()


def test_the_parser_is_installed_in_this_environment():
    """A skip is invisible; this makes a missing parser a FAILURE instead."""
    assert importlib.util.find_spec("fitz") is not None, (
        "install backend/requirements-dev.txt so the PDF tests run instead of skipping"
    )


def test_ci_installs_the_dev_requirements():
    text = CI_WORKFLOW.read_text(encoding="utf-8")
    assert "requirements-dev.txt" in text, (
        "the backend CI job must install the dev requirements, or the PDF tests skip in CI"
    )


def test_the_report_polish_suite_has_no_import_skips():
    """The module's skips exist only for a missing parser; that must not be the case now."""
    import pytest

    from tests import test_report_polish  # noqa: F401  (import proves it collects)

    markers = getattr(test_report_polish, "pytestmark", None)
    # No module-level skip marker is allowed: the parser is a hard dev requirement.
    if markers is not None:
        names = {getattr(m, "name", "") for m in (markers if isinstance(markers, list) else [markers])}
        assert "skipif" not in names and "skip" not in names
    assert pytest is not None
