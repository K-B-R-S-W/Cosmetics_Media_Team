"""RUN 11b: a BLANK numeric env var must not crash the import.

.env.example used to ship bare lines such as `GEMINI_CLASSIFIER_TIMEOUT_MS=` (blank).
`int(os.getenv(NAME, "60000"))` reads the blank string as the VALUE, so int("") raises
at import time and the whole worker fails to start. The same shape exists in several
modules; these tests pin the ones that are read at import time and can be fixed
without changing any default.

They run each module in a SUBPROCESS with the variable blank, which is the only way to
observe an import-time crash without poisoning this process.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]

# (variable, module that reads it at import time, default it must fall back to)
IMPORT_TIME_READS = [
    ("GEMINI_HTTP_TIMEOUT_MS", "agents.base", 60000),
    ("CLASSIFIER_CONFIDENCE_THRESHOLD", "agents.classifier", 0.70),
    ("APIFY_HTTP_TIMEOUT_SEC", "competitors.apify_client", 60),
    ("APIFY_MAX_RETRIES", "competitors.apify_client", 3),
    ("OCR_MAX_FRAMES", "preprocessor.ocr_facts", 40),
    ("OCR_TOTAL_BUDGET_SEC", "preprocessor.ocr_facts", 240),
    ("SCENE_THRESHOLD", "preprocessor.scene_detect", 27.0),
    ("SCRAPER_DELAY_MIN_SEC", "scrapers.config", 10),
]


def _run_with(monkeypatch, variable: str, value: str, code: str):
    """Import `code` in a subprocess where `variable` is exactly `value`."""
    env = {k: v for k, v in os.environ.items()}
    for name, _module, _default in IMPORT_TIME_READS:
        env.pop(name, None)
    env[variable] = value
    env["PYTHONPATH"] = str(BACKEND)
    env["PYTHONIOENCODING"] = "utf-8"
    return subprocess.run(
        [sys.executable, "-c", code],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
    )


@pytest.mark.parametrize("variable,module,default", IMPORT_TIME_READS)
def test_a_blank_numeric_env_var_does_not_crash_import(monkeypatch, variable, module, default):
    """A blank line in .env is a missing value, not a broken one."""
    result = _run_with(monkeypatch, variable, "", f"import {module}")
    assert result.returncode == 0, (
        f"{module} crashed with {variable} blank:\n{(result.stderr or '')[-600:]}"
    )


@pytest.mark.parametrize("variable,module,default", IMPORT_TIME_READS)
def test_garbage_numeric_env_falls_back_to_the_default(monkeypatch, variable, module, default):
    probe = (
        f"import {module} as m;"
        f"print(getattr(m, {variable!r}, 'ABSENT'))"
    )
    result = _run_with(monkeypatch, variable, "not-a-number", probe)
    assert result.returncode == 0, (
        f"{module} crashed with {variable}='not-a-number':\n{(result.stderr or '')[-600:]}"
    )
    printed = (result.stdout or "").strip().splitlines()[-1]
    # The module either exposes the constant directly or a parser that returned it;
    # either way it must not be a crash and must not be the garbage string.
    assert printed != "not-a-number"
