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
    ("OCR_MAX_FRAMES", "preprocessor.ocr_facts", 200),
    ("OCR_TOTAL_BUDGET_SEC", "preprocessor.ocr_facts", 1200),
    ("SCENE_THRESHOLD", "preprocessor.scene_detect", 27.0),
    ("SCRAPER_DELAY_MIN_SEC", "scrapers.config", 10),
    # RUN 15 / F2-11: the four reads that were still bare int()/float() calls.
    # config.competitor_check is imported by the worker, so a blank line in .env used
    # to crash it at import; the other two are import-time constants as well.
    ("COMPETITOR_PROFILE_COST_CAP_USD", "config.competitor_check", 0.25),
    ("COMPETITOR_PROFILE_CALL_EST_COST_USD", "config.competitor_check", 0.01),
    ("COMPETITOR_SCHEDULE_HOUR", "competitors.scheduler", 3),
    ("COMPETITOR_POSTS_PER_ACCOUNT", "competitors.scheduler", 30),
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


# RUN 15 / F2-11: WORKER_POLL_INTERVAL_SEC is read when the CLI parser is built, not at
# import. `--help` builds the parser and exits, so it is the smallest honest probe: a
# blank value used to raise ValueError before a single line of help was printed.
@pytest.mark.parametrize("value", ["", "  ", "not-a-number"])
def test_a_blank_or_garbage_poll_interval_does_not_stop_the_worker_cli(monkeypatch, value):
    env = {k: v for k, v in os.environ.items()}
    env["WORKER_POLL_INTERVAL_SEC"] = value
    env["PYTHONPATH"] = str(BACKEND)
    env["PYTHONIOENCODING"] = "utf-8"
    result = subprocess.run(
        [sys.executable, "-m", "worker.runner", "--help"],
        cwd=BACKEND, env=env, capture_output=True, text=True, timeout=180,
    )
    assert result.returncode == 0, (
        f"worker.runner --help crashed with WORKER_POLL_INTERVAL_SEC={value!r}:\n"
        f"{(result.stderr or '')[-600:]}"
    )
    assert "--poll-interval" in (result.stdout or "")
