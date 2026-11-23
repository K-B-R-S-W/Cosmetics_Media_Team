"""RUN 11 / F-04: the reports/ prefix must not expire.

A finished report PDF is the audit trail: the worker renders it once at completion
and stores the key in reports.pdf_key, which is never cleared. The bucket rule used
to expire reports/ after 14 days, so every older History row offered a download
that 403'd. uploads/ (a raw video) is regenerable and still expires.
"""

from __future__ import annotations

from storage.s3 import EXPIRING_PREFIXES, LIFECYCLE_DAYS, lifecycle_configuration


def test_reports_is_not_an_expiring_prefix():
    assert "reports/" not in EXPIRING_PREFIXES


def test_uploads_still_expires():
    """The upload is a raw video and is the biggest object in the bucket."""
    assert "uploads/" in EXPIRING_PREFIXES


def test_no_lifecycle_rule_targets_reports():
    rules = lifecycle_configuration()["Rules"]
    prefixes = [(rule.get("Filter") or {}).get("Prefix") for rule in rules]
    assert "reports/" not in prefixes
    # Every remaining rule keeps the documented 14-day window.
    assert all(rule["Expiration"]["Days"] == LIFECYCLE_DAYS for rule in rules)
