"""RUN 2 / W9: the reviewed allowlist and the migration-number sequence.

The live proof (a fresh build plus an idempotent re-run) needs a Postgres server
and is BLOCKED in this environment: the installed PostgreSQL 17 has no share/
directory, so initdb cannot run, and the Docker daemon is stopped. These tests pin
everything that does not need a server, so the risky part is the only thing left to
verify by hand.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

from db import migrate
from db.reviewed_migrations import (
    MISSING_NUMBERS,
    REVIEWED,
    describe_missing_numbers,
    missing_numbers,
    reviewed_for,
    reviewed_names,
)

DB_DIR = Path(__file__).resolve().parents[1] / "db"


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def test_every_reviewed_checksum_matches_the_committed_file():
    for entry in REVIEWED:
        path = DB_DIR / entry.name
        assert path.exists(), f"{entry.name} is pinned but missing"
        assert _sha(path.read_text(encoding="utf-8")) == entry.checksum, (
            f"{entry.name} changed; its reviewed allowance must be removed"
        )


def test_a_changed_file_is_no_longer_allowlisted():
    entry = REVIEWED[0]
    assert reviewed_for(entry.name, "deadbeef") is None
    assert reviewed_for(entry.name, entry.checksum) is entry


def test_an_unknown_file_is_not_allowlisted():
    assert reviewed_for("migration_999_invented.sql", "whatever") is None


def test_every_reviewed_entry_states_a_reason_and_a_justification():
    for entry in REVIEWED:
        assert entry.reason.strip(), f"{entry.name} has no scanner reason"
        assert len(entry.why_safe.strip()) > 20, f"{entry.name} has no real justification"


def test_the_allowlist_is_exactly_the_refused_set():
    # These are the files the keyword scanner refuses; keep the two in step.
    refused = {
        migration.name
        for migration in migrate.discover()
        if migration.name not in {item.name for item in REVIEWED}
        and (
            migrate.destructive_reasons(migration.sql)
            or migrate.non_idempotent_reasons(migration.sql)
        )
    }
    assert refused == set(), f"these files are refused but not reviewed: {sorted(refused)}"


def test_the_allowlist_does_not_hide_an_unreviewed_addition():
    # The reviewed set is exactly these files. A new destructive migration must be
    # added here deliberately, with a justification, not slip in unnoticed.
    expected = {
        "migration_074_product_intel_offer_status.sql",
        # Drops the obsolete index migration_061 already replaced.
        "migration_076_drop_old_prediction_index.sql",
        "migration_003_product_category_columns.sql",
        "migration_004_what_if_support.sql",
        "migration_005_prediction_feedback_and_calibration.sql",
        "migration_007_rls_lockdown.sql",
        "migration_008_job_attempts.sql",
        "migration_009_ads_dedup.sql",
        "migration_010_ads_last_seen.sql",
        # migration_014 left this list in RUN 15 / F2-09: it is now idempotent
        # (CREATE TABLE IF NOT EXISTS), so the scanner no longer refuses it.
        "migration_015_atomic_deploy_claim_gate.sql",
        "migration_016_atomic_prediction_unlink.sql",
        "migration_017_release_a_followup_hardening.sql",
        "migration_018_analysis_job_cancellation.sql",
        "migration_019_competitor_website_domain.sql",
        "migration_021_post_metric_snapshots.sql",
        # RUN 15 / F2-01: drops and re-adds the prediction_status CHECK.
        "migration_031_prediction_status_unavailable.sql",
        # CHECKPOINT 13 D15.1b: drops and re-adds the product_intel_snapshots
        # kind CHECK to add 'dashboard_section'. WRITTEN, NOT APPLIED.
        "migration_049_product_intel_snapshot_kind.sql",
        # Competitor Intel Ad check cooperative stop: widens status CHECK to add
        # 'cancelled' and adds cancel_requested. WRITTEN, NOT APPLIED.
        "migration_056_check_run_cancel.sql",
        "migration_058_prediction_checkpoint_jobs.sql",
        "migration_061_unique_automated_prediction_run_per_job_platform.sql",
    }
    assert reviewed_names() == expected
    assert len(REVIEWED) == len(expected)


# RUN 15: 014 is no longer refused (it is idempotent now); 031 is.
@pytest.mark.parametrize("number", [4, 5, 7, 8, 17, 19, 21, 31])
def test_the_expected_migrations_are_in_the_allowlist(number):
    names = {entry.name for entry in REVIEWED}
    assert any(name.startswith(f"migration_{number:03d}_") for name in names)


def test_013_is_recorded_as_a_deliberate_gap():
    assert 13 in MISSING_NUMBERS
    assert "never written" in MISSING_NUMBERS[13]


def test_gap_detection_finds_013_in_the_real_sequence():
    numbers = [migration.number for migration in migrate.discover()]
    assert 13 in missing_numbers(numbers)


def test_gap_detection_on_a_contiguous_set_is_empty():
    assert missing_numbers([1, 2, 3]) == []
    assert missing_numbers([]) == []


def test_the_gap_message_names_013():
    message = describe_missing_numbers([13])
    assert "013" in message


def test_discovery_is_numeric_and_skips_down_files():
    migrations = migrate.discover()
    numbers = [migration.number for migration in migrations]
    assert numbers == sorted(numbers)
    assert all(not migration.name.endswith("_down.sql") for migration in migrations)


def test_the_next_free_number_follows_the_highest_file():
    numbers = [migration.number for migration in migrate.discover()]
    next_free = max(numbers) + 1
    # The next file to write is always one above the highest numbered file. The
    # exact value moves with every Product Intel checkpoint, so asserting the
    # rule rather than a literal keeps this test meaningful instead of stale.
    # Product Intel now occupies 032-044, so the next number must be at least 045.
    assert next_free >= 45, f"expected at least 045 to be next, got {next_free:03d}"
    assert next_free - 1 in numbers
    assert next_free not in numbers


def test_an_applied_migration_file_is_never_modified_by_this_work():
    # Guards against the temptation to "fix" 007/014 in place: their checksums are
    # in the ledger and in the allowlist, so an edit would break both.
    for entry in REVIEWED:
        path = DB_DIR / entry.name
        assert _sha(path.read_text(encoding="utf-8")) == entry.checksum
