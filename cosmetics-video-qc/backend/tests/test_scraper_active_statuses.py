"""RUN 11 / F-20: SCRAPER_ACTIVE_STATUSES must not advertise a status nobody writes.

``"recovering"`` was read by deploy_gate (and by the read-only preflight query) but
no producer in the backend, the frontend or the SQL sets it: scraper_runs uses
queued / running / success / partial / error. A status that can never occur is dead
configuration, and it hides the fact that a real recovery marker is missing.

These tests pin the removal and prevent a future reader from re-adding a value
without a writer.
"""

from __future__ import annotations

import re
from pathlib import Path

from worker.deploy_gate import SCRAPER_ACTIVE_STATUSES

REPO = Path(__file__).resolve().parents[2]
BACKEND = REPO / "backend"
FRONTEND = REPO / "frontend" / "src"


def _files(*roots: Path, suffixes: tuple[str, ...]) -> list[Path]:
    found: list[Path] = []
    for root in roots:
        found.extend(
            path
            for path in root.rglob("*")
            if path.is_file()
            and path.suffix in suffixes
            and "node_modules" not in path.parts
            and "data" not in path.parts
            and "tests" not in path.parts
        )
    return found


def _writers(needle: str) -> list[str]:
    """Every line that ASSIGNS the status, not merely reads it."""
    pattern = re.compile(
        r"""(status\s*[=:]\s*["']%s["'])|(["']%s["']\s*,?\s*$)|(set\s+status\s*=\s*'%s')"""
        % (needle, needle, needle),
        re.IGNORECASE,
    )
    hits: list[str] = []
    for path in _files(BACKEND, FRONTEND, suffixes=(".py", ".js", ".jsx", ".sql")):
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for number, line in enumerate(text.splitlines(), start=1):
            if pattern.search(line):
                hits.append(f"{path.relative_to(REPO)}:{number}: {line.strip()}")
    return hits


def test_recovering_is_not_an_active_scraper_status():
    assert "recovering" not in SCRAPER_ACTIVE_STATUSES


def test_the_remaining_statuses_are_the_ones_the_scraper_really_writes():
    assert set(SCRAPER_ACTIVE_STATUSES) == {"running"}


def test_nothing_anywhere_writes_the_recovering_status():
    """The removal is only correct while no producer exists."""
    assert _writers("recovering") == []
