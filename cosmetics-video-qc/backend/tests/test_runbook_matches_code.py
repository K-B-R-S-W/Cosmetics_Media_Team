"""RUN 11 / F-30: the competitor runbook must match the code.

docs/competitor-intel-runbook.md advertised GOOGLE_ADS_BUDGET_USD 2.5 and
GOOGLE_ADS_MAX_ADS 50 while competitors/google_ads.py defaults to 0.50 and 10, and it
still said every scan runs from the local backend. These tests pin the doc to the code
so the next drift fails here instead of misleading an operator.
"""

from __future__ import annotations

import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
RUNBOOK = REPO / "docs" / "competitor-intel-runbook.md"
GOOGLE_ADS = REPO / "backend" / "competitors" / "google_ads.py"


def _runbook() -> str:
    return RUNBOOK.read_text(encoding="utf-8")


def _code_default(name: str) -> str:
    """Read the module constant the env var falls back to (DEFAULT_*)."""
    source = GOOGLE_ADS.read_text(encoding="utf-8")
    # google_ads.py: os.getenv("GOOGLE_ADS_BUDGET_USD", str(DEFAULT_BUDGET))
    env_match = re.search(
        rf"os\.getenv\(\s*\"{name}\"\s*,\s*str\((\w+)\)\s*\)", source,
    )
    if env_match:
        constant = env_match.group(1)
        declared = re.search(rf"^{constant}\s*=\s*([0-9.]+)$", source, re.MULTILINE)
        assert declared, f"{constant} must be a module constant"
        return declared.group(1)
    direct = re.search(rf"{name}\s*=\s*([0-9.]+)", source)
    assert direct, f"{name} must have a default in google_ads.py"
    return direct.group(1)


def test_the_runbook_budget_default_matches_the_code():
    budget = _code_default("GOOGLE_ADS_BUDGET_USD")
    assert budget == "0.50"
    assert f"| `GOOGLE_ADS_BUDGET_USD` | {budget} |" in _runbook(), (
        "the runbook's budget default must equal competitors/google_ads.py"
    )


def test_the_runbook_max_ads_default_matches_the_code():
    max_ads = _code_default("GOOGLE_ADS_MAX_ADS")
    assert max_ads == "10"
    assert f"| `GOOGLE_ADS_MAX_ADS` | {max_ads} |" in _runbook()


def test_the_runbook_no_longer_claims_everything_runs_locally():
    text = _runbook()
    assert "All scans currently run **from the local backend**" not in text
    assert "Hosting (Vercel + Fly.io) is a later phase" not in text


def test_the_runbook_states_the_hosted_cron():
    text = _runbook()
    # The hosted schedule is one Vercel cron entry, at 01:30 Sri Lanka time.
    assert "0 20 * * *" in text
    assert "01:30" in text
