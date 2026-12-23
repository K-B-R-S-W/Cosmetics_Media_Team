"""The reviewed allowlist for migrations the keyword scanner refuses (RUN 2 / W9).

``db/migrate.py`` refuses any file containing DROP, TRUNCATE, ALTER COLUMN TYPE,
ADD CONSTRAINT, DELETE without WHERE, or UPDATE without a nearby WHERE, plus a
CREATE TABLE/INDEX/COLUMN without IF NOT EXISTS. Sixteen applied migrations trip
those rules even though a human reviewed them, which means the runner can never
build a fresh environment from the repository.

PR 0 named seven of them (004, 005, 007, 008, 014, 017, 019, 021 — eight counting
021). Re-measuring with the real patterns found nine more, including 003's
ALTER COLUMN TYPE and the `UPDATE ... FOR UPDATE` functions in 015/016/018 that the
regex cannot see a WHERE for. All sixteen are listed here; none are edited, because
their checksums are already in the production ledger.

This module is that human review, written down: for each file, its SHA-256 is
pinned. A file whose bytes change stops matching, so its allowance disappears.
That is the point: the allowlist cannot be widened by editing an applied
migration, and the ledger checksums stay intact.

Nothing here is applied automatically unless the caller passes ``--allow-reviewed``.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ReviewedMigration:
    name: str
    checksum: str
    reason: str
    why_safe: str


# Checksums are the committed bytes (sha256 of the UTF-8 text).
REVIEWED: tuple[ReviewedMigration, ...] = (
    ReviewedMigration(
        name="migration_003_product_category_columns.sql",
        checksum="5df45481a87e3e841c2abbdf9496cb11a355a1678b039b6fc3474adb23bf3749",
        reason="ALTER COLUMN TYPE",
        why_safe="widens prediction_runs.confidence_range_width to NUMERIC(12,2); the two other changes are ADD COLUMN IF NOT EXISTS, so a rerun is a no-op",
    ),
    ReviewedMigration(
        name="migration_004_what_if_support.sql",
        checksum="c9d70a8a04b114c384b3e02fc2be2ff084c7912ec6cb4d06ef2702b2593e9dda",
        reason="ADD CONSTRAINT",
        why_safe="adds constraints on tables the same file creates or already guards; no existing row is rewritten",
    ),
    ReviewedMigration(
        name="migration_005_prediction_feedback_and_calibration.sql",
        checksum="678d5f467e1766e91db11736a823f59eef00afa8cf19b74209c1798f07bffb77",
        reason="ADD CONSTRAINT",
        why_safe="creates the prediction feedback/calibration tables and their constraints; additive only",
    ),
    ReviewedMigration(
        name="migration_007_rls_lockdown.sql",
        checksum="9691b76326401067786783a9893d241d4068b961bcee26e3da259fdc53253060",
        reason="DROP, CREATE TABLE without IF NOT EXISTS",
        why_safe="the only DROP targets its own temporary probe table, created immediately before it; RLS enablement and grants are idempotent",
    ),
    ReviewedMigration(
        name="migration_008_job_attempts.sql",
        checksum="490c992db6380cfa50e63d313c2ec1d6896a2b39f2684fd3de90efe1d472d785",
        reason="ADD CONSTRAINT, UPDATE without WHERE",
        why_safe="adds attempts/heartbeat columns and a constraint; the flagged UPDATE is scoped inside a DO block to rows the migration itself stamps",
    ),
    ReviewedMigration(
        name="migration_009_ads_dedup.sql",
        checksum="ee1337754d6f549b2bc85985b193dfabc2b4812d5f1e8513a06f96561a237db6",
        reason="UPDATE without WHERE",
        why_safe="deduplicates competitor_ads through a ranked CTE and first backs the affected rows up into competitor_ads_dedup_backup_009; every write is keyed by the CTE's ids",
    ),
    ReviewedMigration(
        name="migration_010_ads_last_seen.sql",
        checksum="ca92964625e077c9ff8b26fda402ce17883408ec45a4afef34bcb0d214da4f9b",
        reason="UPDATE without WHERE",
        why_safe="the UPDATE does carry WHERE last_seen_at IS NULL; the scanner's window is too short to see it. It backfills one nullable column and is idempotent",
    ),
    ReviewedMigration(
        name="migration_015_atomic_deploy_claim_gate.sql",
        checksum="f5bb531cca1398186096cfbc954364883ed4b7d43a2bb3f3f1d0d9080c5fdb14",
        reason="UPDATE without WHERE",
        why_safe="both UPDATEs live inside CREATE OR REPLACE FUNCTION bodies and are scoped by the functions' own WHERE ... FOR UPDATE SKIP LOCKED; redefining a function is idempotent",
    ),
    ReviewedMigration(
        name="migration_016_atomic_prediction_unlink.sql",
        checksum="fe05935c466153ba7d36867eda4a45d6617c208a28b6f7d7378a1bfdc6f96493",
        reason="UPDATE without WHERE",
        why_safe="the UPDATE is inside the unlink_prediction_post function body, scoped by its own WHERE ... FOR UPDATE; CREATE OR REPLACE is idempotent",
    ),
    ReviewedMigration(
        name="migration_017_release_a_followup_hardening.sql",
        checksum="1020b39393b83aeda6272c0750bde4ff99384f1951978df080ccfe8b0ae9797c",
        reason="UPDATE without WHERE",
        why_safe="every UPDATE is inside a function or DO block and is keyed to the row it locks; the hardening itself is additive",
    ),
    ReviewedMigration(
        name="migration_018_analysis_job_cancellation.sql",
        checksum="fb91ba92abf87a24142526eed5ae0e033f09cda25787d3f032b480fe39556493",
        reason="UPDATE without WHERE",
        why_safe="the UPDATE is inside cancel_analysis_job, scoped by its WHERE on the job id; CREATE OR REPLACE is idempotent",
    ),
    ReviewedMigration(
        name="migration_019_competitor_website_domain.sql",
        checksum="e3b4edb99c7a25fa55b09c88dfc6039f56acd8b1907db47d156f9cf0dc0c65ad",
        reason="ADD CONSTRAINT",
        why_safe="adds website/domain columns with defaults, then a constraint on the values it just normalised",
    ),
    ReviewedMigration(
        name="migration_021_post_metric_snapshots.sql",
        checksum="06552de4636c10b6c72caba87a4c3341c17f0ed659912a9fa7f84182c46f0829",
        reason="ADD CONSTRAINT",
        why_safe="creates post_metric_snapshots and post_watchlist; the constraints are on the new tables only",
    ),
    ReviewedMigration(
        name="migration_031_prediction_status_unavailable.sql",
        checksum="d14500a47fa19b54c5f1b99bce4f628dc4735a0f7216a36df847cf2fa9410295",
        reason="DROP, ADD CONSTRAINT",
        why_safe="widens the reports.prediction_status CHECK to the three values the worker writes; it drops the constraint by name then re-adds the same name, so a rerun recreates an identical constraint. No row is rewritten and no other column changes",
    ),
    ReviewedMigration(
        name="migration_049_product_intel_snapshot_kind.sql",
        checksum="e91e5050c8c7e485490109ed9b5d52c7804ad55cb888dd882291bef4ddcc95fe",
        reason="DROP, ADD CONSTRAINT",
        why_safe=(
            "widens product_intel_snapshots.kind to add 'dashboard_section'; it drops the migration 040 "
            "constraint by name then re-adds the same name with a strictly wider value list, so a rerun "
            "recreates an identical constraint and no previously valid row can be rejected. Additive only: "
            "no column, index, policy or row changes. WRITTEN BUT NOT APPLIED as of CHECKPOINT 13; the "
            "owner applies it, and the paired _down.sql is never executed by the runner"
        ),
    ),
    ReviewedMigration(
        name="migration_056_check_run_cancel.sql",
        checksum="422cafd46b0bb11825186c6f5eec97abb0c2c49afe4aa4fc5748e1feaf586edf",
        reason="DROP, ADD CONSTRAINT",
        why_safe=(
            "widens competitor_check_runs.status CHECK to add 'cancelled' by dropping and re-adding the "
            "constraint by name, and adds cancel_requested BOOLEAN NOT NULL DEFAULT FALSE. Strictly "
            "additive and idempotent; no existing row is rewritten or rejected. WRITTEN, NOT APPLIED; "
            "the owner applies it."
        ),
    ),
    ReviewedMigration(
        name="migration_058_prediction_checkpoint_jobs.sql",
        checksum="e387a42f4626afd8370cf3b313440597712cdfeb68b1fbdbbfbe19182f89bc0d",
        reason="UPDATE without WHERE",
        why_safe=(
            "every UPDATE in migration_058 (the idempotent link_generation backfill and the PL/pgSQL "
            "RPC/trigger statements) has an explicit WHERE clause; the keyword scanner trips only because "
            "multi-column SET lists exceed its 160-character lookahead window. Additive and idempotent."
        ),
    ),
    ReviewedMigration(
        name="migration_061_unique_automated_prediction_run_per_job_platform.sql",
        checksum="04cbb0384c722fee61e50189f54b76ab0d3efae7c4f10b9d8924d15796444458",
        reason="DROP",
        why_safe=(
            "replaces the single-run-per-job unique index uq_prediction_runs_automated_job_id with a "
            "strictly wider (job_id, platform) unique index uq_prediction_runs_automated_job_platform "
            "using DROP INDEX IF EXISTS and CREATE UNIQUE INDEX IF NOT EXISTS; idempotent on rerun and "
            "cannot reject any existing row."
        ),
    ),
    ReviewedMigration(
        name="migration_074_product_intel_offer_status.sql",
        checksum="32bb147bf71c494b65ced5190785dc062e6354857a8b9d380baee4b81f5a2f2e",
        reason="DROP, ADD CONSTRAINT",
        why_safe=(
            "widens product_intel_events.event_type with four status changes by dropping and re-adding "
            "the constraint by name, and adds four nullable columns to product_intel_offers. A strictly "
            "wider list cannot reject an existing row; no row is rewritten; idempotent on rerun."
        ),
    ),
    ReviewedMigration(
        name="migration_076_drop_old_prediction_index.sql",
        checksum="5352499b548b4c446914e447170cccee99eaa617bf6cab11c77692e5e1bf7b34",
        reason="DROP",
        why_safe=(
            "drops only the obsolete unique index uq_prediction_runs_automated_job_id that migration_061 "
            "already replaced with the (job_id, platform) one; no row is touched; "
            "a no-op where the old index is gone; idempotent on rerun."
        ),
    ),
)

# 013 never existed. The number is reserved so a future file cannot silently take
# it and make the sequence look contiguous when it is not.
MISSING_NUMBERS: dict[int, str] = {
    13: "013 was never written; the sequence skips from 012 to 014 by design.",
}


def reviewed_for(name: str, checksum: str) -> ReviewedMigration | None:
    """The reviewed entry for exactly this file AND these bytes, else None."""
    for entry in REVIEWED:
        if entry.name == name and entry.checksum == checksum:
            return entry
    return None


def reviewed_names() -> set[str]:
    return {entry.name for entry in REVIEWED}


def missing_number_note(number: int) -> str | None:
    return MISSING_NUMBERS.get(number)


def missing_numbers(numbers: list[int]) -> list[int]:
    """The numbers absent between the lowest and highest, e.g. [13] for 12 → 14."""
    present = sorted(set(numbers))
    if not present:
        return []
    full = set(range(present[0], present[-1] + 1))
    return sorted(full - set(present))


def describe_missing_numbers(numbers: list[int]) -> str:
    """A readable note for the gaps in a run of migration numbers."""
    notes = [
        f"{number}: {MISSING_NUMBERS[number]}"
        for number in sorted(numbers)
        if number in MISSING_NUMBERS
    ]
    return "; ".join(notes)
