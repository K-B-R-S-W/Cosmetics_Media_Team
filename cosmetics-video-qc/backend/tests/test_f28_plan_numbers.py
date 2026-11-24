"""RUN 15 / F2-13: the F-28 plan must agree with what `npm run lint` actually reports.

The plan said "17 warnings, 6 files" while its own sections named seven files, and said
98 unrelated warnings remained after the 17 (115 - 17 = 98, not the 105 written).

This test pins the header numbers to the real inventory. It cannot run eslint itself
(that would add a minute to every backend run), so it checks the arithmetic the plan
states and the file list the plan documents: if either drifts, the numbers here stop
adding up.
"""

from __future__ import annotations

import re
from pathlib import Path

PLAN = Path(__file__).resolve().parents[2] / "docs" / "f28-exhaustive-deps-plan.md"

# Measured with `npx eslint <file>` on this branch (RUN 15).
REAL_COUNTS = {
    "src/app/analyzer/page.jsx": 2,
    "src/app/competitors/page.jsx": 5,
    "src/app/components/PostLinkingPanel.jsx": 1,
    "src/app/competitors/AdDetailsDialog.jsx": 4,
    "src/app/competitors/SocialKpi.jsx": 2,
    "src/app/components/GrowthDialog.jsx": 1,
    "src/app/components/LeaderboardCard.jsx": 2,
}
TOTAL_WARNINGS = 115


def _header() -> str:
    return PLAN.read_text(encoding="utf-8").split("## How to read", 1)[0]


def test_the_header_states_the_real_warning_count_and_file_count():
    header = _header()
    total = sum(REAL_COUNTS.values())
    assert f"{total} warnings" in header, f"header should say '{total} warnings': {header!r}"
    assert f"{len(REAL_COUNTS)} files" in header, f"header should say '{len(REAL_COUNTS)} files'"


def test_the_header_does_not_claim_the_wrong_file_count():
    header = _header()
    assert "6 files" not in header


def test_the_document_names_every_file_with_a_warning():
    text = PLAN.read_text(encoding="utf-8")
    for path in REAL_COUNTS:
        stem = path.split("src/", 1)[1]
        leaf = stem.rsplit("/", 1)[-1]
        # The plan may cite either the full path or just the file name + parent.
        assert leaf in text, f"the plan never mentions {path}"


def test_the_residual_warning_count_is_the_remainder():
    text = PLAN.read_text(encoding="utf-8")
    total = sum(REAL_COUNTS.values())
    residual = TOTAL_WARNINGS - total
    match = re.search(r"(\d+)\s+unrelated warnings", text)
    assert match, "the plan no longer states a residual warning count"
    assert int(match.group(1)) == residual, (
        f"the plan says {match.group(1)} unrelated warnings; "
        f"{TOTAL_WARNINGS} - {total} = {residual}"
    )
