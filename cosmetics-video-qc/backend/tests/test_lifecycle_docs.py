"""RUN 15 / F2-08: the lifecycle docs must describe the rule set the code applies.

F-04 removed `reports/` from the expiry list, because a report PDF is the audit trail
and is not regenerable. The P-IMG apply log and the preview-cache docstring kept saying
"five prefix-scoped rules (uploads/, reports/, videos/, frames/, healthcheck/)", so the
only written record of the live bucket contradicted the code.

The code assertions here already passed before the doc fix; the doc assertions are the
ones that red-then-green.
"""

from __future__ import annotations

from pathlib import Path

from storage.s3 import EXPIRING_PREFIXES, lifecycle_configuration

REPO = Path(__file__).resolve().parents[2]
APPLY_LOG = REPO / "docs" / "ops" / "p-img-apply-log.md"
PREVIEW_CACHE = Path(__file__).resolve().parents[1] / "competitors" / "preview_cache.py"


def test_the_code_still_excludes_reports():
    assert "reports/" not in EXPIRING_PREFIXES
    rules = lifecycle_configuration()["Rules"]
    prefixes = [rule["Filter"]["Prefix"] for rule in rules]
    assert sorted(prefixes) == sorted(["uploads/", "videos/", "frames/", "healthcheck/"])


def test_the_apply_log_states_the_current_four_rule_set():
    text = APPLY_LOG.read_text(encoding="utf-8")
    section = text.split("## 1. Lifecycle rules", 1)[1].split("## 2.", 1)[0]

    # The 2026-11-14 record may describe the rules applied then; it must not be the
    # LAST word on the subject. A later note has to say the report prefix was removed
    # and name the four that remain.
    assert "Later change" in section, (
        "the apply log records the pre-F-04 five-rule set with no correction"
    )
    note = section.split("Later change", 1)[1].split("## 2.", 1)[0]
    assert "REMOVED" in note
    assert "four prefixes" in note
    for prefix in ("uploads/", "videos/", "frames/", "healthcheck/"):
        assert prefix in note, f"the correction no longer mentions {prefix}"


def test_the_preview_cache_docstring_matches_the_code():
    text = PREVIEW_CACHE.read_text(encoding="utf-8")
    start = text.index("def exempt_preview_lifecycle")
    docstring = text[start:start + 900]
    assert "reports/" not in docstring, (
        "preview_cache still says reports/ is an expiring prefix"
    )
