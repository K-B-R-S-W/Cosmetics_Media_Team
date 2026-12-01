"""PROPOSAL ONLY — the changed-only upsert guard for Product Intel matches.

THIS FILE IS NOT IMPORTED BY ANYTHING. It is a worked implementation of Step
5(a), committed so the change can be reviewed and applied deliberately, together
with its tests, when the owner is ready. Applying it would:

  * stop the per-scan rewrite of all 57,582 match rows — the source of the
    149 MB of free space inside a 214 MB file;
  * stop `MAX(product_intel_matches.updated_at)` moving on every scan, which is
    what makes `data_version` (and therefore the snapshot cache) miss after every
    scan;
  * leave the matcher's decisions byte-identical.

WHY IT IS NOT APPLIED IN THIS CHECKPOINT
  The task scopes Step 5 as analysis and scripts, and says explicitly: "Do not
  change the matcher's behaviour in this step." This guard changes how often a
  row is WRITTEN, not what it decides, but it lives inside the persist path and
  deserves its own review with a scan to verify against.

THE BUG IT FIXES
  `matching_service.persist_candidates` has a changed-only guard whose second
  condition can never hold:

      existing.get("last_seen_scan_id") == str(scan_id)

  `last_seen_scan_id` is the scan that last WROTE the row — the previous scan.
  Comparing it against the CURRENT scan id is always false, so every candidate
  falls through and is rewritten with a fresh `updated_at`.

THE GUARD
  Compare the DATA, not the scan id. A row is skipped when the evidence is
  unchanged AND nothing else the writer can change differs. `last_seen_scan_id`
  must still be advanced on a skipped row, because `_stale_pending_rows` uses the
  touched-key set to decide which pending rows to retire — skipping that column
  would let a retired pair survive.
"""

from __future__ import annotations

from typing import Any

# The columns a scan's write can actually change. If none of these differ, the
# row the scan would write is the row that is already stored.
MATERIAL_COLUMNS = (
    "state",
    "confidence",
    "reason",
    "decision_detail",
    "system_rule",
    "review_note",
    "reviewed_by",
    "reviewed_at",
    "evidence_hash",
)


def _normalise(value: Any) -> Any:
    """Compare NULL and '' as different, and everything else as itself.

    A column that is None in one dict and absent from the other means the same
    thing here: neither carries a value.
    """
    return value


def materially_changed(existing: dict[str, Any], merged: dict[str, Any]) -> bool:
    """Would writing `merged` over `existing` change anything a reader sees?

    Deliberately narrow: it compares only the columns a scan can change. The
    timestamps and `last_seen_scan_id` are NOT material — they are exactly the
    churn this guard exists to avoid.
    """
    for column in MATERIAL_COLUMNS:
        if _normalise(existing.get(column)) != _normalise(merged.get(column)):
            return True
    return False


def should_write(existing: dict[str, Any], merged: dict[str, Any]) -> bool:
    """The whole decision, in one predicate.

    A NEW row is always written. An EXISTING row is written only when something
    material changed; otherwise the caller advances `last_seen_scan_id` alone.
    """
    if not existing:
        return True
    return materially_changed(existing, merged)


# -----------------------------------------------------------------------------
# How this would slot into `persist_candidates`, for review.
#
# The current loop body, abridged:
#
#     existing = current.get(key)
#     if (
#         existing
#         and existing.get("evidence_hash") == candidate.get("evidence_hash")
#         and str(existing.get("last_seen_scan_id") or "") == str(scan_id)   # never true
#     ):
#         continue
#     merged = reconcile_candidate(existing, candidate)
#     merged["last_seen_scan_id"] = scan_id
#     merged["updated_at"] = now_iso()          # writes every row, every scan
#     merged_rows.append(merged)
#
# Would become:
#
#     existing = current.get(key)
#     merged = reconcile_candidate(existing, candidate)
#     merged["last_seen_scan_id"] = scan_id     # still advanced, for _stale_pending_rows
#     if existing and not should_write(existing, merged):
#         # Nothing material changed. Advance ONLY the bookkeeping column, so the
#         # row is not treated as untouched, and leave updated_at alone so
#         # data_version does not move.
#         touched_rows.append(
#             {
#                 "id": existing.get("id"),
#                 "last_seen_scan_id": scan_id,
#             }
#         )
#         continue
#     merged["updated_at"] = now_iso()
#     merged_rows.append(merged)
#
# `touched_rows` is flushed with `repo.update_matches_batch`, which already
# updates by primary key and writes only the columns present in each record
# (`update_matches_batch` does `row.pop("id")` then filters None values) — so it
# writes ONE small column and does not touch `updated_at`, because that function
# is not used here: it sets `updated_at` itself. See the note below.
#
# IMPORTANT: `update_matches_batch` SETS `updated_at = now()` on every row it
# writes. For this guard the bookkeeping write must NOT do that, so the proposal
# needs a sibling helper that updates `last_seen_scan_id` alone. That is the one
# code change beyond the predicate, and it is why this is a proposal and not a
# patch applied inside an analysis step.
# -----------------------------------------------------------------------------


# -----------------------------------------------------------------------------
# The tests this proposal would ship with (listed, not executed here).
#
# 1. An unchanged pair is not written: existing and merged differ in no material
#    column, so `should_write` is False.
# 2. A changed evidence hash IS written.
# 3. A state change from a rule or a reviewer IS written.
# 4. A NEW pair IS written.
# 5. `last_seen_scan_id` advances on a skipped row, and `_stale_pending_rows`
#    therefore still sees the key as touched — the property that keeps retirement
#    behaviour identical.
# 6. Running the same scan twice writes the same match rows once, not twice.
# 7. `MAX(updated_at)` does not move for a scan that changed nothing, so
#    `computeDataVersion` returns the same token and the snapshot cache hits.
# -----------------------------------------------------------------------------
